// The factory's measures (README.md, "Measures"), computed from the state file and
// GitHub, over the last 20 merged items. Pure functions here; the CLI gathers the inputs.
//
// Rework is recorded with `factory rework <item> --by <PR or issue> --cause <class>`, and a
// retro's fix with `factory action <class> --fix <what>`. A corrective PR also carries a
// `Reworks: #N` line, which `found` reads, so rework is counted even if nobody records it.

import { holdsOf } from "./machine.mjs";
import { addTimes, stationTimes } from "./times.mjs";

export const WINDOW = 20;
export const ESCAPE_DAYS = 30;

const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : "-");

// A check's return, by the station that sent it (a hold past a limit counts as a hold instead).
const RETURNS = {
  "verify-fail": "verify",
  "design-fail": "design",
  "ci-failed": "ci",
  "walkthrough-comment": "walkthrough",
  "scenarios-wrong": "contract",
};

// Holds per station and class, and returns per station, over every item given (held items are
// on the line, not merged), so later changes to the factory can be judged by them.
export function holdCounts(items) {
  // How holds ended (README.md, "Holds"): resolved by the engine (a fix issue closed), by a
  // repair session, or answered by the owner (a product hold's ending entry has answerMs).
  const holds = {
    total: 0,
    byClass: {},
    byStation: {},
    repaired: { engine: 0, repair: 0, owner: 0 },
  };
  const returns = { total: 0, byStation: {} };
  for (const i of items) {
    for (const h of holdsOf(i)) {
      const station = h.station ?? "queued";
      holds.total++;
      holds.byClass[h.class] = (holds.byClass[h.class] ?? 0) + 1;
      holds.byStation[station] ??= {};
      holds.byStation[station][h.class] =
        (holds.byStation[station][h.class] ?? 0) + 1;
    }
    for (const h of i.history ?? []) {
      if (h.event === "resolve" && h.by === "engine") holds.repaired.engine++;
      else if (h.event === "resolve" && h.by === "repair")
        holds.repaired.repair++;
      else if (typeof h.answerMs === "number") holds.repaired.owner++;
    }
    for (const h of i.history ?? []) {
      const station = RETURNS[h.event];
      if (!station || h.hold) continue;
      returns.total++;
      returns.byStation[station] = (returns.byStation[station] ?? 0) + 1;
    }
  }
  return { holds, returns };
}

// The hidden scenarios found wrong, per item that was built, and who raised each (the verifier,
// the CI fixer or the engine's own scenario run; "unknown" when no one was named), a hold past the
// limit included, so a contract that writes scenarios wrong shows (#301, example 9).
export function scenariosWrong(items) {
  const out = [];
  for (const i of items) {
    const history = i.history ?? [];
    if (!history.some((h) => h.event === "built")) continue;
    const by = {};
    for (const h of history)
      if (h.event === "scenarios-wrong") {
        const who = h.by ?? "unknown";
        by[who] = (by[who] ?? 0) + 1;
      }
    const total = Object.values(by).reduce((n, x) => n + x, 0);
    if (total) out.push({ id: i.id, total, by });
  }
  return out.sort((a, b) => b.total - a.total || a.id.localeCompare(b.id));
}

export function measures({
  items,
  rework = [],
  actions = [],
  reworkPrs = [],
  mainRuns = [],
  times = {},
  sessions = {},
  now = Date.now(),
}) {
  // An item counts as merged when it merges, whether or not it has been deployed since: the
  // owner's Deploy is no part of how long it took.
  const mergedOn = (i) =>
    i.history.findLast((h) => h.event === "merged")?.at ??
    i.history.at(-1)?.at ??
    "";
  const merged = items
    .filter((i) => ["deployable", "done"].includes(i.station) && i.pr)
    .sort((a, b) => mergedOn(a).localeCompare(mergedOn(b)))
    .slice(-WINDOW);
  const mergedAt = (i) => new Date(mergedOn(i) || 0);
  const byPr = new Map(merged.map((i) => [i.pr, i]));

  // An escape: rework recorded against the item, or a PR saying `Reworks: #N` for its PR, within
  // 30 days of its merge, or a change the owner asked for in its walkthrough.
  const escaped = new Set();
  for (const r of rework)
    if (byPr.has(r.pr) || merged.some((i) => i.id === r.item))
      escaped.add(r.item ?? byPr.get(r.pr)?.id);
  for (const p of reworkPrs) {
    const item = byPr.get(p.reworks);
    if (item && new Date(p.createdAt) - mergedAt(item) <= ESCAPE_DAYS * 864e5)
      escaped.add(item.id);
  }
  for (const i of merged) if ((i.ownerRework ?? 0) > 0) escaped.add(i.id);

  // A repeat: rework whose cause a retro had already acted on before it happened.
  const repeats = rework.filter((r) =>
    actions.some((a) => a.cause === r.cause && a.at < r.at),
  );

  const firstPass = merged.filter(
    (i) =>
      !i.bounces &&
      !i.designBounces &&
      !i.ciFixes &&
      !i.ownerRework &&
      !i.ownerSendBacks &&
      !i.history.some((h) => h.event === "contract-drift"),
  );
  const finished = mainRuns.filter((r) =>
    ["success", "failure"].includes(r.conclusion),
  );
  const green = finished.filter((r) => r.conclusion === "success");

  return {
    window: merged.length,
    escapeRate: pct(escaped.size, merged.length),
    escaped: [...escaped].filter(Boolean),
    repeatCauseRate: pct(repeats.length, rework.length),
    firstPassYield: pct(firstPass.length, merged.length),
    bounces: merged.reduce(
      (n, i) => n + (i.bounces ?? 0) + (i.designBounces ?? 0),
      0,
    ),
    ciFixes: merged.reduce((n, i) => n + (i.ciFixes ?? 0), 0),
    contractStops: merged.filter((i) =>
      i.history.some((h) => h.event === "contract-drift"),
    ).length,
    mainGreen: pct(green.length, finished.length),
    ...holdCounts(items),
    scenariosWrong: scenariosWrong(items),
    time: timeSplit(items, { times, sessions, now }),
  };
}

// Where each item's time went at each station (times.mjs), and the stations' sums, over every
// item given, like the holds. `times` and `sessions` map item ids to their spans and session
// records.
export function timeSplit(
  items,
  { times = {}, sessions = {}, now = Date.now() } = {},
) {
  const byItem = {};
  const byStation = {};
  for (const i of items) {
    byItem[i.id] = stationTimes(i, times[i.id] ?? [], {
      now,
      sessions: sessions[i.id] ?? [],
    });
    addTimes(byStation, byItem[i.id]);
  }
  return { byItem, byStation };
}

// `Reworks: #N` lines in PR bodies.
export function reworkLinks(prs) {
  return prs.flatMap((p) =>
    [...(p.body ?? "").matchAll(/^Reworks:\s*#(\d+)/gim)].map((m) => ({
      pr: p.number,
      reworks: Number(m[1]),
      createdAt: p.createdAt,
    })),
  );
}

// Whether a session (its record, sessions.mjs) was rework: by its role, and what had happened to
// its item before it started. A builder after a check sent the item back, or the owner did; every
// CI fix round; a contract after its scenarios drifted. Anything else is first-time work.
const BUILDER_REWORK = [
  "verify-fail",
  "design-fail",
  "walkthrough-comment",
  "owner-send-back",
];
export function isRework(item, record) {
  const role = record?.role;
  if (role === "ci-fixer") return true;
  const events =
    role === "builder"
      ? BUILDER_REWORK
      : role === "contract"
        ? ["contract-drift"]
        : null;
  if (!events) return false;
  const started = Date.parse(record?.startedAt ?? "");
  return (item?.history ?? []).some(
    (h) =>
      events.includes(h.event) &&
      Number.isFinite(started) &&
      Date.parse(h.at) < started,
  );
}

const KINDS = ["input", "cacheWrite", "cacheRead", "output"];
const zeroTotals = () => ({
  input: 0,
  cacheWrite: 0,
  cacheRead: 0,
  output: 0,
  cost: 0,
});
const addTo = (t, kinds, cost) => {
  for (const k of KINDS) t[k] += kinds[k] ?? 0;
  t.cost += cost;
};

// The sessions' tokens (each `{ record, kinds }`, kinds by model as tokens.mjs countKinds gives
// them), totalled overall, by item, model, role and rework, costed with `cost(kinds, model)`.
export function tokenTotals({ items = [], sessions = [], cost }) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out = {
    total: zeroTotals(),
    byItem: {},
    byModel: {},
    byRole: {},
    byRework: { first: zeroTotals(), rework: zeroTotals() },
    sessions: [],
  };
  for (const { record, kinds } of sessions) {
    const models = Object.entries(kinds ?? {});
    const one = {
      item: record.item,
      role: record.role,
      station: record.station ?? null,
      sessionId: record.sessionId ?? null,
      startedAt: record.startedAt ?? null,
      resumed: record.resumed || null,
      cost: 0,
    };
    out.sessions.push(one);
    if (!models.length) continue;
    const rework = isRework(byId.get(record.item), record) ? "rework" : "first";
    for (const [model, k] of models) {
      const c = cost(k, model);
      one.cost += c;
      for (const t of [
        out.total,
        (out.byItem[record.item] ??= zeroTotals()),
        (out.byModel[model] ??= zeroTotals()),
        (out.byRole[record.role] ??= zeroTotals()),
        out.byRework[rework],
      ])
        addTo(t, k, c);
    }
  }
  return out;
}

// Resumed against fresh rebuilds (README.md, "Measures"), over every item: a rebuild session is a
// builder session that started after an earlier builder session of its item (`sessions` as
// tokenTotals lists them). Each row: how many, their mean cost, the mean cost from the rebuild to
// merge (every session of a merged item from the rebuild on), and the share whose item went back
// to its builder again after the rebuild started.
const MERGED = ["deployable", "done"];
export function rebuildTotals({ items = [], sessions = [] }) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const t = (x) => Date.parse(x ?? "");
  const byItem = new Map();
  for (const x of sessions) {
    if (!byItem.has(x.item)) byItem.set(x.item, []);
    byItem.get(x.item).push(x);
  }
  const rows = { resumed: [], fresh: [] };
  for (const [, list] of byItem) {
    const builders = list
      .filter((x) => x.role === "builder" && Number.isFinite(t(x.startedAt)))
      .sort((a, b) => t(a.startedAt) - t(b.startedAt));
    for (const x of builders
      .slice(1)
      .filter((x) => t(x.startedAt) > t(builders[0].startedAt)))
      rows[x.resumed ? "resumed" : "fresh"].push(x);
  }
  const mean = (xs) =>
    xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  const row = (list) => {
    const toMerge = [];
    let bounced = 0;
    for (const x of list) {
      const item = byId.get(x.item);
      const from = t(x.startedAt);
      if (MERGED.includes(item?.station))
        toMerge.push(
          (byItem.get(x.item) ?? [])
            .filter((y) => t(y.startedAt) >= from)
            .reduce((a, y) => a + (y.cost ?? 0), 0),
        );
      if (
        (item?.history ?? []).some(
          (h) => BUILDER_REWORK.includes(h.event) && t(h.at) > from,
        )
      )
        bounced++;
    }
    return {
      count: list.length,
      meanCost: mean(list.map((x) => x.cost ?? 0)),
      meanToMerge: mean(toMerge),
      bouncedAgain: pct(bounced, list.length),
    };
  };
  return { resumed: row(rows.resumed), fresh: row(rows.fresh) };
}
