import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { toSnapshot } from "./kim.mjs";
import { newItem } from "./machine.mjs";

// Item i23: a page per stage. The engine's snapshot gives each stage its summary (the spec's
// `## Goal`, or `stages.read`'s own `summary`), its spec file (uploaded as a text/markdown blob),
// its address on GitHub, and each step's item; finished stages are pushed too.

const dirs = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// A checkout the stages were read from, with the specs at docs/stages/.
function checkout(specs) {
  const root = mkdtempSync(join(tmpdir(), "factory-i23-"));
  dirs.push(root);
  mkdirSync(join(root, "docs/stages"), { recursive: true });
  for (const [file, text] of Object.entries(specs))
    writeFileSync(join(root, file), text);
  return root;
}

const step = (id, state, text) => ({ id, state, text, needs: [] });

const GOAL =
  "A business sees its **whole product** in one place.\n\nEvery part it sells is listed with its price.";

const SPEC_91 = `# Stage 91: The product as a whole composition

Some words before the goal.

## Goal

${GOAL}

## Steps

1. **Built.** Setup at install.
`;

const SPEC_09 = `# Stage 09: Early days

## Steps

1. The first step.
`;

const stage = (n, name, file, extra = {}) => ({
  stage: n,
  name,
  file,
  built: 0,
  total: 1,
  next: [],
  steps: [step(1, "not built", "A step.")],
  ...extra,
});

const blankState = () => ({ items: {}, gates: {}, line: "running" });

function snap(
  root,
  stages,
  { state = blankState(), ranking = [], pulls = {} } = {},
) {
  return toSnapshot(state, {
    plan: { stages, ranking, pulls },
    repo: "me/my-app",
    mainBranch: "main",
    root,
  });
}

const byId = (snapshot, id) => snapshot.stages.find((s) => s.id === id);

test("Given stage 91's spec has a `## Goal` and stages.read gives no summary, when the engine pushes, then its summary is the Goal section's text without the heading", () => {
  const root = checkout({ "docs/stages/91-product.md": SPEC_91 });
  const s = byId(
    snap(root, [
      stage(
        91,
        "The product as a whole composition",
        "docs/stages/91-product.md",
      ),
    ]),
    "91",
  );
  assert.ok(s, "stage 91 is pushed");
  assert.equal(s.summary.trim(), GOAL);
  assert.doesNotMatch(s.summary, /## Goal/);
  assert.doesNotMatch(s.summary, /Steps|Setup at install/);
});

test("Given stage 09's spec has no `## Goal`, when the engine pushes, then its summary is null", () => {
  const root = checkout({ "docs/stages/09-early.md": SPEC_09 });
  const s = byId(
    snap(root, [stage(9, "Early days", "docs/stages/09-early.md")]),
    "9",
  );
  assert.ok(s, "stage 9 is pushed");
  assert.equal(s.summary, null);
});

test("Given stages.read returns a summary for stage 91, when the engine pushes, then that string is the summary, whatever the Goal says", () => {
  const root = checkout({ "docs/stages/91-product.md": SPEC_91 });
  const s = byId(
    snap(root, [
      stage(
        91,
        "The product as a whole composition",
        "docs/stages/91-product.md",
        {
          summary: "Trades get a job sheet.",
        },
      ),
    ]),
    "91",
  );
  assert.equal(s.summary, "Trades get a job sheet.");
});

test("Given a summary of 3,000 characters, when the engine pushes, then it is at most 2,000 characters, cut at the last paragraph break before that, ending with …", () => {
  const root = checkout({ "docs/stages/91-product.md": SPEC_91 });
  // Seven paragraphs of 430 characters: the breaks fall at 430, 862, 1294, 1726 and 2158.
  const paragraphs = Array.from({ length: 7 }, (_, n) =>
    `Paragraph ${n + 1} `.padEnd(430, "x"),
  );
  const long = paragraphs.join("\n\n");
  assert.ok(long.length >= 3000);
  const s = byId(
    snap(root, [
      stage(
        91,
        "The product as a whole composition",
        "docs/stages/91-product.md",
        {
          summary: long,
        },
      ),
    ]),
    "91",
  );
  assert.ok(s.summary.length <= 2000, `${s.summary.length} characters`);
  assert.ok(s.summary.endsWith("…"), "it ends with …");
  const body = s.summary.slice(0, -1).trimEnd();
  assert.equal(body, paragraphs.slice(0, 4).join("\n\n"));
});

test("Given stage 44's spec (185 KB), when the engine pushes twice, then both snapshots name the same spec file as text/markdown, and the stage's url is the file on GitHub at main", () => {
  const big = `# Stage 44: Big\n\n## Goal\n\nA big one.\n\n## Detail\n\n${"A line of the spec.\n".repeat(9_500)}`;
  assert.ok(big.length > 180_000 && big.length < 1_000_000);
  const root = checkout({ "docs/stages/44-big.md": big });
  const stages = [stage(44, "Big", "docs/stages/44-big.md")];
  const first = byId(snap(root, stages), "44");
  const second = byId(snap(root, stages), "44");
  assert.ok(first.spec, "the spec is sent");
  assert.equal(first.spec.contentType, "text/markdown");
  assert.equal(first.spec.file, join(root, "docs/stages/44-big.md"));
  assert.deepEqual(second.spec, first.spec);
  assert.equal(
    first.url,
    "https://github.com/me/my-app/blob/main/docs/stages/44-big.md",
  );
});

test("Given a spec over 1 MB, when the engine pushes, then its spec is null and its url still points to GitHub", () => {
  const huge = `# Stage 45: Huge\n\n## Goal\n\nToo long.\n\n## Detail\n\n${"y".repeat(1_200_000)}`;
  const root = checkout({ "docs/stages/45-huge.md": huge });
  const s = byId(
    snap(root, [stage(45, "Huge", "docs/stages/45-huge.md")]),
    "45",
  );
  assert.ok(s, "stage 45 is pushed");
  assert.equal(s.spec, null);
  assert.equal(
    s.url,
    "https://github.com/me/my-app/blob/main/docs/stages/45-huge.md",
  );
  assert.equal(s.summary.trim(), "Too long.");
});

test("Given stage 91's steps with a done item, an open item, a pulled step and a step with no item, when the engine pushes, then each step names its item or null", () => {
  const root = checkout({ "docs/stages/91-product.md": SPEC_91 });
  const at = (iso) => [{ at: iso, event: "merged", type: "merged" }];
  const item = (id, stepN, station, iso) => ({
    ...newItem({
      id,
      kind: "step",
      title: `Step ${stepN}`,
      source: { stage: 91, step: stepN },
    }),
    station,
    history: at(iso),
  });
  const state = {
    ...blankState(),
    items: {
      // Step 2 was built twice: i31 most recently.
      i20: item("i20", 2, "done", "2026-11-01T10:00:00.000Z"),
      i31: item("i31", 2, "done", "2026-12-01T10:00:00.000Z"),
      // Step 3 is being built by i40, after an earlier try that was dropped.
      i35: item("i35", 3, "dropped", "2026-12-02T10:00:00.000Z"),
      i40: item("i40", 3, "build", "2026-12-03T10:00:00.000Z"),
      // Step 5 was tried once and dropped: it has no item.
      i41: item("i41", 5, "dropped", "2026-12-03T11:00:00.000Z"),
    },
  };
  const spec = stage(
    91,
    "The product as a whole composition",
    "docs/stages/91-product.md",
    {
      built: 2,
      total: 5,
      steps: [
        step(1, "built", "Setup at install."),
        step(2, "built", "The product page."),
        step(3, "not built", "Its parts."),
        step(4, "not built", "Its prices."),
        step(5, "not built", "Its words."),
      ],
    },
  );
  const s = byId(
    snap(root, [spec], { state, ranking: [91], pulls: { 91.4: 89 } }),
    "91",
  );
  const rows = Object.fromEntries(s.steps.map((x) => [x.id, x]));
  assert.equal(rows["1"].state, "built");
  assert.equal(rows["1"].item, null);
  assert.equal(rows["2"].state, "built");
  assert.equal(rows["2"].item, "i31");
  assert.equal(rows["3"].state, "building");
  assert.equal(rows["3"].item, "i40");
  assert.equal(rows["4"].state, "pulled");
  assert.equal(rows["4"].note, "Pulled forward for Stage 89");
  assert.equal(rows["4"].item, null);
  assert.equal(rows["5"].state, "not-built");
  assert.equal(rows["5"].item, null);
});

test("Given stages 85 and 80 are finished and 91 and 92 are not, when the engine pushes, then the finished ones follow every unfinished one, highest number first, as finished with every step built", () => {
  const root = checkout({});
  const done = (n) =>
    stage(n, `Done ${n}`, `docs/stages/${n}-done.md`, {
      built: 2,
      total: 2,
      steps: [step(1, "built", "One."), step(2, "built", "Two.")],
    });
  const s = snap(root, [
    done(80),
    stage(91, "Ninety-one", "docs/stages/91.md"),
    done(85),
    stage(92, "Ninety-two", "docs/stages/92.md"),
  ]);
  assert.deepEqual(
    s.stages.map((x) => [x.id, x.state]),
    [
      ["91", "not-started"],
      ["92", "not-started"],
      ["85", "finished"],
      ["80", "finished"],
    ],
  );
  const s85 = byId(s, "85");
  assert.deepEqual(
    s85.steps.map((x) => x.state),
    ["built", "built"],
  );
});

test("Given more than 200 stages, finished ones among them, when the engine pushes, then at most 200 go, unfinished first", () => {
  const root = checkout({});
  const stages = [];
  for (let n = 1; n <= 150; n++)
    stages.push(stage(n, `Open ${n}`, `docs/stages/${n}.md`));
  for (let n = 151; n <= 260; n++)
    stages.push(
      stage(n, `Done ${n}`, `docs/stages/${n}.md`, {
        built: 1,
        total: 1,
        steps: [step(1, "built", "One.")],
      }),
    );
  const s = snap(root, stages);
  assert.equal(s.stages.length, 200);
  assert.ok(s.stages.slice(0, 150).every((x) => x.state !== "finished"));
  assert.deepEqual(
    s.stages.slice(150, 153).map((x) => x.id),
    ["260", "259", "258"],
  );
});

test("Given a spec that lists no steps, when the engine pushes, then the stage goes with no steps and still its summary and spec", () => {
  const root = checkout({
    "docs/stages/93-empty.md": `# Stage 93\n\n## Goal\n\nNothing yet.\n`,
  });
  const s = byId(
    snap(root, [
      stage(93, "Empty", "docs/stages/93-empty.md", {
        built: 0,
        total: 0,
        steps: [],
      }),
    ]),
    "93",
  );
  assert.ok(s, "a stage with no steps is still pushed");
  assert.deepEqual(s.steps, []);
  assert.equal(s.summary.trim(), "Nothing yet.");
  assert.equal(s.spec.contentType, "text/markdown");
});
