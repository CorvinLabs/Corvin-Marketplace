"""An existing .pptx/.potx -> a deck, with a report of everything that could not be taken over."""
from __future__ import annotations

import io
import tempfile
import uuid
import zipfile
from collections import Counter
from pathlib import Path

from lxml import etree
from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE, MSO_SHAPE_TYPE
from pptx.opc.constants import RELATIONSHIP_TYPE as RT
from pptx.oxml.ns import qn

from .deck import (MAX_ELEMENTS, MAX_SLIDES, MAX_TEXT, PLAYER_NAME, THEMES, DeckError, _sniff, add_asset, new_deck,
                   save)

MAX_UNPACKED, MAX_ENTRIES = 400 * 1024 * 1024, 5000
_SHAPES = {
    MSO_SHAPE.RECTANGLE: "rect", MSO_SHAPE.ROUNDED_RECTANGLE: "round-rect", MSO_SHAPE.DIAMOND: "diamond",
    MSO_SHAPE.OVAL: "ellipse", MSO_SHAPE.ISOSCELES_TRIANGLE: "triangle", MSO_SHAPE.STAR_5_POINT: "star",
    MSO_SHAPE.HEXAGON: "hexagon",
}


def open_presentation(path: Path):
    """Open a .pptx or .potx after checking that unpacking it cannot exhaust the machine."""
    try:
        with zipfile.ZipFile(path) as archive:
            infos = archive.infolist()
            if len(infos) > MAX_ENTRIES or sum(i.file_size for i in infos) > MAX_UNPACKED:
                raise DeckError("the presentation is too large to open")
            buffer = io.BytesIO()
            with zipfile.ZipFile(buffer, "w") as out:
                for info in infos:
                    data = archive.read(info.filename)
                    if info.filename == "[Content_Types].xml":  # python-pptx refuses the template content type
                        data = data.replace(b"presentationml.template.main+xml", b"presentationml.presentation.main+xml")
                    out.writestr(info.filename, data)
        buffer.seek(0)
        return Presentation(buffer)
    except DeckError:
        raise
    except Exception:  # noqa: BLE001 - whatever a broken file raises, the answer is the same
        raise DeckError("this is not a readable PowerPoint file") from None


def _clean(text: str) -> str:
    text = text.replace("\v", "\n").replace("\r", "")
    return "".join(c for c in text if ord(c) >= 32 or c in "\n\t")


class _Colours:
    """The colours a master's theme gives to names like ``accent1`` or ``tx1``."""

    def __init__(self, master) -> None:
        self.named: dict[str, str] = {}
        try:
            theme = etree.fromstring(master.part.part_related_by(RT.THEME).blob)
            for entry in theme.find(f".//{qn('a:clrScheme')}"):
                value = entry[0].get("lastClr") or entry[0].get("val")
                self.named[etree.QName(entry).localname] = "#" + value.lower()
            for name, target in master._element.find(qn("p:clrMap")).attrib.items():
                self.named.setdefault(name, self.named.get(target, ""))
        except Exception:  # noqa: BLE001 - a file without a usable theme keeps only its own colours
            pass

    def of(self, node) -> str | None:
        """The colour in a fill, line or text node, with its lighter/darker variation."""
        if node is None:
            return None
        rgb, scheme = node.find(qn("a:srgbClr")), node.find(qn("a:schemeClr"))
        found = rgb if rgb is not None else scheme
        if found is None:
            return None
        base = "#" + rgb.get("val").lower() if rgb is not None else self.named.get(scheme.get("val"), "")
        if len(base) != 7:
            return None
        channels = [int(base[i:i + 2], 16) for i in (1, 3, 5)]
        factor = found.find(qn("a:lumMod"))
        offset = found.find(qn("a:lumOff"))
        by = int(factor.get("val")) / 100000 if factor is not None else 1
        plus = int(offset.get("val")) / 100000 * 255 if offset is not None else 0
        return "#" + "".join(f"{max(0, min(255, round(c * by + plus))):02x}" for c in channels)


class _Reader:
    def __init__(self, deck_path: Path, width: int, height: int, work: Path):
        self.deck_path, self.work = deck_path, work
        self.sx, self.sy = 960 / width, 540 / height
        self.font = 960 * 12700 / width
        self.lost: Counter = Counter()
        self.colours = _Colours(None)

    def cut(self, text: str, limit: int = MAX_TEXT) -> str:
        text = _clean(text)
        if len(text) > limit:
            self.lost[f"text beyond {limit} characters"] += 1
        return text[:limit]

    def box(self, shape, transform) -> dict:
        left, top = shape.left, shape.top
        if left is None or top is None or shape.width is None or shape.height is None:
            return {"x": 48, "y": 120, "w": 864, "h": 360}
        ax, ay, bx, by = transform
        return {"x": round((ax + left * bx) * self.sx, 1), "y": round((ay + top * by) * self.sy, 1),
                "w": round(max(shape.width * bx, 0) * self.sx, 1), "h": round(max(shape.height * by, 0) * self.sy, 1)}

    def asset(self, blob: bytes, suffix: str, kind: str) -> str | None:
        target = self.work / f"m{uuid.uuid4().hex[:8]}{suffix}"
        target.write_bytes(blob)
        try:
            _sniff(target, kind)
        except DeckError:
            return None
        try:
            return add_asset(self.deck_path, str(target))
        except DeckError:  # damaged
            return None

    def text(self, frame, bullets: bool) -> dict:
        runs = [r for p in frame.paragraphs for r in p.runs]
        out = {"text": self.cut(frame.text)}
        if any(r.hyperlink.address for r in runs):
            self.lost["hyperlink (its text was kept)"] += 1
        first = runs[0].font if runs else None
        if first is not None and first.size is not None:
            out["size"] = round(max(1, min(first.size.pt * self.font, 400)), 1)
        if first is not None and first.bold:
            out["bold"] = True
        properties = first._element if first is not None else None
        colour = self.colours.of(properties.find(qn("a:solidFill"))) if properties is not None else None
        if colour:
            out["color"] = colour
        if bullets:
            out["bullets"] = True
        return out

    def media(self, shape, box: dict) -> dict | None:
        nv = shape._element.find(qn("p:nvPicPr"))
        props = None if nv is None else nv.find(qn("p:nvPr"))
        if props is None:
            return None
        for tag, kind in (("a:videoFile", "video"), ("a:audioFile", "audio")):
            node = props.find(qn(tag))
            if node is None:
                continue
            rel = shape.part.rels.get(node.get(qn("r:link")))
            if rel is None or rel.is_external:
                self.lost[f"linked {kind} (only embedded media can be taken over)"] += 1
                return {}
            suffix = Path(str(rel.target_part.partname)).suffix.lower()
            name = self.asset(rel.target_part.blob, suffix, kind)
            if name is None:
                self.lost[f"{kind} in an unsupported format"] += 1
                return {}
            return {"type": kind, "asset": name, **box}
        return None

    def shape(self, shape, transform, out: list) -> None:
        if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
            xfrm = shape._element.find(qn("p:grpSpPr")).find(qn("a:xfrm"))
            ax, ay, bx, by = transform
            if xfrm is not None and xfrm.find(qn("a:chOff")) is not None:
                off, ext = xfrm.find(qn("a:off")), xfrm.find(qn("a:ext"))
                child_off, child_ext = xfrm.find(qn("a:chOff")), xfrm.find(qn("a:chExt"))
                gx = int(ext.get("cx")) / max(int(child_ext.get("cx")), 1)
                gy = int(ext.get("cy")) / max(int(child_ext.get("cy")), 1)
                ax, ay = (ax + bx * (int(off.get("x")) - gx * int(child_off.get("x"))),
                          ay + by * (int(off.get("y")) - gy * int(child_off.get("y"))))
                bx, by = bx * gx, by * gy
            for child in shape.shapes:
                self.shape(child, (ax, ay, bx, by), out)
            return
        box = self.box(shape, transform)
        if getattr(shape, "rotation", 0):
            self.lost["rotation"] += 1
        media = self.media(shape, box)
        if media is not None:
            if media:
                out.append(media)
            return
        if getattr(shape, "has_table", False) and shape.has_table:
            rows = ["  |  ".join(c.text for c in row.cells) for row in shape.table.rows]
            out.append({"type": "text", "text": self.cut("\n".join(rows)), "size": 18, **box})
            self.lost["table layout (kept as plain text)"] += 1
        elif getattr(shape, "has_chart", False) and shape.has_chart:
            self.lost["chart"] += 1
        elif hasattr(shape, "image") and shape._element.tag == qn("p:pic"):
            try:
                blob, ext = shape.image.blob, shape.image.ext
            except Exception:  # noqa: BLE001 - a linked or damaged picture
                blob, ext = b"", ""
            name = self.asset(blob, f".{ext}", "image") if ext in ("png", "jpg", "jpeg") else None
            if name:
                if any(abs(getattr(shape, f"crop_{side}", 0) or 0) > 0.001 for side in ("left", "right", "top", "bottom")):
                    self.lost["crop of a picture (it shows whole)"] += 1
                out.append({"type": "image", "asset": name, **box})
            else:
                self.lost["picture that is not PNG or JPEG"] += 1
        elif shape.shape_type == MSO_SHAPE_TYPE.LINE:
            line = shape._element.spPr.find(qn("a:ln"))
            arrow = line is not None and line.find(qn("a:tailEnd")) is not None
            xfrm = shape._element.spPr.find(qn("a:xfrm"))
            if xfrm is not None and (xfrm.get("flipH") or xfrm.get("flipV")):
                self.lost["direction of a mirrored line"] += 1
            out.append({"type": "shape", "shape": "arrow" if arrow else "line", **box})
        elif shape.shape_type == MSO_SHAPE_TYPE.AUTO_SHAPE and shape.auto_shape_type in _SHAPES:
            item = {"type": "shape", "shape": _SHAPES[shape.auto_shape_type], **box}
            if shape.has_text_frame and shape.text_frame.text.strip():
                item.update(self.text(shape.text_frame, False))
                item.pop("bold", None)
            item["fill"] = self.fill(shape)
            out.append(item)
        elif shape.has_text_frame and shape.shape_type in (MSO_SHAPE_TYPE.TEXT_BOX, MSO_SHAPE_TYPE.PLACEHOLDER):
            if shape.text_frame.text.strip():
                body = shape.is_placeholder and shape.placeholder_format.type in (2, 7)
                out.append({"type": "text", **self.text(shape.text_frame, body), **box})
        elif shape.has_text_frame and shape.text_frame.text.strip():
            out.append({"type": "text", **self.text(shape.text_frame, False), **box})
            self.lost["shape outline (its text was kept)"] += 1
        else:
            stroke = self.freeform(shape, box)
            if stroke:
                out.append({"type": "drawing", "layers": [{"type": "stroke_group", "strokes": [stroke]}], **box})
            else:
                self.lost["special shape"] += 1

    def fill(self, shape) -> str:
        """The shape's own fill, else what its style takes from the theme; "none" when it is see-through."""
        properties = shape._element.spPr
        if properties.find(qn("a:noFill")) is not None:
            return "none"
        own = properties.find(qn("a:solidFill"))
        if own is not None:
            return self.colours.of(own) or "none"
        for name in ("a:gradFill", "a:pattFill", "a:blipFill"):
            if properties.find(qn(name)) is not None:
                self.lost["gradient, pattern or picture fill"] += 1
                stop = properties.find(f".//{qn('a:gs')}")
                return self.colours.of(stop) or "none"
        style = shape._element.find(qn("p:style"))
        reference = style.find(qn("a:fillRef")) if style is not None else None
        if reference is None or reference.get("idx") == "0":
            return "none"
        return self.colours.of(reference) or "none"

    def freeform(self, shape, box: dict) -> dict | None:
        """A freeform of straight segments (what a pen stroke is) as a Paint stroke."""
        geometry = shape._element.find(qn("p:spPr"))
        geometry = None if geometry is None else geometry.find(qn("a:custGeom"))
        if geometry is None:
            return None
        paths = geometry.findall(f"{qn('a:pathLst')}/{qn('a:path')}")
        if len(paths) != 1 or any(c.tag not in (qn("a:moveTo"), qn("a:lnTo"), qn("a:close")) for c in paths[0]):
            return None  # curves and multi-part outlines are not pen strokes
        points = [(int(p.get("x")), int(p.get("y"))) for p in paths[0].iter(qn("a:pt")) if p.get("x", "").isdigit()]
        if len(points) < 2:
            return None
        points = points[:5000]
        wide = max(int(paths[0].get("w") or 0), max(x for x, _ in points), 1)
        high = max(int(paths[0].get("h") or 0), max(y for _, y in points), 1)
        try:
            colour = "#" + str(shape.line.color.rgb).lower()
            width = round(shape.line.width.pt * self.font, 2) if shape.line.width else 2
        except (AttributeError, TypeError):
            colour, width = "#1c1f2a", 2
        return {"points": [[round(x / wide * box["w"], 2), round(y / high * box["h"], 2)] for x, y in points],
                "color": colour, "width": width}


def import_pptx(source: Path, deck_path: Path, title: str) -> tuple[dict, list[str]]:
    """Write a new deck to ``deck_path``. The source stays with the deck as its design template when it
    has the 16:9 format, so the export keeps the original look."""
    presentation = open_presentation(source)
    deck = new_deck(title[:200] or "Imported presentation")
    width, height = presentation.slide_width, presentation.slide_height
    with tempfile.TemporaryDirectory() as tmp:
        reader = _Reader(deck_path, width, height, Path(tmp))
        slides = list(presentation.slides)
        if len(slides) > MAX_SLIDES:
            reader.lost[f"slides after number {MAX_SLIDES}"] = len(slides) - MAX_SLIDES
        own = presentation.core_properties.author == "CorvinOS Slides"
        backgrounds = []
        for source_slide in slides[:MAX_SLIDES]:
            reader.colours = _Colours(source_slide.slide_layout.slide_master)
            painted = source_slide._element.find(f".//{qn('p:bgPr')}")
            backgrounds.append(reader.colours.of(painted.find(qn("a:solidFill"))) if painted is not None else None)
            if painted is not None and not own:
                reader.lost["background of a single slide"] += 1
            if source_slide._element.get("show") == "0":
                reader.lost["hidden slide (now visible)"] += 1
            if not own and source_slide._element.find(f"{qn('p:timing')}//{qn('p:animEffect')}") is not None:
                reader.lost["animation"] += 1
            elements: list[dict] = []
            heading = source_slide.shapes.title
            narration = None
            for shape in source_slide.shapes:
                if heading is not None and shape.shape_id == heading.shape_id:
                    continue
                if shape.name.startswith(f"{PLAYER_NAME} "):  # our own buttons; the export writes new ones
                    continue
                before = len(elements)
                reader.shape(shape, (0, 0, 1, 1), elements)
                if shape.name == "Narration" and len(elements) > before and elements[-1]["type"] == "audio":
                    narration = elements.pop()["asset"]
            if len(elements) > MAX_ELEMENTS:
                reader.lost["elements over the per-slide limit"] += len(elements) - MAX_ELEMENTS
            for element in elements[:MAX_ELEMENTS]:
                element.update(element_id=uuid.uuid4().hex[:8], added_by="user")
            notes = (source_slide.notes_slide.notes_text_frame.text
                     if source_slide.has_notes_slide and source_slide.notes_slide.notes_text_frame else "")
            if source_slide._element.find(qn("p:transition")) is not None:
                reader.lost["slide transition"] += 1
            deck["slides"].append({
                "slide_id": uuid.uuid4().hex[:8], "title": reader.cut(heading.text if heading is not None else "", 200),
                "notes": reader.cut(notes), "added_by": "user", "elements": elements[:MAX_ELEMENTS]})
            if narration:
                deck["slides"][-1]["narration"] = narration
    look = next((name for name, theme in THEMES.items() if backgrounds and set(backgrounds) == {theme["bg"]}), None)
    if own and look:  # a deck this program wrote: its design is one of ours
        deck["theme"] = look
    elif abs(width / height - 16 / 9) < 0.02:
        deck["template"] = add_asset(deck_path, str(source))
    else:
        reader.lost["original design (the file is not 16:9; positions were stretched)"] += 1
    save(deck_path, deck)
    report = [f"{n}× {what}" for what, n in sorted(reader.lost.items())]
    return deck, report
