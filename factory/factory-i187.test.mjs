// Factory item i187: feed applies the title-overlap check (issue #130) before it adds an issue,
// so a duplicate of an unfinished item isn't started.
//
// Each test drives the real `factory` command against a throwaway project with no stages, whose
// stand-in `gh` lists the given open issues (newest first, as GitHub does).

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";
import { withExamples } from "./test-helpers.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");

// The trouble's own titles.
const T70 =
  "Factory: an issue that needs another open issue waits for it to merge (Needs: #n), instead of being fed";
const T71 =
  "Factory: an issue that needs another open issue waits for it to close instead of being fed (Needs: #N)";
const T80 = "Factory: the retro's report lists its sources";
const T75 =
  "Factory: an item's branch is brought up to main when its build starts, and 'built' is refused on a branch behind main";
const T166 = "Factory: a held item says which station it left";
const T204 =
  "Factory: the floor lists how long each station waited since main moved";

const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};

const issue = (number, title, body = `Issue ${number}.\n`) => ({
  number,
  title,
  body,
  labels: [{ name: "factory" }, { name: "factory-fix" }],
});

const item = (n, title, station) => ({
  ...newItem({ id: `i${n}`, kind: "factory", title, source: { issue: n } }),
  station,
});

function setup({ issues = [], items = {} } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "i187-")));
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  mkdirSync(join(base, ".home"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "oneeightyseven",
  repo: "me/oneeightyseven",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
};
`,
  );
  const git = (...a) =>
    execFileSync("git", a, {
      cwd: root,
      env: { ...process.env, ...GIT_ENV },
      stdio: "ignore",
    });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "config");
  const bin = join(base, "bin");
  mkdirSync(bin);
  writeFileSync(join(base, "issues.json"), JSON.stringify(issues));
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
if (process.argv[2] === "api" && process.argv[3] === "graphql") { console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } })); process.exit(0); }
const fs = require("node:fs");
const a = process.argv.slice(2);
const issues = JSON.parse(fs.readFileSync(${JSON.stringify(join(base, "issues.json"))}, "utf8"));
if (a[0] === "issue" && a[1] === "list") console.log(JSON.stringify(issues));
else if (a[0] === "issue" && a[1] === "view") {
  const i = issues.find((x) => a.includes(String(x.number)));
  if (!i) { console.error("no such issue"); process.exit(1); }
  console.log(JSON.stringify({ ...i, state: "OPEN" }));
} else console.log("[]");
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho '{"path": ${JSON.stringify(join(base, "workspace"))}}'\n`,
  );
  chmodSync(join(bin, "orca"), 0o755);
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify(
      { version: 1, items, ranking: [], line: "running", parallel: 5 },
      null,
      2,
    ),
  );
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  };
  for (const k of Object.keys(env))
    if (
      k.startsWith("FACTORY_") &&
      !["FACTORY_ENGINE_HOME", "FACTORY_NO_RETRO"].includes(k)
    )
      delete env[k];
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  return { factory, state };
}

const out = (r) => `${r.stdout}\n${r.stderr}`;
const ok = (r) => {
  assert.equal(r.status, 0, out(r));
  return r.stdout;
};
// The held issue's reason, as feed and queue both say it.
const HELD_71 = /i71 overlaps i70 \(#70, at build\): shares "[^"]+"/;

test("1. Given i70 unfinished at build and an unadded factory fix #71 sharing its title words, whose body doesn't name #70, when the factory feeds, then no i71 is added, the output names i70 and #70, and the next eligible issue #80 is started", () => {
  const p = setup({
    items: { i70: item(70, T70, "build") },
    issues: [
      issue(80, T80),
      issue(71, T71, "Feed takes an issue whose Needs names an open issue.\n"),
    ],
  });
  const text = ok(p.factory("feed", "--dry-run"));
  assert.match(text, HELD_71, text);
  assert.match(text, /name #70 in the body/i, text);
  assert.match(text, /would add and start i80\b/, text);
  assert.doesNotMatch(text, /would add and start i71\b/, text);
  assert.equal(p.state().items.i71, undefined);
});

test("2. Given the same, but the body of #71 names #70, when the factory feeds, then i71 is added and started", () => {
  const p = setup({
    items: { i70: item(70, T70, "build") },
    issues: [
      issue(80, T80),
      issue(
        71,
        T71,
        "This covers what #70 leaves out: a closed blocker frees the issue.\n",
      ),
    ],
  });
  const text = ok(p.factory("feed", "--dry-run"));
  assert.match(text, /would add and start i71\b/, text);
  assert.doesNotMatch(text, /i71 overlaps/, text);
});

test("3. Given the overlapping #71 is the only eligible issue, when the factory feeds, then nothing is added or started and the output says why", () => {
  const p = setup({
    items: { i70: item(70, T70, "build") },
    issues: [issue(71, T71)],
  });
  const text = ok(p.factory("feed"));
  assert.match(text, HELD_71, text);
  assert.doesNotMatch(text, /^added i71\b/m, text);
  assert.equal(p.state().items.i71, undefined, "i71 was added");
  assert.equal(p.state().items.i70.station, "build");
  assert.deepEqual(Object.keys(p.state().items), ["i70"]);
});

test("4a. Given i70 is done, when the factory feeds, then #71 is fed as today", () => {
  const p = setup({
    items: { i70: item(70, T70, "done") },
    issues: [issue(71, T71)],
  });
  const text = ok(p.factory("feed", "--dry-run"));
  assert.match(text, /would add and start i71\b/, text);
  assert.doesNotMatch(text, /i71 overlaps/, text);
});

test("4b. Given i70 was dropped, when the factory feeds, then #71 is fed as today", () => {
  const p = setup({
    items: { i70: item(70, T70, "dropped") },
    issues: [issue(71, T71)],
  });
  const text = ok(p.factory("feed", "--dry-run"));
  assert.match(text, /would add and start i71\b/, text);
  assert.doesNotMatch(text, /i71 overlaps/, text);
});

test("5. Given #71 overlaps unfinished i70, when the owner runs 'factory queue', then the line of i71 carries the same reason, and an issue that overlaps nothing carries none", () => {
  const p = setup({
    items: { i70: item(70, T70, "build") },
    issues: [issue(80, T80), issue(71, T71)],
  });
  const text = ok(p.factory("queue"));
  const lines = text.split("\n");
  const l71 = lines.find((l) => /^i71\b/.test(l));
  const l80 = lines.find((l) => /^i80\b/.test(l));
  assert.ok(l71, `no line for i71:\n${text}`);
  assert.ok(l80, `no line for i80:\n${text}`);
  assert.match(l71, HELD_71);
  assert.doesNotMatch(l80, /overlaps/);
});

test("6. Given i71 already added (queued) while i70 is unfinished, when the factory feeds, then i71 is started as before", () => {
  const p = setup({
    items: {
      i70: item(70, T70, "build"),
      i71: item(71, T71, "queued"),
    },
    issues: [issue(71, T71)],
  });
  const text = ok(p.factory("feed", "--dry-run"));
  assert.match(text, /would start i71\b/, text);
});

test("7. Given unfinished items that share only the common words 'main' (i75) and 'station' (i166) with #204's title, when the factory feeds, then #204 is not held and is added and started", () => {
  const p = setup({
    items: {
      i75: item(75, T75, "build"),
      i166: item(166, T166, "verify"),
    },
    issues: [issue(204, T204)],
  });
  const text = ok(p.factory("feed", "--dry-run"));
  assert.match(text, /would add and start i204\b/, text);
  assert.doesNotMatch(text, /i204 overlaps/, text);
});

test("7b. Given the same, when the coordinator runs 'factory add issue 204', then #204 is added, not refused for sharing 'main' or 'station'", () => {
  const p = setup({
    items: {
      i75: item(75, T75, "build"),
      i166: item(166, T166, "verify"),
    },
    issues: [issue(204, T204, withExamples("The floor's wait times.\n"))],
  });
  const r = p.factory("add", "issue", "204");
  assert.equal(r.status, 0, out(r));
  assert.doesNotMatch(out(r), /overlaps/, out(r));
  assert.ok(p.state().items.i204, "i204 wasn't added");
});

// One issue with no examples refused every feed run (2026-12-05), so nothing behind it was fed.
test("Given a queued issue that start refuses for its examples, when the factory feeds, then it says why, leaves it queued and adds the next issue", () => {
  const T72 = "Factory: pages show colours";
  const p = setup({
    items: { i72: item(72, T72, "queued") },
    issues: [
      issue(80, T80, withExamples("The retro's sources.\n")),
      issue(72, T72),
    ],
  });
  const text = out(p.factory("feed"));
  assert.match(
    text,
    /issue 72 has 0 examples; .*\(i72 not fed until it is fixed\)/,
    text,
  );
  assert.match(text, /added i80\b/, text);
  assert.equal(p.state().items.i72.station, "queued");
  assert.ok(p.state().items.i80, text);
});
