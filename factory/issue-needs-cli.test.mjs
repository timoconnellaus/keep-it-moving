// Issue #70, through the `factory` command: an issue that needs another open issue (`Needs: #17`,
// in its body or a comment) waits for it to close, at feed, next, start, status, add, resolve and
// the owner's retry, and starts at its contract by itself once it is closed. `factory add issue`
// refuses a needed issue that doesn't exist or isn't a factory item, a misplaced `Needs:`, and an
// open factory issue mentioned but not declared.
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
import { apply, newItem } from "./machine.mjs";
import { itemAt } from "./test-helpers.mjs";

const factoryLabel = [{ name: "factory" }];
const issue = (number, body, extra = {}) => ({
  number,
  title: `Issue ${number}`,
  labels: factoryLabel,
  body,
  state: "OPEN",
  comments: [],
  ...extra,
});
const comment = (body) => ({
  author: { login: "owner" },
  body,
  createdAt: "2026-12-04T04:47:00Z",
});

// A project with no stages whose stand-in `gh` answers from an issues file the test edits (an
// issue closes when its state is CLOSED: it leaves the open list), and a stand-in `orca` that
// logs each call. The item `id` is put at `station` by itemAt, or replaced by `items`.
function project({ issues, station = "contract", id = "i19", items, gates }) {
  const aux = realpathSync(mkdtempSync(join(tmpdir(), "issue-needs-")));
  const bin = join(aux, "bin");
  mkdirSync(bin);
  const workspace = join(aux, "workspace");
  mkdirSync(workspace);
  execFileSync("git", ["init", "-q", "-b", "factory/work"], {
    cwd: workspace,
    stdio: "ignore",
  });
  const issuesFile = join(aux, "issues.json");
  const write = (x) => writeFileSync(issuesFile, JSON.stringify(x));
  write(issues);
  const orcaLog = join(aux, "orca.log");
  writeFileSync(orcaLog, "");
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{"path": ${JSON.stringify(workspace)}}'\n`,
  );
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const issues = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(issuesFile)}, "utf8"));
const a = process.argv.slice(2);
if (a[0] === "issue" && a[1] === "list")
  console.log(JSON.stringify(issues.filter((i) => i.state !== "CLOSED" && i.labels.some((l) => l.name === "factory"))));
else if (a[0] === "issue" && a[1] === "view") {
  const n = a.find((x) => /^\\d+$/.test(x));
  const i = issues.find((x) => x.number === Number(n));
  if (!i) { console.error("GraphQL: Could not resolve to an issue or pull request with the number of " + n + ". (repository.issue)"); process.exit(1); }
  console.log(JSON.stringify(i));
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
    p = itemAt(station, {
      id,
      item: {
        kind: "change",
        title: `Issue ${id.slice(1)}`,
        source: { issue: Number(id.slice(1)) },
        ...(station === "contract" ? { pr: null } : {}),
      },
    });
  } finally {
    process.env.PATH = path;
  }
  mkdirSync(join(p.dir, "engine", "bin"), { recursive: true });
  writeFileSync(join(p.dir, "engine", "bin", "guard.mjs"), "");
  const stateFile = join(p.dir, "state", "state.json");
  const all = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const s = all();
  s.items = items ? items(s.items[id]) : s.items;
  if (gates) s.gates = gates;
  s.ranking = [];
  s.kim = { id: "f1" };
  s.parallel = 2;
  writeFileSync(stateFile, JSON.stringify(s, null, 2));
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
  const current = () => JSON.parse(readFileSync(issuesFile, "utf8"));
  return {
    ...p,
    run,
    ok,
    all,
    item: (x = id) => all().items[x],
    close: (n) =>
      write(
        current().map((i) => (i.number === n ? { ...i, state: "CLOSED" } : i)),
      ),
    orcaCalls: () => readFileSync(orcaLog, "utf8"),
  };
}

const queued = (n) =>
  newItem({
    id: `i${n}`,
    kind: "change",
    title: `Issue ${n}`,
    source: { issue: n },
  });

const drift = (item) =>
  apply(item, {
    type: "contract-drift",
    detail: "the item needs #17's triage, not built",
    prevent: "a Needs: line on the issue",
  });

test("an open issue that needs an open issue isn't fed; once that closes, the next feed adds and starts it at contract", () => {
  const p = project({
    issues: [issue(70, "The fix.\n\nNeeds: #17\n"), issue(17, "Triage.")],
    items: () => ({}),
  });
  const dry = p.ok("feed", "--dry-run");
  assert.match(dry, /i70 waits on #17 \(not fed until then\)/);
  assert.doesNotMatch(dry, /would add and start i70/);
  const fed = p.ok("feed");
  assert.match(fed, /i70 waits on #17 \(not fed until then\)/);
  assert.equal(p.item("i70"), undefined, "not added while it waits");
  assert.match(
    p.ok("status"),
    /i70 +waits on #17 +Issue 70 \(open issue, not added yet\)/,
  );
  const json = JSON.parse(p.ok("status", "--json"));
  assert.deepEqual(json.issueNeeds[0].needs, [{ issue: 17, raw: "#17" }]);
  assert.equal(json.waits.i70, "waits on #17");

  p.close(17);
  assert.match(p.ok("feed", "--dry-run"), /would add and start i70/);
  p.ok("feed");
  assert.equal(p.item("i70").station, "contract");
});

test("a queued item waits: next names it, start is refused and nothing is made, feed starts it once the need closes", () => {
  const p = project({
    issues: [
      issue(70, "Needs: #17, #64\n"),
      issue(17, "x", { state: "CLOSED" }),
      issue(64, "y"),
    ],
    items: () => ({ i70: queued(70) }),
  });
  const fed = p.ok("feed");
  assert.match(fed, /i70 waits on #64 \(not fed until then\)/);
  assert.match(
    p.ok("next"),
    /Nothing queued that can start \(i70 waits on #64\)/,
  );
  const start = p.run("start", "i70");
  assert.notEqual(start.status, 0);
  assert.match(start.stderr, /i70 waits on #64/);
  assert.equal(p.item("i70").station, "queued");
  assert.doesNotMatch(
    p.orcaCalls(),
    /--name factory-i70 /,
    "no workspace made",
  );
  assert.match(p.ok("status"), /i70 +waits on #64/);
  p.close(64);
  p.ok("feed");
  assert.equal(p.item("i70").station, "contract");
});

test("a comment's needs line wins over the body's; the bold form reads only what is bold", () => {
  const p = project({
    issues: [
      issue(70, "Needs: #17\n", {
        comments: [
          comment(
            "Draft examples.\n\n**Needs #64** (the spec class, PR #56)\n",
          ),
        ],
      }),
      issue(17, "x"),
      issue(64, "y"),
    ],
    items: () => ({}),
  });
  assert.match(p.ok("feed", "--dry-run"), /i70 waits on #64 \(not fed/);
  const json = JSON.parse(p.ok("status", "--json"));
  assert.deepEqual(json.issueNeeds[0].needs, [{ issue: 64, raw: "#64" }]);
});

test("resolve on a held item whose issue's comment needs an open issue is refused, nothing launches, and feed starts it at contract once that closes", () => {
  const p = project({
    issues: [
      issue(19, "The item.", {
        comments: [comment("**Needs #17** (the spec class)")],
      }),
      issue(17, "x"),
    ],
    items: (i) => ({ i19: drift(i) }),
  });
  assert.ok(p.item().waiting);
  const r = p.run("event", "i19", "resolve", "--detail", "examples drafted");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /i19 waits on #17, still open/);
  assert.equal(p.orcaCalls(), "", "no session launched");
  const held = p.item();
  assert.equal(held.station, "queued");
  assert.equal(held.waiting ?? null, null);
  assert.deepEqual(held.needs, [{ issue: 17, raw: "#17" }]);
  assert.match(p.ok("status"), /i19 +waits on #17/);
  assert.equal(
    p.item().station,
    "queued",
    "feed doesn't start it while #17 is open",
  );
  p.ok("feed");
  assert.equal(p.item().station, "queued");
  p.close(17);
  p.ok("feed");
  const back = p.item();
  assert.equal(back.station, "contract");
  assert.equal(back.waiting ?? null, null);
  assert.match(
    p.orcaCalls(),
    /factory item i19/,
    "its contract session launched",
  );
});

test("the owner's retry on a decision gate waits the same way", () => {
  const gate = "i19-decision";
  const p = project({
    issues: [issue(19, "Needs: #17\n"), issue(17, "x")],
    items: (i) => ({
      i19: {
        ...apply(i, {
          type: "blocked",
          class: "product",
          summary: "Which way?",
          prevent: "a clearer spec",
          detail: "the owner chooses",
        }),
        gate,
      },
    }),
    gates: {
      [gate]: {
        id: gate,
        item: "i19",
        type: "decision",
        title: "Issue 19",
        status: "open",
        openedAt: new Date().toISOString(),
        closedAt: null,
        round: 1,
        summary: null,
        by: null,
        video: null,
        mockup: null,
        decision: {
          question: "Blocked. What next?",
          context: null,
          options: [
            { id: "retry", label: "Try again" },
            { id: "drop", label: "Drop it" },
          ],
        },
      },
    },
  });
  const batch = join(p.dir, "batch.json");
  writeFileSync(
    batch,
    JSON.stringify({
      events: [
        {
          id: 1,
          type: "gate.decided",
          payload: {
            gate,
            item: "i19",
            round: 1,
            decision: "choose",
            option: "retry",
          },
        },
      ],
      cursor: 1,
    }),
  );
  p.ok("kim", "events", "--file", batch);
  assert.equal(p.orcaCalls(), "", "no session launched");
  assert.equal(p.item().station, "queued");
  assert.equal(p.item().waiting ?? null, null);
  assert.notEqual(p.all().gates[gate].status, "open");
  assert.match(p.ok("status"), /i19 +waits on #17/);
  p.close(17);
  p.ok("feed");
  assert.equal(p.item().station, "contract");
});

test("add keeps issue needs and refuses a missing or non-factory need, a misplaced Needs:, and undeclared mentions", () => {
  const p = project({
    issues: [
      issue(70, "Follows #17\n"),
      issue(71, "Needs: #9999\n"),
      issue(72, "Needs: #12\n"),
      issue(12, "not ours", { labels: [] }),
      issue(73, "## Fix (in the engine; Needs: #17 for the waiting)\n"),
      issue(74, "Builds on #16 and #17 (and #12, and closed #18).\n"),
      issue(75, "Builds on #16 and #17.\n\nNeeds: #17\nIndependent of: #16\n"),
      issue(76, "Quotes `Needs: #133` only.\n\n```\nNeeds: #17\n```\n"),
      issue(16, "x"),
      issue(17, "x"),
      issue(18, "x", { state: "CLOSED" }),
    ],
    items: () => ({}),
  });
  const added = p.ok("add", "issue", "70");
  assert.match(added, /i70 +waits on #17/);
  assert.deepEqual(p.item("i70").needs, [{ issue: 17, raw: "#17" }]);

  const refused = (n, re) => {
    const r = p.run("add", "issue", String(n));
    assert.notEqual(r.status, 0, r.stdout);
    assert.match(r.stderr, re);
    assert.equal(p.item(`i${n}`), undefined);
  };
  refused(71, /issue 71 needs #9999, which is not an issue/);
  refused(72, /issue 72 needs #12, which is not a factory item/);
  refused(
    73,
    /"## Fix \(in the engine; Needs: #17 for the waiting\)".*own line/,
  );
  refused(
    74,
    /#74 mentions open factory issues #16, #17: declare each in Needs: or Independent of:/,
  );
  p.ok("add", "issue", "75");
  assert.deepEqual(p.item("i75").needs, [{ issue: 17, raw: "#17" }]);
  p.ok("add", "issue", "76");
  assert.deepEqual(p.item("i76").needs, []);
});
