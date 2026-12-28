# Slides

Build real PowerPoint files together with the agent. A fresh CorvinOS installation installs and enables this
plugin; "Slides" then appears in the sidebar.

## What the panel does

- Slides: create, duplicate, reorder, delete, undo (50 steps); title, speaker notes.
- Insert: text boxes, shapes, drawings made with Paint, images, MP4 video (also finished CorvinTV videos),
  MP3/WAV audio. Drag to move, drag the corner to resize.
- Speak: reads the notes aloud through the CorvinOS voice chain (OpenAI, edge-tts, Piper) and puts the audio on
  the slide. The request is checked by L34/L35 first.
- Chat: ask the agent to build or change the deck; its changes appear within seconds. It cannot overwrite what
  you made without having read the latest version.
- Download `.pptx`: native editable shapes, embedded media, speaker notes. The same deck gives the same bytes.
- Present from the console: **Present** (full screen on this display, also F5 / Shift+F5) or **Presenter view**
  (current and next slide, notes, clock) with an audience window for the beamer. Enter or P starts and stops the
  narration, with a seek bar; arrows, Space, PageUp/PageDown (clickers), a number + Enter, B/W for a black or
  white screen, V for the video, Esc to end. `?` shows all keys.

- Open `.pptx` / `.potx`: takes over titles, notes, text, common shapes, lines, pictures, embedded video and
  audio, and keeps the file's design for the export (16:9 only). Charts, freeforms, transitions and animations
  are not taken over; the panel lists what was left out.
- Design: themes `light`, `dark`, `paper`, or your company's `.pptx` / `.potx` as design template. The panel
  preview does not show a template's look; the exported file does.
- Nothing plays by itself. A click on a video or audio starts it, the next click stops (pauses) it.
- The spoken notes are one start/stop button bottom right (keep x > 684, y > 444 free; the panel warns
  otherwise). PowerPoint shows its own media bar with a slider under it; LibreOffice has the button only.
- LibreOffice starts every embedded medium on its own, so each slide stops its media as it appears
  (measured with LibreOffice 24.2: silent until clicked).

## Where it lives

| Part | Place |
|---|---|
| Deck model, export | here, `src/slides` |
| Storage, enablement, audit | CorvinOS `core/slides` (`<tenant_home>/slides/<deck_id>/`) |
| HTTP routes `/v1/console/slides/*` | CorvinOS `corvin_console/routes/slides_api.py` |
| Page | CorvinOS `web-next/src/pages/slides.tsx` |
| Agent tool `assistant.slides_deck` | CorvinOS `corvin_operator/forge/forge/slides_tools.py` |

Audit events (`slides.*`) carry ids, counts, versions and the export hash, never titles, text or paths.

## Command line

The package also works without a console: `sh scripts/install.sh`, then
`~/.local/share/corvin-slides/slides new|apply|show|export`. `skills/slides-studio/SKILL.md` describes this for
agents on such a host.

## Limits

- Importing is not lossless (see above).
- The panel preview is not pixel exact; PowerPoint breaks text with its own fonts.
- Eraser strokes of a drawing become white strokes, correct on a white slide only.
- LibreOffice renders the export and keeps the media; exports pass the ISO 29500 schema check. Playback and
  Microsoft PowerPoint itself are not verified by tests.
- GDPR Art. 17: CorvinOS erases every deck that names the subject (layer `L-slides`).

## Tests

`python -m pytest tests` (needs `python-pptx==1.0.2`). The end-to-end proof is in CorvinOS:
`core/console/tests/test_slides_e2e.py` and `web-next/tests/e2e-fresh/slides-default.spec.ts`.
