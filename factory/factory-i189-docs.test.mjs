// Factory item i189 (issue #189), example 7: every place that shows a session how to report with
// --detail (the engine's README, the station digests, the prompts, the project's role briefs) also
// shows --detail-file, for Markdown with backticks.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const files = [
  "factory/README.md",
  "factory/prompts.mjs",
  ...readdirSync(join(ROOT, "factory/digests"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => `factory/digests/${f}`),
  ...readdirSync(join(ROOT, ".factory/roles"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => `.factory/roles/${f}`),
];

test("example 7: each place that shows --detail also shows --detail-file", () => {
  const missing = files.filter((f) => {
    const text = readFileSync(join(ROOT, f), "utf8");
    return /--detail(?![-\w])/.test(text) && !text.includes("--detail-file");
  });
  assert.deepEqual(missing, [], "these show --detail but not --detail-file");
});

test("example 7: the engine's README says --detail-file is for Markdown with backticks", () => {
  const readme = readFileSync(join(ROOT, "factory/README.md"), "utf8");
  assert.ok(readme.includes("--detail-file"), "the README never names it");
  const near = readme
    .split(/\n\s*\n/)
    .filter((para) => para.includes("--detail-file"));
  assert.ok(
    near.some((para) => /backtick/i.test(para)),
    "no paragraph naming --detail-file says it is for text with backticks",
  );
});
