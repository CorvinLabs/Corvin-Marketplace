# Daily Start - Release Notes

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
