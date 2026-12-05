// Issue #215: a check before built may name a machine pool (`{ run, slot: "heavy" }`). It takes a
// slot in that pool before it runs, waits (saying so once) when none is free, and frees it when
// it ends, passing, failing or throwing. A check with no slot runs at once, as before.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { runChecks } from "./checks.mjs";
import { holders, trySlot } from "./slots.mjs";
import { poolDir, setPoolSize } from "./store.mjs";

const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const home = "/Users/x/.my-app-factory";
const engine = process.env.FACTORY_ENGINE_HOME;
before(() => {
  process.env.FACTORY_ENGINE_HOME = tmp("checks-slots-engine");
  setPoolSize("heavy", 1);
});
after(() => {
  if (engine === undefined) delete process.env.FACTORY_ENGINE_HOME;
  else process.env.FACTORY_ENGINE_HOME = engine;
});

// The heavy pool's one slot, held by another run: a process that lives for `seconds`. It is the
// shell's background child, so once the shell has exited the system reaps it, and its slot is
// free when it ends (a child of this process would linger unreaped while the wait blocks it).
function holdHeavy(seconds, label = "another item's npm test") {
  const pid = Number(
    execFileSync(
      "/bin/sh",
      ["-c", `sleep ${seconds} >/dev/null 2>&1 & echo $!`],
      { encoding: "utf8" },
    ).trim(),
  );
  mkdirSync(poolDir("heavy"), { recursive: true });
  writeFileSync(
    join(poolDir("heavy"), "slot-0"),
    JSON.stringify({ pid, label }),
  );
  return pid;
}

const heavyFree = () => {
  const slot = trySlot(poolDir("heavy"), 1);
  slot?.release();
  return !!slot;
};

test("a check with a slot waits while its pool is full, says so once, and runs when the slot is freed", () => {
  holdHeavy(1.5);
  const said = [];
  const ran = [];
  const spawn = (_command, args) => {
    ran.push({ run: args.at(-1), holders: holders(poolDir("heavy")) });
    return { status: 0, stdout: "", stderr: "" };
  };
  const started = Date.now();
  const failed = runChecks(
    [{ run: "npm run lint" }, { run: "npm test", slot: "heavy" }],
    {
      cwd: "/w",
      home,
      spawn,
      changed: null,
      say: (l) => said.push(l),
      label: "my-app i7",
    },
  );
  assert.equal(failed, null);
  assert.ok(Date.now() - started >= 1000, "it waited for the slot");
  assert.equal(
    said.filter((l) => /waiting for a heavy slot/.test(l)).length,
    1,
  );
  assert.match(said[0], /another item's npm test/);
  // The unslotted check ran at once; npm test ran holding the heavy slot.
  assert.deepEqual(
    ran.map((r) => r.run),
    ["npm run lint", "npm test"],
  );
  assert.deepEqual(ran[1].holders, ["my-app i7: npm test"]);
  assert.ok(heavyFree(), "the slot is free once the check ends");
});

test("a check that fails, or can't start, frees its slot for the next run", () => {
  const fail = () => ({ status: 1, stdout: "", stderr: "1 failed\n" });
  const failed = runChecks([{ run: "npm test", slot: "heavy" }], {
    cwd: "/w",
    home,
    spawn: fail,
    changed: null,
    say: () => {},
  });
  assert.equal(failed.check.run, "npm test");
  assert.ok(heavyFree(), "free after a failure");
  const throws = () => {
    throw new Error("spawn exploded");
  };
  assert.throws(
    () =>
      runChecks([{ run: "npm test", slot: "heavy" }], {
        cwd: "/w",
        home,
        spawn: throws,
        changed: null,
        say: () => {},
      }),
    /spawn exploded/,
  );
  assert.ok(heavyFree(), "free after a throw");
});

test("a check with no slot runs at once, even while the pool is full", () => {
  const pid = holdHeavy(30);
  try {
    const said = [];
    const failed = runChecks([{ run: "npm run typecheck" }], {
      cwd: "/w",
      home,
      spawn: () => ({ status: 0 }),
      changed: null,
      say: (l) => said.push(l),
    });
    assert.equal(failed, null);
    assert.deepEqual(said, []);
  } finally {
    process.kill(pid);
  }
});
