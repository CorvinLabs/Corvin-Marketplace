// The whole product chain against a RUNNING console with the amended autosave (ADR-2345), with the REAL assistant:
// retrofit a plain git folder (adopt, features, write access), attach a chat, let Claude write a file in a turn, and
// find it committed BY CORVIN (the prompt forbids git, so only the autosave can have made the commit) - while the person's own
// uncommitted file stays untouched. Without that sentence the assistant commits its own work, as the project rules tell it to.
// Costs one short model turn and registers a project, so it only runs when asked for:
//   CORVIN_E2E_PROJECT_DIR=<absolute, empty, outside /tmp> CORVIN_URL=http://127.0.0.1:8799 node --test tests/e2e-live-project.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CorvinClient, ChatConnection } from "../shared/client/corvin-client.mjs";

const dir = process.env.CORVIN_E2E_PROJECT_DIR;
import liveConsole from "./live-console.cjs";

// only a console CORVIN_URL names, never 8765 without CORVIN_E2E_ALLOW_LIVE_CONSOLE=1 (tests/live-console.cjs)
const target = liveConsole.liveConsoleTarget();
if (target.refused) test("the live console is refused", () => { throw new Error(target.refused); });
const base = target.base;
const up = dir && base && (await fetch(`${base}/console/`).then((r) => r.ok, () => false));
let roomy = false;
if (up) {
  const probe = new CorvinClient({ baseUrl: base });
  await probe.login();
  roomy = (await probe.listSessions()).length <= 48;
}
const skip = !dir ? "set CORVIN_E2E_PROJECT_DIR to run" : !base ? target.skip || target.refused : !up ? "no console running" : !roomy && "console is at its chat limit";
const git = (...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();

test("retrofit a folder, attach a chat, the assistant writes a file, Corvin commits it", { skip, timeout: 400000 }, async () => {
  mkdirSync(dir, { recursive: true });
  assert.deepEqual(readdirSync(dir), [], "the folder must be empty");
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  writeFileSync(join(dir, "calc.py"), "def add(a, b):\n    return a + b\n");
  git("add", "-A");
  execFileSync("git", ["-C", dir, "-c", "user.name=probe", "-c", "user.email=probe@example.invalid", "commit", "-q", "-m", "init"]);
  writeFileSync(join(dir, "mine.txt"), "the person's own work, never committed by Corvin");

  const c = new CorvinClient({ baseUrl: base });
  await c.login();
  const project = await c.api("POST", "/v1/console/projects/adopt", { location: dir, title: "IDE probe" });
  assert.equal(git("log", "-1", "--format=%s"), "project: adopt this folder");
  assert.deepEqual(git("show", "--name-only", "--format=", "HEAD").split("\n"), ["project.yaml"]);
  await c.api("PUT", `/v1/console/projects/${project.id}/features`, { set: { kb: true, tasks: true, graph: true, gates: true, claude: true }, accept_dependencies: true });
  await c.api("PUT", `/v1/console/projects/${project.id}/settings`, { assistant_access: "write", confirm: true });
  const found = await c.projectAt(dir, (p) => p);
  assert.equal(found?.id, project.id);
  assert.equal(found.assistant_access, "write");
  assert.equal(found.kb, true);

  const chat = await c.createSession("ide-chat project e2e");
  const events = [];
  const states = [];
  const conn = new ChatConnection(c, chat.sid, { onEvent: (e) => events.push(e), onState: (s) => states.push(s) });
  try {
    await c.attachProject(project.id, chat.sid);
    await conn.start();
    await new Promise((res) => { const t = setInterval(() => states.includes("connected") && (clearInterval(t), res()), 50); });
    const headBefore = git("rev-parse", "HEAD");
    assert.ok(conn.send("Use your Write tool to create the file notes/ide-probe.md in the project folder " + dir + " with the single line IDE-PROBE-OK. Do not run any git command and do not commit: leave that to Corvin. Then answer with the word done."));
    await new Promise((res, rej) => {
      const t0 = Date.now();
      const t = setInterval(() => {
        if (events.some((e) => e.type === "done")) { clearInterval(t); res(); }
        else if (Date.now() - t0 > 360000) { clearInterval(t); rej(new Error("no done: " + JSON.stringify(events.map((e) => e.type)))); }
      }, 200);
    });
    const file = join(dir, "notes", "ide-probe.md");
    assert.ok(existsSync(file), "the assistant wrote the file: " + JSON.stringify(events.filter((e) => e.type === "tool_use").map((e) => e.name)) + " " + events.filter((e) => e.type === "delta").map((e) => e.text).join("").slice(0, 200));
    assert.match(readFileSync(file, "utf8"), /IDE-PROBE-OK/);
    // The commit is made when the turn is wrapped up, a moment after the `done` event.
    for (let i = 0; i < 60 && git("rev-parse", "HEAD") === headBefore; i++) await new Promise((r) => setTimeout(r, 250));
    assert.notEqual(git("rev-parse", "HEAD"), headBefore, "the file was committed");
    const subject = git("log", "--format=%s", `${headBefore}..HEAD`).split("\n");
    assert.ok(subject.some((s) => s.startsWith("project: chat")), "commit messages: " + subject.join(" | "));
    assert.match(git("ls-files", "--", "notes/ide-probe.md"), /notes\/ide-probe.md/);
    assert.match(git("status", "--porcelain"), /\?\? mine\.txt/, "the person's own file stays uncommitted");
  } finally {
    conn.close();
    await c.deleteSession(chat.sid).catch(() => {});
    await c._request("DELETE", `/v1/console/projects/${project.id}`).catch(() => {});
  }
});
