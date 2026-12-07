# Daily Start - Release Notes

## 1.2.3 - review round 4: numbers in the title stay title, a misspelt day is never another day

Works with the console host of round 3; the round-4 host audits a zone fix once when two panels load at once.

- **Numbers in the title** (R4-B2): `review PR 123`, `Ticket 4711`, `deploy v2`, `fix issue #42`, `3 PRs`, `the Q4
  review`, `tomorrow at 9 to buy 2 apples` are reminders again - 1.2.2 kept 54 of 55 such developer reminders as notes,
  1.2.3 keeps 5 (dotted numbers like `Python 3.12`, `and 1 ...`, `5 minutes of ...`). A number counts as a possible time
  only where a time would stand (next to the time, after `or`/`and`/`at`/`bis`/..., with a unit, `h:mm`).
  `tests/parser_table_r4.tsv` (130 rows) holds 55 developer reminders with their targets.
- **Misspelt day words** (R4-B1): `tomorow`, `morgn`, `Wendesday`, `tommorow`, `tmrw` ... keep the sentence as a note -
  1.2.2 stored "Remind me tomorow at 11" today at 11:00. All 27 822 one-edit variants of 22 day words in 12 shapes: none
  understood (1.2.2: 24 196 at another time). Real words close to a day word are titles after an article (`an die Leute`).
- **No reminder without its time**: `in 30min`, `in 2h`, `@ 9`, `at 9 o'clock` are understood; `in 30m`, `in 2h30`,
  `at ten-ish` and `Christmas Eve` without a preposition are notes (they were reminders without a time).
- **`at 9 to 10` is a span**, not 09:51; `at ten to nine` is still 08:50.
- **Evening** (R4-B3): `um halb 8 an das Abendessen`, `um 8 an den Elternabend`, `at 7 to cook dinner` are notes (were
  07:30 / 08:00 / 07:00); `um 6 ans Frühstück` too (was 18:00). `um 19:30`, `um 8 abends` are understood as before.
- 262-row table of round 3 unchanged except one row that fixed the old behaviour (`tomorrow at 9 to buy 2 apples` is a
  reminder now).

## 1.2.2 - review round 3: a parser that would rather not understand than be wrong, examples in your zone, video in step

Needs the CorvinOS console host of the same review round (`routes/daily_start_api.py`: `POST /sync {"tz"}` fixes
floating examples, the video error's `kind` decides 422/502). With an older console a floating example stays floating
(shown at 15:00 of the server's zone, not written to the knowledge base) until examples are seeded again with a zone.

- **Parser: nothing silently wrong** (R3-B1). 126 new review sentences plus 135 more (daylight saving, the year change,
  midnight, short weekday names, dates, ambiguous days) - `tests/parser_table_r3.tsv`, 262 rows, 0 silently wrong.
  New: `um 18 Uhr 30` / `18 Uhr dreißig`, `halb sieben abends`, `at 6 30pm`, `in 3 hours and 20 minutes` / `in 2
  Stunden und 30 Minuten`, `Mon`/`Tue`/`Thurs`/`Fri`... and `Mo`/`Di`/`Do`... in a time context, `next week Tuesday`,
  `morgen früh um 6` (06:00, was 18:00), `tonight at 1` / `heute Nacht um 1` (01:00 after this evening, was 13:00 or
  01:00 of today), `at 3 in the night`. Kept as a note instead of guessed: a number left in a timed reminder's title (`at
  9 or 10`, `30 minutes before the meeting at 3`, `at 8 am Montag`), dates (`on the 15th`, `am 15.`, `12/24`, `Dec 24` -
  not supported), holidays, events (`before lunch`), periods (`next week`), repetitions (`every Monday`, `mittwochs`),
  ambiguous days (`on Monday` on a Monday, `next Tuesday` on a Monday, `tomorrow night at 2`, `tonight at 5`), a part of
  the day that contradicts the time (`tomorrow afternoon at 9`), and a time explicitly today that has passed (`today at
  9` at 10:00 - it was stored in the past without any mark).
- **Daylight saving** (R3-B6): a time the clock skips (`tomorrow at 2:30am` on 2026-03-29, Europe/Berlin) is kept as a
  note instead of being stored as a time that does not exist; the repeated hour in October is its first occurrence
  (summer time) - documented and tested.
- **Examples from a chat build** (R3-B5): seeded without the person's zone, the example reminder is `floating` - not in
  the knowledge base yet, shown as "15:00, your time" - and `pin_floating(tz)` fixes it where the person is (the panel's
  first load); `state()` adds `floating`. With a zone it is fixed at once, as before.
- **Video errors carry their kind** (R3-B7): `VideoSourceError.kind` is `invalid` or `unreachable`; "The video took too
  long to download" is the source's fault (502), not a bad request.
- **Welcome video** re-rendered (onyx, tts-1-hd): the fourth point of the second slide has its own sentence and beat - it
  rises 0.25 s before it is spoken and takes the highlight (it rose ~0.7 s late, the highlight stayed on point three).

## 1.2.1 - review round 2: status changes where the task lives, one task even after a timeout, a parser that never guesses

Needs the CorvinOS console host of the same review round (`routes/daily_start_api.py`: status changes in `kb.where`,
idempotent creates, `POST /examples {"tz"}`). A plugin older than 1.2.0 on that console gets no knowledge-base writes.

- **Status changes reach the earlier project.** After `kb_project` changed, deleting or finishing an entry whose task
  lives in the earlier project changes it there (still registered, same uid); a project that is no longer registered
  makes the change `detached`, and the panel says so instead of "still to be written". `state()` adds `owed_new`,
  `owed_status`, `owed_status_where`, `status_detached`.
- **One task per entry, also after a timeout or a crash.** The console looks for the entry's key line in the knowledge
  base before writing and after a failed write; it retries a write only for a vanished epic.
- **A reopened entry is never set done** by a later sync.
- **Parser**: `viertel nach/vor`, `dreiviertel`, `quarter past/to`, `half past`, `ten past`, `noon`, `midnight`,
  `in 2 hours` / `in 2 Stunden` (real time across daylight saving), `Friday 3pm`, `tomorrow morning` (and the other parts
  of the day, with documented default hours), sentences that start with a time; `vier` no longer matches inside
  `viertel` (it gave 16:00 and the title "Tel nach neun ..."). A time it cannot place is never guessed: the sentence is
  kept as a note with `understood: false`.
- **Examples** are seeded in the person's time zone (`seed_examples(tz=...)`).
- **Video source**: every receive waits at most for the time left of the 60 s deadline (a trickling server ran 30 s
  past a 3 s deadline); a malformed port, a backslash or percent-encoded separators are refused as invalid (422, not 500).
- **Welcome video** re-rendered: slides and bullets in step with the voice (they lagged about 3 s), the Tasks board
  promised only once the project exists, like the narration.

## 1.2.0 - review round 1: the right knowledge base, one task per entry, English throughout

Needs the CorvinOS console host with `host_api = 2` (`routes/daily_start_api.py` of the same review round); with an
older console the knowledge-base mirror reports itself unavailable instead of writing.

- **No fallback to the tenant's own knowledge base.** Entries go to a task in the project `daily-start` and nowhere
  else; without the project they stay in the plugin (`unavailable`), the panel says how to create it, and they are
  written once it exists. (Before: the operator's Corvin-Knowledge, which is pushed to GitHub.)
- **A task is changed only where it was written.** Each entry records `kb.where` and the task's `uid`; cancel and done
  run only in that knowledge base and only on that task. A task the knowledge base no longer has is `detached`, never
  "done". (Before: switching the target project cancelled the other project's `T-0001`.)
- **One task per entry.** A failed "done" is retried as `done_state: failed`, never by writing a new task; one sync at
  a time per store, results merged into the entry as it is now (a delete or done during the create is carried out).
- **Bounded syncs**: at most 12 knowledge-base operations / 25 s per sync; the rest stays owed (`more_owed`).
- **Parser**: `um 9 am Montag`, `um 3 am Freitag`, `at 5am`, `heute Abend um 8`, `look at two options` are read right
  (table test `test_parser_round1_table`).
- **English**: refusals, chat turn labels, the welcome video (re-rendered, onyx on tts-1-hd); real German labels for
  `lang=de`; the overview greets by the time of day and marks overdue reminders.
- **Video source**: on raw.githubusercontent.com only `/CorvinLabs/`; a total download deadline of 60 s.
- Tests: `tests/test_daily_start.py` (unit); CorvinOS `core/console/tests/test_daily_start_kb_mirror_e2e.py` (real
  knowledge bases).

## 1.1.0 - renamed from Tagesstart

Same plugin under the English name Daily Start (plugin id `daily_start`); a Tagesstart store is copied over once.
