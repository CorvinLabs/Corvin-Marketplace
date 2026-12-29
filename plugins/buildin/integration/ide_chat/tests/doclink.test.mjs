// The pure parts of a link from the chat to a document: how a link target is read (webview) and how a path / heading anchor is resolved
// (host). No browser, no VS Code: the same answers on Windows, macOS and Linux.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const DocLink = require(join(root, "vscode/src/doclink.js"));
globalThis.document = {};                                   // markdown.js is a browser script; localTarget touches no DOM
require(join(root, "shared/webview/markdown.js"));
const { localTarget } = globalThis.CorvinMarkdown;

test("localTarget reads every platform form of a link target", () => {
  const cases = {
    "src/app/parser.py": { path: "src/app/parser.py" },
    "src/app.py#L42": { path: "src/app.py", line: 42 },
    "src/app.py#L10-L20": { path: "src/app.py", line: 10, endLine: 20 },
    "src/app.py#L5C3": { path: "src/app.py", line: 5, col: 3 },
    "src/app.py:42:7": { path: "src/app.py", line: 42, col: 7 },
    "./docs/guide.md": { path: "docs/guide.md" },
    ".\\docs\\guide.md": { path: "docs\\guide.md" },
    "../docs/guide.md#install-steps": { path: "../docs/guide.md", anchor: "install-steps" },
    "/home/u/p/x.py": { path: "/home/u/p/x.py" },
    "file:///home/u/p/y%20z.py#L3": { path: "/home/u/p/y z.py", line: 3 },
    "file:///C:/Users/me/a.py#L3": { path: "C:/Users/me/a.py", line: 3 },
    "file://localhost/home/u/a.py": { path: "/home/u/a.py" },
    "vscode://file/home/u/p/w.py:5:2": { path: "/home/u/p/w.py", line: 5, col: 2 },
    "vscode://file/C:/p/w.py:5": { path: "C:/p/w.py", line: 5 },
    "C:\\p\\src\\a.py:9": { path: "C:\\p\\src\\a.py", line: 9 },
    "C:\\p\\src\\a.py": { path: "C:\\p\\src\\a.py" },
    "C:/p/a.py": { path: "C:/p/a.py" },
    "docs/a.md?plain=1#L2": { path: "docs/a.md", line: 2 },
    "docs/ü ö.md": { path: "docs/ü ö.md" },
    "src/app/": { path: "src/app/" },
  };
  for (const [url, want] of Object.entries(cases)) assert.deepEqual(localTarget(url), want, url);
});

test("localTarget refuses what is not a place in the workspace", () => {
  for (const url of ["javascript:alert(1)", "JaVaScRiPt:x", "data:text/html,x", "vbscript:x", "vscode://settings/x", "ftp://h/x", "#heading", "", ".", "./", "a\u0000b", "x".repeat(2001)]) {
    assert.equal(localTarget(url), null, JSON.stringify(url.slice(0, 20)));
  }
});

test("relativeParts reads both separators and collapses . and ..", () => {
  const r = DocLink.relativeParts;
  assert.deepEqual(r("src/app/parser.py"), { parts: ["src", "app", "parser.py"], up: 0 });
  assert.deepEqual(r(".\\src\\app\\x.py"), { parts: ["src", "app", "x.py"], up: 0 }, "Windows separators");
  assert.deepEqual(r("a/b/../c.md"), { parts: ["a", "c.md"], up: 0 });
  assert.deepEqual(r("../../src/x.py"), { parts: ["src", "x.py"], up: 2 }, "what leaves the assistant's folder is counted, not followed");
  assert.deepEqual(r("//a///b/"), { parts: ["a", "b"], up: 0 });
  assert.deepEqual(r(""), { parts: [], up: 0 });
});

test("anchorLine follows GitHub's heading slugs", () => {
  const md = "# Guide\n\n## Install steps\n\n<a name=\"manual\"></a>\ntext\n\n```\n## fenced\n```\n\n## Usage\n\n## Usage\n\n## Über uns & Co.\n\n## `code` **bold** [link](x)\n";
  const a = (x) => DocLink.anchorLine(md, x);
  assert.equal(a("install-steps"), 3);
  assert.equal(a("Install-Steps"), 3, "case-insensitive");
  assert.equal(a("manual"), 5, "an explicit anchor");
  assert.equal(a("fenced"), null, "a heading inside a code fence is none");
  assert.equal(a("usage"), 12);
  assert.equal(a("usage-1"), 14, "the second heading with the same text");
  assert.equal(a("über-uns--co"), 16, "letters of every script are kept, punctuation dropped");
  assert.equal(a("code-bold-link"), 18);
  assert.equal(a("Install steps"), 3, "the heading text itself also matches");
  assert.equal(a("nope"), null);
  assert.equal(DocLink.anchorLine("a\r\n# One\r\n", "one"), 2, "CRLF files (Windows)");
});

test("opensInViewer: what the text editor cannot show", () => {
  for (const f of ["a.png", "B.JPG", "c.pdf", "d.ipynb", "e.mp4"]) assert.equal(DocLink.opensInViewer(f), true, f);
  for (const f of ["a.md", "b.py", "c.json", "d", "e.png.txt"]) assert.equal(DocLink.opensInViewer(f), false, f);
});
