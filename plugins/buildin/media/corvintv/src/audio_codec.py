"""The audio codec of a finished CorvinTV video: MP3, not AAC, unless the operator asks for AAC.

Why (measured 2026-12-18 in VS Code 1.151 / Electron 43, the IDE's CorvinTV tab): a webview's Chromium has no AAC decoder.
``canPlayType('audio/mp4; codecs="mp4a.40.2"')`` is "", and a video with an AAC track plays - picture only - with
``webkitAudioDecodedByteCount`` 0. Every video the tab played was silent, although the file itself was fine (the narration
measured -23 dB mean). MP3 in an MP4 (``canPlayType`` "probably" there) decodes in the same webview and in every browser, VLC,
QuickTime and YouTube's uploader, so it is the default. ``CORVINTV_AUDIO_CODEC=aac`` restores AAC for a deliverable that needs it.
"""
from __future__ import annotations

import os
from typing import List

CODECS = {"mp3": "libmp3lame", "aac": "aac"}
DEFAULT = "mp3"


def codec_name() -> str:
    """``mp3`` or ``aac``; an unknown value in the environment falls back to the default, never to a silent track."""
    v = (os.environ.get("CORVINTV_AUDIO_CODEC") or "").strip().lower()
    return v if v in CODECS else DEFAULT


def args(bitrate_k: int = 160) -> List[str]:
    """The ffmpeg output options for the audio track: codec, bitrate, 48 kHz, stereo."""
    return ["-c:a", CODECS[codec_name()], "-b:a", f"{int(bitrate_k)}k", "-ar", "48000", "-ac", "2"]


def probe_name() -> str:
    """The ``codec_name`` ffprobe reports for what :func:`args` writes."""
    return {"mp3": "mp3", "aac": "aac"}[codec_name()]
