// The secret rule of a folder attachment, the SAME in all three places that apply it: the VS Code host (vscode/src/attachments.js), the
// webview's folder drop (shared/webview/rich.js) and the JetBrains host (Attachments.java, checked by ReviewFixesE2E against the same
// tests/secret-rule.json). B4 of the review of 2026-12-14 added names (.envrc, .git-credentials, Terraform state and variables, ...),
// the .config/gh folder, the folders ABOVE a picked folder, and hard links.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, writeFileSync, linkSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const A = createRequire(import.meta.url)(join(root, "vscode/src/attachments.js"));
const cases = JSON.parse(readFileSync(join(root, "tests/secret-rule.json"), "utf8"));

/** rich.js's rule, cut out between its markers and run on its own (the webview file is a browser script). */
function richRule() {
  const src = readFileSync(join(root, "shared/webview/rich.js"), "utf8");
  const m = /\/\/ ---- secret rule \(begin\)([\s\S]*?)\/\/ ---- secret rule \(end\)/.exec(src);
  assert.ok(m, "rich.js marks its secret rule");
  return new Function(`${m[1]}; return { isSecretName, isSecretDir, isSecretPath };`)();
}

for (const [where, rule] of [["attachments.js", () => A], ["rich.js", richRule]]) {
  test(`${where}: every secret name, folder and path of the shared list is caught; the ordinary ones are not`, () => {
    const r = rule();
    for (const n of cases.secretFiles) assert.equal(r.isSecretName(n), true, n);
    for (const n of cases.keptFiles) assert.equal(r.isSecretName(n), false, n);
    for (const p of cases.secretPaths) assert.equal(r.isSecretPath(p), true, p.join("/"));
    for (const p of cases.keptPaths) assert.equal(r.isSecretPath(p), false, p.join("/"));
  });
}

test("attachments.js: .config/gh inside a folder, a folder picked INSIDE a secret folder and hard links are left out", (t) => {
  if (process.platform === "win32") return t.skip("hard links");
  const d = mkdtempSync(join(tmpdir(), "ide-sec2-"));
  try {
    const p = join(d, "proj");
    mkdirSync(join(p, ".config", "gh"), { recursive: true });
    mkdirSync(join(p, "src"), { recursive: true });
    writeFileSync(join(p, ".config", "gh", "hosts.yml"), "oauth_token: s");
    writeFileSync(join(p, ".config", "other.txt"), "k");
    writeFileSync(join(p, "src", "a.txt"), "k");
    mkdirSync(join(d, ".ssh"));
    writeFileSync(join(d, ".ssh", "id_rsa"), "PRIVATE");
    linkSync(join(d, ".ssh", "id_rsa"), join(p, "src", "notes.txt"));      // the same file under an innocent name
    const w = A.walkFolder(p);
    assert.deepEqual(w.files.map((f) => f.name).sort(), ["proj__.config__other.txt", "proj__src__a.txt"]);
    assert.ok(w.skipped.some((s) => s.name === "proj__.config__gh" && s.error === A.SECRET_LEFT_OUT), JSON.stringify(w.skipped));
    assert.ok(w.skipped.some((s) => s.name === "proj__src__notes.txt" && s.error === A.HARDLINK_LEFT_OUT), JSON.stringify(w.skipped));
    // a folder picked inside a secret folder (~/.aws/sso): every part of its path counts, not only its own name
    mkdirSync(join(d, ".aws", "sso", "cache"), { recursive: true });
    writeFileSync(join(d, ".aws", "sso", "cache", "token.json"), "s");
    const c = A.collect([join(d, ".aws", "sso")]);
    assert.deepEqual(c.items, []);
    assert.deepEqual(c.skipped.map((s) => [s.name, s.error]), [["sso", A.SECRET_FOLDER_LEFT_OUT]]);
    // a single file picked on its own is still the person's to send
    assert.deepEqual(A.collect([join(d, ".ssh", "id_rsa")]).items.map((i) => i.name), ["id_rsa"]);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
