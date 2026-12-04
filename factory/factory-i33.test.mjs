// Item i33: kim's config names its screen checks (screens.checks), so the factory runs them on a
// walkthrough and only a factory item may change them.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { decide } from "./guard.mjs";
import { loadProject } from "./project.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const CHECKS = [
  "e2e/factory-scene.ts",
  "e2e/factory-checks.ts",
  "e2e/machinery-text.ts",
];

test("kim's config names its screen checks, and they are in the repo", async () => {
  const p = await loadProject(root);
  const checks = p.screens.checks;
  assert.ok(checks, "screens.checks is set in .factory/config.mjs");
  assert.ok(checks.note.length > 0, "screens.checks.note says what they are");
  for (const f of CHECKS) {
    assert.match(f, checks.files, `${f} is one of the screen checks`);
    assert.ok(existsSync(join(root, f)), `${f} exists`);
  }
  for (const f of [
    "e2e/interview.spec.ts",
    "e2e/helpers.ts",
    "src/web/factory/Gate.tsx",
  ])
    assert.doesNotMatch(f, checks.files, `${f} is not a screen check`);
});

test("a builder of an ordinary item can't change kim's screen checks; a factory item can", async () => {
  const p = await loadProject(root);
  const rules = { checks: p.screens.checks, tests: p.guard.tests };
  const state = (kind) => ({
    items: { x: { id: "x", kind, station: "build", worktree: "/w/x" } },
  });
  const edit = {
    tool_name: "Edit",
    cwd: "/w/x",
    tool_input: { file_path: "/w/x/e2e/factory-checks.ts" },
  };
  const write = {
    tool_name: "Bash",
    cwd: "/w/x",
    tool_input: { command: "echo '' > e2e/machinery-text.ts" },
  };
  for (const kind of ["change", "bug"]) {
    assert.match(
      decide(edit, state(kind), "/nowhere", rules) ?? "",
      /factory item/,
    );
    assert.match(
      decide(write, state(kind), "/nowhere", rules) ?? "",
      /factory item/,
    );
  }
  assert.equal(decide(edit, state("factory"), "/nowhere", rules), null);
  // Reading them, and editing an ordinary journey, are fine.
  const read = {
    tool_name: "Bash",
    cwd: "/w/x",
    tool_input: { command: "cat e2e/factory-scene.ts" },
  };
  assert.equal(decide(read, state("change"), "/nowhere", rules), null);
  const journey = {
    tool_name: "Edit",
    cwd: "/w/x",
    tool_input: { file_path: "/w/x/e2e/interview.spec.ts" },
  };
  assert.equal(decide(journey, state("change"), "/nowhere", rules), null);
});
