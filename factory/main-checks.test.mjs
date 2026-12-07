// Issue #237, through the `factory` command: a check that fails on the branch runs on a clean
// checkout of origin/main too. Failures main has as well file one shared factory-fix issue and,
// since #298, the item goes on (its history notes them); the branch's own are refused, apart
// from main's. The checks run under sandbox-exec,
// which can't start inside another macOS sandbox (a session's): these skip there, and off macOS.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canSandbox } from "./checks.mjs";
import { newItem } from "./machine.mjs";
import { fakeTools } from "./test-fakes.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const skip = canSandbox() ? false : "sandbox-exec can't run here";

// The check: one failing TAP line per file in fails/, and a line in runs.log saying where it ran.
const CHECK = (base) =>
  `echo "$PWD" >> ${JSON.stringify(join(base, "runs.log"))}; st=0; for f in fails/*; do [ -e "$f" ] || continue; echo "not ok 1 - $(basename "$f") (3ms)"; st=1; done; exit $st`;

// gh (fakeTools): issue create files the next number; issue view reads issues.json, in the
// fakes' folder; the rest keeps the fakes' defaults.
const ANSWERS = {
  gh: {
    "issue create": (_args, { dir, require }) => {
      const fs = require("node:fs");
      const file = require("node:path").join(dir, "next-issue");
      const n = fs.existsSync(file)
        ? Number(fs.readFileSync(file, "utf8"))
        : 300;
      fs.writeFileSync(file, String(n + 1));
      return "https://github.com/me/checked/issues/" + n;
    },
    "issue view": (args, { dir, require }) => {
      const fs = require("node:fs");
      const file = require("node:path").join(dir, "issues.json");
      const s = fs.existsSync(file)
        ? JSON.parse(fs.readFileSync(file, "utf8"))
        : {};
      const n = args.find(
        (x, k) => /^\d+$/.test(x) && args[k - 1] !== "--repo",
      );
      return { state: s[n] ?? "OPEN" };
    },
  },
};

function setup({ mainFails = [], station = "build", items = ["m1"] } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "main-checks-")));
  const git = (cwd, ...a) =>
    execFileSync("git", ["-c", "user.email=f@x", "-c", "user.name=f", ...a], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  const origin = join(base, "origin.git");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  const root = join(base, "repo");
  git(base, "clone", "-q", origin, root);
  git(root, "checkout", "-q", "-b", "main");
  mkdirSync(join(root, "fails"), { recursive: true });
  writeFileSync(join(root, "fails", ".keep"), "");
  for (const f of mainFails) writeFileSync(join(root, "fails", f), "");
  writeFileSync(join(root, ".gitignore"), ".factory/\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "start");
  git(root, "push", "-q", "origin", "main");
  const hidden = join(base, "hidden");
  mkdirSync(join(root, ".factory"), { recursive: true });
  mkdirSync(hidden, { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "checked",
  repo: "me/checked",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(hidden)} },
  scenarios: { setup: ${JSON.stringify(`echo set up >> ${join(base, "setup.log")}`)} },
  checks: { built: [{ run: ${JSON.stringify(CHECK(base))} }] },
};
`,
  );
  const state = {
    version: 1,
    items: {},
    ranking: [],
    line: "running",
    parallel: 1,
  };
  const spaces = {};
  for (const id of items) {
    const worktree = join(base, `ws-${id}`);
    git(base, "clone", "-q", origin, worktree);
    git(worktree, "checkout", "-q", "-b", `factory/${id}`);
    spaces[id] = worktree;
    state.items[id] = {
      ...newItem({
        id,
        kind: "factory",
        title: "Checked",
        source: { issue: 237 },
      }),
      station,
      branch: `factory/${id}`,
      worktree,
    };
  }
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(stateFile, JSON.stringify(state));
  const fakes = fakeTools(base, ANSWERS);
  const ghLog = () =>
    fakes
      .calls()
      .filter((c) => c.tool === "gh")
      .map((c) => c.args.join(" "));
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  env.FACTORY_ENGINE_HOME = join(base, "engine");
  env.FACTORY_NO_RETRO = "1";
  env.PATH = `${fakes.bin}:${env.PATH}`;
  // An event sent from the item's workspace (its session); `resolve` from outside it.
  const factory = (id, ...args) =>
    spawnSync(
      process.execPath,
      [FACTORY, "event", id, ...args, "--no-launch", "--project", root],
      {
        cwd: args.includes("resolve") ? base : spaces[id],
        env,
        encoding: "utf8",
      },
    );
  const read = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const lines = (f) => {
    try {
      return readFileSync(join(base, f), "utf8").split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  // A failing test on a workspace's branch (or main's, from the project's checkout), committed.
  const fail = (cwd, name, on = true) => {
    if (on) writeFileSync(join(cwd, "fails", name), "");
    else rmSync(join(cwd, "fails", name));
    git(cwd, "add", "-A");
    git(cwd, "commit", "-q", "-m", `${on ? "break" : "mend"} ${name}`);
  };
  const mainSha = () => git(root, "rev-parse", "HEAD");
  return {
    base,
    fakes,
    ghLog,
    root,
    spaces,
    git,
    factory,
    read,
    lines,
    fail,
    mainSha,
  };
}

const onMainRuns = (p) =>
  p.lines("runs.log").filter((l) => l.includes("factory-main-"));

// The history entry noting the tests main fails too (issue #298).
const alsoOnMain = (i) => i.history.findLast((h) => h.alsoOnMain)?.alsoOnMain;

test(
  "built with every failure also on main goes on, noting one shared factory fix",
  { skip },
  () => {
    const p = setup({ mainFails: ["clock drifts"], items: ["m1", "m2"] });
    const r = p.factory("m1", "built", "--pr", "5");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /main/);
    const i = p.read().items.m1;
    assert.equal(i.station, "verify");
    assert.equal(i.waiting, null);
    const [m] = alsoOnMain(i);
    assert.equal(m.sha, p.mainSha());
    assert.equal(m.issue, 300);
    assert.ok(JSON.stringify(m.tests).includes("clock drifts"), m.tests);
    assert.equal(onMainRuns(p).length, 1);
    assert.equal(p.lines("setup.log").length, 1);
    assert.equal(
      p.ghLog().filter((l) => l.startsWith("issue create")).length,
      1,
    );
    assert.ok(p.read().mainChecks[`${p.mainSha()} ${CHECK(p.base)}`].failed);
    // Another item at the same main commit: the record is used, and the open issue shared.
    const r2 = p.factory("m2", "built", "--pr", "6");
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(alsoOnMain(p.read().items.m2)[0].issue, 300);
    assert.equal(onMainRuns(p).length, 1);
    assert.equal(
      p.ghLog().filter((l) => l.startsWith("issue create")).length,
      1,
    );
    assert.ok(
      p.ghLog().some((l) => /^issue view --repo me\/checked 300 /.test(l)),
    );
  },
);

test("a closed shared issue is filed again next time", { skip }, () => {
  const p = setup({ mainFails: ["clock drifts"], items: ["m1", "m2"] });
  assert.equal(p.factory("m1", "built", "--pr", "5").status, 0);
  writeFileSync(
    join(p.fakes.dir, "issues.json"),
    JSON.stringify({ 300: "CLOSED" }),
  );
  const r = p.factory("m2", "built", "--pr", "6");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(alsoOnMain(p.read().items.m2)[0].issue, 301);
  assert.equal(p.read().mainCheckIssues[CHECK(p.base)], 301);
});

test(
  "the branch's own failure is refused, apart from those main has too",
  { skip },
  () => {
    const p = setup({ mainFails: ["clock drifts"] });
    p.fail(p.spaces.m1, "my bug");
    const r = p.factory("m1", "built", "--pr", "5");
    assert.notEqual(r.status, 0);
    const out = r.stderr;
    const [own, rest] = out.split(/also failing on main at /);
    assert.match(own, /failing:\nnot ok 1 - my bug/);
    assert.doesNotMatch(own, /clock drifts/);
    assert.ok(rest.startsWith(p.mainSha().slice(0, 7)), rest);
    assert.match(rest, /^\w+:\nclock drifts\n\n/);
    const i = p.read().items.m1;
    assert.equal(i.station, "build");
    assert.equal(i.waiting, null);
    assert.equal(
      p.ghLog().filter((l) => l.startsWith("issue create")).length,
      0,
    );
  },
);

test(
  "a failure main doesn't have is refused as before, and passing checks never run on main",
  { skip },
  () => {
    const p = setup();
    p.fail(p.spaces.m1, "my bug");
    const r = p.factory("m1", "built", "--pr", "5");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /failing:\nnot ok 1 - my bug/);
    assert.doesNotMatch(
      r.stderr,
      /also failing on main|main couldn't be checked/,
    );
    assert.equal(onMainRuns(p).length, 1);
    p.fail(p.spaces.m1, "my bug", false);
    const ok = p.factory("m1", "built", "--pr", "5");
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(p.read().items.m1.station, "verify");
    assert.equal(onMainRuns(p).length, 1);
  },
);

test(
  "when main can't be fetched the refusal says so, and nothing is held",
  { skip },
  () => {
    const p = setup({ mainFails: ["clock drifts"] });
    p.git(p.spaces.m1, "remote", "set-url", "origin", join(p.base, "gone.git"));
    const r = p.factory("m1", "built", "--pr", "5");
    assert.notEqual(r.status, 0);
    assert.match(
      r.stderr,
      /main couldn't be checked: git fetch origin main failed/,
    );
    assert.match(r.stderr, /failing:\nnot ok 1 - clock drifts/);
    assert.equal(p.read().items.m1.waiting, null);
  },
);

test(
  "fixed goes on the same way at ci-fix; once main is mended the failure is the branch's own",
  { skip },
  () => {
    const p = setup({ mainFails: ["clock drifts"], station: "ci-fix" });
    const r = p.factory("m1", "fixed");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(alsoOnMain(p.read().items.m1)[0].issue, 300);
    // Main is mended: a later fixed (the item sent back to ci-fix) is compared with main's new
    // commit.
    p.fail(p.root, "clock drifts", false);
    p.git(p.root, "push", "-q", "origin", "main");
    const back = JSON.parse(
      readFileSync(join(p.base, "state", "state.json"), "utf8"),
    );
    back.items.m1.station = "ci-fix";
    writeFileSync(join(p.base, "state", "state.json"), JSON.stringify(back));
    const again = p.factory("m1", "fixed");
    assert.notEqual(again.status, 0);
    assert.match(again.stderr, /failing:\nnot ok 1 - clock drifts/);
    assert.equal(onMainRuns(p).length, 2);
    // With main merged in, fixed goes on to the verifier.
    p.git(
      p.spaces.m1,
      "pull",
      "-q",
      "--no-rebase",
      "--no-edit",
      "origin",
      "main",
    );
    const done = p.factory("m1", "fixed");
    assert.equal(done.status, 0, done.stderr);
    assert.equal(p.read().items.m1.station, "verify");
  },
);
