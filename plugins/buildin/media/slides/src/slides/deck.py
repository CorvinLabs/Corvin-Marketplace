"""The deck model: a versioned JSON document that the user and the agent edit through ops (NOTE-0037).

Coordinates are slide pixels on a 960x540 slide; one pixel is one point (12700 EMU) in the export.
"""
from __future__ import annotations

import contextlib
import copy
import hashlib
import json
import math
import os
import shutil
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Iterator

WIDTH, HEIGHT = 960, 540
MAX_SLIDES, MAX_ELEMENTS, MAX_TEXT = 200, 200, 5000
MAX_HISTORY = 50
MAX_ASSET_BYTES, MAX_DECK_ASSET_BYTES = 100 * 1024 * 1024, 500 * 1024 * 1024
ACTORS = ("user", "agent")
SHAPES = ("rect", "round-rect", "diamond", "ellipse", "triangle", "star", "hexagon", "line", "arrow")
KINDS = ("text", "shape", "image", "video", "audio", "drawing")
MEDIA = ("image", "video", "audio", "drawing")
_FIELDS = {"text", "size", "bold", "bullets", "color", "fill", "shape", "x", "y", "w", "h"}
# The spoken notes: one speaker symbol bottom right that starts and stops them.
PLAYER_W, PLAYER_H = 48, 48
PLAYER_X, PLAYER_Y = WIDTH - 16 - PLAYER_W, HEIGHT - 36 - PLAYER_H
PLAYER_NAME = "Player"  # name prefix of the separate buttons 1.2.0 wrote; an import drops them
THEMES = {
    "light": {"bg": "#ffffff", "ink": "#1c1f2a", "accent": "#e89b2c", "font": "Calibri"},
    "dark": {"bg": "#14182a", "ink": "#f4f5f8", "accent": "#e89b2c", "font": "Calibri"},
    "paper": {"bg": "#f7f1e3", "ink": "#2b2a27", "accent": "#b4552d", "font": "Georgia"},
}


class DeckError(ValueError):
    """An op or a deck breaks a rule; the message names the field."""


def new_deck(title: str) -> dict:
    return {"deck_id": uuid.uuid4().hex[:12], "title": _text(title, "title"), "version": 0, "slides": []}


def load(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise DeckError(f"no deck at {path}") from None
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise DeckError(f"{path} is not a deck file") from None


def _replace(tmp: str | Path, path: Path) -> None:
    """``os.replace``, repeated for a moment: on Windows it fails while another thread reads the file."""
    for attempt in range(40):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == 39:
                raise
            time.sleep(0.025)


def save(path: Path, deck: dict) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(deck, fh, ensure_ascii=False, indent=1)
    _replace(tmp, path)


@contextlib.contextmanager
def locked(path: Path) -> Iterator[None]:
    with open(f"{path}.lock", "a+") as fh:
        if os.name == "nt":
            import msvcrt

            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_LOCK, 1)
            try:
                yield
            finally:
                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            fcntl.flock(fh, fcntl.LOCK_EX)
            yield


def assets_dir(deck_path: Path) -> Path:
    return deck_path.with_name(deck_path.name.removesuffix(".json") + ".assets")


def _text(value: Any, field: str) -> str:
    limit = 200 if field == "title" else MAX_TEXT
    if not isinstance(value, str) or len(value) > limit:
        raise DeckError(f"{field} must be text of at most {limit} characters")
    if any(ord(c) < 32 and c not in "\n\t" for c in value):
        raise DeckError(f"{field} contains a control character")
    return value


def _number(value: Any, field: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or abs(value) > 10000:
        raise DeckError(f"{field} must be a number")
    return value


def _colour(value: Any, field: str) -> str:
    if not (isinstance(value, str) and len(value) == 7 and value[0] == "#"
            and all(c in "0123456789abcdefABCDEF" for c in value[1:])):
        raise DeckError(f"{field} must be a colour like #e89b2c")
    return value


def _check_fields(fields: dict) -> None:
    unknown = set(fields) - _FIELDS
    if unknown:
        raise DeckError(f"unknown element field: {', '.join(sorted(unknown))}")
    for key, value in fields.items():
        if key in ("x", "y", "w", "h", "size"):
            _number(value, key)
            if key in ("w", "h") and value < 0:
                raise DeckError(f"{key} must not be negative")
            if key == "size" and not 1 <= value <= 400:
                raise DeckError("size must be 1 to 400")
        elif key == "text":
            _text(value, key)
        elif key in ("color", "fill"):
            if not (key == "fill" and value == "none"):
                _colour(value, key)
        elif key == "shape" and value not in SHAPES:
            raise DeckError(f"shape must be one of {', '.join(SHAPES)}")
        elif key in ("bold", "bullets") and not isinstance(value, bool):
            raise DeckError(f"{key} must be true or false")


def readable_picture(data: bytes) -> bytes:
    """PNG or JPEG bytes every office library can place: a damaged picture is refused, an odd one (CMYK, a phone's
    MPO, a JPEG without the usual header) is written again."""
    import io

    from PIL import Image, ImageOps

    try:
        with Image.open(io.BytesIO(data)) as image:
            if image.format not in ("PNG", "JPEG", "MPO"):
                raise DeckError("not a PNG or JPEG file")
            if image.width * image.height > 80_000_000:
                raise DeckError("the picture has more than 80 million pixels")
            image.load()
            plain = image.format == "PNG" or (image.format == "JPEG" and image.mode in ("RGB", "L")
                                              and data[6:10] in (b"JFIF", b"Exif"))
            if plain:
                return data
            out = io.BytesIO()
            ImageOps.exif_transpose(image).convert("RGB").save(out, "JPEG", quality=92)
            return out.getvalue()
    except DeckError:
        raise
    except Exception:  # noqa: BLE001 - Pillow raises many types for a broken file
        raise DeckError("the picture is damaged and cannot be read") from None


def _drop_unused(deck_path: Path) -> None:
    """Files no stored state names any more (replaced pictures, refused ops); the last hour is left alone."""
    known = "".join(p.read_text(encoding="utf-8", errors="replace")
                    for p in [deck_path, *_history(deck_path).glob("*.json")] if p.is_file())
    for file in assets_dir(deck_path).iterdir():
        if file.name not in known and time.time() - file.stat().st_mtime > 3600:
            file.unlink(missing_ok=True)


def add_asset(deck_path: Path, source: str) -> str:
    """Copy a file into the deck, named by its sha256, so deleting the original never breaks the deck."""
    src = Path(source)
    if not src.is_file():
        raise DeckError(f"file not found: {source}")
    size = src.stat().st_size
    if size > MAX_ASSET_BYTES:
        raise DeckError(f"{src.name} is larger than 100 MB")
    target_dir = assets_dir(deck_path)
    target_dir.mkdir(exist_ok=True)
    data, suffix = src.read_bytes(), src.suffix.lower()
    if data.startswith((b"\x89PNG", b"\xff\xd8\xff")):
        fixed = readable_picture(data)
        if fixed is not data:
            data, suffix = fixed, ".jpg"
    name = f"{hashlib.sha256(data).hexdigest()}{suffix}"
    target = target_dir / name
    if not target.exists() or target.stat().st_size != len(data):  # also one a crash left half written
        def full() -> bool:
            return sum(p.stat().st_size for p in target_dir.iterdir()) + len(data) > MAX_DECK_ASSET_BYTES

        if full():
            _drop_unused(deck_path)
            if full():
                raise DeckError("the deck's media would exceed 500 MB")
        partial = target_dir / f"{uuid.uuid4().hex[:8]}.part"
        partial.write_bytes(data)
        _replace(partial, target)
    return name


def _sniff(path: Path, kind: str) -> None:
    head = path.read_bytes()[:12]
    ok = {
        "image": head.startswith((b"\x89PNG", b"\xff\xd8\xff")),
        "video": head[4:8] == b"ftyp",
        "audio": head.startswith(b"ID3") or head[:2] in (b"\xff\xfb", b"\xff\xf3", b"\xff\xf2")
        or (head[:4] == b"RIFF" and head[8:12] == b"WAVE"),
    }
    if not ok[kind]:
        raise DeckError(f"not a {({'image': 'PNG or JPEG', 'video': 'MP4', 'audio': 'MP3 or WAV'})[kind]} file")


def _drawing(deck_path: Path, source: str) -> dict:
    """Snapshot a Paint canvas (its JSON file) including the images it places."""
    src = Path(source)
    try:
        canvas = json.loads(src.read_text(encoding="utf-8"))
        layers = copy.deepcopy(canvas["layers"])
        assert isinstance(layers, list) and all(isinstance(layer, dict) for layer in layers)
        json.dumps(layers, allow_nan=False)
        for layer in layers:
            for stroke in layer.get("strokes") or ():
                assert all(len(p) == 2 and all(type(v) in (int, float) for v in p) for p in stroke["points"])
    except (OSError, ValueError, KeyError, TypeError, AssertionError):
        raise DeckError(f"{source} is not a Paint canvas file") from None
    for layer in layers:
        if layer.get("type") == "image":
            ref = str(layer.get("asset_ref", ""))
            found = sorted((src.parent / "assets").glob(f"{ref}.*")) if ref.isalnum() else []
            if not found:
                raise DeckError("a canvas image is missing next to the canvas file")
            _sniff(found[0], "image")
            layer["asset"] = add_asset(deck_path, str(found[0]))
    return {"layers": layers}


def _find_slide(deck: dict, slide_id: Any) -> dict:
    for slide in deck["slides"]:
        if slide["slide_id"] == slide_id:
            return slide
    raise DeckError(f"no slide {slide_id}")


def _find_element(deck: dict, element_id: Any) -> tuple[dict, dict]:
    for slide in deck["slides"]:
        for element in slide["elements"]:
            if element["element_id"] == element_id:
                return slide, element
    raise DeckError(f"no element {element_id}")


def _new_element(deck_path: Path, raw: Any, actor: str) -> dict:
    if not isinstance(raw, dict) or not isinstance(raw.get("type"), str) or raw["type"] not in KINDS:
        raise DeckError(f"element.type must be one of {', '.join(KINDS)}")
    kind = raw["type"]
    fields = {k: v for k, v in raw.items() if k not in ("type", "file", "poster", "element_id")}
    _check_fields(fields)
    for key in ("x", "y", "w", "h"):
        if key not in fields:
            raise DeckError(f"element.{key} is required")
    element = {"element_id": uuid.uuid4().hex[:8], "type": kind, "added_by": actor, **fields}
    if kind == "text" and "text" not in fields:
        raise DeckError("a text element needs text")
    if kind == "shape" and "shape" not in fields:
        raise DeckError("a shape element needs shape")
    if kind in MEDIA:
        source = raw.get("file")
        if not isinstance(source, str):
            raise DeckError(f"a {kind} element needs file")
        if kind == "drawing":
            element.update(_drawing(deck_path, source))
        else:
            if not Path(source).is_file():
                raise DeckError(f"file not found: {source}")
            _sniff(Path(source), kind)
            element["asset"] = add_asset(deck_path, source)
            if kind == "video" and isinstance(raw.get("poster"), str):
                if not Path(raw["poster"]).is_file():
                    raise DeckError(f"file not found: {raw['poster']}")
                _sniff(Path(raw["poster"]), "image")
                element["poster"] = add_asset(deck_path, raw["poster"])
    return element


def _apply_one(deck_path: Path, deck: dict, op: dict, actor: str, stale: bool) -> None:
    def guard(*items: dict) -> None:
        # ADR-2371 rule: an agent that has not seen the latest version may not touch the user's work.
        if actor == "agent" and stale and any(i["added_by"] == "user" or i.get("edited_by") == "user" for i in items):
            raise DeckError("the user changed this deck since you read it; run show again")

    name = op.get("op")
    look = {"set_title": "title", "set_theme": "look", "set_template": "look", "remove_template": "look"}.get(name)
    if look:
        mine = deck.setdefault("user_set", [])
        if actor == "user" and look not in mine:
            mine.append(look)
        elif actor == "agent" and stale and look in mine:
            raise DeckError("the user changed this deck since you read it; run show again")
    if name == "set_title":
        deck["title"] = _text(op.get("title"), "title")
    elif name == "set_theme":
        if op.get("theme") not in THEMES:
            raise DeckError(f"theme must be one of {', '.join(THEMES)}")
        deck["theme"] = op["theme"]
        deck.pop("template", None)
    elif name == "set_template":
        source = op.get("file")
        if not isinstance(source, str) or not Path(source).is_file():
            raise DeckError("set_template needs a .pptx or .potx file")
        if Path(source).read_bytes()[:4] != b"PK\x03\x04":
            raise DeckError("this is not a PowerPoint file")
        from .export import _from_template

        _from_template(Path(source))  # refuse now what every later export would refuse
        deck["template"] = add_asset(deck_path, source)
    elif name == "remove_template":
        deck.pop("template", None)
    elif name == "add_slide":
        if len(deck["slides"]) >= MAX_SLIDES:
            raise DeckError(f"a deck holds at most {MAX_SLIDES} slides")
        slide_id = op.get("slide_id") or uuid.uuid4().hex[:8]
        if any(s["slide_id"] == slide_id for s in deck["slides"]):
            raise DeckError(f"slide {slide_id} already exists")
        slide = {"slide_id": str(slide_id), "title": _text(op.get("title", ""), "title"),
                 "notes": _text(op.get("notes", ""), "notes"), "added_by": actor, "elements": []}
        ids = [s["slide_id"] for s in deck["slides"]]
        after = op.get("after")
        if after is not None and after not in ids:
            raise DeckError(f"no slide {after}")
        deck["slides"].insert(len(ids) if after is None else ids.index(after) + 1, slide)
    elif name == "update_slide":
        slide = _find_slide(deck, op.get("slide_id"))
        guard(slide)
        for key in ("title", "notes"):
            if key in op:
                if key == "notes" and op[key] != slide["notes"]:
                    slide.pop("narration", None)  # the old audio no longer says what the notes say
                slide[key] = _text(op[key], key)
        if actor == "user":
            slide["edited_by"] = "user"
    elif name == "set_narration":
        slide = _find_slide(deck, op.get("slide_id"))
        source = op.get("file")
        if not isinstance(source, str) or not Path(source).is_file():
            raise DeckError("set_narration needs an existing MP3 file")
        guard(slide)
        _sniff(Path(source), "audio")
        slide["narration"] = add_asset(deck_path, source)
    elif name == "remove_slide":
        slide = _find_slide(deck, op.get("slide_id"))
        guard(slide, *slide["elements"])
        deck["slides"].remove(slide)
    elif name == "duplicate_slide":
        if len(deck["slides"]) >= MAX_SLIDES:
            raise DeckError(f"a deck holds at most {MAX_SLIDES} slides")
        source = _find_slide(deck, op.get("slide_id"))
        clone = copy.deepcopy(source)
        clone["slide_id"], clone["added_by"] = uuid.uuid4().hex[:8], actor
        clone.pop("edited_by", None)
        for element in clone["elements"]:
            element["element_id"], element["added_by"] = uuid.uuid4().hex[:8], actor
            element.pop("edited_by", None)
        deck["slides"].insert(deck["slides"].index(source) + 1, clone)
    elif name == "move_slide":
        slide = _find_slide(deck, op.get("slide_id"))
        guard(slide)
        index = int(_number(op.get("index"), "index"))
        deck["slides"].remove(slide)
        deck["slides"].insert(max(0, index), slide)
    elif name == "add_element":
        slide = _find_slide(deck, op.get("slide_id"))
        if len(slide["elements"]) >= MAX_ELEMENTS:
            raise DeckError(f"a slide holds at most {MAX_ELEMENTS} elements")
        slide["elements"].append(_new_element(deck_path, op.get("element"), actor))
    elif name == "update_element":
        _, element = _find_element(deck, op.get("element_id"))
        guard(element)
        fields = op.get("fields")
        if not isinstance(fields, dict):
            raise DeckError("update_element needs fields")
        _check_fields(fields)
        element.update(fields)
        if actor == "user":
            element["edited_by"] = "user"
    elif name == "remove_element":
        slide, element = _find_element(deck, op.get("element_id"))
        guard(element)
        slide["elements"].remove(element)
    else:
        raise DeckError(f"unknown op: {name}")


def _history(deck_path: Path) -> Path:
    return deck_path.with_name(f"{deck_path.name}.history")


def apply(deck_path: Path, ops: list, actor: str, base_version: int | None = None,
          before_commit: Callable[[dict], None] | None = None) -> dict:
    """Apply all ops or none; returns the new deck. ``before_commit`` may still refuse by raising."""
    if actor not in ACTORS:
        raise DeckError("actor must be user or agent")
    if not isinstance(ops, list) or not ops or not all(isinstance(o, dict) for o in ops):
        raise DeckError("ops must be a non-empty list of objects")
    with locked(deck_path):
        deck = load(deck_path)
        previous = copy.deepcopy(deck)
        stale = base_version != deck["version"]
        for index, op in enumerate(ops):
            try:
                _apply_one(deck_path, deck, op, actor, stale)
            except DeckError as exc:
                raise DeckError(f"op {index}: {exc}") from None
        deck["version"] += 1
        if before_commit:
            before_commit(deck)
        history = _history(deck_path)
        history.mkdir(exist_ok=True)
        save(history / f"{previous['version']:08d}.json", previous)
        for old in sorted(history.glob("*.json"))[:-MAX_HISTORY]:
            old.unlink()
        save(deck_path, deck)
    return deck


def undo(deck_path: Path, before_commit: Callable[[dict], None] | None = None) -> dict:
    """Restore the deck as it was before the latest change. The version still only goes up."""
    with locked(deck_path):
        deck = load(deck_path)
        states = sorted(_history(deck_path).glob("*.json"))
        if not states:
            raise DeckError("nothing to undo")
        restored = load(states[-1])
        restored["version"] = deck["version"] + 1
        restored["deck_id"] = deck["deck_id"]  # a copy stays itself, whatever its history came from
        if before_commit:
            before_commit(restored)
        save(deck_path, restored)
        states[-1].unlink()
    return restored


def warnings(deck: dict) -> list[str]:
    """What will probably look wrong in the exported file."""
    out = []
    for number, slide in enumerate(deck["slides"], 1):
        if slide["notes"].strip() and not slide.get("narration"):
            out.append(f"slide {number}: the notes have no spoken audio yet (press Speak)")
        if slide.get("narration"):
            for element in slide["elements"]:
                if element["x"] + element["w"] > PLAYER_X and element["y"] + element["h"] > PLAYER_Y:
                    out.append(f"slide {number}, element {element['element_id']}: lies under the audio player")
        for element in slide["elements"]:
            where = f"slide {number}, element {element['element_id']}"
            x, y, w, h = (element[k] for k in "xywh")
            is_line = element["type"] == "shape" and element["shape"] in ("line", "arrow")
            if not is_line and (x < 0 or y < 0 or x + w > WIDTH or y + h > HEIGHT):
                out.append(f"{where}: reaches outside the slide")
            if element["type"] == "text" and w > 0:
                size = max(element.get("size", 24), 1)
                per_line = max(int(w / (size * 0.52)), 1)
                lines = sum(max(-(-len(line) // per_line), 1) for line in element["text"].split("\n"))
                if lines * size * 1.2 > h:
                    out.append(f"{where}: the text probably does not fit its box")
    return out
