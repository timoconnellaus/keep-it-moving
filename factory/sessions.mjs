// The factory's live sessions: one per item and station (issue #93). The stand-in's relay
// (relay.mjs) writes a record when a factory chat starts, in the project's state folder:
//
//   sessions/<item>/<started>-<pid>.json   { item, role, station, pid, child, sessionId,
//                                            configDir, cwd, startedAt, resumed }
//
//   sessions/<item>/launch.json             what the last launch asked for (writeLaunch)
//
// (`retro` for the standing retro workspace's sessions). `pid` is the relay's own process, which
// passes a stop on to Claude (`child`). A finished chat's Claude stays alive in Orca, waiting for
// a reply, so a record whose process lives is a session that could still work: `launch` stops
// every live one of its item before starting the next, and the heartbeat stops one whose item has
// left the station it was started for.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { projectDir, transcriptRoots } from "./tokens.mjs";

export const sessionsDir = (stateDir, id) =>
  id ? join(stateDir, "sessions", id) : join(stateDir, "sessions");

export function writeRecord(stateDir, record) {
  const dir = sessionsDir(stateDir, record.item);
  mkdirSync(dir, { recursive: true });
  const file = join(
    dir,
    `${record.startedAt.replace(/[:.]/g, "-")}-${record.pid}.json`,
  );
  writeFileSync(file, JSON.stringify(record, null, 2));
  return file;
}

// What `launch` leaves for the stand-in (session.mjs reads it when the chat starts): the role
// and station launched, when, the builder session to resume, the skills allowed, and the
// previous session it follows. One file per item, `launch.json`, replaced at each launch.
export function writeLaunch(stateDir, id, launch) {
  const dir = sessionsDir(stateDir, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "launch.json"), JSON.stringify(launch, null, 2));
}

export function readLaunch(stateDir, id) {
  try {
    return JSON.parse(
      readFileSync(join(sessionsDir(stateDir, id), "launch.json"), "utf8"),
    );
  } catch {
    return null;
  }
}

// An item's records, oldest first. A record that can't be read is skipped.
export function readRecords(stateDir, id) {
  const dir = sessionsDir(stateDir, id);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir).filter(
    (f) => f.endsWith(".json") && f !== "launch.json",
  ))
    try {
      out.push({
        ...JSON.parse(readFileSync(join(dir, f), "utf8")),
        file: join(dir, f),
      });
    } catch {
      // Half written, or not a record.
    }
  return out.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

// The items with records (`retro` included).
export function recordedItems(stateDir) {
  const dir = sessionsDir(stateDir);
  return existsSync(dir) ? readdirSync(dir) : [];
}

// What a pid runs: null when no process has it, undefined when `ps` can't say (a sandbox that
// denies it, as the checks' sandbox on macOS does, #272, #273).
function commandOf(pid) {
  const r = spawnSync("ps", ["-p", String(pid), "-o", "command="], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.error || /not permitted|denied/i.test(r.stderr ?? "")) return undefined;
  return r.status === 0 ? r.stdout.trim() : null;
}

// Whether a process has the pid (one this user may not signal still exists).
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

// Whether the session's relay still runs: its pid lives and is still the relay (a pid can be
// taken again by another process after one exits). Where `ps` can't run, a live pid counts.
export function isLive(record, { command = commandOf } = {}) {
  if (!record?.pid) return false;
  const c = command(record.pid);
  if (c === undefined) return alive(record.pid);
  return Boolean(c && c.includes("relay.mjs"));
}

// The pids this process runs under (its parent, theirs, up to launchd): a session that runs
// `factory event` is one of them, and stopping it at once would stop the event half way.
export function ancestors(pid = process.pid) {
  const out = new Set();
  let p = pid;
  for (let i = 0; i < 64 && p > 1; i++) {
    let parent;
    try {
      parent = Number(
        execFileSync("ps", ["-p", String(p), "-o", "ppid="], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim(),
      );
    } catch {
      break;
    }
    if (!parent || out.has(parent)) break;
    out.add(parent);
    p = parent;
  }
  return out;
}

// Stops a session: the relay and its Claude. A session that is this process's own ancestor (it
// ran the command that launches the next one) is stopped a minute and a half later instead, by a
// detached shell that checks it is still the relay first, so its command finishes and it can
// write its last words.
export function stopSession(record, { later = false } = {}) {
  const pids = [record.pid, record.child].filter(Boolean);
  if (later) {
    const script = `sleep 90; ps -p ${record.pid} -o command= | grep -q relay.mjs && kill -TERM ${pids.join(" ")}`;
    spawn("/bin/sh", ["-c", script], {
      detached: true,
      stdio: "ignore",
    }).unref();
    return "later";
  }
  for (const pid of pids)
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Gone already.
    }
  return "now";
}

// The transcript Claude Code keeps for a recorded session, if it can be found: under the config
// folder the session ran with, else under any of the machine's transcript roots.
export function transcriptOf(record, { roots = transcriptRoots() } = {}) {
  if (!record?.sessionId || !record.cwd) return null;
  const name = `${record.sessionId}.jsonl`;
  const dirs = [
    ...(record.configDir ? [join(record.configDir, "projects")] : []),
    ...roots,
  ];
  for (const d of dirs) {
    const f = join(d, projectDir(record.cwd), name);
    if (existsSync(f)) return f;
  }
  return null;
}

// A session's context when it last spoke: the last assistant message's input, cache reads and
// cache writes (what the next turn would send again), and when that was. Null with no transcript.
export function lastContext(file) {
  if (!file || !existsSync(file)) return null;
  const lines = readFileSync(file, "utf8").trimEnd().split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let m;
    try {
      m = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    const u = m?.message?.usage;
    if (m?.type !== "assistant" || !u) continue;
    return {
      tokens:
        (u.input_tokens ?? 0) +
        (u.cache_read_input_tokens ?? 0) +
        (u.cache_creation_input_tokens ?? 0),
      at: m.timestamp ?? statSync(file).mtime.toISOString(),
    };
  }
  return null;
}

// A session's first-turn context (issue #166): the first assistant message's input, cache reads
// and cache writes, what the session started with before it did anything. Null with no transcript
// or no assistant message with usage.
export function firstContext(file) {
  if (!file || !existsSync(file)) return null;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    const u = m?.message?.usage;
    if (m?.type !== "assistant" || !u) continue;
    return (
      (u.input_tokens ?? 0) +
      (u.cache_read_input_tokens ?? 0) +
      (u.cache_creation_input_tokens ?? 0)
    );
  }
  return null;
}

// When a builder is launched again for the same item (a bounce, CI comments), its last session
// is resumed if it ended small and recently: under RESUME_UNDER tokens of context, and spoke
// within RESUME_WITHIN (the prompt cache lives an hour; past it, a resume writes the whole context
// again at the hour's price). Otherwise the builder starts fresh from notes.md.
export const RESUME_UNDER = 120_000;
export const RESUME_WITHIN = 55 * 60_000;
export function resumable(context, { now = Date.now() } = {}) {
  if (!context) return false;
  return (
    context.tokens < RESUME_UNDER &&
    now - Date.parse(context.at) < RESUME_WITHIN
  );
}

// How a rebuild (a builder launched again for an item with a builder session already) starts
// (README.md, "A bounced builder resumes when it can"). The resume trial: on an item's first
// rebuild (no `rebuild` entry in its history yet), an item whose id number is even starts fresh
// from notes.md even when its last session is resumable, so the measures can compare resumed
// and fresh rebuilds. Otherwise it resumes when `resumable`, else starts fresh. `why` says the
// path, for the item's history.
export const REBUILD_EVENT = "rebuild";
export function idNumber(id) {
  const digits = String(id ?? "").replace(/\D/g, "");
  return digits ? Number(digits) : null;
}
export function rebuildPath(
  item,
  context,
  { trial = true, now = Date.now() } = {},
) {
  const first = !(item?.history ?? []).some((h) => h.event === REBUILD_EVENT);
  const n = idNumber(item?.id);
  if (trial && first && n !== null && n % 2 === 0)
    return { resume: false, why: "resume trial", trial: true };
  if (resumable(context, { now }))
    return { resume: true, why: "resumable", trial: false };
  const k = (t) => `${Math.round(t / 1000)}k`;
  const why = !context
    ? "no transcript of its last session"
    : context.tokens >= RESUME_UNDER
      ? `its last session is too big (${k(context.tokens)} of context, over ${k(RESUME_UNDER)})`
      : `its last session last spoke too long ago (${context.at})`;
  return { resume: false, why, trial: false };
}

// A record's line in `factory status <id>`.
export function sessionLine(record, { now = Date.now() } = {}) {
  const mins = Math.round((now - Date.parse(record.startedAt)) / 60_000);
  const age = mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h${mins % 60}m`;
  return `${record.role} at ${record.station ?? "-"}, pid ${record.pid}, ${age} old, session ${record.sessionId ?? "?"}${record.resumed ? ` (resumes ${record.resumed})` : ""}`;
}

export function forget(stateDir, id) {
  rmSync(sessionsDir(stateDir, id), { recursive: true, force: true });
}
