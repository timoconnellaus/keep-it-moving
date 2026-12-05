// Issue #70: an issue that needs another open issue waits for it to merge (`Needs: #n`), instead
// of being fed; with the gaps its retros added (i16, i18, i19, i25, i136): needs in the issue's
// comments, `resolve` and a retry from a decision gate held too, undeclared mentions of open
// factory issues refused at add, and a `Needs:` line hidden mid-line or in a heading refused.
//
// Every project is an itemAt() one (test-helpers.mjs), with a stand-in `gh` answering from an
// issues file the test can change (closing an issue is an edit to it), and a stand-in `orca`
// whose log shows every workspace made and session launched.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import { decisionGate } from "./gates.mjs";
import { apply, newItem } from "./machine.mjs";
import { itemAt } from "./test-helpers.mjs";

const FACTORY = { name: "factory" };
const issue = (number, body = "", extra = {}) => ({
  number,
  title: extra.title ?? `Issue ${number}`,
  labels: extra.labels ?? [FACTORY],
  body,
  state: extra.state ?? "OPEN",
  comments: (extra.comments ?? []).map((c, i) => ({
    author: { login: c.by ?? "coordinator" },
    body: c.body ?? c,
    createdAt: new Date(Date.UTC(2026, 11, 4, 4, i)).toISOString(),
  })),
});

const GIT = (cwd, ...a) =>
  execFileSync(
    "git",
    ["-c", "user.email=factory@example.com", "-c", "user.name=f", ...a],
    { cwd, encoding: "utf8", stdio: "pipe" },
  ).trim();

const step = (id, state) => ({
  id: String(id),
  text: `Step ${id}.`,
  state,
  needs: [],
});
const STAGE_89 = (state5) => [
  {
    stage: 89,
    name: "Trades",
    file: "docs/stages/89-trades.md",
    built: state5 === "built" ? 5 : 4,
    total: 6,
    inProgress: 0,
    next: [],
    steps: [
      step(1, "built"),
      step(2, "built"),
      step(3, "built"),
      step(4, "built"),
      step(5, state5),
      step(6, "not built"),
    ],
  },
];

// `issues`: what GitHub has. `items(item)`: the state's items, given the itemAt one (held at
// contract by default). `stages`: the project's stages on main, or none.
function project({ id = "i19", issues = [], items, stages, gates } = {}) {
  const aux = realpathSync(mkdtempSync(join(tmpdir(), "i70-aux-")));
  const bin = join(aux, "bin");
  mkdirSync(bin);
  const workspace = join(aux, "workspace");
  mkdirSync(workspace);
  execFileSync("git", ["init", "-q", "-b", "factory/work"], {
    cwd: workspace,
    stdio: "ignore",
  });
  const orcaLog = join(aux, "orca.log");
  writeFileSync(orcaLog, "");
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{"path": ${JSON.stringify(workspace)}}'\n`,
  );
  const issuesFile = join(aux, "issues.json");
  writeFileSync(issuesFile, JSON.stringify(issues));
  // gh issue list / view (every field it is asked for, whatever --json names), gh api for an
  // issue and its comments, gh pr view; an issue that doesn't exist is GitHub's error.
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const fs = require("node:fs");
const issues = JSON.parse(fs.readFileSync(${JSON.stringify(issuesFile)}, "utf8"));
const a = process.argv.slice(2);
const flag = (k) => { const i = a.indexOf(k); return i < 0 ? undefined : a[i + 1]; };
const missing = (n) => { console.error("GraphQL: Could not resolve to an issue or pull request with the number of " + n + ". (repository.issue)"); process.exit(1); };
if (a[0] === "issue" && a[1] === "list") {
  const state = (flag("--state") ?? "open").toUpperCase();
  const label = flag("--label");
  console.log(JSON.stringify(issues.filter((i) =>
    (state === "ALL" || i.state === state) &&
    (!label || i.labels.some((l) => l.name === label)))));
} else if (a[0] === "issue" && a[1] === "view") {
  const n = Number(a.slice(2).find((x) => /^#?\\d+$/.test(x)).replace("#", ""));
  const found = issues.find((i) => i.number === n);
  if (!found) missing(n);
  console.log(JSON.stringify(found));
} else if (a[0] === "api") {
  const path = a.slice(1).find((x) => /issues\\/\\d+/.test(x)) ?? "";
  const m = /issues\\/(\\d+)(\\/comments)?/.exec(path);
  const found = m && issues.find((i) => i.number === Number(m[1]));
  if (!found) { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }
  console.log(JSON.stringify(m[2]
    ? found.comments.map((c) => ({ body: c.body, user: { login: c.author.login }, created_at: c.createdAt }))
    : { number: found.number, title: found.title, body: found.body, state: found.state.toLowerCase(), labels: found.labels }));
} else if (a[0] === "pr" && a[1] === "view")
  console.log(JSON.stringify({ state: "OPEN", headRefOid: "0000000", statusCheckRollup: [], mergeable: "MERGEABLE", mergeCommit: null }));
else { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }
`,
  );
  chmodSync(join(bin, "orca"), 0o755);
  chmodSync(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  let p;
  try {
    p = itemAt("contract", { id, item: { pr: null } });
  } finally {
    process.env.PATH = path;
  }
  // An installed guard, so `factory start` can make an item's workspace.
  mkdirSync(join(p.dir, "engine", "bin"), { recursive: true });
  writeFileSync(join(p.dir, "engine", "bin", "guard.mjs"), "");

  if (stages) {
    writeFileSync(
      join(p.root, ".factory", "config.mjs"),
      `import { readFileSync } from "node:fs";
import { join } from "node:path";
export default {
  name: "item-at",
  repo: "me/item-at",
  paths: { state: ${JSON.stringify(join(p.dir, "state"))}, home: ${JSON.stringify(join(p.dir, "hidden"))} },
  stages: { read: (root) => JSON.parse(readFileSync(join(root, "stages.json"), "utf8")) },
};
`,
    );
    writeFileSync(join(p.root, "stages.json"), JSON.stringify(stages));
    GIT(p.root, "add", "-A");
    GIT(p.root, "commit", "-q", "-m", "the stages");
    GIT(p.root, "push", "-q", "origin", "main");
  }

  const stateFile = join(p.dir, "state", "state.json");
  const all = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const s = all();
  if (items) s.items = items(s.items[id]);
  if (gates) s.gates = gates(s.items);
  s.parallel = 3;
  writeFileSync(stateFile, JSON.stringify(s, null, 2));

  // The factory, run outside any workspace (as the heartbeat and the coordinator run it).
  const run = (...args) => p.run(p.dir, ...args);
  const ok = (...args) => {
    const r = run(...args);
    assert.equal(
      r.status,
      0,
      `factory ${args.join(" ")}:\n${r.stdout}\n${r.stderr}`,
    );
    return r.stdout;
  };
  const setIssues = (f) =>
    writeFileSync(
      issuesFile,
      JSON.stringify(f(JSON.parse(readFileSync(issuesFile, "utf8")))),
    );
  return {
    ...p,
    run,
    ok,
    all,
    item: (x = id) => all().items[x],
    // An issue closes (its PR merged).
    close: (n) =>
      setIssues((is) =>
        is.map((i) => (i.number === n ? { ...i, state: "CLOSED" } : i)),
      ),
    orcaCalls: () => readFileSync(orcaLog, "utf8"),
    writeBatch: (batch) => {
      const f = join(aux, "batch.json");
      writeFileSync(f, JSON.stringify(batch));
      return f;
    },
  };
}

const queued = (n, extra = {}) => ({
  [`i${n}`]: {
    ...newItem({
      id: `i${n}`,
      kind: "factory",
      title: `Issue ${n}`,
      source: { issue: n },
    }),
    ...extra,
  },
});

// The issue numbers among an item's (or an open issue's) needs, as status --json keeps them.
const issueNeedsOf = (needs) =>
  (needs ?? []).filter((n) => n.issue !== undefined).map((n) => n.issue);

// A feed line saying what one item waits on.
const waitLine = (out, id) =>
  out.split("\n").find((l) => l.startsWith(`${id} `)) ?? "";

test("example 1: issue #70 with `Needs: #17`, #17 open: feed doesn't start i70, says it waits on #17, and status (and status --json) show needs [17] and the wait", () => {
  const p = project({
    items: () => ({}),
    issues: [issue(70, "The fix.\n\nNeeds: #17\n"), issue(17, "Triage.")],
  });
  const fed = p.ok("feed", "--dry-run");
  assert.match(fed, /i70 waits on #17(?!\d)/, "feed says what it waits on");
  assert.doesNotMatch(fed, /would add and start i70/);
  assert.equal(p.item("i70"), undefined, "no item added");
  const json = JSON.parse(p.ok("status", "--json"));
  const held = (json.issueNeeds ?? []).find((x) => x.issue === 70);
  assert.ok(held, `issueNeeds has #70: ${JSON.stringify(json.issueNeeds)}`);
  assert.deepEqual(issueNeedsOf(held.needs), [17]);
  assert.match(p.ok("status"), /i70\s+waits on #17(?!\d)/);
});

test("example 2: once #17 closes, the next feed starts i70 at contract, whether it was an open issue or a queued item; while #17 is open, next names nothing", () => {
  const issues = [issue(70, "Needs: #17"), issue(17, "Triage.")];
  const fresh = project({ items: () => ({}), issues });
  fresh.close(17);
  assert.match(fresh.ok("feed", "--dry-run"), /would add and start i70/);

  const p = project({ items: () => queued(70), issues });
  assert.match(
    p.ok("next"),
    /Nothing queued that can start \(i70 waits on #17(?!\d)/,
  );
  assert.doesNotMatch(p.ok("feed", "--dry-run"), /would start i70/);
  assert.equal(p.item("i70").station, "queued", "not started while #17 open");
  p.close(17);
  p.ok("feed");
  const back = p.item("i70");
  assert.equal(back.station, "contract", "started at contract by feed");
  assert.equal(back.waiting ?? null, null);
  assert.deepEqual(issueNeedsOf(back.needs), [17], "its needs kept");
});

test("example 3: `Needs: #17, #64` with #17 closed and #64 open: start is refused with 'waits on #64' and the item stays queued", () => {
  const p = project({
    items: () => queued(70),
    issues: [
      issue(70, "Needs: #17, #64"),
      issue(17, "Triage.", { state: "CLOSED" }),
      issue(64, "The other."),
    ],
  });
  const r = p.run("start", "i70");
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /i70 waits on #64(?!\d)/);
  assert.equal(p.item("i70").station, "queued");
  assert.doesNotMatch(p.orcaCalls(), /worktree/, "no workspace made");
});

test("example 4: 'Follows #17' and 'Depends on #17' are read as `Needs: #17`", () => {
  for (const line of ["Follows #17", "Depends on #17", "Needs: #17"]) {
    const p = project({
      items: () => ({}),
      issues: [issue(70, `The fix.\n\n${line}\n`), issue(17, "Triage.")],
    });
    const out = p.ok("add", "issue", "70");
    assert.deepEqual(issueNeedsOf(p.item("i70").needs), [17], line);
    assert.match(out, /waits on #17(?!\d)/, line);
  }
});

test("example 5: `Needs: #9999` with no such issue: add is refused naming #9999, and no item is added", () => {
  const p = project({
    items: () => ({}),
    issues: [issue(70, "Needs: #9999")],
  });
  const r = p.run("add", "issue", "70");
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /#9999(?!\d)/);
  assert.equal(p.item("i70"), undefined);
});

test("example 6: `Needs: #12` where #12 isn't labelled factory: add is refused naming #12 as not a factory item", () => {
  const p = project({
    items: () => ({}),
    issues: [
      issue(70, "Needs: #12"),
      issue(12, "A plain issue.", { labels: [] }),
    ],
  });
  const r = p.run("add", "issue", "70");
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /#12(?!\d)[^\n]*not a factory item/);
  assert.equal(p.item("i70"), undefined);
});

test("example 7: an issue with no Needs: line is added and fed as today", () => {
  const issues = [issue(70, "Fix a typo on the home page.")];
  const open = project({ items: () => ({}), issues });
  assert.match(open.ok("feed", "--dry-run"), /would add and start i70/);
  const p = project({ items: () => ({}), issues });
  p.ok("add", "issue", "70");
  assert.deepEqual(issueNeedsOf(p.item("i70").needs), []);
  assert.match(p.ok("feed", "--dry-run"), /would start i70/);
});

test("example 8: a stage project's `Needs: stage 89 step 5, #720`, 89.5 built and #720 open: the item waits on #720 alone", () => {
  const p = project({
    items: () => ({}),
    stages: STAGE_89("built"),
    issues: [
      issue(721, "Parties.\n\nNeeds: stage 89 step 5, #720\n"),
      issue(720, "The data."),
    ],
  });
  const fed = p.ok("feed", "--dry-run");
  assert.match(
    waitLine(fed, "i721"),
    /^i721 waits on #720(?!\d)(?![^\n]*89\.5)/,
  );
  assert.doesNotMatch(fed, /would add and start i721/);
  // And with 89.5 not built, it waits on both.
  const both = project({
    items: () => ({}),
    stages: STAGE_89("not built"),
    issues: [
      issue(721, "Parties.\n\nNeeds: stage 89 step 5, #720\n"),
      issue(720, "The data."),
    ],
  });
  const line = waitLine(both.ok("feed", "--dry-run"), "i721");
  assert.match(line, /89\.5/);
  assert.match(line, /#720(?!\d)/);
});

test("example 9: a `Needs:` line in a comment counts (plain or bold), and the latest one wins", () => {
  // The body has none; a later comment has `Needs: #17`.
  const plain = project({
    items: () => ({}),
    issues: [
      issue(80, "The fix.", { comments: ["Draft examples.\n\nNeeds: #17"] }),
      issue(17, "Triage."),
    ],
  });
  assert.match(plain.ok("feed", "--dry-run"), /i80 waits on #17(?!\d)/);
  // The coordinator's bold form.
  const bold = project({
    items: () => ({}),
    issues: [
      issue(80, "The fix.", {
        comments: [
          "Draft examples\n\n**Needs #17** (the `spec` class and its repeat guard).",
        ],
      }),
      issue(17, "Triage."),
    ],
  });
  assert.match(bold.ok("feed", "--dry-run"), /i80 waits on #17(?!\d)/);
  // The body says #17, a later comment #64: the comment's line is the one read.
  const latest = project({
    items: () => ({}),
    issues: [
      issue(80, "The fix.\n\nNeeds: #17\n", { comments: ["Needs: #64"] }),
      issue(17, "Triage."),
      issue(64, "The other."),
    ],
  });
  const line = waitLine(latest.ok("feed", "--dry-run"), "i80");
  assert.match(line, /^i80 waits on #64(?!\d)/);
  assert.doesNotMatch(line, /#17(?!\d)/);
});

// i19 held at contract by a drift, no PR; the coordinator's later comment on #19 says it needs #17.
const drifted = (i) => ({
  i19: apply(i, {
    type: "contract-drift",
    detail: "Waits on #17: the engine has no spec class yet.",
    prevent: "a Needs: line on the issue",
  }),
});
const I19_ISSUES = [
  issue(19, "Stage interviews.", {
    comments: [
      "Draft examples\n\n**Needs #17** (the `spec` class and its repeat guard).",
    ],
  }),
  issue(17, "Triage."),
];

test("example 10 (from contract, ends at contract): i19 held at contract, its issue's comment needs #17, open: `factory event i19 resolve` is refused naming #17, no session starts, i19 shows 'waits on #17' and isn't dropped; once #17 closes, the next feed starts it at contract", () => {
  const p = project({ items: drifted, issues: I19_ISSUES });
  assert.ok(p.item().waiting, "the fixture is held");
  const r = p.run("event", "i19", "resolve", "--detail", "Examples agreed.");
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /waits on #17(?!\d)/);
  assert.equal(p.orcaCalls(), "", "no session launched");
  assert.notEqual(p.item().station, "dropped");
  assert.match(p.ok("status"), /i19\s+waits on #17(?!\d)/);

  const fed = p.ok("feed", "--dry-run");
  assert.match(fed, /i19 waits on #17(?!\d)/);
  assert.doesNotMatch(
    fed,
    /would (?:add and )?start i19/,
    "not fed while #17 is open",
  );

  p.close(17);
  p.ok("feed");
  const back = p.item();
  assert.equal(back.station, "contract", "back at contract on its own");
  assert.equal(back.waiting ?? null, null, "no hold left");
  assert.notEqual(p.orcaCalls(), "", "its contract session launched");
});

test("example 11 (from contract, ends at contract): i19 held at contract for the owner; the owner picks retry on its decision gate while #19's comment needs #17, open: no session starts and i19 waits on #17; once #17 closes, the next feed starts it at contract", () => {
  const p = project({
    items: (i) => ({
      i19: apply(i, {
        type: "blocked",
        class: "product",
        summary: "Which interviews count as stage interviews?",
        detail: "A choice for the owner.",
        prevent: "the choice in the issue",
      }),
    }),
    gates: (items) => {
      const g = decisionGate(items.i19, { now: new Date().toISOString() });
      return { [g.id]: g };
    },
    issues: I19_ISSUES,
  });
  const s = p.all();
  const gate = Object.values(s.gates)[0];
  assert.ok(
    gate.decision.options.some((o) => o.id === "retry"),
    "the fixture offers retry",
  );
  s.items.i19.gate = gate.id;
  s.kim = { id: "k1", url: "http://kim.invalid/f/k1" };
  writeFileSync(join(p.dir, "state", "state.json"), JSON.stringify(s, null, 2));
  const batch = p.writeBatch({
    cursor: 1,
    events: [
      {
        id: 1,
        type: "gate.decided",
        at: new Date().toISOString(),
        payload: {
          gate: gate.id,
          item: "i19",
          round: gate.round,
          decision: "choose",
          option: "retry",
          comment: "Carry on.",
        },
      },
    ],
  });
  p.run("kim", "events", "--file", batch);
  assert.equal(p.orcaCalls(), "", "no session launched");
  assert.notEqual(p.item().station, "dropped");
  assert.match(p.ok("status"), /i19\s+waits on #17(?!\d)/);

  p.close(17);
  p.ok("feed");
  const back = p.item();
  assert.equal(back.station, "contract");
  assert.equal(back.waiting ?? null, null);
  assert.notEqual(p.orcaCalls(), "", "its contract session launched");
});

test("example 12: #25 mentions open factory issues #16 and #17 with neither declared: add is refused naming them; declared in Needs: and Independent of:, it is added and waits on its Needs: alone", () => {
  const others = [issue(16, "Decision interviews."), issue(17, "Triage.")];
  const bare = project({
    items: () => ({}),
    issues: [
      issue(25, "Builds on decision interviews (#16) and #17's blast radius."),
      ...others,
    ],
  });
  const r = bare.run("add", "issue", "25");
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(
    r.stderr,
    /#25 mentions open factory issues #16, #17: declare each in Needs: or Independent of:/,
  );
  assert.equal(bare.item("i25"), undefined);

  const declared = project({
    items: () => ({}),
    issues: [
      issue(
        25,
        "Builds on decision interviews (#16) and #17's blast radius.\n\nNeeds: #17\nIndependent of: #16\n",
      ),
      ...others,
    ],
  });
  const out = declared.ok("add", "issue", "25");
  assert.deepEqual(issueNeedsOf(declared.item("i25").needs), [17]);
  assert.match(out, /waits on #17(?!\d)/);
});

test("example 13: a `Needs: #70` in a heading is refused at add, naming the line; on its own line the item waits on #70; one quoted in a code span is no need", () => {
  const heading =
    "## Fix (deterministic, in the engine; Needs: #70 for the waiting)";
  const h = project({
    items: () => ({}),
    issues: [
      issue(136, `The trouble.\n\n${heading}\n\nThe fix.\n`),
      issue(70, "Needs."),
    ],
  });
  const r = h.run("add", "issue", "136");
  assert.notEqual(r.status, 0, r.stdout);
  assert.ok(r.stderr.includes(heading), `names the line:\n${r.stderr}`);
  assert.equal(h.item("i136"), undefined);

  const own = project({
    items: () => ({}),
    issues: [
      issue(136, "The trouble.\n\n## Fix (in the engine)\n\nNeeds: #70\n"),
      issue(70, "Needs."),
    ],
  });
  assert.match(own.ok("feed", "--dry-run"), /i136 waits on #70(?!\d)/);
  assert.equal(own.orcaCalls(), "", "no contract session");

  const quoted = project({
    items: () => ({}),
    issues: [
      issue(140, "The parser reads lines such as `Needs: #133` only."),
      issue(133, "An old one.", { state: "CLOSED" }),
    ],
  });
  quoted.ok("add", "issue", "140");
  assert.deepEqual(issueNeedsOf(quoted.item("i140").needs), []);
});

test("example 14: a screens issue's ## Data line ending `Needs: #17` is read as a need: added, and fed only once #17 closes", () => {
  const p = project({
    items: () => ({}),
    issues: [
      issue(
        150,
        "The parties' page.\n\n## Data\n\n- each party's name, Needs: #17\n",
        { labels: [FACTORY, { name: "screens" }] },
      ),
      issue(17, "Record the parties."),
    ],
  });
  assert.match(p.ok("feed", "--dry-run"), /i150 waits on #17(?!\d)/);
  p.ok("add", "issue", "150");
  assert.deepEqual(issueNeedsOf(p.item("i150").needs), [17]);
  p.close(17);
  assert.match(p.ok("feed", "--dry-run"), /would start i150/);
});
