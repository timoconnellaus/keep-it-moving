// The machine's log of factory changes (README, "The change log"): each engine install at a new
// commit, each `parallel`, `sessions` and slots change, and each change to a project's `models`
// table, numbered, with when it took effect and, once the coordinator writes one, its verdict
// (`factory change verdict <n> "<text>"`). One log for the machine, in the engine's home beside
// settings.json; a project's own changes (parallel, models) carry its name.
//   { "changes": [{ "n": 7, "at": "…", "kind": "parallel", "text": "parallel 3 → 5",
//                   "verdict": null, "project": "kim" }],
//     "seen": { "engine": "<commit>", "models": { "<project>": "<the table, as JSON>" } } }

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  engineHome,
  POOL_NAME,
  poolSize,
  saveSettings,
  sessionsCap,
  setPoolSize,
  withLock,
} from "./store.mjs";

export const CHANGE_KINDS = [
  "engine",
  "parallel",
  "sessions",
  "slots",
  "models",
  "kind",
  "item",
];
const PROJECT_KINDS = new Set(["parallel", "models", "kind", "item"]);

const logFile = () => join(engineHome(), "changes.json");

function read() {
  const file = logFile();
  if (!existsSync(file)) return { changes: [], seen: {} };
  const raw = JSON.parse(readFileSync(file, "utf8"));
  return { changes: raw.changes ?? [], seen: raw.seen ?? {} };
}

// Read, change and write the log under its lock, so two commands never number two changes alike.
function update(fn) {
  mkdirSync(engineHome(), { recursive: true });
  const file = logFile();
  return withLock(file, () => {
    const log = read();
    const result = fn(log);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(log, null, 2)}\n`);
    renameSync(tmp, file);
    return result;
  });
}

// A change as the owner and kim see it: its number, time, kind, text and verdict.
const shown = (c) => ({
  n: c.n,
  at: c.at,
  kind: c.kind,
  text: c.text,
  verdict: c.verdict ?? null,
  ...(c.by ? { by: c.by } : {}),
});

function append(log, { kind, text, project = null, at, by = null }) {
  if (!CHANGE_KINDS.includes(kind)) throw new Error(`no change kind ${kind}`);
  const n = Math.max(0, ...log.changes.map((c) => c.n)) + 1;
  const change = {
    n,
    at: at ?? new Date().toISOString(),
    kind,
    text: String(text).split("\n")[0],
    verdict: null,
    ...(PROJECT_KINDS.has(kind) && project ? { project } : {}),
    ...(by ? { by } : {}),
  };
  log.changes.push(change);
  return change;
}

// Logs one change, numbered after every earlier one, and returns it.
export const logChange = (change) =>
  shown(update((log) => append(log, change)));

// A setting's change, as `<setting> <from> → <to>`; nothing when it didn't change. `by` names who
// made it when it wasn't the machine itself ("owner": from kim's floor).
export function logSetting({
  kind,
  setting,
  from,
  to,
  project = null,
  by = null,
}) {
  if (from === to) return null;
  return logChange({ kind, text: `${setting} ${from} → ${to}`, project, by });
}

// Sets how many items a project works at once (`factory parallel <n>`, or the owner's number from
// kim's floor with by "owner"): the number, when it was set, and the change logged. Returns the
// change, or null when the number didn't change. `factory` names the factory whose number it is
// (factories.mjs): main's is the state's `parallel` (and `parallels.main`), another's only
// `parallels.<id>`; `from` is its number before, when the caller knows it better than the state.
export function setParallel(
  s,
  n,
  { project = null, by = null, now, factory = "main", from: before } = {},
) {
  const when = now ?? new Date().toISOString();
  const main = factory === "main";
  const from = before ?? (main ? s.parallel : s.parallels?.[factory]) ?? null;
  if (main) {
    s.parallel = n;
    s.parallelSince = when;
  }
  s.parallels = { ...s.parallels, [factory]: n };
  s.parallelsSince = { ...s.parallelsSince, [factory]: when };
  return logSetting({
    kind: "parallel",
    setting: main ? "parallel" : `parallel ${factory}`,
    from,
    to: n,
    project,
    by,
  });
}

// Sets a slot pool's size (as `factory slots <pool> <n>`), logging the change when it differs from
// the size now. Returns the change, or null.
export function changePoolSize(pool, n, state = null) {
  const from = poolSize(pool, state);
  setPoolSize(pool, n);
  return logSetting({ kind: "slots", setting: `slots ${pool}`, from, to: n });
}

// Sets how many items every project works at once, logging the change when it differs.
export function changeSessions(n) {
  const from = sessionsCap();
  saveSettings({ sessions: n });
  return logSetting({ kind: "sessions", setting: "sessions", from, to: n });
}

// The machine's changes and `project`'s own (every change with no project name), oldest first.
export function listChanges(project = null) {
  return read()
    .changes.filter((c) => !c.project || !project || c.project === project)
    .sort((a, b) => a.n - b.n)
    .map(shown);
}

// The coordinator's verdict on change n: the text, trimmed. Refused when there is no change n or
// no text.
export function setVerdict(n, text) {
  const num = Number(n);
  const verdict = typeof text === "string" ? text.trim() : "";
  if (!Number.isInteger(num) || num < 1)
    throw new Error(`no change ${n} (a change's number is a whole number)`);
  if (!verdict)
    throw new Error(
      `factory change verdict ${n} "<text>": the verdict needs words`,
    );
  return shown(
    update((log) => {
      const c = log.changes.find((x) => x.n === num);
      if (!c) throw new Error(`no change ${n} (factory changes lists them)`);
      c.verdict = verdict;
      return c;
    }),
  );
}

const short = (sha) => (sha ? sha.slice(0, 7) : "(none)");

// An install's engine commit: logs `engine <from> → <to>` when it differs from the one the last
// install recorded (the first install, from none), and records it.
export function seeEngine(commit) {
  if (!commit || read().seen.engine === commit) return null;
  const c = update((log) => {
    if (log.seen.engine === commit) return null;
    const from = log.seen.engine;
    log.seen.engine = commit;
    return append(log, {
      kind: "engine",
      text: `engine ${short(from)} → ${short(commit)}`,
    });
  });
  return c && shown(c);
}

// Every leaf of a table, by its dotted path.
function leaves(v, path = "", out = {}) {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    for (const k of Object.keys(v).sort())
      leaves(v[k], path ? `${path}.${k}` : k, out);
  } else out[path] = v === undefined ? undefined : JSON.stringify(v);
  return out;
}
const sorted = (v) => JSON.stringify(leaves(v));

// A project's models table, as its config reads now: logs `models <what changed>` when it differs
// from the one last seen for that project, and records it. The first sighting is only recorded.
export function seeModels(project, models) {
  if (!project || !models) return null;
  const now = sorted(models);
  // Unchanged (the usual case): nothing is written.
  if (read().seen.models?.[project] === now) return null;
  const c = update((log) => {
    const seen = (log.seen.models ??= {});
    const before = seen[project];
    if (before === now) return null;
    seen[project] = now;
    if (before === undefined) return null;
    const a = JSON.parse(before);
    const b = JSON.parse(now);
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
      (k) => a[k] !== b[k],
    );
    const v = (x) => (x === undefined ? "(none)" : String(JSON.parse(x)));
    const parts = keys.map((k) => `${k} ${v(a[k])} → ${v(b[k])}`);
    const text = `models ${parts.join(", ")}`;
    return append(log, {
      kind: "models",
      text: text.length > 300 ? `${text.slice(0, 299)}…` : text,
      project,
    });
  });
  return c && shown(c);
}

// One change as a line: its number, time, text and verdict (when it has one).
export function changeLine(c) {
  const at = c.at.slice(0, 16).replace("T", " ");
  return `${c.n}  ${at}  ${c.text}${c.verdict ? `  — ${c.verdict}` : ""}`;
}

// A retro's structured fix (`factory retro … --action '<json>'`), checked: a slots action
// `{ kind: "slots", pool, to }` or an issue action `{ kind: "issue", number }`. The bare word
// `issue` is the issue action on the retro's `--issue` (`issue`, needed). Anything else is
// refused, naming what is wrong.
export function parseAction(text, { issue } = {}) {
  if (String(text).trim() === "issue") {
    const n = Number(String(issue ?? "").replace("#", ""));
    if (!(Number.isInteger(n) && n > 0))
      throw new Error(
        "--action issue needs --issue <n>: the fix issue the retro filed",
      );
    return { kind: "issue", number: n };
  }
  let a;
  try {
    a = JSON.parse(String(text));
  } catch {
    throw new Error(
      `--action is JSON: { "kind": "slots", "pool": "browser", "to": 3 } or { "kind": "issue", "number": 12 } (got ${text})`,
    );
  }
  if (!a || typeof a !== "object" || Array.isArray(a))
    throw new Error(`--action is a JSON object (got ${text})`);
  const whole = (v, min) =>
    typeof v === "number" && Number.isInteger(v) && v >= min;
  if (a.kind === "slots") {
    if (typeof a.pool !== "string" || !POOL_NAME.test(a.pool))
      throw new Error(
        `--action: a slots action's pool is a pool's name, lower case letters, digits and - (got ${JSON.stringify(a.pool)})`,
      );
    if (!whole(a.to, 1))
      throw new Error(
        `--action: a slots action's to is a whole number, at least 1 (got ${JSON.stringify(a.to)})`,
      );
    return { kind: "slots", pool: a.pool, to: a.to };
  }
  if (a.kind === "issue") {
    if (!whole(a.number, 1))
      throw new Error(
        `--action: an issue action's number is a positive whole number (got ${JSON.stringify(a.number)})`,
      );
    return { kind: "issue", number: a.number };
  }
  throw new Error(
    `--action: kind is slots or issue (got ${JSON.stringify(a.kind)})`,
  );
}

// The owner's apply from kim (`fix.requested`): an item's retro slots action sets the pool, as
// `factory slots <pool> <to>` does, logs the change and records the retro's `applied`, once.
// Anything else changes nothing; the returned line says why. `s` is the state, changed in place.
export function applyFix(s, itemId, now = new Date().toISOString()) {
  const item = s.items?.[itemId];
  if (!item) return `fix for ${itemId}: no such item, nothing applied`;
  const retro = item.retro;
  if (!retro?.cause)
    return `fix for ${itemId}: it has no retro, nothing applied`;
  const action = retro.action;
  if (!action)
    return `fix for ${itemId}: its retro has no action, nothing applied`;
  if (action.kind !== "slots")
    return `fix for ${itemId}: its retro's action is an issue (#${action.number}), nothing to apply`;
  if (retro.applied)
    return `fix for ${itemId}: already applied (change ${retro.applied.change ?? "none"}), nothing applied`;
  const change = changePoolSize(action.pool, action.to, s);
  retro.applied = { at: now, change: change?.n ?? null };
  return change
    ? `fix for ${itemId}: change ${change.n}: ${change.text}`
    : `fix for ${itemId}: slots ${action.pool} already ${action.to}, nothing logged`;
}
