# Tagesstart

First-party CorvinOS plugin (`buildin`, vetted, no consent needed): a daily helper in the console sidebar.

- **Today's goals, shopping list, reminders, notes** - one field takes a typed or dictated sentence:
  `Erinnere mich morgen um neun an den Zahnarzt` becomes a reminder for tomorrow 09:00.
  `Einkaufsliste: Milch, Brot und Eier`, `Ziel: 30 Minuten spazieren`, `Notiz: ...` and English
  (`Remind me tomorrow at 9 to call the dentist`) work too; anything else is kept as a note.
- **Voice, but never required** - the microphone button uses the console's own dictation (Web Speech API,
  else `POST /v1/console/voice/transcribe`); "Read my day aloud" uses the console's own text-to-speech
  (`POST /v1/console/voice/tts`). Without a microphone or speech provider everything works by typing, and the
  overview is shown as text.
- **One entry, three places** - the plugin's record (the panel), a task in a knowledge base (the Tasks board and
  the Knowledge Graph: the project `tagesstart` when it exists, else the tenant's own KB), and a turn in the chat
  "Tagesstart" (the console's Chats list). Deleting an entry cancels its task (`kb task ... cancelled`).
- **Inhabited from the start** - "Add examples" (or `POST /v1/console/tagesstart/examples`) creates six starter
  entries, every one titled `Beispiel: ...` and flagged `example`; "Remove examples" deletes exactly those.
- **Welcome video** - a short CorvinTV video (`assets/tagesstart-intro.mp4`, rendered with CorvinTV's web-slide
  renderer and narrated in CorvinTV's voice, onyx on tts-1-hd, by `scripts/build_intro_video.py`) is put into the chat "Tagesstart"; a bad or unreachable source shows
  a sentence in the chat instead of an empty player.

Deterministic: no LLM, no telemetry, no network (except an operator-chosen https video source on corvin-labs.com
or raw.githubusercontent.com).

| Piece | Where |
|---|---|
| Implementation (parser, store, mirrors, overview, video source rule) | `src/tagesstart_core/` |
| Console routes `/v1/console/tagesstart/*` (host: KB, chat, audit) | CorvinOS `core/console/corvin_console/routes/tagesstart_api.py` |
| Console panel `TagesstartPage` | CorvinOS `web-next/src/pages/tagesstart.tsx` |
| Design and decisions | [docs/README.md](docs/README.md), [docs/ADR-0001-console-host-routes.md](docs/ADR-0001-console-host-routes.md) |
| The copyable website prompt that installs it on a fresh system | [docs/WEBSITE-PROMPT.md](docs/WEBSITE-PROMPT.md) |

Tests: `python -m pytest plugins/buildin/knowledge_management/tagesstart/tests` (unit, fake host). The end-to-end
proof on a fresh install is CorvinOS `web-next/tests/e2e-fresh/tagesstart-website-prompt.spec.ts`.
