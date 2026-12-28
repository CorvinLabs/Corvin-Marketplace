"""Deck -> .pptx with native shapes, embedded video and audio. Same deck, same bytes.

The deck's theme sets background, text colour and font. A deck with a design template (a company .pptx or
.potx) takes all of that from the template instead; only what the person set explicitly is written.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import io
import os
import tempfile
import zipfile
from pathlib import Path

from PIL import Image, ImageDraw
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
from pptx.enum.text import PP_ALIGN
from pptx.opc.constants import RELATIONSHIP_TYPE as RT
from pptx.oxml.ns import qn
from pptx.util import Emu, Pt

from .deck import (HEIGHT, PLAYER_BUTTON, PLAYER_GAP, PLAYER_ICON, PLAYER_MARGIN, PLAYER_NAME, PLAYER_WIDTH,
                   THEMES, WIDTH, DeckError, assets_dir, warnings)
from .importer import open_presentation
from .timing import apply_timing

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


def _write(frame, text: str, size: float | None, colour: str | None, bold: bool = False, bullets: bool = False,
           font: str | None = None) -> None:
    """``None`` for size, colour or font means: inherit from the design."""
    frame.word_wrap = True
    for index, line in enumerate(text.split("\n")):
        paragraph = frame.paragraphs[0] if index == 0 else frame.add_paragraph()
        run = paragraph.add_run()
        run.text = f"• {line}" if bullets and line else line
        if size:
            run.font.size = Pt(size)
        if bold:
            run.font.bold = True
        if colour:
            run.font.color.rgb = _rgb(colour)
        if font:
            run.font.name = font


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


def _drawing(slide, element: dict, assets: Path, dark: bool) -> None:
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
    if dark:  # Paint draws on white with dark ink: keep that sheet under the drawing
        _preset(shapes, "rect", element["x"] - 8, element["y"] - 8, span_x * scale + 16, span_y * scale + 16,
                "#ffffff", "#ffffff", 0.25)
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
                else:  # pen, and the eraser, which is a white stroke on white
                    if len(pts) == 1:
                        pts.append((pts[0][0] + 0.5, pts[0][1]))
                    builder = shapes.build_freeform(pts[0][0], pts[0][1], scale=PX)
                    builder.add_line_segments(pts[1:], close=False)
                    item = builder.convert_to_shape()
                    item.shadow.inherit = False
                    item.fill.background()
                    item.line.color.rgb, item.line.width = _rgb(colour), Pt(width)
                _dash_and_alpha(item, stroke.get("dash", "solid"), stroke.get("opacity", 1) * layer_alpha)


def _speaker_icon() -> io.BytesIO:
    """What the audio looks like on the slide: a loudspeaker on amber, readable on every theme. Opaque,
    because LibreOffice paints transparent parts of a media poster dark grey."""
    image = Image.new("RGB", (256, 256), (232, 155, 44))
    draw = ImageDraw.Draw(image)
    white = (255, 255, 255)
    draw.polygon([(56, 100), (90, 100), (134, 60), (134, 196), (90, 156), (56, 156)], fill=white)
    for radius in (34, 62):
        draw.arc((134 - radius, 128 - radius, 134 + radius, 128 + radius), -48, 48, fill=white, width=14)
    out = io.BytesIO()
    image.save(out, "PNG")
    out.seek(0)
    return out


def _audio(shapes, path: Path, x, y, w, h, name: str = "Audio") -> int:
    mime = "audio/wav" if path.suffix == ".wav" else "audio/mpeg"
    movie = shapes.add_movie(str(path), _emu(x), _emu(y), _emu(w), _emu(h), poster_frame_image=_speaker_icon(),
                             mime_type=mime)
    movie._element.find(qn("p:nvPicPr")).find(qn("p:cNvPr")).set("name", name)  # not the hash file name
    # python-pptx has no add_audio: turn the video reference into an audio reference.
    nv = movie._element.find(qn("p:nvPicPr")).find(qn("p:nvPr"))
    video = nv.find(qn("a:videoFile"))
    if video is not None:
        rid = video.get(qn("r:link"))
        nv.replace(video, video.makeelement(qn("a:audioFile"), {qn("r:link"): rid}))
        rel = shapes.part.rels[rid]
        rel._reltype = RT.AUDIO
        rel.__dict__.pop("reltype", None)  # python-pptx caches it; without this the file still says "video"
    return movie.shape_id


def _buttons(shapes, audio_id: int, x: float, y: float) -> list[tuple[int, str, int]]:
    """Play, pause and stop beside the speaker: ordinary shapes that trigger the audio on click."""
    controls = []
    for index, (action, label) in enumerate((("play", "►"), ("pause", "II"), ("stop", "■"))):
        button = _preset(shapes, "round-rect", x + index * (PLAYER_BUTTON + PLAYER_GAP), y, PLAYER_BUTTON,
                         PLAYER_BUTTON, "#1c1f2a", AMBER, 1.5)
        button.name = f"{PLAYER_NAME} {action}"
        frame = button.text_frame
        frame.margin_left = frame.margin_right = frame.margin_top = frame.margin_bottom = 0
        _write(frame, label, 16, "#ffffff", True)
        frame.paragraphs[0].alignment = PP_ALIGN.CENTER
        controls.append((button.shape_id, action, audio_id))
    return controls


def _from_template(path: Path):
    """The template's design without its slides, at the deck's 16:9 size."""
    prs = open_presentation(path)
    if abs(prs.slide_width / prs.slide_height - WIDTH / HEIGHT) > 0.02:
        raise DeckError("the design template must have the 16:9 format")
    ids = prs.slides._sldIdLst
    for slide_id in list(ids):
        prs.part.drop_rel(slide_id.get(qn("r:id")))
        ids.remove(slide_id)
    prs.slide_width, prs.slide_height = _emu(WIDTH), _emu(HEIGHT)
    return prs


def _layout(prs):
    """The template's "title only" layout, else any with a title, else its last one."""
    def types(layout):
        return [p.placeholder_format.type for p in layout.placeholders]

    for layout in prs.slide_layouts:
        if layout.name == "Title Only":
            return layout
    titled = [layout for layout in prs.slide_layouts if 1 in types(layout) or 3 in types(layout)]
    return min(titled, key=lambda la: len(types(la))) if titled else prs.slide_layouts[len(prs.slide_layouts) - 1]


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

    def asset(name: str) -> Path:
        path = assets / name
        if not path.is_file():
            raise DeckError("a media file of this deck is missing; add it again")
        return path

    template = deck.get("template")
    theme = THEMES[deck.get("theme", "light")]
    ink = None if template else theme["ink"]
    font = None if template else theme["font"]
    if template:
        prs = _from_template(asset(template))
        layout = _layout(prs)
    else:
        prs = Presentation()
        prs.slide_width, prs.slide_height = _emu(WIDTH), _emu(HEIGHT)
        layout = prs.slide_layouts[5]  # "Title Only": titles show in the outline view
    fixed = dt.datetime(2000, 1, 1)
    props = prs.core_properties
    props.title, props.author, props.last_modified_by = deck["title"], "CorvinOS Slides", "CorvinOS Slides"
    props.created = props.modified = fixed

    for data in deck["slides"]:
        slide = prs.slides.add_slide(layout)
        title = slide.shapes.title
        for placeholder in list(slide.placeholders):
            if title is None or placeholder.shape_id != title.shape_id:
                placeholder._element.getparent().remove(placeholder._element)
        if not template:
            slide.background.fill.solid()
            slide.background.fill.fore_color.rgb = _rgb(theme["bg"])
        if title is not None and data["title"]:
            if not template:
                title.left, title.top, title.width, title.height = _emu(48), _emu(24), _emu(864), _emu(72)
                _write(title.text_frame, data["title"], 32, ink, True, font=font)
            else:
                title.text_frame.text = data["title"]
        elif title is not None:
            title._element.getparent().remove(title._element)
        elif data["title"]:
            box = slide.shapes.add_textbox(_emu(48), _emu(24), _emu(864), _emu(72))
            _write(box.text_frame, data["title"], 32, ink, True, font=font)
        media: list[tuple[int, str, bool]] = []
        controls: list[tuple[int, str, int]] = []
        for element in data["elements"]:
            kind = element["type"]
            x, y, w, h = (element[k] for k in "xywh")
            if kind == "text":
                box = slide.shapes.add_textbox(_emu(x), _emu(y), _emu(w), _emu(h))
                _write(box.text_frame, element["text"], element.get("size", 24), element.get("color", ink),
                       element.get("bold", False), element.get("bullets", False), font)
            elif kind == "shape" and element["shape"] in ("line", "arrow"):
                _line(slide.shapes, element["shape"], x, y, x + w, y + h, element.get("color", theme["ink"]), 2)
            elif kind == "shape":
                item = _preset(slide.shapes, element["shape"], x, y, w, h, element.get("fill", theme["accent"]),
                               theme["ink"], 1.5)
                if element.get("text"):
                    _write(item.text_frame, element["text"], element.get("size", 20), element.get("color", INK),
                           font=font)
            elif kind == "image":
                slide.shapes.add_picture(str(asset(element["asset"])), _emu(x), _emu(y), _emu(w), _emu(h))
            elif kind == "video":
                movie = slide.shapes.add_movie(
                    str(asset(element["asset"])), _emu(x), _emu(y), _emu(w), _emu(h),
                    poster_frame_image=str(asset(element["poster"])) if element.get("poster") else None,
                    mime_type="video/mp4")
                media.append((movie.shape_id, "video", False))
            elif kind == "audio":
                audio_id = _audio(slide.shapes, asset(element["asset"]), x, y, w, h)
                media.append((audio_id, "audio", False))
                # beside the speaker, or before it when there is no room to the right
                left = x + w + PLAYER_GAP if x + w + PLAYER_WIDTH + PLAYER_GAP <= WIDTH else x - PLAYER_WIDTH - PLAYER_GAP
                controls += _buttons(slide.shapes, audio_id, left, y + (h - PLAYER_BUTTON) / 2)
            else:
                for layer in element["layers"]:
                    if layer.get("type") == "image":
                        asset(layer["asset"])
                _drawing(slide, element, assets, dark=not template and deck.get("theme") == "dark")
        if data.get("narration"):  # spoken notes start by themselves when the slide appears
            left, top = WIDTH - PLAYER_MARGIN - PLAYER_WIDTH, HEIGHT - PLAYER_MARGIN - PLAYER_ICON
            narration = _audio(slide.shapes, asset(data["narration"]), left - PLAYER_GAP - PLAYER_ICON, top,
                               PLAYER_ICON, PLAYER_ICON, "Narration")
            media.append((narration, "audio", True))
            controls += _buttons(slide.shapes, narration, left, top + (PLAYER_ICON - PLAYER_BUTTON) / 2)
        apply_timing(slide, media, controls)
        if data["notes"]:
            slide.notes_slide.notes_text_frame.text = data["notes"]
    buffer = io.BytesIO()
    prs.save(buffer)
    payload = _normalise(buffer.getvalue())
    fd, tmp_out = tempfile.mkstemp(dir=out.resolve().parent, suffix=".tmp")
    with os.fdopen(fd, "wb") as fh:
        fh.write(payload)
    os.chmod(tmp_out, 0o644)
    os.replace(tmp_out, out)
    return {"path": str(out), "bytes": len(payload), "sha256": hashlib.sha256(payload).hexdigest(),
            "slides": len(deck["slides"]), "warnings": warnings(deck)}
