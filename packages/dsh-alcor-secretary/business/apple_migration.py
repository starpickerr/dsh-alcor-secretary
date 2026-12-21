"""Offline staging only. Never resolve a profile, mutate the input, or write to Apple.

The caller supplies a consistent, stopped business-store snapshot and a read-only
EventKit inventory keyed by domain. Only verified bindings can graduate.
Uncertain rows block the entire staging run, not just the conflicting record.
"""
from collections import Counter
from contextlib import closing
from dataclasses import dataclass, field
from itertools import zip_longest
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory

from business.apple_retirement import review_replicas, portable, reminder_extensions
from business.apple_briefing import legacy_links
from business.apple_provider import DOMAINS, digest, group_key, instant
from business.apple_reconcile import bindings, reader, exists, identity, inventory, legacy_state, compare, completion_token, adopt_completed


def local_inventory(root):
    """Count unmapped legacy rows, not presumed missing Apple records. No EventKit access."""
    report = {}
    for domain,table in [('tasks','todos'),('calendar','calendar_events')]:
        path = root/(domain+'.sqlite3')
        if not path.exists():
            report[domain] = dict(present=False)
            continue
        with reader(path) as db:
            if not exists(db,table):
                raise ValueError('旧库缺少业务表，无法核对。')
            bound = ("EXISTS(SELECT 1 FROM apple_bindings b WHERE b.entity='item' AND b.local_id=t.id)"
                     if exists(db,'apple_bindings') else '0')
            fields = dict(total='1',bound=bound,unbound='NOT '+bound)
            unbound = dict(repeating="repeat_frequency != 'none'",briefing="source_type='briefing'")
            if domain=='tasks':
                unbound.update(subtasks='parent_id IS NOT NULL',completed="status='completed'",
                               open="status NOT IN ('completed','cancelled')",cancelled="status='cancelled'")
                fields['boundSubtasks'] = bound+' AND parent_id IS NOT NULL'
                fields['boundParentsWithChildren'] = bound+' AND EXISTS(SELECT 1 FROM todos c WHERE c.parent_id=t.id)'
            else:
                unbound['holidays'] = "source_type='china_holiday'"
            fields.update({key:f'NOT {bound} AND ({test})' for key,test in unbound.items()})
            query = ','.join(f'COUNT(CASE WHEN {test} THEN 1 END)' for test in fields.values())
            counts = db.execute(f'SELECT {query} FROM {table} t').fetchone()
            report[domain] = dict(zip(fields, counts),present=True)
    return report


def check_item(domain, local, row):
    task = domain == 'tasks'
    keys = ('title','notes','due_on','due_time','planned_on') if task else ('title','description','location','all_day')
    if any(local[k]!=row[k] for k in keys):
        raise ValueError('本地修改尚未对账。')
    if (local.get('repeat_frequency')!='none' or (task and row['recurrence']['frequency']!='none')
            or (local.get('briefing_id') and local.get('source_type')!='briefing') or local.get('flagged')
            or local.get('source_type') not in (None,'','briefing','apple_reminder' if task else 'apple_calendar')):
        raise ValueError('存在重复或其他来源关联，需要单独核对。')
    extra = json.loads(local.get('apple_data') or '{}')
    for key in ('alarms','url','floating','native_recurrence'):
        if key in extra and extra[key]!=row.get('recurrence' if key=='native_recurrence' else key):
            raise ValueError('Apple 扩展字段存在差异。')
    if task:
        priority = row.get('priority',0)
        expected = 0 if not priority else 3 if priority<=4 else 2 if priority<=6 else 1
        if local['status']!=('completed' if row['completed'] else 'todo'):
            raise ValueError('完成状态仍不一致。')
        if local['priority']!=expected or json.loads(local['checklist']):
            raise ValueError('优先级或检查项尚未对账。')
        if local['reminder_delivery'] and not isinstance(json.loads(local['reminder_delivery']),dict):
            raise ValueError('提醒投递配置无效。')
        alarm, native_alarm = local.get('remind_at'),row.get('remind_at')
        if alarm!=native_alarm and (not alarm or not native_alarm or instant(alarm)!=instant(native_alarm)):
            raise ValueError('提醒时间存在差异。')
        # Floating reminders with no dates, recurrence or alarms have no clock
        # fields to interpret. Never infer equivalence from today's UTC offset.
        undated = row.get('floating') and not any(row.get(k) for k in ('due_on','due_time','planned_on','remind_at','alarms'))
        zones = (local.get('timezone'),row.get('timezone'))
        if not undated and zones[0]!=zones[1] and not all(z in ('UTC','GMT','Etc/UTC','Etc/GMT') for z in zones):
            raise ValueError('提醒时区存在差异。')
    elif any(instant(local[k])!=instant(row[k]) for k in ('start_at','end_at')):
        raise ValueError('日程时间存在差异。')


def briefing_targets(root, domain):
    path = root/'briefing.sqlite3'
    if not path.exists() and not path.is_symlink():
        return set()
    # A read-only connection to a closed WAL database still creates -wal/-shm,
    # invalidating the offline cutover digest. Never ignore a live journal.
    def snapshot():
        if any(path.with_name(path.name+suffix).exists() for suffix in ('-wal','-shm','-journal')):
            return None
        stat = path.stat()
        return stat.st_ino,stat.st_size,stat.st_mtime_ns
    before = snapshot()
    targets = set()
    with reader(path,immutable=before is not None) as db:
        if exists(db,'briefing_actions'):
            condition = "kind IN ('todo','reminder')" if domain=='tasks' else "kind='calendar'"
            targets = {r[0] for r in db.execute(f"SELECT target_id FROM briefing_actions WHERE {condition} AND target_id IS NOT NULL")}
    if before is not None and before!=snapshot():
        raise ValueError('核对期间简报库已变化，请重新核对。')
    return targets


def inspect_domain(db, meta, domain, catalog, accepted, retired, problems, briefing, root):
    """Use exactly the same eligibility checks for the report and the staged conversion."""
    task = domain == 'tasks'
    _, container, item = DOMAINS[domain]
    table, categories = ('todos','todo_categories') if task else ('calendar_events','calendar_categories')
    links = bindings(db)
    selected, targets, seen, tags, used = {}, {}, set(), {}, set()
    report = dict(groups=0, bindings=0, matched=0, briefingLinks=0, retired=0, converged=0, completion=[], issues=problems, review=[])
    if meta.execute('SELECT 1 FROM settings WHERE key=?',('eventkit:'+domain,)).fetchone():
        problems['alreadyConnected'] += 1
    if db.execute("SELECT 1 FROM apple_operations WHERE state NOT IN ('done','cancelled')").fetchone():
        problems['pending'] += 1
    report.update(quarantined=0,history=0,pausedDeliveries=0)
    mapped = {}
    names = dict(db.execute(f'SELECT id,name FROM {categories}'))
    resolved = set()
    identities = {}
    for kind, uid, link in links:
        if link.get('planned') or link.get('desired_title') or link.get('issues'):
            problems['pendingBinding'] += 1
        if kind=='category':
            group = catalog['groups'].get(link['apple_id'])
            if (not group or group['source_id']!=link['source_id'] or group['id']!=link['apple_id']
                    or group_key(domain,group) in selected or group['title']=='🧪 Alcor Dev'
                    or not db.execute(f'SELECT 1 FROM {categories} WHERE id=?',(uid,)).fetchone()):
                problems['group'] += 1
                continue
            targets[uid] = group
            selected[group_key(domain,group)] = dict(access='read',mode='mock' if group['source_id']=='mock' else 'daily',
                                                       title=group['title'],source=group['source'])
        elif kind!='item':
            problems['unknownBinding'] += 1
    if any(v['mode']=='mock' for v in selected.values()) and meta.execute(
            'SELECT 1 FROM settings WHERE key=?',('eventkit:'+domain+':mock',)).fetchone():
        # A qualified selection takes precedence over the staged read-only grant.
        problems['alreadyConnected'] += 1
    report['groups'] = len(selected)
    for kind, uid, link in links:
        if kind!='item':
            continue
        report['bindings'] += 1
        local = db.execute(f'SELECT * FROM {table} WHERE id=?',(uid,)).fetchone()
        if uid in retired:
            if db.execute('SELECT 1 FROM apple_completion_history WHERE local_id=?',(uid,)).fetchone():
                problems['retiredHistory'] += 1
            if local or any(r['reminder_id']==link['apple_id'] for r in catalog['items'].values()):
                problems['retiredIdentity'] += 1
            else:
                report['retired'] += 1
            continue
        if not local or not link.get('native') or not link.get('source_id'):
            problems['orphan'] += 1
            continue
        local = dict(local)
        key = identity(domain,link['native'])
        row = catalog['items'].get(key) or catalog['items'].get(link['apple_id'])
        group = targets.get(local['category_id'])
        old = link['native']
        quarantine = (not task and not row and group and key not in seen and old.get('all_day')
                      and old['recurrence']['frequency']=='yearly' and not local.get('user_modified')
                      and old['event_id']==link['apple_id'] and old['calendar_id']==link['group_id']==group['id']
                      and old['source_id']==link['source_id']==group['source_id']
                      and not any(r['event_id']==old['event_id'] or old.get('external_id') and
                                  old['external_id']==r.get('external_id') for r in catalog['items'].values()))
        if quarantine:
            # No inferred replacement, even when title and date agree. Never issue an Apple operation.
            row = old
        if (not group or not row or identity(domain,row)!=key or key in seen
                or link['apple_id']!=row[item+'_id'] or link['group_id']!=row[container+'_id']
                or group['id']!=link['group_id'] or not group['source_id']==row['source_id']==link['source_id']):
            problems['missingOrAmbiguous'] += 1
            report['review'].append(dict(ref=digest([domain,uid])[:16],reason='identity'))
            continue
        seen.add(key)
        source,value = portable(local,names[local['category_id']],task)
        mapped[source] = value
        if quarantine:
            ref = digest([domain,uid])
            tags['eventkit:quarantine:'+ref] = json.dumps(dict(local=local,binding=link))
            report['review'].append(dict(ref=ref[:16],reason='isolatedYearly'))
            report['quarantined'] += 1
        else:
            report['matched'] += 1
            resolved.add(uid)
        if task:
            done = local['status']=='completed'
            if done!=row['completed']:
                token = completion_token(uid,local,link,row)
                decision = adopt_completed(token) if row['completed'] else token
                entry = dict(ref=digest([domain,uid])[:16],local=done,apple=row['completed'],
                             token=token,accepted=decision in accepted)
                if row['completed']:
                    entry['adoptCompleted'] = decision
                report['completion'].append(entry)
                if entry['accepted']:
                    used.add(decision)
            elif done!=link['native']['completed']:
                report['converged'] += 1
        try:
            checked = compare(domain,uid,local,link,row,accepted)
            if task:
                reminder_extensions(db,local,row,selected[group_key(domain,group)]['mode'],tags,report)
            if not quarantine and (local.get('source_type')=='briefing' or uid in briefing):
                entries = legacy_links(domain,selected[group_key(domain,group)]['mode'],local,row)
                if any(k in tags or meta.execute('SELECT 1 FROM settings WHERE key=?',(k,)).fetchone() for k in entries):
                    raise ValueError('简报关联重复，需单独核对。')
                tags.update(entries)
                report['briefingLinks'] += 1
            check_item(domain,checked,row)
        except ValueError as error:
            reason = str(error) if type(error) is ValueError and str(error).endswith('。') else '字段格式异常。'
            problems[reason] += 1
            report['review'].append(dict(ref=digest([domain,uid])[:16],reason=reason))
        if db.execute('SELECT 1 FROM channel_reminders WHERE item_id=?',(uid,)).fetchone():
            problems['channelDelivery'] += 1
        if not task and db.execute('SELECT 1 FROM apple_completion_history WHERE local_id=?',(uid,)).fetchone():
            problems['completionHistory'] += 1
        if meta.execute('SELECT 1 FROM projection WHERE id=? AND archived=1',(uid,)).fetchone():
            problems['archived'] += 1
        if task:
            identities[uid] = (group_key(domain,group),digest(row['reminder_id']))
            if db.execute('SELECT 1 FROM todo_scheduler_links WHERE todo_id=?',(uid,)).fetchone():
                problems['schedule'] += 1
            if json.loads(local['tags']):
                tags['eventkit:tags:'+digest([row['source_id'],row['list_id'],row['reminder_id']])] = local['tags']
    if task:
        # Keep relationships between existing Apple records, never clone the child.
        parents = {}
        for uid,parent,order in db.execute('SELECT id,parent_id,sort_order FROM todos WHERE parent_id IS NOT NULL'):
            if uid not in identities and parent not in identities:
                continue
            if uid not in identities or parent not in identities or identities[uid][0]!=identities[parent][0]:
                problems['unresolvedHierarchy'] += 1
                continue
            cursor = parent
            while cursor in parents and cursor!=uid:
                cursor = parents[cursor]
            if cursor==uid:
                problems['cyclicHierarchy'] += 1
                continue
            parents[uid] = parent
            group,child = identities[uid]
            key = 'eventkit:hierarchy:'+selected[group]['mode']+':'+group
            edges = json.loads(tags.get(key,'{}'))
            edges[child] = [identities[parent][1],order]
            tags[key] = json.dumps(edges)
        report['linkedChildren'] = len(parents)
    # Mac-native mode never renders local tables. Include unfiled records
    # and records in a domain with no Apple bindings at all.
    unbound = db.execute(f'''SELECT COUNT(*) FROM {table} t WHERE NOT EXISTS
        (SELECT 1 FROM apple_bindings b WHERE b.entity='item' AND b.local_id=t.id)''').fetchone()[0]
    if unbound:
        problems['unboundLocal'] += unbound
    for name, in db.execute("SELECT name FROM sqlite_master WHERE type='table'"):
        quoted = '"'+name.replace('"','""')+'"'
        for fk in db.execute(f'PRAGMA foreign_key_list({quoted})'):
            if task and name==table and fk['from']=='parent_id':
                continue  # Validated each edge above.
            if fk['table']==table:
                field = '"'+fk['from'].replace('"','""')+'"'
                if db.execute(f"SELECT 1 FROM {quoted} WHERE {field} IN (SELECT local_id FROM apple_bindings WHERE entity='item')").fetchone():
                    problems['relatedRecords'] += 1
    report['unavailableBriefingTargets'] = len(set(briefing)-resolved)
    review_replicas(root,db,domain,mapped,report)
    if any(meta.execute('SELECT 1 FROM settings WHERE key=?',(k,)).fetchone() for k in tags):
        problems['existingExtensions'] += 1
    return report,selected,targets,tags,used


@dataclass
class Review:
    report: dict
    inventory: dict = field(repr=False)

    @property
    def ready(self):
        return not self.report['issues'] and not any(self.report[d]['issues'] for d in DOMAINS)


def pending_receipts(root):
    receipts = root/'native-receipts'
    return receipts.is_symlink() or (receipts.exists() and
            (not receipts.is_dir() or any(receipts.glob('*.json'))))


def audit(root, bridge, accepted=(), *, candidate=None):
    root = Path(root)
    if root.is_symlink() or not root.is_dir():
        raise ValueError('请明确指定待核对的业务目录。')
    report, catalogs, used = {'issues':[]}, {}, set()
    if pending_receipts(root):
        report['issues'].append('unverifiedNativeWrite')
    if (root/'peer-devices.sqlite3').exists():
        with reader(root/'peer-devices.sqlite3') as devices:
            row = devices.execute("SELECT v FROM settings WHERE k='config'").fetchone()
            if row and json.loads(row[0]).get('enabled'):
                report['peerEnabledOutsideApple'] = True
    with reader(root/'projection.sqlite3') as meta:
        if meta.execute('SELECT 1 FROM operations WHERE document IS NULL').fetchone():
            report['issues'].append('unfinishedOperation')
        for domain in DOMAINS:
            with reader(root/(domain+'.sqlite3')) as db:
                links = bindings(db)
                problems, retired = legacy_state(root,domain,links)
                catalogs[domain] = inventory(domain,links,bridge)
                summary, _, _, _, decisions = inspect_domain(db,meta,domain,catalogs[domain],accepted,retired,problems,briefing_targets(root,domain),root)
                if domain=='tasks' and candidate is not None:
                    changes = approved_completions(db,links,retired,catalogs[domain],set(accepted))
                    verify_copy(db,candidate/'tasks.sqlite3',set(changes.values()))
                    report['verifiedCompletions'] = len(changes)
                report[domain] = summary
                used.update(decisions)
    if set(accepted)!=used or len(set(accepted))!=len(accepted):
        report['issues'].append('staleDecision')
    if not any(report[d]['groups'] for d in DOMAINS):
        report['issues'].append('noBindings')
    return Review(report,catalogs)


def convert(db, meta, domain, catalog, accepted, retired, briefing, root):
    task = domain=='tasks'
    table, categories = ('todos','todo_categories') if task else ('calendar_events','calendar_categories')
    summary, selected, targets, tags, used = inspect_domain(db,meta,domain,catalog,accepted,retired,Counter(),briefing,root)
    if task and (used!=set(accepted) or len(used)!=len(accepted)):
        raise ValueError('完成状态核对决定已失效。')
    if summary['issues']:
        raise ValueError('迁移前仍需核对：'+', '.join(summary['issues']))
    if not selected:
        return 0
    meta.executemany('INSERT INTO settings VALUES (?,?)',tags.items())
    meta.executemany('DELETE FROM projection WHERE id=?',db.execute("SELECT local_id FROM apple_bindings WHERE entity='item'"))
    db.execute(f"DELETE FROM {table} WHERE id IN (SELECT local_id FROM apple_bindings WHERE entity='item')")
    db.executemany(f'DELETE FROM {categories} WHERE id=?',[(uid,) for uid in targets])
    db.execute("DELETE FROM apple_completion_history WHERE local_id IN (SELECT local_id FROM apple_bindings WHERE entity='item')")
    db.execute('DELETE FROM apple_bindings')
    # Only in the candidate. The owner triggers marked our own deletes dirty.
    for table in ('peer_outbox','peer_dirty','peer_facts'):
        if exists(db,table):
            db.execute(f'DELETE FROM {table}')
    meta.execute('INSERT INTO settings VALUES (?,?)',('eventkit:'+domain,json.dumps(selected)))
    return summary['matched']


def stage(offline, target, inventory, *, accepted=()):
    """Build three candidate databases for review. The original is the rollback point."""
    offline, target = Path(offline).resolve(strict=True), Path(target).absolute()
    if target.exists() or target.is_symlink() or target.resolve().is_relative_to(offline):
        raise ValueError('迁移必须使用独立的新目录。')
    counts = {}
    with TemporaryDirectory(dir=target.parent) as temp:
        staged = Path(temp)/'business'
        staged.mkdir(mode=0o700)
        for name in ('tasks.sqlite3','calendar.sqlite3','projection.sqlite3'):
            source = offline/name
            if source.is_symlink():
                raise ValueError('请提供独立离线副本。')
            with closing(sqlite3.connect(source.as_uri()+'?mode=ro',uri=True)) as src, closing(sqlite3.connect(staged/name)) as db:
                src.backup(db)
        with closing(sqlite3.connect(staged/'projection.sqlite3')) as meta, meta:
            if pending_receipts(offline) or meta.execute('SELECT 1 FROM operations WHERE document IS NULL').fetchone():
                raise ValueError('尚有未确认的写入，不能建立迁移候选库。')
            for domain in DOMAINS:
                with closing(sqlite3.connect(staged/(domain+'.sqlite3'))) as db, db:
                    db.row_factory = sqlite3.Row
                    db.execute('PRAGMA foreign_keys=ON')
                    problems, retired = legacy_state(offline,domain,bindings(db))
                    if problems:
                        raise ValueError('旧同步映射或队列尚未核对。')
                    counts[domain] = convert(db,meta,domain,inventory.get(domain,{}),accepted,retired,briefing_targets(offline,domain),offline)
                    if db.execute('PRAGMA foreign_key_check').fetchone() or db.execute('PRAGMA integrity_check').fetchone()[0]!='ok':
                        raise ValueError('迁移后数据完整性检查失败。')
            if meta.execute('PRAGMA foreign_key_check').fetchone() or meta.execute('PRAGMA integrity_check').fetchone()[0]!='ok':
                raise ValueError('迁移后投影完整性检查失败。')
        staged.rename(target)
    return counts


def approved_completions(db, links, retired, catalog, tokens):
    targets = {uid: link for kind,uid,link in links if kind=='category'}
    changes = {}
    for kind,uid,link in links:
        if kind!='item' or uid in retired:
            continue
        local = db.execute('SELECT * FROM todos WHERE id=?',(uid,)).fetchone()
        if not local or local['status']!='completed':
            continue
        row = catalog['items'].get(identity('tasks',link['native']))
        if not row or row.get('completed') is not False:
            continue
        token = completion_token(uid,dict(local),link,row)
        if token not in tokens:
            continue
        group = targets.get(local['category_id'],{})
        if (link.get('issues') or link.get('planned') or link['apple_id']!=row['reminder_id']
                or link['group_id']!=row['list_id'] or link['source_id']!=row['source_id']
                or group.get('apple_id')!=row['list_id'] or group.get('source_id')!=row['source_id']
                or local['repeat_frequency']!='none' or row['recurrence']['frequency']!='none'
                or row.get('completed_at') or db.execute('SELECT 1 FROM todo_completions WHERE todo_id=?',(uid,)).fetchone()):
            raise ValueError('选中的提醒不是可以独立核对的普通事务。')
        compare('tasks',uid,dict(local),link,row,tokens)
        changes[token] = uid
    if changes.keys()!=tokens or len(set(changes.values()))!=len(tokens):
        raise ValueError('原件或本地版本已变化，核对决定已失效。')
    return changes


def read_decisions(path):
    doc = json.loads(path.read_text())
    if (not isinstance(doc,dict) or doc.get('version')!=1 or not isinstance(doc.get('acceptApple'),list)
            or not all(isinstance(t,str) and len(t)==64 for t in doc['acceptApple'])):
        raise ValueError('核对决定格式无效。')
    return doc['acceptApple']


def verify_candidate(root, candidate, bridge):
    """Check the review copy, never use it as an upgrade input or authority."""
    decisions = candidate/'decisions.json'
    if candidate.is_symlink() or decisions.is_symlink() or not decisions.is_file():
        raise ValueError('请明确指定核对候选目录。')
    tokens = read_decisions(decisions)
    if not tokens or len(set(tokens))!=len(tokens):
        raise ValueError('请逐条指定不重复的核对决定。')
    return audit(root,bridge,tokens,candidate=candidate)


def verify_copy(src, path, changed):
    """Stream the entire task store, including links, history and outbound queues."""
    schema = "SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name"
    with reader(path) as dst:
        if (list(src.execute(schema))!=list(dst.execute(schema))
                or dst.execute('PRAGMA foreign_key_check').fetchone()
                or dst.execute('PRAGMA integrity_check').fetchone()[0]!='ok'):
            raise ValueError('候选库结构或完整性检查失败。')
        for name, in src.execute("SELECT name FROM sqlite_master WHERE type='table'"):
            quoted = '"'+name.replace('"','""')+'"'
            # Staging uses SQLite backup; compare in primary-key order even for WITHOUT ROWID.
            keys = sorted((r['pk'], r['cid']+1) for r in src.execute(f'PRAGMA table_info({quoted})') if r['pk'])
            order = ','.join(str(pos) for _,pos in keys) or 'rowid'
            query = f'SELECT * FROM {quoted} ORDER BY {order}'
            for original, copy in zip_longest(src.execute(query),dst.execute(query)):
                if original is None or copy is None:
                    raise ValueError('候选库记录数量有变化。')
                if name=='todos' and original['id'] in changed:
                    if dict(copy)!=dict(original,status='todo',completed_at=None):
                        raise ValueError('候选库与确认的未完成状态不符。')
                elif original!=copy:
                    raise ValueError('候选库包含未确认的差异。')


def stage_completions(root, target, bridge, accepted):
    """Build a review-only task copy. It is not a runnable profile or an upgrade target."""
    root, target = Path(root).resolve(strict=True), Path(target).absolute()
    tokens = set(accepted)
    if not tokens or len(tokens)!=len(accepted):
        raise ValueError('请逐条指定不重复的核对决定。')
    if target.exists() or target.is_symlink() or target.resolve().is_relative_to(root):
        raise ValueError('核对候选库必须使用独立的新目录。')
    with TemporaryDirectory(dir=target.parent) as temp:
        candidate = Path(temp)/'review'
        candidate.mkdir(mode=0o700)
        path = candidate/'tasks.sqlite3'
        path.touch(mode=0o600)
        with reader(root/'tasks.sqlite3') as src, closing(sqlite3.connect(path)) as db:
            src.backup(db)
            db.row_factory = sqlite3.Row
            db.execute('PRAGMA foreign_keys=ON')
            links = bindings(db)
            problems, retired = legacy_state(root,'tasks',links)
            if problems or db.execute("SELECT 1 FROM apple_operations WHERE state NOT IN ('done','cancelled')").fetchone():
                raise ValueError('存在待处理的旧同步操作或映射冲突。')
            catalog = inventory('tasks',links,bridge)
            changes = approved_completions(db,links,retired,catalog,tokens)
            dirty = exists(db,'peer_dirty')
            with db:
                for uid in changes.values():
                    key = 'item:'+uid
                    tracked = dirty and db.execute('SELECT 1 FROM peer_dirty WHERE key=?',(key,)).fetchone()
                    if db.execute("UPDATE todos SET status='todo',completed_at=NULL WHERE id=? AND status='completed'",(uid,)).rowcount!=1:
                        raise ValueError('候选库状态变化。')
                    if dirty and not tracked:
                        db.execute('DELETE FROM peer_dirty WHERE key=?',(key,))
                if db.execute('PRAGMA foreign_key_check').fetchone() or db.execute('PRAGMA integrity_check').fetchone()[0]!='ok':
                    raise ValueError('候选库完整性检查失败。')
        decisions = candidate/'decisions.json'
        decisions.touch(mode=0o600)
        decisions.write_text(json.dumps(dict(version=1,acceptApple=sorted(tokens)),indent=2)+'\n')
        candidate.rename(target)
    return len(tokens)


def main():
    """Local operator tool. No implicit profile, permission requests, writeback or activation."""
    import argparse
    from business.eventkit.bridge import AppleCalendarBridge
    parser = argparse.ArgumentParser(description='只读核对旧 Apple 关联；不会切换正式数据。')
    parser.add_argument('business',type=Path,help='需核对的 business 目录')
    parser.add_argument('--decisions',type=Path,help='复核已有 decisions.json')
    parser.add_argument('--verify-candidate',type=Path,help='只读复验候选库所有表、核对决定与当前 Apple 原件')
    parser.add_argument('--candidate',type=Path,help='在新目录生成仅供核对的事务候选库')
    parser.add_argument('--accept-apple',action='append',default=[],help='逐条指定已确认的完成差异 token')
    parser.add_argument('--local-only',action='store_true',help='仅统计旧库绑定与未绑定数量，不访问 Apple。')
    args = parser.parse_args()
    if args.verify_candidate and (args.local_only or args.candidate or args.decisions or args.accept_apple):
        parser.error('复验候选库不能与其他操作混用。')
    if args.local_only:
        if args.decisions or args.candidate or args.accept_apple:
            parser.error('本地盘点不接受迁移操作。')
        print(json.dumps(local_inventory(args.business),indent=2))
        return
    if bool(args.candidate)!=bool(args.accept_apple) or (args.candidate and args.decisions):
        parser.error('生成候选库需同时提供 --candidate 和逐条 --accept-apple，不能与 --decisions 混用。')
    accepted = read_decisions(args.decisions) if args.decisions else []
    with closing(AppleCalendarBridge(helper_path=Path(__file__).with_name('eventkit')/'Alcor Apple Sync.app')) as bridge:
        if args.candidate:
            count = stage_completions(args.business,args.candidate,bridge,args.accept_apple)
            print(json.dumps({'changedInCandidate':count}))
        else:
            review = (verify_candidate(args.business,args.verify_candidate,bridge)
                      if args.verify_candidate else audit(args.business,bridge,accepted))
            print(json.dumps(dict(ready=review.ready,**review.report),ensure_ascii=False,indent=2))


if __name__ == '__main__':
    main()
