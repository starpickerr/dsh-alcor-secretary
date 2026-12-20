"""Location-preserving, offline extraction. Never follow OOXML relationships outside the archive."""

import json
import re
import subprocess
import tempfile
import zipfile
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree as ET

FORMATS = {".txt", ".md", ".pdf", ".png", ".jpeg", ".jpg", ".docx", ".pptx", ".xlsx"}
MAX_FILE = 64 * 1024**2
MAX_TEXT = 4_000_000
HELPER = Path(__file__).resolve().parents[1] / "native" / "knowledge-text.js"


def xml(archive, name):
    raw = archive.read(name)
    if b"\x00" in raw or b"<!" in raw.upper().replace(b"<!--", b""):
        raise ValueError("不支持包含外部声明的文档。")
    return ET.fromstring(raw)


def text(node):
    return "".join(t.text or "" for t in node.iter() if t.tag.rpartition("}")[2] == "t")


def office(data, suffix, tick):
    with zipfile.ZipFile(BytesIO(data)) as book:
        files = book.infolist()
        if (
            len(files) > 6000
            or sum(f.file_size for f in files) > 128 * 1024**2
            or any(f.file_size > 24 * 1024**2 and f.filename.endswith(".xml") for f in files)
            or len(files) != len(set(book.namelist()))
        ):
            raise ValueError("压缩文档超出本机处理预算，请拆分文件。")
        if suffix == ".docx":
            root = xml(book, "word/document.xml")
            chapter = ""
            lines = []
            for i, p in enumerate(root.iterfind(".//{*}p"), 1):
                line = text(p)
                if not line.strip():
                    continue
                style = p.find("./{*}pPr/{*}pStyle")
                if style is not None and any(re.match("heading|标题", v, re.I) for v in style.attrib.values()):
                    chapter = line[:90]
                lines.append((i, chapter, line))
            for i, (number, title, line) in enumerate(lines):
                if not i % 64:
                    tick(i, len(lines))
                yield (title + " · " if title else "") + f"第 {number} 段", line
            return
        base = "ppt" if suffix == ".pptx" else "xl"
        main = "presentation.xml" if base == "ppt" else "workbook.xml"
        root = xml(book, base + "/" + main)
        rels = {
            r.get("Id"): r.get("Target", "")
            for r in xml(book, base + "/_rels/" + main + ".rels")
            if r.get("TargetMode") != "External"
        }
        shared = []
        if base == "xl" and "xl/sharedStrings.xml" in book.namelist():
            shared = [text(n) for n in xml(book, "xl/sharedStrings.xml")]
        entries = root.findall(".//{*}sldId" if base == "ppt" else ".//{*}sheet")
        for i, element in enumerate(entries, 1):
            tick(i, len(entries))
            key = next((v for k, v in element.attrib.items() if k.endswith("}id")), None)
            target = rels[key]
            name = target[1:] if target.startswith("/") else base + "/" + target
            if ".." in target or not name.startswith(base + "/"):
                raise ValueError("文件内部引用无效。")
            part = xml(book, name)
            if base == "ppt":
                yield f"幻灯片 {i}", "\n".join(text(p) for p in part.iterfind(".//{*}p"))
                continue
            sheet = element.get("name", "")[:100]
            merged = {m.get("ref", "").split(":")[0]: m.get("ref") for m in part.iterfind(".//{*}mergeCell")}
            for j, row in enumerate(part.iterfind(".//{*}row"), 1):
                fields = []
                for c in row.findall("./{*}c"):
                    cell = c.get("r", "")
                    v = c.findtext("./{*}v", "")
                    if c.get("t") == "s":
                        v = shared[int(v)]
                    if c.get("t") == "inlineStr":
                        v = text(c)
                    formula = c.findtext("./{*}f")
                    if formula:
                        v = "=" + formula + " " + v
                    if v:
                        fields.append(f"{merged.get(cell, cell)} {v}")
                if fields:
                    yield f"工作表 {sheet} · 第 {row.get('r', j)} 行", " | ".join(fields)


def parts(data, suffix, tick):
    if suffix in (".md", ".txt"):
        body = (
            data[: MAX_TEXT * 4 + 4].decode("utf-8-sig", errors="strict")
            if len(data) <= MAX_TEXT * 4
            else data[: MAX_TEXT * 4].decode("utf-8-sig", errors="ignore")
        )
        chapter = ""
        for n, start in enumerate(range(0, len(body), 24000), 1):
            tick(start, len(body))
            part = body[start : start + 24000]
            heading = re.search(r"^#{1,6}\s+(.{1,100})$", part, re.M)
            if heading:
                chapter = heading[1]
            yield (chapter + " · " if chapter else "") + f"字符 {start + 1}", part
    elif suffix in (".docx", ".pptx", ".xlsx"):
        yield from office(data, suffix, tick)
    else:
        with tempfile.TemporaryDirectory(prefix="alcor-read-") as tmp:
            file = Path(tmp) / ("source" + suffix)
            file.write_bytes(data)
            offset = 0
            batch = 8
            while True:
                tick(offset, 0)
                try:
                    output = subprocess.run(
                        [
                            "/usr/bin/osascript",
                            "-l",
                            "JavaScript",
                            str(HELPER),
                            str(file),
                            "pdf" if suffix == ".pdf" else "image",
                            str(offset),
                            str(batch),
                        ],
                        capture_output=True,
                        check=True,
                        timeout=45,
                    )
                except subprocess.TimeoutExpired:
                    if batch > 1 and suffix == ".pdf":
                        batch //= 2
                        continue
                    if offset:
                        yield None, ""
                        return
                    raise ValueError("超过本机解析时限，未收录，请重试。") from None
                result = json.loads(output.stdout)
                if isinstance(result, list):
                    yield "图片", result[0]
                    return
                tick(offset, result["total"])
                failed = set(result.get("failedPages", []))
                for body in result["pages"]:
                    offset += 1
                    yield f"第 {offset} 页", None if offset in failed else body
                if offset >= result["total"] or not result["pages"]:
                    return


def parse(data, suffix, tick, *, previous_page=None):
    pages = []
    failed = []
    room = MAX_TEXT
    notice = "已达本机索引预算，后续内容未收录。" if suffix in (".md", ".txt") and len(data) > MAX_TEXT * 4 else ""
    for location, body in parts(data, suffix, tick):
        if location is None:
            notice = f"解析超时，仅收录前 {len(pages)} 页，请重试。"
            break
        if room <= 0 or len(pages) >= 4096:
            notice = "已达本机索引预算，后续内容未收录。"
            break
        if previous_page and not (body or "").strip():
            body = previous_page(len(pages) + 1, location) or body
        if body is None:
            failed.append(location)
            body = ""
        body = body.replace("\0", "")
        if len(body) > min(room, 64000):
            notice = "长段落已截断，完整内容请查看原件。"
        if not body.strip():
            notice = "部分页面无可读文字，请核对原件。"
        body = body[: min(room, 64000)]
        room -= len(body)
        pages.append((location, body))
    if failed:
        detail = "、".join(failed[:5]) + ("等" if len(failed) > 5 else "")
        issue = f"部分页面识别失败（{detail}），请重试。"
        notice = issue if notice.startswith("部分页面") else notice + issue
    if not any(body.strip() for _, body in pages):
        if failed:
            raise ValueError(notice)
        raise ValueError("没有可检索文字，请检查加密或扫描质量。")
    if suffix in (".docx", ".xlsx", ".pptx") and not notice:
        notice = "已索引正文，嵌入图片和图表请查看原件。"
    return pages, notice


def office_pages(data, suffix):
    """Managed imports keep the existing page and attachment budgets."""
    try:
        sections, notice = parse(data, suffix, lambda *_: None)
    except Exception:
        raise ValueError("Office 文件不可读取，请检查格式、加密或文件大小。") from None
    pages = []
    for label, body in sections:
        if len(pages) == 500:
            notice = "已索引前 500 个位置，更多内容请使用「本机索引」。"
            break
        pages.append(label + "\n" + body)
    return pages, notice
