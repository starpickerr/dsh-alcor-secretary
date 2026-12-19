"""Offline Mac cutover. No automatic startup, Remote or agent entry point.

The two complete directories trade places in one filesystem operation. The
original stays intact; its digest, not a mutable step counter, identifies it
after a crash. Never roll back over subsequent edits.
"""
from contextlib import contextmanager, ExitStack, closing
import ctypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile

from business.apple_provider import digest


@contextmanager
def worker_lock(root):
    """Keep the live root stable for the worker lifetime, including before SQLite opens."""
    import fcntl
    parent = Path(root).parent
    parent.mkdir(parents=True,exist_ok=True)
    fd = os.open(parent, os.O_RDONLY)
    try:
        fcntl.flock(fd,fcntl.LOCK_SH|fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def tree(root):
    if not root.is_dir() or root.is_symlink():
        raise ValueError('迁移目录无效。')
    files = {}
    for path in sorted(root.rglob('*')):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise ValueError('业务库包含链接或特殊文件。')
        if path.is_file():
            if path.name.endswith(('-wal','-shm','-journal')) or path.stat().st_nlink!=1:
                raise ValueError('库未离线或存在多重链接。')
            with path.open('rb') as f:
                h = hashlib.sha256()
                for block in iter(lambda: f.read(1024*1024),b''):
                    h.update(block)
                files[str(path.relative_to(root))] = h.hexdigest()
    return digest(files)


@contextmanager
def offline(root):
    if sys.platform != 'darwin':
        raise ValueError('当前系统不支持原子切换。')
    import fcntl
    if root.name!='business' or root.is_symlink() or root.parent.is_symlink():
        raise ValueError('请指定实际的离线 business 目录。')
    with ExitStack() as stack:
        # New business workers hold a shared lock on this stable parent directory.
        fd = os.open(root.parent,os.O_RDONLY)
        stack.callback(os.close,fd)
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        legacy = root.parent/'apple-sync'/'.sync-worker.lock'
        if legacy.is_symlink() or legacy.parent.is_symlink():
            raise ValueError('旧同步锁路径无效。')
        if legacy.exists():
            lock = stack.enter_context(legacy.open('rb'))
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        yield


def prepare(root, bridge, accepted=()):
    from business.apple_migration import audit, stage
    root = Path(root)
    with offline(root):
        before = tree(root)
        review = audit(root,bridge,accepted)
        if not review.ready:
            raise ValueError('仍有未解决的迁移问题。')
        with tempfile.TemporaryDirectory(dir=root.parent) as tmp:
            work = Path(tmp)/'work'
            work.mkdir(mode=0o700)
            other = work/'other'
            stage(root,other,review.inventory,accepted=accepted)
            for db in other.iterdir():
                with closing(sqlite3.connect(db)) as conn:
                    if conn.execute('PRAGMA integrity_check').fetchone()[0]!='ok' or conn.execute('PRAGMA foreign_key_check').fetchone():
                        raise ValueError('候选库完整性检查失败。')
            # Keep unrelated data byte-identical across the directory exchange.
            for path in root.iterdir():
                if path.name in ('tasks.sqlite3','calendar.sqlite3','projection.sqlite3'):
                    continue
                copy = shutil.copytree if path.is_dir() else shutil.copy2
                copy(path,other/path.name)
            plan = dict(version=1,base=digest(str(root.resolve())),before=before,after=tree(other),
                        inventory=digest(review.inventory),accepted=sorted(accepted))
            if tree(root)!=before or before==plan['after']:
                raise ValueError('原库发生变化或没有可用迁移。')
            token = digest(plan)
            (work/'plan.json').write_text(json.dumps(plan))
            target = root.parent/'.apple-cutover'
            if target.exists() or target.is_symlink():
                raise ValueError('已有候选库或回滚点，不能覆盖。')
            work.rename(target)
    return token


def exchange(a, b):
    libc = ctypes.CDLL(None,use_errno=True)
    rc = libc.renamex_np(bytes(a),bytes(b),2)  # RENAME_SWAP
    if rc!=0:
        raise OSError(ctypes.get_errno(),'文件系统无法原子切换，未进行分步覆盖。')


def _swap(root, token, bridge, reverse):
    root = Path(root)
    with offline(root):
        work = root.parent/'.apple-cutover'
        manifest, other = work/'plan.json', work/'other'
        if work.is_symlink() or manifest.is_symlink():
            raise ValueError('迁移目录无效。')
        plan = json.loads(manifest.read_text())
        if digest(plan)!=token or plan['version']!=1 or plan['base']!=digest(str(root.resolve())):
            raise ValueError('迁移方案不匹配。')
        source,destination = (other,root) if reverse else (root,other)
        if not reverse:
            from business.apple_migration import audit
            review = audit(root,bridge,plan['accepted'])
            if not review.ready or digest(review.inventory)!=plan['inventory']:
                raise ValueError('Apple 或本地状态已变化。')
        if tree(source)!=plan['before'] or tree(destination)!=plan['after']:
            raise ValueError('版本已变化或已切换，不能覆盖。')
        exchange(root,other)


def switch(root, bridge, token):
    _swap(root,token,bridge,False)


def rollback(root, token):
    _swap(root,token,None,True)
