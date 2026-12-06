# Daily Start

## Try it: the website prompt

Copy this prompt into the chat of a Corvin install (it is the text corvin-labs.com shows at
`journey/try-daily-start/`, Corvin-Website `journey/try-daily-start/prompt.txt`):

```text
Set up Daily Start for me: install it with a few examples, show me the CorvinTV welcome video and try one reminder sentence. Show me a preview first.
```

Corvin's skill `corvin-plugin-from-idea` (CorvinOS `.claude/skills/corvin-plugin-from-idea/`, mode B) first shows a
preview with an invented example and changes nothing until you agree; then it creates the project `daily-start` from
the "Plugin and panel" template, installs and enables this plugin, seeds the starter examples, posts the CorvinTV
welcome video into the chat "Daily Start", runs one example sentence and checks that everything arrived. Every step
can be repeated safely. How it works step by step: [docs/WEBSITE-PROMPT.md](docs/WEBSITE-PROMPT.md).

## Renamed from Tagesstart (1.1.0)

Until 1.0.0 this plugin was called "Tagesstart" (plugin id `tagesstart`, index id
`plugin:buildin-knowledge_management-tagesstart`, routes `/v1/console/tagesstart/*`). 1.1.0 is the same plugin under
the English name "Daily Start": plugin id `daily_start`, index id `plugin:buildin-knowledge_management-daily_start`,
routes `/v1/console/daily-start/*`, audit events `daily_start.*`, package `daily_start_core`. Daily Start replaces
Tagesstart: install it from the marketplace; entries an earlier Tagesstart kept in
`<tenant_home>/plugins/data/tagesstart/store.json` are copied (never moved or deleted) into Daily Start's store the
first time Daily Start is opened. The old Tagesstart registry entry, its project `tagesstart` and its chat
"Tagesstart" are left as they are (an enabled old `tagesstart` record still shows a sidebar entry that opens the generic
plugin page with Disable - disable or uninstall it there). Carried-over tasks stay in the knowledge base they were written
to; tasks in the tenant's own knowledge base are left as they are, because Daily Start no longer writes there (1.2.0).

## What it is

First-party CorvinOS plugin (`buildin`, vetted, no consent needed): a daily helper in the console sidebar.

- **Today's goals, shopping list, reminders, notes** - one field takes a typed or dictated sentence:
  `Remind me tomorrow at nine about the dentist` becomes a reminder for tomorrow 09:00 in the browser's time zone.
  It also knows `at noon`, `at midnight`, `at half past nine`, `at quarter to ten`, `Friday 3pm`, `in 2 hours`, and a
  sentence that starts with a time (`In 2 hours call mum`). German works too (`Erinnere mich morgen um neun an den
  Zahnarzt`, `um viertel nach neun`, `dreiviertel zehn`, `in 2 Stunden`, `Einkaufsliste: Milch, Brot und Eier`,
  `Ziel: 30 Minuten spazieren`, `Notiz: ...`). A part of the day without a time has a fixed hour: morning / morgens
  09:00, noon / mittags 12:00, afternoon / nachmittags 15:00, evening / abends / tonight 18:00, night / nachts 21:00.
  A sentence it does not understand - and a reminder whose time it cannot place for certain, such as
  `tomorrow at midnight` - is kept as a note with the whole sentence, and the reply says so; it never guesses a time.
- **Voice, but never required** - the microphone button uses the console's own dictation (Web Speech API,
  else `POST /v1/console/voice/transcribe`); "Read my day aloud" uses the console's own text-to-speech
  (`POST /v1/console/voice/tts`). Without a microphone or speech provider everything works by typing, and the
  overview is shown as text.
- **One entry, three places** - the plugin's record (the panel), a turn in the chat "Daily Start" (the console's Chats
  list), and a task in the knowledge base of the project `daily-start` (its Tasks board and the Knowledge Graph).
  Without that project NOTHING is written to any knowledge base - in particular never to the tenant's or operator's own
  KB (which may be a repository that is pushed elsewhere): the entries stay in the plugin, the panel says how to create
  the project (ask "Set up Daily Start for me", or create `daily-start` from the "Plugin and panel" template), and they
  are written there once it exists. Deleting an entry cancels its task (`kb task ... cancelled`), marking it done
  moves the task to done - only in the knowledge base the task was written to (also after the setting `kb_project`
  changed, as long as that project is still registered), and only on that task (its uid). Each task is written once:
  its body carries the entry's key (`- daily start id: e_...`), and a write that failed after it happened is found by
  that key, never written twice. Reopening an entry before its task was marked done stops the done; a task already
  done stays done (in a knowledge base done is final). "Retry now" in the panel writes what is still owed and says when
  another update is still running or more is left; the panel tells entries still to write apart from status changes
  still to make in an earlier project, and names finished entries whose task can no longer be marked done.
- **Inhabited from the start** - "Add examples" (or `POST /v1/console/daily-start/examples`, body `{"tz": "<IANA zone>"}`)
  creates six starter entries in the person's time zone, every one titled `Example: ...` and flagged `example`; "Remove
  examples" deletes exactly those.
- **Welcome video** - a short English CorvinTV video (`assets/daily-start-intro.mp4`, rendered with CorvinTV's
  web-slide renderer and narrated in CorvinTV's voice, onyx on tts-1-hd, by `scripts/build_intro_video.py`; each slide
  lasts as long as its narration and its points appear when they are spoken) is put into the chat "Daily Start"; a bad
  or unreachable source shows a sentence in the chat instead of an empty player.
- **Needs a current console** - a plugin older than 1.2.0 on a current console gets no knowledge-base writes at all
  (its entries stay in the plugin, the panel says "update the plugin"); 1.2.x needs the console host protocol 2.

Deterministic: no LLM, no telemetry, no network (except an operator-chosen https video source on corvin-labs.com
or under raw.githubusercontent.com/CorvinLabs/).

| Piece | Where |
|---|---|
| Implementation (parser, store, mirrors, overview, video source rule) | `src/daily_start_core/` |
| Console routes `/v1/console/daily-start/*` (host: KB, chat, audit) | CorvinOS `core/console/corvin_console/routes/daily_start_api.py` |
| Console panel `DailyStartPage` | CorvinOS `web-next/src/pages/daily-start.tsx` |
| Design and decisions | [docs/README.md](docs/README.md), [docs/ADR-0001-console-host-routes.md](docs/ADR-0001-console-host-routes.md) |
| The copyable website prompt that installs it on a fresh system | [docs/WEBSITE-PROMPT.md](docs/WEBSITE-PROMPT.md) |

Tests: `python -m pytest plugins/buildin/knowledge_management/daily_start/tests` (unit, fake host). The host with
real, throwaway knowledge bases: CorvinOS `core/console/tests/test_daily_start_kb_mirror_e2e.py` and
`core/console/tests/test_daily_start_round2_e2e.py`. The end-to-end proof
on a fresh install is CorvinOS `web-next/tests/e2e-fresh/daily-start-website-prompt.spec.ts`. Changes per version:
[RELEASE-NOTES.md](RELEASE-NOTES.md).
