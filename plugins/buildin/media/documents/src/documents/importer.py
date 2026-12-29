"""Take over an existing .docx/.dotx: headings, text, lists, tables, pictures. Reports what it left out."""
from __future__ import annotations

import io
import zipfile
from pathlib import Path

from . import model

_MAX_UNPACKED = 300 * 1024 * 1024


def _open(source: Path):
    from docx import Document

    try:
        with zipfile.ZipFile(source) as archive:
            if sum(i.file_size for i in archive.infolist()) > _MAX_UNPACKED:
                raise model.DocumentError("the file unpacks to more than 300 MB")
            parts = {i.filename: archive.read(i.filename) for i in archive.infolist()}
    except (zipfile.BadZipFile, OSError):
        raise model.DocumentError("this is not a Word file") from None
    types = parts.get("[Content_Types].xml", b"")
    # python-docx opens templates only once they are declared as documents.
    parts["[Content_Types].xml"] = types.replace(b"wordprocessingml.template.main+xml",
                                                 b"wordprocessingml.document.main+xml")
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, "w") as archive:
        for name, data in parts.items():
            archive.writestr(name, data)
    try:
        return Document(packed), parts
    except Exception:  # noqa: BLE001 - python-docx raises many types for a broken file
        raise model.DocumentError("this is not a Word file") from None


def _marked(paragraph) -> str:
    """The paragraph's text with its bold, italic, underline and links as inline markup."""
    from docx.text.hyperlink import Hyperlink

    pieces: list[list] = []
    for item in paragraph.iter_inner_content():
        if isinstance(item, Hyperlink):
            url = item.url or ""
            label = item.text
            pieces.append([f"[{label}]({url})" if url.startswith(("http://", "https://", "mailto:")) else label, ()])
            continue
        marks = tuple(m for m, on in (("**", item.bold), ("*", item.italic), ("__", item.underline),
                                      ("~~", item.font.strike)) if on)
        if pieces and pieces[-1][1] == marks:
            pieces[-1][0] += item.text
        else:
            pieces.append([item.text, marks])
    out = ""
    for text, marks in pieces:
        core = text.strip()
        if core and marks:
            wrapped = core
            for mark in marks:
                wrapped = f"{mark}{wrapped}{mark}"
            text = text.replace(core, wrapped, 1)
        out += text
    return out[:model.MAX_TEXT]


def _clean(text: str) -> str:
    return "".join(c for c in text if c in "\n\t" or ord(c) >= 32)


def import_docx(source: Path, path: Path, title: str) -> tuple[dict, list[str]]:
    """Returns the new document (not yet saved; pictures already stored next to ``path``) and the report."""
    from docx.oxml.ns import qn
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    doc, parts = _open(source)
    document = model.new_document(title[:model.MAX_TITLE] or "Imported document")
    blocks = document["blocks"]
    left_out: set[str] = set()

    def add(block: dict) -> None:
        if len(blocks) < model.MAX_BLOCKS:
            blocks.append({"block_id": model.new_id(), "added_by": "user", **block})
        else:
            left_out.add("text beyond 2000 blocks")

    fields = 0  # open field characters since a table of contents began; its lines are not text of their own
    for child in doc.element.body.iterchildren():
        instructions = "".join(n.text or "" for n in child.iter(qn("w:instrText")))
        if fields or instructions.strip().startswith("TOC"):
            if not fields:
                add({"type": "toc"})
            for mark in child.iter(qn("w:fldChar")):
                fields += {"begin": 1, "end": -1}.get(mark.get(qn("w:fldCharType")), 0)
            if child.tag == qn("w:sdt"):  # Word wraps its own table of contents in one container
                fields = 0
            continue
        if child.tag == qn("w:tbl"):
            table = Table(child, doc)
            rows = [[_clean(cell.text)[:5000] for cell in row.cells][:model.MAX_COLS]
                    for row in table.rows][:model.MAX_ROWS]
            if rows and rows[0]:
                width = max(len(r) for r in rows)
                add({"type": "table", "header": True, "rows": [r + [""] * (width - len(r)) for r in rows]})
            continue
        if child.tag != qn("w:p"):
            if child.tag != qn("w:sectPr"):
                left_out.add("content controls and other special containers")
            continue
        paragraph = Paragraph(child, doc)
        style = (paragraph.style.name or "") if paragraph.style is not None else ""
        for blip in child.iter(qn("a:blip")):
            relation = blip.get(qn("r:embed"))
            try:
                data = doc.part.related_parts[relation].blob
                name = model.add_asset(path, data)
            except (KeyError, model.DocumentError):
                left_out.add("pictures that are not PNG or JPEG")
                continue
            extent = next(child.iter(qn("wp:extent")), None)
            width = int(extent.get("cx")) / 36000 if extent is not None else 120
            add({"type": "image", "asset": name, "width_mm": min(max(width, 10), 400), "align": "center"})
        if any(b.get(qn("w:type")) == "page" for b in child.iter(qn("w:br"))):
            add({"type": "page_break"})
        text = _clean(_marked(paragraph))
        if not text.strip():
            continue
        numbered = child.pPr is not None and child.pPr.numPr is not None
        if style.startswith("Heading ") and style[8:].isdigit():
            add({"type": "heading", "level": min(int(style[8:]), 3), "text": text})
        elif style == "Title":
            add({"type": "heading", "level": 1, "text": text})
        elif style.startswith("List") or numbered:
            ordered = "Number" in style
            item = ("  " if style.endswith((" 2", " 3")) else "") + text.replace("\n", " ")
            last = blocks[-1] if blocks else None
            if last and last["type"] == "list" and last["ordered"] == ordered and len(last["items"]) < model.MAX_ITEMS:
                last["items"].append(item)
            else:
                add({"type": "list", "ordered": ordered, "items": [item]})
        elif style.lower().startswith("toc"):
            if not blocks or blocks[-1]["type"] != "toc":
                add({"type": "toc"})
        else:
            block = {"type": "paragraph", "text": text}
            if "Quote" in style:
                block["style"] = "quote"
            align = {1: "center", 2: "right", 3: "justify"}.get(paragraph.alignment)
            if align:
                block["align"] = align
            add(block)

    for name, label in (("word/comments.xml", "comments"), ("word/footnotes.xml", None),
                        ("word/vbaProject.bin", "macros")):
        if label and name in parts:
            left_out.add(label)
    if b"w:footnoteReference" in parts.get("word/document.xml", b""):
        left_out.add("footnotes")
    if b"<w:ins " in parts.get("word/document.xml", b"") or b"<w:del " in parts.get("word/document.xml", b""):
        left_out.add("tracked changes")
    if b"<w:txbxContent" in parts.get("word/document.xml", b""):
        left_out.add("text boxes")
    section = doc.sections[0]
    header = _clean("\n".join(p.text for p in section.header.paragraphs).strip())[:300]
    footer = _clean("\n".join(p.text for p in section.footer.paragraphs).strip())[:300]
    document["settings"].update(header=header, footer=footer.strip("0123456789 ·"))
    if section.page_width and section.page_height and section.page_width > section.page_height:
        document["settings"]["orientation"] = "landscape"
    return document, sorted(left_out)
