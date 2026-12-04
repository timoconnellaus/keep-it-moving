import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cutSummary, goalOf, toSnapshot } from "./kim.mjs";

const step = (id, state, text) => ({ id, state, text, needs: [] });

function checkout(files) {
  const root = mkdtempSync(join(tmpdir(), "kim-stage-"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

const spec91 = [
  "# 91: The product as a whole composition",
  "",
  "## Goal",
  "",
  "A business sees a product as everything it is made of.",
  "",
  "Change a part and the price follows.",
  "",
  "### Detail under the goal",
  "",
  "Still the goal.",
  "",
  "## Why now",
  "",
  "Stage 89 prices a job.",
  "",
  "## Goal",
  "",
  "A second goal, never read.",
].join("\n");

const plan = () => ({
  stages: [
    {
      stage: 91,
      name: "The product as a whole composition",
      file: "docs/stages/91-product.md",
      built: 1,
      total: 3,
      steps: [
        step(1, "built", "A product lists its parts."),
        step(2, "not built", "Each part has a cost."),
        step(3, "not built", "A tree."),
      ],
    },
    {
      stage: 9,
      name: "Record pages",
      file: "docs/stages/9-records.md",
      built: 1,
      total: 1,
      steps: [step(1, "built", "Every record has a page.")],
    },
    {
      stage: 85,
      name: "Suppliers",
      file: "docs/stages/85-suppliers.md",
      summary: "Suppliers in one place, as the config says.",
      built: 2,
      total: 2,
      steps: [step(1, "built", "A."), step(2, "built", "B.")],
    },
    {
      stage: 70,
      name: "Bringing records in",
      file: "docs/stages/70-import.md",
      built: 0,
      total: 1,
      steps: [step(1, "not built", "Customers come in.")],
    },
  ],
  ranking: [91],
  pulls: {},
});

const item = (id, stage, stepId, station, history = []) => ({
  id,
  kind: "step",
  title: id,
  station,
  source: { stage, step: stepId },
  history,
});

test("each stage carries its summary from the spec's Goal, its spec file and its GitHub address", () => {
  const root = checkout({
    "docs/stages/91-product.md": spec91,
    "docs/stages/9-records.md":
      "# 9: Record pages\n\n## Why now\n\nLists came first.\n",
    "docs/stages/85-suppliers.md": "# 85\n\n## Goal\n\nFrom the spec.\n",
    "docs/stages/70-import.md": `# 70\n\n## Goal\n\nBig.\n\n## Rest\n\n${"x".repeat(1024 * 1024)}`,
  });
  const snap = toSnapshot(
    { items: {} },
    { plan: plan(), repo: "o/r", mainBranch: "trunk", root },
  );
  const by = Object.fromEntries(snap.stages.map((s) => [s.id, s]));
  assert.equal(
    by[91].summary,
    "A business sees a product as everything it is made of.\n\nChange a part and the price follows.\n\n### Detail under the goal\n\nStill the goal.",
  );
  assert.deepEqual(by[91].spec, {
    file: join(root, "docs/stages/91-product.md"),
    contentType: "text/markdown",
  });
  assert.equal(
    by[91].url,
    "https://github.com/o/r/blob/trunk/docs/stages/91-product.md",
  );
  // No Goal: no summary. The config's summary wins over the spec's.
  assert.equal(by[9].summary, null);
  assert.equal(by[85].summary, "Suppliers in one place, as the config says.");
  // Over 1 MB: no spec to upload, but still its summary and address.
  assert.equal(by[70].spec, null);
  assert.equal(by[70].summary, "Big.");
  assert.match(by[70].url, /70-import\.md$/);
});

test("a stage whose spec can't be read has no summary or spec; no repo, no address", () => {
  const snap = toSnapshot(
    { items: {} },
    { plan: plan(), root: "/nowhere-at-all" },
  );
  const s91 = snap.stages.find((s) => s.id === "91");
  assert.equal(s91.summary, null);
  assert.equal(s91.spec, null);
  assert.equal(s91.url, null);
});

test("finished stages follow the unfinished ones, highest first, as finished", () => {
  const snap = toSnapshot({ items: {} }, { plan: plan(), root: "/x" });
  assert.deepEqual(
    snap.stages.map((s) => [s.id, s.state]),
    [
      ["91", "in-progress"],
      ["70", "not-started"],
      ["85", "finished"],
      ["9", "finished"],
    ],
  );
  assert.ok(
    snap.stages
      .find((s) => s.id === "85")
      .steps.every((st) => st.state === "built"),
  );
});

test("at most 200 stages, finished ones included", () => {
  const stages = Array.from({ length: 250 }, (_, n) => ({
    stage: n + 1,
    name: `S${n + 1}`,
    built: n % 2 ? 1 : 0,
    total: 1,
    steps: [step(1, n % 2 ? "built" : "not built", "A.")],
  }));
  const snap = toSnapshot(
    { items: {} },
    { plan: { stages, ranking: [], pulls: {} } },
  );
  assert.equal(snap.stages.length, 200);
  assert.equal(snap.stages[124].state, "not-started");
  assert.equal(snap.stages[125].state, "finished");
  assert.equal(snap.stages[125].id, "250");
});

test("a step links to its open item; else the done one that finished last; never a dropped one", () => {
  const merged = (at) => [{ event: "merged", at }];
  const items = {
    "s91-1-old": item(
      "s91-1-old",
      91,
      1,
      "done",
      merged("2026-11-01T00:00:00Z"),
    ),
    "s91-1": item("s91-1", 91, 1, "done", merged("2026-11-20T00:00:00Z")),
    "s91-1-gone": item("s91-1-gone", 91, 1, "dropped", [
      { event: "drop", at: "2026-12-01T00:00:00Z" },
    ]),
    "s91-2-done": item(
      "s91-2-done",
      91,
      2,
      "done",
      merged("2026-11-20T00:00:00Z"),
    ),
    "s91-2": item("s91-2", 91, 2, "verify"),
    "s91-3": item("s91-3", 91, 3, "dropped"),
  };
  const snap = toSnapshot({ items }, { plan: plan(), root: "/x" });
  const s91 = snap.stages.find((s) => s.id === "91");
  assert.deepEqual(
    s91.steps.map((s) => [s.id, s.item]),
    [
      ["1", "s91-1"],
      ["2", "s91-2"],
      ["3", null],
    ],
  );
});

test("a long summary is cut at the last paragraph break before 2,000 characters", () => {
  const para = "w".repeat(900);
  const long = [para, para, para].join("\n\n");
  const cut = cutSummary(long);
  assert.equal(cut, `${para}\n\n${para}…`);
  assert.ok(cut.length <= 2000);
  const one = cutSummary("y".repeat(5000));
  assert.equal(one.length, 2000);
  assert.ok(one.endsWith("…"));
  assert.equal(cutSummary("short"), "short");
  assert.equal(cutSummary("  "), null);
  assert.equal(goalOf("## Goal\n\n## Next\n"), null);
});
