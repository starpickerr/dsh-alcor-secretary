"""Lossless content storage shared by the catalog, issue, revisions and outbox."""
import hashlib
import json
import zlib

# Only values in the body slot are interpreted. A provider-supplied object is
# escaped literally; a crafted digest cannot refer to a different source.
REF = '$alcorBody'
LITERAL = '$alcorLiteral'
FIELDS = (('source_items','payload'), ('briefing_items','payload'), ('briefing_mail','snapshot'),
          ('briefing_revisions','snapshot'), ('briefing_outbox','snapshot'))


def _transform(value, convert):
    if isinstance(value, dict):
        return {k: convert(v) if k == 'body' else _transform(v, convert) for k, v in value.items()}
    if isinstance(value, list):
        return [_transform(v, convert) for v in value]
    return value


def pack(db, value):
    def save(text):
        if isinstance(text, dict):
            return {LITERAL: text}
        if not isinstance(text, str) or not text:
            return text
        raw = text.encode('utf-8')
        key = hashlib.sha256(raw).hexdigest()
        if not db.execute('SELECT 1 FROM briefing_bodies WHERE digest=?', (key,)).fetchone():
            db.execute('INSERT OR IGNORE INTO briefing_bodies VALUES (?,?)', (key, zlib.compress(raw)))
        return {REF: key}
    return json.dumps(_transform(value, save), ensure_ascii=False, separators=(',', ':'))


def unpack(db, raw):
    def load(slot):
        if isinstance(slot, dict):
            if LITERAL in slot:
                return slot[LITERAL]
            if REF in slot:
                row = db.execute('SELECT content FROM briefing_bodies WHERE digest=?', (slot[REF],)).fetchone()
                if not row:
                    raise ValueError('简报原文缺失，请检查备份。')
                data = zlib.decompress(row[0])
                if hashlib.sha256(data).hexdigest() != slot[REF]:
                    raise ValueError('简报原文校验失败。')
                return data.decode('utf-8')
        return slot
    return _transform(json.loads(raw or '{}'), load)


def migrate(db):
    if not db.in_transaction:
        db.execute('BEGIN IMMEDIATE')
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='briefing_bodies'").fetchone():
        return
    db.execute('CREATE TABLE briefing_bodies(digest TEXT PRIMARY KEY, content BLOB NOT NULL)')
    for table, field in FIELDS:
        last = None
        while True:
            clause = '' if last is None else 'WHERE rowid>?'
            batch = db.execute(f'SELECT rowid,{field} FROM {table} {clause} ORDER BY rowid LIMIT 8',
                               () if last is None else (last,)).fetchall()
            if not batch:
                break
            for last, raw in batch:
                if raw:
                    packed = pack(db, json.loads(raw))
                    if packed != raw:
                        db.execute(f'UPDATE {table} SET {field}=? WHERE rowid=?', (packed, last))


def collect(db):
    # Mark and sweep under a single writer lock, including immutable snapshots
    # and retryable projections. Invalid JSON aborts the transaction.
    if not db.in_transaction:
        db.execute('BEGIN IMMEDIATE')
    db.execute('CREATE TEMP TABLE live_body(digest TEXT PRIMARY KEY)')
    for table, field in FIELDS:
        db.execute(f'''INSERT OR IGNORE INTO live_body SELECT j.atom FROM {table} AS t,
            json_tree(t.{field}) AS j WHERE j.key=? AND j.type='text' ''',(REF,))
    db.execute('DELETE FROM briefing_bodies WHERE digest NOT IN (SELECT digest FROM live_body)')
    db.execute('DROP TABLE live_body')
