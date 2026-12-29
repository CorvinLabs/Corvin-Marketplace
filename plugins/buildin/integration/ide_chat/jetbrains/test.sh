#!/bin/sh
# Compiles the plugin sources plus ClientE2E and runs it against an isolated SANDBOX console
# (CORVIN_URL, default http://127.0.0.1:8799). Port 8765 is the operator's live console and is refused (by port, any host form and path).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
IDE_HOME=${IDE_HOME:-/snap/pycharm-professional/current}
JAVA_HOME=${JAVA_HOME:-$IDE_HOME/jbr}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
gson="$IDE_HOME/lib/intellij.libraries.gson.jar"
"$JAVA_HOME/bin/javac" --release 21 -encoding UTF-8 -cp "$gson" -d "$tmp" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/CorvinClient.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/ConsoleReady.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/ChatConnection.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/Attachments.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/DiffModel.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/ProjectPaths.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/DocsMove.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/ConsoleTarget.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/ThemeCss.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/TaskWatcher.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/VoiceRecorder.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/ClaudeCheck.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/CorvinSetup.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/SpeakQueue.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/KbRefs.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/KbGlob.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/KbWalk.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/KbWalkE2E.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/KbAnchorContract.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/KbResolve.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/KbResolveE2E.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/KbAnchorContractE2E.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/KbLineRows.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/KbLineRowsE2E.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/KbRefsE2E.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/KbRefsPerfE2E.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/PrintKbRefs.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/KbGlobE2E.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/KbGlobFuzzE2E.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/WorstCaseE2E.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/PrintKbGlob.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/ReviewFixesE2E.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/ReviewRound2E2E.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/PlatformFixesE2E.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/ClientE2E.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/HttpErrorsE2E.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/RepairFlowE2E.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/AutoSetupE2E.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/PrintPlans.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/PrintDiff.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/PrintConsoleReady.java"
export LC_ALL=C.UTF-8
JAVA="$JAVA_HOME/bin/java -Dfile.encoding=UTF-8 -Dsun.jnu.encoding=UTF-8"
# the plugin's resource the walk reads (built by scripts/build.mjs from shared/nav/walk-skip.json)
mkdir -p "$tmp/kbnav" && cp "$here/src/main/resources/kbnav/walk-skip.json" "$tmp/kbnav/"
# The file list of the knowledge-base navigation (round 12): git ls-files in a trusted work tree, else the plain walk (tests/kb-nav-files-cases.json, the cases
# kb-walk.cjs answers in Node), a planted core.fsmonitor that must not run, and globs in a checkout with 64 000 files in skipped folders
$JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.KbWalkE2E "$here/../tests/kb-nav-files-cases.json"

# The reference grammar (Corvin-Knowledge ADR-2351, T-0608): every case of tests/kb-refs-cases.json through KbRefs.java, then the same
# corpus through kb-refs.js and KbRefs.java side by side - the two outputs must be byte-identical.
# -Xss256k: the grammar runs on a quarter of the default 1 MB thread stack (review 2026-12-16 round 3: a repeated group recursed per
# repetition and overflowed the stack on ~2 000 path segments) - the cases include 5 000-repetition shapes
$JAVA -Xss256k -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.KbRefsE2E "$here/../tests/kb-refs-cases.json"
# adversarial lines (tests/kb-refs-perf.json, the file tests/kb-refs-perf.test.mjs runs in Node): each within the budget, on a 256 KB stack
$JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.KbRefsPerfE2E "$here/../tests/kb-refs-perf.json"
if command -v node >/dev/null 2>&1; then
  node "$here/../tests/print-kb-refs.mjs" > "$tmp/refs-node.txt"
  $JAVA -Xss256k -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.PrintKbRefs "$tmp/refs-node.txt" > "$tmp/refs-java.txt"
  if diff "$tmp/refs-node.txt" "$tmp/refs-java.txt" > "$tmp/refs-diff.txt"; then
    echo "PASS kb-refs parity: $(wc -l < "$tmp/refs-node.txt") inputs give byte-identical references in Node and Java"
  else
    echo "FAIL kb-refs parity: Node and Java find different references:"; head -c 3000 "$tmp/refs-diff.txt"; exit 1
  fi
  # random differential fuzz (fixed seed): texts drawn from the grammar's special characters and words must give byte-identical
  # references in Node and Java - hand-picked cases alone passed while 1 129 of 200 000 random inputs differed (review round 4)
  node "$here/../tests/print-kb-refs-fuzz.mjs" fuzz "${KB_REFS_FUZZ:-50000}" 20261216 > "$tmp/fuzz-node.txt"
  $JAVA -Xss256k -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.PrintKbRefs "$tmp/fuzz-node.txt" > "$tmp/fuzz-java.txt"
  if diff "$tmp/fuzz-node.txt" "$tmp/fuzz-java.txt" > "$tmp/fuzz-diff.txt"; then
    echo "PASS kb-refs fuzz: $(wc -l < "$tmp/fuzz-node.txt") random inputs give byte-identical references in Node and Java"
  else
    echo "FAIL kb-refs fuzz: $(grep -c '^<' "$tmp/fuzz-diff.txt") of $(wc -l < "$tmp/fuzz-node.txt") random inputs differ:"; head -c 3000 "$tmp/fuzz-diff.txt"; exit 1
  fi
  # real lines: this plugin's own sources and docs (and, with CORVIN_SRC, a sample of a CorvinOS checkout's lines)
  node "$here/../tests/print-kb-refs-fuzz.mjs" corpus "$here/.." ${CORVIN_SRC:+"$CORVIN_SRC"} --max 30000 > "$tmp/corpus-node.txt"
  $JAVA -Xss256k -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.PrintKbRefs "$tmp/corpus-node.txt" > "$tmp/corpus-java.txt"
  if diff "$tmp/corpus-node.txt" "$tmp/corpus-java.txt" > "$tmp/corpus-diff.txt"; then
    echo "PASS kb-refs corpus: $(wc -l < "$tmp/corpus-node.txt") real lines (both contexts) give byte-identical references in Node and Java"
  else
    echo "FAIL kb-refs corpus: $(grep -c '^<' "$tmp/corpus-diff.txt") real lines differ:"; head -c 3000 "$tmp/corpus-diff.txt"; exit 1
  fi
else
  echo "SKIP kb-refs parity: node was not found"
fi
# The glob rule of the anchor index (ADR-2352): the console's own glob cases, and - with a CorvinOS checkout in CORVIN_SRC - the pinned copy
# compared with the console's fixture and every answer of kb_nav_index.glob_match_any / fnmatch.fnmatch repeated in Java.
$JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.KbGlobE2E "$here/../tests/kb-nav-glob-cases.json"
# the glob matcher has no backtracking regex (review 2026-12-16 round 5): adversarial patterns within budget on a 256 KB stack, and
# 50 000 random pattern/path pairs (tests/glob-fuzz.py, fixed seed) answered exactly as Python's fnmatch answers them
$JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.KbGlobFuzzE2E perf "$here/../tests/kb-nav-glob-perf.json"
# worst-case inputs of the read-action entry points (tests/kb-nav-worst-case.json, also run by tests/worst-case.test.mjs): the frontmatter
# parser and the anchor index's glob matching with its per-query step budget (review 2026-12-16 round 6)
$JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.WorstCaseE2E "$here/../tests/kb-nav-worst-case.json"
if command -v python3 >/dev/null 2>&1; then
  python3 -I "$here/../tests/glob-fuzz.py" 50000 20261216 > "$tmp/glob-fuzz.jsonl"
  $JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.KbGlobFuzzE2E fuzz "$tmp/glob-fuzz.jsonl"
else
  echo "SKIP glob fuzz against Python: python3 was not found"
fi
if [ -n "${CORVIN_SRC:-}" ] && [ -f "$CORVIN_SRC/core/console/corvin_console/kb_nav_index.py" ]; then
  if cmp -s "$here/../tests/kb-nav-glob-cases.json" "$CORVIN_SRC/core/console/tests/fixtures/kb_nav/glob_cases.json"; then
    echo "PASS glob cases: tests/kb-nav-glob-cases.json is byte-identical to the console's fixture"
  else
    echo "FAIL glob cases: tests/kb-nav-glob-cases.json differs from $CORVIN_SRC/core/console/tests/fixtures/kb_nav/glob_cases.json"; exit 1
  fi
  python3 -I "$here/../tests/print-kb-glob.py" "$CORVIN_SRC" > "$tmp/glob-py.txt"
  $JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.PrintKbGlob "$tmp/glob-py.txt"
else
  echo "SKIP glob parity with Python: set CORVIN_SRC to a CorvinOS checkout that has core/console/corvin_console/kb_nav_index.py"
fi

# The anchor-index contract both hosts share: the notice for an unusable / truncated / heavily skipped index (tests/kb-nav-notice-cases.json,
# the cases anchors.js is tested with), the schema's skip reasons, and the ONE set of evidence kinds (webview = VS Code = JetBrains).
$JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.KbAnchorContractE2E "$here/.."
# the line-level anchors (Corvin-Knowledge ADR-2355): the same cases as tests/lineanchors.test.mjs, and the relay rule they need
$JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.KbLineRowsE2E
# The resolution rules (order of the knowledge bases, a renumbered id, where evidence lies): the cases kbresolve.js is tested with
$JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.KbResolveE2E "$here/.."

# Parity: the install scripts of both IDEs must be byte-identical (tests/print-plans.mjs creates the folders and prints the plans).
if command -v node >/dev/null 2>&1; then
  plans="$(mktemp -d)"
  node "$here/../tests/print-plans.mjs" "$plans/root" > "$plans/node.txt"
  $JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.PrintPlans "$plans/root" > "$plans/java.txt"
  if diff "$plans/node.txt" "$plans/java.txt" > "$plans/diff.txt"; then
    echo "PASS install plans: $(wc -l < "$plans/node.txt") cases are byte-identical in Node and Java"
  else
    echo "FAIL install plans differ between Node and Java:"; head -c 3000 "$plans/diff.txt"; rm -rf "$plans"; exit 1
  fi
  rm -rf "$plans"
  # The diff model (the "before" text of a side-by-side diff) must follow the shared Node rules byte for byte.
  node "$here/../tests/print-diff.mjs" > "$tmp/diff-node.txt"
  $JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.PrintDiff > "$tmp/diff-java.txt"
  if diff "$tmp/diff-node.txt" "$tmp/diff-java.txt" > "$tmp/diff-diff.txt"; then
    echo "PASS diff model: $(wc -l < "$tmp/diff-node.txt") cases are byte-identical in Node and Java"
  else
    echo "FAIL diff model differs between Node and Java:"; head -c 3000 "$tmp/diff-diff.txt"; exit 1
  fi
  # The console-readiness verdict (healthz AND /console/) must decide and say the same in both IDEs.
  node "$here/../tests/print-console-ready.mjs" > "$tmp/ready-node.txt"
  $JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.PrintConsoleReady > "$tmp/ready-java.txt"
  if diff "$tmp/ready-node.txt" "$tmp/ready-java.txt" > "$tmp/ready-diff.txt"; then
    echo "PASS console readiness: $(wc -l < "$tmp/ready-node.txt") cases are byte-identical in Node and Java"
  else
    echo "FAIL console readiness differs between Node and Java:"; head -c 3000 "$tmp/ready-diff.txt"; exit 1
  fi
else
  echo "SKIP install plan and diff model parity: node was not found"
fi
# Offline checks of the install-path fixes that need the IDE's own classes (the pseudo-terminal sign-in, call-site pins in ChatPanel).
ide_cp="$(find "$IDE_HOME/lib" -maxdepth 1 -name '*.jar' | tr '\n' ':')"
mkdir -p "$tmp/ide"
"$JAVA_HOME/bin/javac" --release 21 -encoding UTF-8 -cp "$ide_cp" -d "$tmp/ide" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/CorvinSetup.java" \
  "$here/src/main/java/com/corvinlabs/corvinos/chat/PtyRun.java" \
  "$here/src/test/java/com/corvinlabs/corvinos/chat/InstallFixesE2E.java"
$JAVA -cp "$tmp/ide:$ide_cp" com.corvinlabs.corvinos.chat.InstallFixesE2E "$here/src/main/java/com/corvinlabs/corvinos/chat/ChatPanel.java"
# Offline checks of the review fixes (navigation, environment, secrets, drops, notices, save name, speech queue, streamed save).
$JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.ReviewFixesE2E
# Second review round: the speech queue after an Error, a stopped save while the console stalls, the moved docs/ report, and source pins for
# the console window following an address change and the full screen button following the IDE.
$JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.ReviewRound2E2E "$here/src/main/java/com/corvinlabs/corvinos/chat"
# Cross-platform behaviour (Windows, macOS, Linux): the recorder's formats and silence check, the Save dialog's file name, where tools are searched, shortcuts.
$JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.PlatformFixesE2E "$here/src/main/java/com/corvinlabs/corvinos/chat"
# HTTP errors and unreadable answers of a real fake console (the JDK's HttpServer): the same codes as the Node client, read as "api".
$JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.HttpErrorsE2E
# 0.5.5: Repair CorvinOS against a real fake console whose web interface is gone, platform-correct next steps, the tripwire's refusal read
# from the run's real log file (only explained, never acted on).
$JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.RepairFlowE2E
# 0.6.3 (docs/ADR-0011): the automatic setup's lock and attempt record shared with the VS Code extension (the real setup.mjs through node)
if command -v node >/dev/null 2>&1; then
  $JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.AutoSetupE2E "$here/../shared/client/setup.mjs" "$(command -v node)"
else
  echo "SKIP automatic setup files shared with Node: node was not found"
fi
# the live part: only a console whose PORT is not 8765 (any host form, any path) unless CORVIN_E2E_ALLOW_LIVE_CONSOLE=1 - the shared cases of
# tests/live-console-cases.json first (the same answers as tests/live-console.cjs)
LIVE_CONSOLE_CASES="$here/../tests/live-console-cases.json" $JAVA -cp "$tmp:$gson" com.corvinlabs.corvinos.chat.ClientE2E
