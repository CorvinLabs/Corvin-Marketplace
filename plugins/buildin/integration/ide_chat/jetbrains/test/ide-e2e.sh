#!/usr/bin/env bash
# Knowledge-base navigation in a REAL PyCharm on a PRIVATE display against a SANDBOX console (Corvin-Knowledge T-0608..T-0611,
# CONCEPT-0145). Every state path of the run lives in one fresh temp folder; nothing of the person's IDE, console or desktop is used:
#   1. the fixture of the VS Code navigation suite (vscode/test/nav-fixture.mjs kb), plus the anchors this run needs (jb-fixture.mjs),
#   2. corvinos-serve on 127.0.0.1:8798 (JB_E2E_PORT; 8799 belongs to the VS Code suite) with HOME, CORVIN_HOME, XDG_CONFIG_HOME and an absolute CORVIN_AUDIT_ANCHOR_KEY inside that
#      folder, CORVIN_KB_REPO = the fixture knowledge base, FORGE_ROOT unset; the operator's console on 8765 is refused,
#   3. the registered project "demo" and the tenant's repo map (fixture-code -> corvin) through the console's own API,
#   4. Xvfb on a free display (xvfb/xdotool/libxdo3 fetched with `apt-get download` + `dpkg-deb -x` when absent - no root),
#   5. PyCharm (IDE_HOME) with its own idea.properties (config/system/plugins/log in the temp folder), the plugin ZIP extracted into its
#      plugins folder, -Dawt.toolkit.name=XToolkit and WAYLAND_DISPLAY unset (JBR otherwise opens on the person's Wayland desktop: the
#      run stops when idea.log does not say "toolkit: XToolkit"), and -Dcorvinos.nav.e2e=true (the plugin logs the selected editor and
#      the caret's screen position so xdotool can aim),
#   6. the steps below, each proven by an idea.log line the plugin's navigation code writes and a screenshot (ffmpeg -f x11grab),
#   7. PyCharm, the console and Xvfb stopped by the PIDs this run started (each checked by its /proc cmdline; never pkill -f).
#
# Usage: KB_SCRIPTS=<Corvin-Knowledge>/scripts CORVINOS_SERVE=<corvinos-serve> PLAYWRIGHT_DIR=<dir with node_modules/playwright-core>
#        [IDE_HOME=<PyCharm>] [JB_PLUGIN_ZIP=<zip>] [JB_E2E_OUT=<folder for screenshots and the log>] [JB_E2E_WAIT=<s to wait for the port>]
#        JB_E2E_COST_CHIP=1  (with CORVINOS_SERVE = a wrapper that starts core/console/tests/cost_sandbox_console.py on --port): also proves the cost chip in the real chat view
#        bash jetbrains/test/ide-e2e.sh                     the real-IDE run
#        bash jetbrains/test/ide-e2e.sh --console-only CMD   the same sandbox console and fixture, then CMD (e.g. jetbrains/test.sh)
# Exit: 0 all steps passed; 1 a step failed; 2 refused (8765, port taken); 3 the sandbox, the display or the IDE did not start.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
plugin="$(cd "$here/../.." && pwd)"
PORT="${JB_E2E_PORT:-8798}"   # 8799 is the VS Code navigation suite's sandbox port: the two runs never share a console
URL="${CORVIN_URL:-http://127.0.0.1:$PORT}"
case "$URL" in
  *:8765|*:8765/*) echo "[jb-e2e] refused: $URL is the operator's console; the run uses a sandbox console only" >&2; exit 2 ;;
esac
if [ -z "${JB_E2E_SELF_CHECK:-}" ]; then
  CORVIN_URL=http://127.0.0.1:8765 JB_E2E_SELF_CHECK=1 bash "$0" >/dev/null 2>&1
  sc=$?
  if [ "$sc" -ne 2 ]; then echo "[jb-e2e] self-check failed: CORVIN_URL=:8765 gave exit $sc, not 2" >&2; exit 1; fi
  echo "[jb-e2e] self-check: CORVIN_URL=http://127.0.0.1:8765 is refused with exit 2"
fi
case "$PORT" in 8765|*[!0-9]*|"") echo "[jb-e2e] refused: port $PORT" >&2; exit 2 ;; esac
if [ "$URL" != "http://127.0.0.1:$PORT" ]; then echo "[jb-e2e] refused: the sandbox console is started on http://127.0.0.1:$PORT only" >&2; exit 2; fi
waited=0
while ss -ltn 2>/dev/null | grep -q "127.0.0.1:$PORT "; do
  if [ "$waited" -ge "${JB_E2E_WAIT:-0}" ]; then echo "[jb-e2e] refused: port $PORT is already in use" >&2; exit 2; fi
  sleep 5; waited=$((waited + 5))
done
SERVE="${CORVINOS_SERVE:-$(command -v corvinos-serve || true)}"
[ -x "$SERVE" ] || { echo "[jb-e2e] corvinos-serve not found (set CORVINOS_SERVE)" >&2; exit 3; }
: "${KB_SCRIPTS:?set KB_SCRIPTS to the scripts folder of a Corvin-Knowledge checkout (read only; the engine is copied)}"
NODE="${NODE:-node}"
IDE_HOME="${IDE_HOME:-/snap/pycharm-professional/current}"
LAUNCHER="$IDE_HOME/bin/pycharm.sh"          # the shell launcher: it reads PYCHARM_PROPERTIES / PYCHARM_VM_OPTIONS
[ -x "$LAUNCHER" ] || { echo "[jb-e2e] no PyCharm launcher in $IDE_HOME/bin" >&2; exit 3; }

R="$(mktemp -d "${TMPDIR:-/tmp}/corvinos-jb-e2e.XXXXXX")"
OUT="${JB_E2E_OUT:-$R/out}"
mkdir -p "$OUT"
SERVE_PID=""
XVFB_PID=""
IDE_PIDS=""
LOG="$R/ide/log/idea.log"
FAILS=0
pass() { echo "PASS $*"; }
fail() { echo "FAIL $*"; FAILS=$((FAILS + 1)); }

stop_pid_if() {  # <pid> <text the cmdline must contain>
  local p="$1" want="$2"
  [ -n "$p" ] && [ -r "/proc/$p/cmdline" ] || return 0
  if tr '\0' ' ' < "/proc/$p/cmdline" | grep -qF -- "$want"; then kill "$p" 2>/dev/null; fi
}
ide_pids() {  # every process this run's IDE started: its cmdline names this run's idea.properties (the JVM and the launcher) or runs a
             # program from this run's folder (the JetBrains daemon the IDE installs into its HOME, $R/fh)
  local p
  for p in /proc/[0-9]*; do
    [ -r "$p/cmdline" ] || continue
    if tr '\0' ' ' < "$p/cmdline" 2>/dev/null | grep -qE -- "$R/ide/idea.properties|^$R/"; then echo "${p#/proc/}"; fi
  done
}
stop_console() {
  local pids="$SERVE_PID" p
  for p in $(ss -ltnpH "sport = :$PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u); do pids="$pids $p"; done
  for p in $pids; do stop_pid_if "$p" "--port $PORT"; done
  for _ in $(seq 1 30); do ss -ltn 2>/dev/null | grep -q "127.0.0.1:$PORT " || break; sleep 0.5; done
}
stop_ide() {
  local p
  for p in $(ide_pids); do stop_pid_if "$p" "$R/"; done
  for _ in $(seq 1 40); do [ -z "$(ide_pids)" ] && break; sleep 0.5; done
  for p in $(ide_pids); do tr '\0' ' ' < "/proc/$p/cmdline" 2>/dev/null | grep -qF -- "$R/" && kill -9 "$p" 2>/dev/null; done
}
cleanup() {
  stop_ide
  stop_console
  stop_pid_if "$XVFB_PID" "Xvfb"
  left="$(ide_pids)"
  if [ -n "$left" ]; then echo "FAIL T-0608 processes of the run are left: $left" >&2; rc_left=1
  elif [ -n "$IDE_PIDS" ]; then echo "PASS T-0608 no PyCharm, daemon, console or Xvfb process of the run remains"; fi
  if [ -n "$SERVE_PID" ] && ss -ltn 2>/dev/null | grep -q "127.0.0.1:$PORT "; then echo "FAIL the sandbox console is still listening" >&2; rc_left=1; fi
  [ -f "$LOG" ] && cp "$LOG" "$OUT/idea.log" 2>/dev/null
  [ -f "$R/console.log" ] && cp "$R/console.log" "$OUT/console.log" 2>/dev/null
  if [ -z "${JB_E2E_KEEP:-}" ]; then
    case "$R" in "${TMPDIR:-/tmp}"/corvinos-jb-e2e.*) rm -rf -- "$R" ;; esac
  fi
  [ -z "${rc_left:-}" ] || exit 1
}
trap cleanup EXIT

# ---- 1-3: fixture, sandbox console, project and repo map ---------------------------------------------------------------------------
"$NODE" "$plugin/scripts/build.mjs" >/dev/null || exit 3
KB_SCRIPTS="$KB_SCRIPTS" "$NODE" "$plugin/vscode/test/nav-fixture.mjs" kb "$R" || exit 3
"$NODE" "$here/jb-fixture.mjs" anchors "$R" || exit 3
mkdir -p "$R/fh/.config" "$R/home"
( cd "$R" && exec env -i PATH="/usr/bin:/bin" HOME="$R/fh" LANG=C.UTF-8 \
    GIT_AUTHOR_NAME=nav-e2e GIT_AUTHOR_EMAIL=nav-e2e@corvin.local GIT_COMMITTER_NAME=nav-e2e GIT_COMMITTER_EMAIL=nav-e2e@corvin.local \
    CORVIN_HOME="$R/home" XDG_CONFIG_HOME="$R/fh/.config" CORVIN_AUDIT_ANCHOR_KEY="$R/anchor.key" CORVIN_KB_REPO="$R/kb" \
    CORVIN_CONSOLE_NO_AUTOBUILD=1 ${PYTHONPATH:+PYTHONPATH="$PYTHONPATH"} "$SERVE" --port "$PORT" --no-browser ) > "$R/console.log" 2>&1 < /dev/null &
SERVE_PID=$!
up=""
for _ in $(seq 1 120); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "$URL/v1/console/auth/whoami" 2>/dev/null || true)"
  case "$code" in 200|401|403) up=1; break ;; esac
  sleep 0.5
done
[ -n "$up" ] || { echo "[jb-e2e] the sandbox console did not start:" >&2; tail -20 "$R/console.log" >&2; exit 3; }
# the console answering on the port must be the one this run started (another run may have held the port a moment ago)
owner="$(ss -ltnpH "sport = :$PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)"
if [ -z "$owner" ] || [ "$(readlink "/proc/$owner/cwd" 2>/dev/null)" != "$R" ]; then
  echo "[jb-e2e] the console on $PORT is not this run's (pid ${owner:-?}); refused" >&2; exit 2
fi
echo "[jb-e2e] sandbox console up on $URL (CORVIN_HOME=$R/home, pid $owner)"
# the project templates come from the Marketplace plugins the console loads after it answers: the project is created once they are there
made=""
for _ in $(seq 1 40); do
  if "$NODE" "$plugin/vscode/test/nav-fixture.mjs" project "$R" "$URL" > "$R/project.log" 2>&1; then made=1; break; fi
  grep -q "templates plugin is absent" "$R/project.log" || break
  sleep 3
done
cat "$R/project.log"
[ -n "$made" ] || exit 3
"$NODE" "$here/jb-fixture.mjs" repomap "$R" "$URL" || exit 3

if [ "${1:-}" = "--console-only" ]; then
  shift
  CORVIN_URL="$URL" NAV_FIXTURE="$R/fixture.json" JB_E2E_HOME="$R/fh" "$@"
  exit $?
fi

# ---- 4: a private display -------------------------------------------------------------------------------------------------------------
X11="${JB_X11:-${TMPDIR:-/tmp}/jb-x11}"
if ! [ -x "$X11/root/usr/bin/Xvfb" ] || ! [ -x "$X11/root/usr/bin/xdotool" ]; then
  mkdir -p "$X11/debs" && ( cd "$X11/debs" && apt-get download xvfb xdotool libxdo3 >/dev/null 2>&1 ) || { echo "[jb-e2e] apt-get download failed" >&2; exit 3; }
  for d in "$X11"/debs/*.deb; do dpkg-deb -x "$d" "$X11/root"; done
fi
export LD_LIBRARY_PATH="$X11/root/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
DISP=""
for n in 93 94 95 96 97 98; do
  [ -e "/tmp/.X11-unix/X$n" ] || [ -e "/tmp/.X$n-lock" ] || { DISP=":$n"; break; }
done
[ -n "$DISP" ] || { echo "[jb-e2e] no free display :93-:98" >&2; exit 3; }
"$X11/root/usr/bin/Xvfb" "$DISP" -screen 0 1680x1050x24 -nolisten tcp > "$R/xvfb.log" 2>&1 &
XVFB_PID=$!
sleep 1.5
[ -r "/proc/$XVFB_PID/cmdline" ] || { echo "[jb-e2e] Xvfb did not start:" >&2; cat "$R/xvfb.log" >&2; exit 3; }
xdo() { DISPLAY="$DISP" "$X11/root/usr/bin/xdotool" "$@"; }
shot() {  # <name>: a screenshot of the private display only
  ffmpeg -loglevel error -y -f x11grab -video_size 1680x1050 -i "$DISP" -frames:v 1 "$OUT/$1.png" < /dev/null && echo "[jb-e2e] screenshot $OUT/$1.png"
}
echo "[jb-e2e] private display $DISP (Xvfb pid $XVFB_PID)"

# ---- 5: PyCharm with its own profile -----------------------------------------------------------------------------------------------
ZIP="${JB_PLUGIN_ZIP:-}"
if [ -z "$ZIP" ]; then
  IDE_HOME="$IDE_HOME" bash "$plugin/jetbrains/build.sh" > "$R/build.log" 2>&1 || { echo "[jb-e2e] jetbrains/build.sh failed:" >&2; tail -20 "$R/build.log" >&2; exit 3; }
  ZIP="$(ls "$plugin"/jetbrains/build/dist/corvinos-chat-*.zip | head -1)"
fi
mkdir -p "$R/ide/config/options" "$R/ide/system" "$R/ide/plugins" "$R/ide/log"
python3 -I -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$ZIP" "$R/ide/plugins"
cat > "$R/ide/idea.properties" <<EOF
idea.config.path=$R/ide/config
idea.system.path=$R/ide/system
idea.plugins.path=$R/ide/plugins
idea.log.path=$R/ide/log
EOF
CDP_PORT="${JB_CDP_PORT:-9233}"
{ cat <<EOF
-Djb.consents.confirmation.enabled=false
-Didea.initially.ask.config=never
-Didea.trust.all.projects=true
-Dawt.toolkit.name=XToolkit
-Dide.show.tips.on.startup.default.value=false
-Dcorvinos.nav.e2e=true
-Dide.browser.jcef.debug.port=$CDP_PORT
EOF
} > "$R/ide/pycharm.vmoptions"
cat > "$R/ide/config/options/corvinos-chat.xml" <<EOF
<application>
  <component name="CorvinOSChatSettings">
    <option name="consoleUrl" value="$URL" />
    <option name="voiceOut" value="false" />
  </component>
</application>
EOF
# both the code repository and the fixture knowledge base are content roots of the test project (a KB file is a project file) - exactly
# these two: \$MODULE_DIR\$/.. was the temp folder itself, which made the sandbox HOME (and the "demo" project folder in it) an open folder
mkdir -p "$R/repo/.idea"
cat > "$R/repo/.idea/modules.xml" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="ProjectModuleManager">
    <modules><module fileurl="file://\$PROJECT_DIR\$/.idea/repo.iml" filepath="\$PROJECT_DIR\$/.idea/repo.iml" /></modules>
  </component>
</project>
EOF
cat > "$R/repo/.idea/repo.iml" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<module type="PYTHON_MODULE" version="4">
  <component name="NewModuleRootManager">
    <content url="file://$R/repo" />
    <content url="file://$R/kb" />
    <orderEntry type="sourceFolder" forTests="false" />
  </component>
</module>
EOF
cat > "$R/repo/.idea/vcs.xml" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="VcsDirectoryMappings"><mapping directory="\$PROJECT_DIR\$" vcs="Git" /></component>
</project>
EOF
ide() {  # the launcher with this run's profile only: an absent or wrong PYCHARM_PROPERTIES would hand the args to the person's PyCharm
  env -u WAYLAND_DISPLAY -u PYCHARM_JDK DISPLAY="$DISP" PYCHARM_PROPERTIES="$R/ide/idea.properties" PYCHARM_VM_OPTIONS="$R/ide/pycharm.vmoptions" \
    HOME="$R/fh" XDG_CONFIG_HOME="$R/fh/.config" XDG_DATA_HOME="$R/fh/.local/share" XDG_CACHE_HOME="$R/fh/.cache" \
    "$LAUNCHER" "$@" > "$R/launcher.$(date +%s%N).log" 2>&1 < /dev/null
}
wait_log() {  # <extended regex> <seconds>: prints the first matching line of idea.log after it appears
  local re="$1" t="$2" i
  for i in $(seq 1 $((t * 2))); do
    if [ -f "$LOG" ] && grep -E -m1 -- "$re" "$LOG"; then return 0; fi
    sleep 0.5
  done
  return 1
}
count_log() { local n; n="$(grep -E -c -- "$1" "$LOG" 2>/dev/null)"; echo "${n:-0}"; }
caret_xy() {  # <file name> <line>: "x y lineHeight" of the newest caret line the plugin logged for that place
  grep -E "CorvinOS nav e2e: caret .*$1:$2:[0-9]+ screen=" "$LOG" | tail -1 | sed -E 's/.*screen=([0-9]+),([0-9]+) lineHeight=([0-9]+).*/\1 \2 \3/'
}
open_at() {  # <file> <line> <column>: the IDE's own command line (handed to the running instance)
  ide --line "$2" --column "$3" "$1" &
  sleep 3
}
aim() {  # <file> <line> <column>: moves the caret there through a neighbour column (so the plugin logs a fresh position after any inlay
         # above the line was drawn) and sets cx cy lh to the caret's screen position
  open_at "$1" "$2" "$(($3 + 1))"
  open_at "$1" "$2" "$3"
  read -r cx cy lh <<<"$(caret_xy "$(basename "$1")" "$2")"
}
calm() { xdo key Escape; sleep 0.3; xdo key Escape; sleep 0.3; }

( ide "$R/repo" ) &
started=""
for _ in $(seq 1 120); do
  if [ -n "$(ide_pids)" ] && [ -f "$LOG" ]; then started=1; break; fi
  sleep 1
done
[ -n "$started" ] || { echo "[jb-e2e] PyCharm did not start with the private profile (no idea.log in $R/ide/log)" >&2; ls "$R"/launcher.*.log >/dev/null 2>&1 && tail -5 "$R"/launcher.*.log >&2; exit 3; }
IDE_PIDS="$(ide_pids | tr '\n' ' ')"
echo "[jb-e2e] PyCharm pid(s) $IDE_PIDS with $R/ide/idea.properties"
tk="$(wait_log 'toolkit:|AWT toolkit|awt.toolkit' 90 | head -1)"
case "$tk" in
  *XToolkit*) pass "T-0608 the IDE runs on the X11 toolkit of the private display: ${tk##*INFO - }" ;;
  *) echo "FAIL T-0608 toolkit is not XToolkit (${tk:-no toolkit line}); stopping before anything else"; exit 3 ;;
esac
wait_log 'project opened|Opening project|ProjectFrameHelper|loaded project|ProjectImpl' 120 >/dev/null
sleep 15
shot 00-started

# ---- 6: the steps -------------------------------------------------------------------------------------------------------------------
CODE="$R/repo/core/projects/kb_layout.py"
ADR1="$(ls "$R"/kb/decisions/ADR-0001-*.md | head -1)"
open_at "$CODE" 2 17
if wait_log "CorvinOS nav e2e: selected .*core/projects/kb_layout.py" 60 >/dev/null; then pass "T-0608 the fixture file is open in the editor"; else fail "T-0608 the fixture file did not open"; fi
if wait_log "CorvinOS nav: index ready .*corvin\([0-9]+ entities, [0-9]+ anchored" 90; then pass "T-0609 the navigation index read the sandbox console"; else fail "T-0609 no index"; fi
sleep 6
shot 01-fixture-file

# T-0609 AC1: Ctrl+click on ADR-0001 (line 2) opens the fixture ADR
wait_log "CorvinOS nav: code vision .*kb_layout.py" 60 >/dev/null; sleep 4
calm
aim "$CODE" 2 17
if [ -n "${cx:-}" ]; then
  xdo mousemove "$((cx + 2))" "$((cy + lh / 2))" sleep 0.6 keydown ctrl sleep 0.8 click 1 sleep 0.3 keyup ctrl
  if wait_log "CorvinOS nav e2e: selected .*decisions/ADR-0001-" 20; then pass "T-0609 Ctrl+click on ADR-0001 selects the fixture ADR's file"; else fail "T-0609 Ctrl+click on ADR-0001 did not open the ADR"; fi
  sleep 2; shot 02-ctrl-click-adr-0001
else
  fail "T-0609 no caret position logged for line 2"
fi

# ambiguity: ADR-0007 has two live files - Ctrl+click asks, never guesses
calm
aim "$CODE" 3 33
if [ -n "${cx:-}" ]; then
  xdo mousemove "$((cx + 2))" "$((cy + lh / 2))" sleep 0.6 keydown ctrl sleep 0.8 click 1 sleep 0.3 keyup ctrl
  sleep 2; shot 03-ambiguous-adr-0007
  if wait_log "CorvinOS nav: ADR-0007 resolves to 2 live files" 10 >/dev/null; then pass "T-0609 the twin ADR-0007 resolves to both live files and the IDE asks"; else fail "T-0609 ADR-0007 was not offered as two files"; fi
  xdo key Escape
fi

# T-0609 AC2: Quick Documentation on ADR-0009 (a title with <img> and Markdown) shows title and status as text
calm
aim "$CODE" 4 24
xdo key ctrl+q
doc="$(wait_log "CorvinOS nav: documentation for ADR-0009" 20)"
sleep 2; shot 04-quick-doc-adr-0009
case "$doc" in
  *"&lt;img"*proposed*|*proposed*"&lt;img"*) case "$doc" in *"<img"*) fail "T-0609 the documentation carries a raw <img>" ;; *) pass "T-0609 Quick Documentation shows ADR-0009's title (escaped) and status" ;; esac ;;
  *) fail "T-0609 Quick Documentation for ADR-0009: ${doc:-no log line}" ;;
esac
xdo key Escape

# review 2026-12-16 finding 2: a renumbered id (ADR-0150 -> ADR-0002, renumbered_from) resolves; the documentation says so
REN="$R/repo/docs/renumbered.md"
calm
aim "$REN" 1 7
xdo key ctrl+q
rdoc="$(wait_log "CorvinOS nav: documentation for ADR-0150" 20)"
sleep 1.5; shot 04b-quick-doc-renumbered
case "$rdoc" in
  *"ADR-0002"*"renumbered from ADR-0150"*) pass "review-2 Quick Documentation on ADR-0150 shows ADR-0002, renumbered from ADR-0150" ;;
  *) fail "review-2 ADR-0150: ${rdoc:-no log line}" ;;
esac
xdo key Escape

# T-0610 AC1: Code Vision above line 1 names the ADR (and the tasks, recorded and inferred apart)
cv="$(wait_log "CorvinOS nav: code vision .*kb_layout.py -> \[1:[0-9]+ decisions?" 60)"
# ADR-2355: the line layer - an entry above the anchored lines of the code file (the id written on line 2, the commit-bound range)
lcv="$(wait_log "CorvinOS nav: line code vision .*kb_layout.py -> \[.*ADR-0001" 60)"
if [ -n "$lcv" ]; then pass "ADR-2355 line Code Vision on the code file: ${lcv##*-> }"; else fail "ADR-2355 no line Code Vision entry naming ADR-0001 on kb_layout.py"; fi
if [ -n "$cv" ]; then pass "T-0610 Code Vision on the fixture file: ${cv##*-> }"; else fail "T-0610 no Code Vision entry for the fixture file"; fi
calm
aim "$CODE" 1 1
shot 05-code-vision-file
if [ -n "${cx:-}" ]; then
  xdo mousemove "$((cx + 12))" "$((cy - lh / 2 - 2))" sleep 0.5 click 1
  if wait_log "CorvinOS nav: code vision clicked: [0-9]+ decisions?" 10 >/dev/null; then
    sleep 1.5; shot 06-code-vision-list
    xdo key Return
    if wait_log "CorvinOS nav: opened .*ADR-0001-.* for code vision ADR-0001" 15 >/dev/null; then pass "T-0610 the Code Vision list opens ADR-0001"; else fail "T-0610 the Code Vision list did not open ADR-0001"; fi
  else
    fail "T-0610 the click on the Code Vision entry was not received"
  fi
fi

# T-0610 AC2: on the ADR file, the paths: entry opens the fixture code file
pl="$(grep -n -E -- '^ *- core/projects/kb_layout.py' "$ADR1" | head -1 | cut -d: -f1)"
calm
open_at "$ADR1" "$pl" 1
kv="$(wait_log "CorvinOS nav: code vision .*ADR-0001-.*->" 30)"
if [ -n "$kv" ]; then pass "T-0610 Code Vision on the ADR file: ${kv##*-> }"; else fail "T-0610 no Code Vision on the ADR file"; fi
lkv="$(wait_log "CorvinOS nav: line code vision .*ADR-0001-.*-> \[1:Code: [0-9]+ line ranges? in [0-9]+ files?" 30)"
if [ -n "$lkv" ]; then pass "ADR-2355 the ADR file says where it is in code: ${lkv##*-> }"; else fail "ADR-2355 no 'Code: n line ranges' entry on the ADR file"; fi
sleep 4
aim "$ADR1" "$pl" 1
shot 07-code-vision-adr
if [ -n "${cx:-}" ]; then
  xdo mousemove "$((cx + 8))" "$((cy - lh / 2 - 2))" sleep 0.5 click 1
  if wait_log "CorvinOS nav: opened .*core/projects/kb_layout.py:1 for code vision core/projects/kb_layout.py" 15 >/dev/null; then
    pass "T-0610 the paths: entry of ADR-0001 opens core/projects/kb_layout.py"
  else
    fail "T-0610 the paths: entry did not open the code file"
  fi
  sleep 1; shot 08-paths-entry-opened
fi

# T-0610 AC3: Search Everywhere's "Corvin KB" tab lists the ADR by a word of its title
calm
xdo keydown shift keyup shift sleep 0.12 keydown shift keyup shift
sleep 2.5
xdo type --delay 60 "Fixture decision"
if wait_log 'CorvinOS nav: search everywhere "Fixture decision" -> [1-9]' 20 >/dev/null; then pass "T-0610 Search Everywhere finds the ADR by its title"; else fail "T-0610 Search Everywhere found nothing"; fi
sleep 2; shot 09-search-everywhere
xdo key Escape

# T-0609 AC3 + T-0610 AC4: the chat tool window's reader asks the host (resolveRef), openAt honours kbProject, an evidence chip opens a file
calm
xdo key ctrl+shift+a
sleep 1.5
xdo type --delay 60 "CorvinOS"
sleep 2.5
shot 10-find-action
xdo key Return
sleep 8
shot 11-chat-tool-window
if [ -n "${PLAYWRIGHT_DIR:-}" ]; then
  cdp="$("$NODE" "$here/cdp-webview.mjs" "$CDP_PORT" "$R/fixture.json" 2>&1)"
  echo "$cdp" | sed 's/^/[cdp] /'
  if echo "$cdp" | grep -q '"step":"resolveRef","ok":true'; then pass "T-0609 the reader's openId is answered by ChatPanel's resolveRef and shows ADR-0001"; else fail "T-0609 resolveRef through the reader"; fi
  if wait_log "CorvinOS nav: resolveRef ADR-0001 .* -> corvin/ADR-0001" 5 >/dev/null; then pass "T-0609 the host log names the resolved entry"; else fail "T-0609 no resolveRef log line"; fi
  if grep -E -q "CorvinOS nav e2e: caret .*core/projects/kb_layout.py:13:" "$LOG"; then pass "T-0609 openAt with kbProject=corvin opened core/projects/kb_layout.py at line 13 in the repo-map folder"; else fail "T-0609 openAt.kbProject"; fi
  if echo "$cdp" | grep -q '"step":"navEvidence","ok":true'; then pass "T-0610 navEvidenceGet is answered with the task's chips (code, test; file names only, no commit)"; else fail "T-0610 navEvidence"; fi
  ev_test="$("$NODE" -e 'const f=require(process.argv[1]); process.stdout.write(f.jb.e2eTest + " " + f.jb.evTaskId)' "$R/fixture.json")"
  if wait_log "CorvinOS nav: opened .*${ev_test% *}:1 for evidence e2e_test of ${ev_test#* }" 10 >/dev/null; then pass "T-0610 the evidence chip message opens the task's recorded test file"; else fail "T-0610 openEvidence"; fi
  if grep -q "for evidence test of" "$LOG"; then fail "T-0610 the chip label 'test' was taken as a kind"; else pass "T-0610 the chip label 'test' is not a kind (ignored; one set call_site/e2e_test/commit)"; fi
  # review 2026-12-16 finding 1: evidence without a repository opens in the knowledge base's own repository
  kbt="$("$NODE" -e 'const f=require(process.argv[1]); process.stdout.write(f.jb.kbTaskId || "")' "$R/fixture.json")"
  if wait_log "CorvinOS nav: opened .*/kb/kb/_meta/sources.yaml:1 for evidence call_site of $kbt" 10 >/dev/null; then
    pass "review-1 evidence of $kbt without a repository opens kb/_meta/sources.yaml in the knowledge base's own repository"
  else fail "review-1 evidence without a repository was not opened in the knowledge base's repository"; fi
  # review 2026-12-16 finding 4: openAt with kbProject=demo never opens a file of the demo folder, which is not open in this window
  demo="$("$NODE" -e 'const f=require(process.argv[1]); process.stdout.write(f.demo.path)' "$R/fixture.json")"
  if grep -F -q "CorvinOS nav e2e: selected $demo/" "$LOG" || grep -F -q "nav e2e: caret $demo/" "$LOG"; then
    fail "review-4 a file of the unopened demo project folder was opened through openAt.kbProject"
  else pass "review-4 openAt.kbProject=demo did not open anything of the demo folder (not open in this window)"; fi
  # positive control: the step reached the host and was refused there (not merely lost)
  if grep -E -q "CorvinOS nav e2e: openAt kbProject=demo .* -> .*not in a folder open in this window" "$LOG"; then
    pass "review-4 the host refused the demo path: not in a folder open in this window"
  else fail "review-4 no refusal of the demo path was logged (the openAt step did not reach the host, or it was not refused)"; fi
  # the cost chip (plugin 0.6.5): only against the scripted console (JB_E2E_COST_CHIP=1, see cdp-webview.mjs step 6)
  if [ "${JB_E2E_COST_CHIP:-}" = "1" ]; then
    if echo "$cdp" | grep -q '"step":"costChip","ok":true'; then pass "cost chip: a turn in the real PyCharm chat shows its complete cost, the subagent's model in the details"; else fail "cost chip in the real PyCharm chat"; fi
  fi
  sleep 1; shot 12-reader-and-evidence
else
  fail "T-0609/T-0610 webview steps: PLAYWRIGHT_DIR is not set"
fi

# T-0611 AC1/AC2: the protocol entry through the IDE's own launcher (the route Toolbox uses): one accepted link, six refused ones
before="$(count_log 'CorvinOS nav notice: A link asked')"
ide "jetbrains://pycharm/corvinos/open?ref=ADR-0001" &
if wait_log "CorvinOS nav: link accepted: ADR-0001" 30 >/dev/null && wait_log "CorvinOS nav: opened .*ADR-0001-.* for link ADR-0001" 15 >/dev/null; then
  pass "T-0611 jetbrains://pycharm/corvinos/open?ref=ADR-0001 opens the fixture ADR"
else
  fail "T-0611 the protocol link did not open ADR-0001"
fi
sleep 2; shot 13-protocol-link
for q in "ref=..%2F..%2Fx" "ref=%2Fetc%2Fpasswd%3A1" "ref=src%2F.env%3A1" "ref=ADR-0001&project=nosuch" "ref=ADR-0001&x=1"; do
  sleep 1.3
  ide "jetbrains://pycharm/corvinos/open?$q" &
  sleep 4
done
sleep 1.3
ide "jetbrains://pycharm/corvinos/open?ref=ADR-0002" & ide "jetbrains://pycharm/corvinos/open?ref=ADR-0002" &
sleep 6
after="$(count_log 'CorvinOS nav notice: A link asked')"
refused=$((after - before))
if [ "$refused" -eq 6 ]; then pass "T-0611 the six ADR-2353 negative links (../../x, /etc/passwd:1, src/.env:1, unknown project, extra key, a second link within 1 s) each give one notice and open nothing"
else fail "T-0611 $refused refusal notices for 6 negative links"; fi
grep -E "CorvinOS nav notice: A link asked" "$LOG" | sed 's/^.*notice: /[refused] /' | tail -6
if [ "$(grep -E -c 'CorvinOS nav: opened .* for link' "$LOG")" -le 2 ]; then pass "T-0611 nothing else was opened by a link"; else fail "T-0611 a refused link opened something"; fi
shot 14-refused-links

# T-0611 AC3: the Issue Navigation preset links ids in the VCS log / commit message to the console's reader
calm
xdo key ctrl+shift+a
sleep 1.5
xdo type --delay 60 "Add Knowledge-Base Issue Links"
sleep 2.5
xdo key Return
sleep 2.5
shot 15-issue-links-question
xdo key Return
if wait_log "CorvinOS nav: issue links preset added" 10 >/dev/null; then pass "T-0611 the Issue Navigation preset was added after the question"; else fail "T-0611 the preset was not added"; fi
sleep 1
xdo key alt+9
sleep 6
shot 16-git-log-issue-link

# ---- 7: no exception of the plugin in idea.log -------------------------------------------------------------------------------------
errs="$(grep -E -c '(ERROR|SEVERE) - .*' "$LOG" || true)"
ours="$(grep -E -A3 '(ERROR|SEVERE) - ' "$LOG" | grep -c 'corvinlabs' || true)"
grep -E '(ERROR|SEVERE) - ' "$LOG" | cut -c1-220 > "$OUT/idea-errors.txt"
if [ "${ours:-0}" -eq 0 ]; then pass "T-0608 no exception of the plugin in idea.log ($errs ERROR line(s) of the IDE itself, listed in $OUT/idea-errors.txt)"; else fail "T-0608 $ours exception line(s) of the plugin in idea.log"; fi
grep -E "CorvinOS nav" "$LOG" > "$OUT/nav-log.txt"
echo "[jb-e2e] $FAILS failed step(s); screenshots and logs in $OUT"
[ "$FAILS" -eq 0 ]
