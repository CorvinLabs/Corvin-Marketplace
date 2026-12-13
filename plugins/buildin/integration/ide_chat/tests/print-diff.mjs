// Prints what shared/client/diffmodel.mjs makes of a fixed list of diffs, one JSON line per case. The JetBrains plugin prints the same
// lines from Java (jetbrains/src/test/.../PrintDiff.java); jetbrains/test.sh diffs the two outputs, so the Java port is known to follow
// the same rules byte for byte.
import { parseUnified, reverseApply, firstChangedLine } from "../shared/client/diffmodel.mjs";

const cases = [
  ["replace one line", "a\nb2\nc\nd\ne\n", "@@ -1,3 +1,3 @@\n a\n-b\n+b2\n c"],
  ["new file", "new file\nline2\n", "@@ -0,0 +1,2 @@\n+new file\n+line2"],
  ["deletion only", "x\ny\n", "@@ -1,3 +1,2 @@\n x\n-gone\n y"],
  ["file moved on", "changed since\n", "@@ -1,3 +1,3 @@\n a\n-b\n+b2\n c"],
  ["crlf kept", "a\r\nb2\r\nc\r\n", "@@ -1,3 +1,3 @@\n a\n-b\n+b2\n c"],
  ["two hunks", "a\nB\nc\nd\ne\nf\nG\nh\n", "@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n@@ -5,4 +5,4 @@\n e\n f\n-g\n+G\n h"],
  ["hunks out of order", "a\nB\nc\nd\ne\nf\nG\nh\n", "@@ -5,4 +5,4 @@\n e\n f\n-g\n+G\n h\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c"],
  ["overlapping hunks", "a\nB\nc\n", "@@ -1,2 +1,2 @@\n a\n-b\n+B\n@@ -2,2 +2,2 @@\n B\n-c\n+c"],
  ["no trailing eol", "a\nb2", "@@ -1,2 +1,2 @@\n a\n-b\n+b2\n\\ No newline at end of file"],
  ["all lines added to empty before", "only\n", "@@ -0,0 +1 @@\n+only"],
  ["all lines removed", "", "@@ -1,2 +0,0 @@\n-one\n-two"],
  ["deletion at end", "a\n", "@@ -1,2 +1 @@\n a\n-b"],
  ["context trimmed to nothing", "a\n\nc2\n", "@@ -1,3 +1,3 @@\n a\n\n-c\n+c2"],
  ["not a diff", "a\n", "hello\nworld"],
  ["empty diff", "a\n", ""],
  ["unicode", "grüße\nneu 报告\n", "@@ -1,2 +1,2 @@\n grüße\n-alt\n+neu 报告"],
];
for (const [name, current, diff] of cases) {
  const hunks = parseUnified(diff);
  const r = reverseApply(current, hunks);
  console.log(`${name}\t${JSON.stringify({ hunks: hunks.length, first: firstChangedLine(hunks), ok: r.ok, before: r.before ?? null, reason: r.reason ?? null })}`);
}
