// An issue item closes its issue when it merges (README.md, "Issues close at the merge"): the
// transition leaves the close pending on the item, and `factory reconcile` makes it through `gh`,
// retrying a failed one on every later reconcile. A PR body with `Part of #n` keeps it open.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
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
import { apply, closeComment, newItem, partOf } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");

// --- the transition ---

const atMerge = (source) => ({
  ...newItem({ id: "i7", kind: "change", title: "t", source }),
  station: "merge",
  pr: 42,
});

test("partOf reads a `Part of #n` line for that issue only", () => {
  assert.equal(partOf("Does a thing.\n\nPart of #7\n", 7), true);
  assert.equal(partOf("  part of #7.", 7), true);
  assert.equal(partOf("Part of #70", 7), false);
  assert.equal(partOf("Part of #8", 7), false);
  assert.equal(partOf("This is not Part of #7", 7), false);
  assert.equal(partOf("Closes #7", 7), false);
  assert.equal(partOf(undefined, 7), false);
});

test("a merged issue item leaves its issue's close pending", () => {
  const next = apply(atMerge({ issue: 7 }), {
    type: "merged",
    sha: "abcdef1",
    body: "Closes #7",
  });
  assert.equal(next.station, "done");
  assert.deepEqual(next.issueClose, { issue: 7, pr: 42, pending: true });
  assert.equal(closeComment(next), "Built by #42 (factory item i7).");
});

test("a merged issue item whose PR is part of the issue leaves it open, and says so", () => {
  const next = apply(atMerge({ issue: 7 }), {
    type: "merged",
    sha: "abcdef1",
    deploy: true,
    body: "Part of #7",
  });
  assert.equal(next.station, "deployable");
  assert.equal(next.issueClose, undefined);
  assert.equal(next.history.at(-1).detail, "issue #7 left open: part of it");
});

test("a merged stage step or brief has no issue to close", () => {
  for (const source of [{ stage: 3, step: 1 }, null]) {
    const next = apply(atMerge(source), { type: "merged", sha: "abcdef1" });
    assert.equal(next.issueClose, undefined);
  }
});

test("issue-closed clears the pending close, and needs one", () => {
  const merged = apply(atMerge({ issue: 7 }), {
    type: "merged",
    sha: "abcdef1",
  });
  const closed = apply(merged, { type: "issue-closed", detail: "closed" });
  assert.equal(closed.issueClose.pending, false);
  assert.equal(closed.station, "done");
  assert.throws(() => apply(closed, { type: "issue-closed" }));
});

// --- through `factory reconcile` ---

// A gh stand-in that keeps issues' states in issues.json, logs every call, and fails every
// `gh issue` call while the file `offline` exists.
const FAKE_GH = (dir) => `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const at = (f) => path.join(${JSON.stringify(dir)}, f);
fs.appendFileSync(at("gh.log"), JSON.stringify(args) + "\\n");
const num = args.find((a) => /^\\d+$/.test(a));
if (args[0] === "pr" && args[1] === "view") {
  const prs = JSON.parse(fs.readFileSync(at("prs.json"), "utf8"));
  process.stdout.write(JSON.stringify(prs[num]));
} else if (args[0] === "issue") {
  if (fs.existsSync(at("offline"))) { console.error("no network"); process.exit(1); }
  const issues = JSON.parse(fs.readFileSync(at("issues.json"), "utf8"));
  if (args[1] === "view") process.stdout.write(JSON.stringify({ state: issues[num] ?? "OPEN" }));
  else if (args[1] === "close") { issues[num] = "CLOSED"; fs.writeFileSync(at("issues.json"), JSON.stringify(issues)); }
} else if (args[1] === "list") process.stdout.write("[]");
else process.stdout.write("{}");
`;

// The engine's own variables, cleared so the test's project is the only one it sees.
const ENGINE_VARS = ["HOME", "SHARED", "PROJECT", "REPO"].map(
  (k) => `FACTORY_${k}`,
);

function project({ source, body, issues = {} }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "issue-close-")));
  const fake = join(base, "fake");
  const root = join(base, "repo");
  for (const d of [fake, join(root, ".factory"), join(base, "state")])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(fake, "gh"), FAKE_GH(base), { mode: 0o755 });
  for (const tool of ["orca", "kim"])
    writeFileSync(join(fake, tool), "#!/bin/sh\necho '{}'\n", {
      mode: 0o755,
    });
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  writeFileSync(
    join(base, "prs.json"),
    JSON.stringify({
      42: {
        state: "MERGED",
        headRefOid: "1111111",
        statusCheckRollup: [],
        mergeCommit: { oid: "abcdef1" },
        mergeable: "UNKNOWN",
        body,
      },
    }),
  );
  writeFileSync(join(base, "issues.json"), JSON.stringify(issues));
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "issue-close",
  repo: "me/issue-close",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  const item = {
    ...newItem({ id: "i7", kind: "change", title: "A thing", source }),
    station: "ci",
    pr: 42,
    branch: "factory/i7",
  };
  writeFileSync(
    join(base, "state", "state.json"),
    JSON.stringify({
      version: 1,
      items: { i7: item },
      ranking: [],
      line: "running",
      parallel: 1,
      kim: { id: "fac-x", cursor: 0 },
    }),
  );
  const env = {
    ...process.env,
    PATH: `${fake}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  };
  for (const k of ENGINE_VARS) delete env[k];
  const offlineFile = join(base, "offline");
  return {
    reconcile: () =>
      spawnSync(process.execPath, [FACTORY, "reconcile", "--project", root], {
        cwd: root,
        env,
        encoding: "utf8",
      }),
    item: () =>
      JSON.parse(readFileSync(join(base, "state", "state.json"), "utf8")).items
        .i7,
    issueCalls: () =>
      existsSync(join(base, "gh.log"))
        ? readFileSync(join(base, "gh.log"), "utf8")
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l))
            .filter((a) => a[0] === "issue" || a[0] === "api")
            // The doctor's read of the open factory-fix issues (every beat) is not this test's.
            .filter((a) => !(a[1] === "list" && a.includes("factory-fix")))
        : [],
    offline: (on) =>
      on
        ? writeFileSync(offlineFile, "")
        : rmSync(offlineFile, { force: true }),
    issueState: (n) =>
      JSON.parse(readFileSync(join(base, "issues.json"), "utf8"))[n],
  };
}

const closes = (calls) => calls.filter((a) => a[1] === "close");

test("reconcile closes a merged issue item's issue with the comment", () => {
  const p = project({ source: { issue: 7 }, body: "Does it." });
  const r = p.reconcile();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.item().station, "done");
  assert.equal(p.item().issueClose.pending, false);
  assert.equal(p.issueState(7), "CLOSED");
  assert.deepEqual(closes(p.issueCalls()), [
    [
      "issue",
      "close",
      "--repo",
      "me/issue-close",
      "7",
      "--comment",
      "Built by #42 (factory item i7).",
    ],
  ]);
});

test("reconcile leaves an issue the PR is part of open", () => {
  const p = project({ source: { issue: 7 }, body: "Step one.\nPart of #7" });
  assert.equal(p.reconcile().status, 0);
  assert.equal(p.item().station, "done");
  assert.ok(
    p.item().history.some((h) => h.detail === "issue #7 left open: part of it"),
  );
  assert.deepEqual(p.issueCalls(), []);
});

test("reconcile posts no comment on an issue already closed", () => {
  const p = project({
    source: { issue: 7 },
    body: "Closes #7",
    issues: { 7: "CLOSED" },
  });
  assert.equal(p.reconcile().status, 0);
  assert.deepEqual(closes(p.issueCalls()), []);
  assert.equal(p.item().issueClose.pending, false);
});

test("a stage step runs no gh issue command at its merge", () => {
  const p = project({ source: { stage: 3, step: 1 }, body: "" });
  assert.equal(p.reconcile().status, 0);
  assert.equal(p.item().station, "done");
  assert.deepEqual(p.issueCalls(), []);
});

test("a failed close keeps the merge, and later reconciles retry it until it is made, once", () => {
  const p = project({ source: { issue: 7 }, body: "" });
  p.offline(true);
  const r = p.reconcile();
  assert.match(r.stderr, /couldn't close #7/);
  assert.equal(p.item().station, "done");
  assert.equal(p.item().issueClose.pending, true);
  p.reconcile();
  assert.equal(p.item().issueClose.pending, true);
  p.offline(false);
  assert.equal(p.reconcile().status, 0);
  assert.equal(p.item().issueClose.pending, false);
  assert.equal(p.issueState(7), "CLOSED");
  p.reconcile();
  // Two failed tries, then one that closes it; none after.
  const calls = p.issueCalls();
  assert.equal(calls.filter((a) => a[1] === "view").length, 3);
  assert.equal(closes(calls).length, 1);
});
