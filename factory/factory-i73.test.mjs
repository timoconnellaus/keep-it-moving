// Issue #73, through the `factory` command: the planner reads a project's stages from its main
// branch as origin has it (fetched, before each read), never from the installed checkout's working
// tree, which may be behind, on another branch, or edited. If the fetch fails, no stage step is
// offered or started rather than one read from a stale copy.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const FACTORY = join(import.meta.dirname, "factory.mjs");

const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};

// Stage 35 as its spec says it at each point in the story.
// A: when the installed checkout was cut. Steps 1 and 2 are built, step 5 is being built, step 6
//    waits on step 5, and step 7 needs only steps 1 and 2: so step 7 is ready.
// B: origin/main after step 6's resolution: step 7 now needs step 6 too, so it is not ready.
// C: later still, step 6 has merged (and step 5 before it): step 7 is ready again.
const step = (id, state, needs) => ({
  id: String(id),
  text: `Step ${id} of invoices. More words.`,
  state,
  needs: needs.map(String),
});
const SPEC = {
  A: [
    step(1, "built", []),
    step(2, "built", []),
    step(5, "in progress", []),
    step(6, "not built", [5]),
    step(7, "not built", [1, 2]),
  ],
  B: [
    step(1, "built", []),
    step(2, "built", []),
    step(5, "in progress", []),
    step(6, "not built", [5]),
    step(7, "not built", [1, 2, 6]),
  ],
  C: [
    step(1, "built", []),
    step(2, "built", []),
    step(5, "built", []),
    step(6, "built", [5]),
    step(7, "not built", [1, 2, 6]),
  ],
};

// The project's own stage reader (its config's `stages.read`): stage 35 from the tree at `root`.
const READER = `import { readFileSync } from "node:fs";
import { join } from "node:path";

export function readStages(root) {
  const spec = JSON.parse(readFileSync(join(root, "docs", "stages", "35.json"), "utf8"));
  const built = new Set(spec.steps.filter((s) => s.state === "built").map((s) => s.id));
  return [
    {
      stage: 35,
      name: "Invoices and quotes",
      file: "docs/stages/35.json",
      built: built.size,
      total: spec.steps.length,
      inProgress: spec.steps.filter((s) => s.state === "in progress").length,
      next: spec.steps
        .filter((s) => s.state === "not built" && s.needs.every((n) => built.has(n)))
        .map((s) => ({ id: s.id, text: s.text })),
      steps: spec.steps.map((s) => ({
        id: s.id,
        text: s.text,
        state: s.state,
        needs: s.needs.map((n) => ({ stage: 35, step: n, raw: "35." + n })),
      })),
    },
  ];
}
`;

// An origin repository, a second clone that moves origin/main on (as merged PRs do), and the
// installed checkout (`root`), cloned from origin when its spec was at A and never touched since.
function setup({ stages = true } = {}) {
  const base = tmp("i73");
  const origin = join(base, "origin.git");
  const upstream = join(base, "upstream");
  const root = join(base, "repo");
  const git = (cwd, ...a) =>
    execFileSync("git", a, {
      cwd,
      env: { ...process.env, ...GIT_ENV },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, upstream);
  git(upstream, "checkout", "-q", "-B", "main");
  mkdirSync(join(upstream, ".factory"), { recursive: true });
  mkdirSync(join(upstream, "docs", "stages"), { recursive: true });
  writeFileSync(join(upstream, ".factory", "stages.mjs"), READER);
  writeFileSync(
    join(upstream, ".factory", "config.mjs"),
    `${stages ? 'import { readStages } from "./stages.mjs";\n' : ""}
export default {
  name: "seventy-three",
  repo: "me/seventy-three",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
  ${stages ? 'stages: { read: (root) => readStages(root), where: "docs/stages/" },' : ""}
};
`,
  );
  const spec = (name) =>
    writeFileSync(
      join(upstream, "docs", "stages", "35.json"),
      `${JSON.stringify({ steps: SPEC[name] }, null, 2)}\n`,
    );
  spec("A");
  git(upstream, "add", "-A");
  git(upstream, "commit", "-q", "-m", "stage 35 at A");
  git(upstream, "push", "-q", "origin", "main");
  git(base, "clone", "-q", origin, root);

  mkdirSync(join(base, "state", "kim"), { recursive: true });
  writeFileSync(
    join(base, "state", "state.json"),
    JSON.stringify(
      {
        version: 1,
        items: {},
        ranking: [35],
        line: "running",
        parallel: 1,
        kim: { id: "fac-73", cursor: null },
      },
      null,
      2,
    ),
  );
  // Fresh measures, so a snapshot doesn't go to GitHub for them.
  writeFileSync(
    join(base, "state", "kim", "measures.json"),
    JSON.stringify({ at: new Date().toISOString(), measures: null }),
  );

  const env = {
    ...process.env,
    ...GIT_ENV,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  };
  for (const k of [
    "FACTORY_HOME",
    "FACTORY_SHARED",
    "FACTORY_PROJECT",
    "FACTORY_REPO",
  ])
    delete env[k];
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: root,
      env,
      encoding: "utf8",
    });
  // Moves origin/main to a spec (a merged PR); the installed checkout is not touched.
  const merge = (name) => {
    spec(name);
    git(upstream, "commit", "-q", "-am", `stage 35 at ${name}`);
    git(upstream, "push", "-q", "origin", "main");
  };
  const queued = () => {
    const r = factory("queue", "--json", "--no-gh");
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout).map((i) => i.id);
  };
  const items = () =>
    JSON.parse(readFileSync(join(base, "state", "state.json"), "utf8")).items;
  return { base, origin, root, git, factory, merge, queued, items };
}

test("1. Given the installed checkout was cut before origin/main added 'needs step 6' to step 7, when the factory lists its queue, then step 7 is not offered", () => {
  const p = setup();
  assert.ok(
    p.queued().includes("s35-7"),
    "at A, before origin moves, step 7 is ready (the fixture's sanity check)",
  );
  p.merge("B");
  assert.ok(
    !p.queued().includes("s35-7"),
    "step 7 needs step 6 on origin/main, which isn't built",
  );
});

test("2. Given origin/main says step 7 needs step 6, when someone adds step 35.7 as an item, then it is refused as not ready and no item is made", () => {
  const p = setup();
  p.merge("B");
  const r = p.factory("add", "35.7");
  assert.notEqual(r.status, 0, "adding a step that isn't ready is refused");
  assert.match(`${r.stdout}${r.stderr}`, /not ready/);
  assert.equal(p.items()["s35-7"], undefined);
});

test("3. Given origin/main says step 7 needs step 6, when the heartbeat feeds the line, then it adds and starts nothing from stage 35", () => {
  const p = setup();
  p.merge("B");
  const r = p.factory("feed", "--dry-run", "--no-gh");
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /s35-7/);
  assert.match(r.stdout, /Nothing to feed/);
  assert.equal(p.items()["s35-7"], undefined);
});

test("4. Given the owner's checkout is on another branch with an uncommitted edit to the spec, when the factory lists its queue, then it follows origin/main and leaves the checkout as it was", () => {
  const p = setup();
  p.merge("B");
  p.git(p.root, "checkout", "-q", "-b", "owner-wip");
  const file = join(p.root, "docs", "stages", "35.json");
  // The owner's own edit: step 7 back to needing only steps 1 and 2.
  writeFileSync(file, `${JSON.stringify({ steps: SPEC.A }, null, 2)}\n`);
  const head = p.git(p.root, "rev-parse", "HEAD");
  const status = p.git(p.root, "status", "--porcelain");
  const edited = readFileSync(file, "utf8");

  assert.ok(!p.queued().includes("s35-7"));

  assert.equal(p.git(p.root, "branch", "--show-current"), "owner-wip");
  assert.equal(p.git(p.root, "rev-parse", "HEAD"), head);
  assert.equal(p.git(p.root, "status", "--porcelain"), status);
  assert.equal(readFileSync(file, "utf8"), edited);
});

test("5. Given the factory has read origin/main once, when origin/main moves on again (step 6 merges), then the next read sees it and step 7 is offered", () => {
  const p = setup();
  p.merge("B");
  assert.ok(!p.queued().includes("s35-7"));
  p.merge("C");
  assert.ok(
    p.queued().includes("s35-7"),
    "step 6 is built on origin/main now, so step 7 is ready",
  );
  const r = p.factory("feed", "--dry-run", "--no-gh");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /would add and start s35-7/);
});

test("6. Given origin can't be fetched, when the factory lists its queue or feeds the line, then it offers and starts no stage step (not the stale checkout's step 7) and says the fetch failed", () => {
  const p = setup();
  // The installed checkout's own copy (A) says step 7 is ready; origin is gone.
  renameSync(p.origin, `${p.origin}-gone`);

  const q = p.factory("queue", "--json", "--no-gh");
  assert.doesNotMatch(q.stdout, /s35-/, "no stage step from a stale read");
  assert.match(`${q.stdout}${q.stderr}`, /fetch|origin/i, "it says why");

  const f = p.factory("feed", "--dry-run", "--no-gh");
  assert.doesNotMatch(f.stdout, /s35-7/);
  assert.doesNotMatch(f.stdout, /would add and start/);
  assert.match(`${f.stdout}${f.stderr}`, /fetch|origin/i, "it says why");

  const a = p.factory("add", "35.7");
  assert.notEqual(a.status, 0);
  assert.equal(p.items()["s35-7"], undefined);
});

test("7. Given a fetch failed once, when origin can be reached again, then the next read fetches and follows origin/main", () => {
  const p = setup();
  p.merge("C");
  renameSync(p.origin, `${p.origin}-gone`);
  const down = p.factory("queue", "--json", "--no-gh");
  assert.doesNotMatch(down.stdout, /s35-/);
  renameSync(`${p.origin}-gone`, p.origin);
  assert.ok(
    p.queued().includes("s35-7"),
    "origin/main (C) says step 7 is ready",
  );
});

test("8. Given origin/main has marked steps 5 and 6 built, when the factory prepares kim's snapshot, then stage 35's steps show them built, as origin/main has them", () => {
  const p = setup();
  p.merge("C");
  const r = p.factory("kim", "push", "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  const snap = JSON.parse(r.stdout);
  const s35 = snap.stages.find((s) =>
    s.steps.some((x) => x.id === "6" && x.title.startsWith("Step 6")),
  );
  assert.ok(s35, "stage 35 is in the snapshot");
  const state = (id) => s35.steps.find((x) => x.id === id).state;
  assert.equal(state("5"), "built");
  assert.equal(state("6"), "built");
  assert.equal(state("7"), "not-built");
});

test("9. Given a project with no stages and no origin to fetch from, when the factory lists its queue, then it still works, with no stage steps", () => {
  const p = setup({ stages: false });
  p.git(p.root, "remote", "remove", "origin");
  const r = p.factory("queue", "--json", "--no-gh");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), []);
});
