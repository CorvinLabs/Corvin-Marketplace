# ADR-0009 - "Ready" means the console serves its web interface, not only its health check

Status: accepted (2026-12-15), amended 2026-12-16, extends ADR-0002, ADR-0003 and ADR-0008

**Amendment 2026-12-16 (0.5.6).** A fourth cause of a 404 `/console/` was measured in the field: an uninstall that ran while the console was running
deleted its web interface under it (the API kept answering). The verdict now (a) names that cause in the 404 reason; (b) carries `repair: true` for the
kinds a repair run can fix (`build_failed`, `page_missing`, `page_error`, `not_mounted`) when the host can run one - its install folder holds a CorvinOS
checkout - and both hosts then offer **Repair CorvinOS** (the installer in repair mode, ADR-0002 amendment) next to Retry, in the chat and in the console
tab / tool window; a repair run is over only when `/console/` serves (the API answers all along), and the chat never says "ready" or "running" before;
(c) chooses the commands of the next step by platform: Windows never gets `scripts/console-deploy.sh` or `journalctl` (it gets `install.ps1 -Repair` or
the console's error log in `%TEMP%`), macOS gets no `journalctl`. `classifyConsole({..., platform, repair})` and `ConsoleReady.classify(..., platform,
repair)` stay byte-identical (tests/print-console-ready.mjs, 78 cases: three platforms, with and without Repair).

## Context

**Conceptual.** The operator installed the plugin, the console "did not start" and its tab said "Not Found". The plugin had called the console ready when
`/v1/console/healthz` answered 200. That proves a process answers; it does not prove the page a person opens exists.

**Structural.** Measured against a real gateway (`corvin_gateway.app`, the host the `corvin-webui` unit runs) with a sandbox home:
- *No built web interface* (`web-next/dist` absent, autobuild off): `/v1/console/healthz` 200, `/console/` **503** "CorvinOS Console - build failed", and it stays so until a restart.
- *Console failed to import* (an ImportError in any console route module; the gateway mounts the console through an opt-in `try/except`): the gateway's `/healthz`
  answers 200, but `/v1/console/healthz`, `/v1/console/auth/local-login` and `/console/` are all **404 `{"detail":"Not Found"}`**.
- *API-only (headless) mode* (`headless_enabled()`, `mount_static` registers nothing): healthz 200, the chat API works, `/console/` is **404 "Not Found"** - by code
  reading, not measured here.
- A first install still building the SPA answers the API before `/console/` exists.
Through the editor tab's proxy a 404 reaches the iframe unchanged (a console that answers 404 is passed on), so the person saw the console's own `{"detail":"Not Found"}`.
Missing or stale proxy capability is a different answer (403 "forbidden: no capability"), and VS Code does not restore the console tab after a restart (no serializer), so a
stale token cannot be the cause (`tests/console-ready.test.mjs`, proxy test).

**Implementation.** One decision with parts.

## Decision

1. **Ready = `/v1/console/healthz` 200 AND `GET /console/` 200 `text/html`** (redirects followed). One implementation per host, one decision: `shared/client/console-ready.mjs`
   (`classifyConsole`, `probeConsole`) and `ConsoleReady.java` produce the same verdict and the same sentences; `tests/print-console-ready.mjs` and `PrintConsoleReady.java`
   are diffed in `jetbrains/test.sh`.
2. **Three verdicts.** `ready`; `ui_unavailable` (something of CorvinOS answers but the page does not: `page_missing` 404, `build_failed` 503, `page_wrong_type`, `page_error`,
   `page_unreachable`, and `not_mounted` = health not 200 while the gateway's `/healthz` is 200); `down` (nothing answers). `reason` says what was found, `next` what to do
   (restart, rebuild with `scripts/console-deploy.sh`, `journalctl --user -u corvin-webui | grep 'failed to import'`).
3. **Every trigger asks the full question:** the 3-second wait poll after Start/Install, the Open console command, autoSetup's start decision and its wait loop, every chat init
   and, while `ui_unavailable`, a poll every 3 s that recovers by itself. A console that answers without its web interface is **not started a second time** (the old
   `consoleUp` boolean could not tell it from a dead port; the new one is "something answers").
4. **Surfaces.** The chat view receives `state.consoleUi`; the onboarding view shows "The console answers but its web interface is not available" with the reason, the next step and
   Retry - even when the chat is connected - and never says "CorvinOS is ready" nor finishes the Connect step without an explicit `ready`. The VS Code console tab shows the same message
   instead of an iframe and opens the console itself when it serves; the JetBrains console window does so when its page loads with HTTP 4xx/5xx and polls the same check.
5. **The connection row is two dots** (Claude Code, Corvin console), no text, `role="img"` with the sentence as tooltip and `aria-label`. Green only when really working; the
   console's dot needs the chat connected AND `ready`.

## Alternatives considered

- *Fix only the 404 inside the proxy (a friendlier error page):* the page would still be reached by a console that is not ready, and the onboarding would still say ready.
- *Probe `/console/` only when opening the tab:* the onboarding and autoSetup would keep deciding on healthz and could start a second console on a port that answers.
- *Core change (make `/v1/console/healthz` fail when `/console/` is not mounted):* other clients (watchdog, scripts) treat healthz as liveness; changing its meaning is a wider contract.

## Not verified

API-only mode was read from code, not run; the packaged vsix/zip was not built here; headless VS Code gives log evidence only, no screenshot of the tab.
