"""Deck -> .pptx with native shapes, embedded video and embedded audio. Same deck, same bytes."""
from __future__ import annotations

import datetime as dt
import hashlib
import io
import os
import tempfile
import zipfile
from pathlib import Path

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
from pptx.opc.constants import RELATIONSHIP_TYPE as RT
from pptx.oxml.ns import qn
from pptx.util import Emu, Pt

from .deck import HEIGHT, WIDTH, DeckError, assets_dir, warnings

PX = 12700  # EMU per slide pixel
INK, AMBER = "#1c1f2a", "#e89b2c"
_PRESET = {
    "rect": MSO_SHAPE.RECTANGLE, "round-rect": MSO_SHAPE.ROUNDED_RECTANGLE, "diamond": MSO_SHAPE.DIAMOND,
    "ellipse": MSO_SHAPE.OVAL, "triangle": MSO_SHAPE.ISOSCELES_TRIANGLE, "star": MSO_SHAPE.STAR_5_POINT,
    "hexagon": MSO_SHAPE.HEXAGON,
}


def _emu(value: float) -> Emu:
    return Emu(int(round(value * PX)))


def _rgb(colour: str, default: str = INK) -> RGBColor:
    text = (colour or default).lstrip("#")
    if len(text) == 3:
        text = "".join(c * 2 for c in text)
    try:
        return RGBColor.from_string(text[:6].upper())
    except ValueError:
        return RGBColor.from_string(default.lstrip("#").upper())


def _write(frame, text: str, size: float, colour: str, bold: bool = False, bullets: bool = False) -> None:
    frame.word_wrap = True
    for index, line in enumerate(text.split("\n")):
        paragraph = frame.paragraphs[0] if index == 0 else frame.add_paragraph()
        run = paragraph.add_run()
        run.text = f"• {line}" if bullets and line else line
        run.font.size, run.font.bold = Pt(size), bold
        run.font.color.rgb = _rgb(colour)


def _line(shapes, shape: str, x1, y1, x2, y2, colour: str, width: float):
    line = shapes.add_connector(MSO_CONNECTOR.STRAIGHT, _emu(x1), _emu(y1), _emu(x2), _emu(y2))
    line.line.color.rgb, line.line.width = _rgb(colour), Pt(width)
    if shape == "arrow":
        xml = line.line._get_or_add_ln()
        xml.append(xml.makeelement(qn("a:tailEnd"), {"type": "triangle"}))
    return line


def _preset(shapes, shape: str, x, y, w, h, fill: str | None, colour: str, width: float):
    item = shapes.add_shape(_PRESET[shape], _emu(x), _emu(y), _emu(w), _emu(h))
    item.shadow.inherit = False
    if fill:
        item.fill.solid()
        item.fill.fore_color.rgb = _rgb(fill)
    else:
        item.fill.background()
    item.line.color.rgb, item.line.width = _rgb(colour), Pt(width)
    return item


def _dash_and_alpha(item, dash: str, opacity: float) -> None:
    if dash in ("dashed", "dotted"):
        ln = item.line._get_or_add_ln()
        element = ln.makeelement(qn("a:prstDash"), {"val": "dash" if dash == "dashed" else "sysDot"})
        fill = ln.find(qn("a:solidFill"))
        ln.insert(0 if fill is None else list(ln).index(fill) + 1, element)
    if opacity < 1:
        for colour in item._element.spPr.iter(qn("a:srgbClr")):
            colour.append(colour.makeelement(qn("a:alpha"), {"val": str(int(max(opacity, 0) * 100000))}))


def _drawing(slide, element: dict, assets: Path) -> None:
    """A Paint canvas as native shapes, scaled into the element's box."""
    points = []
    for layer in element["layers"]:
        if layer.get("type") == "stroke_group":
            points += [tuple(p) for s in layer.get("strokes", []) for p in s.get("points", [])]
        else:
            x, y = layer.get("x", 0), layer.get("y", 0)
            size = (layer.get("style") or {}).get("size", 20)
            w = layer.get("w") or max(len(line) for line in (layer.get("text") or " ").split("\n")) * size * 0.6
            h = layer.get("h") or size * 1.4 * len((layer.get("text") or " ").split("\n"))
            points += [(x, y), (x + w, y + h)]
    if not points:
        return
    left, top = min(p[0] for p in points), min(p[1] for p in points)
    span_x, span_y = max(p[0] for p in points) - left, max(p[1] for p in points) - top
    scale = min(element["w"] / max(span_x, 1), element["h"] / max(span_y, 1))

    def at(x, y):
        return element["x"] + (x - left) * scale, element["y"] + (y - top) * scale

    shapes = slide.shapes
    for layer in element["layers"]:
        layer_alpha = layer.get("opacity", 1)
        if layer.get("type") == "image":
            x, y = at(layer.get("x", 0), layer.get("y", 0))
            shapes.add_picture(str(assets / layer["asset"]), _emu(x), _emu(y),
                               _emu(layer.get("w", 0) * scale), _emu(layer.get("h", 0) * scale))
        elif layer.get("type") == "text":
            style = layer.get("style") or {}
            size = style.get("size", 20)
            x, y = at(layer.get("x", 0), layer.get("y", 0))
            width = max(len(line) for line in (layer.get("text") or " ").split("\n")) * size * 0.65 + 20
            box = shapes.add_textbox(_emu(x), _emu(y), _emu(width * scale), _emu(size * 1.4 * scale))
            _write(box.text_frame, layer.get("text", ""), max(size * scale, 1), style.get("color", INK),
                   bool(style.get("bold")))
        else:
            for stroke in layer.get("strokes", []):
                pts = [at(*p) for p in stroke.get("points", [])]
                if not pts:
                    continue
                kind, colour = stroke.get("shape"), stroke.get("color", INK)
                width = max(stroke.get("width", 2) * scale, 0.25)
                if kind in ("line", "arrow"):
                    item = _line(shapes, kind, *pts[0], *pts[-1], colour, width)
                elif kind in _PRESET:
                    (x1, y1), (x2, y2) = pts[0], pts[-1]
                    fill = (stroke.get("fill_color") or colour) if stroke.get("fill") else None
                    item = _preset(shapes, kind, min(x1, x2), min(y1, y2), abs(x2 - x1), abs(y2 - y1),
                                   fill, colour, width)
                else:  # pen, and the eraser, which is a white stroke on a white slide
                    if len(pts) == 1:
                        pts.append((pts[0][0] + 0.5, pts[0][1]))
                    builder = shapes.build_freeform(pts[0][0], pts[0][1], scale=PX)
                    builder.add_line_segments(pts[1:], close=False)
                    item = builder.convert_to_shape()
                    item.shadow.inherit = False
                    item.fill.background()
                    item.line.color.rgb, item.line.width = _rgb(colour), Pt(width)
                _dash_and_alpha(item, stroke.get("dash", "solid"), stroke.get("opacity", 1) * layer_alpha)


def _audio(shapes, path: Path, x, y, w, h) -> None:
    mime = "audio/wav" if path.suffix == ".wav" else "audio/mpeg"
    movie = shapes.add_movie(str(path), _emu(x), _emu(y), _emu(w), _emu(h), mime_type=mime)
    # python-pptx has no add_audio: turn the video reference into an audio reference.
    nv = movie._element.find(qn("p:nvPicPr")).find(qn("p:nvPr"))
    video = nv.find(qn("a:videoFile"))
    rid = video.get(qn("r:link"))
    nv.replace(video, video.makeelement(qn("a:audioFile"), {qn("r:link"): rid}))
    shapes.part.rels[rid]._reltype = RT.AUDIO


def _normalise(data: bytes) -> bytes:
    source, target = zipfile.ZipFile(io.BytesIO(data)), io.BytesIO()
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as out:
        for info in source.infolist():
            fixed = zipfile.ZipInfo(info.filename, (1980, 1, 1, 0, 0, 0))
            fixed.compress_type = zipfile.ZIP_DEFLATED
            out.writestr(fixed, source.read(info.filename))
    return target.getvalue()


def export(deck: dict, deck_path: Path, out: Path) -> dict:
    if out.suffix.lower() != ".pptx":
        raise DeckError("the output file must end in .pptx")
    if not deck["slides"]:
        raise DeckError("the deck has no slides")
    assets = assets_dir(deck_path)
    prs = Presentation()
    prs.slide_width, prs.slide_height = _emu(WIDTH), _emu(HEIGHT)
    fixed = dt.datetime(2000, 1, 1)
    props = prs.core_properties
    props.title, props.author, props.last_modified_by = deck["title"], "CorvinOS Slides", "CorvinOS Slides"
    props.created = props.modified = fixed
    for data in deck["slides"]:
        slide = prs.slides.add_slide(prs.slide_layouts[5])  # "Title Only": titles show in the outline view
        title = slide.shapes.title
        if data["title"]:
            title.left, title.top, title.width, title.height = _emu(48), _emu(24), _emu(864), _emu(72)
            _write(title.text_frame, data["title"], 32, INK, bold=True)
        else:
            title._element.getparent().remove(title._element)
        for element in data["elements"]:
            kind = element["type"]
            x, y, w, h = (element[k] for k in "xywh")
            for key in ("asset",):
                if key in element and not (assets / element[key]).is_file():
                    raise DeckError(f"media file of element {element['element_id']} is missing")
            if kind == "text":
                box = slide.shapes.add_textbox(_emu(x), _emu(y), _emu(w), _emu(h))
                _write(box.text_frame, element["text"], element.get("size", 24), element.get("color", INK),
                       element.get("bold", False), element.get("bullets", False))
            elif kind == "shape" and element["shape"] in ("line", "arrow"):
                _line(slide.shapes, element["shape"], x, y, x + w, y + h, element.get("color", INK), 2)
            elif kind == "shape":
                item = _preset(slide.shapes, element["shape"], x, y, w, h, element.get("fill", AMBER), INK, 1.5)
                if element.get("text"):
                    _write(item.text_frame, element["text"], element.get("size", 20), element.get("color", INK))
            elif kind == "image":
                slide.shapes.add_picture(str(assets / element["asset"]), _emu(x), _emu(y), _emu(w), _emu(h))
            elif kind == "video":
                video = assets / element["asset"]
                slide.shapes.add_movie(str(video), _emu(x), _emu(y), _emu(w), _emu(h),
                                       poster_frame_image=str(assets / element["poster"]) if element.get("poster") else None,
                                       mime_type="video/mp4")
            elif kind == "audio":
                _audio(slide.shapes, assets / element["asset"], x, y, w, h)
            else:
                _drawing(slide, element, assets)
        if data.get("narration"):
            audio = assets / data["narration"]
            if not audio.is_file():
                raise DeckError("a narration file is missing; attach it again")
            _audio(slide.shapes, audio, WIDTH - 72, HEIGHT - 72, 48, 48)
        if data["notes"]:
            slide.notes_slide.notes_text_frame.text = data["notes"]
    buffer = io.BytesIO()
    prs.save(buffer)
    payload = _normalise(buffer.getvalue())
    fd, tmp_out = tempfile.mkstemp(dir=out.resolve().parent, suffix=".tmp")
    os.fchmod(fd, 0o644)
    with os.fdopen(fd, "wb") as fh:
        fh.write(payload)
    os.replace(tmp_out, out)
    return {"path": str(out), "bytes": len(payload), "sha256": hashlib.sha256(payload).hexdigest(),
            "slides": len(deck["slides"]), "warnings": warnings(deck)}
