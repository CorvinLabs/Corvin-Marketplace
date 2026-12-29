"""Charts and ranges as PNG pictures, for the panel and for Documents, Slides and Paint."""
from __future__ import annotations

import io
import math

from . import formulas as fx
from . import model

PALETTE = ("#b86e0f", "#1f4e79", "#2e7d32", "#8e3b8e", "#c0392b", "#00838f", "#6d4c41", "#546e7a", "#9e9d24",
           "#5c6bc0")
INK, GRID = "#1c1f2a", "#d6d8de"
_FONTS = {False: ("DejaVuSans.ttf", "arial.ttf", "Helvetica.ttc"),
          True: ("DejaVuSans-Bold.ttf", "arialbd.ttf", "Helvetica.ttc")}


def _font(size: int, bold: bool = False):
    from PIL import ImageFont

    for name in _FONTS[bold]:
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size=size)


def series(workbook: dict, chart_id: str) -> tuple[dict, list[str], list[tuple[str, list[float]]]]:
    """``(chart, labels, [(name, values)])`` from the chart's range: header row on top, labels on the left."""
    sheet, chart = model.find_chart(workbook, chart_id)
    values = model.calculate(workbook)[sheet["sheet_id"]]
    r1, c1, r2, c2 = model.parse_area(chart["range"])
    labels = [model.display(values.get(fx.cell_name(r, c1)), sheet["cells"].get(fx.cell_name(r, c1), {}).get("style"))
              for r in range(r1 + 1, r2 + 1)]
    out = []
    for c in range(c1 + 1, c2 + 1):
        name = model.display(values.get(fx.cell_name(r1, c)), None) or fx.column_name(c)
        numbers = []
        for r in range(r1 + 1, r2 + 1):
            v = values.get(fx.cell_name(r, c))
            numbers.append(float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else 0.0)
        out.append((name, numbers))
    return chart, labels, out


def _nice(low: float, high: float) -> tuple[float, float, float]:
    span = (high - low) or 1.0
    step = 10 ** math.floor(math.log10(span / 5))
    for factor in (1, 2, 5, 10):
        if span / (step * factor) <= 6:
            step *= factor
            break
    return math.floor(low / step) * step, math.ceil(high / step) * step, step


def _clip(draw, text: str, font, width: int) -> str:
    if draw.textlength(text, font=font) <= width:
        return text
    while text and draw.textlength(text + "…", font=font) > width:
        text = text[:-1]
    return text + "…"


def chart_png(workbook: dict, chart_id: str, width: int = 1200, height: int = 720) -> bytes:
    from PIL import Image, ImageDraw

    chart, labels, data = series(workbook, chart_id)
    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image)
    title_font, font = _font(34, True), _font(22)
    top = 30
    if chart["title"]:
        draw.text((width / 2, top), _clip(draw, chart["title"], title_font, width - 60), INK, title_font, anchor="ma")
        top += 60
    if chart["type"] == "pie":
        values = [max(v, 0.0) for v in data[0][1]]
        total = sum(values) or 1.0
        radius = min(height - top - 40, width // 2 - 40) // 2
        cx, cy = 60 + radius, top + 20 + radius
        angle = -90.0
        for i, value in enumerate(values):
            sweep = value / total * 360
            if sweep > 0:
                draw.pieslice((cx - radius, cy - radius, cx + radius, cy + radius), angle, angle + sweep,
                              fill=PALETTE[i % len(PALETTE)], outline="white")
            angle += sweep
        x = cx + radius + 60
        for i, (label, value) in enumerate(zip(labels, values)):
            y = top + 30 + i * 34
            if y > height - 40:
                break
            draw.rectangle((x, y + 4, x + 20, y + 24), fill=PALETTE[i % len(PALETTE)])
            draw.text((x + 32, y), _clip(draw, f"{label}  {value / total:.0%}", font, width - x - 60), INK, font)
    else:
        every = [v for _, numbers in data for v in numbers]
        low, high, step = _nice(min(every + [0.0]), max(every + [0.0]))
        if high == low:
            high = low + 1
        left, bottom, right = 110, height - 110, width - 30

        def y_of(value: float) -> float:
            return bottom - (value - low) / (high - low) * (bottom - top - 10)

        ticks = int(round((high - low) / step))
        for i in range(ticks + 1):
            value = low + i * step
            y = y_of(value)
            draw.line((left, y, right, y), fill=GRID, width=1)
            draw.text((left - 12, y), f"{value:,.10g}", INK, font, anchor="rm")
        draw.line((left, y_of(0), right, y_of(0)), fill=INK, width=2)
        slot = (right - left) / max(len(labels), 1)
        stride = max(1, int(90 // max(slot, 1)) + 1)
        for i, label in enumerate(labels):
            if i % stride == 0:
                draw.text((left + slot * (i + 0.5), bottom + 12), _clip(draw, label, font, int(slot * stride) - 8),
                          INK, font, anchor="ma")
        if chart["type"] == "bar":
            bar = slot * 0.8 / max(len(data), 1)
            for s, (_, numbers) in enumerate(data):
                for i, value in enumerate(numbers):
                    x = left + slot * i + slot * 0.1 + bar * s
                    y0, y1 = sorted((y_of(0), y_of(value)))
                    if value:
                        draw.rectangle((x, y0, x + max(bar - 2, 1), y1), fill=PALETTE[s % len(PALETTE)])
        else:
            for s, (_, numbers) in enumerate(data):
                points = [(left + slot * (i + 0.5), y_of(v)) for i, v in enumerate(numbers)]
                if len(points) > 1:
                    draw.line(points, fill=PALETTE[s % len(PALETTE)], width=4, joint="curve")
                for x, y in points:
                    draw.ellipse((x - 5, y - 5, x + 5, y + 5), fill=PALETTE[s % len(PALETTE)])
        x = left
        for s, (name, _) in enumerate(data):
            draw.rectangle((x, height - 46, x + 20, height - 26), fill=PALETTE[s % len(PALETTE)])
            text = _clip(draw, name, font, 220)
            draw.text((x + 30, height - 50), text, INK, font)
            x += 60 + draw.textlength(text, font=font)
    out = io.BytesIO()
    image.save(out, "PNG")
    return out.getvalue()


def table_png(rows: list[list[str]], header: bool = True) -> bytes:
    """A range as a picture of a table."""
    from PIL import Image, ImageDraw

    if not rows or not rows[0]:
        raise model.WorkbookError("the range is empty")
    rows = [row[:12] for row in rows[:60]]
    font, bold = _font(24), _font(24, True)
    probe = ImageDraw.Draw(Image.new("RGB", (1, 1)))
    widths = [min(420, int(max(probe.textlength(r[c], font=bold if header and i == 0 else font)
                                for i, r in enumerate(rows))) + 32) for c in range(len(rows[0]))]
    line = 44
    image = Image.new("RGB", (sum(widths) + 2, line * len(rows) + 2), "white")
    draw = ImageDraw.Draw(image)
    y = 1
    for i, row in enumerate(rows):
        x = 1
        if header and i == 0:
            draw.rectangle((1, y, sum(widths), y + line), fill="#f4e8d4")
        for c, value in enumerate(row):
            face = bold if header and i == 0 else font
            draw.rectangle((x, y, x + widths[c], y + line), outline=GRID)
            draw.text((x + 14, y + line / 2), _clip(draw, value, face, widths[c] - 24), INK, face, anchor="lm")
            x += widths[c]
        y += line
    out = io.BytesIO()
    image.save(out, "PNG")
    return out.getvalue()
