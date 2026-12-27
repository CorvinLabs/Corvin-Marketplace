#!/bin/sh
# Builds the JetBrains plugin ZIP without Gradle: compiles against an installed
# IDE (IDE_HOME) and packages the store layout
#   corvinos-chat/lib/corvinos-chat.jar
# Since the 2025.3 unification, PyCharm Community and Professional are the SAME download (JetBrains
# retired the separate smaller Community jar set); what "Community" means now is a license tier that
# gates specific Pro-only modules at runtime, not a smaller classpath to compile against. So this build
# cannot (and need not) prove Community-safety by which IDE_HOME it points at - it proves it the way
# plugin.xml already does: no <product-descriptor> (that is what marks a plugin as needing a paid
# license) and no <depends> on a paid-tier module. Verified for this plugin: only
# com.intellij.modules.platform, com.intellij.modules.jcef and org.jetbrains.plugins.terminal are
# declared, all free on every edition, and no Java source here imports a Pro-only package
# (com.intellij.database.*, com.intellij.javaee.*, com.jetbrains.python.django.* and the like).
# IDE_HOME only needs to satisfy plugin.xml's own since-build; override it to compile against any
# installed JetBrains IDE that does.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
# Compile against the OLDEST supported platform (since-build), so no newer-only call slips in.
IDE_HOME=${IDE_HOME:-/snap/pycharm-professional/current}
JAVA_HOME=${JAVA_HOME:-$IDE_HOME/jbr}
VERSION=$(sed -n 's:.*<version>\(.*\)</version>.*:\1:p' "$here/src/main/resources/META-INF/plugin.xml" | head -1)
out="$here/build"
rm -rf "$out"
mkdir -p "$out/classes" "$out/dist/corvinos-chat/lib"
cp="$(find "$IDE_HOME/lib" "$IDE_HOME/plugins/jcef-plugin/lib" "$IDE_HOME/plugins/terminal/lib" -name '*.jar' | tr '\n' ':')"
"$JAVA_HOME/bin/javac" --release 21 -encoding UTF-8 -Xlint:all,-processing,-serial,-options,-classfile -Werror \
  -cp "$cp" -d "$out/classes" $(find "$here/src/main/java" -name '*.java')
cp -r "$here/src/main/resources/." "$out/classes/"
# The JBR ships no `jar` tool; Python's zipfile writes the same archive format.
python3 - "$out" "$VERSION" <<'PY'
import os, sys, zipfile
out, version = sys.argv[1], sys.argv[2]
def pack(src, dest, prefix=""):
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as z:
        if dest.endswith(".jar"):
            z.writestr("META-INF/MANIFEST.MF", "Manifest-Version: 1.0\r\nCreated-By: corvinos-chat build.sh\r\n\r\n")
        for root, _, files in sorted(os.walk(src)):
            for f in sorted(files):
                full = os.path.join(root, f)
                rel = os.path.relpath(full, src).replace(os.sep, "/")
                z.write(full, prefix + rel)
pack(f"{out}/classes", f"{out}/dist/corvinos-chat/lib/corvinos-chat.jar")
pack(f"{out}/dist/corvinos-chat", f"{out}/dist/corvinos-chat-{version}.zip", "corvinos-chat/")
PY
echo "built $out/dist/corvinos-chat-$VERSION.zip"
