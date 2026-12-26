#!/usr/bin/env bash
# The navigation suite in the REAL VS Code against a SANDBOX console (Corvin-Knowledge T-0594, CONCEPT-0145):
#   1. a fixture knowledge base and code repository in a fresh temp folder (nav-fixture.mjs kb),
#   2. corvinos-serve on 127.0.0.1:8799 with every state path inside that folder (HOME, CORVIN_HOME, XDG_CONFIG_HOME, the audit anchor
#      key; CORVIN_KB_REPO = the fixture knowledge base; FORGE_ROOT unset) - the operator's console on 8765 is never used,
#   3. a registered project "demo" with its own knowledge base, created through the console's API (nav-fixture.mjs project),
#   4. VS Code's Electron binary with this extension in development mode and vscode/test/nav-suite.js (run.js, CORVIN_E2E_SUITE=nav),
#      headless (no DISPLAY, no WAYLAND_DISPLAY: it never opens on the person's desktop),
#   5. the console stopped by its PIDs (never pkill -f) and the temp folder removed. Only a process whose environment carries THIS run's
#      CORVIN_HOME counts as ours: another sandbox harness on 8799 (the JetBrains one) is neither used nor stopped.
# Usage: VSCODE_BIN=<VS Code Electron binary> KB_SCRIPTS=<Corvin-Knowledge>/scripts CORVINOS_SERVE=<corvinos-serve> bash vscode/test/nav-e2e.sh
#   NAV_E2E_PORT=<port> (default 8799) puts the sandbox console on another port; PYTHONPATH, when set, is handed to the console (to run a
#   CorvinOS worktree's console code before the installed one).
# Exit: the suite's exit code; 2 = refused (the operator's console, or the port taken), 3 = the sandbox console did not start.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
PORT="${NAV_E2E_PORT:-8799}"   # another free sandbox port when 8799 is someone else's (never 8765)
case "$PORT" in 8765|*[!0-9]*|"") echo "[nav-e2e] refused: port $PORT" >&2; exit 2 ;; esac
URL="${CORVIN_URL:-http://127.0.0.1:$PORT}"
case "$URL" in
  *:8765|*:8765/*) echo "[nav-e2e] refused: $URL is the operator's console; the suite runs only against a sandbox console" >&2; exit 2 ;;
esac
# self-check (acceptance criterion of T-0594): the script refuses the operator's console before it starts anything
if [ -z "${NAV_E2E_SELF_CHECK:-}" ]; then
  CORVIN_URL=http://127.0.0.1:8765 NAV_E2E_SELF_CHECK=1 bash "$0" >/dev/null 2>&1
  sc=$?
  if [ "$sc" -ne 2 ]; then echo "[nav-e2e] self-check failed: CORVIN_URL=:8765 gave exit $sc, not 2" >&2; exit 1; fi
  echo "[nav-e2e] self-check: CORVIN_URL=http://127.0.0.1:8765 is refused with exit 2"
fi
if [ "$URL" != "http://127.0.0.1:$PORT" ]; then echo "[nav-e2e] refused: the sandbox console is started on http://127.0.0.1:$PORT only" >&2; exit 2; fi
if ss -ltn 2>/dev/null | grep -q "127.0.0.1:$PORT "; then echo "[nav-e2e] refused: port $PORT is already in use" >&2; exit 2; fi
SERVE="${CORVINOS_SERVE:-$(command -v corvinos-serve || true)}"
[ -x "$SERVE" ] || { echo "[nav-e2e] corvinos-serve not found (set CORVINOS_SERVE)" >&2; exit 3; }
: "${KB_SCRIPTS:?set KB_SCRIPTS to the scripts folder of a Corvin-Knowledge checkout (read only; the engine is copied)}"
NODE="${NODE:-node}"

R="$(mktemp -d "${TMPDIR:-/tmp}/corvinos-nav-e2e.XXXXXX")"
SERVE_PID=""
# Is process $1 OUR sandbox console? Its command line names port 8799 AND its environment carries this run's CORVIN_HOME. Another
# sandbox console on 8799 (a second harness - the JetBrains one uses the same port) is never touched, never used and never stopped.
ours() {
  [ -r "/proc/$1/cmdline" ] && [ -r "/proc/$1/environ" ] || return 1
  tr '\0' ' ' < "/proc/$1/cmdline" | grep -q -- "--port $PORT" || return 1
  tr '\0' '\n' < "/proc/$1/environ" | grep -qx "CORVIN_HOME=$R/home"
}
listeners() { ss -ltnpH "sport = :$PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u; }
stop_console() {
  # by PID: the corvinos-serve parent we started, then the uvicorn child that listens on 8799 - each checked by ours()
  local pids="$SERVE_PID" p
  for p in $(listeners); do pids="$pids $p"; done
  for p in $pids; do ours "$p" && kill "$p" 2>/dev/null; done
  for _ in $(seq 1 30); do
    local left=""
    for p in $(listeners); do ours "$p" && left=1; done
    [ -z "$left" ] && break
    sleep 0.5
  done
}
cleanup() {
  stop_console
  case "$R" in "${TMPDIR:-/tmp}"/corvinos-nav-e2e.*) rm -rf -- "$R" ;; esac
}
trap cleanup EXIT

KB_SCRIPTS="$KB_SCRIPTS" "$NODE" "$here/nav-fixture.mjs" kb "$R" || exit 3
mkdir -p "$R/fh/.config" "$R/home"
( cd "$R" && exec env -i PATH="/usr/bin:/bin" HOME="$R/fh" LANG=C.UTF-8 \
    GIT_AUTHOR_NAME=nav-e2e GIT_AUTHOR_EMAIL=nav-e2e@corvin.local GIT_COMMITTER_NAME=nav-e2e GIT_COMMITTER_EMAIL=nav-e2e@corvin.local \
    CLAUDE_CONFIG_DIR="$R/claude" CORVIN_HOME="$R/home" XDG_CONFIG_HOME="$R/fh/.config" CORVIN_AUDIT_ANCHOR_KEY="$R/anchor.key" CORVIN_KB_REPO="$R/kb" \
    CORVIN_CONSOLE_NO_AUTOBUILD=1 ${PYTHONPATH:+PYTHONPATH="$PYTHONPATH"} "$SERVE" --port "$PORT" --no-browser ) > "$R/console.log" 2>&1 < /dev/null &
SERVE_PID=$!
up=""
for _ in $(seq 1 120); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "$URL/v1/console/auth/whoami" 2>/dev/null || true)"
  case "$code" in 200|401|403) up=1; break ;; esac
  sleep 0.5
done
[ -n "$up" ] || { echo "[nav-e2e] the sandbox console did not start:" >&2; tail -20 "$R/console.log" >&2; exit 3; }
# the console that answers must be the one this run started: a second harness may have taken the port in between (then this run stops,
# before it writes anything into a console that is not its own)
mine=""
for p in $(listeners); do ours "$p" && mine=1; done
if [ -z "$mine" ]; then echo "[nav-e2e] refused: port $PORT answers, but not with this run's console (another sandbox took the port)" >&2; exit 2; fi
echo "[nav-e2e] sandbox console up on $URL (CORVIN_HOME=$R/home)"
"$NODE" "$here/nav-fixture.mjs" project "$R" "$URL" || exit 3

# NAV_E2E_RUN=<runner>: another suite against the same sandbox console (open-run.js: every link to a file)
env -u DISPLAY -u WAYLAND_DISPLAY CORVIN_E2E_HOME="$R/home" CLAUDE_CONFIG_DIR="$R/claude" CORVIN_KB_REPO="$R/kb" CORVIN_URL="$URL" CORVIN_E2E_SUITE=nav CORVIN_E2E_FOLDER="$R/nav.code-workspace" NAV_FIXTURE="$R/fixture.json" \
  "$NODE" "${NAV_E2E_RUN:-$here/run.js}"
rc=$?
if [ "$rc" = 0 ] && [ -z "${NAV_E2E_RUN:-}" ]; then
  # the same suite once more in Restricted Mode (workspace trust on, no prompt): links stay, git history is off
  env -u DISPLAY -u WAYLAND_DISPLAY CORVIN_URL="$URL" CORVIN_E2E_SUITE=nav NAV_TRUST_CASE=1 CORVIN_E2E_FOLDER="$R/nav.code-workspace" NAV_FIXTURE="$R/fixture.json" \
    "$NODE" "$here/run.js"
  rc=$?
fi
stop_console
for p in $(listeners); do if ours "$p"; then echo "[nav-e2e] the sandbox console is still listening" >&2; [ "$rc" = 0 ] && rc=1; fi; done
echo "[nav-e2e] suite exit $rc"
exit $rc
