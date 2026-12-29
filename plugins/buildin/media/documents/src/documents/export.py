"""Deterministic .docx export: built-in Heading/List styles, native tables, PAGE and TOC fields."""
from __future__ import annotations

import datetime
import hashlib
import io
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

from .inline import plain, spans
from .model import MARGINS, PAGES, THEMES, assets_dir, text_width_mm

_EPOCH = datetime.datetime(2000, 1, 1)


def _rgb(colour: str):
    from docx.shared import RGBColor

    return RGBColor.from_string(colour[1:].upper())


def _element(tag: str, **attributes):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    element = OxmlElement(tag)
    for key, value in attributes.items():
        element.set(qn(key.replace("_", ":", 1)), value)
    return element


def _write(paragraph, text: str, **force) -> None:
    from docx.opc.constants import RELATIONSHIP_TYPE

    for piece, marks, url in spans(text):
        run = paragraph.add_run(piece)
        run.bold = True if "b" in marks else force.get("bold")
        run.italic = True if "i" in marks else force.get("italic")
        run.underline = True if "u" in marks or url else None
        run.font.strike = True if "s" in marks else None
        if "c" in marks:
            run.font.name = "Courier New"
        if url:
            run.font.color.rgb = _rgb("#1f5fbf")
            link = _element("w:hyperlink")
            link.set("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id",
                     paragraph.part.relate_to(url, RELATIONSHIP_TYPE.HYPERLINK, is_external=True))
            paragraph._p.remove(run._r)
            link.append(run._r)
            paragraph._p.append(link)


def _char(paragraph, kind: str, **attributes) -> None:
    run = paragraph.add_run()
    run._r.append(_element("w:fldChar", w_fldCharType=kind, **attributes))


def _instruction(paragraph, text: str) -> None:
    run = paragraph.add_run()
    node = _element("w:instrText")
    node.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
    node.text = f" {text} "
    run._r.append(node)


def _page_field(paragraph) -> None:
    _char(paragraph, "begin")
    _instruction(paragraph, "PAGE")
    _char(paragraph, "separate")
    paragraph.add_run("1")
    _char(paragraph, "end")


def _toc(doc, document: dict) -> None:
    """A real TOC field, pre-filled with the headings so it reads before anyone updates it."""
    headings = [b for b in document["blocks"] if b["type"] == "heading" and b["text"].strip()]
    entries = [(plain(b["text"]), b["level"]) for b in headings] or [("No headings", 1)]
    for number, (text, level) in enumerate(entries):
        paragraph = doc.add_paragraph()
        paragraph.paragraph_format.left_indent = _pt(14 * (level - 1))
        paragraph.paragraph_format.space_after = _pt(2)
        if number == 0:
            _char(paragraph, "begin")
            _instruction(paragraph, 'TOC \\o "1-3" \\h \\z \\u')
            _char(paragraph, "separate")
        paragraph.add_run(text)
        if number == len(entries) - 1:
            _char(paragraph, "end")


def _pt(value: float):
    from docx.shared import Pt

    return Pt(value)


def _styles(doc, settings: dict) -> None:
    from docx.oxml.ns import qn

    theme = THEMES[settings["theme"]]
    for name, size, font, colour in (
            ("Normal", theme["size"], theme["body"], theme["ink"]),
            ("Title", 24, theme["head"], theme["accent"]),
            ("Heading 1", 17, theme["head"], theme["accent"]),
            ("Heading 2", 14, theme["head"], theme["accent"]),
            ("Heading 3", 12, theme["head"], theme["ink"])):
        style = doc.styles[name]
        style.font.name, style.font.size, style.font.color.rgb = font, _pt(size), _rgb(colour)
        fonts = style.element.get_or_add_rPr().get_or_add_rFonts()
        for attribute in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
            fonts.attrib.pop(qn(attribute), None)  # a theme font would override the named one
        fonts.set(qn("w:eastAsia"), font)
    normal = doc.styles["Normal"].paragraph_format
    normal.space_after, normal.line_spacing = _pt(6), 1.1


def _page(doc, settings: dict) -> None:
    from docx.enum.section import WD_ORIENT
    from docx.shared import Mm

    section = doc.sections[0]
    width, height = PAGES[settings["page"]]
    if settings["orientation"] == "landscape":
        width, height = height, width
        section.orientation = WD_ORIENT.LANDSCAPE
    section.page_width, section.page_height = Mm(width), Mm(height)
    margin = Mm(MARGINS[settings["margins"]])
    section.left_margin = section.right_margin = section.top_margin = section.bottom_margin = margin
    if settings["header"]:
        _write(section.header.paragraphs[0], settings["header"])
    if settings["footer"] or settings["page_numbers"]:
        paragraph = section.footer.paragraphs[0]
        paragraph.alignment = 1
        if settings["footer"]:
            _write(paragraph, settings["footer"])
        if settings["page_numbers"]:
            if settings["footer"]:
                paragraph.add_run("  ·  ")
            _page_field(paragraph)


def _align(paragraph, align: str | None) -> None:
    if align:
        paragraph.alignment = {"left": 0, "center": 1, "right": 2, "justify": 3}[align]


def _numbering(doc) -> int:
    """A fresh two-level numbering (1. / a.), so every list starts at 1 and sub-items start over under each item."""
    from docx.oxml import parse_xml
    from docx.oxml.ns import nsdecls, qn

    numbering = doc.part.numbering_part.element
    abstract = 1 + max((int(a.get(qn("w:abstractNumId"))) for a in numbering.findall(qn("w:abstractNum"))), default=0)
    levels = "".join(
        f'<w:lvl w:ilvl="{level}"><w:start w:val="1"/><w:numFmt w:val="{form}"/><w:lvlText w:val="%{level + 1}."/>'
        f'<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{left}" w:hanging="360"/></w:pPr></w:lvl>'
        for level, form, left in ((0, "decimal", 360), (1, "lowerLetter", 720)))
    definition = parse_xml(f'<w:abstractNum {nsdecls("w")} w:abstractNumId="{abstract}">'
                           f'<w:multiLevelType w:val="multilevel"/>{levels}</w:abstractNum>')
    first = numbering.find(qn("w:num"))  # definitions stand before the lists that use them
    if first is None:
        numbering.append(definition)
    else:
        first.addprevious(definition)
    return numbering.add_num(abstract).numId


def _list(doc, block: dict) -> None:
    ordered = bool(block.get("ordered"))
    number = _numbering(doc) if ordered else None
    for item in block["items"]:
        level = 2 if item.startswith("  ") else 1
        style = ("List Number" if ordered else "List Bullet") + (" 2" if level == 2 else "")
        paragraph = doc.add_paragraph(style=style)
        if ordered:
            properties = paragraph._p.get_or_add_pPr().get_or_add_numPr()
            properties.get_or_add_ilvl().val = level - 1
            properties.get_or_add_numId().val = number
        _write(paragraph, item.strip())


def _table(doc, block: dict, width_mm: float, accent: str) -> None:
    from docx.shared import Mm

    rows = block["rows"]
    table = doc.add_table(rows=len(rows), cols=len(rows[0]))
    table.style = "Table Grid"
    for i, (row, target) in enumerate(zip(rows, table.rows)):
        for value, cell in zip(row, target.cells):  # once per row: table.cell() walks the whole grid each time
            cell.width = Mm(width_mm / len(row))
            _write(cell.paragraphs[0], value, bold=True if i == 0 and block.get("header") else None)
            cell.paragraphs[0].paragraph_format.space_after = 0
            if i == 0 and block.get("header"):
                shade = _element("w:shd", w_val="clear", w_color="auto", w_fill=_tint(accent))
                cell._tc.get_or_add_tcPr().append(shade)
    if block.get("header"):
        table.rows[0]._tr.get_or_add_trPr().append(_element("w:tblHeader", w_val="true"))
    doc.add_paragraph().paragraph_format.space_after = 0


def _tint(colour: str) -> str:
    return "".join(f"{int(int(colour[i:i + 2], 16) * 0.15 + 255 * 0.85):02X}" for i in (1, 3, 5))


def _picture(doc, block: dict, asset: Path, width_mm: float) -> None:
    from docx.shared import Mm

    paragraph = doc.add_paragraph()
    _align(paragraph, block.get("align", "center"))
    paragraph.paragraph_format.keep_with_next = bool(block.get("caption"))
    shape = paragraph.add_run().add_picture(str(asset), width=Mm(min(block["width_mm"], width_mm)))
    shape._inline.docPr.set("descr", block.get("caption") or block["type"])
    if block.get("caption"):
        caption = doc.add_paragraph(style="Caption")
        _align(caption, block.get("align", "center"))
        _write(caption, block["caption"])


def _normalise(data: bytes) -> bytes:
    """Fixed zip timestamps: the same document gives the same bytes."""
    source = zipfile.ZipFile(io.BytesIO(data))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
        for name in source.namelist():
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            target.writestr(info, source.read(name))
    return out.getvalue()


def export(document: dict, path: Path, out: Path) -> dict:
    """Write ``document`` (stored at ``path``) as .docx to ``out``."""
    from docx import Document
    from docx.enum.text import WD_BREAK
    from docx.shared import Mm

    settings = document["settings"]
    doc = Document()
    _styles(doc, settings)
    _page(doc, settings)
    width = text_width_mm(settings)
    accent = THEMES[settings["theme"]]["accent"]
    for block in document["blocks"]:
        kind = block["type"]
        if kind == "heading":
            paragraph = doc.add_heading(level=block["level"])
            _write(paragraph, block["text"])
            _align(paragraph, block.get("align"))
        elif kind == "paragraph":
            paragraph = doc.add_paragraph(style="Quote" if block.get("style") == "quote" else None)
            _write(paragraph, block["text"])
            _align(paragraph, block.get("align"))
        elif kind == "list":
            _list(doc, block)
        elif kind == "table":
            _table(doc, block, width, accent)
        elif kind == "code":
            paragraph = doc.add_paragraph()
            paragraph.paragraph_format.left_indent = Mm(5)
            paragraph._p.get_or_add_pPr().insert_element_before(
                _element("w:shd", w_val="clear", w_color="auto", w_fill="F2F2F2"),
                "w:tabs", "w:suppressAutoHyphens", "w:spacing", "w:ind", "w:contextualSpacing", "w:jc", "w:rPr")
            run = paragraph.add_run(block["text"])
            run.font.name, run.font.size = "Courier New", _pt(9)
        elif kind in ("image", "drawing"):
            asset = assets_dir(path) / block["asset"]
            if not re.fullmatch(r"[0-9a-f]{64}\.(png|jpg)", block["asset"]) or not asset.is_file():
                raise ValueError("a picture of the document is missing")
            _picture(doc, block, asset, width)
        elif kind == "page_break":
            doc.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
        elif kind == "toc":
            _toc(doc, document)
    properties = doc.core_properties
    properties.title, properties.author, properties.last_modified_by = document["title"], "", ""
    properties.comments, properties.revision = "", 1
    properties.created = properties.modified = _EPOCH
    buffer = io.BytesIO()
    doc.save(buffer)
    data = _normalise(buffer.getvalue())
    out.write_bytes(data)
    return {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data), "blocks": len(document["blocks"])}


def soffice() -> str | None:
    return shutil.which("soffice") or shutil.which("libreoffice")


def to_pdf(docx: Path, out_dir: Path, timeout: float = 120) -> Path:
    """Render with LibreOffice; a private profile, so a running office does not swallow the call."""
    binary = soffice()
    if not binary:
        raise RuntimeError("LibreOffice is not installed on this host")
    with tempfile.TemporaryDirectory() as profile:
        subprocess.run([binary, f"-env:UserInstallation={Path(profile).as_uri()}", "--headless",
                        "--convert-to", "pdf", "--outdir", str(out_dir), str(docx)],
                       check=True, capture_output=True, timeout=timeout)
    pdf = out_dir / (docx.stem + ".pdf")
    if not pdf.is_file():
        raise RuntimeError("LibreOffice produced no PDF")
    return pdf
