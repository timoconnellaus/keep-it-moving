#!/usr/bin/env node
// The stand-in's second half (session.mjs): `node relay.mjs <real claude> <args...>`. It runs the
// relay for a factory chat, or the real Claude for anything else, with the same stdio, and exits as
// the child does. If the relay can't start (kim missing), it runs the real Claude instead, so a
// session never fails because of kim.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readRegistry } from "./project.mjs";
import { sessionCommand } from "./session.mjs";

const [real, ...argv] = process.argv.slice(2);
let plan = { command: real, args: argv, relayed: false };
// The first installed project whose state has this folder as an open item's workspace.
for (const p of Object.values(readRegistryOrNone().projects)) {
  try {
    const state = JSON.parse(readFileSync(join(p.state, "state.json"), "utf8"));
    const next = sessionCommand(state, {
      cwd: process.cwd(),
      argv,
      real,
      kim: p.kim,
    });
    if (next.relayed) {
      plan = next;
      break;
    }
  } catch {
    // No state, or it can't be read: try the next project, else the real Claude, unchanged.
  }
}

function readRegistryOrNone() {
  try {
    return readRegistry();
  } catch {
    return { projects: {} };
  }
}

function run({ command, args }, fallback) {
  const child = spawn(command, args, { stdio: "inherit" });
  const forward = (signal) => () => child.kill(signal);
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, forward(s));
  child.on("error", (err) => {
    if (fallback && err.code === "ENOENT") return run(fallback, null);
    console.error(`claude stand-in: ${err.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    if (signal) {
      process.removeAllListeners(signal);
      process.kill(process.pid, signal);
    } else process.exit(code ?? 1);
  });
}

run(plan, plan.relayed ? { command: real, args: argv } : null);
