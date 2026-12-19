"""Direct bilateral memory snapshots, independent of the relayed event journal.

Only the authenticated host may select the partner and current workspace. Neither
settings, sessions, indexes, usage, nor rejected proposals are transport data.
"""
from hashlib import sha256
import json
import re

from business.memory import expires, label, stamp
from business.memory_text import SENSITIVE, TYPES, UNTRUSTED, fingerprint

MAX_ROWS = 1000
MAX_BYTES = 2 * 1024 * 1024
FIELDS = {'ref','type','text','version','expiresAt'}


def _enabled(prefs):
    return prefs['enabled'] is True and prefs['temporary'] is False


def _validate(items):
    # A malformed/truncated snapshot is never treated as a deletion request.
    if (not isinstance(items,list) or len(items)>MAX_ROWS
            or len(json.dumps(items,ensure_ascii=False).encode())>MAX_BYTES):
        raise ValueError('记忆同步批次超过限制。')
    refs=set()
    for item in items:
        if (not isinstance(item,dict) or set(item)!=FIELDS or item['type'] not in TYPES
                or item['type']=='temporary' or not isinstance(item['ref'],str)
                or not re.fullmatch('[0-9a-f]{64}',item['ref']) or item['ref'] in refs
                or type(item['version']) is not int or not 1<=item['version']<2**53
                or SENSITIVE.search(label(item['text'],2000)) or UNTRUSTED.search(item['text'])):
            raise ValueError('记忆同步数据无效。')
        expires(item['expiresAt'])
        refs.add(item['ref'])


def _read(db,workspace,prefs):
    result=[]
    # Deliberately omit peer-originated records even if later confirmed.
    for row in db.execute("""SELECT id,type,text,version,expiresAt FROM memories WHERE workspace=?
            AND scope='workspace' AND status='confirmed' AND source IN ('manual','user')
            AND type<>'temporary' AND (expiresAt IS NULL OR expiresAt>?) ORDER BY id""",(workspace,stamp())):
        if row['type'] in prefs['blockedTypes'] or SENSITIVE.search(row['text']) or UNTRUSTED.search(row['text']):
            continue
        ref=sha256(row['id'].encode()).hexdigest()
        result.append(dict(ref=ref,type=row['type'],text=row['text'],version=row['version'],expiresAt=row['expiresAt']))
        if len(result)>MAX_ROWS:
            raise ValueError('记忆同步条目超出限制。')
    _validate(result)
    return dict(state='snapshot',items=result)


def _apply(store,workspace,partner,items,prefs):
    _validate(items)
    db=store.db
    db.execute("""CREATE TABLE IF NOT EXISTS memory_replica_refs (
        workspace TEXT NOT NULL, partner TEXT NOT NULL, ref TEXT NOT NULL,
        local TEXT UNIQUE, local_version INTEGER, remote_version INTEGER NOT NULL,
        PRIMARY KEY(workspace,partner,ref))""")
    # Retain only opaque identifiers after a local forget, never restore a
    # forgotten copy on subsequent syncs, including after a restart.
    db.execute("""CREATE TRIGGER IF NOT EXISTS memory_replica_forget BEFORE DELETE ON memories
        WHEN OLD.source='peer' BEGIN
        UPDATE memory_replica_refs SET local=NULL,local_version=NULL WHERE local=OLD.id;
        END""")
    now=stamp()
    pending={item['ref']:item for item in items if item['type'] not in prefs['blockedTypes']
             and (not item['expiresAt'] or expires(item['expiresAt'])>now)}
    rows=db.execute("""SELECT * FROM memory_replica_refs WHERE workspace=? AND partner=?""",(workspace,partner)).fetchall()
    for row in rows:
        item=pending.get(row['ref'])
        if row['local'] is None or item and item['version']<=row['remote_version']:
            pending.pop(row['ref'],None)
            continue
        saved=db.execute("""SELECT version,status FROM memories WHERE id=? AND workspace=?
                            AND scope='workspace' AND source='peer'""",(row['local'],workspace)).fetchone()
        if not saved or saved['version']!=row['local_version'] or saved['status']!='inferred':
            # The owner edited or explicitly adopted this proposal. It is no
            # longer a remotely writable/deletable row.
            pending.pop(row['ref'],None)
            continue
        db.execute('DELETE FROM memory_replica_refs WHERE local=?',(row['local'],))
        db.execute("DELETE FROM memories WHERE id=? AND workspace=? AND source='peer'",(row['local'],workspace))
    for ref,item in pending.items():
        # An equal local fact, including an independently accepted proposal from
        # another device, must never be claimed by a remote sender.
        if db.execute("""SELECT 1 FROM memories WHERE workspace=? AND scope='workspace'
                         AND type=? AND fingerprint=?""",(workspace,item['type'],fingerprint(item['text']))).fetchone():
            continue
        saved=store.save(workspace,'',dict(text=item['text'],type=item['type'],scope='workspace',
                                          status='inferred',expiresAt=item['expiresAt']),source='peer')
        db.execute('INSERT INTO memory_replica_refs VALUES(?,?,?,?,?,?)',
                   (workspace,partner,ref,saved['id'],saved['version'],item['version']))
    return dict(state='synced')


def sync(store,op,workspace,partner,items=None):
    if op not in ('enabled','memoryRead','memoryApply') or not re.fullmatch('[0-9a-f]{64}',partner or ''):
        raise PermissionError('记忆同步请求无效。')
    if label(workspace)!=workspace:
        raise PermissionError('工作区身份不明确。')
    enabled=_enabled(store.settings())
    if op=='enabled':
        return dict(enabled=enabled)
    if not enabled:
        return dict(state='blocked')
    db=store.db
    with db:
        db.execute('BEGIN IMMEDIATE' if op=='memoryApply' else 'BEGIN')
        prefs=store.settings()
        if not _enabled(prefs):
            return dict(state='blocked')
        if op=='memoryRead':
            return _read(db,workspace,prefs)
        return _apply(store,workspace,partner,items,prefs)
