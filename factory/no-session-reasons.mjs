// Every by-design reason for an open, unheld item at a station with a session role to have no
// live session (issue #251). The heartbeat's no-session check (cmd-heartbeat.mjs,
// holdSessionless) takes its exemptions only from this table, and each path in launch.mjs that
// starts no session on purpose names its entry (`noSessionByDesign(...)`). A new reason is a new
// entry here, with its fixture (one beat pair on, one off) in no-session-reasons.test.mjs, whose
// test fails an entry without one.
//
// This module is imported by launch.mjs, so it imports neither launch.mjs nor cmd-heartbeat.mjs.

import { engineChecking, sessionBar } from "./engine-fresh.mjs";
import { verifyRunning } from "./verify.mjs";

// `applies(item, state)` is true when the reason holds for the item now; `state` is the saved
// state, as peek() returns it. A plain array, so a test may add or take out an entry.
export const NO_SESSION_BY_DESIGN = [
  {
    // The installed engine is behind main's (issue #98): no session starts, a refused launch is
    // recorded (engine-held.json) and launched by the reconcile that installs the engine. While
    // main's different engine is still being checked (issue #299), no item counts as lost either.
    name: "engine-behind",
    applies: (item, state) => !!sessionBar(state) || engineChecking(state),
  },
  {
    // At verify, the engine's own scenario run is the station's work while it runs.
    name: "verify-run",
    applies: (item) => item.station === "verify" && verifyRunning(item.id),
  },
  {
    // A CI fixer that found main red has stopped by design (`main-red`, i204) until main is green.
    name: "main-red",
    applies: (item) => !!item.mainRed,
  },
];

// The table's entry with that name, looked up when called; a name not in it throws.
export function noSessionByDesign(name) {
  const entry = NO_SESSION_BY_DESIGN.find((e) => e.name === name);
  if (!entry)
    throw new Error(
      `no by-design reason for no session is named ${JSON.stringify(name)} (NO_SESSION_BY_DESIGN has ${NO_SESSION_BY_DESIGN.map((e) => e.name).join(", ")})`,
    );
  return entry;
}

// The lines of a module's text (launch.mjs) that start no session on purpose (a throw of
// EngineBehind, a return of startVerifyRun) without naming their entry: a line is paired when
// noSessionByDesign("<name>") is called on it or on one of the three lines before it.
const NO_SESSION_PATH =
  /throw\s+new\s+EngineBehind\(|return\s+startVerifyRun\(/;
const NAMES_REASON = /noSessionByDesign\(\s*["'`][^"'`]+["'`]\s*\)/;
export function unpairedNoSessionPaths(source) {
  const lines = String(source).split(/\r?\n/);
  const unpaired = [];
  lines.forEach((text, i) => {
    if (!NO_SESSION_PATH.test(text)) return;
    const near = lines.slice(Math.max(0, i - 3), i + 1);
    if (!near.some((l) => NAMES_REASON.test(l)))
      unpaired.push({ line: i + 1, text });
  });
  return unpaired;
}
