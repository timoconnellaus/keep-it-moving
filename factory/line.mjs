// The line: the open and deployable items, whether there is room for another, the per-item budget
// checked as items move, launching the sessions of items that moved, and an item's status lines.

import { overBudget } from "./budget.mjs";
import { factoriesOf, factoryOf, parallelOf, workingIn } from "./factories.mjs";
import { P } from "./context.mjs";
import { launch } from "./launch.mjs";
import {
  apply,
  behindLine,
  FINISHED,
  order,
  role,
  waitingBehind,
} from "./machine.mjs";
import { workLine } from "./models.mjs";
import { machineBusy } from "./project.mjs";
import { readStages, stagePlan } from "./queue.mjs";
import { save, sessionsCap, shared } from "./store.mjs";
import { noteNoRoom } from "./times.mjs";
import { workspaceCost } from "./tokens.mjs";

// The items on the line: not yet merged or dropped. One merged and waiting to deploy is off it.
export const open = (s) =>
  Object.values(s.items).filter((i) => !FINISHED.includes(i.station));

// The items merged and waiting for the owner's Deploy.
export const deployable = (s) =>
  Object.values(s.items).filter((i) => i.station === "deployable");

// Every project on the machine together works at most `sessions` items at once (`factory
// sessions`, the engine's settings), and this one at most its `parallel` under that.
export const machineNow = (s) =>
  machineBusy({
    name: P.name,
    stateDir: shared(),
    kim: P.kim.factory,
    state: s,
  });

// Why a factory has no room for another item (its working items, not queued and not finished,
// are as many as its number at a time), or null when it has. A project with no factories.ts has
// one, main, and says it as it always has: "At capacity (3/3): i1, i2, i3".
export function factoryFull(s, factory) {
  const busy = workingIn(s, P, factory);
  const n = parallelOf(s, factory);
  if (busy.length < n) return null;
  const where = P?.factoriesFile ? ` in ${factory.id}` : "";
  return `At capacity (${busy.length}/${n})${where}: ${busy.map((i) => i.id).join(", ")}`;
}

// Why an item can't start for its factory's room, or null when its factory has room.
export const fullFor = (s, item) => factoryFull(s, factoryOf(P, item));

// Why the line has no room for another item, or null when it has: every factory full (the one
// named is the first queued item's, else the first factory), or the machine at its sessions.
export function noRoom(s, plan = null) {
  const factories = factoriesOf(P);
  const full = factories.map((f) => factoryFull(s, f));
  if (full.every(Boolean)) {
    if (factories.length === 1) return full[0];
    let first = null;
    try {
      first = nextQueued(s, plan ?? stagePlan(s));
    } catch {
      // No plan to read: the first factory is named.
    }
    return (first && fullFor(s, first)) ?? full[0];
  }
  const cap = sessionsCap();
  const m = machineNow(s);
  if (m.busy >= cap)
    return `The machine is at capacity (${m.busy} of ${cap} sessions, every project: ${Object.entries(
      m.byProject,
    )
      .filter(([, n]) => n)
      .map(([name, n]) => `${name} ${n}`)
      .join(", ")}). factory sessions <n> changes it.`;
  return null;
}

// The item that would start next: the first in order among the queued items the stage plan
// doesn't hold back, or null.
export function nextQueued(s, plan = stagePlan(s)) {
  const queued = open(s).filter(
    (i) => i.station === "queued" && !plan.waits[i.id],
  );
  return order(queued, plan.ranking, plan.pulls, plan.unblocks)[0] ?? null;
}

// Keeps the time the next item waits for room (times.mjs, noteNoRoom): `full` is noRoom's reason,
// or null when there is room (the wait, if any, ends now). Best effort: never stops the line.
export function waitForRoom(s, full, plan = null) {
  try {
    const next =
      full && s.line === "running"
        ? (nextQueued(s, plan ?? stagePlan(s))?.id ?? null)
        : null;
    noteNoRoom(shared(), next, { reason: full ?? undefined });
  } catch {
    // A time that can't be kept never stops the line.
  }
}

// A pool as the status line and `factory slots` print it: "heavy: 3 running, 1 waiting (3 at a time)".
export const poolLine = (p) =>
  `${p.name}: ${p.running} running, ${p.waiting} waiting (${p.size} at a time)`;

// The per-item budget (README.md, "Budget"; budget.mjs), checked when an item moves to a station
// with a session: an item whose sessions have cost more than its limit is held for the
// coordinator as a factory problem; its retro follows (below, after the command). Returns the held item, or null.
export function budgetHold(s, item) {
  let cost = null;
  try {
    cost = workspaceCost(item.worktree);
  } catch {
    // Transcripts that can't be read: no cost, no hold.
  }
  const e = overBudget(item, cost, P.budget.item);
  if (!e) return null;
  console.log(`${item.id} ${e.reason}: held for the coordinator`);
  return apply(item, e);
}

// Each open item that moved to a station with a session (a CI fix, a build after the owner's
// comments, another round of mockups) gets its session, as `event` does. `before` maps ids to the
// items as they were; `again` names items to launch even at the same station.
export function launchMoved(s, before, again = new Set()) {
  for (const item of open(s)) {
    const was = before[item.id];
    if (!was || item.waiting) continue;
    if (was.station === item.station && !again.has(item.id)) continue;
    if (["idle", null].includes(role(item))) continue;
    // The retro is the item's last station and costs little: it is never held over budget.
    const held = role(item) === "retro" ? null : budgetHold(s, item);
    if (held) {
      s.items[item.id] = held;
      save(s);
      continue;
    }
    try {
      const l = launch(item);
      console.log(`launched ${l.role} for ${item.id} on ${l.model}`);
    } catch (err) {
      console.error(
        `(couldn't launch ${item.id}'s session: ${err.message.split("\n")[0]})`,
      );
    }
  }
}

// A hold in `factory status`: its class, what would have prevented it, the fix it waits on, and
// its blast radius (the items and stage steps waiting behind it).
export function holdLines(s, item) {
  const w = item.waiting;
  let stages = [];
  try {
    stages = readStages();
  } catch {
    // No stages to read: only the items behind it.
  }
  const behind = waitingBehind(item, Object.values(s.items), stages);
  return [
    `         class ${w.class ?? "product (not classed)"}${w.repeat ? " · repeats the hold before it: retry only with something new" : ""}`,
    ...(w.issues?.length
      ? [
          `         waits on ${w.issues.map((n) => `#${n}`).join(", ")} (retries by itself when they close)`,
        ]
      : []),
    ...(w.prevent ? [`         would have prevented it: ${w.prevent}`] : []),
    behind.length
      ? `         waiting behind it: ${behind.map(behindLine).join("; ")}`
      : "         nothing waits behind it",
  ];
}

// An item's line. `waits` (stagePlan's) is what a queued issue waits on, shown in place of
// "queued": "waits on 89.5".
export function print(item, waits = null) {
  const wait = item.waiting ? `  ⏸ ${item.waiting.reason}` : "";
  const pr = item.pr ? ` #${item.pr}` : "";
  const station = (item.station === "queued" && waits) || item.station;
  const work = workLine(item);
  return `${item.id.padEnd(8)} ${station.padEnd(11)} ${item.title}${pr}${wait}${work && !FINISHED.includes(item.station) ? `\n         ${work}` : ""}`;
}
