// Issue #48: a `factory` issue can say what stage steps it needs, with a line in its body in the
// specs' grammar (`Needs: stage 89 step 5`, or `Depends on stage 89 step 5`). Until every step it
// needs is built (by the project's `stages.read`), feed, next and start pass it over, and status
// and kim show it as waiting on those steps. Once they are built it is fed on its own; a need no
// spec has is refused when the issue is added; and the step it waits on is pulled forward.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { withExamples } from "./test-helpers.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

// The stages a project's `stages.read` returns: stage 89 (Trades) with steps 1-4 built and 5 as
// given, stage 90 (Invoices) with step 1 built and 2 as given. A step is ready (`next`) when it
// isn't built and what it needs is.
// `s89_5_waits` adds a need outside the specs to 89.5 (the owner's agreement), which blocks it:
// nothing is pulled forward for a blocked step.
function stages({
  s89_5 = "not built",
  s90_2 = "not built",
  s89_5_waits = false,
} = {}) {
  const stage = (n, name, steps) => {
    const built = steps.filter((x) => x.state === "built").length;
    // Each step here needs an earlier step of its own stage.
    const isBuilt = (raw) =>
      steps.find((x) => `${n}.${x.id}` === raw)?.state === "built";
    return {
      stage: n,
      name,
      file: `docs/stages/${n}-${name.toLowerCase()}.md`,
      built,
      total: steps.length,
      inProgress: 0,
      next: steps
        .filter(
          (x) =>
            x.state === "not built" && x.needs.every((d) => isBuilt(d.raw)),
        )
        .map((x) => ({ id: x.id, text: x.text })),
      steps,
    };
  };
  const step = (n, id, state, text, needs = []) => ({
    id: String(id),
    text,
    state,
    needs: needs.map((raw) => {
      if (!/^\d+\.\d+$/.test(raw)) return { raw };
      const [st, sp] = raw.split(".");
      return { stage: Number(st), step: sp, raw };
    }),
  });
  return [
    stage(89, "Trades", [
      step(89, 1, "built", "The trade model."),
      step(89, 2, "built", "Trade operations.", ["89.1"]),
      step(89, 3, "built", "Trade search.", ["89.2"]),
      step(89, 4, "built", "Trade history.", ["89.3"]),
      step(89, 5, s89_5, "Parties: the core_party model and its operations.", [
        "89.4",
        ...(s89_5_waits ? ["the owner's agreement"] : []),
      ]),
    ]),
    stage(90, "Invoices", [
      step(90, 1, "built", "The invoice model."),
      step(90, 2, s90_2, "Invoice operations.", ["90.1"]),
    ]),
  ];
}

const ISSUES = {
  720: {
    number: 720,
    title: "Party screens",
    labels: [{ name: "factory" }],
    body: withExamples(
      "Builds the screens for the trades' parties.\n\nNeeds: stage 89 step 5\n",
    ),
  },
};

// A project with stages, read (as the engine does since #73) from the main branch of its origin:
// `stages.json` committed to a bare origin's main, which a second clone moves on ("89.5 is built
// on main" is a push to it). The installed checkout (`root`) is a clone of the origin. A stand-in
// `gh` answers from issues.json, and a stand-in `orca` records every call.
const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};
function setup({
  issues = ISSUES,
  stageState = {},
  ranking = [],
  items = {},
} = {}) {
  const base = tmp("i48");
  const origin = join(base, "origin.git");
  const upstream = join(base, "upstream");
  const root = join(base, "repo");
  mkdirSync(join(base, ".home"), { recursive: true });
  const git = (cwd, ...a) =>
    execFileSync("git", a, {
      cwd,
      env: { ...process.env, ...GIT_ENV },
      stdio: "ignore",
    });
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, upstream);
  git(upstream, "checkout", "-q", "-B", "main");
  mkdirSync(join(upstream, ".factory"), { recursive: true });
  writeFileSync(
    join(upstream, ".factory", "config.mjs"),
    `import { readFileSync } from "node:fs";
import { join } from "node:path";
export default {
  name: "fortyeight",
  repo: "me/fortyeight",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
  stages: {
    read: (root) => JSON.parse(readFileSync(join(root, "stages.json"), "utf8")),
    where: "docs/stages/",
  },
};
`,
  );
  // A step built on main: a merged PR moves origin/main; the installed checkout is never touched.
  const setStages = (x) => {
    writeFileSync(join(upstream, "stages.json"), JSON.stringify(stages(x)));
    git(upstream, "add", "-A");
    git(upstream, "commit", "-q", "-m", "the stages");
    git(upstream, "push", "-q", "origin", "main");
  };
  setStages(stageState);
  git(base, "clone", "-q", origin, root);
  const issuesFile = join(base, "issues.json");
  const setIssues = (x) => writeFileSync(issuesFile, JSON.stringify(x));
  setIssues(issues);
  const bin = join(base, "bin");
  mkdirSync(bin);
  const ghLog = join(base, "gh.log");
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const fs = require("node:fs");
const a = process.argv.slice(2);
if (process.argv[2] === "api" && process.argv[3] === "graphql") { console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } })); process.exit(0); }
fs.appendFileSync(${JSON.stringify(ghLog)}, a.join(" ") + "\\n");
const issues = JSON.parse(fs.readFileSync(${JSON.stringify(issuesFile)}, "utf8"));
if (a[0] === "issue" && a[1] === "list") {
  console.log(JSON.stringify(Object.values(issues)));
} else if (a[0] === "issue" && a[1] === "view") {
  const n = a.slice(2).find((x, k, all) => String(Number(x)) === x && all[k - 1] !== "--repo");
  const i = issues[n];
  if (!i) { console.error("no issue " + n); process.exit(1); }
  console.log(JSON.stringify(i));
} else {
  console.log("[]");
}
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const orcaLog = join(base, "orca.log");
  const worktree = join(base, "workspace");
  mkdirSync(worktree, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "factory/i720"], {
    cwd: worktree,
    stdio: "ignore",
  });
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{"path": ${JSON.stringify(worktree)}}'\n`,
  );
  chmodSync(join(bin, "orca"), 0o755);
  // An installed guard, so `factory start` can make an item's workspace.
  mkdirSync(join(base, "engine", "bin"), { recursive: true });
  writeFileSync(join(base, "engine", "bin", "guard.mjs"), "");
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify(
      {
        version: 1,
        items,
        ranking,
        line: "running",
        parallel: 3,
        kim: { id: "f48", url: "https://kim.example/f48" },
      },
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
  for (const k of [
    "FACTORY_HOME",
    "FACTORY_SHARED",
    "FACTORY_PROJECT",
    "FACTORY_REPO",
    "FACTORY_PARENT_WORKTREE",
  ])
    delete env[k];
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const orcaCalls = () =>
    existsSync(orcaLog) ? readFileSync(orcaLog, "utf8") : "";
  return { base, root, factory, state, setStages, setIssues, orcaCalls };
}

const out = (r) => `${r.stdout}\n${r.stderr}`;
// Feed's output may name a waiting issue (to say it waits), but never adds or starts it.
const notFed = (text, id) =>
  assert.doesNotMatch(
    text,
    new RegExp(
      `\\b(add|added|adding|start|started|starting)\\b[^\\n]*\\b${id}\\b`,
      "i",
    ),
    text,
  );
const ok = (r) => {
  assert.equal(r.status, 0, out(r));
  return r.stdout;
};
// The line `factory status` prints for one item.
const statusLine = (p, id) =>
  ok(p.factory("status"))
    .split("\n")
    .find((l) => l.startsWith(`${id} `)) ?? "";

test("1. Given an open factory issue whose body says `Needs: stage 89 step 5`, and 89.5 not built, when the factory feeds, then it doesn't add or start the issue", () => {
  const p = setup();
  const r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, out(r));
  notFed(r.stdout, "i720");
  assert.equal(p.state().items.i720, undefined);
});

test("2. Given an issue that says `Depends on stage 89 step 5` (the wording #720 used), and 89.5 not built, when the factory feeds, then it is passed over the same way", () => {
  const p = setup({
    issues: {
      720: {
        ...ISSUES[720],
        body: withExamples(
          "Builds the party screens.\n\nDepends on stage 89 step 5's model and operations.\n",
        ),
      },
    },
  });
  const r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, out(r));
  notFed(r.stdout, "i720");
  assert.equal(p.state().items.i720, undefined);
});

test("3. Given an issue that needs 89.5 and one with no needs line (it only mentions stage 89 in passing), and 89.5 not built, when the factory feeds, then it takes the one with no needs", () => {
  // 89.5 is blocked here, so feed can't pull it forward for #720 (example 10) and the choice is
  // only between the two issues.
  const p = setup({
    stageState: { s89_5_waits: true },
    issues: {
      720: ISSUES[720],
      723: {
        number: 723,
        title: "Trades copy fixes",
        labels: [{ name: "factory" }],
        body: withExamples(
          "Follows up on the stage 89 review: fix the copy on the trades list.",
        ),
      },
    },
  });
  const r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, out(r));
  assert.match(r.stdout, /would add and start i723/, out(r));
});

test("4. Given the issue added while 89.5 is not built, when the owner reads `factory status` and kim's floor, then the item shows as waiting on 89.5, not plainly queued", () => {
  const p = setup();
  ok(p.factory("add", "issue", "720"));
  assert.ok(p.state().items.i720, "the issue is still added as an item");
  assert.match(statusLine(p, "i720"), /waits on 89\.5/);
  const snapshot = JSON.parse(ok(p.factory("kim", "push", "--dry-run")));
  const item = snapshot.items.find((i) => i.id === "i720");
  assert.ok(item, "i720 is on kim's floor");
  assert.match(JSON.stringify(item), /waits on 89\.5/i);
});

test("5. Given the issue queued as an item while 89.5 is not built, when 89.5 is built on main, then the next feed starts it, with nobody dropping or re-adding it", () => {
  const p = setup();
  ok(p.factory("add", "issue", "720"));
  const before = ok(p.factory("feed", "--dry-run"));
  assert.doesNotMatch(before, /start i720/, before);
  p.setStages({ s89_5: "built" });
  const after = ok(p.factory("feed", "--dry-run"));
  assert.match(after, /would start i720/, after);
  assert.doesNotMatch(statusLine(p, "i720"), /waits on/);
});

test("6. Given the waiting issue queued ahead of another queued issue, when `factory next` is asked, then it names the other one, and names neither once only the waiting one is left", () => {
  const p = setup({
    issues: {
      720: ISSUES[720],
      721: {
        number: 721,
        title: "Quote totals round wrongly",
        labels: [{ name: "factory" }],
        body: withExamples("The totals on a quote are off by a cent."),
      },
    },
  });
  ok(p.factory("add", "issue", "720"));
  ok(p.factory("add", "issue", "721"));
  const both = ok(p.factory("next"));
  assert.match(both, /\bi721\b/, both);
  assert.doesNotMatch(both, /^i720\b/m, both);
  // With only the waiting one queued, next names no item.
  const q = setup();
  ok(q.factory("add", "issue", "720"));
  const alone = ok(q.factory("next"));
  assert.doesNotMatch(alone, /^i720\b/m, alone);
});

test("7. Given the issue queued while 89.5 is not built, when someone runs `factory start i720`, then it isn't started: no workspace, still queued, and the output says it waits on 89.5", () => {
  const p = setup();
  ok(p.factory("add", "issue", "720"));
  const r = p.factory("start", "i720");
  assert.ok(
    !/worktree create/.test(p.orcaCalls()),
    "no Orca workspace is made for a waiting item",
  );
  assert.equal(p.state().items.i720.station, "queued");
  assert.match(out(r), /89\.5/, out(r));
});

test("8. Given an issue needing two steps (`Needs: stage 89 step 5, stage 90 step 2`) with only 89.5 built, when the factory feeds, then it waits on 90.2, and is fed once both are built", () => {
  const p = setup({
    stageState: { s89_5: "built" },
    issues: {
      720: {
        ...ISSUES[720],
        body: withExamples(
          "Party invoices.\n\nNeeds: stage 89 step 5, stage 90 step 2\n",
        ),
      },
    },
  });
  const waiting = ok(p.factory("feed", "--dry-run"));
  notFed(waiting, "i720");
  assert.equal(p.state().items.i720, undefined);
  ok(p.factory("add", "issue", "720"));
  const line = statusLine(p, "i720");
  assert.match(line, /waits on 90\.2/);
  assert.doesNotMatch(line, /89\.5/);
  p.setStages({ s89_5: "built", s90_2: "built" });
  const fed = ok(p.factory("feed", "--dry-run"));
  assert.match(fed, /would start i720/, fed);
});

test("9. Given an issue whose needs line names a step no spec has (`Needs: stage 89 step 9`), when it is added, then it is refused naming 89.9 as a step no spec has, and no item is made", () => {
  const p = setup({
    issues: {
      722: {
        number: 722,
        title: "Party merge",
        labels: [{ name: "factory" }],
        body: withExamples(
          "Merge duplicate parties.\n\nNeeds: stage 89 step 9\n",
        ),
      },
    },
  });
  const r = p.factory("add", "issue", "722");
  assert.notEqual(r.status, 0, out(r));
  assert.match(out(r), /89\.9/);
  assert.match(out(r), /no spec/i);
  assert.equal(p.state().items.i722, undefined);
});

test("10. Given an issue waiting on 89.5, 89.5 ready to build and stage 89 not ranked, when the factory feeds, then it pulls 89.5 forward for the issue and starts that step", () => {
  const p = setup({ ranking: [] });
  const r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, out(r));
  assert.match(r.stdout, /would add and start s89-5/, out(r));
});

test("11. Given the engine's README, when a coordinator reads how items are added, then it says how an issue declares the stage steps it needs (`Needs: stage N step M`)", () => {
  const readme = readFileSync(join(import.meta.dirname, "README.md"), "utf8");
  assert.ok(
    /Needs: stage (\d+|N) step (\d+|M)/.test(readme),
    "factory/README.md says how an issue names the steps it needs",
  );
});
