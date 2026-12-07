// Where the factory keeps things, outside every checkout. Each project has two places, named in
// its config (`paths`, project.mjs), and the machine has one more, shared by every project:
//
//   the project's home (paths.home, default ~/.<name>-factory; $FACTORY_HOME overrides): hidden.
//   The OS sandbox and the guard close it to every session in an item's workspace (the contract
//   session may write its own scenarios).
//     scenarios/<item>/     the item's executable scenarios and manifest.json, until merge
//     briefs/<item>.md      a private item's brief (one not on GitHub)
//     runs/                 scenario runs: clean checkouts and their logs
//
//   the project's state (paths.state, default ~/.local/share/<name>-factory; $FACTORY_SHARED
//   overrides): open, so the `factory` command loads even inside a sandbox, and the design check
//   can read the walkthroughs.
//     state.json            items, their gates in kim, the owner's stage ranking, the line's state, parallelism, the kim factory
//     walkthroughs/<item>/  recorded walkthroughs: videos, scene pictures, their words and findings
//     gates/<item>/         the files of the owner's gates in kim
//     kim/                  the snapshot as last pushed to kim, measures, the last batch of events
//
//   the engine's home ($FACTORY_ENGINE_HOME, default ~/.local/share/factory), for the machine:
//     bin/                  the installed engine (`factory install`)
//     shim/claude           the stand-in claude (session.mjs), for every installed project
//     projects.json         the installed projects (project.mjs)
//     settings.json         machine-wide settings: each slot pool's size, and the sessions cap
//     <pool>-slots/         each pool's slots (slots.mjs: browser-slots/, heavy-slots/...), shared
//                           by every project

import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

// The project the command runs for (project.mjs), set once at start.
let project = null;
export function useProject(p) {
  project = p;
}

function need(what) {
  throw new Error(
    `no project is loaded, so the factory doesn't know its ${what}`,
  );
}

export function home() {
  return resolve(
    process.env.FACTORY_HOME ?? project?.home ?? need("hidden home"),
  );
}

export function shared() {
  return resolve(
    process.env.FACTORY_SHARED ?? project?.state ?? need("state folder"),
  );
}

export function engineHome() {
  return resolve(
    process.env.FACTORY_ENGINE_HOME ?? join(homedir(), ".local/share/factory"),
  );
}

// A slot pool's folder (slots.mjs): one for the machine, whichever project runs. The browser
// pool's is browser-slots/, as it was before there were other pools.
export const poolDir = (pool) => join(engineHome(), `${pool}-slots`);
export const browserSlots = () => poolDir("browser");

export const paths = {
  state: () => join(shared(), "state.json"),
  scenarios: (id) => join(home(), "scenarios", id),
  walkthroughs: (id) => join(shared(), "walkthroughs", id),
  brief: (id) => join(home(), "briefs", `${id}.md`),
};

const empty = () => ({
  version: 1,
  items: {},
  ranking: [],
  line: "running",
  parallel: 1,
});

// The factory in kim is the config's (kim.factory) when it names one; a state that names another
// is refused rather than pushed to the wrong place.
export function load() {
  const s = readState();
  loaded = clone(s);
  return s;
}

// The state as it is in the file, for a look only: unlike `load`, it doesn't change what a later
// `save` of this process takes as its base.
export const peek = () => readState();

function readState() {
  const file = paths.state();
  const s = existsSync(file)
    ? { ...empty(), ...JSON.parse(readFileSync(file, "utf8")) }
    : empty();
  const id = project?.kim?.factory;
  if (id && s.kim?.id && s.kim.id !== id)
    throw new Error(
      `the config's kim factory (${id}) isn't the state's (${s.kim.id}): fix kim.factory in the config`,
    );
  if (id && !s.kim?.id) s.kim = { ...s.kim, id, cursor: s.kim?.cursor ?? null };
  return s;
}

// What this process last read or wrote, so a save changes only what this process changed.
let loaded = null;
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Several processes write the state at once (every session's `factory event`, the heartbeat,
// feed): a plain write-what-I-loaded loses another's change made in between (2026-12-04: i711's
// `built` was lost, so its verifier ran while the state said build). A save merges instead:
// for each top-level key, and within each item for each of its fields, what this process changed
// since it loaded wins, and everything else is taken from the file as it is now. So a stale copy
// that changed one field of an item (a stopping session's note) never moves the item back or
// drops another's event from its history (i185). An item's history only grows: the entries this
// process added go after those the file has, so two writers that each added one keep both.
export function mergeState(base, mine, disk) {
  if (!base) return mine;
  const out = mergeFields(base, mine, disk, (k) => k === "items");
  const items = { ...(disk.items ?? {}) };
  const ids = new Set([
    ...Object.keys(mine.items ?? {}),
    ...Object.keys(base.items ?? {}),
  ]);
  for (const id of ids) {
    const m = mine.items?.[id];
    const b = base.items?.[id];
    if (same(m, b)) continue;
    if (m === undefined) delete items[id];
    else if (b === undefined || items[id] === undefined) items[id] = m;
    else items[id] = mergeItem(b, m, items[id]);
  }
  out.items = items;
  return out;
}

// The keys of `mine` that changed since `base`, over `disk` (`skip` names keys left as on disk).
function mergeFields(base, mine, disk, skip = () => false) {
  const out = { ...disk };
  for (const k of new Set([...Object.keys(mine), ...Object.keys(base)]))
    if (!skip(k) && !same(mine[k], base[k])) {
      if (mine[k] === undefined) delete out[k];
      else out[k] = mine[k];
    }
  return out;
}

function mergeItem(base, mine, disk) {
  const out = mergeFields(base, mine, disk, (k) => k === "history");
  if (!same(mine.history, base.history))
    out.history = mergeHistory(base.history, mine.history, disk.history);
  return out;
}

// What this process appended goes after what the file has (an entry already there isn't added
// twice); a history this process rewrote some other way is written as it is.
function mergeHistory(base = [], mine = [], disk = []) {
  const prefix = (a) =>
    Array.isArray(a) &&
    a.length >= base.length &&
    same(a.slice(0, base.length), base);
  if (!prefix(mine) || !prefix(disk)) return mine;
  const theirs = disk.slice(base.length);
  const added = mine
    .slice(base.length)
    .filter((e) => !theirs.some((d) => same(d, e)));
  return inOrder([...disk, ...added], disk.length);
}

// The entries from `from` on, appended under the lock, each stamped no earlier than the entry
// before it (issue #300): an event's time is taken when it is applied, which may be before
// another writer won the lock, so the history stays in the order the writes landed.
export function inOrder(history, from = 0) {
  for (let k = Math.max(1, from); k < history.length; k++) {
    const prev = history[k - 1]?.at;
    const at = history[k]?.at;
    if (typeof prev === "string" && typeof at === "string") {
      const p = Date.parse(prev);
      const a = Date.parse(at);
      if (Number.isFinite(p) && Number.isFinite(a) && a < p)
        history[k] = { ...history[k], at: prev };
    }
  }
  return history;
}

// A short lock around read-merge-write: a folder made atomically, taken back from a holder that
// died (older than 30 s; a save takes milliseconds).
export function withLock(file, fn) {
  const lock = `${file}.lock`;
  const until = Date.now() + 15_000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 30_000)
          rmSync(lock, { recursive: true, force: true });
      } catch {
        // Freed between the check and the look: try again.
      }
      if (Date.now() > until) throw new Error(`the state is locked (${lock})`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

export function save(state) {
  mkdirSync(shared(), { recursive: true });
  const file = paths.state();
  withLock(file, () => {
    const disk = existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8"))
      : null;
    const merged = disk ? mergeState(loaded, state, disk) : state;
    write(file, merged);
    loaded = clone(merged);
  });
}

function write(file, state) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, file); // atomic, so the plugin never reads half a file
}

// A change applied to the state as it is in the file, under the lock: `fn` gets the state read
// there, changes it in place and its result is returned; the state is written unless `fn`
// throws. For a writer that applies an event to an item (`factory event`), so two events on one
// item land one after the other, each on the item as the other left it (i185). Do the slow work
// (checks, gh) before: the lock is short. What this process loaded stays the base of a later
// `save`, so that save writes only the fields it changed itself, and keeps this.
export function update(fn) {
  mkdirSync(shared(), { recursive: true });
  const file = paths.state();
  return withLock(file, () => {
    const s = readState();
    const lengths = Object.fromEntries(
      Object.entries(s.items ?? {}).map(([id, i]) => [
        id,
        i.history?.length ?? 0,
      ]),
    );
    const result = fn(s);
    for (const [id, i] of Object.entries(s.items ?? {}))
      if (Array.isArray(i?.history) && i.history.length > (lengths[id] ?? 0))
        inOrder(i.history, lengths[id] ?? 0);
    write(file, s);
    return result;
  });
}

// One entry added to an item's history in the state file now, under the lock, for a step that
// runs after its caller saved (a launch). It is added to what this process last read too, so the
// caller's own later save (which carries the entry on its copy of the item, or leaves the item
// as the file has it) doesn't drop it.
export function appendHistory(id, entry) {
  mkdirSync(shared(), { recursive: true });
  const file = paths.state();
  withLock(file, () => {
    if (!existsSync(file)) return;
    const disk = JSON.parse(readFileSync(file, "utf8"));
    const item = disk.items?.[id];
    if (!item) return;
    item.history = inOrder(
      [...(item.history ?? []), entry],
      item.history?.length ?? 0,
    );
    entry = item.history.at(-1);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(disk, null, 2)}\n`);
    renameSync(tmp, file);
    const base = loaded?.items?.[id];
    if (base) base.history = [...(base.history ?? []), clone(entry)];
  });
}

// Machine-wide settings (the engine's home), for every project: how many slots each pool has
// (`factory slots <pool> <n>`), and how many items all projects work at once (`factory sessions`).
//   { "slots": { "browser": 2, "heavy": 3 }, "sessions": 20 }
const settingsFile = () => join(engineHome(), "settings.json");
export function settings() {
  const file = settingsFile();
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}
// `next`'s settings replace those saved; one set to undefined is removed.
export function saveSettings(next) {
  mkdirSync(engineHome(), { recursive: true });
  const file = settingsFile();
  const tmp = `${file}.${process.pid}.tmp`;
  const merged = { ...settings(), ...next };
  for (const [k, v] of Object.entries(next))
    if (v === undefined) delete merged[k];
  writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}\n`);
  renameSync(tmp, file);
}

// The pools every machine has, and their sizes until the owner sets them (agreed 2026-12-04):
// browser runs (Chromium) two at a time, heavy ones (integration tests, workerd) three. A pool a
// project's config names that isn't set here has one slot.
export const DEFAULT_POOLS = { browser: 2, heavy: 3 };
export const DEFAULT_SESSIONS = 20;
export const POOL_NAME = /^[a-z][a-z0-9-]{0,29}$/;

// How many slots `pool` has: the machine's setting; for browser, the setting from before there
// were pools (`browsers`), else the project's from before the slots were shared; else the default.
export function poolSize(pool, state = null) {
  const s = settings();
  return (
    s.slots?.[pool] ??
    (pool === "browser" ? (s.browsers ?? state?.browsers) : undefined) ??
    DEFAULT_POOLS[pool] ??
    1
  );
}
export function setPoolSize(pool, n) {
  const s = settings();
  saveSettings({
    slots: { ...s.slots, [pool]: n },
    // The old key is read only while the pool isn't set: it goes once it is.
    ...(pool === "browser" ? { browsers: undefined } : {}),
  });
}
// Every pool the machine knows: the defaults and those the owner set.
export const poolNames = () => [
  ...new Set([
    ...Object.keys(DEFAULT_POOLS),
    ...Object.keys(settings().slots ?? {}),
  ]),
];
// How many browser runs at once (the browser pool).
export const browsers = (state) => poolSize("browser", state);
// How many items every project on the machine works at once, together.
export const sessionsCap = () => settings().sessions ?? DEFAULT_SESSIONS;

// A path with symlinks resolved as far as it exists (/tmp and /private/tmp are one place).
export function real(path) {
  let p = resolve(path);
  const rest = [];
  while (!existsSync(p) && p !== resolve(p, "..")) {
    rest.unshift(p.slice(resolve(p, "..").length + 1));
    p = resolve(p, "..");
  }
  try {
    p = realpathSync(p);
  } catch {
    // Not there: the path as given.
  }
  return resolve(p, ...rest);
}

// The item whose workspace holds this path, if any.
export function itemAt(state, path) {
  return (
    Object.values(state.items).find(
      (i) => i.worktree && isInside(path, i.worktree),
    ) ?? null
  );
}

export function isInside(path, dir) {
  const p = real(path);
  const d = real(dir);
  return p === d || p.startsWith(d + sep);
}
