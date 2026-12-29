import test from "node:test";
import assert from "node:assert/strict";
import { parseUnified, reverseApply, firstChangedLine } from "../shared/client/diffmodel.mjs";

const h = parseUnified("@@ -1,3 +1,3 @@\n a\n-b\n+b2\n c");
test("the file before a change is rebuilt from the hunks and the file as it is now", () => {
  assert.deepEqual(reverseApply("a\nb2\nc\nd\ne\n", h), { ok: true, before: "a\nb\nc\nd\ne\n" });
  assert.equal(firstChangedLine(h), 2);
});
test("a created file goes back to empty; a pure deletion comes back; CRLF is kept", () => {
  assert.deepEqual(reverseApply("new\nline2\n", parseUnified("@@ -0,0 +1,2 @@\n+new\n+line2")), { ok: true, before: "" });
  assert.deepEqual(reverseApply("x\ny\n", parseUnified("@@ -1,3 +1,2 @@\n x\n-gone\n y")), { ok: true, before: "x\ngone\ny\n" });
  assert.deepEqual(reverseApply("a\r\nb2\r\nc\r\n", h), { ok: true, before: "a\r\nb\r\nc\r\n" });
});
test("a file that moved on since is never given a made-up before", () => {
  assert.equal(reverseApply("changed since\n", h).ok, false);
  assert.equal(reverseApply("a\nOTHER\nc\n", h).ok, false);
  assert.equal(reverseApply("a\nb2\nc\n", []).ok, false);
});

test("a diff that ends with a newline has no extra line; a context line trimmed to nothing still counts", () => {
  const ends = parseUnified("@@ -1,2 +1,2 @@\n a = 1\n-b = 0\n+b = 3\n");
  assert.equal(ends[0].lines.length, 3);
  assert.deepEqual(reverseApply("a = 1\nb = 3\n", ends), { ok: true, before: "a = 1\nb = 0\n" });
  assert.equal(reverseApply("a = 1\nb = 2\n", ends).ok, false);
  const trimmed = parseUnified("@@ -1,3 +1,3 @@\n a\n\n-b\n+c\n");
  assert.deepEqual(reverseApply("a\n\nc\n", trimmed), { ok: true, before: "a\n\nb\n" });
});
