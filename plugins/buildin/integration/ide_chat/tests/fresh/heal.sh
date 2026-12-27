#!/bin/bash
# Self-healing on a system that tests/fresh/run.sh installed (KEEP=1): break it for real, activate the plugin's host
# again, and it must end with a connected chat on a console that serves its web interface - without a click.
#
#   CORVINOS_FRESH_SH=<...>/fresh.sh bash tests/fresh/heal.sh NAME stopped|webui|claude
#
#   stopped  the console service is stopped                                        -> started
#   webui    the built web interface is gone while the console runs                -> installer repair
#   claude   console stopped, web build and Node runtime gone, the Node download   -> Claude Code (needs
#            host blocked until Claude Code is running                                `fresh.sh login NAME` first)
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN="$(cd "$HERE/../.." && pwd)"
FRESH="${CORVINOS_FRESH_SH:?set CORVINOS_FRESH_SH}"
NAME="$1"; SCENARIO="$2"
OUT="${OUT:-/tmp/$NAME-heal-$SCENARIO}"; mkdir -p "$OUT"
ex() { bash "$FRESH" ex "$NAME" "$1"; }
DIST=/home/tester/CorvinOS/core/console/corvin_console/web-next/dist

tar -C "$PLUGIN" -cf - vscode/src vscode/lib vscode/media vscode/package.json shared/webview/onboard-model.js tests/fresh/host-in-fresh-system.mjs \
  | docker exec -i -u tester "$NAME" sh -c 'cd /home/tester/ide && tar xf -'
ex 'rm -rf ~/.local/state/corvinos-ide /tmp/corvinos-claude-repair.log; rm -f ~/host-e2e/*'

case "$SCENARIO" in
  stopped) ex 'systemctl --user stop corvin-watchdog corvin-webui 2>/dev/null; true' ;;
  webui)   ex "rm -rf $DIST" ;;
  claude)
    ex "systemctl --user stop corvin-watchdog corvin-webui 2>/dev/null; true"
    ex "pkill -f '[c]orvinos-serve'; pkill -f '[c]orvin_gateway'; true"
    ex 'rm -rf ~/.local/share/uv/tools/corvinos ~/.cache/uv; true'
    docker exec -u root "$NAME" sh -c 'cp /etc/hosts /etc/hosts.orig && echo "127.0.0.1 pypi.org files.pythonhosted.org" >> /etc/hosts'
    ( for _ in $(seq 1 1200); do
        docker exec "$NAME" pgrep -f 'claude -p --safe-mode' >/dev/null 2>&1 && break
        sleep 1
      done
      docker exec -u root "$NAME" sh -c 'cp /etc/hosts.orig /etc/hosts'
      date -u '+[heal] registry.npmjs.org reachable again at %T (Claude Code is running)' >"$OUT/unblock.txt" ) &
    ;;
  *) echo "unknown scenario $SCENARIO" >&2; exit 2 ;;
esac
echo "[heal] before: $(ex 'curl -s -m 5 -o /dev/null -w "%{http_code}" http://127.0.0.1:8765/console/; true')"

docker exec -u tester -w /home/tester -e HOME=/home/tester -e USER=tester -e LANG=en_US.UTF-8 \
  -e XDG_RUNTIME_DIR=/run/user/1000 -e DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus \
  -e PATH=/home/tester/ide/bin:/home/tester/.local/bin:/usr/local/bin:/usr/bin:/bin \
  "$NAME" /home/tester/ide/bin/node /home/tester/ide/tests/fresh/host-in-fresh-system.mjs --minutes 45 > "$OUT/verdict.json" 2> "$OUT/run.log"
rc=$?
docker exec -u tester "$NAME" sh -c 'cat /tmp/corvinos-claude-repair.log' > "$OUT/claude-repair.log" 2>/dev/null
docker exec -u tester "$NAME" sh -c 'cat /home/tester/host-e2e/terminal.log' > "$OUT/terminal.log" 2>/dev/null
echo "[heal] $SCENARIO exit $rc"
cat "$OUT/verdict.json"
exit $rc
