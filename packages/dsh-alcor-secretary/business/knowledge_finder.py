"""Owner-selected Finder sources. Content is rebuildable, notes and identity are not."""

import hashlib
import json
import os
import re
import shutil
import sqlite3
import stat
import threading
from pathlib import Path
from uuid import uuid4

from business.knowledge_index import connect, passages, tokens
from business.knowledge_parser import FORMATS, MAX_FILE, parse

MAX_CACHE = 128 * 1024**2  # indexed UTF-8 passages plus the terms sent to FTS
SCHEMA = """
BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS finder_roots(
 id TEXT PRIMARY KEY, workspace TEXT NOT NULL, path TEXT NOT NULL, identity TEXT NOT NULL,
 folder INTEGER NOT NULL, state TEXT NOT NULL, epoch INTEGER DEFAULT 0, progress TEXT DEFAULT '',
 UNIQUE(workspace,identity));
CREATE TABLE IF NOT EXISTS finder_docs(
 id TEXT PRIMARY KEY, root TEXT NOT NULL REFERENCES finder_roots(id), identity TEXT NOT NULL,
 name TEXT NOT NULL, stamp TEXT NOT NULL, digest TEXT, revision INTEGER DEFAULT 1,
 issue TEXT DEFAULT '', note TEXT DEFAULT '', failed TEXT DEFAULT '', UNIQUE(root,identity));
CREATE INDEX IF NOT EXISTS finder_digest ON finder_docs(digest);
CREATE TABLE IF NOT EXISTS finder_pages(
 digest TEXT, page INTEGER, location TEXT, body TEXT, cost INTEGER, PRIMARY KEY(digest,page));
CREATE VIRTUAL TABLE IF NOT EXISTS finder_fts USING fts5(digest UNINDEXED, page UNINDEXED,
 start UNINDEXED, stop UNINDEXED, terms);
CREATE TABLE IF NOT EXISTS finder_chunks(
 id INTEGER PRIMARY KEY, digest TEXT, lang TEXT, asset TEXT);
CREATE INDEX IF NOT EXISTS finder_vector ON finder_chunks(digest);
CREATE INDEX IF NOT EXISTS finder_asset ON finder_chunks(asset);
COMMIT;
"""
JOIN = """ FROM finder_docs d JOIN finder_roots r ON r.id=d.root
           WHERE r.workspace=? AND r.state IN ('ready','indexing','waiting') """
FIELDS = "SELECT d.*,r.path,r.identity AS grant_id,r.folder,r.state"


def install(db):
    db.executescript(SCHEMA)


def identity(st):
    return f"{st.st_dev}:{st.st_ino}:{getattr(st, 'st_birthtime', 0)}"


def stamp(st):
    return f"{st.st_size}:{st.st_mtime_ns}:{st.st_ctime_ns}"


def checked(path, folder=False):
    if not path.is_absolute() or path.resolve(strict=True) != path:
        raise OSError()
    st = path.lstat()
    if not (stat.S_ISDIR(st.st_mode) if folder else stat.S_ISREG(st.st_mode) and st.st_nlink == 1):
        raise OSError()
    return st


def target(doc):
    base = Path(doc["path"])
    st = checked(base, doc["folder"])
    if identity(st) != doc["grant_id"]:
        raise OSError()
    path = base / doc["name"] if doc["folder"] else base
    if doc["folder"] and (not path.is_relative_to(base) or ".." in path.parts):
        raise OSError()
    return path


def open_verified(doc):
    # Walk from / without following intermediate links, including during renames.
    path = target(doc)
    fd = os.open("/", os.O_RDONLY)
    try:
        for i, part in enumerate(path.parts[1:], 1):
            flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
            child = os.open(part, flags | (os.O_DIRECTORY if i < len(path.parts) - 1 else 0), dir_fd=fd)
            os.close(fd)
            fd = child
            if i == len(Path(doc["path"]).parts) - 1 and identity(os.fstat(fd)) != doc["grant_id"]:
                raise OSError()
        st = os.fstat(fd)
        if (
            not stat.S_ISREG(st.st_mode)
            or st.st_nlink != 1
            or identity(st) != doc["identity"]
            or stamp(st) != doc["stamp"]
        ):
            raise OSError()
        return os.fdopen(os.dup(fd), "rb")
    finally:
        os.close(fd)


def live(doc):
    if not doc or not doc["digest"] or not doc["stamp"]:
        return False
    try:
        with open_verified(doc):
            return True
    except (OSError, ValueError, RuntimeError):
        return False


def discard(db, digest):
    db.execute("DELETE FROM finder_pages WHERE digest=?", (digest,))
    db.execute("DELETE FROM finder_fts WHERE digest=?", (digest,))
    db.execute("DELETE FROM finder_chunks WHERE asset=?", (digest,))
    db.execute("""DELETE FROM embeddings WHERE NOT EXISTS(SELECT 1 FROM chunks WHERE chunks.digest=embeddings.digest)
                  AND NOT EXISTS(SELECT 1 FROM finder_chunks WHERE finder_chunks.digest=embeddings.digest)""")


def prune(db, all_pages=False):
    if all_pages:
        db.execute("DELETE FROM finder_pages")
        db.execute("DELETE FROM finder_fts")
        # FTS5 keeps removed terms in old segments even through VACUUM.
        # Rebuild the empty table before a snapshot can leave this profile.
        db.execute("INSERT INTO finder_fts(finder_fts) VALUES('rebuild')")
        db.execute("DELETE FROM finder_chunks")
        return
    for (digest,) in db.execute("""SELECT DISTINCT digest FROM finder_pages p WHERE NOT EXISTS(
        SELECT 1 FROM finder_docs d JOIN finder_roots r ON d.root=r.id WHERE d.digest=p.digest AND r.state!='revoked')""").fetchall():
        discard(db, digest)


def invalidate(db, backup=False):
    prune(db, True)
    if backup:
        db.execute("UPDATE finder_roots SET state='revoked',progress='',epoch=epoch+1")
    else:
        db.execute("UPDATE finder_roots SET state='paused',progress='',epoch=epoch+1 WHERE state!='revoked'")


def control(lib, method, args):
    db = lib.db
    scope = lib.workspace
    if lib.actor != "owner" or not scope:
        raise ValueError("请在当前工作区管理本机索引。")
    if method == "finder_list":
        result = []
        for row in db.execute("SELECT * FROM finder_roots WHERE workspace=? ORDER BY rowid DESC", (scope,)):
            docs = [
                dict(d)
                for d in db.execute(
                    "SELECT id,name,issue,note,revision FROM finder_docs WHERE root=? ORDER BY name", (row["id"],)
                )
            ]
            result.append(
                dict(
                    id=row["id"],
                    name=Path(row["path"]).name,
                    folder=bool(row["folder"]),
                    state=row["state"],
                    progress=row["progress"],
                    docs=docs,
                )
            )
        return result
    with db:
        db.execute("BEGIN IMMEDIATE")
        if method == "finder_add":
            path = Path(args["path"])
            folder = args.get("folder") is True
            try:
                value = identity(checked(path, folder))
                if (
                    path == Path("/")
                    or path == Path.home()
                    or not folder
                    and path.suffix.lower() not in FORMATS
                    or lib.root.resolve().is_relative_to(path)
                    or path.is_relative_to(lib.root.resolve())
                ):
                    raise OSError()
            except (OSError, RuntimeError):
                raise ValueError("请选择支持的文件或单独的资料目录。") from None
            previous = db.execute(
                "SELECT id FROM finder_roots WHERE workspace=? AND identity=?", (scope, value)
            ).fetchone()
            uid = previous[0] if previous else str(uuid4())
            if args.get("id") and args["id"] != uid:
                raise ValueError("身份不匹配。请单独添加新来源，不会按同名文件覆盖旧批注。")
            db.execute(
                """INSERT INTO finder_roots(id,workspace,path,identity,folder,state) VALUES(?,?,?,?,?,'waiting')
                ON CONFLICT(id) DO UPDATE SET path=excluded.path,state='waiting',epoch=epoch+1,progress=''""",
                (uid, scope, str(path), value, int(folder)),
            )
            return dict(id=uid)
        uid = args.get("id")
        if method in ("finder_note", "finder_target"):
            doc = db.execute(
                FIELDS + JOIN + " AND d.id=? AND d.revision=?", (scope, uid, args.get("revision"))
            ).fetchone()
            if not live(doc):
                raise ValueError("原件或权限已变化，请重新核对。")
            if method == "finder_target":
                return str(target(doc))
            note = args.get("text")
            if not isinstance(note, str) or len(note) > 20000:
                raise ValueError("批注过长。")
            if (
                db.execute(
                    "UPDATE finder_docs SET note=? WHERE id=? AND note=?", (note, uid, args.get("previous", ""))
                ).rowcount
                != 1
            ):
                raise ValueError("批注已变化，请重新打开核对。")
            return True
        state = {"finder_pause": "paused", "finder_retry": "waiting", "finder_revoke": "revoked"}.get(method)
        if (
            not state
            or not db.execute(
                """UPDATE finder_roots SET state=?,epoch=epoch+1,progress=''
                WHERE id=? AND workspace=? AND state!='revoked'""",
                (state, uid, scope),
            ).rowcount
        ):
            raise ValueError("请重新选择来源并授权。")
        if state == "revoked":
            db.execute("UPDATE finder_docs SET stamp='',issue='' WHERE root=?", (uid,))
            # Retain hashes for version comparison, never retain a sole revoked copy of a page.
            for (digest,) in db.execute(
                """SELECT DISTINCT digest FROM finder_docs WHERE root=? AND digest NOT IN
                    (SELECT digest FROM finder_docs d JOIN finder_roots r ON r.id=d.root
                     WHERE r.state!='revoked' AND digest IS NOT NULL)""",
                (uid,),
            ).fetchall():
                discard(db, digest)
            db.execute("INSERT INTO finder_fts(finder_fts) VALUES('optimize')")
        if state == "waiting":
            db.execute("UPDATE finder_docs SET failed='' WHERE root=? AND issue<>''", (uid,))
        return True


def files(root):
    base = Path(root["path"])
    if identity(checked(base, root["folder"])) != root["identity"]:
        raise OSError()
    if not root["folder"]:
        yield base, base.name
        return

    def fail(error):
        raise error

    count = 0
    for parent, dirs, names in os.walk(base, onerror=fail, followlinks=False):
        dirs[:] = [
            d
            for d in dirs
            if not d.startswith(".") and not d.endswith((".app", ".bundle", ".photoslibrary", ".git"))
        ]
        for name in sorted(names):
            p = Path(parent) / name
            if name.startswith(".") or p.suffix.lower() not in FORMATS:
                continue
            if not p.is_symlink() and p.is_file():
                count += 1
                if count > 5000:
                    raise OSError()
                yield p, str(p.relative_to(base))


class Cancelled(Exception):
    pass


def prepare(db, pages, tick, digest):
    used = db.execute("SELECT coalesce(sum(cost),0) FROM finder_pages WHERE digest<>?", (digest,)).fetchone()[0]
    plan = []
    for i, (location, body) in enumerate(pages, 1):
        if i % 16 == 1:
            tick(i, len(pages))
        chunks = []
        cost = len(body.encode())
        for start, end, part in passages(body):
            terms = " ".join(tokens(part))
            lang = "zh-Hans" if re.search(r"[一-鿿]", part) else "en"
            cost += len(terms.encode())
            chunks.append((start, end, terms, lang, hashlib.sha256(part.encode()).hexdigest()))
        used += cost
        if used > MAX_CACHE:
            raise ValueError("超过本机全文缓存预算，请解除不需要的来源或清理缓存后重试。")
        plan.append((i, location, body, cost, chunks))
    return plan


def index_file(db, root, path, name, st, tick):
    rid = root["id"]
    uid = identity(st)
    now = stamp(st)
    old = db.execute("SELECT * FROM finder_docs WHERE root=? AND identity=?", (rid, uid)).fetchone()
    if not old and db.execute("SELECT 1 FROM finder_docs WHERE root=? AND name=?", (rid, name)).fetchone():
        with db:
            db.execute(
                "UPDATE finder_docs SET issue='同名原件已替换，请单独授权新文件。' WHERE root=? AND name=?",
                (rid, name),
            )
        return
    cached = (
        old
        and old["digest"]
        and db.execute("SELECT 1 FROM finder_pages WHERE digest=? LIMIT 1", (old["digest"],)).fetchone()
    )
    retry = old and root["state"] == "waiting" and old["issue"].startswith(("解析超时", "部分页面"))
    if not retry and old and old["name"] == name and (old["stamp"] == now and cached or old["failed"] == now):
        return
    doc = dict(
        path=root["path"], grant_id=root["identity"], folder=root["folder"], name=name, identity=uid, stamp=now
    )
    pages = None
    issue = ""
    digest = None
    try:
        if st.st_size > MAX_FILE:
            raise ValueError("超过 64 MiB，请拆分后重试。")
        with open_verified(doc) as f:
            data = f.read(MAX_FILE + 1)
            if len(data) != st.st_size or stamp(os.fstat(f.fileno())) != now:
                raise OSError()
        tick(0, 0)
        digest = hashlib.sha256(data).hexdigest()
        cached_doc = db.execute(
            """SELECT issue FROM finder_docs WHERE digest=? AND stamp<>'' AND
            EXISTS(SELECT 1 FROM finder_pages WHERE digest=?) LIMIT 1""",
            (digest, digest),
        ).fetchone()
        if retry or not cached_doc:
            if shutil.disk_usage(db.execute("PRAGMA database_list").fetchone()[2]).free < 512 * 1024**2:
                raise ValueError("没有足够的本机空间，请释放空间后重试。")
            suffix = path.suffix.lower()
            if retry and cached_doc and suffix == ".pdf":
                # A retry can lose a different scan. Reuse text only for identical bytes and page location.
                def previous_page(number, location):
                    row = db.execute(
                        "SELECT body FROM finder_pages WHERE digest=? AND page=? AND location=?",
                        (digest, number, location),
                    ).fetchone()
                    return row[0] if row else None

                sections, issue = parse(data, suffix, tick, previous_page=previous_page)
            else:
                sections, issue = parse(data, suffix, tick)
            if retry and cached_doc:
                count = db.execute("SELECT count(*) FROM finder_pages WHERE digest=?", (digest,)).fetchone()[0]
                if len(sections) < count:
                    return
            pages = prepare(db, sections, tick, digest)
        else:
            issue = cached_doc[0]
    except Cancelled:
        raise
    except Exception as exc:
        if retry and old["stamp"] == now and cached:
            return
        # Keep the last good version but never return it for different bytes.
        issue = (
            str(exc)
            if type(exc) == ValueError and str(exc).startswith(("超过", "没有", "压缩文档", "部分页面"))
            else "解析失败，请检查文件格式、加密或访问权限后重试。"
        )
        digest = None
        pages = None
    tick(0, 0)
    if stamp(checked(path)) != now:
        raise OSError()
    with db:
        db.execute("BEGIN IMMEDIATE")
        tick(0, 0, False)
        if pages:
            if db.execute("SELECT 1 FROM finder_pages WHERE digest=? LIMIT 1", (digest,)).fetchone():
                discard(db, digest)
            db.execute("UPDATE finder_docs SET issue=? WHERE digest=? AND stamp<>''", (issue, digest))
            for i, location, body, cost, chunks in pages:
                db.execute("INSERT INTO finder_pages VALUES(?,?,?,?,?)", (digest, i, location, body, cost))
                for start, end, terms, lang, chunk_digest in chunks:
                    cid = db.execute(
                        "INSERT INTO finder_fts VALUES(?,?,?,?,?)", (digest, i, start, end, terms)
                    ).lastrowid
                    db.execute("INSERT INTO finder_chunks VALUES(?,?,?,?)", (cid, chunk_digest, lang, digest))
        if old:
            db.execute(
                """UPDATE finder_docs SET name=?,stamp=?,issue=?,digest=coalesce(?,digest),
                failed=?,revision=revision+? WHERE id=?""",
                (
                    name,
                    now if digest else "",
                    issue,
                    digest,
                    "" if digest else now,
                    int(bool(digest and old["digest"] != digest)),
                    old["id"],
                ),
            )
        else:
            db.execute(
                """INSERT INTO finder_docs(id,root,identity,name,stamp,digest,issue,failed)
                VALUES(?,?,?,?,?,?,?,?)""",
                ("f-" + str(uuid4()), rid, uid, name, now if digest else "", digest, issue, "" if digest else now),
            )

    return bool(pages)


def scan(db, stop=None, on_index=None):
    for root in db.execute("SELECT * FROM finder_roots WHERE state IN ('waiting','indexing','ready')").fetchall():
        key = (root["id"], root["epoch"])

        def tick(done, total, write=True):
            if stop and stop.is_set():
                raise Cancelled()
            if not db.execute("SELECT 1 FROM finder_roots WHERE id=? AND epoch=?", key).fetchone():
                raise Cancelled()
            if write:
                label = f"{index}/{len(todo)}" + (f" · {done}/{total}" if total else "")
                with db:
                    db.execute(
                        "UPDATE finder_roots SET progress=?,state='indexing' WHERE id=? AND epoch=?", (label, *key)
                    )

        try:
            seen = set()
            todo = list(files(root))
            for index, (path, name) in enumerate(todo, 1):
                tick(0, 0, False)
                try:
                    st = checked(path)
                    seen.add(identity(st))
                    if index_file(db, root, path, name, st, tick) and on_index:
                        on_index()
                except OSError:
                    continue
            with db:
                tick(0, 0, False)
                for row in db.execute(
                    "SELECT id,identity,issue FROM finder_docs WHERE root=?", (root["id"],)
                ).fetchall():
                    if row["identity"] not in seen and not row["issue"].startswith("同名"):
                        db.execute(
                            "UPDATE finder_docs SET issue='原件失联或移出授权范围。',stamp='' WHERE id=?",
                            (row["id"],),
                        )
                label = f"{len(seen)} 份文件"
                db.execute(
                    "UPDATE finder_roots SET state='ready',progress=? WHERE id=? AND epoch=? AND (state!='ready' OR progress<>?)",
                    (label, *key, label),
                )
                prune(db)
        except Cancelled:
            continue
        except (OSError, RuntimeError, ValueError):
            with db:
                db.execute(
                    "UPDATE finder_roots SET state='offline',progress='检查位置、权限或目录规模（最多 5000 份）。' WHERE id=? AND epoch=?",
                    key,
                )


class Watcher:
    def __init__(self, path, on_index):
        self.on_index = on_index
        self.stop = threading.Event()
        self.wake = threading.Event()
        self.thread = threading.Thread(target=self.run, args=(path,), daemon=True)
        self.thread.start()

    def run(self, path):
        db = connect(path)
        try:
            while not self.stop.is_set():
                self.wake.clear()
                try:
                    scan(db, self.stop, self.on_index)
                except sqlite3.Error:
                    pass
                self.wake.wait(30)
        finally:
            db.close()

    def close(self):
        self.stop.set()
        self.wake.set()
        self.thread.join(timeout=2)


def read(lib, args, reference=False):
    doc = lib.db.execute(FIELDS + JOIN + " AND d.id=?", (lib.workspace, args.get("id"))).fetchone()
    if not live(doc):
        raise ValueError("原件或权限已变化，请在本机索引中核对。")
    if args.get("revision", doc["revision"]) != doc["revision"]:
        raise ValueError("原件版本已变化，此引用已过期。请重新检索。")
    page = args.get("page", 1)
    if type(page) != int or page < 1:
        raise ValueError("位置无效。")
    row = lib.db.execute(
        "SELECT location,body FROM finder_pages WHERE digest=? AND page=?", (doc["digest"], page)
    ).fetchone()
    if not row:
        raise ValueError("此位置未编入索引。")
    result = dict(id=doc["id"], revision=doc["revision"], title=Path(doc["name"]).name, kind="finder", page=page)
    if reference:
        return result
    count = lib.db.execute("SELECT count(*) FROM finder_pages WHERE digest=?", (doc["digest"],)).fetchone()[0]
    return dict(
        result,
        location=row[0],
        text=row[1],
        page_count=count,
        index_notice=doc["issue"],
        note=doc["note"] if lib.actor == "owner" else "",
        collection="",
        historical=False,
    )


def vector_batch(db, lang, model):
    rows = db.execute(
        """SELECT c.digest,c.asset,f.start,f.stop,p.body FROM finder_chunks c
        JOIN finder_fts f ON f.rowid=c.id JOIN finder_pages p ON p.digest=f.digest AND p.page=f.page
        WHERE c.lang=? AND NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.model=? AND e.digest=c.digest)
        AND EXISTS(SELECT 1 FROM finder_docs d JOIN finder_roots r ON r.id=d.root
             WHERE d.digest=c.asset AND d.stamp<>'' AND r.state IN ('ready','indexing'))
        LIMIT 96""",
        (lang, model),
    )
    allowed = {}
    batch = []
    for row in rows:
        digest = row["asset"]
        if digest not in allowed:
            candidates = db.execute(
                FIELDS
                + """ FROM finder_docs d JOIN finder_roots r ON d.root=r.id
                WHERE d.digest=? AND r.state IN ('ready','indexing')""",
                (digest,),
            )
            allowed[digest] = any(live(doc) for doc in candidates)
        if allowed[digest]:
            batch.append(dict(digest=row["digest"], text=row["body"][row["start"] : row["stop"]]))
            if len(batch) == 24:
                break
    return batch


def rank(query, items):
    """Prioritize exact identifiers, then phrase, token coverage and original rank."""
    from business.knowledge_library import alternatives

    variants = [s.casefold() for s in alternatives(query)]
    required = set(tokens(query, query=True))
    precise = bool(re.fullmatch(r"(?=.*[0-9])[a-z0-9_.-]+", query, re.I))
    scores = []
    for i, item in enumerate(items):
        body = (item["title"] + "\n" + item["snippet"]).casefold()
        if precise and not re.search(r"(?<![a-z0-9])" + re.escape(variants[0]) + r"(?![a-z0-9])", body):
            continue
        phrase = next((k for k, q in enumerate(variants) if q in body), None)
        coverage = len(required.intersection(tokens(body, query=True))) / max(1, len(required))
        lead = item["snippet"].casefold().lstrip().startswith(variants[0])
        score = (4 if phrase == 0 else 2 if phrase else 0) + coverage + int(lead) + 1 / (2 + i)
        scores.append((score, item))
    return [row for _, row in sorted(scores, key=lambda pair: -pair[0])]


def search(lib, query):
    from business.knowledge_library import alternatives

    parts = list(dict.fromkeys(t for term in alternatives(query) for t in tokens(term, query=True)))[:64]
    if not parts or not lib.workspace:
        return []
    db = lib.db
    accepted = {}
    for doc in db.execute(FIELDS + JOIN + " AND d.digest IS NOT NULL", (lib.workspace,)):
        if live(doc):
            accepted.setdefault(doc["digest"], []).append(doc)
    if not accepted:
        return []
    results = []
    found = set()
    checked_docs = {}

    def append(doc, page, location, start, stop, snippet):
        uid = doc["id"]
        if len(results) >= 400:
            return
        if uid not in checked_docs:
            checked_docs[uid] = live(doc)
        if not checked_docs[uid] or (uid, page, start) in found:
            return
        found.add((uid, page, start))
        results.append(
            dict(
                id=uid,
                title=Path(doc["name"]).name,
                kind="finder",
                revision=doc["revision"],
                page=page,
                chapter=location,
                section="page",
                start=start,
                stop=stop,
                collection="",
                tags=[],
                archived=False,
                snippet=snippet,
            )
        )

    match = " OR ".join('"' + p + '"' for p in parts)
    for row in db.execute(
        """SELECT f.digest,f.page,f.start,f.stop,p.location,p.body
        FROM finder_fts f JOIN finder_pages p ON p.digest=f.digest AND p.page=f.page
        WHERE finder_fts MATCH ? AND f.digest IN (SELECT value FROM json_each(?))
        ORDER BY bm25(finder_fts),f.rowid LIMIT 200""",
        (match, json.dumps(list(accepted))),
    ):
        digest, page, start, stop, location, body = row
        for doc in accepted[digest]:
            append(doc, page, location, start, stop, body[start:stop])
            if len(results) >= 200:
                break
        if len(results) >= 200:
            break
    if not re.fullmatch(r"(?=.*[0-9])[a-zA-Z0-9._-]+", query):
        candidates = lib.semantic.nearest(db, query, False, 200, None, assets=list(accepted))
        for cid in candidates:
            row = db.execute(
                """SELECT f.digest,f.page,f.start,f.stop,p.location,p.body
                FROM finder_fts f JOIN finder_pages p ON p.digest=f.digest AND p.page=f.page
                WHERE f.rowid=?""",
                (cid,),
            ).fetchone()
            if row:
                digest, page, start, stop, location, body = row
                for doc in accepted.get(digest, []):
                    append(doc, page, location, start, stop, body[start:stop])
    for digest, docs in accepted.items():
        for doc in docs:
            if query.casefold() not in Path(doc["name"]).name.casefold():
                continue
            row = db.execute(
                "SELECT location,body FROM finder_pages WHERE digest=? AND page=1", (digest,)
            ).fetchone()
            if row:
                append(doc, 1, row[0], 0, min(520, len(row[1])), row[1][:520])
    # Native query encoding may take seconds. Verify the selected revisions again
    # after ranking inputs have been collected, including any concurrent rescan.
    current = {}
    for item in results:
        uid = item["id"]
        if uid not in current:
            doc = db.execute(
                FIELDS + JOIN + " AND d.id=? AND d.revision=?", (lib.workspace, uid, item["revision"])
            ).fetchone()
            current[uid] = live(doc)
    return [item for item in results if current[item["id"]]]
