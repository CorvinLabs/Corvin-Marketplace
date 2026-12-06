#!/usr/bin/env python3
"""Rebuild assets/daily-start-intro.mp4 - the CorvinTV welcome video the chat shows after the install.

Rendered with CorvinTV's own deterministic web-slide renderer (plugins/buildin/media/corvintv/src/web_renderer.py,
the corvin-labs.com look), narrated in CorvinTV's voice - OpenAI ``onyx`` on ``tts-1-hd`` (the CorvinTV default) - and
assembled by ffmpeg (H.264 1280x720 + AAC, +faststart so the chat can start playing it before the download ends).

Sync (review round 2, R2-B12 - the slides lagged the voice by about 3 s, because the renderer revealed title and bullets on
its own clock while the narration started at once): each scene's length is taken from ITS narration segment (ffprobe),
the voice starts after a short lead-in (:data:`LEAD_S`, the title has landed), and the bullets are revealed when the
narration names them - CorvinTV's own cue timeline (``web_timeline.build_timeline``, ADR-2245) on the padded segment.
The audio is ONE track (the padded segments joined sample-exactly, encoded once), so nothing drifts at scene joins.
``--silent`` renders without narration (no key needed; the renderer's own reveal clock).

    OPENAI_API_KEY=... python3 scripts/build_intro_video.py [--out assets/daily-start-intro.mp4] [--silent]

Needs: the CorvinTV plugin next to this one (../../media/corvintv), Python Playwright with Chromium, ffmpeg.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import math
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
LEAD_S = 0.7                               # the voice starts once the title has landed (title cue 0.65 s)
TAIL_S = 0.9                               # a breath after the last word before the next slide
SAMPLE_RATE = 24000
NARRATION = [
    "Welcome to Daily Start. Here you see your day at a glance: goals, a shopping list, reminders and notes.",
    "One sentence is enough. Say or type, for example: Remind me tomorrow at nine about the dentist. The entry appears in "
    "the panel and in the chat, and on the Tasks board once your Daily Start project exists. Read my day aloud reads "
    "your day to you. Without a microphone, everything works by typing.",
    "So you can see right away what it looks like, there are a few examples. They start with the word Example, and remove "
    "examples takes them out with one click. Your own entries stay as they are.",
    "Have a good start. You find Daily Start in the sidebar.",
]

SCENES = [
    ({"template": "hero", "data": {"eyebrow": "CorvinTV", "badge": "New in your sidebar", "title": "Daily Start",
                                   "accent": "Your day at a glance",
                                   "subtitle": "Goals, a shopping list, reminders and notes - typed or dictated."}}, 6.0),
    ({"template": "content", "data": {"eyebrow": "How it works", "title": "One sentence is enough",
                                      "bullets": ["Say or type: Remind me tomorrow at nine about the dentist",
                                                  "The entry appears in the panel and the chat - on the Tasks board once "
                                                  "your Daily Start project exists",
                                                  "\"Read my day aloud\" reads your day to you",
                                                  "No microphone? Everything works by typing"]}}, 9.0),
    ({"template": "content", "data": {"eyebrow": "Try it", "title": "Examples are marked",
                                      "bullets": ["Starter entries begin with \"Example:\"",
                                                  "\"Remove examples\" takes them out with one click",
                                                  "Your own entries stay as they are"]}}, 7.0),
    ({"template": "hero", "data": {"eyebrow": "CorvinTV", "title": "Have a good start!",
                                   "subtitle": "You find Daily Start in the sidebar."}}, 4.0),
]
#: Which bullet each narration SENTENCE introduces (CorvinTV beats, ADR-2245): written here by hand, not by a model - a
#: bullet then rises when its sentence starts, and the highlight moves to it. A bullet without a beat is revealed where the
#: narration names it - and keeps the highlight on the bullet before (review round 3: "No microphone?" rose ~0.7 s after
#: the word, with the highlight still on "Read my day aloud"), so every bullet of scene 2 has its own sentence and beat.
BEATS = [None, [None, 0, 1, 2, 3], [None, 0, 2], None]


def _tts(text: str, out: Path) -> float:
    """Narrate ``text`` with onyx/tts-1-hd into ``out`` (wav); return its length in seconds."""
    key = os.environ.get("OPENAI_API_KEY", "")
    if not key:
        raise SystemExit("OPENAI_API_KEY is needed for the narration (or pass --silent)")
    req = urllib.request.Request("https://api.openai.com/v1/audio/speech", method="POST",
                                 data=json.dumps({"model": TTS_MODEL, "voice": VOICE, "input": text,
                                                  "response_format": "wav"}).encode(),
                                 headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    resp = out.with_suffix(".resp.wav")
    with urllib.request.urlopen(req, timeout=120) as r:  # noqa: S310 - fixed https endpoint
        resp.write_bytes(r.read())
    # a streamed wav header carries no real length: decode it once, so the measured length is the real one
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(resp), "-c:a", "pcm_s16le", str(out)], check=True)
    return _probe(out)


def _probe(path: Path) -> float:
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                           capture_output=True, text=True, check=True)
    return float(probe.stdout.strip())


def _frame_exact(seconds: float) -> float:
    """A length that is a whole number of video frames (so video and the padded audio end on the same sample)."""
    return math.ceil(seconds * FPS) / FPS


def _pad(raw: Path, out: Path, dur: float) -> None:
    """``LEAD_S`` of silence, the segment, then silence up to exactly ``dur`` seconds (16-bit mono PCM)."""
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(raw), "-af",
                    f"aresample={SAMPLE_RATE},adelay={int(LEAD_S * 1000)},apad,atrim=end_sample={round(dur * SAMPLE_RATE)}",
                    "-ac", "1", "-c:a", "pcm_s16le", str(out)], check=True)


async def _render(work: Path, silent: bool) -> tuple[list[Path], list[Path], list[dict]]:
    sys.path.insert(0, str(CORVINTV_SRC))
    import web_renderer  # noqa: PLC0415 - CorvinTV's renderer, from the sibling plugin
    import web_templates  # noqa: PLC0415
    import web_timeline  # noqa: PLC0415

    clips, audios, log = [], [], []
    async with web_renderer.WebSlideRenderer(fps=FPS) as r:
        for i, (scene, dur) in enumerate(SCENES):
            timeline, seg = None, None
            if not silent:
                raw = work / f"scene{i}.raw.wav"
                seg = _tts(NARRATION[i], raw)
                dur = _frame_exact(LEAD_S + seg + TAIL_S)
                audio = work / f"scene{i}.wav"
                _pad(raw, audio, dur)
                audios.append(audio)
                d = web_templates.validate_scene_data(scene["template"], scene["data"])
                timeline = web_timeline.build_timeline(
                    scene["template"], web_templates.scene_items(scene["template"], d), NARRATION[i],
                    web_timeline.detect_pauses(audio, dur), beats=BEATS[i], lang="en", chips_allowed=False,
                    subs=web_templates.scene_item_subs(scene["template"], d))
            else:
                dur = _frame_exact(dur)
            out = work / f"scene{i}"
            out.mkdir()
            frames = await r.render(scene["template"], scene["data"], dur, out, theme="dark", timeline=timeline)
            seq = [frames[k] for k in frames.schedule] if getattr(frames, "schedule", None) else list(frames)
            clips.append(_encode(work, i, seq, dur))
            if timeline is not None and timeline.notes:
                raise SystemExit(f"scene {i}: {timeline.notes}")
            log.append({"scene": i, "cue_source": timeline.source if timeline else None, "narration_s": round(seg, 3) if seg else None, "scene_s": round(dur, 3),
                        "voice_starts_s": LEAD_S if seg else None,
                        "reveals_s": {str(k): round(v, 2) for k, v in sorted(timeline.step_times.items())} if timeline else {}})
    return clips, audios, log


def _encode(work: Path, i: int, frames: list[Path], dur: float) -> Path:
    """The scene's video only, exactly ``dur`` seconds (a whole number of frames)."""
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
                    "-vf", f"scale=1280:720:flags=lanczos,fps={FPS},format=yuv420p",
                    "-c:v", "libx264", "-preset", "slow", "-crf", "30", "-r", str(FPS), "-an",
                    "-frames:v", str(round(dur * FPS)), str(clip)], check=True)
    return clip


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(PLUGIN / "assets" / "daily-start-intro.mp4"))
    ap.add_argument("--silent", action="store_true", help="no narration (no OpenAI key needed)")
    ap.add_argument("--timing", help="write the per-scene timing (narration length, reveal cues) as JSON here")
    a = ap.parse_args()
    if not shutil.which("ffmpeg"):
        print("ffmpeg is required", file=sys.stderr)
        return 2
    with tempfile.TemporaryDirectory(prefix="daily-start-intro-") as td:
        work = Path(td)
        clips, audios, log = asyncio.run(_render(work, a.silent))
        cat = work / "video.txt"
        cat.write_text("".join(f"file '{c}'\n" for c in clips), encoding="utf-8")
        out = Path(a.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        if audios:
            acat = work / "audio.txt"
            acat.write_text("".join(f"file '{p}'\n" for p in audios), encoding="utf-8")
            a_in = ["-f", "concat", "-safe", "0", "-i", str(acat)]
        else:
            total = sum(_probe(c) for c in clips)
            a_in = ["-f", "lavfi", "-t", f"{total:.3f}", "-i", f"anullsrc=r={SAMPLE_RATE}:cl=mono"]
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(cat), *a_in,
                        "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "64k", "-ac", "1",
                        "-shortest", "-movflags", "+faststart", str(out)], check=True)
        if a.timing:
            Path(a.timing).write_text(json.dumps(log, indent=1) + "\n", encoding="utf-8")
    print(f"{out} {out.stat().st_size} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
