# Daily Start - design

## Data and mirrors

| Place | What | Written by |
|---|---|---|
| `<tenant_home>/plugins/data/daily_start/store.json` (0600, folder 0700) | the truth: entries, flags, idempotency keys, the chat id, the video state | `src/daily_start_core/store.py` (atomic replace; a corrupt file is moved aside as `store.json.corrupt-<ts>`) |
| knowledge base task (one per entry) | title, kind, due time, example flag in the body | the console host: `kb new task` in the project `daily-start` (bound engine, ADR-2316 D8), else the tenant KB; a delete runs `kb task <T> cancelled`, done runs `in_progress` then `done` |
| chat "Daily Start" (`web_chat/sessions/<sid>.json` + `.turns.jsonl`) | one side turn per command / seed / video | the console host: `chat_runtime.record_side_turn` (passes the pre-spawn gate; a refused text is withheld) |

An entry is saved first; a mirror that fails is marked `pending`/`failed` and `sync()` (run by every seed, command,
delete and `POST /daily-start/sync`) writes what is owed. A deleted entry stays as a tombstone until its task is
cancelled. This makes every step resumable and every repeat harmless:

* `seed_examples()` creates the starter entries once (stable keys); a run interrupted half-way creates only the missing ones;
* `command(..., request_id=...)` returns the first result for a repeated id instead of a second entry;
* a repeated delete answers `deleted: false`.

## The sentence parser (`parse.py`)

Deterministic, German first, English understood; see the module docstring for the table. Rules worth knowing:
a time without a day is today when still ahead, else tomorrow; a day without a time is 09:00; `um 1`..`um 6` and
`halb drei` without a part of the day are afternoon (14:30), `am`/`morgens` keeps them early; anything not
understood is kept as a note and the reply says so.

## Input hygiene (`textsafe.py`)

NFC, control and invisible format characters (bidi overrides, zero-width, BOM) removed, all whitespace (newlines
included) folded to one space; empty and over-long input (command 500, title 200 characters) is refused with a
sentence, never cut. Titles are data everywhere: argv to the KB engine (`--title=<value>`, no shell), safe YAML in
the KB, text nodes in React.

## Welcome video (`video.py`, `assets/daily-start-intro.mp4`)

40 s, 1280x720 H.264 + AAC, ~690 KB, rendered with CorvinTV's web-slide renderer and narrated in CorvinTV's voice
(OpenAI `onyx`, `tts-1-hd`) by `scripts/build_intro_video.py` (`--silent` without a key). The narration was checked by
transcribing it back through the console's speech-to-text route. Sources: `bundled` or an https URL on `corvin-labs.com`/`raw.githubusercontent.com` (no credentials, port 443);
everything else is refused before a fetch. A fetched file must be an MP4 (`ftyp` box) of at most 50 MB. A failure
posts a sentence into the chat and the route answers 422 (invalid source) or 502 (unreachable); the chat's video
player shows an error text when the browser cannot play a file (CorvinOS `components/chat/ChatVideo.tsx`).

## Privacy

Entries are personal (a dentist appointment). They stay on this machine: the store, the knowledge base (a Git
repository - a cancelled task keeps its history) and the chat. Audit records carry kinds and counts only, never a
title. The chat side turn is the console's ordinary chat record, erased with the chat. The plugin store has no
per-person key (one operator per tenant); remove it with the plugin data folder.

## Tests

`tests/test_daily_start.py` - 48 unit tests with a fake host, including the adversarial inputs (empty, too long,
Unicode/bidi, injection text), an interrupted seed resumed without duplicates, a missing KB, a corrupt store and
every refused video source. The fresh-install proof is CorvinOS
`web-next/tests/e2e-fresh/daily-start-website-prompt.spec.ts`, which runs the website prompt's own steps.

## Personal data and erasure (GDPR Art. 17)

Entries are personal (a dentist appointment) and stay on the operator's machine: the plugin store
(`<tenant_home>/plugins/data/daily_start/store.json`, mode 0600), a task per entry in a knowledge base, and the chat
"Daily Start". Console sessions carry no user identity, so no entry names a subject an erasure request could select.
CorvinOS therefore lists the store in `erasure_handlers.UNATTRIBUTABLE_DIRS`: an Art. 17 request reports it as
`not_erasable` (visible on the audit chain) instead of claiming it was erased. To remove data, delete the entries in the
panel ("Remove examples" or the delete button); a deleted entry's knowledge-base task is cancelled, and the knowledge
base keeps its git history, like every other KB change.
