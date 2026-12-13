#!/bin/sh
# Compiles the plugin sources plus ClientE2E and runs it against the live console.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
IDE_HOME=${IDE_HOME:-/snap/pycharm-professional/current}
JAVA_HOME=${JAVA_HOME:-$IDE_HOME/jbr}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
gson="$IDE_HOME/lib/intellij.libraries.gson.jar"
"$JAVA_HOME/bin/javac" --release 21 -encoding UTF-8 -cp "$gson" -d "$tmp" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/CorvinClient.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/ChatConnection.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/VoiceRecorder.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/ClaudeCheck.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/CorvinSetup.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/ClientE2E.java"
"$JAVA_HOME/bin/java" -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.ClientE2E
