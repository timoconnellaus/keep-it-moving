import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { holders, trySlot } from "./slots.mjs";

test("at most max at once; a released or dead holder's slot is free again", () => {
  const dir = mkdtempSync(join(tmpdir(), "slots-"));
  const a = trySlot(dir, 2, { label: "i1" });
  const b = trySlot(dir, 2, { label: "i2" });
  assert.deepEqual([a.index, b.index], [0, 1]);
  assert.equal(trySlot(dir, 2), null);
  assert.deepEqual(holders(dir, 2), ["i1", "i2"]);
  a.release();
  assert.equal(trySlot(dir, 2, { label: "i3" }).index, 0);
  // A holder whose process has gone (pid 2^22 + 1 is beyond macOS's and Linux's default range).
  writeFileSync(
    join(dir, "slot-1"),
    JSON.stringify({ pid: 4194305, label: "gone" }),
  );
  assert.equal(trySlot(dir, 2, { label: "i4" }).index, 1);
});
