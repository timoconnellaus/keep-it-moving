// The machine's commands: run (and browser, its old name) in a pool's slot, slots, browsers,
// sessions.

import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { browserCommand } from "./browser.mjs";
import { commands, P, rest } from "./context.mjs";
import { changePoolSize, changeSessions } from "./changes.mjs";
import { pushKim } from "./floor.mjs";
import { machineNow, poolLine } from "./line.mjs";
import { TransitionError } from "./machine.mjs";
import { poolStatus, takePoolSlot } from "./slots.mjs";
import {
  home,
  itemAt,
  load,
  POOL_NAME,
  poolNames,
  poolSize,
  sessionsCap,
  shared,
} from "./store.mjs";
import { recordAtStation } from "./times.mjs";

export const slotCommands = {
  // A command the project's config names (`run`, browser.mjs), for a session: the factory runs it
  // in the caller's workspace, outside the session's sandbox but inside its own, which hides the
  // factory's home just as the session's does. One with a `slot` first waits for a free slot in
  // that pool, machine-wide (slots.mjs), so three heavy test runs, say, run at once and the
  // fourth waits. `factory browser` is its old name.
  run(_f, verb = "run") {
    const item = itemAt(load(), process.cwd());
    if (!item)
      throw new TransitionError(`factory ${verb} runs in an item's workspace`);
    const run = browserCommand(rest, { home: home(), commands: P.run, verb });
    const label = `${P.name} ${item.id} ${run.name}`;
    // The floor shows who runs and who waits (best effort: a run never waits on kim).
    const show = () => {
      try {
        pushKim(load());
      } catch {
        // pushKim logs its own failures.
      }
    };
    const started = new Date().toISOString();
    const slot = run.slot
      ? takePoolSlot(run.slot, { label, state: load(), waiting: show })
      : null;
    if (slot?.waited) show();
    // The item's time (times.mjs): the wait for the slot, then the run as working time.
    if (slot?.waited)
      recordAtStation(shared(), item.id, "slot", slot.waitedFrom, slot.at, {
        pool: run.slot,
        run: run.name,
      });
    const working = slot?.at ?? started;
    console.log(
      `running ${run.show}${slot ? ` in ${run.slot} slot ${slot.index + 1}` : ""} (the factory's home stays hidden)`,
    );
    try {
      const r = spawnSync(run.command, run.args, {
        cwd: item.worktree,
        stdio: "inherit",
        env: {
          ...process.env,
          ...run.env,
          // Each browser slot has its own e2e port (the project's `ports`), so two runs never
          // meet on one dev server.
          ...(slot && run.slot === "browser" && P.ports
            ? { [P.ports.env]: String(P.ports.browser + slot.index) }
            : {}),
          PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
        },
      });
      process.exitCode = r.status ?? 1;
    } finally {
      slot?.release();
      recordAtStation(
        shared(),
        item.id,
        "working",
        working,
        new Date().toISOString(),
        { run: run.name },
      );
    }
  },

  browser(f) {
    commands.run(f, "browser");
  },

  // The machine's slot pools (slots.mjs), for every project: `factory slots heavy 3` sets one.
  // With nothing, every pool now. A pool with no number is refused, changing nothing.
  slots(f) {
    const [pool, count] = f._;
    if (pool === undefined) {
      for (const p of poolStatus(load())) console.log(poolLine(p));
      return;
    }
    if (!POOL_NAME.test(pool))
      throw new Error(
        `factory slots <pool> <n>: a pool's name is lower case letters, digits and - (got ${pool}; pools: ${poolNames().join(", ")})`,
      );
    if (count === undefined)
      throw new Error(
        `factory slots <pool> <n>: give ${pool} a number, at least 1 (factory slots ${pool} 3); factory slots alone shows every pool`,
      );
    const n = Number(count);
    if (!/^\d+$/.test(String(count)) || !Number.isInteger(n) || n < 1)
      throw new Error(
        `factory slots ${pool} <n>: n is a whole number, at least 1 (got ${count})`,
      );
    if (f._.length > 2)
      throw new Error("factory slots <pool> <n>: one pool and one number");
    changePoolSize(pool, n, load());
    const shown = poolStatus(load()).find((p) => p.name === pool) ?? {
      name: pool,
      size: poolSize(pool),
      running: 0,
      waiting: 0,
    };
    console.log(poolLine(shown));
  },

  // `factory browsers <n>` is `factory slots browser <n>`.
  browsers(f) {
    const [count] = f._;
    const n = Number(count);
    if (!/^\d+$/.test(String(count ?? "")) || n < 1)
      throw new Error(
        "factory browsers <n>, n at least 1 (it is factory slots browser <n>)",
      );
    changePoolSize("browser", n, load());
    console.log(
      `browser runs ${n} at a time on this machine; ${load().parallel} items at a time`,
    );
  },

  // How many items every project on the machine works at once, together: `factory sessions 20`.
  // Each project's `parallel` still applies under it.
  sessions(f) {
    const [count] = f._;
    if (count !== undefined) {
      const n = Number(count);
      if (!/^\d+$/.test(String(count)) || n < 1 || f._.length > 1)
        throw new Error(
          `factory sessions <n>: n is a whole number, at least 1 (got ${f._.join(" ")})`,
        );
      changeSessions(n);
    }
    const m = machineNow(load());
    console.log(
      `sessions: ${m.busy} of ${sessionsCap()} on this machine (${
        Object.entries(m.byProject)
          .map(([name, n]) => `${name} ${n}`)
          .join(", ") || "no projects"
      })`,
    );
  },
};
