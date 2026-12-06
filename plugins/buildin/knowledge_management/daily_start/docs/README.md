# Daily Start - design

## Data and mirrors

| Place | What | Written by |
|---|---|---|
| `<tenant_home>/plugins/data/daily_start/store.json` (0600, folder 0700) | the truth: entries, flags, idempotency keys, the chat id, the video state | `src/daily_start_core/store.py` (atomic replace; a corrupt file is moved aside as `store.json.corrupt-<ts>`) |
| knowledge base task (one per entry) | title, kind, due time, example flag in the body | the console host: `kb new task` in the project `daily-start` (bound engine, ADR-2316 D8) - nowhere else; the entry records `kb.where` and `kb.uid`. A delete runs `kb task <T> cancelled`, done runs `in_progress` then `done` - only in `kb.where`, only after `kb show <T>` names the same uid |
| chat "Daily Start" (`web_chat/sessions/<sid>.json` + `.turns.jsonl`) | one side turn per command / seed / video | the console host: `chat_runtime.record_side_turn` (passes the pre-spawn gate; a refused text is withheld) |

An entry is saved first; a mirror that fails is marked `pending`/`failed` (or `unavailable` without the project) and
`sync()` (run by every seed, command, done, delete and `POST /daily-start/sync` - the panel's "Retry now") writes what is
owed. A deleted entry stays as a tombstone until its task is cancelled. This makes every step resumable and every repeat
harmless:

* `seed_examples()` creates the starter entries once (stable keys); a run interrupted half-way creates only the missing ones;
* `command(..., request_id=...)` returns the first result for a repeated id instead of a second entry;
* a repeated delete answers `deleted: false`.

Mirror rules (review round 1, 1.2.0):

| Rule | Why |
|---|---|
| No project `daily-start` -> no knowledge base at all; entries `unavailable`, written once the project exists | the tenant's own KB is, for the operator, a repository pushed to GitHub; personal entries stay on this machine and stay erasable |
| A task is changed only in `kb.where` and only when `kb show` names the recorded `uid` (else `KbMismatch`: temporary -> retried; permanent -> `detached`, left alone) | after a switch of the target project, task ids like `T-0001` exist in both KBs; `cancelled` is terminal |
| "resolves to 0" is a task the KB no longer has (`detached`), never "done" | it was read as success |
| An entry with a task is never written again: a failed done is `done_state: failed`, retried | it went back to `failed` and every sync created a new task |
| One sync at a time per store (`mirror_lock`, held by the host across reloads); each result is merged into the entry as it is NOW | parallel syncs wrote duplicates; a delete during the create left the task open |
| One sync does at most `SYNC_MAX_KB_OPS` (12) operations / `SYNC_MAX_SECONDS` (25 s); the rest stays owed (`more_owed`) | 300 entries x a subprocess each blocked one request for minutes |
| The initiative "Daily Start" is matched exactly; an epic only under it | a fuzzy search took "Daily Start planning"; a same-named epic of another initiative was used |

Review round 2 (1.2.1):

| Rule | Why |
|---|---|
| A status change goes to `kb.where` even after `kb_project` changed, when that project is still registered (uid checked as before); a project that is no longer registered makes it `detached` ("no longer exists here") | the change was "temporary" for ever: the entry stayed owed and the panel said "still to be written" (R2-B3) |
| A create is idempotent per entry: the host looks for a task whose body has the line `- daily start id: <entry id>` (the task FILE decides, a title that only mentions the id does not count) before every write and after a failed one; it retries a write only when the cached epic vanished | a `kb new task` that wrote and then timed out, or a crash before the store was saved, made a second task (R2-B6) |
| A reopened entry is never set done: reopening clears a pending/failed done, and a done step whose entry is no longer done is dropped | done, KB error, reopen -> the next sync set the task done anyway (R2-B4) |
| `state()` names what is owed apart: `owed_new` (tasks to write), `owed_status` + `owed_status_where` (changes to make where the task lives), `status_detached` (done entries whose task can no longer be marked done) | the panel said "still to be written to <new project>" for a change owed in the old one |
| A plugin older than 1.2.0 (no `HOST_API`) gets no knowledge-base writes from a current console ("update the plugin") | its `kb_create` result (now a dict) was stored as the task id |
| Examples are seeded in the person's zone (`POST /examples {"tz": ...}`, `seed_examples(tz=...)`) | a UTC server put the 15:00 example at 16:00 in Berlin (R2-B10) |

## The sentence parser (`parse.py`)

Deterministic, German and English; see the module docstring for the full table. Rules worth knowing:
a time without a day is today when still ahead, else tomorrow; a day without a time is 09:00; `um 1`..`um 6` and
`halb drei` without a part of the day are afternoon (14:30), `5am`/`morgens` keeps them early; German `am` before a day
or part of the day (`um 9 am Montag`) is a preposition, never "a.m."; `heute Abend um 8` is 20:00; after English
`at`/`by` a number is a time only before a time-like word or the end (`at nine about ...`, never `look at two options`);
number words end at a word boundary (`vier` never matches the start of `viertel`).

Since 1.2.1 (review round 2, R2-B7): `viertel nach neun` 09:15, `viertel vor zehn` / `dreiviertel zehn` 09:45,
`viertel zehn` 09:15, `zehn nach neun` 09:10, `quarter past nine`, `quarter to ten`, `half past nine`, `ten past nine`;
`noon` / `Mittag(szeit)` 12:00, `midnight` / `Mitternacht` (the coming 00:00); `in 2 hours`, `in 30 minutes`, `in an
hour`, `in half an hour`, `in 3 days`, `in 2 Stunden`, `in einer Stunde`, `in einer halben Stunde` - counted in real
time, so a daylight-saving change in between is respected; a bare weekday before a time or at the start (`Friday 3pm`);
bare `3pm`, `9 Uhr`, `9:30`; parts of the day with these default hours when no time is given: morning / morgens /
vormittags / `morgen früh` 09:00, noon / mittags 12:00, afternoon / nachmittags 15:00, evening / abends / tonight 18:00,
night / nachts 21:00 (with a time they pick the half of the day: `um 2 nachts` 02:00, `um 11 nachts` 23:00,
`um 1 mittags` 13:00). A sentence that STARTS with a time of day or a relative time is a reminder (`In 2 hours call
mum`); a bare day is not enough (`Morgen ist ein schöner Tag` stays a note).

Nothing is guessed: a sentence not understood is kept as a note and the reply says so; a reminder whose time cannot be
placed for certain (`tomorrow at midnight`, two times, `tomorrow in 2 hours`, a time word left in the title) is kept as
a note with the whole sentence and `understood: false` - never a reminder at a wrong time. Tables:
`test_parser_round1_table`, `test_parser_round2_table`, `test_a_time_the_parser_cannot_place_is_never_guessed`.

## Input hygiene (`textsafe.py`)

NFC, control and invisible format characters (bidi overrides, zero-width, BOM) removed, all whitespace (newlines
included) folded to one space; empty and over-long input (command 500, title 200 characters) is refused with a
sentence, never cut. Titles are data everywhere: argv to the KB engine (`--title=<value>`, no shell), safe YAML in
the KB, text nodes in React.

## Welcome video (`video.py`, `assets/daily-start-intro.mp4`)

46 s, English, 1280x720 H.264 + AAC, ~740 KB, rendered with CorvinTV's web-slide renderer and narrated in CorvinTV's
voice (OpenAI `onyx`, `tts-1-hd`) by `scripts/build_intro_video.py` (`--silent` without a key). Since 1.2.1 (R2-B12)
each slide lasts as long as its narration segment (ffprobe), the voice starts 0.7 s after the slide (the title has
landed), the bullets rise when their sentence starts (CorvinTV's cue timeline with hand-written beats, ADR-2245), and
the audio is one track encoded once; `--timing` writes the cues. Checked by transcribing it back (whisper word times:
every bullet appears 0.0-0.3 s before its words; before, 2-4 s after) and by frames of every scene; the second slide
says the Tasks board only "once your Daily Start project exists", like the voice. Sources: `bundled` or an https URL on
`corvin-labs.com` or under `raw.githubusercontent.com/CorvinLabs/` (that host serves every GitHub user; no credentials,
port 443 or none - a malformed port is refused as invalid -, no `..`, no backslash, no percent-encoded `.`, `/`, `\` or
`%` in the path); everything else is refused before a fetch. A fetched file must be an MP4 (`ftyp` box) of at most
50 MB, downloaded within 60 s in total: every receive waits at most for the time that is left (15 s per receive at
most), so a server that trickles a byte at a time is cut at the deadline. A failure
posts a sentence into the chat and the route answers 422 (invalid source) or 502 (unreachable); the chat's video
player shows an error text when the browser cannot play a file (CorvinOS `components/chat/ChatVideo.tsx`).

## Privacy

Entries are personal (a dentist appointment). They stay on this machine: the store, the knowledge base of the project
`daily-start` (a Git repository in the project folder - a cancelled task keeps its history) and the chat. Daily Start
never writes to the tenant's or operator's own knowledge base, which may be pushed to a remote. Audit records carry kinds and counts only, never a
title. The chat side turn is the console's ordinary chat record, erased with the chat. The plugin store has no
per-person key (one operator per tenant); remove it with the plugin data folder.

## Tests

`tests/test_daily_start.py` - unit tests with a fake host (parser table, mirror rules incl. parallel syncs and a delete
during a create, sync budget, host locks), including the adversarial inputs (empty, too long,
Unicode/bidi, injection text), an interrupted seed resumed without duplicates, a missing KB, a corrupt store and
every refused video source, and a real trickling socket cut at the deadline. CorvinOS
`core/console/tests/test_daily_start_kb_mirror_e2e.py` and `test_daily_start_round2_e2e.py` run the real host against
throwaway knowledge bases made by the Knowledge Graph plugin's `kb_init.py`. The fresh-install proof is CorvinOS
`web-next/tests/e2e-fresh/daily-start-website-prompt.spec.ts`, which runs the website prompt's own steps.

## Personal data and erasure (GDPR Art. 17)

Entries are personal (a dentist appointment) and stay on the operator's machine: the plugin store
(`<tenant_home>/plugins/data/daily_start/store.json`, mode 0600), a task per entry in the knowledge base of the project
`daily-start` (only when that project exists), and the chat "Daily Start". Console sessions carry no user identity, so no entry names a subject an erasure request could select.
CorvinOS therefore lists the store in `erasure_handlers.UNATTRIBUTABLE_DIRS`: an Art. 17 request reports it as
`not_erasable` (visible on the audit chain) instead of claiming it was erased. To remove data, delete the entries in the
panel ("Remove examples" or the delete button); a deleted entry's knowledge-base task is cancelled, and the knowledge
base keeps its git history, like every other KB change.
