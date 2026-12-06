#!/usr/bin/env python3
"""Rebuild assets/daily-start-intro.mp4 - the CorvinTV welcome video the chat shows after the install.

Rendered with CorvinTV's own deterministic web-slide renderer (plugins/buildin/media/corvintv/src/web_renderer.py,
the corvin-labs.com look), narrated in CorvinTV's voice - OpenAI ``onyx`` on ``tts-1-hd`` (the CorvinTV default) - and
assembled by ffmpeg (H.264 1280x720 + AAC, +faststart so the chat can start playing it before the download ends).
Each scene lasts as long as its narration. ``--silent`` renders without narration (no key needed).

    OPENAI_API_KEY=... python3 scripts/build_intro_video.py [--out assets/daily-start-intro.mp4] [--silent]

Needs: the CorvinTV plugin next to this one (../../media/corvintv), Python Playwright with Chromium, ffmpeg.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import shutil
import urllib.request
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parent
CORVINTV_SRC = PLUGIN.parent.parent / "media" / "corvintv" / "src"
FPS = 30

VOICE, TTS_MODEL = "onyx", "tts-1-hd"     # CorvinTV's voice (corvintv src/skill.py CORVINTV_VOICE / CORVINTV_TTS_MODEL)
NARRATION = [
    "Welcome to Daily Start. Here you see your day at a glance: goals, a shopping list, reminders and notes.",
    "One sentence is enough. Say or type, for example: Remind me tomorrow at nine about the dentist. The entry appears in "
    "the panel and in the chat, and on the Tasks board once your Daily Start project exists. Daily Start can read your "
    "day aloud, and without a microphone everything works by typing.",
    "So you can see right away what it looks like, there are a few examples. They start with the word Example and can be "
    "removed with one click.",
    "Enjoy your Daily Start. You find it in the sidebar.",
]

SCENES = [
    ({"template": "hero", "data": {"eyebrow": "CorvinTV", "badge": "New in your sidebar", "title": "Daily Start",
                                   "accent": "Your day at a glance",
                                   "subtitle": "Goals, a shopping list, reminders and notes - typed or dictated."}}, 6.0),
    ({"template": "content", "data": {"eyebrow": "How it works", "title": "One sentence is enough",
                                      "bullets": ["Say or type: Remind me tomorrow at nine about the dentist",
                                                  "The entry appears in the panel, in the chat and on the Tasks board",
                                                  "\"Read my day aloud\" reads your day to you",
                                                  "No microphone? Just type - everything works by text"]}}, 9.0),
    ({"template": "content", "data": {"eyebrow": "Try it", "title": "Examples are marked",
                                      "bullets": ["Starter entries begin with \"Example:\"",
                                                  "\"Remove examples\" removes them with one click",
                                                  "Your own entries stay as they are"]}}, 7.0),
    ({"template": "hero", "data": {"eyebrow": "CorvinTV", "title": "Have a good start!",
                                   "subtitle": "Open Daily Start in the sidebar."}}, 4.0),
]


def _tts(text: str, out: Path) -> float:
    """Narrate ``text`` with onyx/tts-1-hd into ``out`` (wav); return its length in seconds."""
    key = os.environ.get("OPENAI_API_KEY", "")
    if not key:
        raise SystemExit("OPENAI_API_KEY is needed for the narration (or pass --silent)")
    req = urllib.request.Request("https://api.openai.com/v1/audio/speech", method="POST",
                                 data=json.dumps({"model": TTS_MODEL, "voice": VOICE, "input": text,
                                                  "response_format": "wav"}).encode(),
                                 headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:  # noqa: S310 - fixed https endpoint
        out.write_bytes(r.read())
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(out)],
                           capture_output=True, text=True, check=True)
    return float(probe.stdout.strip())


async def _render(work: Path, silent: bool) -> list[Path]:
    sys.path.insert(0, str(CORVINTV_SRC))
    import web_renderer  # noqa: PLC0415 - CorvinTV's renderer, from the sibling plugin

    clips = []
    async with web_renderer.WebSlideRenderer(fps=FPS) as r:
        for i, (scene, dur) in enumerate(SCENES):
            audio = None
            if not silent:
                audio = work / f"scene{i}.wav"
                dur = max(dur, _tts(NARRATION[i], audio) + 0.8)
            out = work / f"scene{i}"
            out.mkdir()
            frames = await r.render(scene["template"], scene["data"], dur, out, theme="dark")
            clips.append(_encode(work, i, list(frames), dur, audio))
    return clips


def _encode(work: Path, i: int, frames: list[Path], dur: float, audio: Path | None = None) -> Path:
    lst = work / f"scene{i}.txt"
    step = 1.0 / FPS
    lines = []
    for f in frames[:-1]:
        lines += [f"file '{f}'", f"duration {step:.6f}"]
    rest = max(dur - step * (len(frames) - 1), step)
    lines += [f"file '{frames[-1]}'", f"duration {rest:.6f}", f"file '{frames[-1]}'"]
    lst.write_text("\n".join(lines) + "\n", encoding="utf-8")
    clip = work / f"scene{i}.mp4"
    # every clip gets an audio track (silence when there is no narration), so the concat below can copy streams
    a_in = ["-i", str(audio)] if audio else ["-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono"]
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(lst), *a_in,
                    "-vf", f"scale=1280:720:flags=lanczos,fps={FPS},format=yuv420p", "-af", "apad,aresample=24000",
                    "-c:v", "libx264", "-preset", "slow", "-crf", "30", "-r", str(FPS),
                    "-c:a", "aac", "-b:a", "64k", "-ac", "1", "-t", f"{dur:.3f}", str(clip)], check=True)
    return clip


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(PLUGIN / "assets" / "daily-start-intro.mp4"))
    ap.add_argument("--silent", action="store_true", help="no narration (no OpenAI key needed)")
    a = ap.parse_args()
    if not shutil.which("ffmpeg"):
        print("ffmpeg is required", file=sys.stderr)
        return 2
    with tempfile.TemporaryDirectory(prefix="daily-start-intro-") as td:
        work = Path(td)
        clips = asyncio.run(_render(work, a.silent))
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
