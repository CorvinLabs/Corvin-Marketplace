"""Explain with a picture (Corvin-Knowledge CONCEPT-0151, T-0650): one canvas spec in, one PNG out.

The PNG-only MVP of the cross-surface explanatory-graphic tool: the CorvinTV canvas template (``canvas.py``, ADR-2249)
validates the spec - closed vocabulary, every error at once - and the slide renderer (``web_renderer.py``: JavaScript
off, every request aborted, bundled fonts) photographs the settled end state, exactly as the style previews do. The
caller (the ``explain-visual`` MCP server CorvinOS seeds, or anything else) gets a file in ``out_dir``; delivering it is
the surface's job (console artifact, IDE media, bridge attachment). No animation in this stage.

Fails soft: no browser on the host -> no PNG and a reason, never an exception for render problems.
"""
from __future__ import annotations

import asyncio
import re
import time
from pathlib import Path
from typing import Any, Dict, Optional

try:
    from .canvas import CanvasError, validate_canvas
    from .web_renderer import WebRenderError, WebSlideRenderer
    from .web_templates import WebSceneError
except ImportError:  # standalone script use (the MCP server puts src/ on sys.path)
    from canvas import CanvasError, validate_canvas  # type: ignore
    from web_renderer import WebRenderError, WebSlideRenderer  # type: ignore
    from web_templates import WebSceneError  # type: ignore

RENDER_TIMEOUT_S = 45.0
THEMES = ("light", "dark")
MAX_PNG_BYTES = 8 * 1024 * 1024


def _slug(title: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", (title or "").lower()).strip("-")[:40] or "explanation"
    return f"{s}-{time.strftime('%Y%m%d-%H%M%S')}"


def check(spec: Any) -> Optional[list]:
    """None when ``spec`` is a valid canvas scene, else the list of every error."""
    try:
        validate_canvas(spec)
        return None
    except CanvasError as e:
        return list(e.errors)


async def render(spec: Dict[str, Any], out_dir: Path, *, theme: str = "light", name: Optional[str] = None) -> Dict[str, Any]:
    """Render ``spec`` (a canvas scene: title, elements, ...) to ``out_dir/<slug>.png``.

    Returns ``{"ok": True, "path": str, "bytes": int}`` or ``{"ok": False, "errors": [...]}`` (invalid spec - nothing is
    written) or ``{"ok": False, "unavailable": reason}`` (the host cannot render)."""
    errs = check(spec)
    if errs:
        return {"ok": False, "errors": errs}
    if theme not in THEMES:
        return {"ok": False, "errors": [f"theme must be one of {', '.join(THEMES)}"]}
    out_dir = Path(out_dir)
    try:
        async with WebSlideRenderer() as r:
            png = await r.render_still("canvas", spec, theme=theme, timeout_s=RENDER_TIMEOUT_S)
    except WebSceneError as e:            # the template refused the data after validation (layout it cannot place)
        return {"ok": False, "errors": [str(e)]}
    except (WebRenderError, asyncio.TimeoutError, OSError) as e:
        return {"ok": False, "unavailable": f"the picture could not be rendered on this host ({type(e).__name__}: {e})"[:300]}
    if not png.startswith(b"\x89PNG") or len(png) > MAX_PNG_BYTES:
        return {"ok": False, "unavailable": "the renderer returned no usable PNG"}
    out_dir.mkdir(parents=True, exist_ok=True)
    base = re.sub(r"[^A-Za-z0-9_-]+", "-", name)[:60] if name else _slug(str(spec.get("title") or ""))
    path = out_dir / f"{base}.png"
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_bytes(png)
    tmp.replace(path)
    return {"ok": True, "path": str(path), "bytes": len(png)}
