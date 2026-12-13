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
