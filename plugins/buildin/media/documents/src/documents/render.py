"""Paint layers to PNG, so a drawing in a document needs no browser (same 960x600 sheet as Paint)."""
from __future__ import annotations

import io
import math
from pathlib import Path

WIDTH, HEIGHT = 960, 600
SCALE = 2
MAX_POINTS = 5000  # per stroke, as in Paint
_FONTS = {
    (False, False): ("DejaVuSans.ttf", "arial.ttf", "Helvetica.ttc"),
    (True, False): ("DejaVuSans-Bold.ttf", "arialbd.ttf", "Helvetica.ttc"),
    (False, True): ("DejaVuSans-Oblique.ttf", "ariali.ttf", "Helvetica.ttc"),
    (True, True): ("DejaVuSans-BoldOblique.ttf", "arialbi.ttf", "Helvetica.ttc"),
}


def _colour(value, opacity: float = 1.0, default=(36, 41, 47)):
    from PIL import ImageColor

    try:
        rgb = ImageColor.getrgb(str(value))[:3]
    except ValueError:
        rgb = default
    return (*rgb, int(255 * max(0.0, min(1.0, opacity))))


def _outline(shape: str, x0, y0, x1, y1) -> list[tuple[float, float]]:
    x, y, w, h = min(x0, x1), min(y0, y1), abs(x1 - x0), abs(y1 - y0)
    cx, cy = x + w / 2, y + h / 2
    if shape == "rect":
        return [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]
    if shape == "round-rect":
        r = min(w, h) * 0.2
        corners = ((x + w - r, y + r, -90), (x + w - r, y + h - r, 0), (x + r, y + h - r, 90), (x + r, y + r, 180))
        return [(px + r * math.cos(math.radians(a + t)), py + r * math.sin(math.radians(a + t)))
                for px, py, a in corners for t in range(0, 91, 10)]
    if shape == "diamond":
        return [(cx, y), (x + w, cy), (cx, y + h), (x, cy)]
    if shape == "ellipse":
        return [(cx + w / 2 * math.cos(math.radians(a)), cy + h / 2 * math.sin(math.radians(a)))
                for a in range(0, 360, 4)]
    if shape == "triangle":
        return [(cx, y), (x + w, y + h), (x, y + h)]
    if shape == "hexagon":
        return [(x + w * 0.25, y), (x + w * 0.75, y), (x + w, cy), (x + w * 0.75, y + h), (x + w * 0.25, y + h),
                (x, cy)]
    if shape == "star":
        return [(cx + (w / 2 if i % 2 == 0 else w / 4.6) * math.cos(math.radians(-90 + i * 36)),
                 cy + (h / 2 if i % 2 == 0 else h / 4.6) * math.sin(math.radians(-90 + i * 36))) for i in range(10)]
    raise ValueError("unknown shape")


def _dashes(points, dash: str, width: float):
    """The visible pieces of a polyline for a dashed or dotted stroke."""
    if dash == "solid":
        yield points
        return
    on, off = (width * 3, width * 2) if dash == "dashed" else (0.1, width * 2)
    drawing, left, piece = True, on, [points[0]]
    for (ax, ay), (bx, by) in zip(points, points[1:]):
        length, done = math.hypot(bx - ax, by - ay), 0.0
        while length - done > left:
            done += left
            at = (ax + (bx - ax) * done / length, ay + (by - ay) * done / length)
            if drawing:
                yield piece + [at]
                piece = []
            else:
                piece = [at]
            drawing = not drawing
            left = on if drawing else off
        left -= length - done
        if drawing:
            piece.append((bx, by))
    if drawing and len(piece) > 1:
        yield piece


def _bound(value, low: float = -WIDTH, high: float = 2 * WIDTH) -> float:
    """A coordinate or size kept near the sheet: a huge one would make a dashed line loop without end."""
    value = float(value)
    if not math.isfinite(value):
        raise ValueError("not a finite number")
    return max(low, min(high, value))


def _stroke(draw, stroke: dict, alpha: float) -> None:
    if len(stroke["points"]) > MAX_POINTS:
        raise ValueError("too many points")
    pts = [(_bound(p[0]) * SCALE, _bound(p[1]) * SCALE) for p in stroke["points"]]
    if not pts:
        return
    shape = stroke.get("shape")
    opacity = float(stroke.get("opacity", 1)) * alpha
    colour = _colour(stroke.get("color", "#24292f"), opacity)
    width = _bound(stroke.get("width", 2), 0.5, 200) * SCALE
    dash = stroke.get("dash", "solid")
    closed = shape not in (None, "line", "arrow")
    if shape:
        (x0, y0), (x1, y1) = pts[0], pts[-1]
        pts = _outline(shape, x0, y0, x1, y1) if closed else [(x0, y0), (x1, y1)]
    fill = _colour(stroke.get("fill_color") or stroke.get("color", "#24292f"), opacity) if stroke.get("fill") else None
    if fill and len(pts) > 2:
        draw.polygon(pts, fill=fill)
    if closed:
        pts = pts + pts[:2]
    if len(pts) == 1:
        x, y = pts[0]
        draw.ellipse((x - width / 2, y - width / 2, x + width / 2, y + width / 2), fill=colour)
        return
    for piece in _dashes(pts, dash, width):
        draw.line(piece, fill=colour, width=int(round(width)), joint="curve")
        for x, y in (piece[0], piece[-1]):
            draw.ellipse((x - width / 2, y - width / 2, x + width / 2, y + width / 2), fill=colour)
    if shape == "arrow":
        (x0, y0), (x1, y1) = pts[0], pts[-1]
        angle = math.atan2(y1 - y0, x1 - x0)
        head = max(10 * SCALE, width * 3.5)
        draw.polygon([(x1 + width * math.cos(angle), y1 + width * math.sin(angle))] + [
            (x1 - head * math.cos(angle + side), y1 - head * math.sin(angle + side)) for side in (0.45, -0.45)],
            fill=colour)


def _font(size: float, bold: bool, italic: bool):
    from PIL import ImageFont

    for name in _FONTS[(bold, italic)]:
        try:
            return ImageFont.truetype(name, max(int(size), 1))
        except OSError:
            continue
    return ImageFont.load_default(size=max(int(size), 1))


def _text(draw, layer: dict, alpha: float) -> None:
    style = layer.get("style") or {}
    size = _bound(style.get("size", 20), 1, 300) * SCALE
    font = _font(size, bool(style.get("bold")), bool(style.get("italic")))
    lines = str(layer.get("text", "")).split("\n")
    widths = [draw.textlength(line, font=font) for line in lines]
    block = max(widths, default=0)
    x, y = _bound(layer.get("x", 0)) * SCALE, _bound(layer.get("y", 0)) * SCALE
    colour = _colour(style.get("color", "#24292f"), alpha)
    for number, (line, width) in enumerate(zip(lines, widths)):
        shift = {"center": (block - width) / 2, "right": block - width}.get(style.get("align", "left"), 0)
        draw.text((x + shift, y + number * size * 1.25), line, font=font, fill=colour)


def render_png(layers: list, assets: Path, crop: bool = True) -> bytes:
    """The drawing on white, cropped to what was drawn."""
    from PIL import Image, ImageChops, ImageDraw

    size = (WIDTH * SCALE, HEIGHT * SCALE)
    sheet = Image.new("RGBA", size, (255, 255, 255, 255))
    for layer in layers:
        alpha = float(layer.get("opacity", 1))
        part = Image.new("RGBA", size, (255, 255, 255, 0))
        draw = ImageDraw.Draw(part)
        kind = layer.get("type")
        if kind == "stroke_group":
            for stroke in layer.get("strokes", []):
                # Each stroke is composited on its own, so a translucent one shows what lies under it.
                single = Image.new("RGBA", size, (255, 255, 255, 0))
                _stroke(ImageDraw.Draw(single), stroke, alpha)
                part.alpha_composite(single)
        elif kind == "text":
            _text(draw, layer, alpha)
        elif kind == "image":
            with Image.open(assets / layer["asset"]) as source:
                picture = source.convert("RGBA")
            w = int(float(layer.get("w") or picture.width) * SCALE)
            h = int(float(layer.get("h") or picture.height) * SCALE)
            if not (0 < w <= size[0] * 4 and 0 < h <= size[1] * 4):
                raise ValueError("picture size out of range")
            picture = picture.resize((w, h))
            if alpha < 1:
                picture.putalpha(picture.getchannel("A").point(lambda a: int(a * alpha)))
            part.paste(picture, (int(_bound(layer.get("x", 0)) * SCALE), int(_bound(layer.get("y", 0)) * SCALE)),
                       picture)
        sheet.alpha_composite(part)
    result = sheet.convert("RGB")
    if crop:
        box = ImageChops.difference(result, Image.new("RGB", size, (255, 255, 255))).getbbox()
        if box:
            pad = 12 * SCALE
            result = result.crop((max(box[0] - pad, 0), max(box[1] - pad, 0),
                                  min(box[2] + pad, size[0]), min(box[3] + pad, size[1])))
    out = io.BytesIO()
    result.save(out, "PNG")
    return out.getvalue()
