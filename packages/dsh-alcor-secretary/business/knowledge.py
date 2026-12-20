"""Private, profile-local library. Originals and searchable pages commit together."""

import base64
from pathlib import Path
import hashlib
import json
import re
from urllib.parse import urlsplit
from uuid import uuid4

from business import knowledge_library as library, vector_cache, knowledge_finder as finder
from business.knowledge_parser import office_pages
from business.knowledge_graph import graph, graph_titles, neighbors, index_references, inline_links, resolve
from business.knowledge_index import connect, install, index_source, chunk_text, retrieve, SemanticIndex


def string(value, limit, name, required=False):
    if not isinstance(value, str) or len(value) > limit or "\0" in value or (required and not value.strip()):
        raise ValueError(f"{name}无效或过长。")
    return value.strip()


def folder_path(parent, name):
    name = string(name, 100, "文件夹名称", True)
    if name in (".", "..") or any(c in name for c in "/\\"):
        raise ValueError("文件夹名称不能含有斜线，也不能是 . 或 ..。")
    return string(f"{parent}/{name}" if parent else name, 100, "文件夹路径", True)


def integer(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError("页码、版本或范围无效。")
    return value


def source_url(value):
    url = string(value, 2048, "网址")
    if url:
        parts = urlsplit(url)
        if (
            parts.scheme not in ("https", "http")
            or not parts.hostname
            or parts.username
            or parts.password
            or re.search(r"[\s\\\x00-\x1f]", url)
        ):
            raise ValueError("请填写有效的 HTTP 或 HTTPS 网页地址。")
    return url


def validate_attachment(filename, kind, blob=None):
    extension = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    expected = {"pdf": "pdf", "png": "image", "jpg": "image", "jpeg": "image", "txt": "text", "md": "text",
                "docx":"text", "pptx":"text", "xlsx":"text"}
    if (not filename or filename != filename.strip() or re.search(r"[\\/\x00-\x1f]", filename)
            or extension not in expected or expected[extension] != kind):
        raise ValueError("附件名称或格式不受支持。")
    if blob is None:
        return
    if extension in ('docx','pptx','xlsx'):
        if not blob.startswith(b'PK\x03\x04'):raise ValueError('Office 文件内容与扩展名不符。')
        return
    if kind == "text":
        try:
            return blob.decode("utf-8-sig")
        except UnicodeDecodeError:
            raise ValueError("请使用 UTF-8 编码的文本。") from None
    if (extension == "pdf" and b"%PDF-" not in blob[:1024]
            or extension == "png" and not blob.startswith(b"\x89PNG\r\n\x1a\n")
            or extension in ("jpg", "jpeg") and not blob.startswith(b"\xff\xd8\xff")):
        raise ValueError("附件内容与格式不符。")


def replica_attachment_index(filename, kind, blob):
    text = validate_attachment(filename, kind, blob)
    if text is None:
        return [''], '原件已同步。可从本机重新导入原件以提取索引文字。'
    text = text.replace('\0', '')
    return [text[start:start + 48000] for start in range(0, len(text), 48000)] or [''], ''


class Knowledge:
    def __init__(self, path):
        self.root = path.parent
        if path.name=='knowledge.sqlite3' and self.root.name=='business' and path.exists():
            from business import storage
            with storage.reader(path.resolve()) as old:
                upgrade=(storage.table(old,'sources') and not storage.table(old,'finder_roots')
                         and old.execute('SELECT 1 FROM sources LIMIT 1').fetchone())
            if upgrade:
                storage.snapshot(self.root.parent,'upgrade',upgrade='knowledge')
        self.db = connect(path)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA foreign_keys=ON")
        install(self.db, self.quarantine_peer_assets)
        vector_cache.install(self.db)
        self.db.execute("""CREATE TABLE IF NOT EXISTS local_file_links(
            source_id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
            path TEXT NOT NULL, device TEXT NOT NULL, inode TEXT NOT NULL, token TEXT NOT NULL)""")
        self.actor,self.workspace,self.session,self.topic,self.capture_kind='owner','','',None,None
        library.initialize(self)
        finder.install(self.db)
        self.semantic = SemanticIndex(path)

    def close(self):
        self.semantic.close()
        self.db.close()

    def visible(self,uid):
        return bool(self.db.execute("SELECT 1 FROM permitted_sources WHERE id=?",(uid,)).fetchone())

    def header(self, id):
        row = self.db.execute(
            "SELECT id,title,kind,note,url,filename,asset_hash,page_count,index_notice,revision,archived,updated,collection FROM permitted_sources WHERE id=?",
            (string(id, 80, "资料编号", True),),
        ).fetchone()
        if not row:
            raise ValueError("找不到这份资料。")
        return self.visible_metadata(dict(row,**library.metadata(self.db,id)))

    def visible_metadata(self,source):
        if self.actor!='owner' and source.get('references'):
            source['references']={uid:version for uid,version in source['references'].items() if self.visible(uid)}
        return source

    def invoke(self, method, args, key, *, actor='owner',workspaceId=None,sessionId=None,allowAutoArchive=False,temporary=False):
        if actor not in ('owner','agent','hook') or not isinstance(args,dict):
            raise ValueError('无效的知识库调用。')
        if actor!='owner' or workspaceId is not None:
            string(workspaceId,512,'工作区',True)
        # Match the Agent's declared surface. parsed_asset/store_file are the
        # two phases of an authorized Host file import, not arbitrary paths.
        if actor=='agent' and method not in {
            'collections','search','read','links','graph','save','edit','delete_empty_folder',
            'versions','diff','document_info','tags','parsed_asset','store_file',
        }:
            raise ValueError('当前会话不能执行此操作。')
        if actor=='hook':
            string(sessionId,512,'会话',True)
            if temporary is not False or method not in ('recall','auto_archive'):
                raise ValueError('当前会话不能执行自动知识操作。')
        if method=='copy_to_workspace':
            if actor!='owner' or temporary is not False:
                raise ValueError('仅本机所有者可复制旧资料。')
            string(workspaceId,512,'工作区',True)
        if method=='resolve_references':
            if actor!='owner' or temporary is not False:
                raise ValueError('仅本机会话所有者可核对引用。')
            string(workspaceId,512,'工作区',True)
            string(sessionId,512,'会话',True)
        if method=='auto_archive' and (actor!='hook' or allowAutoArchive is not True):
            raise ValueError('当前会话未开启自动归档。')
        if method=='recall' and actor!='hook':
            raise ValueError('自动检索仅限已授权会话。')
        self.actor=actor
        self.workspace=library.digest(workspaceId) if workspaceId else ''
        self.session=sessionId or ''
        try:
            return self._invoke(method,args,key)
        finally:
            self.actor,self.workspace,self.session,self.topic,self.capture_kind='owner','','',None,None

    @staticmethod
    def file_identity(path):
        try:
            if (path.is_absolute() and path.resolve(strict=True)==path and path.is_file()
                    and path.suffix.lower() in ('.pdf','.md','.txt','.png','.jpg','.jpeg')):
                stat = path.stat()
                return str(path), str(stat.st_dev), str(stat.st_ino)
        except (OSError, RuntimeError):
            pass
        raise ValueError('请选择可用的 PDF、Markdown、文本、PNG 或 JPEG 原件。')

    def local_file(self, method, args, key):
        if self.actor != 'owner' or not self.workspace:
            raise ValueError('请在当前工作区管理关联。')
        if method=='attach_local':
            path = Path(args['path'])
            identity = self.file_identity(path)
            if 'id' not in args:
                return self.save(dict(title=path.name,collection=args.get('collection','')), key, False,
                                 allow_empty=True, link=identity)
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            source = self.header(args.get('id'))
            uid = source['id']
            row = self.db.execute('SELECT path,device,inode FROM local_file_links WHERE source_id=? AND token=?',
                                  (uid,args.get('link'))).fetchone()
            if not row or source['revision']!=args.get('revision') or source['archived']:
                raise ValueError('关联已变化，请刷新后重试。')
            if method=='local_target':
                try:
                    if tuple(row)==self.file_identity(Path(row[0])):
                        return row[0]
                except ValueError:
                    pass
                raise ValueError('原件已移动、替换或不可访问，请重新关联。')
            if method=='unlink_file':
                self.db.execute('DELETE FROM local_file_links WHERE source_id=?',(uid,))
            else:
                self.db.execute('UPDATE local_file_links SET path=?,device=?,inode=?,token=? WHERE source_id=?',
                                (*identity,str(uuid4()),uid))
        return True

    def _invoke(self, method, args, key):
        if method.startswith('finder_'):
            return finder.control(self,method,args)
        if method=='read' and str(args.get('id','')).startswith('f-'):
            return finder.read(self,args)
        if method in ('attach_local','local_target','unlink_file'):
            return self.local_file(method,args,key)
        if method=='copy_to_workspace':
            return library.copy_to_workspace(self,args)
        if method=='resolve_references':
            result=library.resolve_references(self,args)
            for ref in args['items']:
                if ref['id'].startswith('f-'):
                    try:result['items'].append(finder.read(self,ref,reference=True))
                    except ValueError:pass
            return result
        if method=='auto_archive':
            return library.capture(self,args,key)
        if method=='recall':
            query=string(args.get('query'),240,'检索词',True)
            limit=integer(args.get('limit',5),1,10)
            result=self.search(dict(query=query,limit=limit*3,grouped=True))
            # Dense hits remain useful for explicit search. Automatic context
            # needs corroboration in the title or cited passage, not a score alone.
            anchors={word for term in library.alternatives(query) for word in library.tokens(term,query=True) if len(word)>=2}
            selected=[]
            for row in result['items']:
                if row['section']=='source':
                    # A title is a routing hint, not an extract. Cite the first
                    # indexed passage when no body passage ranked above it.
                    chunk=self.db.execute('SELECT * FROM chunks WHERE source_id=? AND page>0 ORDER BY page,start LIMIT 1',(row['id'],)).fetchone()
                    if not chunk:
                        continue
                    row.update(page=chunk['page'],start=chunk['start'],stop=chunk['stop'],snippet=chunk_text(self.db,chunk),
                               chapter=self.hit_meta(row['id'],chunk['page'],chunk['start'])['chapter'])
                facts=set(library.tokens(row['title']+' '+row['snippet'],query=True))
                if not anchors.intersection(facts):
                    continue
                selected.append({k:row[k] for k in ('id','title','revision','page','start','stop','chapter','snippet','collection')})
                if len(selected)>=limit:break
            return dict(items=selected,next_offset=None)
        if method=='tags':
            return [r[0] for r in self.db.execute("""SELECT DISTINCT j.value FROM permitted_sources s JOIN library_metadata m ON s.id=m.source_id
                JOIN json_each(m.data,'$.tags') j ORDER BY j.value""")]
        if method=='batch':
            return library.batch(self,args)
        if method=='set_tags':
            change=dict(action=method,items=[dict(id=args.get('id'),revision=args.get('revision'))],tags=args.get('tags'))
            return library.batch(self,change)['items'][0]
        if method=='move_folder':
            if self.actor!='owner':
                raise ValueError('请在知识库页面移动文件夹。')
            old=string(args.get('path'),100,'文件夹',True)
            return self.rename_folder(dict(path=old,parent=args.get('parent',''),name=old.rpartition('/')[2]))
        if method in ('document_info','versions','diff','restore_version'):
            source=self.header(args.get('id'))
            if method=='document_info':return library.info(self,source)
            if method=='versions':return library.versions(self,source)
            if method=='diff':return library.diff(self,source,args)
            return library.restore_version(self,source,args)
        if method in ("save", "store_file", "create_note"):
            return self.save(args, key, method == "store_file", allow_empty=method == "create_note")
        if self.actor!='owner' and method in ('plan_folder_delete','delete_folder','rename_folder'):
            raise ValueError('当前会话不能执行此操作。')
        if method in ("plan_folder_delete", "delete_folder", "delete_empty_folder"):
            return self.folder_delete(args, method != "plan_folder_delete", empty_only=method == "delete_empty_folder")
        if method == "search":
            if args.get('scope','all')!='all' or args.get('tag'):
                return library.search_metadata(self,args)
            return self.search(args)
        if method in ("graph", "graph_view", "graph_titles"):
            collection = args.get("collection")
            if collection is not None:
                collection = string(collection, 100, "资料集")
            query = string(args.get("query", ""), 240, "搜索词")
            if method == "graph_titles":
                return graph_titles(self.db, collection, query)
            viewer = method == "graph_view"
            return graph(
                self.db,
                collection,
                query,
                integer(args.get("limit", 240), 1, 240),
                viewer=viewer,
                focus=string(args.get("focus_id", ""), 80, "资料编号") if viewer else "",
            )
        if method == "collections":
            return [
                r[0]
                for r in self.db.execute(
                    """SELECT path FROM library_folders f WHERE (current_library_actor()='owner' AND current_library_scope()='')
                    OR (current_library_actor()='owner' AND NOT EXISTS(SELECT 1 FROM private_library_folders p WHERE p.path=f.path))
                    OR EXISTS(SELECT 1 FROM library_folder_scope l WHERE l.path=f.path AND l.workspace=current_library_scope())
                    UNION SELECT collection FROM permitted_sources WHERE collection<>'' ORDER BY 1"""
                )
            ]
        if method == "create_folder":
            parent = string(args.get("parent", ""), 100, "上级文件夹")
            path = folder_path(parent, args.get("name"))
            with self.db:
                self.db.execute("BEGIN IMMEDIATE")
                self.require_folder(parent)
                self.db.execute("INSERT OR IGNORE INTO library_folders(path) VALUES(?)", (path,))
                library.protect_folder(self.db,path,self.workspace)
            return {"path": path}
        if method == "rename_folder":
            return self.rename_folder(args)
        if method == "parsed_asset":
            digest = string(args.get("digest"), 64, "文件指纹", True)
            row = self.db.execute("""SELECT index_notice FROM assets WHERE hash=? AND locally_indexed=1
                AND ((current_library_actor()='owner' AND current_library_scope()='') OR EXISTS(SELECT 1 FROM permitted_sources s WHERE s.asset_hash=assets.hash))""",
                (digest,)).fetchone()
            if row is None:
                return None
            pages = [
                r[0]
                for r in self.db.execute("SELECT body FROM asset_pages WHERE hash=? ORDER BY page", (digest,))
            ]
            if not any(page.strip() for page in pages):
                return None
            return {"pages": pages, "index_notice": row["index_notice"]}
        source = self.header(args.get("id"))
        if method == "links":
            return library.visible_links(
                self,
                source["id"],
                integer(args.get("offset", 0), 0, 2**31 - 1),
                integer(args.get("limit", 25), 1, 50),
            )
        if method in ("read", "original"):
            expected = integer(args.get("revision", source["revision"]), 1, 2**53 - 1)
            historical = expected != source["revision"]
            if historical:
                old = self.db.execute(
                    "SELECT metadata FROM history WHERE source_id=? AND revision=?", (source["id"], expected)
                ).fetchone()
                if not old:
                    raise ValueError("此版本已不可用，请打开当前资料。")
                asset = source["asset_hash"]
                source = self.visible_metadata(json.loads(old[0]))
                # Older revisions predate editable assets and shared the current file.
                source.setdefault("asset_hash", asset)
            if method == "original":
                if not source["asset_hash"]:
                    raise ValueError("这份资料没有原件。")
                raw = self.db.execute("SELECT bytes FROM assets WHERE hash=?", (source["asset_hash"],)).fetchone()[0]
                validate_attachment(source["filename"], source["kind"], raw)
                return {
                    "filename": source["filename"], "kind": source["kind"],
                    "content": base64.b64encode(raw).decode("ascii"),
                }
            page = integer(args.get("page", 1), 1, source["page_count"])
            text = source["note"]
            if source["asset_hash"]:
                text = self.db.execute(
                    "SELECT body FROM asset_pages WHERE hash=? AND page=?", (source["asset_hash"], page)
                ).fetchone()[0]
            links = {}
            if args.get("include_links") is True:
                if not source["filename"] or source["kind"] == "text":
                    links["body_links"] = inline_links(
                        self.db,
                        source["id"],
                        text,
                        page if source["kind"] == "text" and source["page_count"] > 1 else None,
                        historical=historical,
                    )
                if source["filename"] and source["note"]:
                    links["note_links"] = inline_links(
                        self.db, source["id"], source["note"], historical=historical
                    )
            if self.workspace:
                for entries in links.values():
                    for entry in entries:
                        if entry['id'] and not self.visible(entry['id']):entry['id']=None
            if self.actor=='owner' and not historical:
                link = self.db.execute('SELECT path,token FROM local_file_links WHERE source_id=?',(source['id'],)).fetchone()
                if link:
                    links['linked_file'] = dict(name=Path(link[0]).name,key=link[1])
            return {
                **source,
                **links,
                "page": page,
                "historical": historical,
                "text": text,
            }
        if method == "erase_archived":
            return self.erase(source["id"], args.get("revision"), archived_only=True)
        if method == "delete":
            return self.erase(source["id"], args.get("revision"))
        if method == "move":
            revision = integer(args.get("revision"), 1, 2**53 - 1)
            previous = string(args.get("from"), 100, "原位置")
            destination = string(args.get("collection"), 100, "目标文件夹")
            with self.db:
                self.db.execute("BEGIN IMMEDIATE")
                self.require_folder(destination)
                cursor = self.db.execute(
                    """UPDATE sources SET collection=?,revision=revision+1
                       WHERE id=? AND revision=? AND collection=? AND archived=0""",
                    (destination, source["id"], revision, previous),
                )
                if not cursor.rowcount:
                    raise ValueError("资料或保存位置已变化，请刷新后重试。")
                self.db.execute(
                    "INSERT INTO history VALUES(?,?,?)",
                    (source["id"], revision, json.dumps(source, ensure_ascii=False)),
                )
                library.update(self,source["id"],{},kind='move')
            return self.header(source["id"])
        if method == "reindex":
            with self.db:
                index_source(self.db, source["id"])
                index_references(self.db, source["id"])
                library.update(self,source["id"],{},kind="edit")
            self.semantic.wake.set()
            return self.header(source["id"])
        if method == "rename":
            args = {"revision": args.get("revision"), "title": args.get("name"), "text": source["note"]}
            method = "edit"
        if method not in ("edit", "archive", "restore"):
            raise ValueError("不支持的知识库操作。")
        revision = integer(args.get("revision"), 1, 2**53 - 1)
        if revision != source["revision"]:
            raise ValueError("资料已变化，请重新打开后操作。")
        title, note, url = source["title"], source["note"], source["url"]
        asset_hash, page_count, index_notice = source["asset_hash"], source["page_count"], source["index_notice"]
        markdown = args.get("markdown")
        if "markdown" in args and (
            method != "edit" or source["kind"] != "text" or not source["filename"].lower().endswith(".md")
            or not isinstance(markdown, str) or "\x00" in markdown or len(markdown.encode("utf-8")) > 5 * 1024 * 1024
        ):
            raise ValueError("仅支持编辑 5 MB 以内的 UTF-8 Markdown 文件。")
        archived = int(method == "archive")
        if method == "edit":
            title = string(args.get("title"), 240, "标题", True)
            text = args.get("text", "")
            note = string(text, 64000, "正文")
            if source["kind"] == "note":
                note = text
            url = source_url(args.get("url", source["url"]))
            if source["kind"] == "web" and not (note or url):
                raise ValueError("请填写笔记或网页地址。")
        collection = string(args.get("collection", source["collection"]), 100, "资料集")
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            if markdown is not None:
                if not self.db.execute(
                    "SELECT 1 FROM sources WHERE id=? AND revision=? AND archived=0", (source["id"], revision)
                ).fetchone():
                    raise ValueError("资料已变化，请重新打开后操作。")
                self.db.execute(
                    """UPDATE history SET metadata=json_set(metadata,'$.asset_hash',?)
                       WHERE source_id=? AND json_type(metadata,'$.asset_hash') IS NULL""",
                    (asset_hash, source["id"]),
                )
                pages = [markdown[i:i + 48000] for i in range(0, len(markdown), 48000)] or [""]
                blob = markdown.encode("utf-8")
                index_notice = "" if any(page.strip() for page in pages) else "原件已保存。可添加文字摘录以便检索。"
                asset_hash, pages, index_notice = self.store_asset(blob, pages, index_notice)
                page_count = len(pages)
            cursor = self.db.execute(
                """UPDATE sources SET title=?,note=?,url=?,archived=?,collection=?,
                kind=CASE WHEN filename<>'' THEN kind WHEN ?='' THEN 'note' ELSE 'web' END,
                asset_hash=?,page_count=?,index_notice=?,
                revision=revision+1,updated=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                WHERE id=? AND revision=? AND archived=?""",
                (
                    title,
                    note,
                    url,
                    archived,
                    collection,
                    url,
                    asset_hash,
                    page_count,
                    index_notice,
                    source["id"],
                    revision,
                    int(method == "restore"),
                ),
            )
            if not cursor.rowcount:
                raise ValueError("资料已变化，请重新打开后操作。")
            if collection:
                self.db.execute("INSERT OR IGNORE INTO library_folders VALUES(?)", (collection,))
            self.db.execute(
                "INSERT INTO history VALUES(?,?,?)",
                (source["id"], revision, json.dumps(source, ensure_ascii=False)),
            )
            library.update(self,source["id"],args if method=='edit' else {},kind=self.capture_kind or method)
            if method == "edit":
                index_references(self.db, source["id"], source["title"])
                index_source(
                    self.db, source["id"], metadata_only=markdown is None and (bool(source["filename"]) or note == source["note"])
                )
                self.db.execute(
                    "DELETE FROM embeddings WHERE NOT EXISTS(SELECT 1 FROM chunks WHERE chunks.digest=embeddings.digest) AND NOT EXISTS(SELECT 1 FROM finder_chunks WHERE finder_chunks.digest=embeddings.digest)"
                )
        if method == "edit":
            self.semantic.wake.set()
        return self.header(source["id"])

    def erase(self, source_id, revision, archived_only=False):
        revision = integer(revision, 1, 2**53 - 1)
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            source = self.db.execute(
                "SELECT asset_hash,title,filename FROM sources WHERE id=? AND revision=? AND (NOT ? OR archived=1)",
                (source_id, revision, archived_only),
            ).fetchone()
            if source is None:
                raise ValueError("资料已变化，请重新打开后操作。")
            self.erase_source(source_id, source)
            resolve(self.db, {source[key] for key in ("title", "filename") if source[key]})
            self.db.execute(
                "DELETE FROM embeddings WHERE NOT EXISTS(SELECT 1 FROM chunks WHERE chunks.digest=embeddings.digest) AND NOT EXISTS(SELECT 1 FROM finder_chunks WHERE finder_chunks.digest=embeddings.digest)"
            )
        return {"removed": True}

    def folder_exists(self, path):
        return self.db.execute(
            """SELECT 1 FROM library_folders WHERE path=? OR substr(path,1,length(?)+1)=?||'/' LIMIT 1""",
            (path, path, path),
        ).fetchone() is not None

    def require_folder(self, path):
        if path and (not self.folder_exists(path) or self.workspace and not any(
                p==path or p.startswith(path+'/') for p in self._invoke('collections',{},None))):
            raise ValueError("目标文件夹已不可用，请重新选择。")

    def rename_folder(self, args):
        old = string(args.get("path"), 100, "文件夹路径", True)
        parent = string(args.get('parent',old.rpartition('/')[0]),100,'目标文件夹')
        new = folder_path(parent, args.get("name"))
        if parent==old or parent.startswith(old+'/'):
            raise ValueError('不能移动到自身或子文件夹。')
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            self.require_folder(old)
            self.require_folder(parent)
            library.guard_tree(self,old)
            if new == old:
                return {"path": old}
            if self.folder_exists(new):
                raise ValueError("同一位置已有同名文件夹。")
            folders = self.db.execute(
                """SELECT path FROM library_folders WHERE path=? OR substr(path,1,length(?)+1)=?||'/'""",
                (old, old, old),
            ).fetchall()
            for (path,) in folders:
                destination = string(new + path[len(old):], 100, "文件夹路径", True)
                self.db.execute("UPDATE library_folders SET path=? WHERE path=?", (destination, path))
                for (workspace,) in self.db.execute('SELECT workspace FROM library_folder_scope WHERE path=?',(path,)).fetchall():
                    library.protect_folder(self.db,destination,workspace)
            in_subtree = "collection=:old OR substr(collection,1,length(:old)+1)=:old||'/'"
            params = {"old": old, "new": new}
            affected = [row[0] for row in self.db.execute("SELECT id FROM sources WHERE " + in_subtree, params)]
            for source_id in affected:
                source = self.header(source_id)
                self.db.execute("INSERT INTO history VALUES(?,?,?)",
                                (source_id, source["revision"], json.dumps(source, ensure_ascii=False)))
            self.db.execute("UPDATE sources SET collection=:new||substr(collection,length(:old)+1), "
                            "revision=revision+1,updated=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE " + in_subtree, params)
            for uid in affected:
                library.update(self,uid,{},kind='move_folder')
        return {"path": new}

    def erase_source(self, source_id, source):
        self.db.execute(
            "DELETE FROM library_fts WHERE rowid IN (SELECT id FROM chunks WHERE source_id=?)",
            (source_id,),
        )
        self.db.execute("DELETE FROM chunks WHERE source_id=?", (source_id,))
        assets = {source["asset_hash"]}
        assets.update(row[0] for row in self.db.execute(
            "SELECT DISTINCT json_extract(metadata,'$.asset_hash') FROM history WHERE source_id=?", (source_id,)
        ))
        self.db.execute("DELETE FROM history WHERE source_id=?", (source_id,))
        # Keep existing citations from redirecting to a document with the same name.
        self.db.execute("UPDATE document_refs SET retired=1 WHERE target_id=?", (source_id,))
        self.db.execute("DELETE FROM sources WHERE id=?", (source_id,))
        for asset in assets - {None}:
            if self.db.execute(
                """SELECT 1 FROM sources WHERE asset_hash=?
                   UNION ALL SELECT 1 FROM history WHERE json_extract(metadata,'$.asset_hash')=? LIMIT 1""",
                (asset, asset),
            ).fetchone():
                continue
            self.db.execute("DELETE FROM asset_pages WHERE hash=?", (asset,))
            self.db.execute("DELETE FROM assets WHERE hash=?", (asset,))

    def folder_delete(self, args, commit, *, empty_only=False):
        path = string(args.get("path"), 100, "文件夹路径", True)
        params = (path, path, path)
        with self.db:
            self.db.execute("BEGIN IMMEDIATE" if commit else "BEGIN")
            folders = [r[0] for r in self.db.execute(
                "SELECT path FROM library_folders WHERE path=? OR substr(path,1,length(?)+1)=?||'/' ORDER BY path",
                params,
            )]
            if not folders:
                raise ValueError("文件夹已不存在。")
            sources = self.db.execute(
                """SELECT id,revision,asset_hash,title,filename FROM sources WHERE collection=?
                   OR substr(collection,1,length(?)+1)=?||'/' ORDER BY id""", params
            ).fetchall()
            library.guard_tree(self,path)
            if self.workspace and path not in self._invoke('collections',{},None):
                raise ValueError('文件夹已不存在。')
            if empty_only:
                if sources or folders != [path]:
                    raise ValueError("文件夹内有资料或子文件夹，只能删除空文件夹。")
                self.db.execute("DELETE FROM library_folders WHERE path=?", (path,))
                return {"removed": True}
            revisions = [(source["id"], source["revision"]) for source in sources]
            fingerprint = hashlib.sha256(json.dumps([folders, revisions]).encode()).hexdigest()
            if not commit:
                subfolders = set()
                for folder in folders:
                    while folder != path:
                        subfolders.add(folder)
                        folder = folder.rpartition("/")[0]
                return {"fingerprint": fingerprint, "documents": len(sources), "folders": len(subfolders)}
            if args.get("fingerprint") != fingerprint:
                raise ValueError("文件夹内容已变化，请重新确认删除范围。")
            for source in sources:
                self.erase_source(source["id"], source)
            resolve(self.db, {source[key] for source in sources for key in ("title", "filename") if source[key]})
            self.db.execute("DELETE FROM library_folders WHERE path=? OR substr(path,1,length(?)+1)=?||'/'", params)
            self.db.execute("DELETE FROM embeddings WHERE NOT EXISTS(SELECT 1 FROM chunks WHERE chunks.digest=embeddings.digest) AND NOT EXISTS(SELECT 1 FROM finder_chunks WHERE finder_chunks.digest=embeddings.digest)")
        return {"removed": True}

    def replace_asset_index(self, asset_hash, pages, notice, local):
        self.db.execute("UPDATE assets SET index_notice=?,locally_indexed=? WHERE hash=?", (notice, local, asset_hash))
        self.db.execute("DELETE FROM asset_pages WHERE hash=?", (asset_hash,))
        self.db.executemany("INSERT INTO asset_pages VALUES(?,?,?)",
                            ((asset_hash, i, page) for i, page in enumerate(pages, 1)))
        self.db.execute("UPDATE sources SET page_count=?,index_notice=? WHERE asset_hash=?",
                        (len(pages), notice, asset_hash))
        for (source_id,) in self.db.execute("SELECT id FROM sources WHERE asset_hash=?", (asset_hash,)).fetchall():
            index_source(self.db, source_id)

    def quarantine_peer_assets(self):
        if not self.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='peer_library_transfers'").fetchone():
            return
        # Only rebuild assets with a surviving receipt. Old caches without proof are still never reused for new local imports.
        for asset_hash, blob, filename, kind in self.db.execute("""
            SELECT a.hash,a.bytes,s.filename,s.kind FROM peer_library_transfers t
            JOIN sources s ON s.id=t.id AND s.asset_hash=t.hash JOIN assets a ON a.hash=t.hash
            GROUP BY a.hash"""):
            try:
                pages, notice = replica_attachment_index(filename, kind, blob)
            except ValueError:
                pages, notice = [''], '同步的原件格式无法核验，暂不可打开。'
            self.replace_asset_index(asset_hash, pages, notice, False)
        self.db.execute("DELETE FROM embeddings WHERE NOT EXISTS(SELECT 1 FROM chunks WHERE chunks.digest=embeddings.digest)")

    def store_asset(self, blob, pages, notice, *, local=True, repair_pdf=False):
        asset_hash = hashlib.sha256(blob).hexdigest()
        old = self.db.execute("SELECT index_notice,locally_indexed FROM assets WHERE hash=?", (asset_hash,)).fetchone()
        if old is None:
            self.db.execute("INSERT INTO assets(hash,bytes,index_notice,locally_indexed) VALUES(?,?,?,?)",
                            (asset_hash, blob, notice, local))
        else:
            previous = [row[0] for row in self.db.execute(
                "SELECT body FROM asset_pages WHERE hash=? ORDER BY page", (asset_hash,))]
            recovered = any(page.strip() for page in pages) and not any(page.strip() for page in previous)
            if repair_pdf and old["locally_indexed"] and len(previous) == len(pages):
                # Only accept a strict improvement, even if another import finished meanwhile.
                recovered = False
                for before, after in zip(previous, pages):
                    if before.strip() and before != after:
                        return asset_hash, previous, old["index_notice"]
                    if not before.strip() and after.strip():
                        recovered = True
            if not local or (old["locally_indexed"] and not recovered):
                return asset_hash, previous, old["index_notice"]
        self.replace_asset_index(asset_hash, pages, notice, local)
        self.semantic.wake.set()
        return asset_hash, pages, notice

    def save(self, args, key, file, allow_empty=False, link=None):
        title = string(args.get("title"), 240, "标题", True)
        note = string(args.get("text", ""), 64000, "正文")
        url = source_url(args.get("url", ""))
        collection = string(args.get("collection", ""), 100, "资料集")
        filename, blob, notice = "", None, ""
        if file:
            kind = args.get("kind")
            if kind not in ("image", "pdf", "text"):
                raise ValueError("暂不支持此文件格式。")
            filename = string(args.get("filename"), 240, "文件名", True)
            content = string(args.get("content"), 7 * 1024 * 1024, "文件", True)
            blob = base64.b64decode(content, validate=True)
            if not 0 < len(blob) <= 5 * 1024 * 1024:
                raise ValueError("文件须在 5 MB 以内。")
            validate_attachment(filename, kind, blob)
            pages = args.get("pages")
            office = Path(filename).suffix.lower() in ('.docx','.pptx','.xlsx')
            if office:
                pages,notice=office_pages(blob,Path(filename).suffix.lower())
            if (
                not isinstance(pages, list)
                or not 1 <= len(pages) <= 500
                or any(not isinstance(p, str) for p in pages)
                or sum(map(len, pages)) > (5 * 1024 * 1024 if kind == "text" else 2_000_000)
            ):
                raise ValueError("文档超出可索引范围。")
            if not office:notice = string(args.get("index_notice", ""), 240, "索引状态")
        else:
            if not allow_empty and not note and not url:
                raise ValueError("请填写笔记或网页地址。")
            kind, pages = ("web" if url else "note"), [note]
        # Extraction can vary across OS updates. Retry identity depends on the original input.
        fingerprint = hashlib.sha256(
            json.dumps(
                [title, note, url, filename, kind, hashlib.sha256(blob or b"").hexdigest()]
                + ([link] if link else [])
                + ([collection] if collection else [])
                + ([self.workspace] if self.workspace else [])
                + ([args.get('tags'),args.get('source_ids')] if 'tags' in args or 'source_ids' in args else []),
                ensure_ascii=False,
            ).encode()
        ).hexdigest()
        if kind == "note":
            # Keep Markdown whitespace without changing the existing retry fingerprint.
            note = args.get("text", "")
        source_id = str(uuid4())
        asset_hash = hashlib.sha256(blob).hexdigest() if blob is not None else None
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            if key:
                receipt = self.db.execute(
                    "SELECT source_id,fingerprint FROM save_receipts WHERE key=?", (key,)
                ).fetchone()
                if receipt:
                    if receipt["fingerprint"] != fingerprint:
                        raise ValueError("同一次收藏请求的内容已变化。")
                    if receipt["source_id"] is None:
                        raise ValueError("这条收藏已经删除。")
                    return self.header(receipt["source_id"])
            if allow_empty:
                self.require_folder(collection)
            if asset_hash:
                _, pages, notice = self.store_asset(blob, pages, notice, repair_pdf=kind == "pdf")
                same = self.db.execute(
                    """SELECT s.id FROM permitted_sources s JOIN library_metadata m ON s.id=m.source_id
                    WHERE s.asset_hash=? AND s.collection=? AND s.title=? AND s.note=? AND s.archived=0
                    AND s.filename=? AND s.url=? AND m.workspace=? LIMIT 1""",
                    (asset_hash, collection, title, note,filename,url,self.workspace),
                ).fetchone()
                if same:
                    if key:
                        self.db.execute(
                            "INSERT INTO save_receipts VALUES(?,?,?)", (key, same[0], fingerprint)
                        )
                    return {**self.header(same[0]), "existing": True}
            self.db.execute(
                """INSERT INTO sources(id,title,kind,note,url,filename,asset_hash,page_count,index_notice,collection)
                VALUES(?,?,?,?,?,?,?,?,?,?)""",
                (
                    source_id,
                    title,
                    kind,
                    note,
                    url,
                    filename,
                    asset_hash,
                    len(pages),
                    notice,
                    collection,
                ),
            )
            if collection:
                self.db.execute("INSERT OR IGNORE INTO library_folders VALUES(?)", (collection,))
            if key:
                self.db.execute("INSERT INTO save_receipts VALUES(?,?,?)", (key, source_id, fingerprint))
            if link:
                self.db.execute('INSERT INTO local_file_links VALUES (?,?,?,?,?)',(source_id,*link,str(uuid4())))
            library.update(self,source_id,args,kind=self.capture_kind or ('import' if file else self.actor))
            index_source(self.db, source_id)
            index_references(self.db, source_id)
        self.semantic.wake.set()
        return self.header(source_id)

    def hit_meta(self,uid,page,start):
        data=library.metadata(self.db,uid)
        section=next((h['title'] for h in reversed(data.get('outline',[])) if (h['page'],h['start'])<=(page,start)), '')
        return dict(chapter=section,**{k:data.get(k) for k in ('tags','keywords','summary','provenance','workspace')})

    def search(self, args):
        query = string(args.get("query", ""), 240, "搜索词")
        offset = integer(args.get("offset", 0), 0, 2**31 - 1)
        limit = integer(args.get("limit", 25), 1, 50)
        archived = args.get("archived", False)
        if type(archived) is not bool:
            raise ValueError("归档筛选无效。")
        collection = args.get("collection")
        if collection is not None:
            collection = string(collection, 100, "资料集")
        select_collection = "" if collection is None else " AND s.collection=?"
        if not query:
            rows = self.db.execute(
                """SELECT s.id,s.title,s.kind,s.updated,s.revision,s.archived,s.collection,1 AS page,
                substr(coalesce(nullif(s.note,''),p.body),1,220) AS snippet FROM permitted_sources s
                JOIN library_pages p ON p.source_id=s.id AND p.page=1 WHERE archived=?"""
                + select_collection
                + " ORDER BY updated DESC,s.id LIMIT ? OFFSET ?",
                [archived] + ([] if collection is None else [collection]) + [limit + 1, offset],
            ).fetchall()
            items = [dict(r,start=0,stop=len(r['snippet']),**self.hit_meta(r['id'],1,0)) for r in rows]
            return {"items": items[:limit], "next_offset": offset + limit if len(items) > limit else None}
        # Location and revision travel with each excerpt, including multiple passages from one document.
        ids = retrieve(self.db, self.semantic, query, archived, 200, collection)
        if args.get("grouped") and ids:
            owners = dict(
                self.db.execute(
                    "SELECT id,source_id FROM chunks WHERE id IN (" + ", ".join("?" for _ in ids) + ")", ids
                )
            )
            best = {}
            for hit in ids:
                best.setdefault(owners[hit], hit)
            ids = list(best.values())
        items = []
        linked=finder.search(self,query) if not archived and collection is None else []
        for id in (ids[:200] if linked else ids[offset:offset+limit]):
            row = self.db.execute(
                """SELECT c.*,s.title,s.kind,s.updated,s.revision,s.archived,s.collection FROM chunks c
                JOIN sources s ON s.id=c.source_id WHERE c.id=?""",
                (id,),
            ).fetchone()
            excerpt = chunk_text(self.db, row)
            position = excerpt.lower().find(query.lower())
            match = row['start']+max(0,position)
            items.append(
                {
                    "id": row["source_id"],
                    "title": row["title"],
                    "kind": row["kind"],
                    "updated": row["updated"],
                    "revision": row["revision"],
                    "archived": row["archived"],
                    "collection": row["collection"],
                    "page": max(1, row["page"]),
                    "passage": id,
                    "start": row["start"],"stop":row["stop"],
                    "match_start":match if position>=0 else None,
                    **self.hit_meta(row['source_id'],row['page'],match),
                    "section": "source" if row["page"] == 0 else "page",
                    "snippet": excerpt,
                }
            )
        if not linked:
            return {"items":items,"next_offset":offset+limit if offset+limit<len(ids) else None}
        items=finder.rank(query,items+linked)
        if args.get('grouped'):
            first={}
            for item in items:
                first.setdefault(item['id'],item)
            items=list(first.values())
        return {"items":items[offset:offset+limit],"next_offset":offset+limit if offset+limit<len(items) else None}
