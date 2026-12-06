#!/usr/bin/env node
// The stand-in's second half (session.mjs): `node relay.mjs <real claude> <args...>`. It runs a
// factory chat lean (and through kim's relay while the factory is on kim), records the session
// for its item (sessions.mjs), or runs the real Claude unchanged for anything else, with the same
// stdio, and exits as the child does. If the relay can't start (kim missing), it runs the real
// Claude instead, still lean, so a session never fails because of kim.

import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readRegistry } from "./project.mjs";
import { leanEnv, sessionCommand, sessionIdOf } from "./session.mjs";
import { readLaunch, writeRecord } from "./sessions.mjs";

const [real, ...argv] = process.argv.slice(2);
const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
};
// The owner's user settings, which a lean session takes only part of (session.mjs, leanArgs).
const user = readJson(join(configDir, "settings.json"));
// The project's own skills, by folder name (the config may allow only some).
const projectSkills = (() => {
  const dir = join(process.cwd(), ".claude", "skills");
  try {
    return existsSync(dir) ? readdirSync(dir) : [];
  } catch {
    return [];
  }
})();

let plan = { command: real, args: argv, relayed: false };
let stateDir = null;
// The first installed project whose state has this folder as an open item's workspace.
for (const p of Object.values(readRegistryOrNone().projects)) {
  try {
    const state = JSON.parse(readFileSync(join(p.state, "state.json"), "utf8"));
    const next = sessionCommand(state, {
      cwd: process.cwd(),
      argv,
      real,
      kim: p.kim,
      user,
      read: (f) => readFileSync(f, "utf8"),
      projectSkills,
      launches: (id) => readLaunch(p.state, id),
      home: homedir(),
      configDir,
    });
    // A session launched for a station its item has left doesn't start (#302).
    if (next.refused) {
      console.error(next.refused);
      process.exit(1);
    }
    if (next.record) {
      plan = next;
      stateDir = p.state;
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

// The session's record, so `launch` and the heartbeat can stop it (best effort: a record that
// can't be written never stops the session).
let recordFile = null;
let record = null;
if (plan.record && stateDir)
  try {
    record = {
      ...plan.record,
      pid: process.pid,
      child: null,
      sessionId: sessionIdOf(plan.lean ?? plan.args),
      configDir,
      cwd: process.cwd(),
      startedAt: new Date().toISOString(),
    };
    // A fork takes Orca's id (--session-id), not the one it resumes.
    if (record.resumed) {
      const i = argv.findIndex((a) => a.split("=")[0] === "--session-id");
      if (i >= 0)
        record.sessionId = argv[i].includes("=")
          ? argv[i].split("=")[1]
          : argv[i + 1];
    }
    recordFile = writeRecord(stateDir, record);
  } catch {
    recordFile = null;
  }

function run({ command, args, env }, fallback) {
  const child = spawn(command, args, {
    stdio: "inherit",
    env: env ? leanEnv(process.env, env) : process.env,
  });
  if (recordFile && child.pid)
    try {
      record = { ...record, child: child.pid };
      writeFileSync(recordFile, JSON.stringify(record, null, 2));
    } catch {
      // The relay's pid is enough to stop it.
    }
  const forward = (signal) => () => child.kill(signal);
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, forward(s));
  child.on("error", (err) => {
    if (fallback && err.code === "ENOENT") return run(fallback, null);
    console.error(`claude stand-in: ${err.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    // When its Claude ended, so the session's working time stops there (times.mjs).
    if (recordFile)
      try {
        writeFileSync(
          recordFile,
          JSON.stringify(
            { ...record, endedAt: new Date().toISOString() },
            null,
            2,
          ),
        );
      } catch {
        // Best effort: without it, the time runs to when the item left the station.
      }
    if (signal) {
      process.removeAllListeners(signal);
      process.kill(process.pid, signal);
    } else process.exit(code ?? 1);
  });
}

run(
  plan,
  plan.relayed ? { command: real, args: plan.lean, env: plan.env } : null,
);
