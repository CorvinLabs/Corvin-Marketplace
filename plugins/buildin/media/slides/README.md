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

- Existing `.pptx` files cannot be opened; no themes or templates; media do not autoplay.
- The panel preview is not pixel exact; PowerPoint breaks text with its own fonts.
- Eraser strokes of a drawing become white strokes, correct on a white slide only.
- LibreOffice renders the export and keeps the media. Playback and Microsoft PowerPoint are not verified by tests.
- GDPR Art. 17: decks live in the tenant folder and are deleted from the panel; there is no dedicated erasure
  handler for them yet.

## Tests

`python -m pytest tests` (needs `python-pptx==1.0.2`). The end-to-end proof is in CorvinOS:
`core/console/tests/test_slides_e2e.py` and `web-next/tests/e2e-fresh/slides-default.spec.ts`.
