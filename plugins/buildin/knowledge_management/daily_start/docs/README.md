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

Review round 3 (1.2.2):

| Rule | Why |
|---|---|
| An example seeded WITHOUT a zone is `floating` (`floating_hour`): not written to the knowledge base, shown as "15:00, your time", fixed by `pin_floating(tz)` - the host calls it on `POST /sync {"tz"}` (the panel's first load), `POST /command` and `POST /examples` with a `tz` (audited as `daily_start.entry_changed`, `to: zone_fixed`); with a zone it is fixed at once | a chat build seeds on the server; a UTC host put the 15:00 example at "Tomorrow 16:00" for a Berlin browser (R3-B5) |
| `VideoSourceError.kind` says whose fault a video failure is: `invalid` (refused before a fetch -> 422) or `unreachable` (allowed, but no usable MP4 -> 502); the host reads the kind, never the sentence | "The video took too long to download" matched a text search for "too long" and was answered 422 (R3-B7) |
| The parser keeps a sentence as a note rather than set a reminder at a time the sentence did not say (see below) | 16 of 126 new review sentences were stored at a wrong time with `understood: true` (R3-B1), e.g. "heute um 18 Uhr 30" at 18:00, "on the 15th at 10" tomorrow, "tonight at 1" 13:00 |
| A time the person's clock skips (daylight saving starts) is not guessed; the repeated hour is its first occurrence | "tomorrow at 2:30am" on 2026-03-29 was stored as 02:30+01:00, a time that does not exist (R3-B6) |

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

Since 1.2.2 (review round 3, R3-B1/B6): `um 18 Uhr 30`, `18 Uhr dreißig`, `halb sieben abends`, `at 6 30pm`, `in 3
hours and 20 minutes`, `in 2 Stunden und 30 Minuten`, short weekday names (`Mon at 9`, `thurs at 9`, `Do um 9`, `am Fr`;
German ones only capitalised, `So` only after `am`), `next week Tuesday` / `Dienstag nächste Woche`, `morgen früh um 6`
06:00, `tonight at 1` / `heute Nacht um 1` 01:00 after this evening, `at 3 in the night` 03:00.

Nothing is guessed - rather not understood than silently wrong: a sentence not understood is kept as a note and the reply
says so; a reminder whose time cannot be placed for certain is kept as a note with the whole sentence and `understood:
false` - never a reminder at a wrong time. That covers (module docstring of `parse.py` for the full list): a number left
in the title of a reminder that has a time (`at 9 or 10`, `30 minutes before the meeting at 3`); time words left over
(`tomorrow at midnight`, `at half nine`, `between 9 and 10`, `at 9 UTC`); dates (not supported: `on the 15th`, `am
24.12.`, `12/24`, `Dec 24`), holidays, events (`before lunch`), periods (`next week`), repetitions (`every Monday`,
`mittwochs`); an ambiguous day (`on Monday` said on a Monday, `next Tuesday` while that Tuesday is this week, `this
Monday` when it is past, `tomorrow night at 2`, `tonight at 5`); a part of the day that contradicts the time (`tomorrow
afternoon at 9`); a time explicitly today that has passed (`today at 9` at 10:00 - decision: not saved rather than marked
overdue, because a reminder that can never ring is useless and "tomorrow" or "pm" would be a guess; the sentence stays
visible as a note); a time skipped by daylight saving (`2:30am` on 2026-03-29 in Europe/Berlin - decision: not moved to
03:30, which would be a guess the reply does not show). The hour repeated when daylight saving ends is its first
occurrence (`fold=0`, +02:00). Tables: `tests/parser_table_r3.tsv` (262 rows: the 127 probe lines of review round 3 and
135 more, incl. daylight saving, the year change and midnight; `test_parser_round3_table`), `tests/parser_table_r4.tsv`
(130 rows, review round 4; `test_parser_round4_table`), `test_parser_round1_table`, `test_parser_round2_table`,
`test_a_time_the_parser_cannot_place_is_never_guessed`.

Since 1.2.3 (review round 4):

- **A number in the title is title, unless it stands where a time would** (R4-B2). Until 1.2.2 every digit in a timed
  reminder's title made it a note - 54 of 55 developer reminders (`review PR 123`, `deploy v2`, `3 PRs`). Now a number
  counts only: right next to the part taken as the time or day (`at 9 to 10`, `tomorrow 10 call the bank`; `_cut`
  leaves a whitespace mark there), after a time cue (`or`, `and`, `at`, `um`, `by`, `bis`, `before`, `after`, `vor`,
  `nach`, `until`, `from`, `between`, `around`, `gegen`, `about` ...; not `to` - `bump node to 22` is a title), with a
  unit or clock word (`30 minutes`, `21h`, `3 o'clock`, `8 Uhr`, `5pm`), as `h:mm`, or at the very end of a title whose
  reminder has a day but no time (`tomorrow call the dentist 10`). A number glued to a token (`v2`, `Q4`, `#42`, `5k`,
  `PR-123`) never counts. Still notes (5 of the 55, `test_round4_developer_reminders_with_numbers_are_reminders`): a
  dotted number (`Python 3.12`, `1.29`, `Raum 2.04` - could be 3:12), `and 1 design doc`, `5 minutes of feedback`.
- **A misspelt day word is a note** (R4-B1). One edit (a letter missing, extra, wrong, two swapped) from `tomorrow`,
  `today`, `tonight`, `heute`, `morgen`, `übermorgen` or a full weekday name - two for names of 8+ letters (`tommorow`)
  - and chat spellings (`tmrw`, `tonite`). Real words that close were measured against `/usr/share/dict/american-english`
  and `ngerman` and are titles after an article (`an die Leute`, `order a sundae`, `die Montage`); without one, first,
  last, after a day preposition or next to the time they may be the day mistyped (`morgan um 11`, `call Morgan`) and stay
  notes. Short names (`Wed`, `Thu`) are not checked - too short to tell. Measured: every one-edit variant of 22 day words
  in 12 sentence shapes (27 822 sentences): 1.2.2 saved 24 196 at another time or without one, 1.2.3 none.
- **English `X to Y` is a span unless it is a clock phrase**: `at 9 to 10` was 09:51; only `five/ten/twenty/twenty-five
  to` an hour that does not follow (`at ten to nine` 08:50) is a time, `at 5 to 6` is a note.
- **Evening and morning things** (R4-B3): a clock time next to an evening thing in the title (`Abend...`, `dinner`,
  `supper`, `Kino`, `cinema`, `movie`, `theater`, `concert`, `party`, `evening`, `night`, `Nacht`, `drinks`) is a note
  when it would be read as a morning hour (`morgen um halb 8 an das Abendessen`), and next to a morning thing
  (`Frühstück`, `breakfast`, `brunch`, `morning`, `aufstehen`, `wecker`, `wake up`, `Morgen...`) when it would be read
  as an afternoon or evening hour (`um 6 ans Frühstück`). Until 1.2.3 a 7-11 o'clock time without a day was "the next
  such hour" on the 24-hour clock - said in the evening, the next MORNING (R5-B2); since 1.2.4 see below.
- Also: `in 30min`, `in 2h`, `in 2 Std.` are relative times; `in 30m` / `in 2h30` are notes (not a reminder without a
  time); `@ 9` is `at 9`; `at 9 o'clock` is 09:00; a holiday without a preposition (`Christmas Eve`, `Heiligabend`,
  `Christmas morning`) is a note; `ans`/`ins` are cut from the title like `an das`.

Since 1.2.4 (review round 5) the parser follows one closed principle instead of a list of cases - five review
rounds each found a new class of silently wrong times (typos, evening hours, dates, numbers). It is written for the
person below and held by a property test over the whole generated language space.

### Reminders that ring for sure

A reminder gets a time only when the parser is sure; otherwise your sentence is kept as a note, word for word, and the
reply says so. You can always see which one happened. To get a reminder that rings, write it like this:

| Part | You write | It means |
|---|---|---|
| Start | `Remind me ...` / `Erinnere mich ...`, or a sentence that starts with the time (`Tomorrow at 9 ...`, `In 2 hours ...`) | a reminder |
| Day | `today`, `tomorrow`, `the day after tomorrow`, `heute`, `morgen`, `übermorgen`; a weekday (`on Friday`, `am Freitag`, `Friday at 3`, `Fri 3pm`); `next week Tuesday` | that day |
| Clock time | `at 3pm`, `at 9am`, `um 15 Uhr`, `um 21:30`, `um 08:00` (a leading zero), `at noon`, `at midnight`, `um Mitternacht` | exactly that time |
| Clock time 1-12 alone | `at 9`, `um 9`, `um 9 Uhr`, `at 9:30`, `um halb 10`, `at quarter past 9` | see "One reading" below |
| Part of the day | `in the morning` / `morgens` (09:00), `at noon` / `mittags` (12:00), `in the afternoon` / `nachmittags` (15:00), `in the evening` / `abends` / `tonight` (18:00), `at night` / `nachts` (21:00) - with a clock time it picks the half of the day: `at 8 in the evening` 20:00, `um 7 morgens` 07:00 | that part |
| From now | `in 20 minutes`, `in 2 hours`, `in 3 hours and 20 minutes`, `in einer halben Stunde`; `in 3 days`, `in a week` | minutes and hours: real time; days and weeks: the same wall-clock time that many days on (also across a daylight-saving change) |

**One reading.** `at 9` has two readings, 09:00 and 21:00. The parser places it only when exactly one can be meant:

- With a later day (`tomorrow`, `Friday`, `übermorgen`) a fixed rule decides: 1-6 o'clock is the afternoon, 7-11 the
  morning, 12 noon - `tomorrow at 9` is 09:00, `Friday at 3` is 15:00. For the other half, say so (`tomorrow at 9pm`,
  `morgen um 21 Uhr`, `morgen Abend um 9`).
- Without a day, or with `today`/`heute`: 1-6 o'clock is the afternoon TODAY when that is still ahead and the night
  hour is gone (`at 3` said at 10:00 is 15:00; `um halb drei` 14:30; `at 12` before noon is 12:00). **7-11 o'clock
  alone is always a note** - said at 18:38, `at 8` may be tonight or tomorrow morning; said at 08:00, `at 9` may be 09:00
  or 21:00. Write `at 8pm`, `um 20 Uhr`, `heute Abend um 8`, `tomorrow at 8` or `um 08:00`.
- A reminder without a day is never moved to tomorrow when its time has passed (`at 3` said at 16:00 is a note); a
  time with one reading is (`um 15 Uhr` said at 16:00 is tomorrow 15:00, `at 9am` said at 10:00 tomorrow 09:00).
- The title must not contradict the half of the day (`at 3 to have breakfast`, `tomorrow at 7 to cook dinner`: notes).

**Always a note** (never a guess): a word that looks like a day or time word but is not one exactly - every word
within two letters of one (one letter for words under 5 letters): `tomrow`, `wensday`, `Donstag`, `evning`,
`nachmitags`, `tmrw`; real words that close stay in the title (`an die Leute`, `fix the light`, `Morgen um 7 joggen`)
unless they stand where the day or time would (`Erinnere mich morgan um 11`, `at 9 in the mourning`, `on Fray at 9`).
Also: two times (`at 9 or 10`, `at 3, 4 at the latest`), a number where a time could stand (`tomorrow call the dentist
10`), a date (`on the 15th`, `am 24.12.`), a holiday, an event (`after lunch`), a period (`next week`), a repetition
(`every Monday`), an ambiguous day (`on Monday` said on a Monday), `tomorrow`/`morgen`/`übermorgen` said between 00:00
and 04:00 (the day that has just begun, or the next? - use the weekday), a time today that has passed, a time the clock
skips when daylight saving starts.

**What "it never guesses a time" covers - and how it is checked.** `tests/test_parser_round5.py` generates the language
space above: every day word (DE/EN) x 12 sentence shapes x hours 1-23 x six times of "now" (00:30, 07:00, 10:00, 13:30,
18:38, 22:30) - 15 276 sentences - plus 762 without a day, plus every typo of every day word within the distance above
(~112 000: one edit with any letter, two edits made of the word's own letters, each in one rotating shape), and holds
the parser to an oracle written from this table: no sentence gets a time the table does not give. Measured with a
wider generator (review evidence `fix-round5-b/scripts/genprobe.py`, two-edit typos also with common letters: 122 653
typos): 1.2.3 stored 31 469 typos and 647 correct sentences at a time the table does not give, 1.2.4 none. Not
covered by the claim: typos further than the distance above (a 4-letter word two letters off a day word is still a
note where the missing day would stand: `Remind me mnay at 3pm`), two typos in one sentence, words the vocabulary does
not list. The
real words are measured (`src/daily_start_core/near_words.py`, generated by `scripts/build_near_words.py` from the
system word lists `american-english` + `ngerman`, 517 + 4065 words; a test fails when it differs).

## Input hygiene (`textsafe.py`)

NFC, control and invisible format characters (bidi overrides, zero-width, BOM) removed, all whitespace (newlines
included) folded to one space; empty and over-long input (command 500, title 200 characters) is refused with a
sentence, never cut. Titles are data everywhere: argv to the KB engine (`--title=<value>`, no shell), safe YAML in
the KB, text nodes in React.

## Welcome video (`video.py`, `assets/daily-start-intro.mp4`)

45 s, English, 1280x720 H.264 + AAC, ~740 KB, rendered with CorvinTV's web-slide renderer and narrated in CorvinTV's
voice (OpenAI `onyx`, `tts-1-hd`) by `scripts/build_intro_video.py` (`--silent` without a key). Since 1.2.1 (R2-B12)
each slide lasts as long as its narration segment (ffprobe), the voice starts 0.7 s after the slide (the title has
landed), the bullets rise when their sentence starts (CorvinTV's cue timeline with hand-written beats, ADR-2245), and
the audio is one track encoded once; `--timing` writes the cues. Checked by transcribing it back (whisper word times:
every bullet appears 0.0-0.3 s before its words; before, 2-4 s after) and by frames of every scene. Since 1.2.2 every
bullet of the second slide has its own sentence and beat ("Read my day aloud reads your day to you. Without a
microphone, everything works by typing."): "No microphone?" rose ~0.7 s after "microphone" with the highlight left on
the bullet before; now it rises 0.25 s before "Without" and takes the highlight; the second slide
says the Tasks board only "once your Daily Start project exists", like the voice. Sources: `bundled` or an https URL on
`corvin-labs.com` or under `raw.githubusercontent.com/CorvinLabs/` (that host serves every GitHub user; no credentials,
port 443 or none - a malformed port is refused as invalid -, no `..`, no backslash, no percent-encoded `.`, `/`, `\` or
`%` in the path); everything else is refused before a fetch. A fetched file must be an MP4 (`ftyp` box) of at most
50 MB, downloaded within 60 s in total: every receive waits at most for the time that is left (15 s per receive at
most), so a server that trickles a byte at a time is cut at the deadline. A failure
posts a sentence into the chat and the route answers 422 (`VideoSourceError.kind == "invalid"`: the source is refused)
or 502 (`"unreachable"`: allowed, but no usable MP4 - also a download that took too long); the chat's video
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
`core/console/tests/test_daily_start_kb_mirror_e2e.py`, `test_daily_start_round2_e2e.py` and `test_daily_start_round3_e2e.py` run the real host against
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
