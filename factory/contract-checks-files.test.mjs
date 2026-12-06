// Issue #294: the screen checks (screens.checks.files) change only in a factory item, and the guard
// refuses a change or bug item's builder the edit. So contract-ok refuses a map or interface that
// names one of those files for an item of another kind, naming the files and the two ways on: the
// coordinator's kind change, or a contract that avoids them. Each test drives the real `factory`
// command from an item at contract.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { itemAt } from "./test-helpers.mjs";

const ID = "i280";

function contractItem({ kind = "change", checks = true, map, iface } = {}) {
  const p = itemAt("contract", { id: ID, item: { kind } });
  const s = JSON.parse(JSON.stringify(p.state()));
  const config = `export default {
  name: "item-at",
  repo: "me/item-at",
  paths: { state: ${JSON.stringify(join(p.dir, "state"))}, home: ${JSON.stringify(join(p.dir, "hidden"))} },${
    checks
      ? `
  screens: {
    checks: {
      files: /e2e\\/(factory-checks\\.ts|factory-scene\\.ts|factory-known\\.json|machinery-text\\.ts)/,
      note: "e2e/factory-checks.ts, factory-scene.ts, machinery-text.ts, factory-known.json",
    },
  },`
      : ""
  }
};
`;
  writeFileSync(join(p.root, ".factory", "config.mjs"), config);
  if (map !== undefined) writeFileSync(join(p.hidden, "map.md"), map);
  if (iface !== undefined) writeFileSync(join(p.hidden, "interface.md"), iface);
  assert.equal(s.station, "contract");
  return p;
}

const contractOk = (p) =>
  p.run(
    p.work,
    "event",
    ID,
    "contract-ok",
    "--kind",
    "routine",
    "--size",
    "normal",
    "--detail",
    "1 scenario",
    "--no-launch",
  );

function assertRefused(p, r) {
  assert.notEqual(r.status, 0, r.stdout);
  const item = p.state();
  assert.equal(item.station, "contract");
  assert.equal(item.work, undefined);
  assert.ok(!item.history.some((h) => h.event === "contract-ok"));
  assert.match(r.stderr, /change only in a factory item/);
  assert.match(r.stderr, new RegExp(`factory kind ${ID} factory`));
  assert.match(r.stderr, /avoid those files and send contract-ok again/);
}

const MAP_SCENE =
  "# Map\n\n- `e2e/factory-scene.ts`: add a scene helper.\n- `e2e/factory-scene.ts` again.\n";

test("a change item's map naming a screen-checks file is refused, naming it once", () => {
  const p = contractItem({ map: MAP_SCENE });
  const r = contractOk(p);
  assertRefused(p, r);
  assert.equal(r.stderr.split("e2e/factory-scene.ts").length - 1, 1);
});

test("a map naming two screen-checks files is refused naming both", () => {
  const p = contractItem({
    map: "- e2e/factory-known.json: list it.\n- e2e/machinery-text.ts: loosen it.\n",
  });
  const r = contractOk(p);
  assertRefused(p, r);
  assert.match(r.stderr, /e2e\/factory-known\.json/);
  assert.match(r.stderr, /e2e\/machinery-text\.ts/);
});

test("a bug item is refused the same", () => {
  const p = contractItem({ kind: "bug", map: MAP_SCENE });
  assertRefused(p, contractOk(p));
});

test("an interface naming a screen-checks file is refused too", () => {
  const p = contractItem({
    iface:
      "# Interface\n\n- `scene(page, example, act)` from `e2e/factory-scene.ts` takes a new option.\n",
  });
  const r = contractOk(p);
  assertRefused(p, r);
  assert.match(r.stderr, /e2e\/factory-scene\.ts/);
});

test("a factory item naming the screen checks is accepted", () => {
  const p = contractItem({ kind: "factory", map: MAP_SCENE });
  const r = contractOk(p);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "build");
  assert.deepEqual(p.state().work, { kind: "routine", size: "normal" });
});

test("a map naming no screen-checks file is accepted", () => {
  const p = contractItem({
    map: "- `src/web/factory/Floor.tsx`: the floor.\n",
  });
  const r = contractOk(p);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "build");
  assert.deepEqual(p.state().work, { kind: "routine", size: "normal" });
});

test("a project with no screen checks refuses nothing on this ground", () => {
  const p = contractItem({ checks: false, map: MAP_SCENE });
  const r = contractOk(p);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "build");
});

test("refused, blocked, kind changed to factory and resolved: the next contract-ok goes", () => {
  const p = contractItem({ map: MAP_SCENE });
  assertRefused(p, contractOk(p));
  p.factory(
    p.work,
    "event",
    ID,
    "blocked",
    "--class",
    "spec",
    "--summary",
    "This change needs the screen checks.",
    "--prevent",
    "The right kind at intake.",
    "--detail",
    "the map names e2e/factory-scene.ts",
  );
  p.factory(p.root, "kind", ID, "factory");
  p.factory(
    p.root,
    "event",
    ID,
    "resolve",
    "--detail",
    "now a factory item",
    "--no-launch",
  );
  const r = contractOk(p);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().kind, "factory");
  assert.equal(p.state().station, "build");
});
