# ADR-0012 - Ask the console what it can do; the voice and the setup never wait for a button

Status: accepted (2026-12-17) · plugin `integration/ide_chat` 0.6.4
Depends on: ADR-0001 (thin client), ADR-0010 (one voice per turn), ADR-0011 (CorvinOS installs itself)

## Context

**Conceptual.** The extension and the console are installed separately and update on their own clocks, so a new extension regularly meets an
older console. Until 0.6.3 the extension assumed the console knew what it sent. After the install the first impression broke in four places:
a German answer was read with an English accent, the voice summary did not start ("click twice"), the setup waited for Retry, and the player
filled the chat.

**Structural.** The client is shared by both IDEs (`shared/client`); the voice view is shared (`shared/webview`); the setup decision is
`autoSetupPlan` (mirrored in Java, compared byte for byte). A console that does not know a request field either ignores it (the old route took
`lang: "auto"` for an unknown language and used the English voice) or rejects it (422): neither tells the client what happened.

**Implementation.** `GET /v1/console/version` is unauthenticated and cheap.

## Decision

1. **A console lists what it can do** (`features` on `GET /v1/console/version`, append-only names). The client asks once per connection and relies on
   a feature only when it is listed; an absent list is a "no". It never sends a field to a console that did not list it.
2. **Where a feature is missing, the client does the work it can do**: for `voice.tts.lang_auto` it decides the language of the answer from the
   text (same method as the console's detector, all 20 languages, code ignored, "not sure" is null, then the IDE language) and sends a plain code.
   The decision is never hard-coded to a language and never taken from the UI locale when the text names one.
3. **An older console is said once** (per extension version), with the one step that fixes it (restart: the console updates itself after 60 s).
4. **The voice summary is never left behind a button.** A browser refuses sound before the first user gesture; a summary that arrives earlier is
   kept and starts with the next click or key press. A play() interrupted by a newer summary is not an error; a real error names its reason.
5. **The setup decision is made again when its facts change**: the workspace trusted later (`onDidGrantWorkspaceTrust`), and after a failed attempt
   twice more inside the window (1 and 5 minutes), with the hourly limit binding only the attempts of a new start. The pure decision keeps its
   Java mirror: the new input (`scheduledRetry`) defaults to false and no enumerated case changes.
6. **A folder is the project that contains it.** `projectAt` returns the registered project at the folder, else the deepest one containing it.

## Consequences

- A new extension works with every console that answers; the degraded parts are named, not silent.
- The language decision exists twice (console, extension). The word table of the extension is generated from the console's (`scripts/gen-lang-words.py`);
  a drift shows in `tests/lang-detect.test.mjs` against the same sentences the console's HTTP test uses.
- Rejected: asking the console for OpenAPI (it is switched off), probing with a throw-away request (costs a synthesis), sending `auto` and
  checking the answer's header afterwards (the wrong audio is already made).
