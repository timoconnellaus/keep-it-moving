// Where an item's time goes at each station (issue #134, from #59): working, waiting for the
// owner, waiting for a slot, or idle. The runs record their own spans, one file per item in the
// project's state folder:
//
//   times/<item>.jsonl   one span a line: { kind, station, from, to, ... }
//
// `kind` is "working" (a scenario run, `factory run`) or "slot" (waiting in a slot pool), and
// `station` the item's station when the span was taken. Sessions are working time too, from
// their records (sessions.mjs, `endedAt` set by the relay). The owner's time comes from the
// item's history: its open `product` holds. `stationTimes` is pure.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { FINISHED } from "./machine.mjs";

export const timesFile = (stateDir, id) =>
  join(stateDir, "times", `${id}.jsonl`);

const ms = (iso) => {
  const t = typeof iso === "number" ? iso : Date.parse(iso ?? "");
  return Number.isFinite(t) ? t : null;
};
const iso = (t) => (typeof t === "number" ? new Date(t).toISOString() : t);

// One span for item `id`. One short line appended at a time, so several processes can write at
// once.
export function recordTime(
  stateDir,
  id,
  { kind, station, from, to, ...extra },
) {
  if (!["working", "slot"].includes(kind))
    throw new Error(`a time span is working or slot, not ${kind}`);
  mkdirSync(join(stateDir, "times"), { recursive: true });
  const span = { kind, station, from: iso(from), to: iso(to), ...extra };
  appendFileSync(timesFile(stateDir, id), `${JSON.stringify(span)}\n`);
  return span;
}

// The item's spans, oldest `from` first; a line that can't be read is skipped.
export function readTimes(stateDir, id) {
  const file = timesFile(stateDir, id);
  if (!existsSync(file)) return [];
  const out = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const s = JSON.parse(line);
      if (s && typeof s === "object") out.push(s);
    } catch {
      // Half written.
    }
  }
  return out.sort((a, b) => (ms(a.from) ?? 0) - (ms(b.from) ?? 0));
}

// A finished item's session records go when it is cleaned up (workspace.mjs, cleanUp), but its
// sessions' time stays: `keepSessions` copies what `stationTimes` needs (station, startedAt,
// endedAt), and what finds the session's transcript for the tokens, to
// `times/<item>.sessions.json` first, and `sessionsFor` reads those back with the
// records still there, each session once.
export const keptFile = (stateDir, id) =>
  join(stateDir, "times", `${id}.sessions.json`);

const sessionKey = (r) => `${r.startedAt}|${r.station ?? ""}|${r.pid ?? ""}`;

function readKept(stateDir, id) {
  try {
    const kept = JSON.parse(readFileSync(keptFile(stateDir, id), "utf8"));
    return Array.isArray(kept) ? kept : [];
  } catch {
    return [];
  }
}

export function sessionsFor(stateDir, id, records = []) {
  const seen = new Map();
  for (const r of [...readKept(stateDir, id), ...records])
    if (r && typeof r.startedAt === "string") seen.set(sessionKey(r), r);
  return [...seen.values()].sort((a, b) =>
    a.startedAt.localeCompare(b.startedAt),
  );
}

// `endedAt` for a session still running when it is kept (cleanUp stops it): `now`.
export function keepSessions(stateDir, id, records, { now = Date.now() } = {}) {
  try {
    const kept = sessionsFor(stateDir, id, records).map((r) => ({
      ...(r.role ? { role: r.role } : {}),
      station: r.station ?? null,
      startedAt: r.startedAt,
      endedAt: r.endedAt ?? iso(ms(now) ?? Date.now()),
      ...(r.pid ? { pid: r.pid } : {}),
      // What finds its transcript and its resume, for the tokens (floor.mjs, sessionTokens).
      ...Object.fromEntries(
        ["item", "sessionId", "configDir", "cwd", "resumed"]
          .filter((k) => r[k] !== undefined)
          .map((k) => [k, r[k]]),
      ),
    }));
    mkdirSync(join(stateDir, "times"), { recursive: true });
    writeFileSync(keptFile(stateDir, id), JSON.stringify(kept, null, 2));
    return kept;
  } catch {
    return [];
  }
}

// The item's station now, read from the state file as it is (not store.load(), which would move
// the calling process's baseline for its own save), or null.
export function stationNow(stateDir, id) {
  try {
    const s = JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"));
    return s.items?.[id]?.station ?? null;
  } catch {
    return null;
  }
}

// Records a span at the item's station now, best effort: a time that can't be written never
// stops a run. Nothing for an empty span or an unknown item.
export function recordAtStation(stateDir, id, kind, from, to, extra = {}) {
  try {
    const a = ms(from);
    const b = ms(to);
    if (!stateDir || !id || a === null || b === null || b <= a) return null;
    const station = stationNow(stateDir, id);
    if (!station) return null;
    return recordTime(stateDir, id, { kind, station, from, to, ...extra });
  } catch {
    return null;
  }
}

// The item that would start next while the line or the machine has no room (line.mjs, noRoom)
// waits for a slot too. `times/no-room.json` says which item and since when; when there is room
// again (or another item is next, or none), its wait is recorded as a `slot` span at `queued`.
// `next` is that item's id, or null when there is room or nothing would start.
export const noRoomFile = (stateDir) => join(stateDir, "times", "no-room.json");

export function noteNoRoom(stateDir, next, { now = Date.now(), reason } = {}) {
  const file = noRoomFile(stateDir);
  let open = null;
  try {
    open = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    open = null;
  }
  if (open?.item && open.item === next) return open;
  const at = iso(ms(now) ?? Date.now());
  if (open?.item && ms(open.since) !== null && ms(open.since) < ms(at))
    recordTime(stateDir, open.item, {
      kind: "slot",
      station: "queued",
      from: open.since,
      to: at,
      why: "no room",
      ...(open.reason ? { reason: open.reason } : {}),
    });
  if (!next) {
    rmSync(file, { force: true });
    return null;
  }
  const mark = { item: next, since: at, ...(reason ? { reason } : {}) };
  mkdirSync(join(stateDir, "times"), { recursive: true });
  writeFileSync(file, JSON.stringify(mark));
  return mark;
}

const zero = () => ({ working: 0, owner: 0, slot: 0, idle: 0 });
const span = (from, to) => Math.max(0, to - from);

// The item's time at each station it has been at: { [station]: { working, owner, slot, idle } },
// whole milliseconds. Time at a finished station isn't counted.
export function stationTimes(
  item,
  spans = [],
  { now = Date.now(), sessions = [] } = {},
) {
  const end = ms(now) ?? Date.now();
  const history = (item?.history ?? []).filter((h) => ms(h.at) !== null);
  const out = {};
  const at = (station) => (out[station] ??= zero());
  const counted = (station) => station && !FINISHED.includes(station);

  // The whole time at each station, from the entry that brought it there to the next entry.
  const total = {};
  history.forEach((h, i) => {
    if (!counted(h.station)) return;
    const to = i + 1 < history.length ? ms(history[i + 1].at) : end;
    total[h.station] = (total[h.station] ?? 0) + span(ms(h.at), to);
    at(h.station);
  });

  // The owner's: each hold of class product (as last reclassed), to the next entry that isn't a
  // reclass, or now.
  history.forEach((h, i) => {
    if (!h.hold || !counted(h.station)) return;
    let cls = h.class ?? "product";
    let to = end;
    for (const n of history.slice(i + 1)) {
      if (["repair", "repair-failed"].includes(n.event)) continue;
      if (["reclass", "escalate"].includes(n.event)) {
        if (n.class) cls = n.class;
        continue;
      }
      to = ms(n.at);
      break;
    }
    if (cls === "product") at(h.station).owner += span(ms(h.at), to);
  });

  for (const s of spans ?? []) {
    if (!counted(s?.station) || !["working", "slot"].includes(s.kind)) continue;
    const from = ms(s.from);
    const to = ms(s.to);
    if (from === null || to === null) continue;
    at(s.station)[s.kind] += span(from, to);
  }

  // A session works from its start to the earliest of its end, the item leaving its station
  // (the first later entry at another station), and now.
  for (const r of sessions ?? []) {
    if (!counted(r?.station)) continue;
    const from = ms(r.startedAt);
    if (from === null) continue;
    let to = end;
    const ended = ms(r.endedAt);
    if (ended !== null) to = Math.min(to, ended);
    const left = history.find(
      (h) => ms(h.at) > from && h.station !== r.station,
    );
    if (left) to = Math.min(to, ms(left.at));
    at(r.station).working += span(from, to);
  }

  for (const [station, t] of Object.entries(out)) {
    t.idle = Math.max(0, (total[station] ?? 0) - t.working - t.owner - t.slot);
    for (const k of Object.keys(t)) t[k] = Math.round(t[k]);
  }
  return out;
}

// Sums stations' times (measures' byStation).
export function addTimes(into, times) {
  for (const [station, t] of Object.entries(times)) {
    const s = (into[station] ??= zero());
    for (const k of Object.keys(s)) s[k] += t[k] ?? 0;
  }
  return into;
}
