# IDE Chat protocol

## Console API used (CorvinOS, unchanged)

| Call | Purpose |
|---|---|
| `GET /v1/console/auth/local-login` (no redirect follow) | Session cookie `corvin_console_sid` from the 302; loopback peer and Host only |
| `GET /v1/console/auth/whoami` | `csrf_token`, `tenant_id` |
| `GET/POST /v1/console/chat/sessions`, `PATCH/DELETE …/{sid}` | List, create (`{title}`), rename, delete chats |
| `GET …/{sid}/turns?limit=` | History: `turns[].role`, `parts[]` (`kind: text|tool`) |
| `WS …/{sid}/stream` (Cookie header) | Send `{type:user,text,voice_on}`, `{type:cancel}`, `{type:ping}`; receive `ready`, `delta`, `tool_use`, `tool_diff`, `result`, `error`, `notice`, `info`, `btw_status`, `artifact`, `done`, `pong`. Close 4401 = session expired (log in again), 4404 = chat gone |
| `POST …/{sid}/btw` `{instruction, via}` | Note to the running answer |
| `POST /v1/console/voice/transcribe` (multipart `audio`, `lang`) | Speech to text |
| `POST /v1/console/voice/tts` `{text, lang}` | Text to speech (audio body); the console condenses long text |
| `GET /v1/console/healthz` | Poll while installing or starting |
| `GET /v1/console/voice/status`, `GET /v1/console/setup/status` | Readiness of speech engines |
| `GET /v1/console/projects`, `/projects/templates`, `/projects/{id}`, `/{id}/health` | Is this folder a Corvin project, which templates exist |
| `POST /projects/plan`, `POST /projects`, `POST /projects/adopt`, `POST /{id}/repair`, `PUT /{id}/features`, `PUT /{id}/settings` | Set a project up (`settings` with `assistant_access: write` needs `confirm: true`) |
| `POST /projects/{id}/attach {session_id}` | Connect a chat to the project: the assistant then sees its rules and, with write access, its files |
| `POST /v1/console/voice/tts {text, lang, lang_hint?, sid}` | The voice summary; `sid` makes the console keep the audio with the chat. The VS Code extension sends `lang: "auto"`: the console reads the language from the ANSWER text (never the IDE, the operator pin or the user's own words), writes the spoken summary in it, picks the voice for it and reports it in `X-Corvin-Lang` / `X-Corvin-Lang-Source`. `lang_hint` (the IDE language) is only the fallback when the answer names no language; then the configured default, then English. A console without `auto` rejects `lang_hint` (422): the client then sends the IDE language as `lang`, as before. A concrete `lang` is the caller's hint only. The JetBrains host still sends the IDE language |
| `X-Corvin-TTS-Provider/-Voice/-Model/-Last-Resort/-Skipped` (response headers of `voice/tts`) | Which voice spoke and which tiers were passed over and why. The extension compares the voice with the answer's language and explains a wrong-language voice once (`voiceNotice`, ADR-0015). An older console sends none of them: nothing is judged |
| `POST …/{sid}/attachments` (multipart, repeated field `files`, at most 10 files and 50 MB per file per request) | Upload into the chat's working folder; answers `attachments:[{name,size,mime,path}]` with `path` like `attachments/x.csv`; a duplicate name becomes `x_1.csv`. The console needs a `Content-Length` (no chunked body) |
| `GET …/{sid}/workdir/<path>` | A file of the chat's working folder (an upload, a generated image) |
| `GET …/{sid}/tasks?view=summary&limit=N`, `DELETE …/{sid}/tasks/{taskId}` | Background and queued tasks of a chat; cancel one |
| `GET /v1/console/task-tracking/items?scope=project:<id>` | Workbench *Tasks*: one project's board (initiatives, epics, tasks, `rollup`, `external_ref` `kb:<uid>[@<id>]`); read-only |
| `GET /v1/console/plugins/corvin-knowledge/graph?project=<id>` | Workbench *Knowledge*: `entities[{id,label,type,title,status,file}]`, `relations[{from_id,to_id,relation}]`, `repo_path` |
| `GET /v1/console/plugins/corvin-knowledge/doc/<uid>?project=<id>` | The reader: `entity`, `frontmatter` (`paths:`), `markdown`, `outgoing[]`, `incoming[]` |
| `GET /v1/console/plugins/corvin-knowledge/code-anchors?project=<id>&entity=<id or uid>` or `...&repo=<Repo>&path=<url-encoded rel path>` | Line-level navigation (Corvin-Knowledge ADR-2355, CorvinOS with `/code-anchors`): `kb{project, state, rows, dropped, heads, entities, kinds, dangling_total}`, `rows[{e, u, t, r, p, s, n, k, c?, via?, q?, sym?}]` (`s`/`n` first line and count at the index's HEAD, `s = 0` file level; `k` one of declared, mention, blame, evidence, path, touched, strongest first), `truncated`. Exactly one question per request: one entity, or one file (the editor filters the line itself). `state`: `ok`, `missing` (the KB has no index: no rows), `refused`, `too_large`, `error`. Read-only, not audited. The relay admits exactly these two shapes; a `line=` filter or any other parameter is refused |
| `GET /v1/console/plugins/corvin-knowledge/anchors?project=<id>` (`If-None-Match`) | Editor navigation (ADR-2352, CorvinOS with the anchor index): one knowledge base's `kb{project, anchor_repo, graph_state, built_at, entities, anchors, skipped, skipped_reasons{no_path, not_found, outside_kb, not_markdown, too_large, unreadable, frontmatter, duplicate}, capped, error_reason}`, `etag`, `truncated`, `entities[{key, id, type, status, title, realization, former_ids, paths, docs, commits, evidence{call_site, e2e_test, commit, repo} or null, parent, rels{implements, depends_on, supersedes}}]`; ETag `"nav<N>-<16 hex>"` (opaque to the editors), 304 without a body; `truncated: true` = every entity without paths, docs, commits, evidence, former_ids and rels; 404 unknown project (an older console: the editor keeps the P1 behaviour); 422 bad project; 413 index too large even truncated (the editors say so once); 503 + `Retry-After` while another request builds the index and nothing is cached (the editors retry once after the delay, clamped to 1..30 s, and say nothing); a missing graph is 200 with `entities: []`. Read-only, not audited |
| `GET /v1/console/plugins/corvin-knowledge/ide-nav/repos` | Editor navigation: the tenant's repo map `{version: 1, stored, repos[{name, remotes[host/owner/repo], kb}]}` (`stored: false` = a default computed on the fly). Its `PUT` is console-only and never relayed |

Every mutating call carries `x-csrf-token`. The Java client forces HTTP/1.1: the JDK's default h2c
upgrade makes the console answer 400 to a POST with a body.

**Chat limit.** The console keeps at most 50 chats per tenant; creating one at the limit permanently
deletes the oldest chat. The clients therefore create a chat on their own only below 45 chats (several
windows starting together stay below the limit) and otherwise open the most recent one. At the limit,
**New** asks first: the console then deletes its least recently used chat that is not answering
right now (it skips running turns, which the clients cannot see for other windows); the dialog names
the most likely one. Remaining edge: several clients creating at the very same
moment at the limit can still make the console evict a chat; only an atomic "create if there is room"
in the console closes that. The live test suites refuse to run when a test
chat could evict a real one, and never use a chat that existed before the run.

Editor context travels inside the user text, in front of the question:

```
<ide-context>
Active file: src/a.py (python)
Selected text lines 3-9:
```python
…
```
Open editors: src/a.py, README.md
</ide-context>

<question>
```

The selection fence is longer than any backtick run inside the selection; single-line fields have
their line breaks removed; the selection is capped at 20 000 characters and the list at 20 files.

## Host ↔ view messages

View → host (setup and projects): `checkSetup`, `fix {id}` (`claude_install`, `claude_login`, `allow_write`, `recheck`), `api {id, method, path,
body}` (a relay for the console's project and status routes; the host refuses everything outside a fixed allowlist, see
`isAllowedApi`), `projectDone`, `openFolder {path}`.

Host → view (setup and projects): `readiness {items:[{id, label, state ok|warn|todo, detail, action:{id,label}}], workspace:{name,
path, projectId, docsOccupied}}` (`docsOccupied: true` when the folder has its own docs/ with files and is not yet a project with a knowledge base: the project item then explains it and offers `action {id: "recheck", label: "Check again"}`; `fix {id: "recheck"}` recomputes the readiness), `apiResult {id, ok, data | error:{message, detail:{message, reason_class}}}`, `wizard` (open the project assistant).

View → host: `ready`, `send {text, includeContext}`, `cancel`, `btw {text}`, `newChat`,
`switchChat {sid}`, `deleteChat {sid}`, `refreshChats`, `recordStart`, `recordStop`,
`setVoiceOut {on}`, `setContext {on}`, `speak {text}`, `copy {text}`, `insert {text}`,
`openLink {url}`, `moveDocs`, `attachBuiltin`, `openAt {path, line, col, kbProject?, endLine?, anchor?}`, `resolveRef {rid, ref, project?}`, `openDiff {path, diff, truncated, line}`, `gotoSymbol {name}`, `openConsole`, `retry`, `installCorvin` (0.6.3: the setup step - Retry / Install on the setup card; `startCorvin` was removed, see § Automatic setup).

Attachments, media and tasks (the view in `shared/webview` sends and expects these; both hosts implement them):

- View → host: `attachPick {kind: "files"|"folder"}` (the host opens its own file chooser), `attachData {files:[{name, mime, b64}]}` (a drop or
  a paste the page read itself, at most 10 files; an empty file is reported alone as `{name, error: "is empty"}` and the others are still uploaded), `media {id, path}` (a file of the chat's working folder, path like `outputs/chart.png`
  or `attachments/x.csv`), `saveMedia {path, name}` (save a copy; the host opens its save dialog), `cancelTask {sid, taskId}`,
  `send {text, includeContext, attachments:[{name, size, mime, path}]}`: `text` may be empty when there are attachments; the host drops
  every attachment whose `path` is not `attachments/<name>` with a name of 1 to 255 characters in any language and without `/`, `\`, control characters or U+2028/2029 (`isAttachmentPath`). A `mime` outside `^[\w.+-]{1,60}/[\w.+-]{1,60}$` becomes `application/octet-stream` (`safeMime`). When attachments were dropped, the host answers `info {message: "N attachment(s) were not sent: the name was not one the console stores."}`.
- Host → view: `attaching` (an upload the view did not start itself, for example the Project view / Explorer menu or a command: the page then counts "Uploading..." until the `attached` reply), `attached {files:[{name,size,mime,path}], failed:[{name,error}], sid}` (`sid` = the chat the files were uploaded into): **exactly one** per `attachPick`, per `attachData` and per `attaching`,
  also when the person cancels the chooser (`files: [], failed: []`), because the page counts "Uploading..." by these replies;
  `restoreAttachments {attachments:[{name,size,mime,path}], sid}` (a `send` that could not go out because the host is not connected: the already uploaded files stay for the retry),
  `useHere` (view → host, VS Code only: the chat was moved to another surface and this one asks to take over; JetBrains has one chat view and ignores it),
  `mediaResult {id, ok: true, mime, b64}` or `{id, ok: false, error}`; `tasks {sid, now?, tasks?, overview:{<sid>:{running,pending,failed}}}`.
- Prompt on send: `withAttachments(withContext(text, editorContext), attachments)`: the console's block first
  (`[Files in the session workdir — read them with the Read or Bash tool]`, then `- <path> (<KB with one decimal> KB, <mime>)` per file,
  a blank line, the text; only the header when the text is empty). A text that starts with `/` is never wrapped in editor context.
- A folder is flattened into files (`src/app/main.ts` picked as `src` becomes `src__app__main.ts`); links are not followed; `.git`,
  `node_modules`, `.venv`, `venv`, `__pycache__`, `.idea`, `.vscode`, `.gradle` are skipped; at most 200 files, 50 MB per file, an empty
  file is reported as failed ("is empty"); uploads go in groups of ten and one bad file never stops the rest.
- Tasks: the open chat is read every 3 s while it has running or pending tasks, otherwise every 20 s; every other chat every 20 s, one
  request at a time with a short gap; a chat answering 404 is dropped; the open chat's result is posted at once, then the overview; a
  message is posted only when the state changed; nothing is read while the chat is not visible.

Host → view: `state {conn, sid, sessions, recording, transcribing, voiceOut, voiceIn,
includeContext, setup}`, `history {turns}`, `event {event}`, `transcript {text, autoSend}`,
`audio {mime, base64}`, `context {file?, selectionLines, line}`, `prefill {text}`, `error {message}`,
`info {message}`.

VS Code delivers these with `postMessage`; JetBrains injects `window.corvinHostPost(json)`
(JBCefJSQuery) and dispatches `MessageEvent`s into the page (a message over 512 KB, for example a picture, is handed over in pieces as JSON
string literals and parsed once in the page). Both hosts validate every field.

## Onboarding view, connection row, project picker (0.5.3)

- Host → view `state` carries `consoleUrl` (the console address setting, shown in the connection row) and, while offline or while a run is
  busy (0.5.6: a repair runs while the chat may be connected), or after a repair run while the web interface is still missing, `setup`:
  `{canStart, canInstall, autoInstall, busy: null|"confirming"|"installing"|"starting", place, hint, hintKind: "precheck"|"run"|"connection",
  errorKind: "unreachable"|"api"|"address", terminal,
  platform, repair, progress: {checkout, serve, consoleUp}}` (`repair`: the run is / was a Repair CorvinOS run - its view is "Repairing
  CorvinOS", never "ready", and its failure hint is shown with the `consoleUi` verdict) (`errorKind` "api": a console answered but refused or failed the chat's login or
  request, "address": the address setting is unusable; both are shown as a connection error with no button (the host looks again by itself every 15 s), never as a failed setup step;
  a start or install resets it to "unreachable"; the hosts derive it with `errorKindOf` / `CorvinSetup.errorKindOf` from the client's code,
  where a request without an HTTP answer is `timeout` (→ "api": only a console that took the connection and did not answer in time; a
  connect that was refused or timed out is `unreachable`, every attempt of Node's happy-eyeballs AggregateError is read), `tls` (→ "address": the TLS handshake failed, i.e. an https:// address
  whose console speaks plain http, or a certificate problem) or `unreachable` (also an http:// address whose console speaks https: it
  closes the connection without an HTTP answer) by `transportCode` /
  `CorvinClient.transportCode`, compared by `PrintPlans`; an "api" answer counts as CorvinOS's console only when CorvinOS is known to be
  installed (`corvinos-serve` found; a download alone is not enough), otherwise the steps stay open and Install is offered; Repair is offered, and accepted by the hosts, only when the install
  folder holds the download; Install and Start refuse an unusable address before anything runs and keep `errorKind` "address"), plus
  `startedAt` (ms), `auto` (the run is an automatic one) and `target` (the install directory) while a run is busy; `autoInstall` (0.6.3)
  is the automatic setup setting (`corvinos.install.auto` / the JetBrains setting): with it on, the card shows states and no button (never Retry; `needsConsent`, `gaveUp` and `nextAttemptAt` say when the one button "Set CorvinOS up now" appears and when the next automatic attempt comes). `setup` is always
  present in `state` (null unless offline); a view treats a missing `setup` as null unless the console is offline. `hintKind` says what
  the hint is about: "precheck" (nothing ran: git missing, the install folder or the address refused - the welcome stays, no step fails,
  the help says what to fix), "run" (a start or install ended without a console - the step that did not finish fails), "connection" (a
  console answered with an error, see `errorKind`); a host without it is read as "run". Both clients give an
  HTTP error the code `http_<status>` and an unreadable or incomplete answer `bad_answer` (also on the login's whoami), and
  `errorKindOf(code, status)` reads those, and any error with an HTTP status but no code, as "api". Answers of the wrong shape are
  checked, never assumed: a chat without a valid `session.sid` is `bad_answer`, a whoami without a string `csrf_token` is
  `login_failed`, a non-string `tenant_id` is no tenant (identical in Node and Java; `HttpErrorsE2E` runs the table). When the login works but the chat
  cannot be created or opened, the host goes offline with that kind (no button; it looks again by itself); when the console stops (or answers with an error) while a
  chat is connected, the reconnect's login reports "offline" with its error and the host goes offline with it (Retry - it starts or installs - or Install); a view that still gets an `error` while "connecting" after
  a run ends the Connect step as failed with Retry.
  `progress` is file facts the host re-reads with every health poll (3 s): `checkout` = the installer and `.corvin_repo` are in the install
  directory (`installProgress` in `setup.mjs`, mirrored by `CorvinSetup.checkoutPresent`; `PrintPlans` compares both), `serve` =
  `corvinos-serve` found, `consoleUp` = `/v1/console/healthz` answered. `shared/webview/onboard-model.js` turns these facts into the five
  steps, the clock, the "where is the output" line and the buttons; the hosts send no sentences of their own besides `hint`.
- **Ready means the console serves (`consoleUi`).** Host → view `state` also carries `consoleUi`: `null` = the web interface was not asked
  for yet, else `{state: "ready"|"ui_unavailable"|"down", kind, status, reason, next, repair}` (`repair: true` = offer Repair CorvinOS:
  the verdict is one a repair run can fix and the host's install folder holds a CorvinOS checkout; `next` names platform-correct commands -
  never a `.sh` script or `journalctl` on Windows; 0.5.6). A console that answers `/v1/console/healthz` is not
  thereby ready: the host asks `GET /console/` too (`shared/client/console-ready.mjs` `probeConsole` / `classifyConsole`, mirrored by
  `ConsoleReady.java`; `tests/print-console-ready.mjs` and `PrintConsoleReady` are diffed by `jetbrains/test.sh`). **ready** = healthz 200
  AND `/console/` 200 `text/html` (redirects followed). **ui_unavailable** = something of CorvinOS answers but the web interface does not:
  `kind` is `page_missing` (404: the web interface files are missing, API-only mode or not mounted), `build_failed` (503: started without its built web interface),
  `page_wrong_type`, `page_error`, `page_unreachable` (timeout), or `not_mounted` (`/v1/console/healthz` is not 200 but the gateway's
  `/healthz` is: the console failed to import and was left out of the gateway); `reason` and `next` are the sentences (the real reason and the
  next step), made by the host, never by the view. **down** = nothing answers (or what answers is no console). The check runs at every
  trigger that used to ask healthz only: the 3-s wait poll after a start or an install, the Open console command, autoSetup's start decision and its
  wait loop, every chat init (after connecting, and after a failed connect) and, while `ui_unavailable`, every 3 s until it serves (a host
  that finds it served while the chat is offline connects). `onboardingView` then shows "The console answers but its web interface is not
  available" with `reason`, `next`, Retry and (with `repair`) Repair CorvinOS - also while the chat is connected - and never "CorvinOS is ready" or a finished Connect step
  without an explicit `ready`. A console that answers without its web interface is not started a second time. VS Code's console tab shows
  the same message (and polls) instead of an iframe; JetBrains' console tool window does the same when the page loads with HTTP 4xx/5xx.
- **Connection dots.** The connection row is two tiny dots (`#conn-bar`, in the header): Claude Code and the Corvin console, no text. Each
  is `role="img"` with the sentence as `aria-label` and `title`. Green (`ok`) = really working (the console's dot needs the chat connected
  AND `consoleUi.state === "ready"`), amber (`warn`) = connecting/reconnecting or answering without its web interface, red (`todo`) =
  offline/deleted/missing, grey (`unknown`) = not known yet (including a connected chat whose web interface was not yet checked).
- View → host: `installCorvin` without `repair` (0.6.3) is the setup step - Retry (or Install CorvinOS with the automatic setup off) on the
  card: the host runs the decision of § Automatic setup as pressed by the person (it starts the installed CorvinOS, else installs it; with
  the automatic setup off, or in an untrusted / remote window, an installation asks first). `installCorvin {repair: true}` (Repair: the installer again in repair mode, `install.sh --repair` / `install.ps1 -Repair`, on
  the code that is there after a safe fast-forward; the host asks "Repair CorvinOS on this computer?" and waits until `/console/` serves), `showInstaller` (VS Code shows the "CorvinOS install" terminal, JetBrains activates the Run window).
- `readiness` items: the `claude` item carries `version` (from `claude --version`), which the connection row shows next to the console's
  address once connected.
- The project picker in the message box row reads `GET /v1/console/projects` through the `api` relay and posts the existing
  `attachProjectId {pid}` / `detachProject`. A project whose `state` is set and not `ok`/`active`, or whose `attachable` is `false`, is listed
  disabled with its `reason` (or a sentence derived from `state`); the Tasks/Knowledge pin and *Use in this chat* follow the same rule. The
  console's raw refusal ("only a project in state ok can be attached") is shown as a sentence (`humanError`): the host sends the
  project's facts along (`error`/`info` with `project: {id, title, state, reason, stale}`), and the view shows the project's own reason
  first (as the picker does; "yet" only for a pending, not stale project), "still being set up" only for a pending state without a
  reason (or one that only repeats the state), otherwise the state, and without facts the console's text. The search field is a
  combobox (`aria-controls`, `aria-activedescendant` on `proj-opt-<id>` options); Escape anywhere in the popup and focus leaving it close
  it; an open list is drawn again when the chat's project changes and closed when the chat changes.


## What a console can do: GET /v1/console/version (0.6.4, docs/ADR-0012)

`GET /v1/console/version` (no login) answers `{"version": "2.0.0", "features": ["voice.tts.lang_auto", "projects.id_taken_detail"]}`. `features`
lists what this console can do that a client may rely on; a console that predates a feature does not list it, and one that predates the list
sends no `features` at all, so an absent name is a "no". Names are append-only. The client asks once per connection (`consoleFeatures()`).

- `voice.tts.lang_auto`: `POST /v1/console/voice/tts` accepts `lang: "auto"` with `lang_hint`. Without it the client decides the language itself
  (`shared/client/lang-detect.mjs`, the console's own function-word method) and sends a plain code in `lang`; it never sends `lang_hint` to such a
  console.
- `projects.id_taken_detail`: a 409 `id_taken` of `POST /v1/console/projects/adopt` carries `project_id` (who holds the id) and `same_folder`
  (true: it is THIS folder, complete that project; false: another folder holds it, the message names it). Without it the client reads the project
  list and compares paths (resolved, no trailing separator, case-insensitive for a Windows path).

`projectAt(folder)` in the client returns the project registered at the folder, else the one whose folder contains it (the deepest wins).

## Workspace Trust and the automatic setup (0.6.5, docs/ADR-0013)

The extension declares `capabilities.untrustedWorkspaces.supported: "limited"`. The setup decision (`autoSetupPlan`) takes `trusted` as VS Code reports it
(`vscode.workspace.isTrusted`) and a second fact, `workspaceOverlap`, which defaults to `true` (strict: an untrusted workspace stops the setup; the Java
mirror never passes it). The VS Code host passes `false` only after `workspaceOverlap({ folders, paths })` found that none of what would run - the install
folder, the `corvinos-serve` binary, `git` - lies inside a folder that was opened (real paths; Windows without regard to case or separator style). Then an
untrusted workspace is decided exactly like a trusted one. Trusting the workspace (`onDidGrantWorkspaceTrust`) runs the decision again.

What a folder can and cannot do to the setup: it cannot set the paths (`corvinos.install.directory`, `corvinos.consoleUrl`, `corvinos.install.auto` are
machine-scoped and listed in `restrictedConfigurations`) and it cannot change the installer's address (fixed in the extension). It can PUT CODE where the
setup would run it - that is the one case that waits for trust, and the card names the path. VS Code's own limits of Restricted Mode (tasks, debugging,
workspace settings) are untouched; the extension never sets trust itself.

## Automatic setup (0.6.3, docs/ADR-0011)

CorvinOS installs and starts itself with the plugin. There is no Start button and no `startCorvin` message any more.

- **When.** VS Code: 3 s after the extension activates (`onStartupFinished`). JetBrains: when a project opens (`CorvinAutoStart`, a
  `postStartupActivity`), which shows the CorvinOS tool window when there is something to do; its chat panel runs the setup on its first
  offline state. Never later on its own: a console that goes away during the session is said on the card (Retry).
- **The decision** is one pure function, `autoSetupPlan` in `shared/client/setup.mjs`, mirrored by `CorvinSetup.autoSetupPlan` (every
  combination of its facts is compared byte for byte by `tests/print-plans.mjs` / `PrintPlans`). In order: a console answers → nothing;
  setting off → nothing (Retry: `ask`, the confirmed path of 0.6.0); an untrusted workspace or project → nothing (Retry: `ask`); a remote /
  dev-container window or a remote-development backend → nothing (Retry: `ask`); another window or the other IDE runs a setup (the lock) →
  nothing, the card says so and polls; an automatic attempt failed less than `AUTO_RETRY_MINUTES` (60) ago → nothing (Retry does not wait);
  `corvinos-serve` found → start it (`corvinos-serve --no-browser --port <port of the console address>`, detached); git missing → blocked
  (said); the install folder exists and is no CorvinOS checkout → blocked (said, never touched); else install. A start that does not bring
  the console up within `START_WAIT_MINUTES` moves on to the installer (same attempt).
- **Install** is the plan of § Install (`installPlan`, unchanged): `git clone --depth 1` (or the safe fast-forward of an existing checkout)
  and `sh ./install.sh [--with-claude-code]` / `install.ps1 -NoBrowser -Port <n> [-NoClaudeCode]`, in the visible terminal "CorvinOS
  install" (VS Code) or the Run window (JetBrains), without a dialog. `--with-claude-code` is added when the Claude Code CLI is missing
  (Linux/macOS); `install.ps1` cannot install it - the card's readiness check offers it once CorvinOS runs. The folder comes only from the
  machine-scoped setting (default `~/CorvinOS`), quoted for the shell; nothing is taken from the workspace.
- **Shared files** in a per-user folder (`autoStateDir`: Windows `%LOCALAPPDATA%\corvinos-ide`, macOS `~/Library/Application Support/
  corvinos-ide`, elsewhere `$XDG_STATE_HOME/corvinos-ide`, default `~/.local/state/corvinos-ide`; folder mode 0700, files 0600):
  `auto-setup.lock` `{pid, host: "vscode"|"jetbrains", startedAt, token}` - created exclusively; stale when its process ended or after
  `AUTO_LOCK_STALE_MINUTES` (60); a stale lock is moved aside and taken only when the moved file is the stale one that was read; given back
  only by its token. `auto-setup.json` `{attempts, lastAttemptAt, lastError}` - written (atomically) before a run starts (so a window closed
  mid-run also waits its hour), updated with the reason when it fails, removed when a console answers. Both IDEs read and write the same
  files (`AutoSetupE2E`).
- **What the person sees.** Once per installation of the extension / IDE: a non-blocking notification that CorvinOS sets itself up and how
  to turn it off. While it runs: the onboarding view (steps, clock, where the output is) and, in VS Code, a progress notification. When it
  fails: the card with the reason and **Retry** (the only setup button), and a notification (automatic runs only). The sentences of a plan
  that runs nothing come from `autoSetupHint` (mirrored, compared).
- **Opt-out:** `corvinos.install.auto` (machine scope, default `true`; an explicit `corvinos.autoInstall: false` from before 0.6.3 still
  counts while the new one is not set) / Settings | Tools | CorvinOS Chat, "Set CorvinOS up by itself". Off: nothing runs on its own; the
  card offers Install CorvinOS (asks first) or Retry (starts an installed CorvinOS), as in 0.6.0 minus the Start button.

## Cost and efficiency chip

- View → host: `refreshEfficiency {sid}` (the chat came on screen, or an answer finished: coalesced to one ask per 300 ms).
- Host → view: `efficiency {sid, data}`: `data` is the console's `GET /v1/console/chat/sessions/{sid}/efficiency` answer verbatim, or `null` when it
  could not be read (an older console, offline): the chip is then hidden, a figure is never invented. The view drops an answer whose `sid` is not
  the chat on screen. The model is `shared/webview/cost-chip.js` (`chipModel`), pinned by `tests/cost-chip.test.mjs`.
- What the chip shows: **cost** = `cost.total_all_usd`, the CLI's own list-price total of every answer (subagents included, `result.modelUsage` /
  `total_cost_usd` snapshotted per turn by the console) where the answer carries it, the rate-card price of the main loop where it does not;
  `cost.basis` counts which, and a chip over a mixed chat is marked as a lower bound. **Efficiency** = `cache.hit_rate`, the share of the input
  tokens read from the prompt cache. Not included, and said so in the details: delegated ACS workers and the voice-summary calls.

## Settings area and the chat's project

- View → host: `settingsOpen` (the page opened its Settings area), `setLocation {where: "left"|"right"|"editor"}` (VS Code moves the chat
  between its side bars and an editor tab; JetBrains ignores it, the IDE moves tool windows itself), `attachProjectPick` (the person wants to
  choose the chat's project: the host lists the console's projects in its own picker, first entry "No project"), `detachProject` (the chat runs
  without a project).
- Host → view: `settings {location, canPlace, project: {id, title} | null, folderIsProject, hasFolder}`: sent on `settingsOpen` and after every
  change. `canPlace` is true in VS Code and false in JetBrains (the page then hides "Chat opens in"). There is no `canMove` and no `moveChat` any more.
- Console calls: `GET /v1/console/projects/chat-attachment?session_id=` (which project a chat works in), `GET /v1/console/projects`,
  `POST /v1/console/projects/{id}/attach {session_id}`, `POST /v1/console/projects/detach {session_id}`.
- A project the person chose for a chat is remembered per chat (`corvinos.project.<sid>` = project id, or `none`). It REPLACES the automatic
  connection of the open folder's project: the host connects the folder's project only to a chat with no remembered choice and never overrides one.

## Opening files, diffs and symbols from the chat

- View → host: `openAt {path, line, col}` (a file reference in an answer or the context label), `openDiff {path, diff, truncated, line}` (a tool's
  change; `diff` is the console's unified diff, at most 200 000 characters), `gotoSymbol {name}` (a name in an answer; only `[\w$.()]`, the last
  dotted part is searched).
- The host opens only a regular file inside the project folders. A relative path or an absolute path inside a folder works; a `..` part, a path
  outside the folders, a link that leads out, a folder or a missing file is refused with `info {message}` and nothing is opened.
- `openAt` puts the cursor on `line`/`col` (1-based, clamped) and scrolls it to the middle. `openDiff` opens the IDE's own side-by-side diff: the
  right side is the file as it is now, the left side ("before") is rebuilt by applying the hunks backwards to the current file
  (`shared/client/diffmodel.mjs`; the JetBrains port `DiffModel.java` is compared with it byte for byte by `test.sh`). When the diff was truncated or a
  line of the file no longer matches, the host sends `info "The side-by-side view is not available (<reason>); the file is opened at the change."` and opens
  the file at the line instead. `gotoSymbol` opens the IDE's symbol search prefilled with the name.
- Host → view: `context {file?, selectionLines, line}`: `line` is the caret line (1-based); `file` is left out when no file is active.
  `readiness.workspace.canConvert` is true when the folder is local, the project status is known, the folder is not a project yet and its `docs/` is not occupied (and it is not Corvin's own source folder). `readiness.workspace.corvinSource` marks that folder: no setup and no move. The host resolves the folder's project to the console's built-in Corvin project (`builtin: true`, never through `projectAt`), so `projectId` is `corvin`, the chat gets it attached by the normal `ensureAttached` (a choice the person made for this chat still wins), and no banner is shown; only when the console has no usable built-in project (none listed, or `state: pending`) is `projectId` null and the banner offers `attachBuiltin` next to the reason. `moveDocs` renames the person's own `docs/` after a confirmation in the host (never a delete or an overwrite).

## CorvinTV (the video tab)

`caps.video: true` (VS Code) says that the host has the relays below; without it the view hides files, save, delete, posters and the studio.
Jobs, templates, styles, quality and storage go through the `api` relay (`/v1/console/video/...`, allowlisted one by one; deleting is not).

| Direction | Message | Meaning |
|---|---|---|
| view -> host | `{type:"videoMedia", id, jobId, kind?:"poster"}` | The bytes of a finished video, or its first slide; answered with `videoResult {id, ok, mime, b64 \| error}` |
| view -> host | `{type:"videoAttachPick", kind:"files"\|"folder", room}` | Opens the system dialog. `room`: how many attachments still fit (four in all) |
| view -> host | `{type:"videoAttachData", files:[{name,b64}], room}` | Dropped or pasted files |
| host -> view | `{type:"videoAttached", sources:[{name,text,files,truncated}], failed:[{name,error}]}` | Always sent, also for a cancelled dialog. A folder is ONE source; files that may hold secrets are left out and named in `failed` |
| view -> host | `{type:"videoSave", jobId, title}` | Save dialog, then `videoNote {ok, message}` |
| view -> host | `{type:"videoDelete", jobId, title}` | The host asks the person first, then `videoDeleted {jobId}` |
| view -> host | `{type:"openConsole", page:"video", jobId?}` | The console's CorvinTV page on this video |

## Workbench (plugin ADR-0006)

| Direction | Message | Meaning |
|---|---|---|
| host -> view | `{type:"caps", caps:{fullscreen, openKbFile, pickFolder, resolveRef, navChips?}}` | What this host can do; the view hides the rest. `resolveRef: true` (both hosts): the view asks the host's resolver instead of searching itself (see "Navigation" below); `navChips: true` (both hosts): the host answers `navEvidenceGet` and `openEvidence` |
| view -> host | `{type:"wbContext"}` | Asks for the project context |
| host -> view | `{type:"wbContext", attached:{id,title}\|null, folder:{id}\|null, sep}` | The chat's project, the open folder's project, the path separator |
| view -> host | `{type:"api", id:"w<n>", method, path, body?}` | The same allowlisted relay as the setup card; the three GET routes above are added, each with a validated project id |
| view -> host | `{type:"fullscreen"}` | Toggle: editor tab + side bars closed + group maximized, and back |
| host -> view | `{type:"fullscreen", on}` | The state, to every view |
| view -> host | `{type:"openKbFile", project, uid}` | Open an entity's Markdown file; the host finds it via the graph under `repo_path`/`<type dir>`/`file` and opens it only inside that knowledge base and the registered project folder |
| view -> host | `{type:"revealPath", path}` | A folder named in an ADR's `paths:`: shown in the explorer / Project view (inside the open folders only) |
| view -> host | `{type:"openAt", path, line, kbProject?}` | A `paths:` entry of an ADR; resolved inside the open folders only, as every `openAt`. Both hosts honour `kbProject` (see "Navigation" below) |
| view -> host | `{type:"pickParentFolder"}` / host -> view `{type:"pickedParentFolder", path}` | The parent folder of a new project; the view sends `location = <parent><sep><slug>` to `projects/plan` |
| view -> host | `{type:"attachProjectId", pid}` | Use a listed project in this chat (the host checks it is registered) |
| host -> view | `{type:"showView", view:"tasks"\|"kb"\|"projects"\|"newProject"}` | From the commands `CorvinOS: Show the project's tasks` etc. |

**Links to documents (Markdown `[text](target)` in an answer or in the reader).** The view reads the target (`CorvinMarkdown.localTarget`, pure) and a click posts
`openAt {path, line, col?, endLine?, anchor?}` (a folder: `revealPath {path}`; a knowledge id or `corvin://kb/...`: the reader). Read the same on Windows, macOS and
Linux: `src/a.py`, `./a.md`, `../a.md`, `a.py#L42`, `a.py#L10-L20`, `a.py#L5C3`, `a.py:42:7`, `a.md#heading`, `C:\p\a.py:9`, `file:///C:/p/a.py#L3`,
`file:///home/u/a%20b.py`, `vscode://file/...:5:2`; `http(s)`/`mailto` stay `openLink`; any other scheme (`javascript:`, `data:`) and a bare `#heading` stay text.
The VS Code host (`vscode/src/extension.js` `openAt`/`resolveFile`/`findByName`, `vscode/src/doclink.js`) resolves: a relative path below every open folder (`.`/`..`
collapsed lexically; a leading `../` points out of the folder the assistant worked in and is dropped, never followed above an open folder), then as a SUFFIX below the
open folders (`docs/a.md` finds `pkg/docs/a.md`). Several files match: a click asks which one (a quick pick with the folder, never a guess); cancelled = nothing opens and
it is said. `endLine` selects the lines; `anchor` is a heading (GitHub slug, `-1`/`-2` for repeated headings, a heading inside a code fence is none, explicit
`<a name>`/`id`) - an unknown section opens the file at the top and says so. Images, PDFs, notebooks and media open in the IDE's viewer (`vscode.open`), not the text
editor. A missing file or one outside the open folders is always said (`info`). JetBrains: the same view parses the links, its host opens path and line; range, heading
anchor and the pick between several matches are VS Code only. Proof: `tests/link-jump.test.mjs` (click in Chromium -> `onMessage` -> editor model),
`tests/doclink.test.mjs`, and in a real VS Code `vscode/test/links-e2e.sh`.

**Bare file names.** The console shortens the `file_path` of `Read`/`Edit`/`Write` cards to the file name (`_sanitize_tool_input`). `openAt` and `openDiff`
therefore may carry `limits.py`; a host looks it up in the open folders (see ADR-0006 decision 10). For `openDiff` the hunks decide between files of the same name.


## Reference grammar (Corvin-Knowledge ADR-2351)

ONE module decides what text is a reference: `shared/webview/kb-refs.js` (inlined into the webview of both IDEs by `scripts/build.mjs`, copied
byte for byte to `vscode/lib/kb-refs.js` for the VS Code host). `tests/kb-refs-cases.json` pins every form; the JetBrains port
(`jetbrains/.../KbRefs.java`) reads the same file in `KbRefsE2E`, and `jetbrains/test.sh` diffs `tests/print-kb-refs.mjs` against `PrintKbRefs`.
Cost is part of the contract: the path and symbol forms start only where the character before is no path-segment character
(`\w . @ ~ + -`, `/`, `\`, `:`), so a run of them is tried once; the submodule form is computed by a linear walk over the chain of
"segment/" pairs (`submodules()` in both runtimes, exactly the matches of the regex with its folder prefix); in Java the path and symbol
forms are a hand-written scanner (`KbRefs.fileAt`) that gives exactly JavaScript's backtracking result (a trailing `seg/` or `seg\` is
given back: `wrote core/x.py\n` is `core/x.py`) without recursing per segment, and each form has a `StackOverflowError` backstop.
`tests/kb-refs-perf.json` (44 adversarial lines of 100k-320k characters) must stay within its budget in Node (`tests/kb-refs-perf.test.mjs`)
and in Java on a 256 KB stack (`KbRefsPerfE2E`); the case file runs with `-Xss256k`; and `jetbrains/test.sh` runs a random differential
fuzz (`tests/print-kb-refs-fuzz.mjs fuzz`, 50 000 inputs, fixed seed) and the plugin's own lines (`corpus`; with `CORVIN_SRC` also a sample
of a CorvinOS checkout) through both runtimes - the outputs must be byte-identical. `scan(text, {context})` returns `[{start, end, kind, value, ...}]` without overlaps:

| kind | Form | Notes |
|---|---|---|
| `id` | decision, concept, idea, plan, review, note ids (`<PREFIX>-` + 3-5 digits), task/epic `T-`/`E-` + 3-5 digits, initiative `I-` + 2-3 digits | a 3-digit decision id is zero-padded (`ADR-264` -> four digits, as `kb_lib.norm_id`); not inside a word or followed by `-` |
| `qualified` | `corvin://kb/<project>/<id or uid>` | `<project>` = `^[a-z0-9][a-z0-9-]{0,27}$`; `corvin` = the tenant's own knowledge base; a malformed one is masked like any URL |
| `uid` | `kb:<ULID>`, `kb:<ULID>@<id>` (the board's `external_ref`) | a bare 26-character string is never a uid |
| `path` | a file with an extension that contains `/` (or `\`) or carries a line suffix: `:line`, `:line:col`, `#Lnn`, `#Lnn-Lmm` | a `..` part is never a reference; an absolute Unix path is not one either; Windows drive paths are |
| `repoPath` | `repo:<Repo>/<path>[#Lnn[-Lmm] or :line]` | `<Repo>` = `^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`; a trailing `/` names a folder |
| `submodule` | `corvin_decisions/decisions/<decision id>-<slug>.md` | resolves to the entity, not to the copy |
| `symbol` | `path/file.py::name` (pytest-style); with `context: "inline-code"` also a whole inline-code name such as `Parser.run()` | |
| `commit` | `commit:<7-40 lower-case hex>`; a bare SHA only with `context: "commits"` (a `commits:` list, `done_evidence.commit`, a commit message) | |

A URL (any `scheme://...` except a well-formed `corvin://kb/` reference) and a Markdown link target `](...)` are masked: a link target is never a
reference, whatever the link text says. Helpers: `parseRef(s)` (the one reference that is the whole string, or null), `normalise(id)`,
`parseQualified(s)`, `isEntity(r)`.

## Navigation: references in the editor, the resolver, links into VS Code (VS Code host)

Corvin-Knowledge CONCEPT-0146, ADR-2351 (grammar and resolution order), ADR-2353 (navigate only). Implemented in `vscode/src/kbnav.js`, registered
by `activate()` while the setting `corvinos.kbNavigation` is on (default).

- **Data.** Only the console's existing read routes through the relay allowlist: `GET /v1/console/projects` and
  `GET /v1/console/plugins/corvin-knowledge/graph?project=<id>` for `corvin`, the chat's project and every registered project whose folder is
  (or holds, or lies in) an open workspace folder; an explicit `corvin://kb/<project>/` reference reads that project's graph on demand. The index
  lives in memory only. It is read in the background on first use (activation reads nothing), on window focus after 60 s, when the workbench
  reloads a graph (the same GET, fed into the index), and with **CorvinOS: Refresh knowledge-base links**. Providers never call the console.
- **Resolution order for an id** (first knowledge base with a hit wins, the others are named): an explicit qualifier (`corvin://kb/<project>/`,
  `kb:<uid>`); the knowledge base the document belongs to (inside that KB's folder); the KB of the code folder (a registered project's folder,
  then the repo map entry's `kb` for the document's repository, then Corvin's own source checkout -> `corvin`); the project the reader shows /
  the chat is attached to; `corvin`. Within one KB (kb_model.Index.resolve): superseded twins drop out; two live files for one id are
  **ambiguous** and the person picks (a Quick Pick; Go to Definition returns both locations); an id no entry carries resolves through the
  entries renumbered FROM it (the anchor index's `former_ids`, from `renumbered_from`) and the hover says "renumbered from <old id>" - a live
  id always wins over a former one. Both hosts run ONE implementation of these rules per language (`vscode/src/kbresolve.js`,
  `jetbrains/.../KbResolve.java`) against `tests/kb-nav-resolve-cases.json`.
- **Editor.** Document links (Ctrl+click) on ids, qualified ids, `kb:` uids, submodule decision paths, `repo:` paths, paths with a line suffix and
  `file::name` symbols in any `file`, `untitled` or `git` document (not above 1 MB, not minified, not under `node_modules`, `.git`, `dist`);
  `T-`/`E-`/`I-` ids only when a knowledge base knows them. The link target is `command:corvinos.openRef?[{"ref":"<matched text>","from":{"uri":
  "<document>"}}]`, built in `resolveDocumentLink` from the matched text only. Go to Definition: the KB file (line 1), or for a path the file and
  line. Hover: id, type, status, title, knowledge base, "also in" the other knowledge bases, *Open* and *Ask in chat*; KB text is appended as text
  (`&` and `<` escaped too), `isTrusted = {enabledCommands: ["corvinos.openRef", "corvinos.askAbout"]}`, `supportHtml = false`.
  Ctrl+T (workspace symbols) finds KB entries by id or title. **Open the decision behind this line** (`corvinos.decisionForLine`, trusted windows
  only): `git blame --porcelain -L n,n` of the caret line, the ids its commit message names, a pick.
- **A KB file opens** only through the containment rule of `openKbFile` (`kbnav.locateKbFile`): `<repo_path>/<type dir>/<file>` from the graph,
  inside that knowledge base AND inside the registered project folder after following links. A file not on this machine says so; nothing else opens.
- **View -> host `{type:"resolveRef", rid, ref, project?}`** (`ref` at most 200 characters and an entity reference of the grammar, `project` a
  project id). **Host -> view `{type:"refResolved", rid, hits:[{project, key, id, type, title, status}], chosen, ambiguous}`**: `hits` = the
  winning KB's candidates first, then every other KB's; `chosen` = the index to open, `null` when nothing resolved or the person closed the pick
  (two live files: the pick happens in the IDE). The view opens `hits[chosen]` and names the other knowledge bases; a host without
  `caps.resolveRef` keeps the view's own search. The JetBrains host answers it the same way (`ChatPanel` case `resolveRef` -> `KbNav.resolveForView`; the pick is an IDE popup).
- **`openAt {path, line, col, kbProject?}`**: with `kbProject`, a relative path is looked for first in that project's registered folder (for
  `corvin`: an open checkout of Corvin's source); not found there, or an unknown project: the open folders as before, and the host says
  "resolved in the open folders". A path `repo:<Repo>/<path>` opens only in the open folder that is a checkout of `<Repo>` (folder name, then the
  `origin` remote in `.git/config`, read as a file); otherwise one notice and nothing opens.
- **Anchor index (ADR-2352, T-0601).** `GET .../anchors?project=<id>` for every knowledge base in the index, through the relay allowlist with
  `If-None-Match` (`CorvinClient.apiConditional`): a 304 keeps the index; the ETag is remembered in `globalState` but sent only while the matching
  index is in memory (a 304 has no body). The body is checked against the contract (`tests/fixtures/kb_nav/anchors.schema.json`, copied byte for
  byte from CorvinOS `core/console/tests/fixtures/kb_nav/`); an unexpected shape keeps the P1 behaviour. Refetched with the index (first use, focus
  after 60 s, **Refresh knowledge-base links**), on the workbench's graph reload, and 0.8 s after `kb/graph/*.jsonl` of a knowledge base inside the
  workspace changes (`kb index`). Glob semantics are the console's `kb_nav_index.glob_match_any` (`vscode/src/anchors.js`, pinned against the
  console's `glob_cases.json` and python3's `fnmatch`): `fnmatch` on POSIX (case-sensitive, `*` crosses `/`), a trailing `/` names a folder,
  `repo:<Repo>/` selects the repository (`repo:<anchor_repo>/` counts as unqualified). The glob is matched WITHOUT a regex: the pattern
  is parsed exactly as Python's `fnmatch.translate` parses it into one-character tokens and stars and matched with one star back-track
  pointer, O(name x pattern) (`anchors.js` `compileGlob`/`fnmatch`, `KbGlob.fnmatch`; a pattern above 1 024 code points never matches) -
  the regex translation backtracked (`*a` x 10 + `*b`: 50 s). Held to Python by `tests/glob-fuzz.py` (50 000 random pairs, fixed seed,
  in `tests/anchors.test.mjs` and `jetbrains/test.sh`) and to a budget by `tests/kb-nav-glob-perf.json`. JetBrains' list of a glob's files
  (Code Vision *list matches*) does not walk into linked folders and keeps a file only when its real path is inside the folder
  (`ProjectPaths.listGlob`), and checks the chosen file again before it opens it.
- **Which repository a folder is** (the repo map, `GET .../ide-nav/repos`): the folder's git remotes read from `.git/config` (a worktree's `.git`
  file followed; a file read, no process) normalised to `host/owner/repo` and compared with the map's remotes, then a remote's last segment with a
  map name, then the folder name, then the person's pick (**CorvinOS: Choose the repository of a folder for knowledge-base links**, kept in
  `workspaceState`), then Corvin's own source checkout -> the `corvin` KB's `anchor_repo`. A file's place for a knowledge base: unqualified when
  its repository is the KB's `anchor_repo` (or, for a project KB without one, when it lies in the project's registered folder), `repo:<Repo>/<path>`
  in any other named repository; done evidence without `repo` - or whose `repo` is the knowledge base's own repository folder name or the
  knowledge base's id - is relative to the knowledge base's own repository (kb.py's rule; `kbresolve.evidenceBase` /
  `KbAnchorContract.evidenceInKbRepo`, the same cases in both hosts).
- **Line-1 lenses on a code file (T-0601):** "N decisions · M concepts constrain this file: <up to 3 ids>" (`paths:` only - `docs:` stays a
  separate group, ADR-0264; superseded and rejected entries counted apart) -> `corvinos.adrsForFile` (a pick, grouped by knowledge base); "K tasks
  recorded · L inferred" -> `corvinos.tasksForFile` (two labelled groups, never merged: *recorded* = a task's `done_evidence` names the file as
  `call_site` or `e2e_test`; *inferred* = the task or its epic implements a decision whose `paths:` match).
- **A path a knowledge base writes is checked by its text first** (`paths:`, `docs:`, done evidence; `kbresolve.safeKbPath` =
  `KbAnchorContract.safeKbPath`, `tests/kb-nav-path-cases.json`): backslashes read as `/`; refused before any file-system call when the rest
  (after `repo:<Repo>/`) is empty, holds a NUL, starts with `/` or `~` (absolute or UNC - on Windows a `toRealPath()` of `//host/share`
  contacts that host), starts with a drive, has a part with `:`, an empty part inside (`a//b`) or a `..` part. JetBrains'
  `ProjectPaths.resolve` also refuses UNC/drive-relative input by its text and checks an absolute path lexically before following links.
- **References (T-0602):** Shift+F12 on an entity reference: the files its `paths:` name, expanded in its anchor folder (open workspace folders
  only); the `call_site`/`e2e_test` files of its tasks (tasks implementing it, and tasks under epics implementing it); every place the same entity
  is written in the open folders (the grammar, resolved like a link; at most 50 per file; the files are read asynchronously, one at a time,
  so the extension host keeps running and a cancel stops the scan between two files). In that order, at most 500, cancellable. VS Code's
  References view has no group labels. Workspace symbols also find a renumbered entry by its former id.
- **KB-file lenses (T-0603):** on a knowledge-base Markdown file, `paths:` ("open" a file / "reveal folder" for a trailing `/` / "pick a match" for
  a glob, plus a header lens that offers all entries), `docs:` (the same, a separate group) and `commits:` ("Open commit <sha>", trusted windows
  only). The lens command `corvinos.openKbEntry {uri, project, field, index}` carries the entry's POSITION, never its text: the handler re-reads the
  knowledge-base document. A commit opens as one multi-file diff through VS Code's Git extension (`getAPI(1)`: `getCommit`, `diffBetween(parent,
  sha)`, `vscode.changes`; a root commit lists its files with `git diff-tree --root` through the extension's git binary); a SHA the local clone
  lacks says "not in this checkout (fetch?)".
- **Evidence chips on task cards (T-0604):** the host announces `caps.navChips`. View -> host `{type:"navEvidenceGet", project}` when the board
  reads a project's tasks; host -> view `{type:"navEvidence", project, items:{<uid>: {call_site?, e2e_test?, commit?}}}` - per task the file NAMES
  and a 9-character commit id, never a path (sent again when the anchor index changes). A card whose `external_ref` is `kb:<uid>` with an entry
  shows the chips "code", "test", "commit" for the kinds the host listed; a click posts `{type:"openEvidence", uid, kind}` and nothing else.
  **`kind` is one of exactly three words, `call_site` | `e2e_test` | `commit` (the task's `done_evidence` keys)** - the chip LABELS "code" and
  "test" are not kinds, and both hosts ignore any other word (VS Code `anchors.js EVIDENCE_KINDS`, JetBrains `KbAnchorContract.EVIDENCE_KINDS`;
  `tests/anchors.test.mjs` and `KbAnchorContractE2E` compare both lists with the webview's chip list, `vscode/test/nav-suite.js` sends "code" and
  "test" to the real host). The host looks the uid up in its anchor index and opens the file inside its repository's open folder (the KB's own
  repository for evidence without `repo`), or the commit's diff (trusted windows only). The JetBrains host lists no `commit` (no commit diffs
  there), so its cards show "code" and "test" only; an `openEvidence` with `commit` gets a notice. A host without `caps.navChips` gets no chips.
- **Reading the anchor index (both hosts):** the parser requires the contract's fields and types and ignores fields it does not know (the console's
  schema grows additively; a strict reader turned the lenses off when `kb.skipped_reasons` appeared). The ETag is opaque (`"nav<N>-..."`, any
  builder version) and only sent back in `If-None-Match`. `kb.skipped_reasons` (eight counts: `no_path`, `not_found`, `outside_kb`,
  `not_markdown`, `too_large`, `unreadable`, `frontmatter`, `duplicate` - a missing `duplicate` reads as 0) must add up to `kb.skipped` when
  present; `kb.capped` is a count; `kb.error_reason` is any string (`"all_skipped"`, `"budget_exceeded"`, `"graph_unreadable"`, later ones; an
  unknown reason is named in the notice as written, a non-string reads as none - never a refusal) or `null`; a console that predates them gives
  `null`. **Notice:** when `kb.graph_state` is `"error"` (with `error_reason` `budget_exceeded`: "the build exceeded its work budget"), the body
  is `truncated`, the console answers 413, or at least 10 rows (or a quarter of the graph's rows) were skipped, the host shows ONE warning per
  knowledge base and state with the console's reason counts, largest first - the same sentence in both hosts (`anchorsNotice` /
  `KbAnchorContract.notice`, pinned by `tests/kb-nav-notice-cases.json`). A 503 with `Retry-After` is "not ready yet": no notice, the held index
  stays, ONE retry after the delay (`retryAfterSeconds`: whole seconds clamped to 1..30, else 5 - the same cases in both hosts), no further
  retry until an answer arrives. An index in an unexpected form is named once too (VS Code), and the editor then keeps the P1 behaviour.
- **The decision behind a line (T-0605)** also offers every entity whose `commits:` list the blamed commit (an entry may be a 7-40 character
  prefix), labelled "lists this commit".
- **Deep link `vscode://corvinos.corvinos-chat/open?ref=<urlencoded reference>[&project=<id>]`** (`window.registerUriHandler`, activation event
  `onUri`): path `/open` only, query keys `ref` (once, at most 2 048 characters) and `project` (at most once) only. `ref` must be an ENTITY reference
  (an id, `corvin://kb/<project>/...` or `kb:<uid>`): a path, `repo:` path, symbol or commit is refused, so a web page cannot put a workspace file on
  screen. `project` and the project of a qualified reference must be listed by the console for this session (console unreachable: refused). At most
  one link per second. The handler only navigates: it opens the entity's KB file (or the pick between two live files), shows "Opened from a link:
  <ref>" in the status bar for 5 s, then OFFERS the entity's own `paths:` (from the anchor index) as a pick - nothing of them opens unless the person
  picks it -, and never writes, sends a chat message, runs a command, task or process, or changes a setting. Every refusal is
  one notification. The setting off: every link is refused. `vscode-insiders://`, VSCodium and Cursor schemes are not handled (documented gap).

## Attachments: what is left out (amended 2026-12-14)

When a whole folder is attached (picker, Explorer/Project view, a dragged folder, or a folder that is itself named like one), files that may hold
secrets are left out and reported in `attached.failed` with the reason "left out: may hold a secret": folders `.ssh`, `.gnupg`, `.aws`, `.azure`,
`.kube`, `.docker`; files `.env` and `.env.*` (not `.env.example`, `.env.sample`, `.env.template`), `.npmrc`, `.pypirc`, `.netrc`, `.pgpass`,
`id_rsa*`, `id_dsa*`, `id_ecdsa*`, `id_ed25519*` (not `*.pub`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `*.jks`, `credentials.json`,
`service-account*.json`, `.envrc`, `.git-credentials`, `.vault-token`, `application_default_credentials.json`, `.htpasswd`, `.dev.vars`,
`kubeconfig`, `secrets.yaml`, `secrets.yml`, `*.tfvars`, `*.tfvars.json`, `*.tfstate`, `*.tfstate.backup`, `*.ppk`, `*.kdbx`, and the folder `gh`
right below `.config` (names compared without case). A folder that lies INSIDE one of these folders (`~/.aws/sso`) is refused as a whole: every
part of its path counts, not only its own name. The hosts also leave out a file with more than one name on disk (a hard link, where the
platform reports the link count), reported as "left out: a hard link"; a dropped folder in the webview has neither the path above it nor link
counts, so those two checks are the hosts'. The three implementations (VS Code host, JetBrains host, webview) share one case list,
`tests/secret-rule.json`. A single file the person picks is sent: it was chosen on purpose. In PyCharm a file
dragged from the Project view is attached by the host (the embedded browser does not receive such a drop).

View → host `speak {text, id, origin?}`: `origin: false` means the view only watched the turn (docs/ADR-0010); sent only to a host whose
`state` carries `voiceClaims: true`. The answer is `audio {mime, base64, id, autoplay}` or `speakDone {id, failed?}` (`failed`: the
speech engine failed, not: another client speaks it).

`speakDone {id?}` releases the voice summary button; the hosts send it after a speech failure and for a waiting summary that was dropped.

## Sketches: `corvin.drawing` v1 (0.6.31, docs/ADR-0019)

The pencil button next to Files/Folder opens a drawing surface (`shared/webview/drawing-canvas.js`): pen, line, arrow, rectangle, ellipse,
text, six colours, three widths, undo/redo/clear. **Attach sketch** hands the host the usual `attachData` with two files, exactly like a pasted
image: `sketch-<stamp>.png` (`image/png`, what the model sees) and `sketch-<stamp>.drawing.json` (`application/json`, the editable drawing). No
new message type, no new console route; both land in the chat's `attachments/` and go with the next message as chips.

The file format (`shared/webview/drawing-format.js`, own format, not CorvinTV's canvas vocabulary):

```json
{ "format": "corvin.drawing", "version": 1, "width": 960, "height": 600, "background": "#ffffff",
  "strokes": [ { "id": "s1", "tool": "pen|line|arrow|rect|ellipse|text", "color": "#rrggbb", "width": 1-64,
                 "points": [[x, y], ...], "text": "only for text" } ] }
```

Points are integers in the drawing's own pixels, inside `width` x `height` (16-8192). pen takes 1-5000 points, line/arrow a start and an end,
rect/ellipse two corners, text one anchor (its `width` is the font size / 4). Limits: 2000 strokes, 100000 points in total, 500 characters per
text, 2 MB. `validate` names every error at once and repairs nothing; unknown fields are dropped; an invalid sketch is never written.

**The tool as a module (0.6.32).** `shared/webview/drawing-canvas.js` needs only `drawing-format.js` and a container; it sets its own
layout through the CSSOM (works under a style-nonce CSP with no host stylesheet; a host stylesheet only themes the classes
`sketch*`). API: `CorvinDrawingCanvas.mount(container, {width, height, background, doc, onChange})` returns `{element, getDrawing(),
toPng(), save() -> {doc, json, png}, load(doc), setTool(t), undo(), redo(), clear(), isEmpty(), resize(), getScale(), destroy()}`;
`CorvinDrawingCanvas.openDialog({title, attachLabel, id?, attachId?, cancelId?, container?, width?, height?, doc?, onSave, onCancel,
onEmpty})` is the ready-made overlay the chat composer uses. The surface fits the drawing into whatever room its container has (side
bar, editor tab, full screen) at the largest size that keeps its proportions (at most 3x), follows every size change (`ResizeObserver`),
draws at the screen's density, and stores points in drawing units - the saved file and the PNG never depend on the window size.

## Corvin plugins' own windows (0.6.33, docs/ADR-0020; Corvin-Knowledge CONCEPT-0152, ADR-2365/2366)

The extension is the one host for every plugin's declared IDE window (`ide_surface`). Console routes it uses (`shared/client/corvin-client.mjs`):
`GET /v1/console/ide/surfaces` (`ideSurfaces`), `POST /v1/console/ide/surfaces/{id}/invoke` (`surfaceInvoke`), `POST /v1/console/ide/surfaces/import`
(`surfaceImport`, mode `preview` then `confirm` with the previewed `sha256`), `GET /v1/console/ide/surfaces/{id}/export` (`surfaceExport`) and the
skill rating route for a run (`rateRun`).

- **Places.** An editor tab (`WebviewPanel` type `corvinos.surfaceTab`, any number) or one of six side-bar slots `corvinos.surface.1..6` (static in
  `package.json`, hidden until a context key `corvinos.surface.N.used` is set; title set at runtime, the icon is the generic one). `chat_tool` opens the
  window beside the chat for now.
- **Page** (`vscode/media/surface.html`, built from `shared/webview/surface-window.html.tpl` + `surface-window.js`): host -> page `{type:"surface",
  window}`, `{type:"invokeResult", ok, kind, run_id?, learning_skill?, error?}`, `{type:"offline"}`, `{type:"error", message}`; page -> host
  `{type:"ready"}`, `{type:"invoke", plugin, action, values}`, `{type:"rate", plugin, run_id, skill, rating}`. The page calls nothing itself.
- **Spec vocabulary v1** (`shared/webview/surface-spec.js`, `CorvinSurfaceSpec.mount(container, spec, {onInvoke, tools})`): `heading`, `markdown`,
  `text`, `list`, `table`, `field` (`text|textarea|number|select`), `button` (an action id), `image` (`data:` URL), `status` (`info|ok|warn|error`),
  `tool` (a host tool by name; `sketch` = the drawing surface, its value is the `corvin.drawing` document). A broken spec shows an error card.
- **Invoke.** A `chat_prompt` result goes into the chat's message box (`reveal(prompt)`); nothing is sent for the person. With a learning loop the page
  offers a 1-5 rating of that run.
- **IDE control** gains three `layout` actions: `surface.open` `{plugin, place?}`, `surface.focus` `{plugin}`, `surface.close` `{plugin}`.
- **Commands.** "CorvinOS: Open plugin window...", "CorvinOS: Share window..." (saves the console's export), "CorvinOS: Import surface..." (shows the
  console's preview in a modal - what the window shows, every action with its prompt template, editor context, IDE actions, the hash - and installs
  only on Install).

## Navigation in JetBrains IDEs (JetBrains host)

Corvin-Knowledge ADR-2351/2352/2353, tasks T-0608..T-0611; `jetbrains/.../KbNav.java` and its providers, documented in `jetbrains/README.md`.

- **Same contract** for `resolveRef`, `refResolved` and `openAt.kbProject` as the VS Code host above. `openAt` with `kbProject`: for `corvin`
  the folders whose repo-map entry names `corvin` (or a Corvin source checkout), for a project its registered folder - only when that folder
  is, or lies in, a folder open in this window, and a file opens only when an open folder holds it too (`ProjectPaths.resolveConfined`,
  ADR-2353 rule 2); the same confinement holds for the anchor folder of a project knowledge base. Task evidence without a repository opens in
  the knowledge base's own repository, as in VS Code.
- **Evidence chips** (`caps.navChips`): `navEvidenceGet` is answered with `navEvidence` (call site and test file names; no `commit`), and
  `{type:"openEvidence", uid, kind}` takes the same three kinds as VS Code (`call_site`, `e2e_test`, `commit`; anything else is ignored): the host
  looks the uid up in the anchor index and opens the path recorded there inside the open folder of the evidence's repository - never a path from
  the page. `commit`: a notice (commit diffs are a JetBrains gap). The board's chips are refreshed when the board reloads (no push on an index change).
- **Console API used**: the two read rules of ADR-2352 decision 7 are in BOTH allowlists - `GET /v1/console/plugins/corvin-knowledge/anchors?
  project=<id>` and `GET /v1/console/plugins/corvin-knowledge/ide-nav/repos` (`CorvinClient.API_ALLOW` in Java; the JavaScript list in
  `shared/client/corvin-client.mjs`). `ClientE2E` pins that a widened path (`anchors?project=a&x=1`, no project, the `PUT`) is refused. The anchor
  index is read with `If-None-Match` (`CorvinClient.apiGetIfNoneMatch`; a 304 keeps the index in memory).
- **Protocol entry** `jetbrains://<product>/corvinos/open?ref=<entity reference>[&project=<id>]` (`NavProtocolCommand`, `jbProtocolCommand`):
  the rules of the `vscode://` handler above - `ref` an entity reference only, keys `ref`/`project` only (a fragment counts as another key),
  `project` listed by the console, one link per second, "Opened from a link: <ref>" in the status bar for 5 s, one notification per refusal.
  No HTTP handler on the IDE's built-in server.

## Work limits on untrusted text (both hosts)

Knowledge-base entries, model answers and the files of the workspace are untrusted input to code that runs on the VS Code extension host,
in a JetBrains read action or in the chat webview. Every entry point that processes such text has a size gate or a work budget
(review 2026-12-16 rounds 3-6); `tests/kb-nav-worst-case.json` (Node `tests/worst-case.test.mjs`, Java `WorstCaseE2E`),
`tests/kb-refs-perf.json` and `tests/kb-nav-glob-perf.json` hold each to a time budget in both runtimes.

| Entry point | VS Code | JetBrains | Gate / budget |
|---|---|---|---|
| Reference grammar (links, hover, definition, references, annotator, PSI references, documentation, chat linkify) | `kbnav.js` providers, `chat.js` | `KbRefAnnotator`, `KbReferenceContributor`, `KbGotoDeclarationHandler`, `KbDocumentationTargetProvider` | the file at most 1 MiB and not minified (`scannable`), one line at most 20 000 characters for a position lookup; the grammar itself is linear (rounds 3-4, `kb-refs-perf.json`) |
| Glob of a `paths:` entry against a file (line-1 lens, Code Vision) | `AnchorIndex.matching` via `anchorsForFile` | `KbNav.linksForFile` | no regex (round 5); an entry is compiled at most ONCE per index, LAZILY on the first file that needs it (round 8: compiling all of them when the index was read cost 0.15-0.8 GB and 1.4 s on an ~8 MiB index; round 7: 80 000 patterns were recompiled per pass once the cache overflowed) - an all-literal pattern is kept as its string, a glob PACKED in both hosts (one int per token; all classes of a pattern in ONE int array - negated flag, range count, lo/hi pairs - which VS Code kept as an object plus an array per class until round 9, 154 MB on a wildcard-bucket index of class patterns; the literal runs as one string with their end offsets), a compile is charged `COMPILE_COST` = 8 steps per pattern character to the query's budget (one query compiles at most 250 000 characters, ~20 ms), a cheap first/last character check runs before any compile, and at most `MAX_COMPILED_CHARS` = 2 000 000 characters are compiled per index (`AnchorIndex.compiledChars` / `KbGlob.Index`; past it an entry never matches and one notice per knowledge base says so; `tests/kb-nav-worst-case.json` `index`: six ~8 MiB shapes within 64 MB and 200 ms in both runtimes); one step budget per knowledge base and file (`GLOB_STEP_BUDGET` = `KbGlob.STEP_BUDGET` = 2 000 000, a one-off compile charged its length): when it runs out, matching stops, the entries found so far stay and one notice says the list may be incomplete; literal segments are checked first (KMP) |
| Glob expansion (a user's action) | `expandEntry` (at most 2 000 files per entry) from "open one of N", References and the paths offered after a link | `ProjectPaths.listGlob` (one entry per click; at most 50 000 files, 200 hits) | ONE budget of 20 x 2 000 000 steps per user action across all its entries (round 7: it was per entry); "open one of N" runs under a cancellable progress, stops on cancel or an empty budget, keeps what it found and says so; an entry the budget or the file search's cap (`EXPAND_CAP` = 2 000 files; round 9: a full answer was a silent cut) cut short is `stopped` with its reason, never missing (round 8: it was reported as "the path is gone"), and `ProjectPaths.listGlob` returns why a walk stopped (budget, file cap, hit cap) so Code Vision marks the list incomplete instead of "matches no file" |
| Frontmatter lists of a KB file (KB-file lenses, Code Vision) | `KbNav.frontmatterLists` -> `kbresolve.frontmatterLists` | `kbFileEntries` -> `KbAnchorContract.frontmatterLists` | no regex (round 6); the file at most 1 MiB, the first 2 000 lines, a line above 4 096 characters skipped; the same answers in both (`kb-nav-frontmatter-cases.json`) |
| Anchor index body | `parseAnchors` | `KbNav.parseAnchors` | the console caps the body (8 MiB, 413 above); linear; at most 5 000 entries per list; a path entry above 2 048 characters (the console's MAX_STRING_CHARS) is dropped, never cut |
| References text scan | `textOccurrences` | - (JetBrains has no Find Usages on an id yet) | the open folders' files as the file list below gives them (a trusted window: git's own list - round 10: `findFiles` ignored `.gitignore` and searched a silent 5 000 of 203 000 candidates in a CorvinOS checkout); at most 20 000 files (a cut is reported: "only the first 20000 files were searched"), 1 MiB per file, 50 hits per file, 500 in all; async per file, cancellable; without git one notice says the places may include ignored files |
| File list (glob expansion, the paths offered after a link, References, Code Vision glob list) | `kb-walk.js` (`walkFiles`) | `KbWalk` (`ProjectPaths.listGlob`) | ONE design per host, held to `tests/kb-nav-files-cases.json` (round 12: the own `.gitignore` engine of rounds 10-11 was removed). A trusted window, a git work tree and a usable git: `git --literal-pathspecs -c core.fsmonitor=false -c core.hooksPath=<null device> -c core.untrackedCache=false -c protocol.allow=never ls-files -z --stage --cached --others --exclude-standard -- <literal prefix>` - the git executable resolved as an absolute path from PATH outside the open folders (never the current folder), no shell, cwd = the folder, `GIT_*` removed, `GIT_NO_LAZY_FETCH=1`, `GIT_OPTIONAL_LOCKS=0`, 5 s timeout (then the process and everything it started are killed), 32 MiB output cap (a cut is reported) - git's view, tracked-but-ignored files and global excludes included. Submodules (gitlinks) and nested repositories are listed the same way from their own work trees (3 levels; a start inside one goes there; one not checked out is walked and labelled). Names that are absolute, hold `..`, a backslash or a drive prefix are dropped (a hand-made `.git/index` can name anything), and References read only files whose real path lies in an open folder. Guaranteed: ls-files runs no hooks, filters, textconv or diff drivers; the fsmonitor hook is off (`-c` outranks every config file); a partial clone cannot lazy-fetch a missing blob through the repository's transport (upload-pack, ssh command, credential helper) - lazy fetch off and no transport allowed (round 13: a promisor remote ran its upload-pack and `core.sshCommand`). Not guaranteed: what the git binary itself does; included config files are read as data. Tests plant `core.fsmonitor` and promisor remotes (file:// and ssh) with positive controls. Otherwise (Restricted Mode / untrusted project, no work tree, no usable git, failed or timed out) a plain walk: no `.gitignore` parsing, skips only `shared/nav/walk-skip.json` (never-source folders), labelled "may include ignored files", a start folder through a link/junction lists nothing, a start inside a skipped folder says "not looked into", folder links and junctions never entered, at most 200 000 entries. Both: the cancellation token is read before every entry (VS Code yields every 64), at most 2 000 files per glob entry / 20 000 for References / 50 000 for the Code Vision list (cuts reported); a lookup with no progress to cancel (one entry, the paths offered after a link) has a 15 s deadline; only a complete glob lookup says "no file matched" |
| Repository of a folder | `readRemotes` / `normaliseRemote` | `originUrl` / `normaliseRemote` | `.git` file at most 64 KiB, `.git/config` at most 1 MiB, a remote URL at most 300 characters |
| Workspace symbols / Search Everywhere | `provideWorkspaceSymbols` | `KbSearchContributor` | a query of at least 2 characters, at most 100 results; linear in the entries |
| Links into the editor | URI handler | `NavProtocolCommand` | a reference at most 2 048 characters, one link per second |
| Markdown of answers and KB entries (rendered on every streaming update, on history load and in the Knowledge reader) | `markdown.js` (webview) | same | code spans by a one-pass hand scan (CommonMark: a backtick run closes on the next run of the same length; round 7: the regex was cubic, 4 000 backticks 4.7 s); emphasis bodies stop at their own marker; links matched atomically, a target ends at the next `](` (round 6); a heading's closing `#` and the look-ahead over blank lines by hand (round 7: quadratic). `tests/markdown-perf.json`: 27 shapes at the 20 000-character streaming cap within 150 ms each in Chromium |
| Paths a KB writes (`paths:`, `docs:`, evidence) | `safeKbPath` | `KbAnchorContract.safeKbPath` | checked by their text before any file-system call (round 2) |

## IDE control (the assistant steers the IDE)

Three messages on the chat socket (`WS /v1/console/chat/sessions/{sid}/stream`), beside `user|cancel|ping`:

- IDE -> console `{type:"ide_hello", host:"vscode", window, actions:[...]}` on open and whenever `corvinos.ide.control` changes: the actions the IDE
  offers now (none = not connected). `window` is a random id of the IDE window that stays the same across reconnects: when two windows show one
  chat, the console asks the one the person wrote from, else the newest - never the other one in its place.
- console -> IDE `{type:"ide", id, action, args}`: one request; the IDE answers it and no other.
- IDE -> console `{type:"ide_result", id, ok, result | error}` (result at most 1 MB).

The console relays for its `corvin-ide` MCP tool (`POST /v1/console/ide/act`, header `X-Corvin-Ide-Token`, a per-turn token bound to the chat and
minted only while that chat's IDE is connected). A console from before this answers the hello with the error `unknown type: 'ide_hello'`; the
client swallows exactly that, and the IDE then simply is not steered.

| Action | Tier | Arguments |
| --- | --- | --- |
| `ide.info`, `editor.active`, `tabs.list` | read | - |
| `diagnostics` | read | `path?` |
| `file.read` | read | `path`, `startLine?`, `endLine?` (unsaved text included) |
| `file.open` | layout | `path`, `line?`, `col?`, `endLine?`, `preview?` |
| `view.show` | layout | `view`: explorer, search, git, debug, extensions, problems, terminal, output, chat, decision |
| `layout.sidebar` | layout | `side`: left or right, `open?` |
| `layout.panel` | layout | `open?` |
| `decision.layout` | layout | `to`: tab, window or dock |
| `browser.watch` | layout | - |
| `edit.replace` | change | `path`, `startLine`, `endLine`, `text` (whole lines, 1-based, inclusive; not saved) |
| `terminal.run` | danger | `command` (one line, at most 1000 characters) |
| `command.run` | danger | `id`, `args?` (array, at most 1000 characters as JSON) |
| `surface.read` | read | `plugin` - the declared elements of an OPEN plugin window and its `rev` (see "Element control" below) |
| `surface.fill` | change | `plugin`, `element`, `value`, `rev` |
| `surface.press` | danger | `plugin`, `action`, `rev` |
| `surface.tool` | read for `get`, change otherwise | `plugin`, `element`, `op`, `args?`, `rev` |

### Element control of plugin windows (ADR-2367)

Corvin operates what a plugin window DECLARES - a field by its `id`, a button by its declared `action`, a tool element by its `id` and an
operation its tool offers - never a selector or a coordinate, and never `frame` pages, the rating, the AI notice, dialogs or the chat's
own input and send (none of them is a declared element of any window). An author excludes an element with `agent: false`, the whole
window with `agent_control: false`; a field with `sensitive: true` is written but never read back (`surface.read` says only `filled`).

- Host -> page `{type:"control", id, op:"read"|"fill"|"press"|"tool", args}`; page -> host `{type:"controlResult", id, ok, result|error}`.
  The host answers the console only after the page confirmed (5 s; no confirmation = not applied). The page flashes the element and
  shows "Corvin filled ..." in its status line.
- `rev`: a hash of the window's current declaration from `surface.read`; a change with another `rev` is refused ("read it again").
- Checked BEFORE the question: an open spec/tool window, not excluded, the element exists and is open to Corvin, the value fits the field
  (text length, number, one of the options), a drawing to load is a valid `corvin.drawing`.
- The question names the window, its plugin id and origin, and shows the full value; for `press` every value the action sends (a sensitive
  field only as "sent, not shown"). A `community` window (every imported file) is asked every time; `builtin`/`vetted` windows may be
  allowed "for this chat", per window and separate from file edits. A press is asked every time.
- `press` runs the window's action exactly as a click (only the inputs the action declares are sent): the console audits
  `ide.surface.invoke` before it runs, a `chat_prompt` lands in the chat's input box - sending stays with the person.
- Host tools offer `controls()` (operations with their tier) and `control(op, args)`; the sketch: `get`, `load {drawing}`, `clear`, `undo`.
- The console audits every element action as `ide.action` with `trigger` = `<plugin>/<element>` and the outcome - never a value.

### Console panels as windows (0.6.44, docs/ADR-0028; Corvin-Knowledge ADR-2368)

- Catalog: `GET /v1/console/capabilities/manifest` -> `panels_catalog {panels: [{id, title, route, group, icon, source: core|plugin,
  element_kind?, ide, sensitive}], reason}`. It is the served build's `dist/panel-catalog.json` (from NAV_GROUPS) plus plugin panels,
  gated for the session; read when the chat connects and when `corvinos.consolePanels.allow` changes.
- A window (`corvinos.consolePage`) loads `<pass-through>/__ide/enter?t=<token>&to=/console/app/<route>?embed=1` - the console page without
  its sidebar and header; the pass-through (console-proxy.js) is its own and lives while a console window is open.
- `ide: false` -> never listed; `sensitive: true` -> listed only when its id is in `corvinos.consolePanels.allow`. Hidden tabs keep no page;
  at most 6 windows (the 7th closes the one hidden longest). Not reachable by element control.
- The CorvinOS Settings window receives `{type:"schema", groups, console: {core, plugins}}` and sends `{type:"openConsolePanel", id}`.
- Each catalog entry carries `frame_origins` (loopback only). Every HTML page the window's pass-through serves gets a second CSP,
  `frame-src 'self' https: <frame_origins of the offered panels>; child-src ...`, so a console page in VS Code can frame no other
  server on this computer (0.6.45).
- The chat's popup sends `{type:"openSettings"}` (its only way to settings); it no longer carries `setLocation` controls.
- Look (0.6.47, docs/ADR-0030): a console window's webview sends `{type:"corvin-ide-colors", colors, look: "vscode"|"classic", font:
  {family, size}}` to its page (ADR-0008's message plus two fields). The injected `console-theme.js` sets `html[data-ide-look]`; "vscode"
  adds a scoped stylesheet. The window's bar switch flips it and tells the extension `{type:"look", look}`. A classic window is keyed
  `<id>#classic`.
- Element control (0.6.52, docs/ADR-0031; Corvin-Knowledge ADR-2370): `surface.open|read|fill|press` with `plugin: "console:<panel-id>"`.
  Only the catalog's build-time `elements` of that panel (`{id: "<panel>.<element>", kind: field|button, label, safe}`) exist.
  - Extension -> webview -> page: `{type:"corvin-ide-control", id, op: read|fill|press, element?, value?, elements}`.
  - Page -> webview -> extension: `{type:"corvin-ide-control-result", id, ok, result|error}`. The webview forwards requests to the page
    and only answers back.
  - The page acts on exactly one element React rendered with that `data-ide-el`; a fill or press is sent once.
  - Sensitive panels (`bound: sensitive`) and the console chat (`bound: chat_send`) are refused before anything else.
  - Questions, grants, autonomy levels and bounds are those of plugin windows. The audit trigger is `console:<panel>/<element>`.

### Autonomous control (0.6.43, docs/ADR-0027; Corvin-Knowledge ADR-2369 + Amendment 1, CONCEPT-0153)

`corvinos.ide.autonomy` (`off` default | `fill` | `press`) chooses a level; nothing runs without a question until the PERSON arms it with
`corvinos.autonomy.arm` (status bar, palette; 15 min / 1 h / 4 h / 8 h, at most 480 min) for the chat of this window. Never armed by a
message: the chat page can only send `{type:"autonomyStop"}`, and `command.run` refuses every `corvinos.*` command. In memory only - a
restart, another chat, a change of `ide.autonomy` or `ide.control`, the end of the time, Stop (status bar, chat band, `Ctrl+Alt+Escape`)
or three refused/failed actions in a row end it. Needs `ide.control` = `ask` and a trusted workspace.

| Armed level | Runs without a question | Still asked |
|---|---|---|
| `fill` | `surface.fill` (not a sensitive field), `surface.tool` changes - in any declared window | every press, sensitive fields, file edits, terminal, commands |
| `press` | the above, plus `surface.press` in a `builtin`/`vetted` window when the action is `chat_prompt` (fills the chat's input only) or declared `safe: true` | presses in `community` (imported) windows, any other action, as above |

Absolute on every level, also unarmed - refused WITHOUT a question, with a `bound` code: the chat itself (`plugin` `corvinos*`, `chat`,
`side-chat`: input, send, rating) and every chat send command (`corvinos.*`, `workbench.action.chat.*`, `workbench.panel.chat*`,
`inlineChat.*`, `chat.*`, `interactive.*`) -> `chat_send`; a button whose action id or label holds a whole word of a rating (`rate`,
`rating`, `feedback`, `thumbs`, `helpful`, `stars`, `upvote`, ...) -> `rating`, or of a consent (`consent`, `agree`, `license`/`licence`,
`install`, `import`, `disclosure`) -> `consent`; a non-spec/tool window -> `frame`; `FORBIDDEN_COMMAND` -> `forbidden_command`.

- Console -> IDE: every `{type:"ide"}` carries `origin: "this_window"` (the person wrote this turn in this window - recorded when the turn's
  token is minted) or `"other"`; only `this_window` may skip the question.
- IDE -> console: `ide_result` carries `mode` (`asked` | `autonomous` | `refused` | `direct`) and, for a refusal, `bound`; the console keeps
  only these closed codes and records them on `ide.action` (`autonomous` = not individually confirmed) and a refusal as
  `ide.autonomy.refused`. `{type:"ide_autonomy", event:"armed"|"disarmed", level, minutes|reason}` -> `ide.autonomy.armed` / `.disarmed`.
- At most 30 autonomous actions a minute; more are asked. Every autonomous action and refusal is written to the output channel "CorvinOS
  autonomous actions" (action, target ids, outcome - never a value).

- read and layout need the setting `view` or `ask`; change and danger need `ask` and a trusted workspace, and the person's yes: a change may be
  allowed for the chat (except in files that make something run: `.vscode`, `.git`, `.github`, ...), a danger is asked every time.
- A request is validated before the question; the question shows all of what will run, and what cannot be shown in full (too long, a newline,
  invisible characters) is refused. One question at a time.
- After the yes everything is checked again: an answer after 140 s (the console gives up at 150 s), on a socket that is gone, with the setting
  switched off or a file that changed meanwhile, does nothing.
- Paths must lie in an open folder, links resolved; the active file, tabs and problems outside the folders are not told.

The browser view (`src/browserview.js`) reads `GET /browser/sessions`, `/browser/{sid}/actions?since=` and `/frame.jpg`, and posts
`/browser/{sid}/pause`, `/close` and `/confirm` with the chat's own login. It opens when a `tool_use` of `corvin-browser` arrives.
