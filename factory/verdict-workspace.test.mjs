// A verdict is recorded even when the workspace has stray files (#302): untracked files don't
// refuse it, a changed tracked file or another commit does, by name; a verifier launched for an
// item that has left verify doesn't start; another station's verdict says where the item is.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { apply } from "./machine.mjs";
import { sessionCommand } from "./session.mjs";
import { itemAt } from "./test-helpers.mjs";

const CHAT = [
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
];

const entry = (p, event) =>
  p
    .state()
    .history.filter((h) => h.event === event)
    .at(-1);

// The text after "refused: " in the command's error output.
const refusal = (r) => r.stderr.trim().replace(/^refused: /, "");

test("1, 7: untracked files the factory wrote (a brief, a download folder) don't refuse verify-pass; its history lists them", () => {
  const p = itemAt("verify");
  const built = p.head();
  writeFileSync(join(p.work, "brief.md"), "# the designer's brief\n");
  mkdirSync(join(p.work, ".pnpm-store", "v3"), { recursive: true });
  writeFileSync(join(p.work, ".pnpm-store", "v3", "a.tgz"), "x");
  p.factory(
    p.work,
    "event",
    p.id,
    "verify-pass",
    "--sha",
    built,
    "--no-launch",
  );
  const i = p.state();
  assert.equal(i.waiting ?? null, null, JSON.stringify(i.waiting));
  assert.equal(i.station, "ci");
  const pass = entry(p, "verify-pass");
  assert.equal(pass.detail, built);
  assert.deepEqual(pass.untracked, [".pnpm-store/", "brief.md"]);
  // Neither reached the PR.
  assert.throws(() => p.git("show", "HEAD:brief.md"));
  assert.equal(p.git("ls-files", ".pnpm-store"), "");
});

test("1: a clean workspace's verify-pass lists no untracked paths", () => {
  const p = itemAt("verify");
  p.factory(p.work, "event", p.id, "verify-pass", "--no-launch");
  assert.equal(entry(p, "verify-pass").untracked, undefined);
});

test("2: a changed tracked file refuses verify-pass, naming it: commit or restore it", () => {
  const p = itemAt("verify");
  writeFileSync(join(p.work, "app.js"), "export const built = false;\n");
  const r = p.run(p.work, "event", p.id, "verify-pass", "--no-launch");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /app\.js is changed/);
  assert.match(r.stderr, /commit or restore it/);
  assert.equal(p.state().station, "verify");
  assert.equal(p.state().verdict, null);
});

test("3: HEAD at another commit than --sha refuses verify-pass, naming both", () => {
  const p = itemAt("verify");
  const built = p.head();
  writeFileSync(join(p.work, "more.js"), "export const more = 1;\n");
  p.git("add", "more.js");
  p.git("commit", "-q", "-m", "more");
  const now = p.head();
  const r = p.run(
    p.work,
    "event",
    p.id,
    "verify-pass",
    "--sha",
    built,
    "--no-launch",
  );
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes(built), r.stderr);
  assert.ok(r.stderr.includes(now), r.stderr);
  assert.equal(p.state().station, "verify");
});

test("4: a verifier launched for an item at build is refused when its session starts, naming build", () => {
  const p = itemAt("build");
  const out = sessionCommand(
    { items: { [p.id]: p.state() } },
    {
      cwd: p.work,
      argv: CHAT,
      real: "/bin/claude",
      launches: () => ({
        role: "verifier",
        station: "verify",
        at: new Date().toISOString(),
      }),
    },
  );
  assert.equal(out.record, null);
  assert.match(out.refused, /verifier/);
  assert.match(out.refused, /is at build/);
  // An old launch record (a chat started long after) doesn't refuse: the station's role runs.
  const old = sessionCommand(
    { items: { [p.id]: p.state() } },
    {
      cwd: p.work,
      argv: CHAT,
      real: "/bin/claude",
      launches: () => ({
        role: "verifier",
        station: "verify",
        at: new Date(Date.now() - 60 * 60_000).toISOString(),
      }),
    },
  );
  assert.equal(old.refused, undefined);
  assert.equal(old.record.role, "builder");
});

test("4: launching a verifier (a --mode) for an item at build is refused before any session, naming build", () => {
  const p = itemAt("build");
  const r = p.run(p.root, "launch", p.id, "--mode", "review");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /i1 is at build, not verify/);
});

test("6: design-pass while the item is at verify says where it is and what verify expects", () => {
  const p = itemAt("verify");
  // From the design session in the item's workspace.
  const r = p.run(p.work, "event", p.id, "design-pass", "--no-launch");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /i1 is at verify/);
  assert.match(r.stderr, /verify-pass, verify-fail, scenarios-wrong, blocked/);
  assert.match(r.stderr, /design-pass is sent at design/);
  // From outside every workspace (the coordinator): the machine's refusal says the same.
  const o = p.run(p.root, "event", p.id, "design-pass", "--no-launch");
  assert.notEqual(o.status, 0);
  assert.match(
    o.stderr,
    /i1 is at verify, not design: at verify the factory expects verify-pass, verify-fail, scenarios-wrong or blocked/,
  );
  assert.equal(p.state().station, "verify");
  assert.throws(
    () => apply(p.state(), { type: "design-pass" }),
    /at verify the factory expects verify-pass/,
  );
});

test("8: a refused verdict's text goes into the hold unchanged", () => {
  const p = itemAt("verify");
  writeFileSync(join(p.work, "app.js"), "export const built = false;\n");
  const text = refusal(
    p.run(p.work, "event", p.id, "verify-pass", "--no-launch"),
  );
  assert.match(text, /commit or restore it/);
  p.factory(
    p.work,
    "event",
    p.id,
    "blocked",
    "--class",
    "factory",
    "--issue",
    "302",
    "--summary",
    "The pass couldn't be recorded.",
    "--prevent",
    "a verdict the workspace can't refuse",
    "--detail",
    text,
    "--no-launch",
  );
  const held = entry(p, "blocked");
  assert.equal(held.detail, text);
  assert.ok(p.state().waiting);
});
