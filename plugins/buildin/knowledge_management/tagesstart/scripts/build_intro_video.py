#!/usr/bin/env python3
"""Rebuild assets/tagesstart-intro.mp4 - the CorvinTV welcome video the chat shows after the install.

Rendered with CorvinTV's own deterministic web-slide renderer (plugins/buildin/media/corvintv/src/web_renderer.py,
the corvin-labs.com look), so a rebuild of the same text gives the same frames. Silent by design: the video explains
itself on screen, and the narration voice CorvinTV uses (OpenAI ``onyx`` on ``tts-1-hd``) needs a paid key a fresh
install may not have. ffmpeg assembles the scenes (H.264, 1280x720, +faststart so the chat can start playing it
before the download ends).

    python3 scripts/build_intro_video.py [--out assets/tagesstart-intro.mp4]

Needs: the CorvinTV plugin next to this one (../../media/corvintv), Python Playwright with Chromium, ffmpeg.
"""
from __future__ import annotations

import argparse
import asyncio
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parent
CORVINTV_SRC = PLUGIN.parent.parent / "media" / "corvintv" / "src"
FPS = 30

SCENES = [
    ({"template": "hero", "data": {"eyebrow": "CorvinTV", "badge": "Neu in deiner Seitenleiste", "title": "Tagesstart",
                                   "accent": "Dein Tag auf einen Blick",
                                   "subtitle": "Ziele, Einkaufsliste, Erinnerungen und Notizen - getippt oder diktiert."}}, 6.0),
    ({"template": "content", "data": {"eyebrow": "So geht's", "title": "Ein Satz genügt",
                                      "bullets": ["Sag oder tippe: Erinnere mich morgen um neun an den Zahnarzt",
                                                  "Der Eintrag erscheint im Panel, auf dem Aufgaben-Board und im Chat",
                                                  "\"Read my day aloud\" liest dir den Tag vor",
                                                  "Kein Mikrofon? Einfach tippen - alles geht auch per Text"]}}, 9.0),
    ({"template": "content", "data": {"eyebrow": "Zum Ausprobieren", "title": "Beispiele sind markiert",
                                      "bullets": ["Starteinträge beginnen mit \"Beispiel:\"",
                                                  "\"Remove examples\" entfernt sie mit einem Klick",
                                                  "Deine eigenen Einträge bleiben, wie sie sind"]}}, 7.0),
    ({"template": "hero", "data": {"eyebrow": "CorvinTV", "title": "Guten Start!",
                                   "subtitle": "Öffne Tagesstart in der Seitenleiste."}}, 4.0),
]


async def _render(work: Path) -> list[Path]:
    sys.path.insert(0, str(CORVINTV_SRC))
    import web_renderer  # noqa: PLC0415 - CorvinTV's renderer, from the sibling plugin

    clips = []
    async with web_renderer.WebSlideRenderer(fps=FPS) as r:
        for i, (scene, dur) in enumerate(SCENES):
            out = work / f"scene{i}"
            out.mkdir()
            frames = await r.render(scene["template"], scene["data"], dur, out, theme="dark")
            clips.append(_encode(work, i, list(frames), dur))
    return clips


def _encode(work: Path, i: int, frames: list[Path], dur: float) -> Path:
    lst = work / f"scene{i}.txt"
    step = 1.0 / FPS
    lines = []
    for f in frames[:-1]:
        lines += [f"file '{f}'", f"duration {step:.6f}"]
    rest = max(dur - step * (len(frames) - 1), step)
    lines += [f"file '{frames[-1]}'", f"duration {rest:.6f}", f"file '{frames[-1]}'"]
    lst.write_text("\n".join(lines) + "\n", encoding="utf-8")
    clip = work / f"scene{i}.mp4"
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(lst),
                    "-vf", f"scale=1280:720:flags=lanczos,fps={FPS},format=yuv420p", "-c:v", "libx264",
                    "-preset", "slow", "-crf", "30", "-r", str(FPS), str(clip)], check=True)
    return clip


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(PLUGIN / "assets" / "tagesstart-intro.mp4"))
    a = ap.parse_args()
    if not shutil.which("ffmpeg"):
        print("ffmpeg is required", file=sys.stderr)
        return 2
    with tempfile.TemporaryDirectory(prefix="tagesstart-intro-") as td:
        work = Path(td)
        clips = asyncio.run(_render(work))
        cat = work / "all.txt"
        cat.write_text("".join(f"file '{c}'\n" for c in clips), encoding="utf-8")
        out = Path(a.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(cat), "-c", "copy",
                        "-movflags", "+faststart", str(out)], check=True)
    print(f"{out} {out.stat().st_size} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
