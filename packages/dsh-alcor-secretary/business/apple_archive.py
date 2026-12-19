"""Read-only desktop view of unbound, pre-EventKit local originals.

Not an Apple data source. Never open a writable task/calendar service, grant
access to a cached Apple snapshot, schedule notifications or feed a briefing.
"""
import json

from business.apple_fields import instant
from business.apple_provider import ApplePermissionError, native
from business.apple_reconcile import exists, reader

LABEL = '旧版本地（只读）'
RIGHTS = dict(legacy_local=True,direct=True,can_modify=False,can_delete=False,can_rename=False,
              default=False,source_name=LABEL,revision=0)
LISTS = {'tasks':'todos', 'calendar':'calendar_events'}


def group_id(domain):
    return 'legacy-local:'+domain


class DesktopArchive:
    """Join only interactive read endpoints. Internal source APIs remain Apple-only."""
    def __init__(self, owner):
        self.owner = owner

    def rows(self, domain, args, uid=None, probe=False):
        task = domain=='tasks'
        table = LISTS[domain]
        path = self.owner.root/(domain+'.sqlite3')
        if not path.exists() or args.get('category_id') not in (None,'',group_id(domain)):
            return []
        archived = {r[0] for r in self.owner.meta.execute('SELECT id FROM projection WHERE archived=1 AND kind=?',
                                                         ('task' if task else 'event',))}
        start,end = args.get('start'),args.get('end')
        result = []
        with reader(path) as db:
            if not exists(db,table):
                return []
            # Only the explicitly portable display fields. Never return delivery
            # routes, operation payloads, external bindings or Apple snapshots.
            from business.peer_organizer import TASK, EVENT
            available = {r[1] for r in db.execute('PRAGMA table_info('+table+')')}
            fields = ['id'] if probe else ['id','created_at','updated_at',*(TASK if task else EVENT)]
            select = ','.join('t.'+k for k in fields if k in available)
            sql = f"SELECT {select} FROM {table} t WHERE t.id NOT LIKE 'ek:%'"
            if 'source_type' in available:
                sql += " AND coalesce(t.source_type,'') NOT IN ('apple_reminder','apple_calendar')"
            if 'apple_data' in available:
                sql += """ AND CASE WHEN t.apple_data IS NULL OR t.apple_data='' THEN 1
                                WHEN json_valid(t.apple_data) THEN
                                    coalesce(json_extract(t.apple_data,'$.native_managed'),0)=0
                                    AND json_extract(t.apple_data,'$.native_snapshot') IS NULL
                                ELSE 0 END"""
            if exists(db,'apple_bindings'):
                sql += " AND NOT EXISTS(SELECT 1 FROM apple_bindings a WHERE a.entity='item' AND a.local_id=t.id)"
            if exists(db,'apple_operations'):
                sql += " AND NOT EXISTS(SELECT 1 FROM apple_operations a WHERE a.entity='item' AND a.local_id=t.id AND a.state NOT IN ('done','cancelled'))"
            if task and exists(db,'peer_received_tasks'):
                sql += " AND NOT EXISTS(SELECT 1 FROM peer_received_tasks a WHERE a.todo_id=t.id)"
            if uid is not None:
                sql += ' AND t.id=?'
            for raw in db.execute(sql,(uid,) if uid is not None else ()):
                if raw['id'] in archived:
                    continue
                if probe:
                    return [True]
                row = dict(raw,category_id=group_id(domain),list_name=LABEL,source_type='legacy_local',
                           apple=dict(RIGHTS),can_add_subtask=False)
                if task:
                    if args.get('include_completed') is False and row.get('status') in ('completed','cancelled'):
                        continue
                    day = row.get('due_on')
                    if (start and (not day or day<start)) or (end and (not day or day>=end)):
                        continue
                    for key in ('tags','checklist','repeat_days'):
                        row[key] = json.loads(row.get(key) or '[]')
                elif ((start and instant(row['end_at'])<=instant(start)
                       and not row['start_at']==row['end_at']==start) or
                      (end and instant(row['start_at'])>=instant(end))):
                    continue
                result.append(row)
        if task and uid is None:
            # Do not disclose an inaccessible parent's identifier or orphan
            # visible children under a record that the desktop cannot render.
            ids = {row['id'] for row in result}
            for row in result:
                if row.get('parent_id') not in ids:
                    row['parent_id'] = None
        return result

    def invoke(self,domain,method,arguments=None,**options):
        args = arguments or {}
        def direct():
            return self.owner.invoke(domain,method,arguments,**options)
        if domain not in LISTS:
            return direct()
        task = domain=='tasks'
        if method == ('get_todo' if task else 'get_event'):
            uid = args.get('todo_id' if task else 'id')
            if uid and not native(uid):
                local = self.rows(domain,{},uid)
                if local:
                    return local[0]
        if method=='categories':
            groups = direct()
            if self.rows(domain,{},probe=True):
                groups.append(dict(id=group_id(domain),name=LABEL,color='#818896',apple=dict(RIGHTS)))
            return groups
        if method in (('list_todos','list_todos_focus') if task else ('list_events',)):
            local = self.rows(domain,args)
            if args.get('category_id')==group_id(domain):
                return local
            try:
                return direct()+local
            except ApplePermissionError as error:
                if not local:
                    raise
                for row in local:
                    row['apple']['authorization'] = error.authorization
                return local
        return direct()

    def source_tasks(self):
        local = self.rows('tasks',{})
        try:
            return self.owner.source_tasks()+local
        except ApplePermissionError:
            if not local:
                raise
            return local

    def range(self,domain,action,**args):
        result = self.owner.apple_source(action,domain,**args)
        result['rows'].extend(self.rows(domain,args))
        return result
