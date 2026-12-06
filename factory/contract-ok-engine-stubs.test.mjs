// contract-ok is refused while one of the item's scenario files bound for the engine's own tests
// (factory/….test.mjs) writes its own gh or orca program (issue #238): engine scenarios share the
// one fake (factory/test-fakes.mjs). Scenarios with other targets aren't read.
import assert from "node:assert/strict";
import { test } from "node:test";
import { itemAt } from "./test-helpers.mjs";

// A scenario with its own stub, built from parts so this file isn't one.
const SHEBANG = "#" + "!";
const OWN_STUB = `import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
writeFileSync(join(process.env.BIN ?? ".", "${"g" + "h"}"), "${SHEBANG}/bin/sh\\necho []\\n");
test("i1's agreed example", () => {});
`;
const FAKES = `import { test } from "node:test";
import { fakeTools } from "./test-fakes.mjs";
test("i1's agreed example", () => fakeTools("."));
`;
const ok = (p) =>
  p.run(
    p.work,
    "event",
    p.id,
    "contract-ok",
    "--kind",
    "routine",
    "--size",
    "normal",
  );
const launched = (p) =>
  p.fakes.calls().filter((c) => c.tool === "orca" && c.args[1] === "launch")
    .length;

test("an engine scenario that writes its own gh program is refused, naming it and test-fakes.mjs", () => {
  const p = itemAt("contract", {
    files: {
      "factory/factory-i1.test.mjs": FAKES,
      "factory/factory-i1-cli.test.mjs": OWN_STUB,
    },
  });
  const before = p.state();
  const r = ok(p);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /factory\/factory-i1-cli\.test\.mjs/);
  assert.match(r.stderr, /factory\/test-fakes\.mjs/);
  assert.doesNotMatch(r.stderr, /factory\/factory-i1\.test\.mjs/);
  assert.deepEqual(p.state(), before);
  assert.equal(launched(p), 0);
});

test("an engine scenario on the fakes goes through", () => {
  const p = itemAt("contract", {
    files: { "factory/factory-i1.test.mjs": FAKES },
  });
  const r = ok(p);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "build");
});

test("scenarios with no engine test aren't read: a stub elsewhere goes through as before", () => {
  const p = itemAt("contract", {
    files: { "tests/factory-i1.test.mjs": OWN_STUB },
  });
  const r = ok(p);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "build");
  assert.equal(launched(p), 1);
});
