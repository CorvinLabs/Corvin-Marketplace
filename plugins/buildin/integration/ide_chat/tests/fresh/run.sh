#!/bin/bash
# The VS Code host on a FRESH system, without a click: a bare Ubuntu 24.04 (one ordinary user, only git + curl - what the README promises is enough)
# is started with the CorvinOS repository's own harness, the plugin's host class is run in it, and it must install CorvinOS by itself and end with
# a connected chat on a console that serves its web interface - while never offering a Retry button (see host-in-fresh-system.mjs).
#
#   CORVINOS_FRESH_SH=<CorvinOS checkout>/tests/e2e/fresh_system/fresh.sh  bash tests/fresh/run.sh [NAME] [MINUTES]
#
# Needs docker and the base image (`fresh.sh build` once). Node is copied from this machine (NODE=...), because the bare system has none until
# the installer puts one in the install folder. The container is removed at the end (KEEP=1 keeps it for a look). Exit 0 = the verdict was ok.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN="$(cd "$HERE/../.." && pwd)"
FRESH="${CORVINOS_FRESH_SH:?set CORVINOS_FRESH_SH to tests/e2e/fresh_system/fresh.sh of a CorvinOS checkout}"
NAME="${1:-ide-host-fresh}"
MIN="${2:-30}"
NODE="${NODE:-$(command -v node)}"
OUT="${OUT:-/tmp/$NAME-out}"
mkdir -p "$OUT"
[ -x "$NODE" ] || { echo "node not found (set NODE)" >&2; exit 3; }
[ -d "$PLUGIN/vscode/node_modules/ws" ] || { echo "run 'npm install --omit=dev' in $PLUGIN/vscode first (the host needs ws)" >&2; exit 3; }

cleanup() { [ -n "${KEEP:-}" ] || bash "$FRESH" rm "$NAME" >/dev/null 2>&1; }
trap cleanup EXIT
bash "$FRESH" rm "$NAME" >/dev/null 2>&1
bash "$FRESH" up "$NAME" >/dev/null || { echo "could not start the fresh system" >&2; exit 3; }

# what the bare system gets: the node binary and the plugin's host, nothing else (no CorvinOS, no uv, no python)
docker exec -i -u tester "$NAME" sh -c 'mkdir -p /home/tester/ide/bin && cat > /home/tester/ide/bin/node && chmod +x /home/tester/ide/bin/node' < "$NODE"
tar -C "$PLUGIN" -cf - vscode/src vscode/lib vscode/media vscode/package.json vscode/node_modules shared/webview/onboard-model.js tests/fresh/host-in-fresh-system.mjs \
  | docker exec -i -u tester "$NAME" sh -c 'cd /home/tester/ide && tar xf -'
echo "[fresh-host] bare system '$NAME': $(docker exec -u tester "$NAME" sh -c 'for c in git curl node corvinos-serve uv python3; do command -v $c || true; done | tr "\n" " "')"
echo "[fresh-host] (above: only git and curl may be there; node is the copied one under ~/ide/bin)"

# BLOCK_GITHUB_SECONDS=N: github.com does not resolve for the first N seconds (a real failure of the first attempts: the window must carry on by itself)
if [ -n "${BLOCK_GITHUB_SECONDS:-}" ]; then
  ( docker exec -u root "$NAME" sh -c 'cp /etc/hosts /etc/hosts.orig && echo "127.0.0.1 github.com www.github.com codeload.github.com raw.githubusercontent.com" >> /etc/hosts'
    echo "[fresh-host] github.com blocked for ${BLOCK_GITHUB_SECONDS} s"
    sleep "$BLOCK_GITHUB_SECONDS"
    docker exec -u root "$NAME" sh -c 'cp /etc/hosts.orig /etc/hosts'
    echo "[fresh-host] github.com reachable again" ) &
fi
docker exec -u tester -w /home/tester -e HOME=/home/tester -e USER=tester -e LANG=en_US.UTF-8 \
  -e XDG_RUNTIME_DIR=/run/user/1000 -e DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus \
  -e PATH=/home/tester/ide/bin:/home/tester/.local/bin:/usr/local/bin:/usr/bin:/bin \
  "$NAME" /home/tester/ide/bin/node /home/tester/ide/tests/fresh/host-in-fresh-system.mjs --minutes "$MIN" > "$OUT/verdict.json" 2> "$OUT/run.log"
rc=$?
wait
docker exec -u tester "$NAME" sh -c 'cat /home/tester/host-e2e/terminal.log' > "$OUT/installer-terminal.log" 2>/dev/null
echo "[fresh-host] exit $rc; verdict: $OUT/verdict.json, the host's log: $OUT/run.log, the installer's output: $OUT/installer-terminal.log"
cat "$OUT/verdict.json"
exit $rc
