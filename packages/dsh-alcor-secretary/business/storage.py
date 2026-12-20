"""Owner-only Mac snapshots. Never open a live SQLite file as an archive member."""
from contextlib import closing
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import sys
import tempfile
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from business import vector_cache
from business.apple_cutover import exchange, offline
from business.apple_migration import pending_receipts

DBS = dict(projection='settings', briefing='briefings', bills='financial_events',
           knowledge='sources', calendar='calendar_events', tasks='todos')
DRAFTS = 'email/workspaces'
DRAFT = re.compile(r'[a-f0-9]{64}\.json')
ARCHIVE = re.compile(r'(manual|before|upgrade)-\d{8}-\d{12}-([a-f0-9]{64})\.zip')
PENDING = 'pending-restore.json'
RUNNING = 'restore-running.json'
RESULT = 'restore-result.json'


def check(ok):
    if not ok:
        raise ValueError('存储路径、版本或内容校验失败。')


def regular(path):
    check(not path.is_symlink())
    if not path.exists():
        return False
    check(path.is_file() and path.stat().st_nlink == 1)
    return True


def directory(path, create=False):
    check(not path.is_symlink())
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
    check(not path.exists() or path.is_dir())
    return path


def validate_root(root):
    directory(root)
    directory(root/'business')
    directory(root/'email')
    directory(root/DRAFTS)
    directory(root/'backups')


def write(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        file.write(json.dumps(data).encode())
        file.flush()
        os.fsync(file.fileno())
    temporary.replace(path)


def sha(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1024**2), b''):
            h.update(chunk)
    return h.hexdigest()


def reader(path):
    return closing(sqlite3.connect(path.as_uri()+'?mode=ro', uri=True, timeout=8))


def table(db, name):
    return db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",(name,)).fetchone()


def database(root, name):
    path = root/'business'/(name+'.sqlite3')
    for suffix in ('-wal','-shm','-journal'):
        regular(Path(str(path)+suffix))
    return path if regular(path) else None


def files(root):
    for name in DBS:
        path = database(root,name)
        if path:
            yield path
    for path in (root/DRAFTS).glob('*.json'):
        if DRAFT.fullmatch(path.name) and regular(path):
            check(path.stat().st_size<=24*1024**2)
            yield path


def verify(path):
    if path.suffix=='.sqlite3':
        with reader(path) as db:
            check(table(db,DBS[path.stem]))
            check(db.execute('PRAGMA quick_check').fetchall()==[('ok',)])
            if path.name=='projection.sqlite3' and table(db,'operations'):
                check(not db.execute('SELECT 1 FROM operations WHERE document IS NULL').fetchone())
    else:
        check(path.stat().st_size<=24*1024**2)
        body = json.loads(path.read_bytes())
        check(isinstance(body['version'],str) and all(isinstance(body['data'][key],list)
              for key in ('drafts','seen','answered')))


def snapshot(root, kind='manual', *, upgrade='briefing'):
    validate_root(root)
    folder = directory(root/'backups',True)
    if kind!='upgrade':
        check(not pending_receipts(root/'business'))
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        stage = Path(tmp)
        output = stage/'copy.zip'
        checksums = {}
        with zipfile.ZipFile(output,'x',zipfile.ZIP_DEFLATED,compresslevel=4) as archive:
            paths = [database(root,upgrade)] if kind=='upgrade' else files(root)
            for path in paths:
                name = str(path.relative_to(root))
                copy = stage/path.name
                if path.suffix=='.sqlite3':
                    with reader(path) as source, closing(sqlite3.connect(copy)) as target:
                        source.backup(target,pages=512)
                        target.execute('PRAGMA journal_mode=DELETE')
                        if path.name=='knowledge.sqlite3' and table(target,'embeddings'):
                            with target:
                                target.execute('DELETE FROM embeddings')
                                if table(target,'finder_roots'):
                                    from business.knowledge_finder import invalidate
                                    invalidate(target,backup=True)
                            target.execute('VACUUM')
                else:
                    shutil.copyfile(path,copy)
                verify(copy)
                checksums[name] = sha(copy)
                archive.write(copy,name)
                copy.unlink()
            check(checksums)
            archive.writestr('manifest.json',json.dumps(dict(version=1,files=checksums)))
        output.chmod(0o600)
        with zipfile.ZipFile(output) as archive:
            check(archive.testzip() is None)
        target = folder/f'{kind}-{datetime.now():%Y%m%d-%H%M%S%f}-{sha(output)}.zip'
        check(not regular(target))
        output.rename(target)
        return target


def validated(root, name):
    match = ARCHIVE.fullmatch(name)
    check(match)
    path = root/'backups'/name
    check(regular(path) and sha(path)==match[2])
    return path


def unpack(root, name, stage):
    with zipfile.ZipFile(validated(root,name)) as archive:
        manifest = json.loads(archive.read('manifest.json'))
        members = manifest['files']
        check(manifest['version']==1 and members and isinstance(members,dict))
        check(sorted(archive.namelist())==sorted(['manifest.json',*members]))
        for member, checksum in members.items():
            dest = Path(member)
            check(member in {f'business/{n}.sqlite3' for n in DBS} or
                  (member==DRAFTS+'/'+dest.name and DRAFT.fullmatch(dest.name)))
            copy = stage/dest.name
            info = archive.getinfo(member)
            check(info.file_size>0 and (dest.suffix!='.json' or info.file_size<=24*1024**2))
            with archive.open(member) as source, copy.open('xb') as target:
                shutil.copyfileobj(source,target)
            copy.chmod(0o600)
            check(sha(copy)==checksum)
            verify(copy)
    return list(members)


def check_restore(root):
    check(not pending_receipts(root/'business'))
    for filename in ('peer-devices.sqlite3','peer-devices-dev.sqlite3'):
        path = root/'business'/filename
        if regular(path):
            with reader(path) as db:
                if table(db,'settings'):
                    config = db.execute("SELECT v FROM settings WHERE k='config'").fetchone()
                    check(not config or not json.loads(config[0]).get('enabled'))


def queue(root, name):
    validate_root(root)
    check(not regular(root/RUNNING))
    check_restore(root)
    with tempfile.TemporaryDirectory(dir=root/'backups') as tmp:
        unpack(root,name,Path(tmp))
    write(root/PENDING,name)


def preserve_permissions(original, candidate):
    # Never re-enable an Apple source or forget a write receipt on rollback.
    if candidate.name=='knowledge.sqlite3':
        with closing(sqlite3.connect(candidate)) as db, db:
            if table(db,'finder_roots'):
                from business.knowledge_finder import invalidate
                invalidate(db,backup=True)
        return
    if candidate.name=='briefing.sqlite3':
        with closing(sqlite3.connect(candidate)) as db, db:
            if not table(db,'briefing_preferences'):
                return
            push = None
            if original.exists():
                with reader(original) as live:
                    if table(live,'briefing_preferences'):
                        row = live.execute('SELECT preferences FROM briefing_preferences WHERE id=1').fetchone()
                        if row:
                            push = json.loads(row[0]).get('_channel_push')
            row = db.execute('SELECT preferences FROM briefing_preferences WHERE id=1').fetchone()
            preferences = json.loads(row[0]) if row else {}
            preferences.pop('_channel_push',None)
            if push is not None:
                preferences['_channel_push'] = push
            if row or push is not None:
                db.execute('INSERT OR REPLACE INTO briefing_preferences VALUES(1,?)',(json.dumps(preferences),))
        return
    if candidate.name!='projection.sqlite3':
        return
    with closing(sqlite3.connect(candidate)) as db, db:
        if not table(db,'settings'):
            return
        selection = "key GLOB 'eventkit:tasks*' OR key GLOB 'eventkit:calendar*' OR key IN ('sources','source_groups')"
        db.execute('DELETE FROM settings WHERE '+selection)
        if original.exists():
            with reader(original) as live:
                rows = live.execute("SELECT * FROM settings WHERE key GLOB 'eventkit:op:*' OR "+selection)
                db.executemany('INSERT OR REPLACE INTO settings VALUES (?,?)',rows)


def prepare_directories(root, name, stage):
    members = unpack(root,name,stage)
    changes = {}
    for folder in ('business',DRAFTS):
        names = {Path(m).name for m in members if str(Path(m).parent)==folder}
        if not names:
            continue
        if folder==DRAFTS:
            directory(root/'email',True)
        live = directory(root/folder,True)
        # offline() excludes running workers. A crash may still leave a committed
        # WAL. The safety backup reads it through SQLite before the swap; never
        # pair stale sidecars with a restored database.
        for child in live.rglob('*'):
            check(not child.is_symlink() and (child.is_dir() or regular(child)))
        new = stage/live.name
        omit = names | {n+s for n in names if n.endswith('.sqlite3') for s in ('-shm','-wal','-journal')}
        shutil.copytree(live,new,ignore=lambda src,entries: omit if Path(src)==live else set())
        for filename in names:
            candidate = stage/filename
            preserve_permissions(live/filename,candidate)
            if folder==DRAFTS and (live/filename).exists():
                current = json.loads((live/filename).read_bytes())
                locked = {d['id'] for d in current['data']['drafts'] if d.get('locked')}
                saved = json.loads(candidate.read_bytes())
                for draft in saved['data']['drafts']:
                    if draft.get('id') in locked:
                        draft['locked'] = True
                write(candidate,saved)
            candidate.rename(new/filename)
        changes[folder] = [live.stat().st_ino,new.stat().st_ino]
    return changes


def rollback(root):
    journal = json.loads((root/RUNNING).read_bytes())
    check(re.fullmatch(r'restore-[a-zA-Z0-9_]+',journal['stage']))
    stage = directory(root/'backups'/journal['stage'])
    for folder, pair in journal['changes'].items():
        check(folder in ('business',DRAFTS))
        live = directory(root/folder)
        other = directory(stage/live.name)
        current = [live.stat().st_ino,other.stat().st_ino]
        if current==pair[::-1]:
            exchange(live,other)
        else:
            check(current==pair)
    (root/PENDING).unlink(missing_ok=True)
    (root/RUNNING).unlink()
    shutil.rmtree(stage)


def apply_pending(root):
    validate_root(root)
    with offline(root/'business'):
        if regular(root/RUNNING):
            rollback(root)
            write(root/RESULT,'failed')
            return
        name = json.loads((root/PENDING).read_bytes())
        stage = Path(tempfile.mkdtemp(prefix='restore-',dir=root/'backups'))
        try:
            check_restore(root)
            changes = prepare_directories(root,name,stage)
            snapshot(root,'before')
            write(root/RUNNING,dict(stage=stage.name,changes=changes))
            for folder in changes:
                exchange(root/folder,stage/Path(folder).name)
            (root/PENDING).unlink()
            (root/RUNNING).unlink()
        except Exception:
            if regular(root/RUNNING):
                rollback(root)
            else:
                (root/PENDING).unlink(missing_ok=True)
                shutil.rmtree(stage)
            write(root/RESULT,'failed')
            raise
        write(root/RESULT,'done')
        shutil.rmtree(stage)


def status(root):
    validate_root(root)
    sizes = dict.fromkeys((*DBS,'mail'),0)
    cache = dict(mib=vector_cache.DEFAULT,bytes=0,paused=False)
    details = dict(managed=0,linked=0)
    for path in files(root):
        if path.suffix=='.json':
            sizes['mail'] += path.stat().st_size
            continue
        sizes[path.stem] = path.stat().st_size
        for suffix in ('-wal','-shm','-journal'):
            aux = Path(str(path)+suffix)
            if regular(aux):
                sizes[path.stem] += aux.stat().st_size
        if path.stem=='knowledge':
            with reader(path) as db:
                if table(db,'vector_policy'):
                    cache = vector_cache.status(db)
                if table(db,'assets'):
                    details['managed'] = db.execute('SELECT count(*) FROM assets').fetchone()[0]
                if table(db,'finder_roots'):
                    details['indexed']=db.execute('SELECT count(*) FROM finder_docs').fetchone()[0]
                if table(db,'local_file_links'):
                    details['linked'] = db.execute('SELECT count(*) FROM local_file_links').fetchone()[0]
    backups = [dict(id=p.name,bytes=p.stat().st_size,time=int(p.stat().st_mtime*1000))
               for p in (root/'backups').glob('*.zip') if ARCHIVE.fullmatch(p.name) and regular(p)]
    pending = json.loads((root/PENDING).read_bytes()) if regular(root/PENDING) else None
    outcome = json.loads((root/RESULT).read_bytes()) if regular(root/RESULT) else None
    return dict(sizes=sizes,cache=cache,details=details,backups=sorted(backups,key=lambda r:-r['time']),
                pending=pending,outcome=outcome)


def configure(root, mib):
    path = database(root,'knowledge')
    if not path:
        if mib is None:
            return
        path = directory(root/'business',True)/'knowledge.sqlite3'
    from business.knowledge_index import install, connect
    with closing(connect(path)) as db:
        if not table(db,'embeddings'):
            install(db)
        vector_cache.install(db)
        with db:
            vector_cache.configure(db,mib)
            if mib is None and table(db,'finder_roots'):
                from business.knowledge_finder import invalidate
                invalidate(db)


def start(root):
    if regular(root/RUNNING) or regular(root/PENDING):
        try:
            apply_pending(root)
        except Exception:
            # Proceed only after a complete rollback. An interrupted swap must
            # never expose a mixture of two backups to a worker.
            if regular(root/RUNNING) or regular(root/PENDING):
                raise
    path = database(root,'briefing')
    if path:
        with reader(path) as db:
            from business.briefing.domain.bodies import FIELDS
            old = not table(db,'briefing_bodies') and any(table(db,t) and db.execute(
                f'SELECT 1 FROM {t} LIMIT 1').fetchone() for t,_ in FIELDS)
        if old:
            snapshot(root,'upgrade')


def main(root, request):
    validate_root(root)
    action = request['action']
    if action=='start':
        start(root)
        return True
    if action=='backup':
        snapshot(root)
    elif action=='restore':
        queue(root,request['id'])
    elif action=='cancel':
        check(not regular(root/RUNNING))
        (root/PENDING).unlink(missing_ok=True)
    elif action=='clear':
        from business.briefing.domain import bodies
        path = database(root,'briefing')
        if path:
            with closing(sqlite3.connect(path,timeout=8)) as db, db:
                if table(db,'briefing_bodies'):
                    bodies.collect(db)
        configure(root,None)
    elif action=='limit':
        configure(root,request['mib'])
    elif action=='folder':
        directory(root/'backups',True)
    elif action=='reveal':
        validated(root,request['id'])
    else:
        check(action=='status')
    return status(root)


if __name__=='__main__':
    os.umask(0o077)
    print(json.dumps(main(Path(sys.argv[1]),json.loads(sys.argv[2]))))
