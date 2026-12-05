// Issue #47, through the `factory` command: `factory add issue <n>` (and `factory start` for an
// issue item) refuses an issue whose body hasn't 5 to 15 "given, when, then" examples, one list
// item or heading per example, each with a given, a when and a then. A private brief isn't checked.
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
import { newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const REPO = join(import.meta.dirname, "..");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

const LABELS = [{ name: "factory" }];

// Issue #34's body as filed: a paragraph and a "Done when", no examples.
const I34_BODY =
  "From composable-os issue #710 (its PR #719 was written for the old engine). A builder can finish without running a check on generated files that only a wider test covers: Composable OS's API contract guard, which went stale on i694 and cost a verify bounce.\n\nAdd `checks.built` to a project's config: commands the engine runs in the item's workspace before it accepts `built` (and `fixed`). If one fails, the event is refused with the command's output and what to run to fix it (each check may name its `fix`). Composable OS's config then names `pnpm --filter @composable-os/core exec vitest run test/api-contract.test.ts`, fixed by `pnpm --filter @composable-os/core api-contract`.\n\nDone when: a failing built check refuses the event and the builder sees the output and the fix; a passing one lets it through; machine or engine tests cover both; the README's config table lists the setting.";

// One well-formed example, numbered as in issue #47's own body.
const good = (k) =>
  `${k}. Given a party of ${k} with a booking, when they open the invoice, then it shows ${k} lines.`;

// A body with a numbered list outside the examples (the fix's steps), then the examples.
const body = (examples) =>
  [
    "## The trouble",
    "",
    "Invoices are wrong for big parties.",
    "",
    "## The fix",
    "",
    "1. Count the lines per guest.",
    "2. Show the total.",
    "",
    "## Examples",
    "",
    ...examples,
    "",
  ].join("\n");

const goodBody = (n) => body(Array.from({ length: n }, (_, k) => good(k + 1)));

const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};

// A project with no stages, its main on a bare origin; the installed checkout is a clone. A
// stand-in `gh` answers from the issues given, a stand-in `orca` makes a workspace, and an
// installed guard lets `factory start` run.
function setup({ issues = [], items = {} } = {}) {
  const base = tmp("i47");
  const origin = join(base, "origin.git");
  const upstream = join(base, "upstream");
  const root = join(base, "repo");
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
    `export default {
  name: "fortyseven",
  repo: "me/fortyseven",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  writeFileSync(join(upstream, "README.md"), "fortyseven\n");
  git(upstream, "add", "-A");
  git(upstream, "commit", "-q", "-m", "main");
  git(upstream, "push", "-q", "origin", "main");
  git(base, "clone", "-q", origin, root);

  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items,
      ranking: [],
      line: "running",
      parallel: 2,
    }),
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  const issuesFile = join(base, "issues.json");
  const setIssues = (x) => writeFileSync(issuesFile, JSON.stringify(x));
  setIssues(issues);
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const issues = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(issuesFile)}, "utf8"));
const args = process.argv.slice(2);
const [a, b, ...rest] = args;
// No blocked-by links (blockers.mjs).
if (process.argv[2] === "api" && process.argv[3] === "graphql") { console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } })); process.exit(0); }
const missing = (n) => {
  console.error("GraphQL: Could not resolve to an issue or pull request with the number of " + n + ". (repository.issue)");
  process.exit(1);
};
if (a === "issue" && b === "list") {
  console.log(JSON.stringify(issues));
} else if (a === "issue" && b === "view") {
  const n = Number(rest.find((x) => /^#?\\d+$/.test(x)).replace("#", ""));
  const i = issues.find((x) => x.number === n);
  if (!i) missing(n);
  console.log(JSON.stringify({ ...i, state: "OPEN", url: "https://github.com/me/fortyseven/issues/" + n }));
} else if (a === "api") {
  const m = /issues\\/(\\d+)/.exec(args.join(" "));
  const i = m && issues.find((x) => x.number === Number(m[1]));
  if (!i) { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }
  console.log(JSON.stringify({ ...i, state: "open" }));
} else console.log("[]");
`,
  );
  const orcaLog = join(base, "orca.log");
  const worktree = join(base, "workspace");
  mkdirSync(worktree, { recursive: true });
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{"path": ${JSON.stringify(worktree)}}'\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(bin, "orca"), 0o755);
  mkdirSync(join(base, "engine", "bin"), { recursive: true });
  writeFileSync(join(base, "engine", "bin", "guard.mjs"), "");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const orcaCalls = () =>
    existsSync(orcaLog) ? readFileSync(orcaLog, "utf8") : "";
  return { base, factory, state, setIssues, orcaCalls };
}

const issue = (number, text, labels = LABELS) => ({
  number,
  title: `Issue ${number}: invoices`,
  labels,
  body: text,
});

const out = (r) => `${r.stdout}\n${r.stderr}`;

const refused = (r, id, p) => {
  assert.notEqual(r.status, 0, `expected a refusal, got:\n${out(r)}`);
  assert.equal(p.state().items[id], undefined, `${id} was added`);
};

const added = (r, id, p) => {
  assert.equal(r.status, 0, out(r));
  assert.equal(p.state().items[id]?.station, "queued", out(r));
};

test("1. Given an issue labelled factory whose body has no given/when/then examples, when it is added, then it is refused, saying 0 examples were found and pointing to intake, and no item is added", () => {
  const p = setup({ issues: [issue(760, I34_BODY)] });
  const r = p.factory("add", "issue", "760");
  refused(r, "i760", p);
  assert.match(r.stderr, /\b0 examples\b/, out(r));
  assert.match(r.stderr, /intake/i, out(r));
});

test("1. A body whose only lists are not examples (the fix's numbered steps) also counts 0", () => {
  const p = setup({ issues: [issue(761, body([]))] });
  const r = p.factory("add", "issue", "761");
  refused(r, "i761", p);
  assert.match(r.stderr, /\b0 examples\b/, out(r));
  assert.match(r.stderr, /intake/i, out(r));
});

test("2. Given an issue with 4 examples, when it is added, then it is refused, saying 4 were found and 5 to 15 are needed", () => {
  const p = setup({ issues: [issue(762, goodBody(4))] });
  const r = p.factory("add", "issue", "762");
  refused(r, "i762", p);
  assert.match(r.stderr, /\b4 examples\b/, out(r));
  assert.match(r.stderr, /5 to 15/, out(r));
});

test("3. Given an issue with 5 examples, each with a given, a when and a then, when it is added, then the item is queued as today", () => {
  const p = setup({ issues: [issue(763, goodBody(5))] });
  const r = p.factory("add", "issue", "763");
  added(r, "i763", p);
});

test("3. 15 examples, or 5 written as headings or bulleted, are added too", () => {
  const headings = body(
    Array.from(
      { length: 5 },
      (_, k) =>
        `### Given a party of ${k + 1}, when they open the invoice, then it shows ${k + 1} lines\n`,
    ),
  );
  const bullets = body(
    Array.from(
      { length: 5 },
      (_, k) => `- ${good(k + 1).replace(/^\d+\. /, "")}`,
    ),
  );
  const p = setup({
    issues: [
      issue(764, goodBody(15)),
      issue(765, headings),
      issue(766, bullets),
    ],
  });
  added(p.factory("add", "issue", "764"), "i764", p);
  added(p.factory("add", "issue", "765"), "i765", p);
  added(p.factory("add", "issue", "766"), "i766", p);
});

test("4. Given an issue with 16 examples, when it is added, then it is refused as too many, saying to split the item", () => {
  const p = setup({ issues: [issue(767, goodBody(16))] });
  const r = p.factory("add", "issue", "767");
  refused(r, "i767", p);
  assert.match(r.stderr, /\b16 examples\b/, out(r));
  assert.match(r.stderr, /too many/i, out(r));
  assert.match(r.stderr, /split/i, out(r));
});

test("5. Given an example that has a given and a then but no when, when the issue is added, then it is refused, naming that example by its number", () => {
  const examples = Array.from({ length: 6 }, (_, k) => good(k + 1));
  examples[2] =
    "3. Given a party of 3 with a booking, then the invoice shows 3 lines.";
  const p = setup({ issues: [issue(768, body(examples))] });
  const r = p.factory("add", "issue", "768");
  refused(r, "i768", p);
  assert.match(r.stderr, /example 3\b/i, out(r));
  assert.match(r.stderr, /\bwhen\b/i, out(r));
});

test("6. Given an item added before the check existed whose issue has no examples, when `factory start` runs, then it is refused the same way and the item stays queued; once the issue has its examples, it starts", () => {
  const p = setup({
    issues: [issue(769, I34_BODY)],
    items: {
      i769: newItem({
        id: "i769",
        kind: "change",
        title: "Issue 769: invoices",
        source: { issue: 769 },
      }),
    },
  });
  const r = p.factory("start", "i769", "--dry-run");
  assert.notEqual(r.status, 0, out(r));
  assert.match(r.stderr, /\b0 examples\b/, out(r));
  assert.match(r.stderr, /intake/i, out(r));
  assert.equal(p.state().items.i769.station, "queued");

  const real = p.factory("start", "i769");
  assert.notEqual(real.status, 0, out(real));
  assert.match(real.stderr, /\b0 examples\b/, out(real));
  assert.ok(
    !/worktree create/.test(p.orcaCalls()),
    "no workspace is made for a refused item",
  );
  assert.equal(p.state().items.i769.station, "queued");

  p.setIssues([issue(769, goodBody(5))]);
  const again = p.factory("start", "i769", "--dry-run");
  assert.equal(again.status, 0, out(again));
});

test("7. Given a private brief, when it is added, then it is not checked, as today", () => {
  const p = setup();
  const file = join(p.base, "brief.md");
  writeFileSync(file, "Fix the token leak. No examples here.\n");
  const r = p.factory(
    "add",
    "brief",
    "sec-fix",
    "--title",
    "Fix the token leak",
    "--file",
    file,
  );
  added(r, "sec-fix", p);
});

test("the coordinator's intake says an example names each new setting, command, flag and event exactly, and the retro's factory-fix issue carries its examples", () => {
  const coordinator = readFileSync(
    join(REPO, ".factory", "roles", "coordinator.md"),
    "utf8",
  );
  assert.match(coordinator, /exact name/i);
  for (const word of ["setting", "flag", "event"])
    assert.match(coordinator, new RegExp(word, "i"));
  const retro = readFileSync(
    join(REPO, ".factory", "roles", "retro.md"),
    "utf8",
  );
  const create = retro
    .split("\n")
    .findIndex((l) => l.includes("gh issue create"));
  assert.ok(create >= 0, "retro.md has a gh issue create");
  const near = retro
    .split("\n")
    .slice(create, create + 4)
    .join("\n");
  assert.match(near, /given, when, then|examples/i, near);
});
