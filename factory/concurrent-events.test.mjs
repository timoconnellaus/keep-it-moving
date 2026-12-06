// Two `factory event` processes on one item at once (i185): each event is applied, under the
// state's lock, to the item as it is in the file then, so both land.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { itemAt } from "./test-helpers.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");

// A git that takes 300 ms, first on the PATH: an event sent from the item's workspace reads its
// HEAD after loading the state, so two events sent 10 ms apart both load before either writes.
const slow = mkdtempSync(join(tmpdir(), "slow-git-"));
const realGit = execFileSync("sh", ["-c", "command -v git"], {
  encoding: "utf8",
}).trim();
writeFileSync(
  join(slow, "git"),
  `#!/bin/sh\nsleep 0.3\nexec ${realGit} "$@"\n`,
  { mode: 0o755 },
);

// The factory command as the test helpers run it, but not waiting for it to finish.
function start(p, args, { cwd = p.root, path = process.env.PATH } = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  Object.assign(env, {
    FACTORY_PROJECT: p.root,
    FACTORY_ENGINE_HOME: join(p.dir, "engine"),
    FACTORY_NO_RETRO: "1",
    FACTORY_NO_PROOF: "1",
    PATH: path,
  });
  return new Promise((done) => {
    const child = spawn(process.execPath, [FACTORY, ...args], {
      cwd,
      env,
    });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("exit", (code) => done({ code, err }));
  });
}

const blocked = (p, detail) =>
  start(
    p,
    [
      "event",
      p.id,
      "blocked",
      "--class",
      "spec",
      "--summary",
      "The spec says two things.",
      "--prevent",
      "a clearer spec",
      "--detail",
      detail,
      "--no-launch",
    ],
    { cwd: p.work, path: `${slow}:${process.env.PATH}` },
  );

test("two holds sent on one item 10 ms apart both land in its history, each with its detail", async () => {
  const p = itemAt("contract", { item: { pr: null } });
  const first = blocked(p, "the first finding");
  await new Promise((r) => setTimeout(r, 10));
  const second = blocked(p, "the second finding");
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.code, 0, a.err);
  assert.equal(b.code, 0, b.err);
  const details = p
    .state()
    .history.filter((h) => h.event === "blocked")
    .map((h) => h.detail)
    .sort();
  assert.deepEqual(details, ["the first finding", "the second finding"]);
  assert.equal(p.state().station, "contract");
  assert.equal(p.state().waiting.class, "spec");
});

test("a stale copy that changes one field of an item doesn't move it back", async () => {
  const p = itemAt("contract", { item: { pr: null } });
  const { load, save, useProject } = await import("./store.mjs");
  useProject({ state: join(p.dir, "state"), home: join(p.dir, "hidden") });
  const stale = load();
  const r = await start(p, [
    "event",
    p.id,
    "contract-ok",
    "--kind",
    "routine",
    "--size",
    "normal",
    "--no-launch",
  ]);
  assert.equal(r.code, 0, r.err);
  const moved = p.state();
  assert.equal(moved.station, "build");
  stale.items[p.id] = { ...stale.items[p.id], note: "the session stopped" };
  save(stale);
  const now = p.state();
  assert.equal(now.station, "build");
  assert.equal(now.note, "the session stopped");
  assert.deepEqual(now.history, moved.history);
});
