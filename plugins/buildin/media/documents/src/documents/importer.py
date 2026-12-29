"""Take over an existing .docx/.dotx: headings, text, lists, tables, pictures. Reports everything it left out or changed."""
from __future__ import annotations

import io
import re
import zipfile
from pathlib import Path

from . import model
from .inline import literal

_MAX_UNPACKED = 200 * 1024 * 1024
_MAX_BODY = 40 * 1024 * 1024
_BREAK = ""  # stands for a page break inside the text (a private character: XML refuses form feeds)
_REPORTS = (("m:oMath", "equations"), ("w:footnoteReference", "footnotes"), ("w:endnoteReference", "endnotes"),
            ("w:del", "tracked changes (deleted text)"), ("w:txbxContent", "text boxes"), ("w:object", "embedded objects"))


def _open(source: Path):
    from docx import Document

    try:
        with zipfile.ZipFile(source) as archive:
            if sum(i.file_size for i in archive.infolist()) > _MAX_UNPACKED:
                raise model.DocumentError("the file unpacks to more than 200 MB")
            parts = {i.filename: archive.read(i.filename) for i in archive.infolist()}
    except (zipfile.BadZipFile, OSError):
        raise model.DocumentError("this is not a Word file") from None
    body = parts.get("word/document.xml", b"")
    if len(body) > _MAX_BODY or any(int(n) > 200 for n in re.findall(rb"gridSpan\s+w:val=\"(\d{1,18})", body)) \
            or re.search(rb"gridSpan\s+w:val=\"\d{19}", body):
        raise model.DocumentError("the document is too large to open")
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


def _tag(name: str) -> str:
    from docx.oxml.ns import qn

    return "{http://schemas.openxmlformats.org/officeDocument/2006/math}oMath" if name == "m:oMath" else qn(name)


def _is_toc(element) -> bool:
    return "".join(n.text or "" for n in element.iter(_tag("w:instrText"))).strip().startswith("TOC")


def _unwrap(body) -> None:
    """Text inside content controls, smart tags, simple fields and insertions becomes ordinary text of its paragraph."""
    for name in ("w:sdt", "w:smartTag", "w:customXml", "w:fldSimple", "w:ins"):
        for wrapper in list(body.iter(_tag(name))):
            parent = wrapper.getparent()
            if parent is None or (name == "w:sdt" and _is_toc(wrapper)):
                continue
            inner = wrapper.find(_tag("w:sdtContent")) if name == "w:sdt" else wrapper
            at = parent.index(wrapper)
            for child in reversed([c for c in (inner if inner is not None else ()) if isinstance(c.tag, str)]):
                if not child.tag.endswith(("smartTagPr", "customXmlPr")):
                    parent.insert(at, child)
            parent.remove(wrapper)
    from docx.oxml import OxmlElement

    for mark in list(body.iter(_tag("w:br"))):  # a page break keeps its place in the text
        if mark.get(_tag("w:type")) == "page":
            text = OxmlElement("w:t")
            text.text = _BREAK
            mark.getparent().replace(mark, text)


def _marked(paragraph) -> str:
    """The paragraph's text with its bold, italic, underline and links as inline markup; everything else literal."""
    from docx.text.hyperlink import Hyperlink

    pieces: list[list] = []
    for item in paragraph.iter_inner_content():
        if isinstance(item, Hyperlink):
            url = (item.url or "").replace(" ", "%20")
            label = literal(item.text)
            plain_url = url.startswith(("http://", "https://", "mailto:")) and re.fullmatch(r"(?:[^()]|\([^()]*\))+", url)
            pieces.append([f"[{label}]({url})" if plain_url and label.strip() else label, ("link",)])
            continue
        marks = tuple(m for m, on in (("b", item.bold), ("i", item.italic), ("__", item.underline),
                                      ("~~", item.font.strike)) if on)
        if pieces and pieces[-1][1] == marks:
            pieces[-1][0] += item.text
        else:
            pieces.append([item.text, marks])
    out = ""
    for text, marks in pieces:
        if marks == ("link",):
            out += text
            continue
        for part in re.split(f"({_BREAK})", text):
            core = part.strip()
            if not core or not marks or part == _BREAK:
                out += part if part == _BREAK else literal(part)
                continue
            wrapped = literal(core)
            if "b" in marks or "i" in marks:
                star = "*" * (2 * ("b" in marks) + ("i" in marks))
                wrapped = f"{star}{wrapped}{star}"
            for mark in ("__", "~~"):
                if mark in marks:
                    wrapped = f"{mark}{wrapped}{mark}"
            lead = part[:len(part) - len(part.lstrip())]
            tail = part[len(part.rstrip()):]
            out += lead + wrapped + tail
    return out


def _clean(text: str) -> str:
    return "".join(c for c in text if c in f"\n\t{_BREAK}" or ord(c) >= 32)


class _Numbering:
    """Whether a list is numbered, and how deep, from the numbering part (Word names the style "List Paragraph")."""

    def __init__(self, doc) -> None:
        self.formats: dict[tuple[str, str], str] = {}
        try:
            root = doc.part.numbering_part.element
        except (KeyError, NotImplementedError, AttributeError):
            return
        value = _tag("w:val")
        abstract = {a.get(_tag("w:abstractNumId")): {
            level.get(_tag("w:ilvl")): (level.find(_tag("w:numFmt")).get(value)
                                       if level.find(_tag("w:numFmt")) is not None else "bullet")
            for level in a.iter(_tag("w:lvl"))} for a in root.iter(_tag("w:abstractNum"))}
        for num in root.iter(_tag("w:num")):
            link = num.find(_tag("w:abstractNumId"))
            for level, form in abstract.get(link.get(value) if link is not None else "", {}).items():
                self.formats[(num.get(_tag("w:numId")), level)] = form

    def of(self, paragraph) -> tuple[bool, int] | None:
        """``(numbered, level)`` or None when the paragraph is no list item."""
        style = paragraph.style
        sources = [paragraph._p.pPr] + ([style.element.pPr] if style is not None else [])
        for source in sources:
            numbers = source.numPr if source is not None else None
            if numbers is None or numbers.numId is None:
                continue
            if numbers.numId.val == 0:
                return None
            level = numbers.ilvl.val if numbers.ilvl is not None else 0
            name = (style.name or "") if style is not None else ""
            if not level and re.search(r" [2-9]$", name):
                level = int(name[-1]) - 1
            form = self.formats.get((str(numbers.numId.val), str(numbers.ilvl.val if numbers.ilvl is not None else 0)), "bullet")
            return form not in ("bullet", "none"), level
        name = (style.name or "") if style is not None else ""
        if name.startswith("List") and name != "List Paragraph":
            return "Number" in name, int(name[-1]) - 1 if name[-1:].isdigit() else 0
        return None


def _edge_text(part, report: set[str]) -> tuple[str, bool]:
    """Header or footer text and whether it shows the page number (only that field is taken out)."""
    lines, numbered = [], False
    for paragraph in part.paragraphs:
        depth, code, kept, held = 0, "", [], []
        for node in paragraph._p.iter():
            if node.tag == _tag("w:fldSimple"):
                numbered = numbered or "PAGE" in (node.get(_tag("w:instr")) or "").split()
            elif node.tag == _tag("w:fldChar"):
                kind = node.get(_tag("w:fldCharType"))
                depth += {"begin": 1, "end": -1}.get(kind, 0)
                if kind == "end" and depth == 0:
                    if "PAGE" in code.split():
                        numbered = True
                    else:
                        kept += held
                    code, held = "", []
            elif node.tag == _tag("w:instrText"):
                code += node.text or ""
            elif node.tag == _tag("w:t"):
                simple = node.getparent().getparent()
                if simple is not None and simple.tag == _tag("w:fldSimple") and "PAGE" in (simple.get(_tag("w:instr")) or "").split():
                    continue
                (held if depth else kept).append(node.text or "")
            elif node.tag == _tag("w:tab"):
                kept.append(" ")
        lines.append("".join(kept))
    text = _clean("\n".join(lines)).strip()
    if numbered:
        text = text.strip(" ·|-–")
    if len(text) > 300:
        report.add("header or footer text beyond 300 characters")
    return literal(text[:300]) if len(literal(text[:300])) <= 300 else text[:300], numbered


def import_docx(source: Path, path: Path, title: str) -> tuple[dict, list[str]]:
    """Returns the new document (not yet saved; pictures already stored next to ``path``) and the report."""
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    doc, parts = _open(source)
    document = model.new_document(title[:model.MAX_TITLE] or "Imported document")
    blocks = document["blocks"]
    left_out: set[str] = set()
    body = doc.element.body
    for name, label in _REPORTS:
        if next(body.iter(_tag(name)), None) is not None:
            left_out.add(label)
    if any(a.get(_tag("w:val")) in ("superscript", "subscript") for a in body.iter(_tag("w:vertAlign"))):
        left_out.add("superscript and subscript (kept as normal text)")
    for name, label in (("word/comments.xml", "comments"), ("word/vbaProject.bin", "macros")):
        if name in parts:
            left_out.add(label)
    _unwrap(body)
    numbering = _Numbering(doc)

    def add(block: dict) -> None:
        blocks.append({"block_id": model.new_id(), "added_by": "user", **block})

    def pictures(element) -> int:
        count = 0
        for blip in element.iter(_tag("a:blip")):
            try:
                name = model.add_asset(path, doc.part.related_parts[blip.get(_tag("r:embed"))].blob)
            except (KeyError, model.DocumentError):
                left_out.add("pictures that are not PNG or JPEG")
                continue
            holder = blip
            while holder is not None and holder.tag not in (_tag("wp:inline"), _tag("wp:anchor")):
                holder = holder.getparent()
            extent = holder.find(_tag("wp:extent")) if holder is not None else None
            width = int(extent.get("cx")) / 36000 if extent is not None else 120
            add({"type": "image", "asset": name, "width_mm": min(max(width, 10), 400), "align": "center"})
            count += 1
        return count

    def table(element) -> None:
        rows = []
        for row in Table(element, doc).rows:
            texts = []
            for cell in row.cells:
                text = _clean(cell.text).replace(_BREAK, "\n")
                if len(text) > 4000:
                    left_out.add("table cell text beyond 4000 characters")
                texts.append(literal(text[:4000])[:5000])
            rows.append(texts)
        if not rows or not any(rows):
            return
        width = max(len(r) for r in rows)
        if width > model.MAX_COLS:
            left_out.add(f"table columns beyond {model.MAX_COLS}")
            rows, width = [r[:model.MAX_COLS] for r in rows], model.MAX_COLS
        rows = [r + [""] * (width - len(r)) for r in rows]
        add({"type": "table", "header": True, "rows": rows[:model.MAX_ROWS]})
        for start in range(model.MAX_ROWS, len(rows), model.MAX_ROWS - 1):  # a long table goes on in the next one
            add({"type": "table", "header": True, "rows": [rows[0]] + rows[start:start + model.MAX_ROWS - 1]})
        if sum(1 for _ in element.iter(_tag("w:tbl"))) > 1:
            left_out.add("tables inside table cells")
        if pictures(element):
            left_out.add("the place of pictures inside a table (they follow it)")

    fields = 0  # open field characters since a table of contents began; its lines are not text of their own
    content = tuple(_tag(n) for n in ("w:t", "a:blip", "w:fldChar", "w:instrText", "w:tbl"))
    for child in body.iterchildren():
        if len(blocks) >= model.MAX_BLOCKS - 60:
            left_out.add(f"everything after about {model.MAX_BLOCKS} paragraphs")
            break
        if next(child.iter(*content), None) is None:
            continue  # an empty line; files with very many of them exist
        if fields or _is_toc(child):
            if not fields:
                add({"type": "toc"})
            for mark in child.iter(_tag("w:fldChar")):
                fields += {"begin": 1, "end": -1}.get(mark.get(_tag("w:fldCharType")), 0)
            if child.tag == _tag("w:sdt"):  # Word wraps its own table of contents in one container
                fields = 0
            continue
        if child.tag == _tag("w:tbl"):
            table(child)
            continue
        if child.tag != _tag("w:p"):
            continue
        paragraph = Paragraph(child, doc)
        style = (paragraph.style.name or "") if paragraph.style is not None else ""
        pictures(child)
        if style.lower().startswith("toc"):
            if not blocks or blocks[-1]["type"] != "toc":
                add({"type": "toc"})
            continue
        listed = numbering.of(paragraph)
        for number, text in enumerate(_clean(_marked(paragraph)).split(_BREAK)):
            if number:
                add({"type": "page_break"})
            for start in range(0, len(text), model.MAX_TEXT):  # a very long paragraph becomes several
                part = text[start:start + model.MAX_TEXT]
                if not part.strip():
                    continue
                if style.startswith("Heading ") and style[8:].isdigit():
                    add({"type": "heading", "level": min(int(style[8:]), 3), "text": part})
                    if int(style[8:]) > 3:
                        left_out.add("heading levels below 3 (kept as level 3)")
                elif style == "Title":
                    add({"type": "heading", "level": 1, "text": part})
                elif listed:
                    ordered, level = listed
                    if level > 1:
                        left_out.add("list levels below the second (kept as the second)")
                    item = ("  " if level else "") + part.strip().replace("\n", " ")
                    last = blocks[-1] if blocks else None
                    if last and last["type"] == "list" and (last["ordered"] == ordered or level) \
                            and len(last["items"]) < model.MAX_ITEMS:
                        last["items"].append(item)
                    else:
                        add({"type": "list", "ordered": ordered, "items": [item]})
                else:
                    block = {"type": "paragraph", "text": part}
                    if "Quote" in style:
                        block["style"] = "quote"
                    align = {1: "center", 2: "right", 3: "justify"}.get(paragraph.alignment)
                    if align:
                        block["align"] = align
                    add(block)

    if len(doc.sections):
        section = doc.sections[0]
        header, in_header = _edge_text(section.header, left_out)
        footer, in_footer = _edge_text(section.footer, left_out)
        document["settings"].update(header=header, footer=footer, page_numbers=in_header or in_footer)
        if section.page_width and section.page_height and section.page_width > section.page_height:
            document["settings"]["orientation"] = "landscape"
        if len(doc.sections) > 1:
            left_out.add("different page setups or headers of later sections")
    return document, sorted(left_out)
