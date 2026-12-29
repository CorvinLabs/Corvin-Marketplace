#!/bin/sh
# Runs the "a click on a linked document opens it" suite in a REAL VS Code (no console needed): a throw-away workspace folder under $HOME
# (system folders such as /tmp are refused by the chat), the installed `code` binary (VSCODE_BIN overrides), headless without a display.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
ws=$(mktemp -d "$HOME/ide-e2e-links-XXXXXX")
trap 'rm -rf "$ws"' EXIT
# No console is needed: the suite only drives the chat controller, and run.js points the extension at a port where nothing listens.
CORVIN_E2E_SUITE=links CORVIN_E2E_FOLDER="$ws" node "$here/run.js"
