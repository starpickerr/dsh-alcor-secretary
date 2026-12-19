"""Private, workspace-scoped declarations. The DSH Host supplies actor and identity."""
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sqlite3
from uuid import uuid4

from business.memory_text import (TYPES, SENSITIVE, estimate, extract, fingerprint,
                                  preference_group, relevant_preference_keys, subject, tokens)

SWITCHES = ('enabled','autoCapture','autoRecall','history','autoArchive','temporary')
BUDGETS = dict(core=250,dynamic=500,background=800)
FIELDS = {'type','scope','text','key','pinned','expiresAt','status'}
METHODS = {
    'owner': {'settings','configure','list','get','save','update','forget','clear','prune','usage'},
    'agent': {'settings','configure','list','get','save','update','forget','clear','prune','usage'},
    'hook': {'settings','capture','recall','record'},
}


def stamp():
    return datetime.now(timezone.utc).isoformat(timespec='microseconds').replace('+00:00','Z')


def bounded(n, low, high):
    if type(n) is not int or not low<=n<=high:
        raise ValueError('记忆请求数值超出范围。')
    return n


def label(value, size=256):
    if not isinstance(value,str) or not value.strip() or len(value)>size or any(ord(c)<32 for c in value):
        raise ValueError('记忆字段缺失或格式无效。')
    return value.strip()


def scope_of(value, session):
    value = label(value,160)
    if value=='workspace' or (session and value=='session:'+session):
        return value
    if not re.fullmatch(r'(?:course|project):\S.*',value) or SENSITIVE.search(value):
        raise ValueError('请选择本工作区内的有效作用范围。')
    return value


def expires(value):
    if value is None:
        return None
    try:
        dt = datetime.fromisoformat(label(value,40).replace('Z','+00:00'))
        if dt.tzinfo:
            return dt.astimezone(timezone.utc).isoformat(timespec='microseconds').replace('+00:00','Z')
    except (ValueError,OverflowError):
        pass
    raise ValueError('有效期限必须提供时区。')


def public(r, now):
    result = {k:r[k] for k in r.keys() if k not in ('workspace','fingerprint')}
    result['pinned'] = bool(result['pinned'])
    if result['expiresAt'] and result['expiresAt']<=now:
        result['status']='expired'
    return result


class MemoryStore:
    def __init__(self, root):
        self.path = Path(root)/'memory.sqlite3'
        self._db = None

    @property
    def db(self):
        if self._db is None:
            if self.path.is_symlink():
                raise ValueError('记忆库路径无效。')
            if not self.path.exists():
                self.path.touch(mode=0o600,exist_ok=True)
            db = sqlite3.connect(self.path,isolation_level=None,timeout=10)
            try:
                db.row_factory = sqlite3.Row
                db.execute('PRAGMA foreign_keys=ON')
                db.execute('PRAGMA secure_delete=ON')
                version = db.execute('PRAGMA user_version').fetchone()[0]
                if version==0:
                    db.executescript(Path(__file__).with_name('memory_schema.sql').read_text(encoding='utf-8'))
                elif version==1:
                    db.execute('BEGIN IMMEDIATE')
                    if db.execute('PRAGMA user_version').fetchone()[0]==1:
                        for table in ('measurements','activity'):
                            db.execute(f'ALTER TABLE {table} ADD COLUMN actualInputTokens INTEGER')
                            db.execute(f'ALTER TABLE {table} ADD COLUMN actualOutputTokens INTEGER')
                        db.execute('CREATE INDEX IF NOT EXISTS preference_recall ON memories(workspace,scope,type,status,pinned DESC,updatedAt DESC)')
                        db.execute('PRAGMA user_version=2')
                    db.commit()
                elif version!=2:
                    raise ValueError('记忆数据来自更高版本。')
            except Exception:
                db.close()
                raise
            self._db = db
        return self._db

    def close(self):
        if self._db is not None:
            self._db.close()
            self._db = None

    def settings(self):
        defaults = dict.fromkeys(SWITCHES,False)
        defaults.update(blockedTypes=[],revision=0)
        if self._db is None and not self.path.exists():
            return defaults
        row = self.db.execute('SELECT document FROM preferences WHERE singleton=1').fetchone()
        if row:
            defaults.update(json.loads(row[0]))
        return defaults

    def configure(self, current, patch, revision=None):
        if revision is not None and bounded(revision,0,2**53-1)!=current['revision']:
            raise ValueError('记忆设置已变化，请刷新后重试。')
        if not isinstance(patch,dict) or not patch or patch.keys()-set(SWITCHES)-{'blockedTypes'}:
            raise ValueError('记忆设置无效。')
        for k,v in patch.items():
            if k=='blockedTypes':
                if not isinstance(v,list) or len(v)>len(TYPES) or any(t not in TYPES for t in v):
                    raise ValueError('记忆类型无效。')
            elif type(v) is not bool:
                raise ValueError('记忆开关无效。')
        new = {**current,**patch,'revision':current['revision']+1}
        self.db.execute('INSERT OR REPLACE INTO preferences VALUES (1,?)',(json.dumps(new),))
        return new

    def invoke(self, *, method, actor, args=None, workspaceId='', sessionId='', temporary=False, topicScope='workspace'):
        if actor not in METHODS or method not in METHODS[actor] or type(temporary) is not bool:
            raise PermissionError('不允许访问私人记忆。')
        if args is None:
            args = {}
        if not isinstance(args,dict):
            raise ValueError('记忆参数无效。')
        if actor!='owner' or sessionId:
            label(sessionId,512)
        if method=='settings':
            if actor!='hook' or not args.get('recalled'):
                return self.settings()
            # Do not expose a new content API. Recheck only the exact short list
            # selected for this turn, in a consistent snapshot with preferences.
            label(workspaceId,512)
            rows=args['recalled']
            if not isinstance(rows,list) or len(rows)>32:
                raise ValueError('记忆核对范围无效。')
            scope=scope_of(args.get('scope') or 'workspace',sessionId)
            if not self.path.exists():
                return dict(self.settings(),recalledValid=False)
            db=self.db
            db.execute('BEGIN')
            try:
                prefs=self.settings()
                now=stamp()
                def available(record):
                    if not isinstance(record,dict) or set(record)!={'id','version'}:
                        return False
                    row=db.execute('''SELECT type FROM memories WHERE workspace=? AND id=? AND version=?
                        AND scope IN (?,?,?) AND status='confirmed' AND (expiresAt IS NULL OR expiresAt>?)''',
                        (workspaceId,label(record['id']),bounded(record['version'],1,2**53-1),
                         scope,'workspace','session:'+sessionId,now)).fetchone()
                    return row is not None and row['type'] not in prefs['blockedTypes']
                valid=bool(prefs['enabled'] and prefs['autoRecall'] and not temporary and not prefs['temporary']
                           and all(available(record) for record in rows))
                return dict(prefs,recalledValid=valid)
            finally:
                db.rollback()
        if method!='configure':
            label(workspaceId,512)
        # No file, index, activity or write lock for disabled hooks.
        if actor=='hook' and not self.path.exists():
            return self._skip(method)
        write = method not in ('list','get','usage')
        db = self.db
        db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
        try:
            prefs = self.settings()
            if method=='configure':
                result = self.configure(prefs,**args)
            elif temporary or prefs['temporary'] or (not prefs['enabled'] and actor!='owner'):
                if actor!='hook':
                    raise PermissionError('长期记忆已关闭或当前为临时对话。')
                result = self._skip(method)
            else:
                result = self._dispatch(method,args,actor,workspaceId,sessionId,prefs,topicScope)
            db.commit()
            return result
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def _skip(method):
        if method=='capture':
            return dict(saved=0,items=[])
        if method=='recall':
            return dict(items=[],estimatedTokens=dict.fromkeys(BUDGETS,0),cacheHits=0)
        return dict(recorded=False)

    def _dispatch(self, method, args, actor, workspace, session, prefs, topic):
        now = stamp()
        if method=='capture':
            if not prefs['autoCapture']:
                return self._skip(method)
            data = extract(args.get('text'),scope_of(args.get('scope','workspace'),session),now)
            if not data or data['type'] in prefs['blockedTypes']:
                return self._skip(method)
            before = self.db.total_changes
            row = self.save(workspace,session,data,source='auto')
            if before==self.db.total_changes:
                return self._skip(method)
            self._record(workspace,'capture','background',count=1)
            return dict(saved=1,items=[row])
        if method=='recall':
            if not prefs['autoRecall']:
                return self._skip(method)
            return self._recall(workspace,session,prefs,now,**args)
        if method=='record':
            if args.get('bucket') not in ('history','knowledge','background','archive','model'):
                raise ValueError('无效统计类别。')
            return self._record(workspace,'context',**args)
        if method=='usage':
            return self._usage(workspace,**args)
        scopes = ('workspace','session:'+session,scope_of(topic or 'workspace',session))
        if actor=='agent' and args.get('scope','workspace') not in scopes:
            raise PermissionError('无法跨范围访问记忆。')
        if method=='list':
            return self._list(workspace,session,actor,prefs,now,scopes,**args)
        if method=='save':
            if args.get('type','background') in prefs['blockedTypes']:
                raise ValueError('此类记忆已停用。')
            return self.save(workspace,session,args,source='manual' if actor=='owner' else 'user')
        if method=='clear':
            if args.get('confirm') is not True:
                raise ValueError('请明确确认清空此工作区的记忆。')
            deleted = self.db.execute('DELETE FROM memories WHERE workspace=?',(workspace,)).rowcount
            self.db.execute('DELETE FROM measurements WHERE workspace=?',(workspace,))
            self.db.execute('DELETE FROM activity WHERE workspace=?',(workspace,))
            return dict(deleted=deleted)
        if method=='prune':
            return dict(deleted=self.db.execute('DELETE FROM memories WHERE workspace=? AND expiresAt<=?',(workspace,now)).rowcount)
        old = self._one(workspace,args.get('id'))
        if actor!='owner' and (old['status']!='confirmed' or old['type'] in prefs['blockedTypes'] or old['scope'] not in scopes):
            raise PermissionError('记忆不存在或不可用。')
        if method=='get':
            if actor!='owner' and public(old,now)['status']=='expired':
                raise PermissionError('记忆不存在或不可用。')
            return public(old,now)
        if bounded(args.get('version'),1,2**53-1)!=old['version']:
            raise ValueError('记忆已更新，请刷新后重试。')
        if method=='forget':
            return dict(deleted=self.db.execute('DELETE FROM memories WHERE id=?',(old['id'],)).rowcount)
        if method=='update':
            if args.keys()-FIELDS-{'id','version'}:
                raise ValueError('未知记忆字段。')
            data = {k:args.get(k,old[k]) for k in FIELDS}
            data['pinned'] = bool(data['pinned']) if 'pinned' not in args else data['pinned']
            if data['type'] in prefs['blockedTypes']:
                raise ValueError('此类记忆已停用。')
            return self.save(workspace,session,data,source=old['source'],previous=old)
        raise ValueError('未知记忆操作。')

    def _one(self, workspace, uid):
        row = self.db.execute('SELECT * FROM memories WHERE workspace=? AND id=?',(workspace,label(uid))).fetchone()
        if not row:
            raise ValueError('记忆不存在或不可用。')
        return row

    def save(self, workspace, session, data, *, source, previous=None):
        if data.keys()-FIELDS:
            raise ValueError('未知记忆字段。')
        text = label(data.get('text'),2000)
        kind = data.get('type','background')
        status = data.get('status','confirmed')
        pin = data.get('pinned',False)
        scope = data.get('scope','workspace')
        if not previous or scope!=previous['scope']:
            scope = scope_of(scope,session)
        expiry = expires(data.get('expiresAt'))
        if kind not in TYPES or status not in ('confirmed','inferred','conflict') or type(pin) is not bool:
            raise ValueError('无效记忆类型或状态。')
        if kind=='temporary' and not expiry:
            raise ValueError('临时记忆必须设置到期时间。')
        key = data.get('key') or (subject(text) if kind=='preference' else '')
        if key:
            key = label(key,120)
        if SENSITIVE.search(text) or SENSITIVE.search(key):
            raise ValueError('不能保存疑似密码、凭据或敏感号码。')
        fp = fingerprint(text)
        db = self.db
        now = stamp()
        same = db.execute('SELECT * FROM memories WHERE workspace=? AND scope=? AND type=? AND fingerprint=?',
                          (workspace,scope,kind,fp)).fetchone()
        if same and not previous:
            return public(same,now)
        if same and previous['id']!=same['id']:
            raise ValueError('相同内容已存在。')
        if key:
            matches = db.execute('''SELECT * FROM memories WHERE workspace=? AND scope=? AND type=? AND key=?
                AND id<>? AND status='confirmed' AND (expiresAt IS NULL OR expiresAt>?) LIMIT 2''',
                (workspace,scope,kind,key,previous['id'] if previous else '',now)).fetchall()
            if matches:
                if not previous and status=='confirmed' and source in ('manual','user') and len(matches)==1:
                    previous = matches[0]
                elif not previous and source=='auto' and len(matches)==1 and matches[0]['source']=='auto':
                    previous = matches[0]
                elif previous and status=='confirmed' and previous['status'] in ('conflict','inferred') and len(matches)==1:
                    # An explicit review supersedes the older fact without deleting its history.
                    old_id = matches[0]['id']
                    db.execute("UPDATE memories SET status='conflict',version=version+1,updatedAt=? WHERE id=?",(now,old_id))
                    db.execute('DELETE FROM deliveries WHERE memory=?',(old_id,))
                elif status!='inferred':
                    status = 'conflict'
        uid = previous['id'] if previous else uuid4().hex
        if previous and previous['source']=='peer':
            source = 'peer'
        source_id = previous['sourceId'] if previous and not session else session
        fields = dict(id=uid,workspace=workspace,scope=scope,type=kind,text=text,fingerprint=fp,
                      key=key,source=source,sourceId=source_id,status=status,pinned=pin,
                      createdAt=previous['createdAt'] if previous else now,updatedAt=now,expiresAt=expiry,
                      version=previous['version']+1 if previous else 1)
        if previous:
            if all(fields[k]==previous[k] for k in FIELDS):
                return public(previous,now)
            db.execute('DELETE FROM terms WHERE memory=?',(uid,))
            db.execute('DELETE FROM deliveries WHERE memory=?',(uid,))
            db.execute('UPDATE memories SET '+','.join(k+'=:'+k for k in fields)+' WHERE id=:id',fields)
        else:
            db.execute('INSERT INTO memories('+','.join(fields)+') VALUES (:'+ ',:'.join(fields)+')',fields)
        db.executemany('INSERT INTO terms VALUES (?,?,?,?)',((uid,t,workspace,scope) for t in tokens(text)))
        return public(fields,now)

    def _list(self, workspace, session, actor, prefs, now, scopes, query='', type=None, status=None,
              scope=None, limit=30, offset=0):
        conditions = ['workspace=?']
        values = [workspace]
        if actor!='owner':
            conditions.extend(["status='confirmed'","scope IN (?,?,?)","(expiresAt IS NULL OR expiresAt>?)"])
            values.extend([*scopes,now])
            for kind in prefs['blockedTypes']:
                conditions.append('type<>?')
                values.append(kind)
        if type:
            conditions.append('type=?')
            values.append(type)
        if status=='expired':
            conditions.append('expiresAt<=?')
            values.append(now)
        elif status:
            conditions.append('status=? AND (expiresAt IS NULL OR expiresAt>?)')
            values.extend([status,now])
        if scope:
            conditions.append('scope=?')
            values.append(scope_of(scope,session))
        if query:
            conditions.append('instr(lower(text),lower(?))>0')
            values.append(label(query,500))
        where = ' FROM memories WHERE '+' AND '.join(conditions)
        total = self.db.execute('SELECT count(*)'+where,values).fetchone()[0]
        rows = self.db.execute('SELECT *'+where+' ORDER BY pinned DESC,updatedAt DESC,id LIMIT ? OFFSET ?',
                               [*values,bounded(limit,1,100),bounded(offset,0,10000000)])
        return dict(items=[public(r,now) for r in rows],total=total)

    def _recall(self, workspace, session, prefs, now, query, scope='workspace', limit=12, budgets=None):
        scope = scope_of(scope,session)
        terms = sorted(tokens(label(query,8000)))[:32]
        limit = bounded(limit,1,32)
        if budgets is None:
            budgets = {}
        if not isinstance(budgets,dict) or budgets.keys()-BUDGETS.keys():
            raise ValueError('记忆预算无效。')
        budget = {k:bounded(budgets.get(k,n),0,10000) for k,n in BUDGETS.items()}
        result = self._skip('recall')
        if not terms:
            return result
        # The posting list and preference reads are independently bounded, including for common terms.
        scopes = sorted({scope,'workspace','session:'+session})
        hits = {}
        for active in scopes:
            for term in terms:
                for uid, in self.db.execute('SELECT memory FROM terms WHERE workspace=? AND scope=? AND term=? LIMIT 128',
                                            (workspace,active,term)):
                    hits[uid] = hits.get(uid,0)+1
        found = {}
        for active in scopes:
            for key in relevant_preference_keys(query):
                row = self.db.execute('''SELECT * FROM memories WHERE workspace=? AND scope=? AND type='preference'
                    AND key=? AND status='confirmed' AND (expiresAt IS NULL OR expiresAt>?)
                    ORDER BY pinned DESC,updatedAt DESC LIMIT 1''',(workspace,active,key,now)).fetchone()
                if row and subject(row['text'])==key:
                    found[row['id']] = row
        core = set(found)
        candidates = sorted(hits,key=hits.get,reverse=True)[:96]
        if candidates:
            marks = ','.join('?'*len(candidates))
            for row in self.db.execute(f"""SELECT * FROM memories WHERE workspace=? AND id IN ({marks}) AND status='confirmed'
                    AND (expiresAt IS NULL OR expiresAt>?)""",[workspace,*candidates,now]):
                found[row['id']] = row
        def rank(r):
            return (r['scope']=='session:'+session,r['scope']!='workspace',r['pinned'],
                    hits.get(r['id'],0),r['updatedAt'],r['id'])
        subjects = set()
        delivered = set()
        grouped = set()
        # Allocate the shortlist before checking delivery receipts. Otherwise consecutive
        # turns with the same question accidentally paginate the entire matching set.
        remaining = budget.copy()
        slots = limit
        counts = dict.fromkeys(BUDGETS,0)
        cached = counts.copy()
        for row in sorted(found.values(),key=rank,reverse=True):
            if row['type'] in prefs['blockedTypes']:
                continue
            if row['type']=='preference':
                # One overlapping bigram in a longer request is not enough evidence
                # that a situational preference applies to the present task.
                if row['id'] not in core and hits.get(row['id'],0)<min(2,len(terms)):
                    continue
                group = preference_group(row['text'])
                if group in grouped:
                    continue
                grouped.add(group)
            key = row['type'],row['key']
            if row['key'] and key in subjects or row['fingerprint'] in delivered:
                continue
            if row['key']:
                subjects.add(key)
            delivered.add(row['fingerprint'])
            bucket = ('core' if row['type']=='preference' else
                      'background' if row['type'] in ('project','background','learning') else 'dynamic')
            if not slots:
                break
            cost = estimate(row['text'])
            if cost>remaining[bucket]:
                continue
            remaining[bucket]-=cost
            slots-=1
            seen = self.db.execute('SELECT version FROM deliveries WHERE memory=? AND session=?',
                                   (row['id'],session)).fetchone()
            if seen and seen[0]==row['version']:
                cached[bucket]+=1
                continue
            result['items'].append(dict(public(row,now),bucket=bucket,estimatedTokens=cost))
            result['estimatedTokens'][bucket]+=cost
            counts[bucket]+=1
            self.db.execute('INSERT OR REPLACE INTO deliveries VALUES (?,?,?,?)',
                            (row['id'],session,row['version'],now))
        for bucket,count in counts.items():
            if count or cached[bucket]:
                self._record(workspace,'recall',bucket,count,result['estimatedTokens'][bucket],cacheHits=cached[bucket])
        result['cacheHits'] = sum(cached.values())
        return result

    def _record(self, workspace, action, bucket, count=0, estimatedTokens=0, actualTokens=None,
                modelCalls=0, cacheHits=0, actualInputTokens=None, actualOutputTokens=None):
        for n in (count,estimatedTokens,modelCalls,cacheHits):
            bounded(n,0,10**8)
        if bucket!='model' and any(v is not None for v in (actualTokens,actualInputTokens,actualOutputTokens)):
            raise ValueError('实测用量只能来自模型。')
        for n in (actualTokens,actualInputTokens,actualOutputTokens):
            if n is not None:
                bounded(n,0,10**8)
        if actualInputTokens is not None and actualOutputTokens is not None:
            total = actualInputTokens+actualOutputTokens
            if actualTokens is not None and actualTokens!=total:
                raise ValueError('输入与输出用量不匹配。')
            actualTokens = total
        values = (bucket,count,estimatedTokens,actualTokens,modelCalls,cacheHits,actualInputTokens,actualOutputTokens)
        counters = ('count','estimatedTokens','actualTokens','modelCalls','cacheHits','actualInputTokens','actualOutputTokens')
        sums = ','.join(f'{k}=CASE WHEN {k} IS NULL AND excluded.{k} IS NULL THEN NULL '
                        f'ELSE coalesce({k},0)+coalesce(excluded.{k},0) END' for k in counters)
        self.db.execute('''INSERT INTO measurements VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(workspace,bucket)
            DO UPDATE SET '''+sums,(workspace,*values))
        self.db.execute('INSERT INTO activity VALUES (NULL,?,?,?,?,?,?,?,?,?,?,?)',
                        (workspace,stamp(),action,*values))
        self.db.execute('''DELETE FROM activity WHERE workspace=? AND seq<=(
            SELECT seq FROM activity WHERE workspace=? ORDER BY seq DESC LIMIT 1 OFFSET 200)''',(workspace,workspace))
        return dict(recorded=True)

    def _usage(self, workspace, limit=30):
        totals = {}
        for row in self.db.execute('SELECT * FROM measurements WHERE workspace=?',(workspace,)):
            totals[row['bucket']] = {k:row[k] for k in row.keys() if k not in ('bucket','workspace')}
        recent = self.db.execute('''SELECT at,action,bucket,count,estimatedTokens,actualTokens,modelCalls,cacheHits,actualInputTokens,actualOutputTokens
            FROM activity WHERE workspace=? ORDER BY seq DESC LIMIT ?''',(workspace,bounded(limit,1,100)))
        return dict(totals=totals,recent=list(map(dict,recent)))
