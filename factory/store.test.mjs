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
