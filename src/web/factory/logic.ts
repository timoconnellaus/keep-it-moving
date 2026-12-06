import type { FactorySession } from "../../shared/factorySessions.js";
import type {
  FactoryBacklogEntry,
  FactoryDecision,
  FactoryGate,
  FactoryItem,
  FactoryKinds,
  FactoryRetro,
  FactorySnapshot,
  FactoryStage,
  FactorySummary,
  FactoryView,
  FactoryWaiting,
} from "../../shared/factory.js";

/** What the factory's pages decide from a view, kept apart from the screens. */

export type Station = FactorySnapshot["stations"][number];
export type HistoryEvent = FactoryItem["history"][number];

// ------------------------------------------------------------------ the line

export interface LineView {
  /** What the engine last said. */
  state: "running" | "stopped";
  /** The owner's stop or run the engine hasn't taken yet. */
  pending: "running" | "stopped" | null;
  /** What the owner wants: their pending change, or else the engine's state. */
  wanted: "running" | "stopped";
  word: string;
  reason: string | null;
}

/**
 * The line as the floor shows it. The owner's stop or run is pending while
 * it is newer than the engine's state and differs from it.
 */
export function lineView(
  summary: Pick<FactorySummary, "line" | "ownerLine">,
): LineView | null {
  const { line, ownerLine } = summary;
  if (!line) return null;
  const pending =
    ownerLine &&
    ownerLine.state !== line.state &&
    (!line.since || Date.parse(ownerLine.at) > Date.parse(line.since))
      ? ownerLine.state
      : null;
  return {
    state: line.state,
    pending,
    wanted: pending ?? line.state,
    word:
      pending === "stopped"
        ? "Stopping…"
        : pending === "running"
          ? "Starting…"
          : line.state === "running"
            ? "Running"
            : "Stopped",
    reason:
      pending === "stopped"
        ? (ownerLine?.reason ?? null)
        : line.state === "stopped"
          ? line.reason
          : null,
  };
}

// ---------------------------------------------------------- the number at a time

export interface ParallelView {
  /** The engine's number at a time. */
  now: number;
  /** The owner's number the engine hasn't taken yet, or null. */
  pending: number | null;
  /** What the owner wants: their pending number, or else the engine's. */
  wanted: number;
  /** Items running: not at a terminal station and not queued. */
  running: number;
  /** Items in the backlog (queued). */
  backlog: number;
  /** How many must finish before a new item starts, when more run than the number; else null. */
  draining: number | null;
  /** The machine's cap on sessions, when it is lower than the number wanted; else null. */
  machineCap: number | null;
}

/**
 * The number at a time as the floor shows it. The owner's number is pending
 * while it differs from the engine's and is newer than when the engine's was
 * set (the machine's own `factory parallel`, newer, wins).
 */
export function parallelView(
  view: Pick<FactoryView, "line" | "state"> & {
    ownerParallel?: FactorySummary["ownerParallel"];
  },
): ParallelView | null {
  const { line } = view;
  if (!line) return null;
  const owner = view.ownerParallel ?? null;
  const since = line.parallelSince ?? null;
  const pending =
    owner &&
    owner.to !== line.parallel &&
    (!since || Date.parse(owner.at) > Date.parse(since))
      ? owner.to
      : null;
  const wanted = pending ?? line.parallel;
  const terminal = new Set(
    (view.state?.stations ?? [])
      .filter((station) => station.terminal)
      .map((station) => station.id),
  );
  const items = view.state?.items ?? [];
  const running = items.filter(
    (item) => !terminal.has(item.station) && item.station !== "queued",
  ).length;
  const backlog = items.filter((item) => item.station === "queued").length;
  const cap = view.state?.machine?.sessions?.max ?? null;
  return {
    now: line.parallel,
    pending,
    wanted,
    running,
    backlog,
    draining: running > line.parallel ? running - line.parallel : null,
    machineCap: cap !== null && cap > 0 && cap < wanted ? cap : null,
  };
}

/** One of the project's factories, as the snapshot lists them. */
export type FactoryLine = FactorySnapshot["factories"][number];

/**
 * The factories the floor draws one region each for: two or more. One
 * factory (or none, from an older engine) is the floor as it always was.
 */
export const floorFactories = (
  state: Pick<FactorySnapshot, "factories"> | null,
): FactoryLine[] =>
  state && state.factories.length > 1 ? state.factories : [];

/** The items a factory works: those whose `factory` is its id. */
export const itemsOfFactory = (
  state: Pick<FactorySnapshot, "items">,
  factory: string,
): FactorySnapshot["items"] =>
  state.items.filter((item) => item.factory === factory);

/**
 * The stations a factory's region draws: the ones it lists, with the floor's
 * queued and finished stations, as `floorStations` draws them for its items.
 */
export function factoryStations(
  state: FactorySnapshot,
  factory: FactoryLine,
): Station[] {
  const listed = new Set(factory.stations);
  return floorStations({
    ...state,
    items: itemsOfFactory(state, factory.id),
  }).filter(
    (station) =>
      station.terminal ||
      station === state.stations[0] ||
      listed.has(station.id),
  );
}

/**
 * A factory's own number at a time: the owner's number for it is pending
 * until the snapshot gives the factory that number.
 */
export function factoryParallelView(
  view: Pick<FactoryView, "state"> & {
    ownerParallels?: FactorySummary["ownerParallels"];
  },
  factory: FactoryLine,
): ParallelView {
  const owner = view.ownerParallels?.[factory.id] ?? null;
  const pending = owner && owner.to !== factory.parallel ? owner.to : null;
  const wanted = pending ?? factory.parallel;
  const backlog = (view.state?.items ?? []).filter(
    (item) => item.factory === factory.id && item.station === "queued",
  ).length;
  const running = factory.working;
  const cap = view.state?.machine?.sessions?.max ?? null;
  return {
    now: factory.parallel,
    pending,
    wanted,
    running,
    backlog,
    draining: running > factory.parallel ? running - factory.parallel : null,
    machineCap: cap !== null && cap > 0 && cap < wanted ? cap : null,
  };
}

/**
 * What saving `to` would do, said before the owner saves it: items starting
 * from the backlog, or the running ones carrying on. Null when nothing to say.
 */
export function parallelPreview(
  parallel: ParallelView,
  to: number,
  lineRunning: boolean,
): { lead: string; rest: string } | null {
  if (to === parallel.wanted) return null;
  if (!lineRunning)
    return {
      lead: "Nothing starts while the line is stopped.",
      rest: ` It fills to ${to} when it runs again.`,
    };
  if (to < parallel.running)
    return {
      lead: "Nothing is stopped.",
      rest: ` The ${parallel.running} running carry on; no new items start until ${parallel.running - to} finish.`,
    };
  const start = Math.min(to - parallel.running, parallel.backlog);
  if (start > 0)
    return {
      lead: `${start} more item${start === 1 ? "" : "s"} start${start === 1 ? "s" : ""} right away,`,
      rest: ` from the ${parallel.backlog} in the backlog.`,
    };
  if (to > parallel.running && parallel.backlog === 0)
    return {
      lead: "Nothing waits in the backlog,",
      rest: " so nothing new starts yet.",
    };
  return null;
}

// -------------------------------------------------------------------- deploy

export interface DeployView {
  /** The items merged and waiting for the owner's Deploy, in the snapshot's order. */
  items: Array<{ id: string; title: string }>;
  /** "8 merged, waiting to deploy". */
  heading: string;
  /**
   * ready: Deploy; running: the engine is deploying, or hasn't taken the
   * owner's press yet (the button says Deploying); failed: the last deploy
   * failed (Retry).
   */
  status: "ready" | "running" | "failed";
  /** When the last deploy failed, while it is the latest. */
  failedAt: string | null;
}

/**
 * The deploy banner at the top of the floor: shown only while merged items
 * wait to deploy. The owner's press is pending while it is newer than the
 * engine's last push and its last deploy, so the button says Deploying
 * until the engine has it.
 */
export function deployView(
  view: Pick<FactoryView, "state" | "owner" | "pushedAt">,
): DeployView | null {
  const deploy = view.state?.deploy;
  const items = view.state?.items ?? [];
  const waiting = new Set(deploy?.waiting ?? []);
  if (!deploy || !waiting.size) return null;
  const shown = items
    .filter((item) => waiting.has(item.id))
    .map((item) => ({ id: item.id, title: item.title }));
  const asked = view.owner.deploy?.at ?? null;
  // Pressed since the engine last pushed: it hasn't taken the press yet. Any
  // push after it (the deploy running, or the engine leaving the request)
  // says what is so.
  const pending =
    asked !== null &&
    (!view.pushedAt || Date.parse(asked) > Date.parse(view.pushedAt)) &&
    (!deploy.last || Date.parse(asked) > Date.parse(deploy.last.at));
  const status =
    deploy.running || pending
      ? "running"
      : deploy.last && !deploy.last.ok
        ? "failed"
        : "ready";
  return {
    items: shown,
    heading: `${waiting.size} merged, waiting to deploy`,
    status,
    failedAt: status === "failed" ? deploy.last!.at : null,
  };
}

// --------------------------------------------------------------------- items

/** you: it waits for the owner; held: it waits on a factory fix or the coordinator, so no session has it and it isn't the owner's; agent: a session has it; queued; done. */
export type ItemState = "you" | "held" | "agent" | "queued" | "done";

// Who a hold that isn't the owner's waits on, by its class (the engine's README, "Holds"): a
// factory fault and a spec defect are both the coordinator's. Null for any other item.
export function heldOn(item: FactoryItem): string | null {
  if (item.waiting?.class === "factory")
    return "With the coordinator: a factory fix";
  if (item.waiting?.class === "spec") return "Waiting on the coordinator";
  return null;
}

export function itemState(
  item: FactoryItem,
  view: Pick<FactoryView, "waiting" | "state">,
): ItemState {
  if (view.waiting.some((thing) => thing.item === item.id)) return "you";
  if (heldOn(item)) return "held";
  const stations = view.state?.stations ?? [];
  const station = stations.find((known) => known.id === item.station);
  // Merged and waiting to deploy: no session has it, its work is done.
  if (station?.terminal || view.state?.deploy?.waiting.includes(item.id))
    return "done";
  // The first station is where items wait their turn.
  return stations[0]?.id === item.station ? "queued" : "agent";
}

/** The badge an item wears: who has it, in words. */
export function itemBadge(
  item: FactoryItem,
  view: Pick<FactoryView, "waiting" | "state" | "line">,
): { label: string; className: string } {
  const state = itemState(item, view);
  if (state === "you")
    return { label: "Waiting for you", className: "state-you" };
  if (state === "held")
    return { label: heldOn(item)!, className: "state-held" };
  if (state === "agent")
    return {
      label: view.line?.state === "stopped" ? "Paused" : "Agent working",
      className: "state-agent",
    };
  const station = view.state?.stations.find(
    (known) => known.id === item.station,
  );
  if (state === "done" && item.pr?.state === "merged")
    return { label: "Merged", className: "state-ok" };
  return { label: station?.label ?? "Queued", className: "state-done" };
}

/**
 * How a retro's filed issue is getting on, in words: "#301 at Build" (its
 * station's label), "#301 merged", or "#301 not on the line: <why>". Null
 * with no issue filed.
 */
export function retroFollowed(
  retro: FactoryRetro,
  stations: Pick<Station, "id" | "label">[],
): string | null {
  const followed = retro.followed;
  if (!retro.issue || !followed) return null;
  const issue = `#${retro.issue}`;
  if (followed.state === "merged") return `${issue} merged`;
  if (followed.state === "line") {
    const label = stations.find((s) => s.id === followed.station)?.label;
    return label ? `${issue} at ${label}` : `${issue} on the line`;
  }
  return `${issue} not on the line: ${followed.reason ?? "not added yet"}`;
}

/** How many items wait for the owner (an item can wait twice: once counted). */
export const waitingCount = (view: FactoryView): number =>
  (view.state?.items ?? []).filter((item) => itemState(item, view) === "you")
    .length;

/** "2 waiting for you · 3 in progress · 3 queued · 3 done", with "1 held" after in progress while a factory fix or the coordinator holds any. */
export function floorSummary(view: FactoryView, withWaiting = true): string {
  const counts = { you: 0, held: 0, agent: 0, queued: 0, done: 0 };
  for (const item of view.state?.items ?? []) counts[itemState(item, view)]++;
  return [
    ...(withWaiting ? [`${counts.you} waiting for you`] : []),
    `${counts.agent} in progress`,
    ...(counts.held ? [`${counts.held} held`] : []),
    `${counts.queued} queued`,
    `${counts.done} done`,
  ].join(" · ");
}

/**
 * The stations the floor draws: all of them, but an empty resting place
 * after the first (Dropped, with nothing dropped) is left out.
 */
export function floorStations(state: FactorySnapshot): Station[] {
  const firstTerminal = state.stations.find((station) => station.terminal);
  return state.stations.filter(
    (station) =>
      !station.terminal ||
      station === firstTerminal ||
      state.items.some((item) => item.station === station.id),
  );
}

/** The list's groups: nearest to done first, then where finished items rest. */
export function listOrder(stations: Station[]): Station[] {
  return [
    ...stations.filter((station) => !station.terminal).reverse(),
    ...stations.filter((station) => station.terminal),
  ];
}

/** Newest first: what a station shows, and a resting place trims. */
export const newestFirst = (items: FactoryItem[]): FactoryItem[] =>
  [...items].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

/** How many finished items a resting place shows before "Show N more". */
export const TERMINAL_SHOWN = 3;

// ----------------------------------------------------------- time and tokens

/** A length of time in its two largest units: "42m", "3h 10m", "2d 4h". */
export function compactDuration(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "<1m";
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const rest = minutes % 60;
  if (days) return hours ? `${days}d ${hours}h` : `${days}d`;
  if (hours) return rest ? `${hours}h ${rest}m` : `${hours}h`;
  return `${rest}m`;
}

/** A count in a few figures: 850, "3.4k", "850k", "3.4M". */
export function compactCount(count: number): string {
  const units = ["", "k", "M", "B"];
  let value = Math.max(0, count);
  let unit = 0;
  const shown = () =>
    unit === 0 || value >= 9.95
      ? Math.round(value)
      : Math.round(value * 10) / 10;
  // 999,950 is "1M", not "1000k".
  while (unit < units.length - 1 && shown() >= 1_000) {
    value /= 1_000;
    unit++;
  }
  return `${shown()}${units[unit]}`;
}

/** "850k tokens". */
export const tokensText = (tokens: number): string =>
  `${compactCount(tokens)} token${tokens === 1 ? "" : "s"}`;

/**
 * How long an item has run: from when it started to when it finished, or
 * to now while it is on the line. Null when the engine didn't say when it
 * started.
 */
export function itemDuration(
  item: Pick<FactoryItem, "startedAt" | "finishedAt">,
  now: number,
): string | null {
  if (!item.startedAt) return null;
  const end = item.finishedAt ? Date.parse(item.finishedAt) : now;
  return compactDuration(end - Date.parse(item.startedAt));
}

/**
 * The share of input tokens read from the cache, rounded down so 99.6% is
 * 99: cache reads over all input (fresh, cache writes and cache reads).
 */
export function cacheHitPercent(kinds: FactoryKinds): number {
  const all = kinds.input + kinds.cacheWrite + kinds.cacheRead;
  return all ? Math.floor((kinds.cacheRead * 100) / all) : 0;
}

/**
 * "600k in · 69k out · 93% cached": in is what wasn't read from the cache
 * (fresh input and cache writes).
 */
export const kindsText = (kinds: FactoryKinds): string =>
  `${compactCount(kinds.input + kinds.cacheWrite)} in · ${compactCount(
    kinds.output,
  )} out · ${cacheHitPercent(kinds)}% cached`;

/**
 * A card's meta line: "3h 10m · 600k in · 69k out · 93% cached", or
 * "3h 10m · 850k tokens" from an engine before kinds; null when there is
 * nothing to show.
 */
export function itemUsage(
  item: Pick<FactoryItem, "startedAt" | "finishedAt" | "tokens"> & {
    kinds?: FactoryKinds | null;
  },
  now: number,
): string | null {
  const parts = [
    itemDuration(item, now),
    item.kinds
      ? kindsText(item.kinds)
      : item.tokens === null || item.tokens === undefined
        ? null
        : tokensText(item.tokens),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

// ----------------------------------------------------------------- the floor

/** The floor's address with an item's sheet open over it. */
export const SHEET_PARAM = "item";

/** The item whose sheet a floor address opens, if any. */
export const sheetItem = (search: string): string | null =>
  new URLSearchParams(search).get(SHEET_PARAM) || null;

/** Whether each station is folded, where the owner chose: by station id. */
export type Folds = Record<string, boolean>;
export const foldsKey = (factory: string) => `kim:factory:folds:${factory}`;

/**
 * A station's fold when the owner hasn't chosen: a resting place (done,
 * dropped) and a station with nothing in it start folded.
 */
export const foldedByDefault = (
  station: Pick<Station, "terminal">,
  count: number,
): boolean => station.terminal || count === 0;

export const isFolded = (
  folds: Folds,
  station: Pick<Station, "id" | "terminal">,
  count: number,
): boolean => folds[station.id] ?? foldedByDefault(station, count);

/**
 * The owner's choices with a station folded or opened. A choice that is
 * the default again is forgotten, so the station follows its contents.
 */
export function withFold(
  folds: Folds,
  station: Pick<Station, "id" | "terminal">,
  count: number,
  folded: boolean,
): Folds {
  const next = { ...folds };
  if (folded === foldedByDefault(station, count)) delete next[station.id];
  else next[station.id] = folded;
  return next;
}

export function readFolds(
  factory: string,
  storage?: Pick<Storage, "getItem">,
): Folds {
  try {
    const value: unknown = JSON.parse(
      (storage ?? window.localStorage).getItem(foldsKey(factory)) ?? "{}",
    );
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    );
  } catch {
    // Blocked, or not what was written: the defaults, then.
    return {};
  }
}

export function writeFolds(
  factory: string,
  folds: Folds,
  storage?: Pick<Storage, "setItem">,
): void {
  try {
    (storage ?? window.localStorage).setItem(
      foldsKey(factory),
      JSON.stringify(folds),
    );
  } catch {
    // Not remembered: the fold still works for this visit.
  }
}

export type FloorView = "list" | "board";
export const FLOOR_VIEW_KEY = "kim:factory:floor";

/** The viewer's last choice of floor; the list when there is none. */
export function readFloorView(storage?: Pick<Storage, "getItem">): FloorView {
  try {
    const value = (storage ?? window.localStorage).getItem(FLOOR_VIEW_KEY);
    return value === "board" ? "board" : "list";
  } catch {
    // Storage can be blocked: the default view, then.
    return "list";
  }
}

export function writeFloorView(
  view: FloorView,
  storage?: Pick<Storage, "setItem">,
): void {
  try {
    (storage ?? window.localStorage).setItem(FLOOR_VIEW_KEY, view);
  } catch {
    // Not remembered: the switch still works for this visit.
  }
}

/** A phone always gets the list, whatever was chosen on a wider screen. */
export const shownFloorView = (chosen: FloorView, phone: boolean): FloorView =>
  phone ? "list" : chosen;

// -------------------------------------------------------------------- stages

/** The stages still to work, in the factory's order; finished ones apart. */
export function stageLists(view: Pick<FactoryView, "state" | "order">): {
  active: FactoryStage[];
  finished: FactoryStage[];
} {
  const stages = view.state?.stages ?? [];
  const byId = new Map(stages.map((stage) => [stage.id, stage]));
  const ordered = [
    ...view.order.flatMap((id) => byId.get(id) ?? []),
    // A stage the order doesn't name yet follows, in the engine's order.
    ...stages.filter((stage) => !view.order.includes(stage.id)),
  ];
  return {
    active: ordered.filter((stage) => stage.state !== "finished"),
    finished: ordered
      .filter((stage) => stage.state === "finished")
      .sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? "")),
  };
}

/** `order` with `id` moved `by` places; unchanged when it can't move. */
export function moveBy(order: string[], id: string, by: number): string[] {
  const from = order.indexOf(id);
  return from < 0 ? order : moveTo(order, id, from + by);
}

/** `order` with `id` at index `to`; unchanged when that isn't a place. */
export function moveTo(order: string[], id: string, to: number): string[] {
  const from = order.indexOf(id);
  if (from < 0 || to < 0 || to >= order.length || to === from) return order;
  const next = order.filter((known) => known !== id);
  next.splice(to, 0, id);
  return next;
}

export interface Box {
  top: number;
  height: number;
}

/**
 * Where a dragged row would land: it takes a neighbour's place once its
 * edge passes that neighbour's middle. `boxes` are the rows as they lay
 * when the drag began; `dy` is how far the pointer has moved since.
 */
export function dropIndex(boxes: Box[], from: number, dy: number): number {
  const dragged = boxes[from];
  if (!dragged) return from;
  const top = dragged.top + dy;
  const bottom = top + dragged.height;
  let index = from;
  for (let i = from - 1; i >= 0; i--) {
    const box = boxes[i]!;
    if (top < box.top + box.height / 2) index = i;
    else break;
  }
  for (let i = from + 1; i < boxes.length; i++) {
    const box = boxes[i]!;
    if (bottom > box.top + box.height / 2) index = i;
    else break;
  }
  return index;
}

export const sameOrder = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

export const stepsBuilt = (stage: FactoryStage) =>
  stage.steps.filter((step) => step.state === "built").length;

// "2 of 5 steps built", "0 of 1 step built".
export const builtOfWords = (built: number, total: number) =>
  `${built} of ${total} ${total === 1 ? "step" : "steps"} built`;

export const stepsBuiltWords = (stage: FactoryStage) =>
  builtOfWords(stepsBuilt(stage), stage.steps.length);

export const STEP_WORDS: Record<
  FactoryStage["steps"][number]["state"],
  string
> = {
  built: "built",
  building: "building now",
  pulled: "pulled forward",
  "not-built": "not built",
};

// --------------------------------------------------------------------- gates

/** The server's undo time (src/server/factories.ts `UNDO_MS`). */
export const UNDO_MS = 10_000;

/**
 * Milliseconds left to undo a decision. `decidedHere` is this device's
 * clock when the decision came back from the server: with it the count
 * doesn't depend on the two clocks agreeing.
 */
export function undoLeft(
  decision: Pick<FactoryDecision, "at" | "undoUntil">,
  now: number,
  decidedHere?: number,
): number {
  if (!decision.undoUntil) return 0;
  const span = Date.parse(decision.undoUntil) - Date.parse(decision.at);
  const deadline =
    decidedHere !== undefined
      ? decidedHere + span
      : Date.parse(decision.undoUntil);
  return Math.max(0, Math.min(UNDO_MS, deadline - now));
}

/** The owner's decision on a gate's round, if they made one. */
export const decisionFor = (
  view: Pick<FactoryView, "owner">,
  gate: Pick<FactoryGate, "id" | "round">,
  round = gate.round,
): FactoryDecision | undefined =>
  view.owner.decisions.find(
    (decision) => decision.gate === gate.id && decision.round === round,
  );

/** What a decision did, in a few words: the item page's gate badges. */
export function decisionWord(
  decision: FactoryDecision,
  gate?: FactoryGate,
): string {
  if (decision.decision === "approve") return "Approved";
  if (decision.decision === "changes") return "Asked changes";
  if (decision.decision === "another-round") return "Asked another round";
  if (decision.decision === "choose") {
    const chosen = gate?.decision?.options.find(
      (option) => option.id === decision.option,
    )?.label;
    return chosen ?? "Decided";
  }
  const label = gate?.mockup?.rounds
    .find((round) => round.round === decision.round)
    ?.options.find((option) => option.id === decision.option)?.label;
  return `Chose ${label ?? decision.option ?? "an option"}`;
}

/** What each kind of gate is called: a gate row, a heading's eyebrow. */
export const GATE_NAMES: Record<FactoryGate["type"], string> = {
  video: "Walkthrough",
  mockup: "Mockup",
  decision: "Decision",
};

/** The button that opens a gate an item waits at: "Decide" for a decision. */
export const gateAction = (
  thing: Pick<FactoryWaiting, "gateType" | "reason" | "approval">,
): string =>
  thing.approval
    ? "Approve"
    : thing.gateType === "decision"
      ? "Decide"
      : thing.reason;

/**
 * Why an item waits, when its row should say so: it is blocked, or it
 * waits at a decision (whose button only says "Decide"). A walkthrough's
 * or mockup's button says it already.
 */
export const waitingNote = (
  thing: Pick<FactoryWaiting, "gate" | "gateType" | "reason" | "approval">,
): string | undefined =>
  thing.approval
    ? `${capitalised(thing.approval.role)} needs approval: ${thing.approval.tool}`
    : !thing.gate || thing.gateType === "decision"
      ? thing.reason
      : undefined;

const capitalised = (text: string) =>
  text ? `${text[0]!.toUpperCase()}${text.slice(1)}` : text;

/** A waiting thing's key: an item can wait at a gate and for an approval at once. */
export const waitingKey = (
  thing: Pick<FactoryWaiting, "item" | "gate" | "approval">,
): string =>
  `${thing.item}:${thing.gate ?? ""}:${thing.approval?.requestId ?? ""}`;

type Choice = NonNullable<FactoryGate["decision"]>["options"][number];

/**
 * The option chosen on a decision gate's page, if any. Nothing is chosen
 * for the owner: the engine's primary option is only marked as suggested.
 */
export const chosenOption = (
  options: Choice[],
  picked: string | null,
): Choice | null => options.find((option) => option.id === picked) ?? null;

/** Whether a decision can be sent, and if not, what is missing. */
export function choiceReady(
  option: Choice | null,
  comment: string,
): { ready: boolean; missing: string | null } {
  if (!option) return { ready: false, missing: "Choose one of the options." };
  if (option.needsComment && !comment.trim())
    return {
      ready: false,
      missing: `"${option.label}" needs a comment saying why.`,
    };
  return { ready: true, missing: null };
}

/** 95 → "1:35". */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** What a walkthrough shows at a moment: the last scene that has begun. */
export function sceneAt(
  scenes: Array<{ at: number; text: string }>,
  seconds: number,
): string | null {
  let shown: string | null = null;
  for (const scene of [...scenes].sort((a, b) => a.at - b.at))
    if (scene.at <= seconds) shown = scene.text;
  return shown;
}

/** Comments in the order of the recording: part, then moment. */
export function commentOrder<T extends { part: string; seconds: number }>(
  comments: T[],
  parts: Array<{ id: string }>,
): T[] {
  const index = (part: string) => {
    const found = parts.findIndex((known) => known.id === part);
    return found < 0 ? parts.length : found;
  };
  return [...comments].sort(
    (a, b) => index(a.part) - index(b.part) || a.seconds - b.seconds,
  );
}

// ------------------------------------------------------------------- history

export type HistoryFilter = "all" | "yours" | "failures";

export const historyMatches = (event: HistoryEvent, filter: HistoryFilter) =>
  filter === "all" ||
  (filter === "yours" ? event.actor === "owner" : event.outcome === "fail");

/** How an event is drawn: the owner's, a failure, a pass, an agent's, or plain. */
export const eventKind = (event: HistoryEvent) =>
  event.actor === "owner"
    ? "you"
    : event.outcome === "fail"
      ? "fail"
      : event.outcome === "ok"
        ? "ok"
        : event.actor === "agent"
          ? "agent"
          : "plain";

/** An event's first paragraph, and the rest: the page boxes the rest. */
export function splitDetail(detail: string | null): {
  lead: string;
  rest: string;
} {
  const text = (detail ?? "").trim();
  const cut = text.search(/\n\s*\n/);
  return cut < 0
    ? { lead: text, rest: "" }
    : { lead: text.slice(0, cut), rest: text.slice(cut).trim() };
}

/** How long a lead may run before the rest folds away. */
export const LEAD_MAX = 280;

/**
 * What an event shows, and what folds under "Full finding": the engine's
 * summary when it sent one, with the whole detail folded; otherwise the
 * detail's first paragraph, or its first sentence when that paragraph is a
 * wall, with the whole detail folded.
 */
export function foldDetail(
  summary: string | null | undefined,
  detail: string | null,
): { lead: string; more: string } {
  const text = (detail ?? "").trim();
  const said = (summary ?? "").trim();
  if (said) return { lead: said, more: text === said ? "" : text };
  // A detail that opens with a heading ("## What passed") leads with the paragraph under it,
  // not the heading drawn as a title; the heading stays in the folded whole.
  const body = text.replace(/^(?:#{1,6}[ \t].*(?:\n|$)\s*)+/, "");
  const { lead, rest } = splitDetail(body);
  if (lead.length <= LEAD_MAX)
    return { lead, more: body === text ? rest : text };
  // Whole sentences while they fit; a first sentence too long is cut.
  const sentences = lead.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)\s*/g) ?? [lead];
  let first = "";
  for (const sentence of sentences) {
    if ((first + sentence).trim().length > LEAD_MAX) break;
    first += sentence;
  }
  first = first.trim() || `${lead.slice(0, LEAD_MAX).trimEnd()}…`;
  return { lead: first, more: text };
}

// --------------------------------------------------------------------- links

export const factoryUrl = (id: string) => `/f/${id}`;
export const stagesUrl = (id: string) => `/f/${id}/stages`;
export const backlogUrl = (id: string) => `/f/${id}/backlog`;
export const chatUrl = (id: string) => `/f/${id}/chat`;
export const itemUrl = (id: string, item: string) =>
  `/f/${id}/items/${encodeURIComponent(item)}`;
// A stage's page, at one of its steps when `step` is given.
export const stageUrl = (id: string, stage: string, step?: string) =>
  `/f/${id}/stages/${encodeURIComponent(stage)}${step ? `#step-${encodeURIComponent(step)}` : ""}`;
/** The snapshot's Backlog (none from an engine before it). */
export const backlogOf = (view: FactoryView): FactoryBacklogEntry[] =>
  view.state?.backlog ?? [];

/** A project that runs from GitHub issues, not stages: its floor links the Backlog. */
export const runsFromIssues = (view: FactoryView): boolean =>
  !!view.state && view.state.stages.length === 0;

export const BACKLOG_GROUPS = [
  { kind: "bug", name: "Bugs", id: "bugs", words: ["bug", "bugs"] },
  {
    kind: "factory",
    name: "Factory fixes",
    id: "fixes",
    words: ["factory fix", "factory fixes"],
  },
  {
    kind: "change",
    name: "Changes",
    id: "changes",
    words: ["change", "changes"],
  },
  { kind: "step", name: "Stage steps", id: "steps", words: ["step", "steps"] },
] as const;

/**
 * The Backlog as the feed groups it, each entry with its place in the whole
 * order (from 1); an empty group is left out.
 */
export function backlogGroups(backlog: FactoryBacklogEntry[]) {
  const placed = backlog.map((entry, at) => ({ entry, place: at + 1 }));
  return BACKLOG_GROUPS.map((group) => ({
    ...group,
    entries: placed.filter(({ entry }) => entry.kind === group.kind),
  })).filter((group) => group.entries.length > 0);
}

/** The entry the factory adds next: the first that waits on nothing. */
export const nextInBacklog = (
  backlog: FactoryBacklogEntry[],
): FactoryBacklogEntry | null => backlog.find((entry) => !entry.waits) ?? null;

// An item's source as its stage and step ("Stage 91, step 3"), or null.
export function stageStepOf(
  source: string | null | undefined,
): { stage: string; step: string } | null {
  const m = /^Stage (\S+), step (\S+)$/.exec(source ?? "");
  return m ? { stage: m[1]!, step: m[2]! } : null;
}
// A spec's link, resolved against the spec's own address on GitHub.
export function resolveSpecLink(
  href: string | undefined,
  base: string | null,
): string | undefined {
  if (!href) return undefined;
  if (href.startsWith("#") && !base) return href;
  try {
    const url = base ? new URL(href, base) : new URL(href);
    return /^(https?|mailto):$/.test(url.protocol) ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}
/** The floor with an item's sheet open: what a click on an item opens. */
export const sheetUrl = (id: string, item: string) =>
  `/f/${id}?${SHEET_PARAM}=${encodeURIComponent(item)}`;
export const gateUrl = (id: string, gate: string) =>
  `/f/${id}/gates/${encodeURIComponent(gate)}`;
export const sessionUrl = (id: string, session: string) =>
  `/f/${id}/sessions/${encodeURIComponent(session)}`;

export type FactoryRoute =
  | { page: "floor"; factory: string }
  | { page: "stages"; factory: string }
  | { page: "backlog"; factory: string }
  | { page: "chat"; factory: string }
  | { page: "stage"; factory: string; stage: string }
  | { page: "item"; factory: string; item: string }
  | { page: "gate"; factory: string; gate: string }
  | { page: "session"; factory: string; session: string };

/** The factory page a path names, or null when it names none. */
export function parseRoute(pathname: string): FactoryRoute | null {
  const parts = pathname.split("/").filter(Boolean).map(safeDecode);
  if (parts[0] !== "f" || !parts[1]) return null;
  const factory = parts[1];
  if (parts.length === 2) return { page: "floor", factory };
  if (parts.length === 3 && parts[2] === "stages")
    return { page: "stages", factory };
  if (parts.length === 3 && parts[2] === "backlog")
    return { page: "backlog", factory };
  if (parts.length === 3 && parts[2] === "chat")
    return { page: "chat", factory };
  if (parts.length === 4 && parts[2] === "stages")
    return { page: "stage", factory, stage: parts[3]! };
  if (parts.length === 4 && parts[2] === "items")
    return { page: "item", factory, item: parts[3]! };
  if (parts.length === 4 && parts[2] === "gates")
    return { page: "gate", factory, gate: parts[3]! };
  if (parts.length === 4 && parts[2] === "sessions")
    return { page: "session", factory, session: parts[3]! };
  return null;
}

function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** A link the engine sent is followed only when it is a web address. */
export const safeHref = (url: string | null | undefined): string | undefined =>
  url && /^https?:\/\//i.test(url) ? url : undefined;

// ------------------------------------------------------------------ sessions

/** A session's state, as its badge says it. */
export function sessionBadge(
  session: Pick<FactorySession, "state" | "pendingApproval">,
): {
  label: string;
  className: string;
} {
  if (
    session.pendingApproval &&
    session.state !== "ended" &&
    session.state !== "lost"
  )
    return { label: "Needs approval", className: "state-you" };
  if (session.state === "live")
    return { label: "Working", className: "state-agent" };
  if (session.state === "stopped")
    return { label: "Stopped", className: "state-done" };
  if (session.state === "lost")
    return { label: "Lost", className: "state-fail" };
  return { label: "Ended", className: "state-done" };
}

/** An item's sessions, newest first. */
export const itemSessions = (
  view: Pick<FactoryView, "sessions">,
  item: string,
): FactorySession[] =>
  (view.sessions ?? []).filter((session) => session.item === item);

type Json = Record<string, unknown>;

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: Json) =>
      block?.type === "text" && typeof block.text === "string"
        ? block.text
        : block?.type === "image"
          ? "[image]"
          : "",
    )
    .filter(Boolean)
    .join("\n");
};

const SUMMARY_FIELDS = [
  "command",
  "file_path",
  "path",
  "pattern",
  "url",
  "query",
  "description",
  "prompt",
  "skill",
];

/** A tool call in a few words: its command, file or pattern. */
export function toolSummary(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const fields = input as Json;
  const found =
    SUMMARY_FIELDS.map((name) => fields[name]).find(
      (value) => typeof value === "string" && value.trim(),
    ) ??
    Object.values(fields).find(
      (value) => typeof value === "string" && value.trim(),
    );
  const text = typeof found === "string" ? found.trim().split("\n")[0]! : "";
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
}

const pretty = (value: unknown) => {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

/** Live lines into the ones held: each line has its place, so repeats land once. */
export function mergeLines(
  held: Array<string | undefined>,
  from: number,
  lines: string[],
): Array<string | undefined> {
  const next = held.slice();
  lines.forEach((line, index) => {
    next[from + index] = line;
  });
  return next;
}

/** How many lines from the start are held without a gap. */
export function heldThrough(lines: Array<string | undefined>): number {
  let count = 0;
  while (count < lines.length && lines[count] !== undefined) count++;
  return count;
}

// ------------------------------------------------------------ the chat view

/** A line of a diff: kept, removed or added. */
export interface DiffLine {
  kind: "same" | "del" | "ins";
  text: string;
}

/** A tool call as the session page draws it: each tool its own way. */
export interface ChatTool {
  kind: "tool";
  key: string;
  id: string;
  name: string;
  /** How the page draws it. */
  shape: "bash" | "read" | "edit" | "todo" | "agent" | "other";
  /** A few words: the command, the file, the pattern. */
  summary: string;
  /** Bash: the command. */
  command: string | null;
  /** Read, Edit, Write: the file. */
  path: string | null;
  /** Edit, Write: the change, line by line. */
  diff: DiffLine[] | null;
  /** TodoWrite: the checklist. */
  todos: Array<{ content: string; done: boolean }> | null;
  /** A subagent: what it was asked to do, and its own words and calls. */
  description: string | null;
  children: ChatInner[] | null;
  /** An unknown tool's input, folded. */
  input: string;
  output: string | null;
  error: boolean;
  /** Refused permission (an error after a permission request, or said so). */
  refused: boolean;
  // The answer to its permission request, when the relay recorded one.
  decision: ChatDecision | null;
}

// Who allowed or refused a call, and why (a refusal's reason).
export interface ChatDecision {
  allowed: boolean;
  by: "owner" | "orca";
  reason: string | null;
}

// A call's decision in a few words: "Allowed by you", "Refused in Orca".
export const decisionWords = (decision: ChatDecision) =>
  `${decision.allowed ? "Allowed" : "Refused"} ${decision.by === "owner" ? "by you" : "in Orca"}`;

/** What sits inside a step, or a subagent's fold. */
export type ChatInner =
  | ChatTool
  | { kind: "thinking"; key: string; text: string }
  | { kind: "assistant"; key: string; text: string };

export interface ChatStep {
  kind: "step";
  key: string;
  entries: ChatInner[];
  tools: ChatTool[];
  /** What it did, in a few words ("Searched the code"). */
  did: string;
  /** "4 commands", "3 calls". */
  count: string;
  failed: number;
  refused: number;
}

/** One row of the session page's chat. */
export type ChatItem =
  | { kind: "user"; key: string; text: string }
  | { kind: "assistant"; key: string; text: string }
  | { kind: "thinking"; key: string; text: string }
  | ChatStep
  | { kind: "stop"; key: string; text: string };

/** A thought's first sentence: the rest is not shown. */
export function firstSentence(text: string): string {
  const flat = text.trim().replace(/\s+/g, " ");
  const end = flat.search(/[.!?](\s|$)/);
  const sentence = end >= 0 ? flat.slice(0, end + 1) : flat;
  return sentence.length > 200 ? `${sentence.slice(0, 199)}…` : sentence;
}

const SEARCHING = /^\s*(grep|rg|ag|ack|find|fd|git grep|git log -S)\b/;

/** What a tool call did, as a step's line says it. */
function didWords(tool: ChatTool): string {
  switch (tool.name) {
    case "Bash":
      return SEARCHING.test(tool.command ?? "")
        ? "Searched the code"
        : "Ran commands";
    case "Grep":
    case "Glob":
    case "LS":
      return "Searched the code";
    case "Read":
    case "NotebookRead":
      return "Read files";
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return "Changed files";
    case "TodoWrite":
      return "Updated the plan";
    case "Agent":
    case "Task":
      return "Asked a subagent";
    case "WebFetch":
    case "WebSearch":
      return "Looked on the web";
    default:
      return "Used tools";
  }
}

const sentenceList = (parts: string[]) => {
  const words = parts.map((part, at) =>
    at === 0 ? part : part[0]!.toLowerCase() + part.slice(1),
  );
  return words.length <= 1
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
};

function stepOf(key: string, entries: ChatInner[]): ChatStep {
  const tools = entries.filter(
    (entry): entry is ChatTool => entry.kind === "tool",
  );
  const did = sentenceList([...new Set(tools.map(didWords))]);
  const n = tools.length;
  const noun = tools.every((tool) => tool.name === "Bash") ? "command" : "call";
  return {
    kind: "step",
    key,
    entries,
    tools,
    did,
    count: `${n} ${noun}${n === 1 ? "" : "s"}`,
    refused: tools.filter((tool) => tool.refused).length,
    failed: tools.filter((tool) => tool.error && !tool.refused).length,
  };
}

/** Old and new text as lines removed and added, the lines they share kept. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const old = before === "" ? [] : before.split("\n");
  const neu = after === "" ? [] : after.split("\n");
  let head = 0;
  while (head < old.length && head < neu.length && old[head] === neu[head])
    head++;
  let tail = 0;
  while (
    tail < old.length - head &&
    tail < neu.length - head &&
    old[old.length - 1 - tail] === neu[neu.length - 1 - tail]
  )
    tail++;
  const same = (text: string): DiffLine => ({ kind: "same", text });
  return [
    ...old.slice(0, head).map(same),
    ...old
      .slice(head, old.length - tail)
      .map((text): DiffLine => ({ kind: "del", text })),
    ...neu
      .slice(head, neu.length - tail)
      .map((text): DiffLine => ({ kind: "ins", text })),
    ...old.slice(old.length - tail).map(same),
  ];
}

const str = (value: unknown) => (typeof value === "string" ? value : null);

// The words Claude Code itself opens a refused call's result with: the permission prompt's
// "No", or a rule or mode that denies the tool. A command's own error ("Permission denied",
// "connection refused") is a failure, not a refusal, so only the result's opening counts.
const REFUSAL =
  /^\s*(?:<tool_use_error>\s*)?(?:The user doesn't want to (?:proceed|take this action)|The tool use was rejected|Permission to use \S+(?: [^\n]*?)? (?:has been|was) denied)/i;

function toolOf(block: Json, key: string): ChatTool {
  const name = String(block.name ?? "Tool");
  const input = (
    block.input && typeof block.input === "object" ? block.input : {}
  ) as Json;
  const tool: ChatTool = {
    kind: "tool",
    key,
    id: String(block.id ?? ""),
    name,
    shape: "other",
    summary: toolSummary(input),
    command: null,
    path: null,
    diff: null,
    todos: null,
    description: null,
    children: null,
    input: pretty(input),
    output: null,
    error: false,
    refused: false,
    decision: null,
  };
  const path = str(input.file_path) ?? str(input.notebook_path);
  if (name === "Bash") {
    tool.shape = "bash";
    tool.command = str(input.command) ?? "";
  } else if (name === "Read" && path) {
    tool.shape = "read";
    tool.path = path;
  } else if ((name === "Edit" || name === "MultiEdit") && path) {
    tool.shape = "edit";
    tool.path = path;
    const edits = Array.isArray(input.edits)
      ? (input.edits as Json[])
      : [input];
    tool.diff = edits.flatMap((edit) =>
      lineDiff(str(edit?.old_string) ?? "", str(edit?.new_string) ?? ""),
    );
  } else if (name === "Write" && path) {
    tool.shape = "edit";
    tool.path = path;
    tool.diff = lineDiff("", str(input.content) ?? "");
  } else if (name === "TodoWrite" && Array.isArray(input.todos)) {
    tool.shape = "todo";
    tool.todos = (input.todos as Json[]).map((todo) => ({
      content: String(todo?.content ?? ""),
      done: todo?.status === "completed",
    }));
  } else if (name === "Agent" || name === "Task") {
    tool.shape = "agent";
    tool.description =
      str(input.description) ?? toolSummary({ prompt: input.prompt });
    tool.children = [];
  }
  return tool;
}

/**
 * The session page's chat from its stream-json lines: the prompt and the
 * owner's replies, the agent's words, a thought's first sentence, and its
 * tool calls in steps (the runs of the main session's calls between words);
 * a subagent's own lines sit inside its call.
 */
export function chat(lines: Array<string | undefined>): ChatItem[] {
  const items: ChatItem[] = [];
  const tools = new Map<string, ChatTool>();
  const asked: Array<{
    name: string;
    input: string;
    id: string | null;
    request: string;
    decision: ChatDecision | null;
  }> = [];
  let step: { key: string; entries: ChatInner[] } | null = null;
  const close = () => {
    if (step) items.push(stepOf(step.key, step.entries));
    step = null;
  };
  const open = (key: string) => (step ??= { key: `s${key}`, entries: [] });
  lines.forEach((line, index) => {
    if (!line) return;
    let message: Json;
    try {
      message = JSON.parse(line) as Json;
    } catch {
      return;
    }
    const inner = (message.message ?? {}) as Json;
    const parent = str(message.parent_tool_use_id);
    // A subagent's line goes inside its call, or nowhere.
    const fold = parent ? tools.get(parent)?.children : null;
    if (parent && !fold && message.type !== "user") return;
    if (message.type === "control_request") {
      const request = (message.request ?? {}) as Json;
      if (request.subtype === "can_use_tool")
        asked.push({
          name: String(request.tool_name ?? ""),
          input: JSON.stringify(request.input ?? null),
          id: str(request.tool_use_id),
          request: String(message.request_id ?? ""),
          decision: null,
        });
      return;
    }
    // The relay's record of how a permission request was answered.
    if (message.type === "permission_decision") {
      const ask = asked.find(
        (one) => one.request && one.request === str(message.request_id),
      );
      if (ask)
        ask.decision = {
          allowed: message.behavior === "allow",
          by: message.by === "orca" ? "orca" : "owner",
          reason: str(message.message)?.trim() || null,
        };
      return;
    }
    if (message.type === "user") {
      const content = inner.content;
      if (Array.isArray(content))
        for (const block of content as Json[])
          if (block?.type === "tool_result") {
            const tool = tools.get(String(block.tool_use_id ?? ""));
            if (!tool) continue;
            tool.output = pretty(
              typeof block.content === "string" || !Array.isArray(block.content)
                ? (block.content ?? "")
                : textOf(block.content),
            );
            tool.error = block.is_error === true;
            const sent = JSON.stringify(JSON.parse(tool.input));
            const ask = asked.find(
              (one) =>
                one.id === tool.id ||
                (!one.id && one.name === tool.name && one.input === sent),
            );
            tool.decision = ask?.decision ?? null;
            if (tool.error)
              tool.refused =
                (tool.decision ? !tool.decision.allowed : !!ask) ||
                REFUSAL.test(tool.output);
          }
      if (parent) return;
      const text = Array.isArray(content)
        ? textOf(
            (content as Json[]).filter(
              (block) => block?.type !== "tool_result",
            ),
          )
        : textOf(content);
      if (text.trim()) {
        close();
        items.push({ kind: "user", key: `u${index}`, text });
      }
      return;
    }
    if (message.type === "assistant" && Array.isArray(inner.content)) {
      (inner.content as Json[]).forEach((block, at) => {
        const key = `${index}.${at}`;
        if (block?.type === "thinking" && typeof block.thinking === "string") {
          const text = firstSentence(block.thinking);
          if (!text) return;
          const entry = { kind: "thinking" as const, key: `k${key}`, text };
          if (fold) fold.push(entry);
          else if (step) step.entries.push(entry);
          else items.push(entry);
        }
        if (
          block?.type === "text" &&
          typeof block.text === "string" &&
          block.text.trim()
        ) {
          const entry = {
            kind: "assistant" as const,
            key: `a${key}`,
            text: block.text,
          };
          if (fold) fold.push(entry);
          else {
            close();
            items.push(entry);
          }
        }
        if (block?.type === "tool_use") {
          const tool = toolOf(block, `t${key}`);
          tools.set(tool.id, tool);
          if (fold) fold.push(tool);
          else open(key).entries.push(tool);
        }
      });
      return;
    }
    if (message.type === "result" && !parent) {
      close();
      items.push({
        kind: "stop",
        key: `r${index}`,
        text:
          message.subtype === "success"
            ? "Turn ended"
            : `Turn ended: ${String(message.subtype ?? "stopped").replace(/_/g, " ")}`,
      });
    }
  });
  close();
  return items;
}

/** The status line's figures, from the session's lines. */
export interface SessionFigures {
  /** The latest `result`'s running total, in dollars. */
  cost: number | null;
  /** Tokens in the main session's latest message: its context. */
  context: number | null;
  /** The model's id, as Claude Code names it. */
  model: string | null;
}

export function sessionFigures(
  lines: Array<string | undefined>,
): SessionFigures {
  const figures: SessionFigures = { cost: null, context: null, model: null };
  for (const line of lines) {
    if (!line) continue;
    let message: Json;
    try {
      message = JSON.parse(line) as Json;
    } catch {
      continue;
    }
    if (message.type === "system" && message.subtype === "init")
      figures.model = str(message.model) ?? figures.model;
    if (message.type === "result" && typeof message.total_cost_usd === "number")
      figures.cost = message.total_cost_usd;
    if (message.type === "assistant" && !message.parent_tool_use_id) {
      const inner = (message.message ?? {}) as Json;
      figures.model = str(inner.model) ?? figures.model;
      const usage = inner.usage as Json | undefined;
      if (usage && typeof usage === "object") {
        const count = (name: string) =>
          typeof usage[name] === "number" ? (usage[name] as number) : 0;
        figures.context =
          count("input_tokens") +
          count("cache_read_input_tokens") +
          count("cache_creation_input_tokens");
      }
    }
  }
  return figures;
}

const FAMILIES = ["opus", "sonnet", "haiku", "fable", "mythos"];

/** A model's id as a person reads it: `claude-opus-5-5` → "Opus 5.5". */
export function modelName(id: string): string {
  const parts = id
    .toLowerCase()
    .replace(/\[.*\]$/, "")
    .replace(/^claude-/, "")
    .split(/[-_]/)
    .filter((part) => part && !/^\d{8}$/.test(part) && part !== "latest");
  const family = parts.find((part) => FAMILIES.includes(part));
  const version = parts.filter((part) => /^\d{1,2}$/.test(part)).join(".");
  if (!family)
    return (
      parts
        .filter((part) => !/^\d+$/.test(part))
        .map((part) => part[0]!.toUpperCase() + part.slice(1))
        .join(" ") || "Claude"
    );
  const name = family[0]!.toUpperCase() + family.slice(1);
  return version ? `${name} ${version}` : name;
}

/** A span of time as the status line says it: 12s, 1m 05s, 2h 03m. */
export function clockText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${pad(seconds % 60)}s`;
  return `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`;
}

/** Tokens in thousands: 52,000 → "52k". */
export const thousands = (tokens: number) =>
  `${Math.max(0, Math.round(tokens / 1000)).toLocaleString("en")}k`;

/** Whether a stream-json line is the main session's finished text: it ends the typing. */
export function endsTyping(line: string): boolean {
  try {
    const message = JSON.parse(line) as Json;
    if (message.type === "result") return true;
    if (message.type !== "assistant" || message.parent_tool_use_id)
      return false;
    const content = ((message.message ?? {}) as Json).content;
    return (
      Array.isArray(content) &&
      content.some((block: Json) => block?.type === "text")
    );
  } catch {
    return false;
  }
}
