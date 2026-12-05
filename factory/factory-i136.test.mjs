// Issue #136, through the `factory` command: `factory add issue` refuses an issue labelled
// `screens` unless its `## Data` section says, for each piece of data its page shows, where it is
// on main (`on main: <path>`, a file on origin/main) or which issue will record it
// (`Needs: #<n>`, an issue that exists and isn't this one). Waiting on that issue is left to #70.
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
const REPO = join(import.meta.dirname, "..");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

const SCREENS = [{ name: "factory" }, { name: "screens" }];

// Issue #59 as it was filed (the Overview page): labelled screens, with no `## Data` section.
const I59_BODY = `Agreed with the owner in an interview, 2026-12-04. The mockup is \`docs/mockups/factory-overview.html\` (PR #57; option D). Its numbers are partly invented; the footnote says which.

**The page:** a factory's **Overview** tab, beside Home and Board. A switch at the top has two views. It opens on **7 days**, with 30 days and All time a click away.

**Fix next:**
- A headline sentence, e.g. *Of 26.7 hours, 16.7 were waiting. Of $13.04, $3.78 went on doing work again.*
- The losses ranked, biggest first. Each shows its class (your time, factory fault, spec gap, capacity), its hours, tokens and dollars, its causes with counts, and the items behind it.
- A side column: holds by class (*only N of M were yours to decide*), time split (working, waiting for you, waiting for a slot), and tokens split (first-time work, rework).

**Measurement this needs** (most of it is new):
- Time per station, split into working, waiting for the owner and waiting for a slot.
- Hold classes (with #17), and the owner's answer time.
- Tokens per session by kind: input, output, cache write and cache read. Today \`tokens.mjs\` leaves cache reads out. Record them per model and role, plus which tokens were rework.
- A log of factory changes, with when each took effect.
- Retro fixes attached to the causes they address.

**Examples to agree:**
- Fix next opens on 7 days, and its first loss is the one with the most hours lost.
- A loss with no retro fix shows no button and no invented fix.
`;

const page = (data) =>
  `The overview page.\n\n## Examples\n1. It opens on 7 days.\n${data === null ? "" : `\n## Data\n${data}\n`}\n## Notes\nNothing else.\n`;

// Issues the stand-in gh knows. #733 and #734 exist (the recording work, filed first).
const BASE_ISSUES = [
  {
    number: 733,
    title: "Record time per station",
    labels: [{ name: "factory" }],
    body: withExamples("Record it."),
  },
  {
    number: 734,
    title: "Record tokens by kind",
    labels: [{ name: "factory" }],
    body: withExamples("Record them."),
  },
];

const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};

// A project with no stages, its main branch on a bare origin holding `factory/measures.mjs` and
// `src/web/factory/Board.tsx`. The installed checkout (`root`) is a clone of it. `pushLater`
// adds a file to origin/main after the clone, as a merged PR does. A stand-in `gh` answers from
// the issues given (an issue it doesn't know fails, as gh does), and a stand-in `orca`.
function setup({ issues = [], items = {} } = {}) {
  const base = tmp("i136");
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
  name: "onethirtysix",
  repo: "me/onethirtysix",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  const put = (path, text) => {
    mkdirSync(join(upstream, path, ".."), { recursive: true });
    writeFileSync(join(upstream, path), text);
  };
  put("factory/measures.mjs", "export const x = 1;\n");
  put("src/web/factory/Board.tsx", "export {};\n");
  git(upstream, "add", "-A");
  git(upstream, "commit", "-q", "-m", "main");
  git(upstream, "push", "-q", "origin", "main");
  git(base, "clone", "-q", origin, root);
  const pushLater = (path) => {
    put(path, "later\n");
    git(upstream, "add", "-A");
    git(upstream, "commit", "-q", "-m", `add ${path}`);
    git(upstream, "push", "-q", "origin", "main");
  };
  // A file in the installed checkout's working tree only, never committed.
  const localOnly = (path) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), "local\n");
  };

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
  const setIssues = (x) =>
    writeFileSync(issuesFile, JSON.stringify([...BASE_ISSUES, ...x]));
  setIssues(issues);
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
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
  console.log(JSON.stringify({ ...i, state: "OPEN", url: "https://github.com/me/onethirtysix/issues/" + n }));
} else if (a === "api") {
  const m = /issues\\/(\\d+)/.exec(args.join(" "));
  const i = m && issues.find((x) => x.number === Number(m[1]));
  if (!i) { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }
  console.log(JSON.stringify({ ...i, state: "open" }));
} else process.exit(1);
`,
  );
  writeFileSync(join(bin, "orca"), `#!/bin/sh\necho '{}'\n`);
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(bin, "orca"), 0o755);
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
  return { factory, state, pushLater, localOnly, setIssues };
}

const issue = (number, body, labels = SCREENS) => ({
  number,
  title: `Issue ${number}'s page`,
  labels,
  body: withExamples(body),
});

const refused = (r, id, p) => {
  assert.notEqual(r.status, 0, `expected a refusal, got:\n${r.stdout}`);
  assert.equal(p.state().items[id], undefined, `${id} was added`);
};

test("example 1: a screens issue with no ## Data section is refused, asking for the section, and nothing is added", () => {
  const p = setup({ issues: [issue(740, page(null))] });
  const r = p.factory("add", "issue", "740");
  refused(r, "i740", p);
  assert.match(r.stderr, /## Data/);
});

test("example 1: an empty ## Data section is refused too", () => {
  const p = setup({ issues: [issue(741, page(""))] });
  const r = p.factory("add", "issue", "741");
  refused(r, "i741", p);
  assert.match(r.stderr, /## Data/);
});

test("example 1: issue #59 as filed (screens, no ## Data section) is refused", () => {
  const p = setup({ issues: [issue(59, I59_BODY)] });
  const r = p.factory("add", "issue", "59");
  refused(r, "i59", p);
  assert.match(r.stderr, /## Data/);
});

test("example 2: a Data line with neither 'on main:' nor 'Needs:' is refused, naming that line and saying to file the recording work first", () => {
  const p = setup({
    issues: [
      issue(
        742,
        page(
          [
            "- station time, on main: factory/measures.mjs",
            "- tokens by kind",
            "- the change log",
          ].join("\n"),
        ),
      ),
    ],
  });
  const r = p.factory("add", "issue", "742");
  refused(r, "i742", p);
  // Each bad line is named; the good one isn't called bad.
  assert.match(r.stderr, /tokens by kind/);
  assert.match(r.stderr, /the change log/);
  assert.match(r.stderr, /own item/i);
});

test("example 3: a Data line naming a path that isn't on origin/main is refused, naming the path", () => {
  const p = setup({
    issues: [
      issue(
        743,
        page(
          [
            "- station time — on main: factory/measures.mjs",
            "- tokens by kind — on main: factory/nope.mjs",
          ].join("\n"),
        ),
      ),
    ],
  });
  const r = p.factory("add", "issue", "743");
  refused(r, "i743", p);
  assert.match(r.stderr, /factory\/nope\.mjs/);
  assert.doesNotMatch(r.stderr, /factory\/measures\.mjs/);
});

test("example 3: a path only in the installed checkout's working tree, not on origin/main, is refused", () => {
  const p = setup({
    issues: [
      issue(744, page("- tokens by kind, on main: factory/tokens-new.mjs")),
    ],
  });
  p.localOnly("factory/tokens-new.mjs");
  const r = p.factory("add", "issue", "744");
  refused(r, "i744", p);
  assert.match(r.stderr, /factory\/tokens-new\.mjs/);
});

test("example 4: a Data line ending 'Needs: #<n>' for an issue that exists and isn't this one is accepted", () => {
  const p = setup({
    issues: [
      issue(
        745,
        page(
          [
            "- station time, on main: factory/measures.mjs",
            "- time waiting for a slot — Needs: #733",
            "- tokens by kind: Needs: #734",
          ].join("\n"),
        ),
      ),
    ],
  });
  const r = p.factory("add", "issue", "745");
  assert.equal(r.status, 0, r.stderr);
  const item = p.state().items.i745;
  assert.ok(item, "i745 was not added");
  assert.equal(item.station, "queued");
});

test("example 4 (the refusals): a Needs: naming an issue that doesn't exist, or the issue itself, is refused, naming it", () => {
  const p = setup({
    issues: [
      issue(746, page("- tokens by kind, Needs: #9999")),
      issue(747, page("- tokens by kind, Needs: #747")),
    ],
  });
  const gone = p.factory("add", "issue", "746");
  refused(gone, "i746", p);
  assert.match(gone.stderr, /#9999/);
  const self = p.factory("add", "issue", "747");
  refused(self, "i747", p);
  assert.match(self.stderr, /#747/);
});

test("example 5: every Data line on main with an existing file: the item is queued as today", () => {
  const p = setup({
    issues: [
      issue(
        748,
        page(
          [
            "- station time — on main: factory/measures.mjs",
            "- the board's cards — on main: `src/web/factory/Board.tsx`",
            "* merged items, on main: factory/merged.mjs",
          ].join("\n"),
        ),
      ),
    ],
  });
  // Merged after the installed checkout was cloned: on origin/main all the same.
  p.pushLater("factory/merged.mjs");
  const r = p.factory("add", "issue", "748");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /i748/);
  const item = p.state().items.i748;
  assert.ok(item, "i748 was not added");
  assert.equal(item.station, "queued");
  assert.equal(item.screens, true);
  assert.deepEqual(item.source, { issue: 748 });
});

test("example 6: an issue without the screens label and no ## Data section isn't checked", () => {
  const p = setup({
    issues: [issue(749, page(null), [{ name: "factory" }])],
  });
  const r = p.factory("add", "issue", "749");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().items.i749?.station, "queued");
});

test("start checks it too: a queued screens item whose issue has lost its ## Data section isn't started", () => {
  const p = setup({
    issues: [issue(750, page(null))],
    items: {
      i750: newItem({
        id: "i750",
        kind: "change",
        title: "Issue 750's page",
        source: { issue: 750 },
        screens: true,
      }),
    },
  });
  const r = p.factory("start", "i750", "--dry-run");
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /## Data/);
  assert.equal(p.state().items.i750.station, "queued");
});

test("the coordinator's intake and the engine's README say to write the ## Data section", () => {
  const coordinator = readFileSync(
    join(REPO, ".factory", "roles", "coordinator.md"),
    "utf8",
  );
  const readme = readFileSync(join(REPO, "factory", "README.md"), "utf8");
  for (const [name, text] of [
    ["coordinator.md", coordinator],
    ["factory/README.md", readme],
  ]) {
    assert.match(text, /## Data/, `${name} doesn't name the ## Data section`);
    assert.match(text, /on main:/, `${name} doesn't say "on main:"`);
  }
});
