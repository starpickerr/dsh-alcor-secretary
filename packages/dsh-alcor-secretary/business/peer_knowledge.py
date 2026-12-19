"""Replicate library documents, folders and immutable attachment chunks; derive indexes locally."""
import base64
import hashlib
import json
import re

from business.knowledge import replica_attachment_index, source_url, string, validate_attachment
from business import knowledge_library
from business.knowledge_graph import index_references, resolve
from business.knowledge_index import index_source
from business.peer_sync import DependencyPending, LocalChanged, encode, fingerprint

CHUNK = 384 * 1024
MAX_PARTS = 112  # Includes a 5 MiB original plus escaped extracted text.
FIELDS = ('title', 'kind', 'note', 'url', 'filename', 'asset_hash', 'archived', 'collection')
SELECT = 'SELECT id,' + ','.join(FIELDS) + ' FROM sources'
PART = re.compile(r'blob:([0-9a-f]{64}):([0-9]{3})')
DOCUMENT = re.compile(r'item:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
RETIRED_HISTORY = '知识库有已删除或尚未就绪的历史内容，已暂停相关续传。'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def receipts(library):
    # Use the received transfer digest even if the same original was already indexed differently here.
    library.db.execute('''CREATE TABLE IF NOT EXISTS peer_library_transfers(
        id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
        hash TEXT NOT NULL, transfer TEXT NOT NULL, parts INTEGER NOT NULL
    )''')


def asset(library, asset_hash):
    blob, notice = library.db.execute('SELECT bytes,index_notice FROM assets WHERE hash=?', (asset_hash,)).fetchone()
    pages = [row[0] for row in library.db.execute('SELECT body FROM asset_pages WHERE hash=? ORDER BY page', (asset_hash,))]
    data = encode([base64.b64encode(blob).decode('ascii'), pages, notice]).encode()
    parts = [base64.b64encode(data[offset:offset + CHUNK]).decode('ascii') for offset in range(0, len(data), CHUNK)]
    return digest(data), parts


def document(library, row, assets):
    result = {name: row[name] for name in FIELDS}
    result['transfer'] = None
    if result['asset_hash']:
        saved = library.db.execute('SELECT transfer,parts FROM peer_library_transfers WHERE id=? AND hash=?',
                                   (row['id'], result['asset_hash'])).fetchone()
        if saved:
            result['transfer'] = dict(zip(('hash', 'parts'), saved))
        else:
            if result['asset_hash'] not in assets:
                assets[result['asset_hash']] = asset(library, result['asset_hash'])
            transfer, parts = assets[result['asset_hash']]
            result['transfer'] = {'hash': transfer, 'parts': len(parts)}
    return result


def _private(db):
    """A paired device has profile-library rights, not rights to scoped archives."""
    blocked = set()
    folders = set()
    shared = set()
    for uid,path,workspace in db.execute("""SELECT s.id,s.collection,m.workspace FROM sources s
            LEFT JOIN library_metadata m ON s.id=m.source_id"""):
        if workspace:
            blocked.add('item:'+uid)
        while path:
            (folders if workspace else shared).add(path)
            path=path.rpartition('/')[0]
    if db.execute("SELECT 1 FROM sqlite_master WHERE name='private_library_folders'").fetchone():
        folders.update(row[0] for row in db.execute('SELECT path FROM private_library_folders'))
    blocked.update('folder:'+name for name in folders-shared)
    return blocked


def snapshot(library, _domain, *, include_parts=True):
    receipts(library)
    blocked = _private(library.db)
    data = {'folder:' + row[0]: {} for row in library.db.execute('SELECT path FROM library_folders')
            if 'folder:'+row[0] not in blocked}
    assets = {}
    # Constrain the SELECT itself: no fetching private attachment contents or note bodies.
    for row in library.db.execute(SELECT + """ WHERE NOT EXISTS (
            SELECT 1 FROM library_metadata m WHERE m.source_id=sources.id AND m.workspace<>'')"""):
        data['item:' + row['id']] = document(library, row, assets)
    if include_parts:
        for transfer, parts in assets.values():
            for index, content in enumerate(parts):
                data[f'blob:{transfer}:{index:03}'] = {'content': content}
    # A scope restriction is not evidence of local deletion.
    return data,blocked


def records(library, domain, *, include_parts=True):
    return snapshot(library,domain,include_parts=include_parts)[0]


def export_guard(library, journal):
    blocked = _private(library.db)
    sources = {f'item:{row[0]}': row[1] for row in library.db.execute('SELECT id,asset_hash FROM sources')
               if 'item:'+row[0] not in blocked}
    transfers = {transfer for key, asset, transfer in journal.execute("""
        SELECT key,json_extract(value,'$.asset_hash'),json_extract(value,'$.transfer.hash')
        FROM baseline WHERE domain='knowledge' AND key GLOB 'item:*'
        AND json_type(value,'$.transfer')='object'""") if key in sources and sources[key] == asset}

    def check(event):
        # Never export a deleted item's old body, even when catching up through the journal fast path.
        key = event['key']
        if key in blocked:
            raise ValueError(RETIRED_HISTORY)
        if event['value'] is None:
            return  # A peer that already has the history can still receive the original tombstone.
        if DOCUMENT.fullmatch(key) and key not in sources:
            raise ValueError(RETIRED_HISTORY)
        if (part := PART.fullmatch(key)) and part[1] not in transfers:
            # shortcut: hold the page until a protocol with bodyless ancestry can safely bootstrap it.
            raise ValueError(RETIRED_HISTORY)

    return check


def validate(_domain, key, value):
    part = PART.fullmatch(key)
    if part:
        if int(part[2]) >= MAX_PARTS or not isinstance(value, dict) or set(value) != {'content'}:
            raise ValueError('附件分片无效。')
        if not 0 < len(base64.b64decode(string(value['content'], CHUNK * 4 // 3, '附件分片', True), validate=True)) <= CHUNK:
            raise ValueError('附件分片无效。')
        return
    if key.startswith('folder:'):
        if key[7:] != string(key[7:], 100, '文件夹路径', True) or value not in (None, {}):
            raise ValueError('同步文件夹无效。')
        return
    if not DOCUMENT.fullmatch(key):
        raise ValueError('同步资料编号无效。')
    if value is None:
        return
    if set(value) != {*FIELDS, 'transfer'} or type(value['archived']) is not int or value['archived'] not in (0, 1):
        raise ValueError('同步资料格式无效。')
    for name, limit in (('title', 240), ('note', 64000), ('filename', 240), ('collection', 100)):
        string(value[name], limit, '同步资料字段', required=name == 'title')
    source_url(value['url'])
    transfer = value['transfer']
    if value['kind'] in ('note', 'web') and value['asset_hash'] is None and transfer is None and not value['filename']:
        return
    if (value['kind'] not in ('image', 'pdf', 'text') or not value['filename'] or not fingerprint(value['asset_hash'])
            or not isinstance(transfer, dict) or set(transfer) != {'hash', 'parts'}
            or not fingerprint(transfer['hash']) or type(transfer['parts']) is not int
            or not 1 <= transfer['parts'] <= MAX_PARTS):
        raise ValueError('同步附件无效。')
    validate_attachment(value['filename'], value['kind'])


def read_asset(journal, value):
    transfer = value['transfer']
    prefix = 'blob:' + transfer['hash'] + ':'
    rows = journal.execute(
        "SELECT key,value FROM baseline WHERE domain='knowledge' AND key>=? AND key<? ORDER BY key",
        (prefix, prefix[:-1] + ';'),
    ).fetchall()
    if len(rows) < transfer['parts']:
        raise DependencyPending('等待附件分片。')
    if len(rows) != transfer['parts'] or any(key != f'{prefix}{i:03}' for i, (key, _) in enumerate(rows)):
        raise ValueError('附件分片数量无效。')
    data = b''.join(base64.b64decode(json.loads(raw)['content'], validate=True) for _, raw in rows)
    if digest(data) != transfer['hash']:
        raise ValueError('附件传输摘要不匹配。')
    encoded, _pages, _notice = json.loads(data)
    blob = base64.b64decode(encoded, validate=True)
    if not 0 < len(blob) <= 5 * 1024 * 1024 or digest(blob) != value['asset_hash']:
        raise ValueError('附件原件摘要不匹配。')
    pages, notice = replica_attachment_index(value['filename'], value['kind'], blob)
    return blob, pages, notice


def apply(library, _domain, key, value, *, expected, journal):
    if key.startswith('blob:'):
        return  # The signed journal durably holds chunks until all parts of an original arrive.
    db = library.db
    with db:
        db.execute('BEGIN IMMEDIATE')
        path=key[7:] if key.startswith('folder:') else (value or {}).get('collection','')
        if path:
            blocked=_private(db)
            while path:
                if 'folder:'+path in blocked:
                    raise LocalChanged('工作区资料不能通过资料库配对修改。')
                path=path.rpartition('/')[0]
        if key.startswith('item:') and db.execute(
                "SELECT 1 FROM library_metadata WHERE source_id=? AND workspace<>''",(key[5:],)).fetchone():
            raise LocalChanged('工作区资料不能通过资料库配对修改。')
        if key.startswith('folder:'):
            path = key[7:]
            present = db.execute('SELECT 1 FROM library_folders WHERE path=?', (path,)).fetchone()
            if ({} if present else None) != expected:
                raise LocalChanged('文件夹已变化。')
            if value is not None:
                db.execute('INSERT INTO library_folders VALUES(?)', (path,))
            else:
                if db.execute("SELECT 1 FROM sources WHERE collection=? OR substr(collection,1,length(?)+1)=?||'/' LIMIT 1",
                              (path, path, path)).fetchone():
                    raise DependencyPending('文件夹内仍有资料。')
                db.execute('DELETE FROM library_folders WHERE path=?', (path,))
            return
        source_id = key[5:]
        row = db.execute(SELECT + ' WHERE id=?', (source_id,)).fetchone()
        if (document(library, row, {}) if row else None) != expected:
            raise LocalChanged('知识库资料已变化。')
        previous = library.header(source_id) if row else None
        if value is None:
            library.erase_source(source_id, previous)
            resolve(db, {previous[name] for name in ('title', 'filename') if previous[name]})
        else:
            collection = value['collection']
            if collection and not library.folder_exists(collection):
                raise DependencyPending('等待目标文件夹。')
            pages, notice = [value['note']], ''
            if value['transfer']:
                blob, pages, notice = read_asset(journal, value)
                _, pages, notice = library.store_asset(blob, pages, notice, local=False)
            params = [value[name] for name in FIELDS] + [len(pages), notice, source_id]
            if previous:
                db.execute('INSERT INTO history VALUES(?,?,?)', (source_id, previous['revision'], encode(previous)))
                assignments = ','.join(name + '=?' for name in FIELDS)
                db.execute(f"""UPDATE sources SET {assignments},page_count=?,index_notice=?,revision=revision+1,
                            updated=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?""", params)
            else:
                db.execute('INSERT INTO sources(' + ','.join(FIELDS) + ',page_count,index_notice,id) VALUES(?,?,?,?,?,?,?,?,?,?,?)', params)
            if value['transfer']:
                transfer = value['transfer']
                db.execute('INSERT OR REPLACE INTO peer_library_transfers VALUES(?,?,?,?)',
                           (source_id, value['asset_hash'], transfer['hash'], transfer['parts']))
            else:
                db.execute('DELETE FROM peer_library_transfers WHERE id=?', (source_id,))
            index_source(db, source_id)
            index_references(db, source_id, previous['title'] if previous else None)
            knowledge_library.update(library,source_id,{},kind='peer')
        db.execute('DELETE FROM embeddings WHERE NOT EXISTS(SELECT 1 FROM chunks WHERE chunks.digest=embeddings.digest)')
    library.semantic.wake.set()
