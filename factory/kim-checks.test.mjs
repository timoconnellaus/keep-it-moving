import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decide } from "./guard.mjs";
import { loadProject } from "./project.mjs";

// kim's own screen checks (.factory/config.mjs, screens.checks): the scene helper and checks in
// kim's e2e, which only a factory item may change.
const ROOT = join(import.meta.dirname, "..");
const FILES = [
  "e2e/factory-checks.ts",
  "e2e/factory-scene.ts",
  "e2e/machinery-text.ts",
  "e2e/factory-known.json",
];

test("kim's config names its screen checks", async () => {
  const { screens } = await loadProject(ROOT);
  assert.ok(screens.checks, "kim has screen checks");
  for (const f of FILES) {
    assert.ok(existsSync(join(ROOT, f)), `${f} is in the repo`);
    assert.match(f, screens.checks.files, `${f} is a screen check`);
    assert.ok(screens.checks.note.includes(f.split("/").pop()), f);
  }
  for (const f of [
    "e2e/factory.spec.ts",
    "e2e/helpers.ts",
    "tests/machinery-text.test.ts",
    "src/web/styles.css",
  ])
    assert.doesNotMatch(f, screens.checks.files, `${f} isn't a screen check`);
  assert.deepEqual(screens.widths, { desktop: 1280, phone: 390 });
});

test("only a factory item changes kim's screen checks", async () => {
  const { screens, guard } = await loadProject(ROOT);
  const rules = { checks: screens.checks, tests: guard.tests };
  const state = (kind, station = "build") => ({
    items: { x: { id: "x", kind, station, worktree: "/w/x" } },
  });
  for (const f of FILES) {
    const edit = {
      tool_name: "Edit",
      cwd: "/w/x",
      tool_input: { file_path: `/w/x/${f}` },
    };
    assert.match(
      decide(edit, state("issue"), "/nowhere", rules),
      /change only in a factory item/,
      f,
    );
    assert.equal(decide(edit, state("factory"), "/nowhere", rules), null, f);
  }
  const sh = (command) => ({
    tool_name: "Bash",
    cwd: "/w/x",
    tool_input: { command },
  });
  assert.match(
    decide(
      sh("echo '[]' > e2e/factory-known.json"),
      state("issue"),
      "/nowhere",
      rules,
    ),
    /factory item/,
  );
  assert.equal(
    decide(sh("cat e2e/factory-known.json"), state("issue"), "/nowhere", rules),
    null,
  );
  // A journey that uses the scene helper is the builder's to write.
  assert.equal(
    decide(
      {
        tool_name: "Write",
        cwd: "/w/x",
        tool_input: { file_path: "/w/x/e2e/factory.spec.ts" },
      },
      state("issue"),
      "/nowhere",
      rules,
    ),
    null,
  );
});
