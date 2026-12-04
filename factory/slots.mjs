// At most so many browser runs at once (the owner's choice, 2026-12-04: ten sessions at a time,
// but e2e two at a time). Every run that starts Chromium takes a slot first: `factory browser`
// for a session (e2e, pictures) and the factory's own scenario runs. A slot is a file holding
// its owner's pid, made with O_EXCL so two runs never take the same one; a slot whose process
// has gone is free again. A run with no free slot waits, saying so once.

import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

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

// Who holds the slots now.
export function holders(dir, max) {
  const out = [];
  for (let i = 0; i < max; i++) {
    try {
      const h = JSON.parse(readFileSync(join(dir, `slot-${i}`), "utf8"));
      if (alive(h.pid)) out.push(h.label || `pid ${h.pid}`);
    } catch {
      // Free, or being written: not a holder.
    }
  }
  return out;
}

// Waits for a slot, polling every `every` ms; `say` is told once when it has to wait.
export function takeSlot(
  dir,
  max,
  { label = "", every = 5000, say = console.log } = {},
) {
  let said = false;
  for (;;) {
    const slot = trySlot(dir, max, { label });
    if (slot) return slot;
    if (!said) {
      say(
        `waiting for a browser slot (${max} at a time; running: ${holders(dir, max).join(", ")})`,
      );
      said = true;
    }
    sleep(every);
  }
}
