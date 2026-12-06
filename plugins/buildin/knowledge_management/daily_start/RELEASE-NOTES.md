# Daily Start - Release Notes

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
