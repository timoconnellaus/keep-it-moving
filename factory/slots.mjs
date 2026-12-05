// The machine's slot pools (README.md, "Slots"): at most so many runs of a kind at once, for
// every project on the machine (the owner's choice, 2026-12-04: twenty sessions at a time, but
// Chromium two at a time and heavy tests three). Each pool is a folder in the engine's home
// (store.mjs, poolDir). A slot is a file holding its owner's pid, made with O_EXCL so two runs never
// take the same one; a slot whose process has gone is free again. A run with no free slot waits,
// saying so once, and leaves a `waiting-<pid>` file so the floor can count who waits.

import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { poolDir, poolNames, poolSize } from "./store.mjs";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

const sleep = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Takes a free slot in `dir`, or returns null when all `max` are held by live processes.
export function trySlot(dir, max, { pid = process.pid, label = "" } = {}) {
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < max; i++) {
    const file = join(dir, `slot-${i}`);
    try {
      const fd = openSync(file, "wx");
      writeFileSync(fd, JSON.stringify({ pid, label }));
      closeSync(fd);
      return { index: i, release: () => rmSync(file, { force: true }) };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let held;
      try {
        held = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        continue; // being written now
      }
      if (!alive(held.pid)) {
        rmSync(file, { force: true });
        i--; // try it again
      }
    }
  }
  return null;
}

// Who holds the slots now. A slot past `max` (the pool was made smaller while it ran) still counts
// while its process lives.
export function holders(dir) {
  const out = [];
  let files = [];
  try {
    files = readdirSync(dir).filter((f) => /^slot-\d+$/.test(f));
  } catch {
    return out;
  }
  const index = (f) => Number(f.slice(5));
  for (const f of files.sort((a, b) => index(a) - index(b))) {
    try {
      const h = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (alive(h.pid)) out.push(h.label || `pid ${h.pid}`);
    } catch {
      // Free, or being written: not a holder.
    }
  }
  return out;
}

// Who waits for a slot now: the live processes' `waiting-<pid>` files (a dead one's is removed).
export function waiters(dir) {
  const out = [];
  let files = [];
  try {
    files = readdirSync(dir).filter((f) => /^waiting-\d+$/.test(f));
  } catch {
    return out;
  }
  for (const f of files.sort()) {
    try {
      const w = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (alive(w.pid)) out.push(w.label || `pid ${w.pid}`);
      else rmSync(join(dir, f), { force: true });
    } catch {
      // Being written or gone: not counted.
    }
  }
  return out;
}

// Waits for a slot, polling every `every` ms; `say` is told once when it has to wait, and
// `waiting` (if given) when the run starts to wait. The slot says when it was asked for
// (`waitedFrom`) and taken (`at`), so the caller can record the wait (times.mjs).
export function takeSlot(
  dir,
  max,
  {
    label = "",
    pool = "browser",
    every = 1000,
    say = console.log,
    waiting = null,
  } = {},
) {
  const mark = join(dir, `waiting-${process.pid}`);
  const waitedFrom = new Date().toISOString();
  let said = false;
  try {
    for (;;) {
      const slot = trySlot(dir, max, { label });
      // `waitedFrom` and `at`: when it asked and when it got the slot, for a `slot` span.
      if (slot)
        return {
          ...slot,
          waited: said,
          waitedFrom,
          at: new Date().toISOString(),
        };
      if (!said) {
        writeFileSync(mark, JSON.stringify({ pid: process.pid, label }));
        say(
          `waiting for a ${pool} slot (${max} at a time on this machine; running: ${holders(dir, max).join(", ")})`,
        );
        said = true;
        waiting?.();
      }
      sleep(every);
    }
  } finally {
    if (said) rmSync(mark, { force: true });
  }
}

// Takes a slot in the machine's `pool`, at the pool's size now.
export const takePoolSlot = (pool, opts = {}) =>
  takeSlot(poolDir(pool), poolSize(pool, opts.state), { ...opts, pool });

// Every pool now, for the status line and kim's floor: its size, who runs, who waits.
export function poolStatus(state = null) {
  return poolNames().map((name) => {
    const size = poolSize(name, state);
    const dir = poolDir(name);
    return {
      name,
      size,
      running: holders(dir, size).length,
      waiting: waiters(dir).length,
    };
  });
}
