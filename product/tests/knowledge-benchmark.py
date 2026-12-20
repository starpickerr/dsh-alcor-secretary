"""Offline repeatable comparison. Optional --vectors requires a separate sqlite-vec test environment."""

import math
import random
import resource
import sqlite3
import struct
import sys
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "packages/dsh-alcor-secretary"))
from business import knowledge_finder as finder
from business.knowledge import Knowledge


def p95(values):
    return round(sorted(values)[math.ceil(len(values) * 0.95) - 1], 2)


def vectors(n):
    import sqlite_vec

    rng = random.Random(23)

    def vector():
        values = [rng.uniform(-1, 1) for _ in range(512)]
        norm = math.sqrt(sum(v * v for v in values))
        return struct.pack("512f", *(v / norm for v in values))

    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "vec.db"
        db = sqlite3.connect(path)
        db.enable_load_extension(True)
        sqlite_vec.load(db)
        db.enable_load_extension(False)
        db.execute("create table base(id integer primary key,v blob)")
        source = [(i, vector()) for i in range(1, n + 1)]
        results = {}
        queries = [v for i, v in source[:: max(1, n // 12)]][:12]
        for backend in ("base", "vec"):
            before = path.stat().st_size
            t = time.perf_counter()
            if backend == "vec":
                db.execute("create virtual table vec using vec0(v float[512])")
            db.executemany(f"insert into {backend}(rowid,v) values(?,?)", source)
            db.commit()
            build = round((time.perf_counter() - t) * 1000, 1)
            elapsed = []
            for q in queries:
                t = time.perf_counter()
                if backend == "base":
                    query = memoryview(q).cast("f")
                    ids = [
                        i
                        for _, i in sorted(
                            (
                                (sum(x * y for x, y in zip(query, memoryview(v).cast("f"))), i)
                                for i, v in db.execute("select * from base")
                            ),
                            reverse=True,
                        )[:5]
                    ]
                else:
                    ids = [
                        r[0]
                        for r in db.execute("select rowid from vec where v match ? and k=5 order by distance", (q,))
                    ]
                elapsed.append((time.perf_counter() - t) * 1000)
                assert source[ids[0] - 1][1] == q
            results[backend] = dict(
                p95_ms=p95(elapsed),
                build_ms=build,
                disk=path.stat().st_size - before,
                peak_rss=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
            )
        db.close()
        print(n, results, flush=True)


DATA = [
    ("01.md", "CS204 旧版课程大纲。梯度下降不在本周范围。"),
    ("02.md", "CS204X 梯度下降法用于优化损失函数。"),
    ("03.md", "CS204X2 旧讲义中只有参考书目。"),
    ("04.md", "This machine learning tutorial covers feature selection."),
    ("05.md", "期末项目的 deadline 为周三晚上八点。"),
    ("06.md", "二次方程：x² + y² = 1 是单位圆。"),
    ("07.md", "我们用反向传播计算神经网络的梯度。"),
    ("08.md", "基础课程的人工智能实验采用搜索算法。"),
    ("09.md", "旧版教材只是引用 CS204X 的背景资料。"),
    ("10.md", "归并排序的时间复杂度为 O(n log n)。"),
    ("CompilerNotes.md", "语法分析中的抽象语法树。"),
]
CASES = [
    ("CS204X", "02.md", "CS204X"),
    ("CS204", "01.md", "CS204 "),
    ("机器学习", "04.md", "machine learning"),
    ("截止日期", "05.md", "deadline"),
    ("x² + y² = 1", "06.md", "单位圆"),
    ("反向传播", "07.md", "反向传播"),
    ("neural network", "07.md", "神经网络"),
    ("artificial intelligence", "08.md", "人工智能"),
    ("归并排序", "10.md", "O(n log n)"),
    ("CompilerNotes.md", "CompilerNotes.md", "语法分析"),
    ("ZZZ901X", None, ""),
    ("月球种植葡萄", None, ""),
]


def quality(lib):
    durations = []
    records = []
    for query, title, anchor in CASES:
        for i in range(4):
            t = time.perf_counter()
            rows = lib.invoke(
                "search", dict(query=query, limit=5, grouped=True), None, workspaceId="demo", actor="agent"
            )["items"]
            durations.append((time.perf_counter() - t) * 1000)
        if title is None:
            records.append((not rows, int(not rows), int(not rows)))
            continue
        rank = next((i for i, row in enumerate(rows, 1) if row["title"] == title), 0)
        accurate = False
        if rows and rank == 1:
            ref = {k: rows[0][k] for k in ("id", "revision", "page")}
            doc = lib.invoke("read", ref, None, workspaceId="demo", actor="agent")
            accurate = (
                anchor in doc["text"] and doc["text"][rows[0]["start"] : rows[0]["stop"]] == rows[0]["snippet"]
            )
        records.append((bool(rank), 1 / rank if rank else 0, int(accurate)))
    return dict(
        hit5=round(sum(x[0] for x in records[:-2]) / 10, 3),
        mrr=round(sum(x[1] for x in records[:-2]) / 10, 3),
        correct_citations=sum(x[2] for x in records[:-2]),
        abstained=sum(x[2] for x in records[-2:]),
        p95_ms=p95(durations),
    )


def compare(tmp):
    # Disable the optional encoder for deterministic offline fallback across machines.
    with patch("business.knowledge.SemanticIndex") as model:
        model.return_value.nearest.return_value = []
        for mode in ("managed", "linked"):
            data = tmp / "data"
            data.mkdir(exist_ok=True)
            lib = Knowledge(data / (mode + ".db"))
            try:
                if mode == "managed":
                    for title, text in DATA:
                        lib.invoke("save", dict(title=title, text=text), None, workspaceId="demo")
                else:
                    directory = tmp / "files"
                    directory.mkdir()
                    for title, text in DATA:
                        (directory / title).write_text(text)
                    lib.invoke("finder_add", dict(path=str(directory), folder=True), None, workspaceId="demo")
                    finder.scan(lib.db)
                    with patch.object(finder, "rank", side_effect=lambda q, items: items):
                        print("linked before rerank", quality(lib))
                scores = quality(lib)
                print(mode, scores)
                if mode == "linked":
                    assert (
                        scores["hit5"] == scores["mrr"] == 1
                        and scores["correct_citations"] == 10
                        and scores["abstained"] == 2
                    )
            finally:
                lib.close()


if __name__ == "__main__":
    if "--vectors" in sys.argv:
        for n in (256, 2048, 8192):
            vectors(n)
    else:
        with tempfile.TemporaryDirectory() as tmp:
            compare(Path(tmp).resolve())
