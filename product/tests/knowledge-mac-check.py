"""Opt-in Mac check. Requires Pillow and pypdf only in the test interpreter."""

import sys
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "packages/dsh-alcor-secretary"))
from business.knowledge_parser import parse


def document(count, scanned=0, locked=False):
    pdf = PdfWriter()
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    for i in range(1, count + 1):
        p = pdf.add_blank_page(540, 720)
        p[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
        )
        stream = DecodedStreamObject()
        stream.set_data(
            f"BT /F1 14 Tf 40 610 Td (Left {i}) Tj 0 -35 Td (Left end) Tj 270 35 Td (Right {i}) Tj 0 -35 Td (Right end) Tj -270 -120 Td (Case) Tj 120 0 Td (Value) Tj -120 -25 Td (A1) Tj 120 0 Td (42) Tj -120 -60 Td (x^2 + y^2 = 1) Tj ET".encode()
        )
        p[NameObject("/Contents")] = pdf._add_object(stream)
    for i in range(1, scanned + 1):
        im = Image.new("RGB", (800, 400), "white")
        ImageDraw.Draw(im).text(
            (40, 60),
            f"Course notes page {i}",
            font=ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 48),
            fill="black",
        )
        buf = BytesIO()
        im.save(buf, format="PDF")
        pdf.add_page(PdfReader(buf).pages[0])
    if locked:
        pdf.encrypt("synthetic")
    buf = BytesIO()
    pdf.write(buf)
    return buf.getvalue()


def extract(data):
    return parse(data, ".pdf", lambda *_: None)[0]


if __name__ == "__main__":
    pages = extract(document(502))
    assert len(pages) == 502 and all(
        f"Left {i}" in body and f"Right {i}" in body and label == f"第 {i} 页"
        for i, (label, body) in enumerate(pages, 1)
    )
    assert all(body.index("Left end") < body.index("Right ") for _, body in pages)
    assert all(all(term in body for term in ("Case", "Value", "A1", "42", "x^2 + y^2 = 1")) for _, body in pages)
    print("502 pages", pages[-1], flush=True)
    mixed = extract(document(1, 14))
    print("mixed scan", mixed[-1], flush=True)
    assert len(mixed) == 15 and all(f"page {i}" in body for i, (_, body) in enumerate(mixed[1:], 1))
    import subprocess

    try:
        extract(document(1, locked=True))
    except (ValueError, subprocess.CalledProcessError):
        pass
    else:
        raise AssertionError("locked file")
