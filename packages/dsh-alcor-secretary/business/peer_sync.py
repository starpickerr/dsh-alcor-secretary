"""Domain-scoped, causally ordered replication. The Host authenticates signed events."""
import hashlib
import hmac
import json
import os
import re
import sqlite3
from contextlib import closing
from contextvars import ContextVar
from urllib.parse import quote_from_bytes
from uuid import uuid4


REPLICA_APPLY = ContextVar('peer_replica_apply', default=False)


def outbox_rows(db, after):
    return db.execute('SELECT seq,key,value FROM peer_outbox WHERE seq>? ORDER BY seq', (after,)).fetchall()


class DependencyPending(ValueError):
    """A referenced business record is not available for this change yet."""


class LocalChanged(ValueError):
    """The domain changed after our read; rescan rather than overwrite it."""


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def event_id(body):
    return hashlib.sha256(encode(body).encode()).hexdigest()


def fingerprint(value):
    return isinstance(value, str) and re.fullmatch('[0-9a-f]{64}', value) is not None


def adapter_for(domain):
    if domain == 'bills':
        from business import peer_bills
        return peer_bills
    if domain in ('tasks', 'calendar'):
        from business import peer_organizer
        return peer_organizer
    if domain == 'knowledge':
        from business import peer_knowledge
        return peer_knowledge
    raise ValueError('未知同步业务范围。')


def check_event(adapter, domain, event):
    if not isinstance(event, dict) or set(event) != {'domain', 'key', 'origin', 'parents', 'nonce', 'id', 'value'}:
        raise ValueError('同步记录格式无效。')
    if (event['domain'] != domain or not fingerprint(event['origin']) or not fingerprint(event['id'])
            or not isinstance(event['nonce'], str) or not re.fullmatch('[0-9a-f]{32}', event['nonce'])
            or not isinstance(event['key'], str) or not 0 < len(event['key']) <= 1024
            or event['value'] is not None and not isinstance(event['value'], dict)):
        raise ValueError('同步记录身份或范围无效。')
    if event['key'].startswith('source:') and not event['key'].startswith('source:' + event['origin'] + ':'):
        raise ValueError('只读来源只能由原始设备签发。')
    parents = event['parents']
    if not isinstance(parents, list) or not all(fingerprint(p) for p in parents) or parents != sorted(set(parents)):
        raise ValueError('同步变更的历史无效。')
    if len(encode(event).encode()) > 1024 * 1024 or event['id'] != event_id({k: v for k, v in event.items() if k != 'id'}):
        raise ValueError('同步记录摘要或大小无效。')
    adapter.validate(domain, event['key'], event['value'])


SCHEMA = """
CREATE TABLE IF NOT EXISTS changes (
    id TEXT PRIMARY KEY, domain TEXT NOT NULL, key TEXT NOT NULL, document TEXT NOT NULL,
    ready INTEGER NOT NULL DEFAULT 0, head INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS domain_changes ON changes(domain, ready, head, key);
CREATE TABLE IF NOT EXISTS stream (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, domain TEXT NOT NULL, id TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS domain_stream ON stream(domain, seq);
CREATE TABLE IF NOT EXISTS owner_cursors (domain TEXT PRIMARY KEY, seq INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS baseline (
    domain TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, parents TEXT NOT NULL,
    PRIMARY KEY (domain, key)
);
CREATE TABLE IF NOT EXISTS completed_knowledge_transfers (hash TEXT PRIMARY KEY, parts INTEGER NOT NULL);
"""


def merge_values(domain, key, base, versions):
    """Three-way merge only independent groups. An unknown field is never independently merged."""
    values = [e['value'] for e in versions]
    if not isinstance(base, dict) or any(not isinstance(v, dict) or v.keys() != base.keys() for v in values):
        return None
    kind = key.partition(':')[0]
    if kind == 'import':
        if any(v['digest'] != base['digest'] for v in values):
            return None
        entry = merge_values(domain, 'ledger:', base['entry'], [{'value': v['entry']} for v in values])
        return {'entry': entry, 'digest': base['digest']} if entry is not None else None
    groups = {
        ('tasks', 'item'): ('title', 'notes', 'tags'),
        ('calendar', 'item'): ('title', 'description', 'location'),
        ('bills', 'ledger'): ('note',),
        ('bills', 'plan'): ('note',),
        ('tasks', 'category'): ('name', 'color'),
        ('calendar', 'category'): ('name', 'color'),
    }.get((domain, kind))
    if not groups or any(v.get('created_at') != base.get('created_at') for v in values):
        return None
    result = dict(base)
    independent = {field for field in groups if field in base}
    coupled = set(base) - independent - {'updated_at'}
    for fields in [coupled, *({field} for field in independent)]:
        changed = [{k: v[k] for k in fields} for v in values if any(v[k] != base[k] for k in fields)]
        if changed and any(patch != changed[0] for patch in changed):
            return None
        if changed:
            result.update(changed[0])
    if 'updated_at' in base:
        result['updated_at'] = max(v['updated_at'] for v in values)
    return result


class Journal:
    def __init__(self, business, adapter, db, domain, origin):
        self.business, self.adapter, self.db = business, adapter, db
        self.domain, self.origin = domain, origin

    def insert(self, event):
        result = self.db.execute('INSERT OR IGNORE INTO changes(id,domain,key,document) VALUES (?,?,?,?)',
                                 (event['id'], self.domain, event['key'], encode(event)))
        return result.rowcount

    def activate(self, event):
        self.db.execute('UPDATE changes SET ready=1,head=1 WHERE id=?', (event['id'],))
        self.db.executemany('UPDATE changes SET head=0 WHERE id=?', [(p,) for p in event['parents']])
        self.db.execute('INSERT INTO stream(domain,id) VALUES (?,?)', (self.domain, event['id']))

    def promote(self):
        # Incoming children can precede parents. Only export the topologically ready prefix.
        waiting = [json.loads(row[0]) for row in self.db.execute(
            'SELECT document FROM changes WHERE domain=? AND ready=0 ORDER BY rowid', (self.domain,))]
        while waiting:
            deferred = []
            for event in waiting:
                parents = list(self.db.execute('SELECT domain,key,ready FROM changes WHERE id IN '
                                                '(SELECT value FROM json_each(?))', (encode(event['parents']),)))
                if any(parent[:2] != (self.domain, event['key']) for parent in parents):
                    # A malformed orphan must not stall unrelated valid histories.
                    continue
                if len(parents) != len(event['parents']) or not all(parent[2] for parent in parents):
                    deferred.append(event)
                else:
                    self.activate(event)
            if len(waiting) == len(deferred):
                break
            waiting = deferred

    def heads(self, *, unsettled=False):
        heads = {}
        sql = 'SELECT key, document FROM changes WHERE domain=? AND head=1'
        if unsettled:
            # A settled baseline already represents every head (including a deterministic merge).
            sql += """ AND key IN (
                SELECT c.key FROM changes c LEFT JOIN baseline b ON c.domain=b.domain AND c.key=b.key
                WHERE c.domain=? AND c.head=1
                  AND NOT EXISTS (SELECT 1 FROM json_each(b.parents) WHERE value=c.id)
            )"""

        for key, document in self.db.execute(sql + ' ORDER BY id', (self.domain,) * (2 if unsettled else 1)):
            heads.setdefault(key, []).append(json.loads(document))
        return heads

    def remember(self, key, value, parents):
        self.db.execute('INSERT INTO baseline(domain,key,value,parents) VALUES (?,?,?,?) '
                        'ON CONFLICT(domain,key) DO UPDATE SET value=excluded.value,parents=excluded.parents '
                        'WHERE value!=excluded.value OR parents!=excluded.parents',
                        (self.domain, key, encode(value), encode(sorted(parents))))
        if self.domain == 'knowledge' and key.startswith('item:') and value and value.get('transfer'):
            part = value['transfer']
            self.db.execute('INSERT OR IGNORE INTO completed_knowledge_transfers VALUES (?,?)', (part['hash'], part['parts']))

    def author(self, key, parents, value):
        body = dict(domain=self.domain, key=key, origin=self.origin, parents=sorted(parents), value=value, nonce=uuid4().hex)
        event = dict(body, id=event_id(body))
        check_event(self.adapter, self.domain, event)
        self.insert(event)
        self.activate(event)
        return event

    def qualify(self, key):
        # Native source IDs are percent-escaped; mirror keys are already qualified.
        if key.startswith('source:') and ':' not in key[7:]:
            return f'source:{self.origin}:{key[7:]}'
        return key

    def observe(self, key, value, baselines, heads):
        old, parents = baselines.get(key, (None, []))
        if old == value:
            return
        versions = heads.get(key, [])
        recovered = versions and all(e['value'] == value for e in versions)
        if not recovered and len(versions) > 1 and value is not None:
            recovered = self.merged(key, versions) == value
        if recovered:
            parents = [e['id'] for e in versions]
        else:
            event = self.author(key, parents, value)
            heads[key] = [e for e in versions if e['id'] not in parents] + [event]
            parents = [event['id']]
        baselines[key] = value, parents
        self.remember(key, value, parents)

    def capture(self):
        outbox = []
        if hasattr(self.adapter, 'capture_snapshot'):
            cursor = self.db.execute('SELECT seq FROM owner_cursors WHERE domain=?', (self.domain,)).fetchone()
            records, blocked, outbox = self.adapter.capture_snapshot(self.business, self.domain, cursor[0] if cursor else 0)
        elif hasattr(self.adapter, 'snapshot'):
            records, blocked = self.adapter.snapshot(self.business, self.domain)
        else:
            records, blocked = self.adapter.records(self.business, self.domain), set()
        live = {self.qualify(key): value for key, value in records.items()}
        baselines = {key: (json.loads(value), json.loads(parents)) for key, value, parents in self.db.execute(
            'SELECT key,value,parents FROM baseline WHERE domain=?', (self.domain,))}
        changed = [key for key in (live.keys() | baselines.keys()) - blocked
                   if live.get(key) != baselines.get(key, (None, []))[0]
                   and not (self.domain == 'knowledge' and key.startswith('blob:') and key not in live)]
        heads = self.heads() if outbox or changed else {}
        for seq, key, payload in outbox:
            key = self.qualify(key)
            if key not in blocked:
                self.observe(key, json.loads(payload), baselines, heads)
        if outbox:
            self.db.execute('INSERT OR REPLACE INTO owner_cursors(domain,seq) VALUES (?,?)', (self.domain, outbox[-1][0]))
        # Recover pre-feature data and writes from older processes which do not implement capture.
        for key in sorted(set(changed) | ({self.qualify(row[1]) for row in outbox} - blocked)):
            self.observe(key, live.get(key), baselines, heads)
        return live, blocked

    def ack(self):
        cursor = self.db.execute('SELECT seq FROM owner_cursors WHERE domain=?', (self.domain,)).fetchone()
        if cursor:
            with closing(sqlite3.connect(self.business.root / (self.domain + '.sqlite3'), timeout=15)) as db, db:
                db.execute('DELETE FROM peer_outbox WHERE seq<=?', (cursor[0],))

    def merged(self, key, versions):
        # A unique latest common ancestor is required. Multiple merge bases need a human.
        ancestors = self.db.execute("""
            WITH RECURSIVE chain(branch,id) AS (
                SELECT value,value FROM json_each(?) UNION
                SELECT chain.branch,p.value FROM chain JOIN changes e ON e.id=chain.id,
                    json_each(e.document,'$.parents') p
            ), common AS (
                SELECT id FROM chain GROUP BY id HAVING COUNT(*)=?
            ), older AS (
                SELECT p.value AS id FROM common JOIN changes USING(id), json_each(document,'$.parents') p
            )
            SELECT document FROM changes e JOIN common USING(id)
            WHERE e.id NOT IN (SELECT id FROM older)
            LIMIT 2""", (encode([e['id'] for e in versions]), len(versions))).fetchall()
        if len(ancestors) != 1:
            return None
        base = json.loads(ancestors[0][0])['value']
        value = merge_values(self.domain, key, base, versions)
        if value is not None:
            try:
                self.adapter.validate(self.domain, key, value)
            except ValueError:
                return None
        return value

    def reconcile(self, snapshot=None):
        live, blocked = snapshot if snapshot is not None else self.capture()
        heads = self.heads(unsettled=True)
        conflicts, waiting = [], {}
        for key, versions in heads.items():
            value = versions[0]['value']
            if any(event['value'] != value for event in versions):
                value = self.merged(key, versions)
                if value is None:
                    conflicts.append({'key': key, 'choices': [
                        {'id': e['id'], 'origin': e['origin'], 'value': e['value']} for e in versions]})
                    continue
            waiting[key] = (versions, value)
        # Cross-key dependencies (category/parent/plan/links) can arrive in any order.
        reasons = {}
        while waiting:
            deferred = {}
            for key, (versions, value) in waiting.items():
                if key in blocked:
                    reasons[key] = 'external-source'
                    deferred[key] = (versions, value)
                    continue
                if live.get(key) != value:
                    try:
                        token = REPLICA_APPLY.set(True)
                        try:
                            extra = {'journal': self.db} if self.domain == 'knowledge' else {}
                            self.adapter.apply(self.business, self.domain, key, value, expected=live.get(key), **extra)
                        finally:
                            REPLICA_APPLY.reset(token)
                    except (DependencyPending, LocalChanged, ValueError, sqlite3.IntegrityError) as error:
                        reasons[key] = ('local-change' if isinstance(error, LocalChanged) else
                                        'dependency' if isinstance(error, DependencyPending) else 'owner-constraint')
                        deferred[key] = (versions, value)
                        continue
                    live[key] = value
                self.remember(key, value, [e['id'] for e in versions])
            if len(waiting) == len(deferred):
                break
            waiting = deferred
        orphans = self.db.execute('SELECT COUNT(*) FROM changes WHERE domain=? AND ready=0', (self.domain,)).fetchone()[0]
        cursor = self.db.execute('SELECT COALESCE(MAX(seq),0) FROM stream WHERE domain=?', (self.domain,)).fetchone()[0]
        return {'pending': len(waiting) + orphans, 'conflicts': conflicts, 'cursor': cursor,
                'pendingItems': [{'key': key, 'reason': reasons[key]} for key in list(waiting)[:100]]}

    def resolve(self, key, choice, heads):
        versions = self.heads().get(key, [])
        ids = [e['id'] for e in versions]
        if not isinstance(heads, list) or not all(fingerprint(p) for p in heads) or sorted(heads) != ids or choice not in ids:
            raise ValueError('冲突版本已变化，请刷新后重新选择。')
        if not any(e['value'] != versions[0]['value'] for e in versions) or self.merged(key, versions) is not None:
            raise ValueError('该记录当前没有冲突。')
        selected = next(e for e in versions if e['id'] == choice)
        self.author(key, ids, selected['value'])

    def knowledge_staging(self):
        # Migrate completed transfers from older journals without treating a pending manifest as proof.
        self.db.execute("""INSERT OR IGNORE INTO completed_knowledge_transfers
            SELECT json_extract(value,'$.transfer.hash'),json_extract(value,'$.transfer.parts')
            FROM baseline WHERE domain='knowledge' AND key GLOB 'item:*'
            AND json_type(value,'$.transfer')='object'""")
        orphans, orphan_bytes = self.db.execute("""SELECT COUNT(*),COALESCE(SUM(length(CAST(c.document AS BLOB))),0)
            FROM changes c WHERE c.domain='knowledge' AND (c.ready=0 OR
            (c.head=1 AND c.key NOT GLOB 'blob:*' AND NOT EXISTS (
                SELECT 1 FROM baseline b,json_each(b.parents) WHERE b.domain=c.domain AND b.key=c.key AND json_each.value=c.id)))""").fetchone()
        unattached_bytes = self.db.execute("""SELECT COALESCE(SUM(length(CAST(blob.document AS BLOB))),0)
            FROM changes blob WHERE blob.domain='knowledge' AND blob.key GLOB 'blob:*'
            AND NOT EXISTS (SELECT 1 FROM completed_knowledge_transfers completed
                WHERE completed.hash=substr(blob.key,6,64) AND completed.parts>CAST(substr(blob.key,71) AS INTEGER))""").fetchone()[0]
        return orphans, orphan_bytes, unattached_bytes

    def receive(self, event):
        key = event['key']
        if self.domain == 'knowledge' and key.startswith('blob:'):
            approved = self.db.execute("""SELECT value FROM baseline
                WHERE domain='knowledge' AND key=? AND EXISTS(
                    SELECT 1 FROM completed_knowledge_transfers
                    WHERE hash=? AND parts>?)""", (key, key[5:69], int(key[70:]))).fetchone()
            if approved:
                if json.loads(approved[0]) != event['value']:
                    raise ValueError('已验证的知识库附件分片不可修改。')
                if not self.db.execute('SELECT 1 FROM changes WHERE id=?', (event['id'],)).fetchone():
                    return None  # A new signature for the same completed bytes cannot grow the journal.
        return self.insert(event)

    def page(self, after, limit):
        rows = self.db.execute('SELECT seq,document FROM stream JOIN changes USING(id) '
                               'WHERE stream.domain=? AND seq>? ORDER BY seq LIMIT ?', (self.domain, after, limit + 1))
        events, used, cursor = [], 0, after
        check_export = self.adapter.export_guard(self.business, self.db) if self.domain == 'knowledge' else None
        for seq, document in rows:
            size = len(document.encode()) + 512  # original signature, owner witness and envelope
            if len(events) == limit or used + size > 4 * 1024 * 1024:
                return {'events': events, 'next': cursor, 'more': True}
            event = json.loads(document)
            if check_export:
                check_export(event)
            events.append(event)
            used += size
            cursor = seq
        return {'events': events, 'next': cursor, 'more': False}


def _readonly_uri(absolute_path):
    # Let SQLite decode the native filename, not interpret a Windows namespace or UNC host as a URI authority.
    return 'file:' + quote_from_bytes(os.fsencode(absolute_path), safe='') + '?mode=ro'


def owner_version(business, domain):
    """Long-lived read-only observers detect commits from every SQLite connection/process."""
    if not hasattr(business, '_peer_versions'):
        business._peer_versions = {}
        business._peer_last_check = {}
    stamps = []
    for name in (domain, 'projection', 'peer-sync'):
        path = business.root / (name + '.sqlite3')
        stat = path.stat()
        identity = stat.st_dev, stat.st_ino
        prior = business._peer_versions.get(name)
        if prior is None or prior[0] != identity:
            if prior:
                prior[1].close()
            prior = identity, sqlite3.connect(_readonly_uri(path.absolute()), uri=True, timeout=15)
            business._peer_versions[name] = prior
        stamps.append((identity, prior[1].execute('PRAGMA data_version').fetchone()[0]))
    return stamps


def invoke(business, op, domain, localOrigin, *, after=0, limit=64, events=None, key=None, choice=None, heads=None, salt=None,
           workspaceId=None, partner=None, items=None):
    if domain=='memory':
        if not fingerprint(localOrigin) or not fingerprint(partner) or localOrigin==partner:
            raise PermissionError('不允许同步到此设备。')
        from business.peer_memory import sync
        return sync(business.memory,op,workspaceId,partner,items)
    if op == 'manifest':
        if not fingerprint(localOrigin) or not isinstance(salt, str) or not re.fullmatch('[0-9a-f]{48}', salt):
            raise ValueError('无效预览凭据。')
        adapter = adapter_for(domain)
        records = adapter.records(business, domain, include_parts=False) if domain == 'knowledge' else adapter.records(business, domain)
        def digest(tag, *parts):
            return hmac.digest(bytes.fromhex(salt), encode([tag, domain, *parts]).encode(), 'sha256').hex()
        def owner_key(key):
            if key.startswith('source:') and ':' not in key[7:]:
                return 'source:' + localOrigin + ':' + key[7:]
            return key
        return sorted((digest('key', owner_key(k)), digest('state', owner_key(k), v)) for k, v in records.items())
    return run(business, adapter_for(domain), op, domain, localOrigin, after, limit, events, key, choice, heads)


def run(business, adapter, op, domain, origin, after=0, limit=64, events=None, key=None, choice=None, heads=None):
    if op not in ('export', 'receive', 'status', 'resolve') or not fingerprint(origin):
        raise ValueError('未知同步操作或设备标识。')
    if type(after) is not int or not 0 <= after <= 2**53-1 or type(limit) is not int or not 1 <= limit <= 128:
        raise ValueError('同步游标或批量大小无效。')
    if op == 'receive':
        if not isinstance(events, list) or len(events) > 128:
            raise ValueError('同步批次无效。')
        for event in events:
            check_event(adapter, domain, event)
    with closing(sqlite3.connect(business.root / 'peer-sync.sqlite3', timeout=15)) as db:
        db.executescript(SCHEMA)
        journal = Journal(business, adapter, db, domain, origin)
        # A continuation page is immutable. Finish this backlog before rescanning the owner.
        if op == 'export' and after and db.execute('SELECT 1 FROM stream WHERE domain=? AND seq>? LIMIT 1',
                                                    (domain, after)).fetchone():
            page = journal.page(after, limit)
            # The library captures snapshots rather than an owner outbox. Refresh after draining the backlog.
            if domain == 'knowledge':
                page['more'] = True
            return page
        version = None
        if hasattr(adapter, 'capture_snapshot'):
            version = owner_version(business, domain)
            cached = business._peer_last_check.get((domain, origin))
            if op in ('export', 'status') and cached and cached[0] == version:
                return journal.page(after, limit) if op == 'export' else cached[1]
        if hasattr(adapter, 'capture_setup'):
            adapter.capture_setup(business, domain)
        accepted, retained = 0, []
        journal_generation = db.execute('PRAGMA data_version').fetchone()
        with db:
            db.execute('BEGIN IMMEDIATE')
            snapshot = journal.capture()
            if op == 'receive':
                staging = journal.knowledge_staging() if domain == 'knowledge' else None
                for event in events:
                    if event['origin'] == origin and not db.execute('SELECT 1 FROM changes WHERE id=?', (event['id'],)).fetchone():
                        raise ValueError('不能导入未知的本机签名记录。')
                    inserted = journal.receive(event)
                    if inserted is not None:
                        accepted += inserted
                        retained.append(event['id'])
                journal.promote()
                if staging is not None:
                    limits = (512, 32 * 1024 * 1024, 96 * 1024 * 1024)
                    if any(current > max(limit, prior) for current, limit, prior
                           in zip(journal.knowledge_staging(), limits, staging)):
                        raise ValueError('知识库待处理同步资料已达上限；请先完成已有传输。')
            if op == 'resolve':
                journal.resolve(key, choice, heads)
        # The durable journal cursor now covers the owner's outbox prefix (including duplicate deliveries).
        if op in ('export', 'receive', 'resolve') and hasattr(adapter, 'capture_snapshot'):
            journal.ack()
        # Persist intent first: a crash on either side of an owner write is replayable.
        with db:
            db.execute('BEGIN IMMEDIATE')
            if version and (owner_version(business, domain)[:2] != version[:2] or
                            db.execute('PRAGMA data_version').fetchone() != journal_generation):
                snapshot = None
            status = journal.reconcile(snapshot)
            # Cache only the pre-read stamp so a concurrent change during this pass can never be missed.
            if version is not None:
                business._peer_last_check[domain, origin] = version, status
            if op == 'export':
                return journal.page(after, limit)
            if op == 'receive':
                return {'accepted': accepted, 'retained': retained, **status}
            return status
