// Issue #76: `built` and `fixed` are refused while the branch is behind origin/main, and every
// builder launch first brings its branch up to origin/main (a clean merge committed, a conflicting
// one aborted and named in the builder's prompt). Through the real `factory` command, from itemAt,
// with stand-in orca (logging its prompt) and gh (the PR's body and head as the workspace has them).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { itemAt } from "./test-helpers.mjs";

function script(file, body) {
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

// An item at `station` with stand-ins for orca and gh on its PATH, and a guard to install.
function setup(station, id = "i5") {
  const savedPath = process.env.PATH;
  // itemAt captures process.env when it builds its command, so PATH goes first.
  const bin = join(mkdtempSync(join(tmpdir(), "main-gate-")), "bin");
  mkdirSync(bin);
  const orcaLog = join(bin, "..", "orca.log");
  writeFileSync(orcaLog, "");
  process.env.PATH = `${bin}:${savedPath}`;
  let p;
  try {
    p = itemAt(station, { id });
  } finally {
    process.env.PATH = savedPath;
  }
  script(
    join(bin, "orca"),
    `printf '%s\\n' "$@" >> ${JSON.stringify(orcaLog)}\necho '{}'`,
  );
  script(
    join(bin, "gh"),
    `if [ "$1" = pr ] && [ "$2" = view ]; then
  head=$(git -C ${JSON.stringify(p.work)} rev-parse HEAD)
  printf '{"body":"The build\\\\n\\\\nFactory-Item: ${id}","headRefOid":"%s","state":"OPEN"}\\n' "$head"
else echo '[]'; fi`,
  );
  mkdirSync(join(p.dir, "engine", "bin"), { recursive: true });
  writeFileSync(join(p.dir, "engine", "bin", "guard.mjs"), "");
  const sh = (cwd, ...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  const who = ["-c", "user.email=m@example.com", "-c", "user.name=m"];
  // main moves on origin: a commit in the project, pushed.
  const moveMain = (file = "main.txt", text = "main moved\n") => {
    writeFileSync(join(p.root, file), text);
    sh(p.root, "add", file);
    sh(p.root, ...who, "commit", "-q", "-m", `main: ${file}`);
    sh(p.root, "push", "-q", "origin", "main");
    return sh(p.root, "rev-parse", "HEAD");
  };
  const mergeMain = () => {
    p.git("fetch", "-q", "origin", "main");
    p.git("merge", "-q", "--no-edit", "origin/main");
    p.git("push", "-q", "origin", "HEAD");
  };
  const prompt = () => readFileSync(orcaLog, "utf8");
  return { ...p, moveMain, mergeMain, prompt, sh };
}

const refusedBehind = (r, type) => {
  assert.notEqual(r.status, 0, "the event is refused");
  assert.match(r.stderr, /behind origin\/main/);
  assert.match(r.stderr, /git merge origin\/main/);
  assert.match(r.stderr, new RegExp(`send ${type} again`));
};

test("built is refused while the branch is behind origin/main, and nothing is saved", () => {
  const p = setup("build");
  const before = p.state();
  const head = p.head();
  p.moveMain();
  const r = p.run(p.work, "event", p.id, "built", "--pr", "1", "--no-launch");
  refusedBehind(r, "built");
  assert.equal(p.state().station, "build");
  assert.deepEqual(p.state().history, before.history);
  assert.equal(p.head(), head);
});

test("built after merging origin/main moves the item to verify on the merge", () => {
  const p = setup("build");
  p.moveMain();
  p.mergeMain();
  p.factory(p.work, "event", p.id, "built", "--pr", "1", "--no-launch");
  assert.equal(p.state().station, "verify");
  assert.equal(p.state().history.at(-1).detail, p.head());
});

test("built on a branch main never left is accepted as before", () => {
  const p = setup("build");
  p.factory(p.work, "event", p.id, "built", "--pr", "1", "--no-launch");
  assert.equal(p.state().station, "verify");
});

test("fixed is refused while behind origin/main, and accepted once it is merged", () => {
  const p = setup("ci-fix");
  const before = p.state();
  p.moveMain();
  const r = p.run(p.work, "event", p.id, "fixed", "--no-launch");
  refusedBehind(r, "fixed");
  assert.equal(p.state().station, "ci-fix");
  assert.deepEqual(p.state().history, before.history);
  p.mergeMain();
  p.factory(p.work, "event", p.id, "fixed", "--no-launch");
  assert.notEqual(p.state().station, "ci-fix");
  assert.equal(p.state().history.at(-1).detail, p.head());
});

test("contract-ok merges origin/main into the branch before the builder starts", () => {
  const p = setup("contract");
  const head = p.head();
  const main = p.moveMain();
  p.factory(
    p.root,
    "event",
    p.id,
    "contract-ok",
    "--detail",
    "1 scenario",
    "--kind",
    "routine",
    "--size",
    "normal",
  );
  assert.equal(p.state().station, "build");
  const parents = p.git("rev-list", "--parents", "-n", "1", "HEAD").split(" ");
  assert.deepEqual(parents.slice(1), [head, main]);
  assert.equal(p.git("status", "--porcelain"), "");
  assert.ok(!existsSync(join(p.work, ".git", "MERGE_HEAD")));
  assert.match(p.prompt(), /agent/);
  assert.doesNotMatch(p.prompt(), /conflicts with origin\/main/);
});

const fail = (p) =>
  p.factory(
    p.root,
    "event",
    p.id,
    "verify-fail",
    "--summary",
    "A miss.",
    "--detail",
    "scenario 1 fails",
  );

test("verify-fail merges origin/main cleanly before the builder relaunches", () => {
  const p = setup("verify");
  const head = p.head();
  const main = p.moveMain();
  fail(p);
  assert.equal(p.state().station, "build");
  const parents = p.git("rev-list", "--parents", "-n", "1", "HEAD").split(" ");
  assert.deepEqual(parents.slice(1), [head, main]);
});

test("a conflicting merge is aborted and the builder's prompt says the branch conflicts with origin/main; once merged, built ends at verify", () => {
  const p = setup("verify");
  const head = p.head();
  p.moveMain("app.js", "export const built = false;\n");
  fail(p);
  assert.equal(p.state().station, "build");
  assert.equal(p.head(), head);
  assert.equal(p.git("status", "--porcelain"), "");
  assert.ok(!existsSync(join(p.work, ".git", "MERGE_HEAD")));
  assert.match(p.prompt(), /conflicts with origin\/main/);
  assert.match(p.prompt(), /git merge origin\/main/);
  // The builder merges and resolves.
  p.git("fetch", "-q", "origin", "main");
  try {
    p.git("merge", "-q", "--no-edit", "origin/main");
  } catch {
    // the conflict, as the prompt said
  }
  writeFileSync(join(p.work, "app.js"), "export const built = 1;\n");
  p.git("add", "app.js");
  p.git("commit", "-q", "--no-edit");
  p.git("push", "-q", "origin", "HEAD");
  p.factory(p.work, "event", p.id, "built", "--pr", "1", "--no-launch");
  assert.equal(p.state().station, "verify");
});

test("a builder relaunched on a branch that holds origin/main gets no new commit", () => {
  const p = setup("verify");
  const head = p.head();
  fail(p);
  assert.equal(p.state().station, "build");
  assert.equal(p.head(), head);
});
