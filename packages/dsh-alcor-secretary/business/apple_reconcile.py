"""Read-only inventory of legacy Apple bindings. Output contains no record text or native IDs."""
from collections import Counter
from contextlib import closing, contextmanager
from datetime import timedelta
import json
import sqlite3

from business.apple_provider import DOMAINS, digest, instant


@contextmanager
def reader(path, *, immutable=False):
    if path.is_symlink() or not path.is_file():
        raise ValueError('缺少可核对的数据库，或路径为符号链接。')
    with closing(sqlite3.connect(path.resolve().as_uri()+('?mode=ro&immutable=1' if immutable else '?mode=ro'), uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN')
        yield db


def exists(db, table):
    return db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()


def bindings(db):
    return [(kind, uid, json.loads(doc)) for kind, uid, doc in
            db.execute('SELECT entity,local_id,document FROM apple_bindings ORDER BY entity,local_id')]


def identity(domain, row):
    _, group, item = DOMAINS[domain]
    key = [row['source_id'], row[group+'_id'], row[item+'_id']]
    if domain == 'calendar':
        key.append(row['occurrence_date'] or row['start_at'])
    if domain=='tasks' and type(row.get('completed')) is not bool:
        raise ValueError('提醒完成状态无效。')
    if not all(key):
        raise ValueError('原件标识不完整。')
    return digest(key)


def inventory(domain, links, bridge):
    """Only enumerate previously bound sources. Never prompt for access or submit an operation."""
    _, group, item = DOMAINS[domain]
    catalog = {'groups':{}, 'items':{}}
    if not links:
        return catalog
    task = domain == 'tasks'
    if bridge.call('reminder_status' if task else 'status').get('authorization') != 'full_access':
        raise ValueError('请先在数据来源中授权，然后重新核对。')
    visible = bridge.call('reminder_lists' if task else 'calendars')[group+'s']
    expected = {(link['source_id'], link['apple_id']) for kind, _, link in links if kind=='category'}
    for g in visible:
        if (g['source_id'],g['id']) in expected and g['title'] != '🧪 Alcor Dev':
            if g['id'] in catalog['groups']:
                raise ValueError('来源标识重复。')
            catalog['groups'][g['id']] = g
    ids = sorted(catalog['groups'])
    if not ids or len(ids)!=len(expected):
        raise ValueError('关联来源缺失或账号变化。')
    if task:
        result = bridge.call('reminders',list_ids=ids)
    else:
        dates = [instant(link['native']['start_at']) for kind, _, link in links if kind=='item']
        if not dates:
            return catalog
        result = bridge.call('events',calendar_ids=ids,start=(min(dates)-timedelta(days=1)).isoformat(),
                             end=(max(dates)+timedelta(days=1)).isoformat())
    if sorted(result['successful_'+group+'_ids'])!=ids or result['failed_'+group+'_ids']:
        raise ValueError('Apple 扫描不完整，不能判断原件是否存在。')
    for row in result[item+'s']:
        key = identity(domain,row)
        if (row['source_id'],row[group+'_id']) not in expected or key in catalog['items']:
            raise ValueError('扫描返回重复或范围外的 Apple 原件。')
        catalog['items'][key] = row
    return catalog


def legacy_state(root, domain, links):
    """Check the small current mapping/claim tables, not gigabytes of past scan receipts."""
    name, container, item = DOMAINS[domain]
    filename = 'apple-'+name+'.sqlite3'
    paths = [root.parent/'apple-sync'/filename, root/filename]
    paths = [p for p in paths if p.exists() or p.is_symlink()]
    problems, retired = Counter(), set()
    if not paths:
        if any(link.get('source_id') != 'mock' for _, _, link in links):
            problems['missingMappingStore'] += 1
        return problems, retired
    if len(paths)!=1 or paths[0].parent.is_symlink():
        raise ValueError('旧同步目录无法唯一确认。')
    by_id = {(kind, uid):link for kind,uid,link in links}
    active = set()
    with reader(paths[0]) as db:
        for table in ('calendar_scan_groups','calendar_scan_items','category_create_intents'):
            if exists(db, table):
                problems['claims'] += db.execute(f'SELECT count(*) FROM {table}').fetchone()[0]
        for row in db.execute('SELECT * FROM category_links'):
            key = ('category',row['alcor_id'])
            link = by_id.get(key)
            if (not link or row['apple_id']!=link['apple_id'] or row['name_conflict'] or not row['enabled']):
                problems['categoryMapping'] += 1
            active.add(key)
        for row in db.execute('SELECT * FROM mappings'):
            uid = row['todo_id' if domain=='tasks' else 'alcor_id']
            key = ('item',uid)
            link = by_id.get(key)
            if row['state'] in ('deleted','remote_deleted','locally_deleted') and not row['conflict']:
                if not link:
                    continue
                if (domain=='tasks' and row['state']=='deleted' and link.get('apple_id')==row['reminder_id']
                        and link.get('group_id')==row['list_id']):
                    retired.add(uid)
                    active.add(key)
                    continue
            if (not link or row['state']!='active' or row['conflict'] or row['missing_since']
                    or row[container+'_id']!=link.get('group_id') or row[item+'_id']!=link.get('apple_id')
                    or domain=='calendar' and row['occurrence_date']!=link['native']['occurrence_date']):
                problems['itemMapping'] += 1
            active.add(key)
        if by_id.keys()-active:
            problems['absentMapping'] += len(by_id.keys()-active)
    return +problems, retired


def completion_token(uid, local, link, row):
    # A decision is valid for exactly one version of all three inputs.
    # A Dev read-only bridge masks writability. Never treat it as record data or a grant.
    return digest(['accept-apple-completion-v1',uid,local,link,dict(row,writable=False)])


def adopt_completed(token):
    # Only for offline cutover to the Apple original. Never reuse a decision
    # to reopen a reminder or to change completion in a live local store.
    return digest(['cutover-adopt-completed-v1',token])


def compare(domain, uid, local, link, row, accepted):
    """An old completed flag is not evidence that the two current states still diverge."""
    before = link['native']
    changes = {key for key in before.keys() | row.keys() if key != 'writable'
               and (key not in before or key not in row or before[key]!=row[key])}
    if domain=='tasks' and before['recurrence']['frequency']=='none' and local['status'] in ('todo','completed'):
        if not row['completed'] and row.get('completed_at'):
            raise ValueError('Apple 完成时间与状态不符。')
        if changes <= {'completed','completed_at','last_modified'}:
            if (local['status']=='completed') != row['completed']:
                token = completion_token(uid,local,link,row)
                if row['completed'] and adopt_completed(token) in accepted:
                    return dict(local,status='completed',completed_at=row.get('completed_at'))
                if row['completed'] or token not in accepted:
                    raise ValueError('完成状态需要确认。')
                return dict(local,status='todo',completed_at=None)
            if before['completed'] != row['completed']:
                return local
    if changes:
        raise ValueError('Apple 原件已变化。')
    return local
