import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mergeState } from "./store.mjs";

test("a save keeps what others changed since it loaded", () => {
  const base = { parallel: 2, items: { a: { s: 1 }, b: { s: 1 } } };
  const mine = {
    parallel: 2,
    items: { a: { s: 2 }, b: { s: 1 }, c: { s: 1 } },
  };
  const disk = {
    parallel: 10,
    items: { a: { s: 1 }, b: { s: 5 }, d: { s: 1 } },
  };
  assert.deepEqual(mergeState(base, mine, disk), {
    parallel: 10,
    items: { a: { s: 2 }, b: { s: 5 }, c: { s: 1 }, d: { s: 1 } },
  });
  // An item this process removed is removed; one it didn't touch stays as others left it.
  const removed = mergeState(base, { ...base, items: { b: { s: 1 } } }, disk);
  assert.deepEqual(Object.keys(removed.items).sort(), ["b", "d"]);
});

test("twenty processes saving at once lose nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "state-"));
  writeFileSync(
    join(dir, "state.json"),
    JSON.stringify({ version: 1, items: {} }),
  );
  const store = fileURLToPath(new URL("./store.mjs", import.meta.url));
  const script = `import { load, save } from ${JSON.stringify(store)};
    const s = load(); s.items[process.argv[1]] = { at: Date.now() };
    await new Promise((r) => setTimeout(r, Math.random() * 20)); save(s);`;
  await Promise.all(
    Array.from(
      { length: 20 },
      (_, i) =>
        new Promise((done, fail) =>
          spawn(
            process.execPath,
            ["--input-type=module", "-e", script, `i${i}`],
            {
              env: { ...process.env, FACTORY_SHARED: dir },
              stdio: "inherit",
            },
          ).on("exit", (code) =>
            code ? fail(new Error(`exit ${code}`)) : done(),
          ),
        ),
    ),
  );
  const items = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).items;
  assert.equal(Object.keys(items).length, 20);
});

test("within an item, only the fields this process changed are written", () => {
  const h1 = { event: "contract-ok" };
  const base = {
    items: { a: { station: "build", note: null, history: [h1] } },
  };
  // A stale copy that changed only the item's note; meanwhile the item moved on.
  const mine = { items: { a: { ...base.items.a, note: "stopping" } } };
  const h2 = { event: "built" };
  const disk = {
    items: {
      a: {
        station: "verify",
        note: null,
        waiting: null,
        history: [h1, h2],
      },
    },
  };
  assert.deepEqual(mergeState(base, mine, disk).items.a, {
    station: "verify",
    note: "stopping",
    waiting: null,
    history: [h1, h2],
  });
  // A field this process removed is removed; the others stay as on disk.
  const { note, ...without } = base.items.a;
  assert.equal(note, null);
  const removed = mergeState(base, { items: { a: without } }, disk).items.a;
  assert.equal("note" in removed, false);
  assert.equal(removed.station, "verify");
});

test("two writers that each added to an item's history keep both entries", () => {
  const h0 = { event: "start" };
  const base = { items: { a: { station: "contract", history: [h0] } } };
  const mine = {
    items: {
      a: {
        station: "contract",
        waiting: { reason: "spec defect: two" },
        history: [h0, { event: "blocked", detail: "two" }],
      },
    },
  };
  const disk = {
    items: {
      a: {
        station: "contract",
        waiting: { reason: "spec defect: one" },
        history: [h0, { event: "blocked", detail: "one" }],
      },
    },
  };
  const out = mergeState(base, mine, disk).items.a;
  assert.deepEqual(
    out.history.map((h) => h.detail ?? h.event),
    ["start", "one", "two"],
  );
  assert.equal(out.waiting.reason, "spec defect: two");
  // Saved again, nothing is added twice.
  assert.equal(mergeState(base, mine, out).history.length, 3);
});

test("a history this process rewrote, not only added to, is written as it is", () => {
  const base = { items: { a: { history: [{ n: 1 }, { n: 2 }] } } };
  const mine = { items: { a: { history: [{ n: 1 }, { n: 2, last: true }] } } };
  const disk = { items: { a: { history: [{ n: 1 }, { n: 2 }, { n: 3 }] } } };
  assert.deepEqual(
    mergeState(base, mine, disk).items.a.history,
    mine.items.a.history,
  );
});

test("an update runs on the state as it is in the file, under the lock, and a later save keeps it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "state-"));
  writeFileSync(
    join(dir, "state.json"),
    JSON.stringify({ version: 1, items: { a: { station: "build", n: 0 } } }),
  );
  const store = fileURLToPath(new URL("./store.mjs", import.meta.url));
  // Ten processes, each loading first, then counting on the item under the lock; each then saves
  // its stale copy with its own field changed.
  const script = `import { load, save, update } from ${JSON.stringify(store)};
    const s = load();
    await new Promise((r) => setTimeout(r, 50));
    update((d) => { d.items.a.n += 1; });
    s.items.a = { ...s.items.a, ["by" + process.argv[1]]: true };
    save(s);`;
  await Promise.all(
    Array.from(
      { length: 10 },
      (_, i) =>
        new Promise((done, fail) =>
          spawn(process.execPath, ["--input-type=module", "-e", script, i], {
            env: { ...process.env, FACTORY_SHARED: dir },
            stdio: "inherit",
          }).on("exit", (code) =>
            code ? fail(new Error(`exit ${code}`)) : done(),
          ),
        ),
    ),
  );
  const a = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).items.a;
  assert.equal(a.n, 10);
  assert.equal(a.station, "build");
  for (let i = 0; i < 10; i++) assert.equal(a[`by${i}`], true);
});
