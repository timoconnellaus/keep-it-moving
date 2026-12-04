// Factory item i141: `built` and `fixed` are refused when the build has its own file at one of
// the item's scenario targets.
//
// i135 (PR #139): the builder wrote its own test at tests/factory-i135.test.ts, a target in the
// item's manifest. The scenario run refused only after the builder's session had ended, and the
// item was held for the coordinator. Now `built` and `fixed` run the same check against the
// item's manifest at the sent commit, in the item's workspace, and refuse the event before
// anything is saved or launched, worded for the builder.
//
// Each test drives the real `factory` command against a throwaway project: a git repository with
// a config, its state and hidden home in a temporary folder, one item, and a stand-in `orca` that
// records every session launched.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const REPO = join(import.meta.dirname, "..");
const ID = "i9";
const BUILDERS = "// the builder's own tests\nconsole.log('builder');\n";
const SCENARIO =
  "// HIDDEN-SCENARIO-TEXT the agreed examples\nconsole.log('scenario');\n";

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "factory-i141-")));

function gitIn(cwd) {
  return (...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

// A project with one item at `station`. Its workspace is a git repository on the item's branch
// with a bare origin; `build` maps a path to the text the builder committed there. `scenarios`
// maps each manifest target (`to`) to the scenario's text (null: no manifest at all).
function project({
  station,
  build = {},
  scenarios = { "tests/factory-i9.test.ts": SCENARIO },
  item: extra = {},
  message = "the build",
}) {
  const dir = tmp();
  const root = join(dir, "repo");
  const work = join(dir, "work");
  const origin = join(dir, "origin.git");
  const state = join(dir, "state");
  const hidden = join(dir, "hidden");
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "reserved-names",
  repo: "me/reserved-names",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(hidden)} },
};
`,
  );
  const rootGit = gitIn(root);
  rootGit("init", "-q", "-b", "main");
  rootGit("add", ".");
  rootGit(
    "-c",
    "user.email=f@x",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "-m",
    "start",
  );

  execFileSync("git", ["init", "-q", "--bare", origin]);
  mkdirSync(work);
  const git = gitIn(work);
  git("init", "-q", "-b", `factory/${ID}`);
  git("config", "user.email", "f@x");
  git("config", "user.name", "f");
  git("remote", "add", "origin", origin);
  writeFileSync(join(work, "app.js"), "built\n");
  for (const [to, text] of Object.entries(build)) {
    mkdirSync(dirname(join(work, to)), { recursive: true });
    writeFileSync(join(work, to), text);
  }
  git("add", ".");
  git("commit", "-q", "-m", message);
  git("push", "-q", "origin", "HEAD");

  if (scenarios) {
    const sdir = join(hidden, "scenarios", ID);
    mkdirSync(sdir, { recursive: true });
    const files = Object.entries(scenarios).map(([to, text], n) => {
      const from = `s${n}-${to.split("/").at(-1)}`;
      writeFileSync(join(sdir, from), text);
      return { from, to };
    });
    writeFileSync(
      join(sdir, "manifest.json"),
      JSON.stringify({ files, commands: ["node -e 0"] }),
    );
    writeFileSync(
      join(sdir, "interface.md"),
      "# Interface\n\n- `app.run(input)` returns the result.\n",
    );
  }

  const item = {
    ...newItem({
      id: ID,
      kind: "factory",
      title: "Reserved names",
      source: { issue: 141 },
    }),
    station,
    worktree: work,
    branch: `factory/${ID}`,
    pr: 51,
    ...extra,
  };
  mkdirSync(state, { recursive: true });
  const stateFile = join(state, "state.json");
  writeFileSync(stateFile, JSON.stringify({ items: { [ID]: item } }));

  // A stand-in `orca` that records every call: a launched session.
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const orcaLog = join(dir, "orca.log");
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{}'\n`,
  );
  chmodSync(join(bin, "orca"), 0o755);

  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_PROJECT: root,
    FACTORY_ENGINE_HOME: join(dir, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const factory = (cwd, ...args) => {
    const r = spawnSync(process.execPath, [FACTORY, ...args], {
      cwd,
      env,
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    return { status: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  };
  const raw = () => readFileSync(stateFile, "utf8");
  const read = () => JSON.parse(raw()).items[ID];
  return { dir, root, work, git, factory, raw, read, orcaLog };
}

const refusedUnchanged = (p, r, before) => {
  assert.notEqual(r.status, 0, `the event was not refused:\n${r.output}`);
  assert.equal(p.raw(), before, "nothing is saved");
  assert.ok(!existsSync(p.orcaLog), "no session was launched");
};

test("1. Given an item whose manifest targets tests/factory-i9.test.ts and a build with its own file there, when the builder sends built, then it is refused naming that file as reserved, the item stays at build, and no session is launched", () => {
  const target = "tests/factory-i9.test.ts";
  const p = project({ station: "build", build: { [target]: BUILDERS } });
  const before = p.raw();
  const r = p.factory(p.work, "event", ID, "built", "--pr", "51");
  refusedUnchanged(p, r, before);
  assert.ok(r.output.includes(target), r.output);
  assert.match(r.output, /reserved/i, r.output);
  assert.match(r.output, /factory-i9/, r.output);
  assert.match(r.output, /rename/i, r.output);
  assert.match(r.output, /\bbuilt\b/, r.output);
  assert.equal(p.read().station, "build");
});

test("2. Given that file renamed and committed, when built is sent, then the item moves to verify", () => {
  const target = "tests/factory-i9.test.ts";
  const p = project({ station: "build", build: { [target]: BUILDERS } });
  const first = p.factory(p.work, "event", ID, "built", "--pr", "51");
  assert.notEqual(first.status, 0, first.output);
  assert.equal(p.read().station, "build");
  p.git("mv", target, "tests/reserved-names.test.ts");
  p.git("commit", "-q", "-m", "name the test after what it tests");
  const head = p.git("rev-parse", "HEAD");
  const r = p.factory(
    p.work,
    "event",
    ID,
    "built",
    "--pr",
    "51",
    "--no-launch",
  );
  assert.equal(r.status, 0, r.output);
  const i = p.read();
  assert.equal(i.station, "verify");
  assert.equal(
    i.history.at(-1).detail,
    head,
    "the built commit is the renamed one",
  );
});

test("3. Given an item whose scenarios were already adopted, when fixed is sent with those files in the build, then it is accepted", () => {
  const target = "tests/factory-i9.test.ts";
  const p = project({
    station: "ci-fix",
    build: { [target]: SCENARIO },
    item: { scenarioFiles: [target] },
  });
  const r = p.factory(p.work, "event", ID, "fixed", "--no-launch");
  assert.equal(r.status, 0, r.output);
  assert.equal(p.read().station, "verify");
});

test("3b. Given scenarios adopted by the factory's own commit (no scenarioFiles recorded), when fixed is sent with those files in the build, then it is accepted", () => {
  const target = "tests/factory-i9.test.ts";
  const p = project({
    station: "ci-fix",
    build: { [target]: SCENARIO },
    message: `Factory ${ID}: the agreed scenarios as regression tests`,
  });
  const r = p.factory(p.work, "event", ID, "fixed", "--no-launch");
  assert.equal(r.status, 0, r.output);
  assert.equal(p.read().station, "verify");
});

test("4. Given a build with another item's factory-i8.test.ts and nothing at its own targets, when built is sent, then it is accepted", () => {
  const p = project({
    station: "build",
    build: { "tests/factory-i8.test.ts": BUILDERS },
  });
  const r = p.factory(
    p.work,
    "event",
    ID,
    "built",
    "--pr",
    "51",
    "--no-launch",
  );
  assert.equal(r.status, 0, r.output);
  assert.equal(p.read().station, "verify");
});

test("5. Given an item at ci-fix whose build has its own file at a scenario target that was never adopted, when the CI fixer sends fixed, then it is refused naming the file as reserved, and nothing is saved or launched", () => {
  const target = "factory/factory-i9.test.mjs";
  const p = project({
    station: "ci-fix",
    build: { [target]: BUILDERS },
    scenarios: { [target]: SCENARIO },
  });
  const before = p.raw();
  const r = p.factory(p.work, "event", ID, "fixed");
  refusedUnchanged(p, r, before);
  assert.ok(r.output.includes(target), r.output);
  assert.match(r.output, /reserved/i, r.output);
  assert.match(r.output, /\bfixed\b/, r.output);
  assert.equal(p.read().station, "ci-fix");
});

test("6. Given two scenario targets with the build's own file at only one, when built is sent, then the refusal names only that file and says nothing of the scenarios' contents", () => {
  const taken = "tests/factory-i9-billing.test.ts";
  const free = "e2e/factory-i9.spec.ts";
  const p = project({
    station: "build",
    build: { [taken]: BUILDERS },
    scenarios: { [taken]: SCENARIO, [free]: SCENARIO },
  });
  const before = p.raw();
  const r = p.factory(p.work, "event", ID, "built", "--pr", "51");
  refusedUnchanged(p, r, before);
  assert.ok(r.output.includes(taken), r.output);
  assert.ok(
    !r.output.includes(free),
    `names a file the build doesn't have:\n${r.output}`,
  );
  assert.ok(!r.output.includes("HIDDEN-SCENARIO-TEXT"), r.output);
  assert.ok(
    !r.output.includes("s0-"),
    `names the hidden scenario's own file:\n${r.output}`,
  );
});

test("7. Given a build with its own file at a scenario target, when the coordinator sends built --skip-checks from outside the workspace, then it is still refused", () => {
  const target = "tests/factory-i9.test.ts";
  const p = project({ station: "build", build: { [target]: BUILDERS } });
  const head = p.git("rev-parse", "HEAD");
  const before = p.raw();
  const r = p.factory(
    p.root,
    "event",
    ID,
    "built",
    "--pr",
    "51",
    "--sha",
    head,
    "--skip-checks",
  );
  refusedUnchanged(p, r, before);
  assert.ok(r.output.includes(target), r.output);
  assert.match(r.output, /reserved/i, r.output);
  assert.equal(p.read().station, "build");
});

test("8. Given a build whose file at a scenario target was removed in a later commit, when built is sent from the later commit, then it is accepted (the check reads the sent commit)", () => {
  const target = "tests/factory-i9.test.ts";
  const p = project({ station: "build", build: { [target]: BUILDERS } });
  p.git("rm", "-q", target);
  p.git("commit", "-q", "-m", "drop it");
  const r = p.factory(
    p.work,
    "event",
    ID,
    "built",
    "--pr",
    "51",
    "--no-launch",
  );
  assert.equal(r.status, 0, r.output);
  assert.equal(p.read().station, "verify");
});

test("9. Given an item with no scenarios written, when built is sent, then it is accepted as today", () => {
  const p = project({
    station: "build",
    build: { "tests/factory-i9.test.ts": BUILDERS },
    scenarios: null,
  });
  const r = p.factory(
    p.work,
    "event",
    ID,
    "built",
    "--pr",
    "51",
    "--no-launch",
  );
  assert.equal(r.status, 0, r.output);
  assert.equal(p.read().station, "verify");
});

test("10. The builder's role brief and the engine's builder digest say to name tests after what they test, never factory-<id>", () => {
  for (const file of [
    join(REPO, ".factory", "roles", "builder.md"),
    join(REPO, "factory", "digests", "builder.md"),
  ]) {
    const text = readFileSync(file, "utf8");
    assert.ok(
      text.includes("factory-<id>"),
      `${file} doesn't say factory-<id> is reserved`,
    );
  }
});
