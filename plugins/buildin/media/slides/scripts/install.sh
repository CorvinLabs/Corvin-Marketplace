#!/bin/sh
# Installs the slides runtime into ~/.local/share/corvin-slides (own venv, nothing else is touched).
set -eu
PLUGIN=$(cd "$(dirname "$0")/.." && pwd)
TARGET="$HOME/.local/share/corvin-slides"
mkdir -p "$TARGET/src"
[ -x "$TARGET/venv/bin/python" ] || python3 -m venv "$TARGET/venv"
"$TARGET/venv/bin/python" -m pip install -q -r "$PLUGIN/requirements.txt"
cp -r "$PLUGIN/src/slides" "$TARGET/src/"
printf '#!/bin/sh\nPYTHONPATH="%s/src" exec "%s/venv/bin/python" -m slides "$@"\n' "$TARGET" "$TARGET" > "$TARGET/slides"
chmod 755 "$TARGET/slides"
echo "$TARGET/slides"
