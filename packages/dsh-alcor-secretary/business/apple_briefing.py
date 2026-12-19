"""Explicit briefing actions on Mac. Old local outbox rules never gain EventKit write access."""
import json
from uuid import uuid4

from business.apple_provider import DOMAINS, digest, locator, native, STALE
from business.briefing.domain.actions import AdapterUnavailable


def scope(domain, mode):
    return 'eventkit:briefing:'+domain+':'+mode+':'


def legacy_links(domain, mode, local, row):
    """Reuse the manual adapter's scoped locator. An alias grants no source access."""
    prefix = scope(domain,mode)
    group,where = locator(domain,row)
    target = 'ekb:'+digest([prefix,group,where])
    links = {prefix+target:json.dumps([group,where]),
             prefix+'legacy:'+digest(local['id']):json.dumps(target)}
    if local.get('source_type')=='briefing':
        key = local.get('source_key')
        if not isinstance(key,str) or not key.strip():
            raise ValueError('旧简报来源标识缺失。')
        links[prefix+digest(key)] = json.dumps(target)
        extra = {k:local[k] for k in ('source_url','briefing_id','user_modified') if local.get(k) is not None}
        if extra:
            links[prefix+'extra:'+target] = json.dumps(extra)
    return links


class AppleBriefingAdapter:
    def __init__(self, sources, domain):
        self.sources = sources
        self.domain = domain
        self.db = sources.db
        self.task = domain=='tasks'

    def list_todos(self, include_completed=True):
        return [r for r in self.sources.rows('tasks',dict(include_completed=include_completed))
                if r['source_type']=='apple_reminder']

    def list_events(self):
        return self.sources.rows('calendar',{})

    def prefix(self):
        return scope(self.domain,self.sources.mode(self.domain))

    def read(self, key):
        row = self.db.execute('SELECT document FROM settings WHERE key=?',(key,)).fetchone()
        return json.loads(row[0]) if row else None

    def link(self, row, source_key=None, target=None):
        # The UI handle includes the current version. Persist only a scoped locator
        # so a completion or an edit in Apple doesn't break the briefing relation.
        domain,group,where = self.sources.handles[row['id']]
        if domain!=self.domain:
            raise PermissionError(STALE)
        prefix = self.prefix()
        target = target or 'ekb:'+digest([prefix,group,where])
        with self.db:
            self.db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)',
                            (prefix+target,json.dumps([group,where])))
            if source_key:
                self.db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)',
                                (prefix+digest(source_key),json.dumps(target)))
        return dict(row,id=target)

    def target(self, uid):
        if isinstance(uid,str) and not uid.startswith('ekb:'):
            uid = self.read(self.prefix()+'legacy:'+digest(uid))
        if not isinstance(uid,str) or not uid.startswith('ekb:'):
            raise AdapterUnavailable('旧简报关联需重新核对。')
        return uid

    def current(self, uid):
        uid = self.target(uid)
        link = self.read(self.prefix()+uid)
        if not link:
            raise AdapterUnavailable(STALE)
        group,where = link
        try:
            dest = self.sources.allowed(self.domain,group)[group]
            row = self.sources.lookup(self.domain,where)
        except PermissionError:
            raise
        except Exception as error:
            raise AdapterUnavailable(STALE) from error
        if not row:
            raise KeyError(uid)
        _,container,item = DOMAINS[self.domain]
        if (row['source_id']!=dest['source_id'] or row[container+'_id']!=dest['id']
                or row[item+'_id']!=where[item+'_id']
                or (not self.task and row['recurrence']['frequency']!='none'
                    and row['occurrence_date']!=where['occurrence_date'])):
            raise PermissionError(STALE)
        result = self.sources.remember(self.domain,row,self.sources.selected(self.domain)[group]['access']=='write')
        extra = self.read(self.prefix()+'extra:'+uid) or {}
        for key in ('source_url','briefing_id','user_modified'):
            if key in extra:
                result[key] = extra[key]
        return result

    def get(self, uid):
        if native(uid):
            # Explicitly linking a target selected from the current inventory.
            try:
                raw,dest,_ = self.sources.current(self.domain,uid)
            except ValueError as error:
                raise PermissionError(STALE) from error
            group = self.sources.handles[uid][1]
            return self.link(self.sources.remember(self.domain,raw,self.sources.selected(self.domain)[group]['access']=='write'))
        return dict(self.current(uid),id=uid)

    get_todo = get_event = get

    def find_briefing_sources(self, keys):
        for key in keys:
            uid = self.read(self.prefix()+digest(key))
            if uid:
                try:
                    return [dict(self.get(uid),source_key=key,user_modified=True)]
                except KeyError:
                    return []
        return []

    def has_source_tombstone(self, keys):
        return any(self.read(self.prefix()+digest(key)) for key in keys)

    def create(self, data, *, _briefing_key):
        if data.get('parent_id'):
            raise ValueError('请在父事务详情中添加 Alcor 子事务。')
        operation = 'briefing:'+digest([self.prefix(),_briefing_key])
        method,args = ('create_todo',dict(payload=data)) if self.task else ('create_event',data)
        saved = self.sources.owner.invoke(self.domain,method,args,operation)
        return self.link(saved,_briefing_key)

    create_todo = create_event = create

    def update(self, uid, row, patch):
        if self.task:
            method,args = 'update_todo',dict(todo_id=row['id'],payload=patch)
        else:
            method,args = 'update_event',dict(id=row['id'],patch=patch)
        saved = self.sources.owner.invoke(self.domain,method,args,str(uuid4()))
        return dict(self.link(saved,target=self.target(uid)),id=uid)

    def update_todo(self, uid, patch):
        row = self.current(uid)
        return dict(row,id=uid) if all(row.get(k)==v for k,v in patch.items()) else self.update(uid,row,patch)

    def sync_briefing_facts(self, uid, changes, baseline, force=False):
        row = self.current(uid)
        patch = {k:v for k,v in changes.items() if row.get(k)!=v}
        conflicts = {k:dict(current=row.get(k),source=v) for k,v in patch.items() if row.get(k)!=baseline.get(k)}
        if not patch or (conflicts and not force):
            return dict(row,id=uid),conflicts
        return self.update(uid,row,patch),{}
