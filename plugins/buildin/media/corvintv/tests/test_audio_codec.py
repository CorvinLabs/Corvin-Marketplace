"""The finished video's audio is MP3, not AAC (2026-12-18).

A webview's Chromium (VS Code 1.151 / Electron 43) has no AAC decoder: a video with an AAC track plays picture only, and every video the
CorvinTV tab played was silent although the file was fine. Real ffmpeg, a real scene clip and a real concat - the codec that comes out
of the pipeline's own functions, never a mock."""
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from src import audio_codec, skill

needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")


def _ffmpeg(*args):
    subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", *args], check=True)


def _codecs(path: Path):
    """{"video": codec, "audio": codec} from ffmpeg's own input header (the bundled ffmpeg has no ffprobe)."""
    err = subprocess.run(["ffmpeg", "-hide_banner", "-i", str(path)], capture_output=True, text=True).stderr
    out = {}
    for kind, name in re.findall(r"Stream #0:\d+[^:]*: (Video|Audio): (\w+)", err):
        out[kind.lower()] = name
    return out


def test_default_is_mp3_and_an_unknown_value_never_gives_a_silent_choice(monkeypatch):
    monkeypatch.delenv("CORVINTV_AUDIO_CODEC", raising=False)
    assert audio_codec.codec_name() == "mp3" and audio_codec.args(160)[:2] == ["-c:a", "libmp3lame"]
    monkeypatch.setenv("CORVINTV_AUDIO_CODEC", "aac")
    assert audio_codec.args(192)[:4] == ["-c:a", "aac", "-b:a", "192k"]
    monkeypatch.setenv("CORVINTV_AUDIO_CODEC", "wma")
    assert audio_codec.codec_name() == "mp3"


@needs_ffmpeg
def test_a_scene_clip_and_the_concat_carry_an_mp3_track(tmp_path, monkeypatch):
    monkeypatch.delenv("CORVINTV_AUDIO_CODEC", raising=False)
    img, aud = tmp_path / "s.png", tmp_path / "s.mp3"
    _ffmpeg("-f", "lavfi", "-i", "color=c=blue:s=320x180", "-frames:v", "1", str(img))
    _ffmpeg("-f", "lavfi", "-i", "sine=f=440:d=2", "-c:a", "libmp3lame", str(aud))
    clip = tmp_path / "c.mp4"
    skill._assemble_scene_clip(img, aud, clip)
    assert _codecs(clip) == {"video": "h264", "audio": "mp3"}
    out = tmp_path / "all.mp4"
    skill._concat_clips([clip, clip], out, tmp_path)
    assert _codecs(out) == {"video": "h264", "audio": "mp3"}, "the concat stream-copies the clips: the final file is MP3 too"
    # and it is audible, not an empty track
    err = subprocess.run(["ffmpeg", "-hide_banner", "-i", str(out), "-af", "volumedetect", "-vn", "-f", "null", "-"],
                         capture_output=True, text=True).stderr
    assert "mean_volume" in err and float(err.split("mean_volume:")[1].split("dB")[0]) > -40


@needs_ffmpeg
def test_aac_stays_available_for_a_deliverable_that_needs_it(tmp_path, monkeypatch):
    monkeypatch.setenv("CORVINTV_AUDIO_CODEC", "aac")
    img, aud = tmp_path / "s.png", tmp_path / "s.mp3"
    _ffmpeg("-f", "lavfi", "-i", "color=c=blue:s=320x180", "-frames:v", "1", str(img))
    _ffmpeg("-f", "lavfi", "-i", "sine=f=440:d=1", "-c:a", "libmp3lame", str(aud))
    clip = tmp_path / "c.mp4"
    skill._assemble_scene_clip(img, aud, clip)
    assert _codecs(clip)["audio"] == "aac"
