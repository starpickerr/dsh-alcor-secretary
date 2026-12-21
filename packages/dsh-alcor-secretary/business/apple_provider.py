"""Direct EventKit strategy. Never store a second editable task/event or enqueue an export."""
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
import re
from pathlib import Path
import subprocess
import sys
import threading
from time import monotonic
from business import apple_fields
from business.apple_fields import instant

DOMAINS = {'tasks': ('reminders','list','reminder'), 'calendar': ('calendar','calendar','event')}
STALE = 'Apple 项目或权限已变化，请刷新后重新操作。'
UNKNOWN = '未能确认 Apple 写入结果，请刷新核对，勿重复提交。'


class ApplePermissionError(PermissionError):
    def __init__(self, domain, authorization, write):
        self.authorization = authorization
        title = 'Apple 提醒事项' if domain == 'tasks' else 'Apple 日历'
        outcome = '本次操作未执行' if write else '暂时无法读取'
        super().__init__(f'{title} 未获得完整访问权限，{outcome}。请在「数据来源」检查权限。')


def digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(',',':')).encode()).hexdigest()


def native(value):
    return isinstance(value, str) and value.startswith('ek:')


def source_color(group):
    color = group.get('color')
    return color if isinstance(color, str) and re.fullmatch(r'#[0-9a-fA-F]{6}', color) else None


def group_key(domain, group):
    return 'ek:' + digest([domain, group['source_id'], group['id']])


def locator(domain, row):
    _, container, item = DOMAINS[domain]
    group = group_key(domain, dict(id=row[container+'_id'],source_id=row['source_id']))
    where = {k:row[k] for k in (container+'_id',item+'_id')}
    if not all(where.values()):
        raise ValueError(STALE)
    if domain == 'calendar':
        where['occurrence_date'] = row['occurrence_date']
        if row.get('external_id'):
            where['external_id'] = row['external_id']
    return group,where


class AppleSources:
    def __init__(self, owner):
        self.owner = owner
        self.standalone = False
        self.db = owner.meta
        self.handles = OrderedDict()
        self.lock = None
        self._bridge = None
        self.watchers = {}
        self.revisions = dict.fromkeys(DOMAINS, 0)
        self.retry_after = {}
        self.system_defaults = {}

    @property
    def bridge(self):
        if self.standalone:
            raise PermissionError('Apple 来源由独立插件管理。')
        if not self._bridge:
            from business.eventkit.bridge import AppleCalendarBridge
            self._bridge = AppleCalendarBridge(helper_path=Path(__file__).with_name('eventkit')/'Alcor Apple Sync.app')
        return self._bridge

    def stop_watch(self, domain):
        watcher = self.watchers.pop(domain, None)
        if watcher:
            watcher[0].set()
        self.retry_after.pop(domain, None)

    def observe(self, domain):
        # Only the daily helper supports long-lived observers. A callback must never
        # touch SQLite, read records, or initiate another Apple operation.
        if sys.platform != 'darwin' or self.mode(domain) != 'daily':
            return
        watcher = self.watchers.get(domain)
        if watcher and watcher[1].is_alive() or monotonic() < self.retry_after.get(domain, 0):
            return
        stop = threading.Event()
        bridge = self.bridge
        def changed():
            if not stop.is_set():
                self.revisions[domain] += 1
        def listen():
            try:
                bridge.watch(changed, stop_event=stop, kind='reminder' if domain=='tasks' else 'calendar')
            except (OSError, RuntimeError):
                # Focus/manual refresh remain available if the helper is interrupted.
                changed()
        thread = threading.Thread(target=listen, name='alcor-apple-'+domain, daemon=True)
        self.watchers[domain] = (stop,thread)
        self.retry_after[domain] = monotonic()+30
        thread.start()

    def close(self):
        for domain in list(self.watchers):
            self.stop_watch(domain)
        if self._bridge:
            self._bridge.close()
        if self.lock:
            self.lock.close()

    def exclusive(self):
        # Also honored by already installed, older standalone Apple sync workers.
        if self.lock:
            return
        import fcntl
        directory = self.owner.root.parent / 'apple-sync'
        directory.mkdir(mode=0o700, exist_ok=True)
        lock = (directory/'.sync-worker.lock').open('a')
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            lock.close()
            raise PermissionError('旧版 Apple 同步仍在运行，请先停止同步并重启。') from error
        self.lock = lock

    def mode(self, domain):
        from business.eventkit.laboratory import policy
        config = policy()
        return 'daily' if config is None else config.get(DOMAINS[domain][0],'mock')

    def selection_key(self, domain, mode):
        return 'eventkit:'+domain+('' if mode=='daily' else ':'+mode)

    def selected(self, domain, mode=None):
        if self.standalone:
            return {}
        mode = mode or self.mode(domain)
        key = self.selection_key(domain, mode)
        row = self.db.execute('SELECT document FROM settings WHERE key=?', (key,)).fetchone()
        if not row and mode != 'daily':
            # Pre-isolation and migration snapshots used the unqualified key.
            # An explicit empty selection must not resurrect those rows.
            row = self.db.execute('SELECT document FROM settings WHERE key=?', ('eventkit:'+domain,)).fetchone()
        return {k:v for k,v in json.loads(row[0]).items() if v.get('mode','daily')==mode} if row else {}

    def legacy(self, domain):
        service = getattr(self.owner,domain)
        with service._connect() as db:
            bindings = db.execute("SELECT entity,local_id,document FROM apple_bindings").fetchall()
            pending = db.execute("SELECT COUNT(*) FROM apple_operations WHERE state IN ('pending','sending','uncertain')").fetchone()[0]
            changed = 0
            if domain == 'tasks':
                for entity, uid, document in bindings:
                    if entity != 'item':
                        continue
                    snapshot = json.loads(document).get('native') or {}
                    row = db.execute('SELECT status FROM todos WHERE id=?',(uid,)).fetchone()
                    if row and 'completed' in snapshot and (row[0]=='completed') != snapshot['completed']:
                        changed += 1
        return dict(bindings=len(bindings), pending=pending, completionDifferences=changed)

    def authorization(self, domain):
        op = 'reminder_status' if domain == 'tasks' else 'status'
        status = self.bridge.call(op).get('authorization', 'unknown')
        if status != 'full_access':
            self.stop_watch(domain)
        return status

    def catalog(self, domain, authorize=False):
        _, group, _ = DOMAINS[domain]
        prefix = 'reminder_' if domain == 'tasks' else ''
        status = self.authorization(domain)
        if authorize and status == 'not_determined':
            status = self.bridge.call(prefix+'request_access').get('authorization', 'unknown')
        if status != 'full_access':
            return status, {}
        response = self.bridge.call(prefix + ('lists' if prefix else 'calendars'))
        groups = response[group+'s']
        self.system_defaults[domain] = group_key(domain, dict(id=response.get('default_id'), source_id=response.get('default_source_id')))
        return 'full_access', {group_key(domain,g):g for g in groups if g.get('source_id') and g.get('id')}

    def settings(self, action, domain, group=None, access=None):
        if domain not in DOMAINS or action not in ('state','catalog','authorize','select','dismiss','privacy','default'):
            raise ValueError('未知的数据来源。')
        mode = self.mode(domain)
        selected = self.selected(domain,mode)
        legacy = self.legacy(domain)
        hint = 'eventkit:hint:'+mode+':'+domain
        if action == 'dismiss':
            with self.db:
                self.db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)', (hint, 'true'))
        dismissed = bool(self.db.execute('SELECT 1 FROM settings WHERE key=?', (hint,)).fetchone())
        if action == 'select' and access != 'write' and selected.get(group,{}).get('default'):
            raise PermissionError('请先更换默认存储位置，再断开或改为只读。')
        if action in ('catalog', 'authorize') or (action == 'select' and access != 'off') or (action == 'default' and group != 'local'):
            status, groups = self.catalog(domain, action == 'authorize')
        else:
            status, groups = self.authorization(domain), {}
        if action == 'privacy':
            if sys.platform != 'darwin' or mode == 'mock' or status not in ('denied', 'write_only'):
                raise PermissionError('当前状态无需打开系统设置。')
            pane = 'Reminders' if domain == 'tasks' else 'Calendars'
            try:
                subprocess.run(['/usr/bin/open', 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_'+pane],
                               check=True, timeout=5)
            except (OSError, subprocess.SubprocessError) as error:
                raise ValueError('请手动打开「系统设置 → 隐私与安全性」。') from error
        if action == 'default':
            if group != 'local' and (selected.get(group,{}).get('access') != 'write'
                                     or not groups.get(group,{}).get('writable') or mode == 'read'):
                raise PermissionError('默认来源不可写，请检查授权或选择本地存储。')
            for key, row in selected.items():
                row['default'] = key == group
        if action == 'select':
            if access == 'off':
                selected.pop(group, None)
            else:
                if legacy['bindings'] or legacy['pending']:
                    raise PermissionError('旧版关联或待确认操作尚未对账，未切换数据源。')
                self.exclusive()
                if group not in groups or access not in ('read','write') or (access=='write' and not groups[group]['writable']):
                    raise PermissionError(STALE)
                selected[group] = dict(access=access, mode=mode, title=groups[group]['title'], source=groups[group]['source'],
                                       color=source_color(groups[group]),
                                       default=selected.get(group,{}).get('default',False))
        if action in ('select','default'):
            if mode != self.mode(domain):
                raise PermissionError(STALE)
            with self.db:
                self.db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)',(self.selection_key(domain,mode),json.dumps(selected)))
            if not selected:
                self.stop_watch(domain)
        if action == 'select':
            for uid, (owner, _, _) in list(self.handles.items()):
                if owner == domain:
                    del self.handles[uid]
        return dict(authorization=status, mode=mode, dismissed=dismissed, legacy=legacy, selected=selected,
                    groups=[dict(id=k,title=g['title'],source=g['source'],writable=g['writable']) for k,g in groups.items()])

    def groups(self, domain):
        return [dict(id=k,name=v['title'],color=v.get('color') or '#5080CA',apple=dict(direct=True, source_name=v['source'],
                     default=v.get('default',False),revision=self.revisions[domain],
                     can_modify=v['access']=='write',can_delete=False,can_rename=False))
                for k,v in self.selected(domain).items()]

    def allowed(self, domain, group=None, write=False):
        selected = self.selected(domain)
        keys = [group] if group else list(selected)
        if not keys or any(k not in selected or write and selected[k]['access'] != 'write' for k in keys):
            raise PermissionError('该 Apple 来源未启用或仅允许读取。')
        self.exclusive()
        authorization, catalog = self.catalog(domain)
        if authorization != 'full_access':
            raise ApplePermissionError(domain, authorization, write)
        if any(k not in catalog or write and not catalog[k]['writable'] for k in keys):
            raise PermissionError(STALE)
        return {k:catalog[k] for k in keys}

    def remember(self, domain, row, writable):
        group,where = locator(domain,row)
        # Versioned handles prevent an old click from completing the next occurrence.
        uid = 'ek:' + digest([domain,row])
        self.handles[uid] = (domain,group,where)
        self.handles.move_to_end(uid)
        if len(self.handles)>50000:
            self.handles.popitem(last=False)
        out = apple_fields.to_organizer(domain, row, uid, group, writable)
        if domain=='tasks':
            tags = self.db.execute('SELECT document FROM settings WHERE key=?',(self.tag_key(row),)).fetchone()
            out['tags'] = json.loads(tags[0]) if tags else []
            key = 'eventkit:extensions:'+self.mode(domain)+':'+digest([row['source_id'],row['list_id'],row['reminder_id']])
            extra = self.db.execute('SELECT document FROM settings WHERE key=?',(key,)).fetchone()
            if extra:
                data = json.loads(extra[0])
                out['apple']['history_count'] = len(data.get('history',[]))
                out['apple']['delivery_paused'] = bool(data.get('delivery',{}).get('config',{}).get('primary'))
        return out

    def tag_key(self, row):
        return 'eventkit:tags:' + digest([row['source_id'],row['list_id'],row['reminder_id']])

    def rows(self, domain, args):
        selected = self.selected(domain)
        group = args.get('category_id')
        if not selected or group and not native(group):
            return []
        _, container, item = DOMAINS[domain]
        groups = self.allowed(domain,group)
        self.observe(domain)
        ids = [g['id'] for g in groups.values()]
        if domain == 'calendar':
            now = datetime.now(timezone.utc)
            start = instant(args['start']) if args.get('start') else now-timedelta(days=30)
            end = instant(args['end']) if args.get('end') else now+timedelta(days=90)
            if not timedelta(0)<end-start<=timedelta(days=370):
                raise ValueError('请选择不超过 370 天的日程范围。')
            response = self.bridge.call('events',calendar_ids=ids,start=start.isoformat(),end=end.isoformat())
        else:
            response = self.bridge.call('reminders',list_ids=ids)
        if set(response['successful_'+container+'_ids']) != set(ids) or response['failed_'+container+'_ids']:
            raise ValueError('部分 Apple 来源读取失败，请刷新。')
        result = []
        for row in response[item+'s']:
            key = group_key(domain,dict(id=row[container+'_id'],source_id=row['source_id']))
            if key not in groups:
                raise PermissionError(STALE)
            if domain == 'tasks':
                day = row.get('due_on')
                if row['completed'] and args.get('include_completed') is False:
                    continue
                if args.get('start') and (not day or day<args['start']) or args.get('end') and (not day or day>=args['end']):
                    continue
            record = self.remember(domain,row,selected[key]['access']=='write' and groups[key]['writable'])
            record['list_name'] = groups[key]['title']
            record['apple']['source_name'] = groups[key]['source']
            result.append(record)
        return result

    def current(self, domain, uid, write=False):
        if uid not in self.handles or self.handles[uid][0] != domain:
            raise ValueError(STALE)
        _, group, where = self.handles[uid]
        destination = self.allowed(domain,group,write)[group]
        row = self.lookup(domain,where)
        if not row or 'ek:'+digest([domain,row]) != uid or (write and not row['writable']):
            raise ValueError(STALE)
        return row, destination, where

    def lookup(self, domain, where):
        op = 'reminder_lookup' if domain=='tasks' else 'lookup'
        return self.bridge.call(op,**where)[DOMAINS[domain][2]]

    def submit(self, op, payload, operation):
        if not isinstance(operation,str) or not operation:
            raise ValueError('Apple 写入需要唯一操作标识。')
        # Retain only compact deduplication digests, not titles, notes or scan histories.
        key = 'eventkit:op:'+digest(operation)
        directory = self.owner.root/'native-receipts'
        directory.mkdir(mode=0o700, exist_ok=True)
        path = directory/(digest(operation)+'.json')
        binding = digest([op,payload,operation])
        with self.db:
            inserted = self.db.execute('INSERT OR IGNORE INTO settings VALUES (?,?)',(key,json.dumps(binding)))
            if not inserted.rowcount:
                raise ValueError('此操作已提交过，请刷新核对结果。')
        try:
            result = self.bridge.call(op, **payload,receipt_file=str(path),receipt_binding=binding)
        except Exception as error:
            if getattr(error,'native_no_side_effects',False):
                raise
            raise ValueError(UNKNOWN) from error
        # Keep native evidence until a fresh lookup and local extension writes
        # succeed. An ambiguous response must not erase the only recovery record.
        return result, path

    def mutate(self, domain, method, args, operation):
        task = domain == 'tasks'
        _, container, item = DOMAINS[domain]
        creating = method in ('create_event','create_todo')
        completing = method == 'complete_todo'
        patch = args.get('payload',{}) if task else args if creating else args.get('patch',{})
        group = patch.get('category_id')
        old = None
        if creating:
            destination = self.allowed(domain,group,True)[group]
            payload = {container+'_id':destination['id'],'expected_absent':True}
        else:
            uid = args['todo_id' if task else 'id']
            old,destination,where = self.current(domain,uid,True)
            if group and group != group_key(domain,destination):
                raise ValueError('请在 Apple 中移动项目，不会复制到本地。')
            payload = dict(where,expected_snapshot=old,require_exact_identity=True)
        payload['expected_source_id'] = destination['source_id']
        if completing:
            wanted = args.get('completed',True)
            if type(wanted) is not bool or wanted==old['completed']:
                raise ValueError(STALE)
            payload['completed'] = wanted
            if old.get('due_on'):
                payload['occurrence_on'] = old['due_on']
            op = 'reminder_complete'
        else:
            op = 'reminder_upsert' if task else 'upsert'
            payload['expected_destination_snapshot'] = destination
            payload.update(apple_fields.to_eventkit(domain,old,patch))
        result, receipt = self.submit(op,payload,operation)
        try:
            saved = result[item]
            check = {container+'_id':destination['id'],item+'_id':saved[item+'_id']}
            if (not saved[item+'_id'] or saved[container+'_id']!=destination['id']
                    or saved['source_id']!=destination['source_id']):
                raise ValueError(UNKNOWN)
            if old and saved[item+'_id']!=old[item+'_id'] and (task or old['recurrence']['frequency']=='none'):
                raise ValueError(UNKNOWN)
            if not task:
                check['occurrence_date'] = saved['occurrence_date']
            fresh = self.lookup(domain,check)
            if (not fresh or fresh['source_id'] != destination['source_id']
                    or any(fresh[k]!=v for k,v in check.items())):
                raise ValueError(UNKNOWN)
            if completing:
                snapshot = result['completed_snapshot']
                if (snapshot['completed'] is not wanted or
                        any(snapshot.get(k)!=old.get(k) for k in ('source_id','list_id','reminder_id','due_on'))):
                    raise ValueError(UNKNOWN)
                advanced = (wanted and old['recurrence']['frequency']!='none' and old.get('due_on')
                            and (fresh.get('due_on') or '')>old['due_on'])
                if fresh['completed'] is not wanted and not advanced:
                    raise ValueError(UNKNOWN)
            elif not apple_fields.confirmed(domain,payload,fresh):
                raise ValueError(UNKNOWN)
        except Exception as error:
            raise ValueError(UNKNOWN) from error
        if task and 'tags' in patch:
            with self.db:
                key = self.tag_key(fresh)
                if patch['tags']:
                    self.db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)',(key,json.dumps(patch['tags'])))
                else:
                    self.db.execute('DELETE FROM settings WHERE key=?',(key,))
        projected = self.remember(domain,fresh,True)
        receipt.unlink(missing_ok=True)
        return projected

    def delete(self, domain, uid, operation_id, scope='this', snapshot=None):
        if scope not in ('this','future') or domain=='tasks' and scope!='this':
            raise ValueError('未知的删除范围。')
        row, destination, where = self.current(domain,uid,True)
        proof = digest([domain,operation_id,scope,row,destination])
        if snapshot is None:
            return dict(id=uid,snapshot=proof,scope=scope,operation_id=operation_id,
                        targets=[dict(id=uid,title=row['title'],recurring=row['recurrence']['frequency']!='none')])
        if snapshot!=proof:
            raise ValueError(STALE)
        payload = dict(where,expected_snapshot=row,expected_source_id=destination['source_id'],
                       require_exact_identity=True,require_match=True,delete_write_version=1,series=scope=='future')
        result, receipt = self.submit('reminder_delete' if domain=='tasks' else 'delete',payload,operation_id)
        try:
            if result.get('deleted') is not True or self.lookup(domain,where):
                raise ValueError(UNKNOWN)
        except Exception as error:
            raise ValueError(UNKNOWN) from error
        if domain=='tasks':
            with self.db:
                self.db.execute('DELETE FROM settings WHERE key=?',(self.tag_key(row),))
        self.handles.pop(uid,None)
        receipt.unlink(missing_ok=True)
        return dict(deleted=True,status='deleted')

    def invoke(self, domain, method, args, request_id, reminders, local):
        if any(native(args.get(k)) for k in ('parent_id','prerequisite_id','series_id')):
            raise ValueError('此操作仅适用于本地项目。')
        if domain=='tasks' and method=='change_todo_status' and native(args.get('todo_id')):
            if args.get('status') not in ('todo','completed'):
                raise ValueError('Apple 提醒只支持完成或未完成。')
            args = dict(todo_id=args['todo_id'],completed=args['status']=='completed')
            method = 'complete_todo'
        if method == 'categories':
            return local()+self.groups(domain)
        if method in ('list_todos','list_todos_focus','list_events'):
            items = [] if native(args.get('category_id')) else local()
            return items+self.rows(domain,args)
        task = domain=='tasks'
        uid = args.get('todo_id' if task else 'id')
        fields = args.get('payload') if task else args.get('patch')
        if fields is not None and not isinstance(fields,dict):
            raise ValueError('请提供有效的项目字段。')
        group = (fields or {}).get('category_id') or args.get('category_id')
        if method in ('create_todo','create_event') and native((fields or args).get('id')):
            raise ValueError('不能指定 Apple 项目标识。')
        if native(uid):
            if method=='get_category':
                return next(g for g in self.groups(domain) if g['id']==uid)
            if method == ('get_todo' if task else 'get_event'):
                row, destination, _ = self.current(domain,uid)
                return self.remember(domain,row,self.selected(domain)[group_key(domain,destination)]['access']=='write')
            if method not in (('complete_todo','update_todo') if task else ('update_event',)):
                raise ValueError('该操作不适用于 Apple 项目。')
        elif native(group):
            if method == 'get_category':
                return next(g for g in self.groups(domain) if g['id']==group)
            if method != ('create_todo' if task else 'create_event'):
                raise ValueError('不能跨数据来源移动项目。')
        else:
            return local()
        if reminders and any(reminders.values()):
            raise ValueError('直连 Apple 项目暂不支持消息通道提醒。')
        return self.mutate(domain,method,args,request_id)


class MacAppleSources(AppleSources):
    """EventKit owns the originals; Alcor stores extensions and permissions."""

    def __init__(self, owner):
        super().__init__(owner)
        from business.apple_subtasks import AppleSubtasks
        self.subtasks = AppleSubtasks(self)
        self.inventory = {}
        self.legacy_counts = {}

    def legacy(self, domain):
        from business.apple_reconcile import exists, reader
        path = self.owner.root/(domain+'.sqlite3')
        result = dict(stored=0,bindings=0,pending=0,completionDifferences=0)
        if path.exists():
            table = 'todos' if domain == 'tasks' else 'calendar_events'
            with reader(path) as db:
                if exists(db,table):
                    result['stored'] = db.execute('SELECT COUNT(*) FROM '+table).fetchone()[0]
                if exists(db,'apple_bindings'):
                    result['bindings'] = db.execute('SELECT COUNT(*) FROM apple_bindings').fetchone()[0]
                if exists(db,'apple_operations'):
                    result['pending'] = db.execute("SELECT COUNT(*) FROM apple_operations WHERE state IN ('pending','sending','uncertain')").fetchone()[0]
        return result

    def catalog(self, domain, authorize=False):
        mode = self.mode(domain)
        status, groups = super().catalog(domain,authorize)
        if mode != self.mode(domain):
            raise PermissionError(STALE)
        self.legacy_counts[domain] = self.legacy(domain)
        self.inventory[domain] = (mode,self.revisions[domain],status,groups)
        return status,groups

    def selected(self, domain, mode=None):
        mode = mode or self.mode(domain)
        cached = self.inventory.get(domain)
        if not cached or cached[:2] != (mode,self.revisions[domain]):
            self.catalog(domain)
        _,_,status,groups = self.inventory[domain]
        if status != 'full_access':
            return {}
        # Respect previous opt-outs, read-only migrations and Dev mode limits.
        # A fresh Mac profile uses the system inventory without a setup wizard.
        saved = super().selected(domain,mode)
        explicit = bool(saved) or self.db.execute('SELECT 1 FROM settings WHERE key=?',
                                                  (self.selection_key(domain,mode),)).fetchone()
        legacy = self.legacy_counts[domain]
        if legacy['bindings'] or legacy['pending']:
            return {}
        return {key:dict(title=row['title'],source=row['source'],mode=mode,color=source_color(row),
                         default=key == self.system_defaults.get(domain),
                         access='write' if mode!='read' and row['writable'] and
                         (not explicit or saved[key]['access']=='write') else 'read')
                for key,row in groups.items() if not explicit or key in saved}

    def rows(self, domain, args):
        if args.get('category_id') and not native(args['category_id']):
            raise PermissionError('请选择 Apple 中的清单或日历。')
        if not self.selected(domain):
            status = self.inventory[domain][2]
            if status != 'full_access':
                raise ApplePermissionError(domain,status,False)
            return []
        if domain != 'tasks':
            return super().rows(domain,args)
        # Filter after joining: a dated child can have an undated or completed parent.
        roots = super().rows(domain,{'category_id':args.get('category_id')})
        result = []
        for row in self.subtasks.join(roots):
            if args.get('include_completed') is False and row['status']=='completed':
                continue
            day = row.get('due_on')
            if args.get('start') and (not day or day<args['start']) or args.get('end') and (not day or day>=args['end']):
                continue
            result.append(row)
        return result

    def delete(self, domain, uid, operation_id, scope='this', snapshot=None):
        if domain=='tasks' and scope=='this':
            if self.subtasks.is_child(uid):
                return self.subtasks.delete(uid,operation_id,snapshot)
            if uid in self.handles and self.handles[uid][0]=='tasks':
                key,edges = self.subtasks.hierarchy(self.handles[uid][1])
                identity = self.subtasks.identity(uid)
                if self.subtasks.load(uid) or any(parent==identity for parent,_ in edges.values()):
                    raise ValueError('请先处理此提醒下的子事务。')
                result = super().delete(domain,uid,operation_id,scope,snapshot)
                if result.get('deleted') and identity in edges:
                    del edges[identity]
                    with self.db:
                        self.db.execute('UPDATE settings SET document=? WHERE key=?',(json.dumps(edges),key))
                return result
        return super().delete(domain,uid,operation_id,scope,snapshot)

    def briefing_rows(self, domain, window):
        mode = self.mode(domain)
        if mode not in ('daily','mock') and not self.bridge.auto_allowed(DOMAINS[domain][0]):
            raise PermissionError('Dev 未允许后台读取 Apple 数据。')
        bounds = dict(start=window['start'],end=window['end']) if domain=='calendar' else {}
        for row in self.rows(domain,bounds):
            # EventKit provides the modification instant, not an Alcor creation date.
            if row.get('updated_at'):
                yield dict(row,created_at=row['updated_at'])

    def settings(self, action, domain, group=None, access=None):
        if domain not in DOMAINS or action == 'default':
            raise ValueError('Mac 使用系统默认提醒清单和日历。')
        if action == 'select':
            status, groups = self.catalog(domain)
            selected = self.selected(domain)
            legacy = self.legacy(domain)
            if status != 'full_access' or legacy['pending'] or legacy['bindings']:
                raise PermissionError('请先检查 Apple 权限和旧版关联。')
            if group not in groups or access not in ('off','read','write'):
                raise PermissionError(STALE)
            mode = self.inventory[domain][0]
            if mode != self.mode(domain):
                raise PermissionError(STALE)
            if access == 'off':
                selected.pop(group,None)
            else:
                if access == 'write' and (not groups[group]['writable'] or mode=='read'):
                    raise PermissionError(STALE)
                selected[group] = dict(mode=mode,access=access)
            with self.db:
                # Do not persist the system default or duplicate list metadata.
                rules = {key:dict(mode=mode,access=v['access']) for key,v in selected.items()}
                self.db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)',
                                (self.selection_key(domain,mode),json.dumps(rules)))
            if not selected:
                self.stop_watch(domain)
            self.revisions[domain] += 1
            action = 'catalog'
        result = super().settings('catalog' if action == 'state' else action, domain)
        result['selected'] = self.selected(domain)
        result['appleOnly'] = True
        return result

    def invoke(self, domain, method, args, request_id, reminders, local):
        if method == 'catalog':
            return local()
        if method == 'categories':
            return self.groups(domain)
        if method in ('list_todos','list_todos_focus','list_events'):
            return self.rows(domain,args)
        task = domain == 'tasks'
        if method == ('create_todo' if task else 'create_event'):
            fields = args.get('payload',{}) if task else args
            if not isinstance(fields,dict):
                raise ValueError('请提供有效的项目字段。')
            if task and fields.get('parent_id'):
                payload = dict(fields)
                parent = payload.pop('parent_id')
                return self.subtasks.invoke('add_subtask',dict(parent_id=parent,payload=payload),request_id,reminders)
            if not fields.get('category_id'):
                status, groups = self.catalog(domain)
                if status != 'full_access':
                    raise ApplePermissionError(domain,status,True)
                group = self.system_defaults.get(domain)
                if group not in groups or self.selected(domain).get(group,{}).get('access') != 'write':
                    raise PermissionError('Apple 系统默认清单或日历不可写，请检查系统默认设置和访问权限。')
                fields = dict(fields,category_id=group)
                args = dict(args,payload=fields) if task else fields
        if task and (method=='add_subtask' or self.subtasks.is_child(args.get('todo_id'))):
            return self.subtasks.invoke(method,args,request_id,reminders)
        if task and method=='update_todo' and (args.get('payload') or {}).get('repeat_frequency','none')!='none':
            if self.subtasks.resolve(args['todo_id'])[1]:
                raise ValueError('含子事务的提醒不能设为重复。')
        if task and method == 'get_category':
            args = dict(args,todo_id=args.get('category_id'))
        def unsupported():
            raise PermissionError('Mac 使用 Apple 提醒事项和日历，不支持此操作。')
        result = super().invoke(domain,method,args,request_id,reminders,unsupported)
        if task and method in ('get_todo','complete_todo','change_todo_status','update_todo'):
            self.subtasks.project(result,self.subtasks.load(result['id']))
        return result
