/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FactorySnapshotSchema,
  type FactoryDecision,
  type FactorySnapshot,
  type FactoryBacklogEntry,
  type FactoryView,
} from "../src/shared/factory.js";
import { Floor } from "../src/web/factory/Floor.js";
import { Gate } from "../src/web/factory/Gate.js";
import { Item } from "../src/web/factory/Item.js";
import { Session } from "../src/web/factory/Session.js";
import type { FactorySession } from "../src/shared/factorySessions.js";
import { gzipSync } from "node:zlib";
import {
  choiceReady,
  compactCount,
  compactDuration,
  foldsKey,
  isFolded,
  itemDuration,
  itemUsage,
  kindsText,
  cacheHitPercent,
  readFolds,
  sheetItem,
  sheetUrl,
  tokensText,
  withFold,
  writeFolds,
  chosenOption,
  clock,
  commentOrder,
  decisionWord,
  deployView,
  gateAction,
  dropIndex,
  eventKind,
  FLOOR_VIEW_KEY,
  factoryParallelView,
  factoryStations,
  floorFactories,
  floorStations,
  floorSummary,
  itemsOfFactory,
  historyMatches,
  itemState,
  lineView,
  parallelPreview,
  parallelView,
  listOrder,
  heldThrough,
  heldOn,
  itemBadge,
  waitingCount,
  mergeLines,
  sessionBadge,
  toolSummary,
  chat,
  decisionWords,
  sessionFigures,
  modelName,
  clockText,
  thousands,
  lineDiff,
  firstSentence,
  moveBy,
  moveTo,
  parseRoute,
  readFloorView,
  safeHref,
  sceneAt,
  shownFloorView,
  foldDetail,
  splitDetail,
  stageLists,
  undoLeft,
  UNDO_MS,
  waitingNote,
  writeFloorView,
} from "../src/web/factory/logic.js";
import { StageOrder } from "../src/web/factory/StageOrder.js";
import { Backlog } from "../src/web/factory/Backlog.js";
import { Stage } from "../src/web/factory/Stage.js";
import { Home } from "../src/web/Home.js";

const EXAMPLE: FactorySnapshot = FactorySnapshotSchema.parse(
  JSON.parse(readFileSync(resolve("docs/factory/example-state.json"), "utf8")),
);

/** The example as the service would send it: both gated items wait. */
function example(overrides: Partial<FactoryView> = {}): FactoryView {
  const state = structuredClone(EXAMPLE);
  return {
    id: "fac",
    title: "Composable OS",
    kid: null,
    url: "http://localhost/f/fac",
    project: {
      id: "p",
      key: "github.com/example/app",
      name: "Composable OS",
      color: "#1f8a4c",
    },
    line: state.line,
    ownerLine: null,
    current: { id: "91", title: "Stage 91: Trades setup", built: 4, total: 7 },
    counts: { items: state.items.length, byStation: {} },
    waiting: state.items.flatMap((item) => {
      if (!item.waiting) return [];
      const gate = state.gates.find((known) => known.id === item.waiting!.gate);
      return [
        {
          item: item.id,
          title: item.title,
          station: item.station,
          reason: item.waiting.reason,
          since: item.waiting.since,
          gate: gate?.id ?? null,
          gateType: gate?.type ?? null,
          options: gate?.decision?.options.length ?? null,
          pick: null,
          question: gate?.decision?.question ?? null,
          approval: null,
        },
      ];
    }),
    pushedAt: "2026-12-03T03:30:00Z",
    lastActivity: "2026-12-03T03:30:00Z",
    state,
    order: state.stages.map((stage) => stage.id),
    owner: { ranking: null, comments: [], decisions: [] },
    webhook: { configured: false, lastDelivery: null, lastEvent: null },
    engine: { watching: false, seenAt: null },
    sessions: [],
    createdAt: "2026-11-01T00:00:00Z",
    ...overrides,
  };
}

// --------------------------------------------------------------------- logic

describe("the stage order", () => {
  it("moves a stage by one place, and not past either end", () => {
    const order = ["91", "89", "78", "86"];
    expect(moveBy(order, "78", -1)).toEqual(["91", "78", "89", "86"]);
    expect(moveBy(order, "78", 1)).toEqual(["91", "89", "86", "78"]);
    expect(moveBy(order, "91", -1)).toBe(order);
    expect(moveBy(order, "86", 1)).toBe(order);
    expect(moveBy(order, "nope", 1)).toBe(order);
  });

  it("drops a stage at a place", () => {
    const order = ["91", "89", "78", "86"];
    expect(moveTo(order, "86", 0)).toEqual(["86", "91", "89", "78"]);
    expect(moveTo(order, "91", 2)).toEqual(["89", "78", "91", "86"]);
    expect(moveTo(order, "91", 9)).toBe(order);
  });

  it("finds where a dragged row lands: past a neighbour's middle", () => {
    const boxes = [
      { top: 0, height: 100 },
      { top: 108, height: 60 },
      { top: 176, height: 60 },
    ];
    expect(dropIndex(boxes, 2, 0)).toBe(2);
    // Its top edge isn't above the middle of the row before it yet.
    expect(dropIndex(boxes, 2, -30)).toBe(2);
    expect(dropIndex(boxes, 2, -50)).toBe(1);
    expect(dropIndex(boxes, 2, -160)).toBe(0);
    expect(dropIndex(boxes, 0, 40)).toBe(1);
    expect(dropIndex(boxes, 0, 400)).toBe(2);
  });

  it("lists unfinished stages in the factory's order, finished ones apart", () => {
    const view = example({ order: ["78", "91", "89", "86", "88", "87"] });
    const { active, finished } = stageLists(view);
    expect(active.map((stage) => stage.id)).toEqual(["78", "91", "89", "86"]);
    expect(finished.map((stage) => stage.id)).toEqual(["88", "87"]);
    // A stage the order doesn't name yet still shows, after the rest.
    expect(
      stageLists(example({ order: ["89"] })).active.map((stage) => stage.id),
    ).toEqual(["89", "91", "78", "86"]);
  });
});

describe("the floor's view", () => {
  afterEach(() => localStorage.clear());

  it("is the list until the viewer chooses the board, and remembers", () => {
    expect(readFloorView()).toBe("list");
    writeFloorView("board");
    expect(localStorage.getItem(FLOOR_VIEW_KEY)).toBe("board");
    expect(readFloorView()).toBe("board");
    localStorage.setItem(FLOOR_VIEW_KEY, "sideways");
    expect(readFloorView()).toBe("list");
  });

  it("works when storage is blocked", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readFloorView(blocked)).toBe("list");
    expect(() => writeFloorView("board", blocked)).not.toThrow();
  });

  it("is always the list on a phone", () => {
    expect(shownFloorView("board", true)).toBe("list");
    expect(shownFloorView("board", false)).toBe("board");
  });

  it("sorts items into who has them, and stations nearest done first", () => {
    const view = example();
    const state = (id: string) =>
      itemState(
        view.state!.items.find((item) => item.id === id)!,
        view,
      );
    expect(state("F-112")).toBe("you");
    expect(state("F-109")).toBe("agent");
    expect(state("F-117")).toBe("queued");
    expect(state("F-107")).toBe("done");
    expect(floorSummary(view)).toBe(
      "3 waiting for you · 2 in progress · 3 queued · 3 done",
    );
    // Decided, so no longer the owner's, though the engine hasn't moved it.
    expect(itemState(view.state!.items[0]!, { ...view, waiting: [] })).toBe(
      "agent",
    );
    const stations = floorStations(view.state!);
    expect(stations.map((station) => station.id)).not.toContain("dropped");
    expect(listOrder(stations).map((station) => station.id)).toEqual([
      "merge",
      "ci-fix",
      "ci",
      "walkthrough",
      "design",
      "verify",
      "build",
      "mockup",
      "contract",
      "queued",
      "done",
    ]);
  });
});

// F-109 (at CI fix, an agent's) held with the class given, as the server sends it: a factory or
// spec hold isn't in `waiting`.
function heldView(cls: "factory" | "spec" | "product"): FactoryView {
  const base = example();
  const state = structuredClone(base.state!);
  const item = state.items.find((known) => known.id === "F-109")!;
  item.waiting = {
    reason: "the e2e browser can't start in the sandbox",
    since: "2026-12-03T03:20:00Z",
    gate: null,
    class: cls,
    repeat: false,
    prevent: "Run the browser outside the session's sandbox",
    issues: cls === "factory" ? [58] : [],
    behind: [],
  };
  item.activity = `${
    cls === "factory"
      ? "With the coordinator: a factory fix"
      : cls === "spec"
        ? "Waiting on the coordinator"
        : "Blocked"
  }: the e2e browser can't start in the sandbox`;
  return example({
    state,
    waiting:
      cls === "product"
        ? [
            ...base.waiting,
            {
              ...base.waiting[0]!,
              item: "F-109",
              title: item.title,
              station: item.station,
              reason: item.waiting.reason,
              gate: null,
              gateType: null,
              options: null,
              question: null,
            },
          ]
        : base.waiting,
  });
}

describe("a held item", () => {
  it("is held, on whom its class says, not an agent's and not the owner's", () => {
    for (const [cls, on] of [
      ["factory", "With the coordinator: a factory fix"],
      ["spec", "Waiting on the coordinator"],
    ] as const) {
      const view = heldView(cls);
      const item = view.state!.items.find((known) => known.id === "F-109")!;
      expect(heldOn(item)).toBe(on);
      expect(itemState(item, view)).toBe("held");
      expect(itemBadge(item, view)).toEqual({
        label: on,
        className: "state-held",
      });
      // Not counted as in progress, nor as waiting for you.
      expect(floorSummary(view)).toBe(
        "3 waiting for you · 1 in progress · 1 held · 3 queued · 3 done",
      );
      expect(waitingCount(view)).toBe(3);
    }
  });

  it("is still the owner's when the hold is a product choice", () => {
    const view = heldView("product");
    const item = view.state!.items.find((known) => known.id === "F-109")!;
    expect(heldOn(item)).toBeNull();
    expect(itemState(item, view)).toBe("you");
    expect(floorSummary(view)).toBe(
      "4 waiting for you · 1 in progress · 3 queued · 3 done",
    );
  });

  it("says so on its card and row, with no agent's dot, and on its page", async () => {
    view = heldView("spec");
    render(<Floor factory="fac" />);
    await screen.findByRole("region", { name: "Waiting for you" });
    expect(
      screen.getByText("1 in progress · 1 held · 3 queued · 3 done"),
    ).toBeInTheDocument();
    const row = screen
      .getByRole("link", {
        name: "Setup skips an entry whose pack the client lacks",
      })
      .closest(".floor-row")!;
    expect(row).toHaveClass("held");
    expect(
      within(row as HTMLElement).getByText("Waiting on the coordinator"),
    ).toHaveClass("state-held");
    fireEvent.click(screen.getByRole("button", { name: "Board" }));
    const card = screen
      .getByRole("link", {
        name: "Setup skips an entry whose pack the client lacks",
      })
      .closest(".item-card")!;
    expect(card).toHaveClass("held");
    expect(
      within(card as HTMLElement).getByText("Waiting on the coordinator"),
    ).toHaveClass("state-held");
    expect(
      within(card as HTMLElement).queryByRole("img", {
        name: "An agent is working on this",
      }),
    ).toBeNull();
    cleanup();
    view = heldView("factory");
    render(<Item factory="fac" item="F-109" />);
    expect(
      await screen.findByText("With the coordinator: a factory fix", {
        selector: ".state-badge",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Agent working")).toBeNull();
  });
});

describe("the number at a time", () => {
  const stations = [
    { id: "queued", label: "Backlog", terminal: false },
    { id: "build", label: "Build", terminal: false },
    { id: "done", label: "Done", terminal: true },
  ];
  const items = (running: number, queued: number, done = 2) =>
    [
      ...Array(running).fill("build"),
      ...Array(queued).fill("queued"),
      ...Array(done).fill("done"),
    ].map((station, n) => ({ id: `i${n}`, station }));
  const at = (parallel: number, since: string | null, running = 3) => ({
    line: { ...EXAMPLE.line, parallel, parallelSince: since },
    state: {
      stations,
      items: items(running, 6),
      machine: { pools: [], sessions: { busy: 18, max: 20 } },
    } as never,
  });
  it("is pending while the owner's number is newer than the engine's", () => {
    const owner = { to: 5, at: "2026-12-03T04:00:00Z" };
    expect(
      parallelView({ ...at(3, "2026-12-03T03:00:00Z"), ownerParallel: owner }),
    ).toMatchObject({ now: 3, pending: 5, wanted: 5, running: 3, backlog: 6 });
    expect(
      parallelView({ ...at(3, null), ownerParallel: owner })?.pending,
    ).toBe(5);
    // The machine's own `factory parallel`, newer, wins.
    expect(
      parallelView({ ...at(3, "2026-12-03T05:00:00Z"), ownerParallel: owner }),
    ).toMatchObject({ pending: null, wanted: 3 });
    // Taken.
    expect(
      parallelView({ ...at(5, "2026-12-03T04:00:01Z"), ownerParallel: owner })
        ?.pending,
    ).toBeNull();
    expect(parallelView({ line: null, state: null })).toBeNull();
  });
  it("counts how many must finish while more run than the number", () => {
    expect(parallelView(at(3, null, 5))?.draining).toBe(2);
    expect(parallelView(at(3, null, 3))?.draining).toBeNull();
  });
  it("names the machine's cap when it is lower than the number", () => {
    const view = at(6, null, 4);
    (view.state as { machine: unknown }).machine = {
      pools: [],
      sessions: { busy: 4, max: 4 },
    };
    expect(parallelView(view)?.machineCap).toBe(4);
    expect(parallelView(at(3, null))?.machineCap).toBeNull();
  });
  it("says what saving would do", () => {
    const view = parallelView(at(3, null))!;
    expect(parallelPreview(view, 5, true)).toEqual({
      lead: "2 more items start right away,",
      rest: " from the 6 in the backlog.",
    });
    expect(parallelPreview(parallelView(at(5, null, 5))!, 3, true)?.rest).toBe(
      " The 5 running carry on; no new items start until 2 finish.",
    );
    expect(parallelPreview(view, 5, false)?.rest).toBe(
      " It fills to 5 when it runs again.",
    );
    expect(parallelPreview(view, 3, true)).toBeNull();
  });
});

describe("the line", () => {
  const line = EXAMPLE.line;
  it("shows the owner's stop as pending until the engine takes it", () => {
    expect(lineView({ line, ownerLine: null })).toMatchObject({
      word: "Running",
      pending: null,
      wanted: "running",
    });
    const stop = {
      state: "stopped" as const,
      reason: "Lunch",
      at: "2026-12-03T04:00:00Z",
    };
    expect(lineView({ line, ownerLine: stop })).toMatchObject({
      word: "Stopping…",
      pending: "stopped",
      wanted: "stopped",
      reason: "Lunch",
    });
    // The engine stopped after that: nothing is pending.
    const stopped = {
      ...line,
      state: "stopped" as const,
      reason: "main is red",
      since: "2026-12-03T04:00:05Z",
    };
    expect(lineView({ line: stopped, ownerLine: stop })).toMatchObject({
      word: "Stopped",
      pending: null,
      reason: "main is red",
    });
    // An old stop of the owner's, and the engine has run since.
    expect(
      lineView({
        line: { ...line, since: "2026-12-03T05:00:00Z" },
        ownerLine: stop,
      }),
    ).toMatchObject({ word: "Running", pending: null });
    expect(lineView({ line: null, ownerLine: null })).toBeNull();
  });
});

describe("the time to undo a decision", () => {
  const decision = {
    at: "2026-12-03T04:00:00.000Z",
    undoUntil: "2026-12-03T04:00:10.000Z",
  };
  const at = Date.parse(decision.at);

  it("counts down ten seconds from the decision, then is over", () => {
    expect(undoLeft(decision, at)).toBe(UNDO_MS);
    expect(undoLeft(decision, at + 4_000)).toBe(6_000);
    expect(undoLeft(decision, at + 10_000)).toBe(0);
    expect(undoLeft(decision, at + 60_000)).toBe(0);
    expect(undoLeft({ ...decision, undoUntil: null }, at)).toBe(0);
  });

  it("counts from this device's clock for a decision made here", () => {
    // This device's clock is a minute ahead of the service's.
    const here = at + 60_000;
    expect(undoLeft(decision, here)).toBe(0);
    expect(undoLeft(decision, here, here)).toBe(UNDO_MS);
    expect(undoLeft(decision, here + 9_000, here)).toBe(1_000);
    expect(undoLeft(decision, here + 10_000, here)).toBe(0);
  });
});

describe("small things the pages read", () => {
  it("formats a moment, and names the scene showing at it", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(95.6)).toBe("1:35");
    const scenes = [
      { at: 16, text: "Scrolls" },
      { at: 0, text: "Opens" },
    ];
    expect(sceneAt(scenes, 3)).toBe("Opens");
    expect(sceneAt(scenes, 16)).toBe("Scrolls");
    expect(sceneAt([], 3)).toBeNull();
  });

  it("orders comments by part, then moment", () => {
    const parts = [{ id: "a" }, { id: "b" }];
    expect(
      commentOrder(
        [
          { part: "b", seconds: 2 },
          { part: "a", seconds: 30 },
          { part: "a", seconds: 4 },
        ],
        parts,
      ),
    ).toEqual([
      { part: "a", seconds: 4 },
      { part: "a", seconds: 30 },
      { part: "b", seconds: 2 },
    ]);
  });

  it("filters history to the owner's events, or to failures", () => {
    const history = EXAMPLE.items.find((item) => item.id === "F-107")!.history;
    expect(
      history.filter((event) => historyMatches(event, "all")),
    ).toHaveLength(history.length);
    expect(
      history
        .filter((event) => historyMatches(event, "yours"))
        .map((event) => event.type),
    ).toEqual(["mockup-approve", "walkthrough-comment", "walkthrough-approve"]);
    expect(
      history
        .filter((event) => historyMatches(event, "failures"))
        .map((event) => event.type),
    ).toEqual(["verify-fail", "walkthrough-comment", "ci-failed"]);
    expect(eventKind(history.find((e) => e.type === "verify-fail")!)).toBe(
      "fail",
    );
    expect(
      eventKind(history.find((e) => e.type === "walkthrough-comment")!),
    ).toBe("you");
  });

  it("splits an event's detail at its first blank line", () => {
    expect(splitDetail("One.\n\nTwo.\n\nThree.")).toEqual({
      lead: "One.",
      rest: "Two.\n\nThree.",
    });
    expect(splitDetail("One.")).toEqual({ lead: "One.", rest: "" });
    expect(splitDetail(null)).toEqual({ lead: "", rest: "" });
  });

  it("leads an event with its summary, folding the whole detail under it", () => {
    expect(
      foldDetail("The card shows a raw date.", "## Findings\n\n1. x"),
    ).toEqual({
      lead: "The card shows a raw date.",
      more: "## Findings\n\n1. x",
    });
    // No summary: the first paragraph, the rest folded.
    expect(foldDetail(null, "One.\n\nTwo.")).toEqual({
      lead: "One.",
      more: "Two.",
    });
    // A wall of text: whole sentences up to the limit lead, all of it folds.
    const wall = `Design check at e3b5418d6. ${"The walkthrough stopped. ".repeat(20)}`;
    const { lead, more } = foldDetail(null, wall);
    expect(lead.startsWith("Design check at e3b5418d6. The walkthrough")).toBe(
      true,
    );
    expect(lead.length).toBeLessThanOrEqual(280);
    expect(lead.endsWith(".")).toBe(true);
    expect(more).toBe(wall.trim());
    // One sentence longer than the limit is cut.
    expect(foldDetail(null, "x".repeat(400)).lead).toMatch(/…$/);
  });

  it("reads a factory page's address", () => {
    expect(parseRoute("/f/abc")).toEqual({ page: "floor", factory: "abc" });
    expect(parseRoute("/f/abc/stages")).toEqual({
      page: "stages",
      factory: "abc",
    });
    expect(parseRoute("/f/abc/items/F-1%3A2")).toEqual({
      page: "item",
      factory: "abc",
      item: "F-1:2",
    });
    expect(parseRoute("/f/abc/gates/g1")).toEqual({
      page: "gate",
      factory: "abc",
      gate: "g1",
    });
    expect(parseRoute("/f/abc/chat")).toEqual({ page: "chat", factory: "abc" });
    expect(parseRoute("/f/abc/nope")).toBeNull();
    expect(parseRoute("/s/abc")).toBeNull();
  });

  it("follows only web addresses the engine sent", () => {
    expect(safeHref("https://github.com/o/r/pull/1")).toBe(
      "https://github.com/o/r/pull/1",
    );
    expect(safeHref("javascript:alert(1)")).toBeUndefined();
    expect(safeHref(null)).toBeUndefined();
  });
});

describe("a decision gate's logic", () => {
  const options = EXAMPLE.gates.find((gate) => gate.type === "decision")!
    .decision!.options;

  it("chooses nothing for the owner; the primary option is only suggested", () => {
    expect(options.find((option) => option.primary)?.id).toBe("send-back");
    expect(chosenOption(options, null)).toBeNull();
    expect(chosenOption(options, "nope")).toBeNull();
    expect(chosenOption(options, "drop")?.label).toBe("Drop it");
  });

  it("is ready once an option is chosen, with a comment when it needs one", () => {
    expect(choiceReady(null, "")).toEqual({
      ready: false,
      missing: "Choose one of the options.",
    });
    const send = chosenOption(options, "send-back");
    expect(choiceReady(send, "")).toEqual({ ready: true, missing: null });
    const carry = chosenOption(options, "carry-on");
    expect(choiceReady(carry, "  ")).toEqual({
      ready: false,
      missing: '"Carry on anyway" needs a comment saying why.',
    });
    expect(choiceReady(carry, "The spec is wrong").ready).toBe(true);
  });

  it("names the button and the note of a waiting row", () => {
    const decision = {
      gate: "g",
      gateType: "decision" as const,
      reason: "Stuck after 3 bounces",
    };
    expect(gateAction(decision)).toBe("Decide");
    expect(waitingNote(decision)).toBe("Stuck after 3 bounces");
    const video = { ...decision, gateType: "video" as const, reason: "Watch" };
    expect(gateAction(video)).toBe("Watch");
    expect(waitingNote(video)).toBeUndefined();
    expect(
      waitingNote({ gate: null, gateType: null, reason: "Blocked: no key" }),
    ).toBe("Blocked: no key");
  });

  it("says what was chosen", () => {
    const gate = EXAMPLE.gates.find((known) => known.type === "decision")!;
    const decision: FactoryDecision = {
      gate: gate.id,
      item: gate.item,
      round: 1,
      type: "decision",
      decision: "choose",
      option: "carry-on",
      comment: "Ship it",
      comments: [],
      at: "2026-12-03T03:30:00Z",
      undoUntil: null,
    };
    expect(decisionWord(decision, gate)).toBe("Carry on anyway");
    expect(decisionWord({ ...decision, option: "gone" }, gate)).toBe("Decided");
  });
});

// ------------------------------------------------------------------- screens

let view: FactoryView;
let calls: Array<{ method: string; url: string; body: unknown }>;
let respond: (call: { method: string; url: string; body: unknown }) => unknown;
let sockets: FakeSocket[];
/** The session's snapshot in the bucket, gzipped; null for none yet. */
let snapshot: Uint8Array | null;

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  close = vi.fn();
  constructor(readonly url: string) {
    sockets.push(this);
  }
}
/** The service says the factory changed; the page fetches it. */
const push = async (next: FactoryView) => {
  view = { ...next, version: (view.version ?? 0) + 1 };
  const message = { type: "factory", id: next.id, version: view.version };
  await act(async () => {
    for (const socket of sockets)
      socket.onmessage?.({ data: JSON.stringify(message) });
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
};

beforeEach(() => {
  view = example();
  calls = [];
  sockets = [];
  respond = () => ({ ok: true });
  snapshot = null;
  vi.stubGlobal("WebSocket", FakeSocket);
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        const call = {
          method,
          url,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        };
        calls.push(call);
        const answer = respond(call);
        return answer instanceof Error
          ? {
              ok: false,
              status: 409,
              json: async () => ({ error: answer.message }),
            }
          : { ok: true, status: 200, json: async () => answer };
      }
      if (url.endsWith("/snapshot"))
        return snapshot
          ? {
              ok: true,
              status: 200,
              arrayBuffer: async () => new Uint8Array(snapshot!).buffer,
            }
          : { ok: false, status: 404, json: async () => ({}) };
      return {
        ok: true,
        status: 200,
        json: async () =>
          url.endsWith("/overview")
            ? { sessions: [], factories: [structuredClone(view)] }
            : url.endsWith("/shared")
              ? { interviews: [] }
              : url.includes("/factories/")
                ? structuredClone(view)
                : { email: "tim@example.com", name: "Tim" },
      };
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const phone = (matches: boolean) =>
  vi.stubGlobal("matchMedia", () => ({
    matches,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));

describe("home", () => {
  it("lists the factories above the interviews, with what waits", async () => {
    render(<Home />);
    const list = await screen.findByRole("region", { name: "Factories" });
    const row = within(list).getByRole("link");
    expect(row).toHaveAttribute("href", "/f/fac");
    expect(row).toHaveTextContent("Composable OS");
    expect(row).toHaveTextContent("Running · 3 at a time");
    expect(row).toHaveTextContent("Stage 91: Trades setup, 4 of 7 steps built");
    expect(row).toHaveTextContent(
      "Walkthrough Quote templates: list and editor",
    );
    expect(row).toHaveTextContent("Mockup Job card: record page");
    expect(row).toHaveTextContent("Decision Quote line items editor");
    expect(row).toHaveTextContent("3 waiting for you");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Home");
    expect(
      screen.getByText(
        "3 waiting on you · 1 factory running · 0 interviews active",
      ),
    ).toBeInTheDocument();
  });

  it("names the linked account a factory is in", async () => {
    view = example({ account: "tim@example.com" });
    render(<Home />);
    const list = await screen.findByRole("region", { name: "Factories" });
    expect(within(list).getByRole("link")).toHaveTextContent(
      "In tim@example.com",
    );
  });
});

describe("a factory that isn't here", () => {
  /** The factory's own routes answer `status` with `body`; the rest as usual. */
  const refuse = (status: number, body: unknown) => {
    const usual = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      String(input).includes("/factories/")
        ? ({
            ok: false,
            status,
            json: async () => body,
          } as Response)
        : usual(input, init),
    );
  };
  /** The socket is refused: it closes without opening, and the probe says why. */
  const refused = async () => {
    await act(async () => {
      for (const socket of sockets) socket.onclose?.();
    });
  };

  it("says there is none at this address, not that it was deleted", async () => {
    refuse(404, { error: "Factory not found" });
    render(<Floor factory="fac" />);
    await refused();
    expect(
      await screen.findByText("There is no factory at this address."),
    ).toBeInTheDocument();
    expect(screen.queryByText("This factory was deleted.")).toBeNull();
  });

  it("says which account it's in, as the server words it", async () => {
    const message =
      "This factory is in another account (t•••@example.com). You're signed in as work@example.com.";
    refuse(403, { error: message, code: "other-account" });
    render(<Floor factory="fac" />);
    await refused();
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText("This factory isn't yours to see.")).toBeNull();
  });

  it("keeps 'deleted' for a factory deleted while its page is open", async () => {
    render(<Floor factory="fac" />);
    await screen.findByRole("region", { name: "Waiting for you" });
    await act(async () => {
      for (const socket of sockets) socket.onopen?.();
    });
    await act(async () => {
      for (const socket of sockets)
        (socket.onclose as ((event: { code: number }) => void) | null)?.({
          code: 4404,
        });
    });
    expect(
      await screen.findByText("This factory was deleted."),
    ).toBeInTheDocument();
  });
});

describe("the floor", () => {
  it("opens on the list, waiting first, and switches to the board and remembers", async () => {
    render(<Floor factory="fac" />);
    const waiting = await screen.findByRole("region", {
      name: "Waiting for you",
    });
    expect(
      within(waiting).getByRole("link", { name: "Watch the walkthrough" }),
    ).toHaveAttribute("href", "/f/fac/gates/f112-walkthrough-1");
    expect(
      within(waiting).getByRole("link", { name: "Choose a mockup" }),
    ).toHaveAttribute("href", "/f/fac/gates/f115-mockup");
    expect(
      within(waiting).getByRole("link", { name: "Decide" }),
    ).toHaveAttribute("href", "/f/fac/gates/f114-decision");
    expect(waiting).toHaveTextContent("Stuck after 3 bounces at verify");
    expect(
      screen.getByRole("navigation", { name: "Items at each station" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "List" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "Board" }));
    expect(
      screen.getByRole("group", { name: "Items by station" }),
    ).toBeInTheDocument();
    expect(localStorage.getItem(FLOOR_VIEW_KEY)).toBe("board");

    cleanup();
    render(<Floor factory="fac" />);
    expect(
      await screen.findByRole("group", { name: "Items by station" }),
    ).toBeInTheDocument();
  });

  it("is the list on a phone, with no switch, whatever was chosen", async () => {
    localStorage.setItem(FLOOR_VIEW_KEY, "board");
    phone(true);
    render(<Floor factory="fac" />);
    expect(
      await screen.findByRole("navigation", { name: "Items at each station" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Board" })).toBeNull();
    expect(
      screen.queryByRole("group", { name: "Items by station" }),
    ).toBeNull();
  });

  it("stops the line with a reason, and runs it again", async () => {
    render(<Floor factory="fac" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Stop the line" }),
    );
    const reason = screen.getByLabelText("Why are you stopping the line?");
    expect(reason).toHaveFocus();
    // No reason: it asks for one, and sends nothing.
    fireEvent.click(screen.getByRole("button", { name: "Stop the line" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Say why");
    expect(calls).toHaveLength(0);
    fireEvent.change(reason, { target: { value: "Main is red" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop the line" }));
    });
    expect(calls).toEqual([
      {
        method: "POST",
        url: "/api/browser/factories/fac/line",
        body: { state: "stopped", reason: "Main is red" },
      },
    ]);

    await push(
      example({
        ownerLine: {
          state: "stopped",
          reason: "Main is red",
          at: new Date().toISOString(),
        },
      }),
    );
    const bar = screen.getByRole("region", { name: "The line" });
    expect(bar).toHaveTextContent("Stopping…");
    expect(bar).toHaveTextContent("Main is red");
    await act(async () => {
      fireEvent.click(
        within(bar).getByRole("button", { name: "Run the line" }),
      );
    });
    expect(calls[1]).toMatchObject({ body: { state: "running" } });
  });
});

describe("the deploy banner", () => {
  /** The example with two merged items waiting to deploy. */
  const waiting = (deploy: Partial<FactorySnapshot["deploy"]> = {}) => {
    const state = structuredClone(EXAMPLE);
    state.stations.splice(
      state.stations.findIndex((station) => station.id === "done"),
      0,
      { id: "deployable", label: "Deployable", terminal: false },
    );
    for (const id of ["F-108", "F-107"])
      state.items.find((item) => item.id === id)!.station = "deployable";
    state.deploy = {
      waiting: ["F-108", "F-107"],
      running: false,
      last: null,
      ...deploy,
    };
    return state;
  };

  it("shows only while items wait, and works out the button", () => {
    expect(deployView(example())).toBeNull();
    const ready = deployView(example({ state: waiting() }))!;
    expect(ready.heading).toBe("2 merged, waiting to deploy");
    expect(ready.items.map((item) => item.id)).toEqual(["F-108", "F-107"]);
    expect(ready.status).toBe("ready");
    expect(
      deployView(example({ state: waiting({ running: true }) }))!.status,
    ).toBe("running");
    const last = { at: "2026-12-04T01:00:00Z", ok: false, sha: null };
    const failed = deployView(example({ state: waiting({ last }) }))!;
    expect(failed).toMatchObject({ status: "failed", failedAt: last.at });
    // Pressed since: Deploying until the engine has it.
    expect(
      deployView(
        example({
          state: waiting({ last }),
          owner: {
            ranking: null,
            comments: [],
            decisions: [],
            deploy: { at: "2026-12-04T01:05:00Z" },
          },
        }),
      )!.status,
    ).toBe("running");
    // The engine pushed since and didn't take it (nothing ran): no longer pending.
    expect(
      deployView(
        example({
          state: waiting(),
          pushedAt: "2026-12-04T01:06:00Z",
          owner: {
            ranking: null,
            comments: [],
            decisions: [],
            deploy: { at: "2026-12-04T01:05:00Z" },
          },
        }),
      )!.status,
    ).toBe("ready");
    // An item waiting to deploy is done, not an agent's.
    const view = example({ state: waiting() });
    expect(
      itemState(
        view.state!.items.find((item) => item.id === "F-108")!,
        view,
      ),
    ).toBe("done");
  });

  it("deploys every waiting item with one press, says Deploying, then Retry after a failure", async () => {
    view = example({ state: waiting() });
    render(<Floor factory="fac" />);
    const bar = await screen.findByRole("region", {
      name: "Waiting to deploy",
    });
    expect(bar).toHaveTextContent("2 merged, waiting to deploy");
    expect(
      within(bar).getByRole("link", {
        name: EXAMPLE.items.find((i) => i.id === "F-108")!.title,
      }),
    ).toHaveAttribute("href", "/f/fac/items/F-108");
    await act(async () => {
      fireEvent.click(
        within(bar).getByRole("button", { name: "Deploy", exact: true }),
      );
    });
    expect(calls).toEqual([
      { method: "POST", url: "/api/browser/factories/fac/deploy", body: {} },
    ]);

    await push(example({ state: waiting({ running: true }) }));
    expect(
      within(
        screen.getByRole("region", { name: "Waiting to deploy" }),
      ).getByRole("button", { name: "Deploying" }),
    ).toBeDisabled();

    await push(
      example({
        state: waiting({
          last: { at: new Date().toISOString(), ok: false, sha: null },
        }),
      }),
    );
    const failed = screen.getByRole("region", { name: "Waiting to deploy" });
    expect(failed).toHaveTextContent("The deploy failed just now.");
    await act(async () => {
      fireEvent.click(within(failed).getByRole("button", { name: "Retry" }));
    });
    expect(calls).toHaveLength(2);

    await push(example());
    expect(
      screen.queryByRole("region", { name: "Waiting to deploy" }),
    ).toBeNull();
  });
});

describe("the stage order page", () => {
  const titles = () =>
    within(
      screen.getByRole("list", {
        name: "Stages, in the order the factory works them",
      }),
    )
      .getAllByRole("button", { name: /^Reorder / })
      .map((grip) => grip.getAttribute("aria-label")!.match(/Stage \d+/)![0]);

  it("moves a stage with its buttons and with the arrow keys, saving each time", async () => {
    render(<StageOrder factory="fac" />);
    await screen.findByRole("button", {
      name: "Move Stage 78: General packs up",
    });
    expect(titles()).toEqual(["Stage 91", "Stage 89", "Stage 78", "Stage 86"]);
    expect(
      screen.getByRole("button", { name: "Move Stage 91: Trades setup up" }),
    ).toBeDisabled();

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Move Stage 78: General packs up" }),
      );
    });
    expect(titles()).toEqual(["Stage 91", "Stage 78", "Stage 89", "Stage 86"]);
    expect(calls[0]).toEqual({
      method: "POST",
      url: "/api/browser/factories/fac/ranking",
      body: { stages: ["91", "78", "89", "86"] },
    });
    expect(screen.getByRole("status")).toHaveTextContent("Saved.");
    // The button that was pressed keeps the focus, to press again.
    expect(
      screen.getByRole("button", { name: "Move Stage 78: General packs up" }),
    ).toHaveFocus();

    const grip = screen.getByRole("button", {
      name: /^Reorder Stage 86: Screen patterns/,
    });
    await act(async () => {
      fireEvent.keyDown(grip, { key: "ArrowUp" });
    });
    expect(titles()).toEqual(["Stage 91", "Stage 78", "Stage 86", "Stage 89"]);
    expect(calls[1]!.body).toEqual({ stages: ["91", "78", "86", "89"] });
    expect(
      screen.getByRole("button", { name: /^Reorder Stage 86/ }),
    ).toHaveFocus();
    // Finished stages are listed, and can't be moved.
    const finished = screen.getByRole("region", { name: "Finished stages" });
    expect(finished).toHaveTextContent("Stage 88: Jobs and visits");
    expect(within(finished).queryByRole("button")).toBeNull();
  });

  it("drags a stage by its handle", async () => {
    render(<StageOrder factory="fac" />);
    const grip = await screen.findByRole("button", {
      name: /^Reorder Stage 86: Screen patterns/,
    });
    const rows = [...grip.closest("ol")!.children] as HTMLElement[];
    rows.forEach((row, index) => {
      row.getBoundingClientRect = () =>
        ({ top: index * 108, height: 100 }) as DOMRect;
    });
    // jsdom's pointer events carry no position: put it on them.
    const pointer = (type: "pointerDown" | "pointerMove", clientY: number) => {
      const event = createEvent[type](grip);
      Object.defineProperties(event, {
        clientY: { value: clientY },
        button: { value: 0 },
        pointerId: { value: 1 },
      });
      fireEvent(grip, event);
    };
    pointer("pointerDown", 350);
    pointer("pointerMove", 350 - 230);
    await act(async () => {
      fireEvent.pointerUp(grip);
    });
    expect(titles()).toEqual(["Stage 91", "Stage 86", "Stage 89", "Stage 78"]);
    expect(calls[0]!.body).toEqual({ stages: ["91", "86", "89", "78"] });
  });

  it("puts the order back when it can't be saved, and says so", async () => {
    respond = () => new Error("Limit reached: events");
    render(<StageOrder factory="fac" />);
    const up = await screen.findByRole("button", {
      name: "Move Stage 78: General packs up",
    });
    await act(async () => {
      fireEvent.click(up);
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The order wasn't saved: Limit reached: events",
    );
    expect(titles()).toEqual(["Stage 91", "Stage 89", "Stage 78", "Stage 86"]);
  });
});

describe("the mockup gate", () => {
  const decided = (extra: Partial<FactoryDecision>): FactoryDecision => ({
    gate: "f115-mockup",
    item: "F-115",
    round: 2,
    type: "mockup",
    decision: "pick",
    option: "b",
    comment: null,
    comments: [],
    at: new Date().toISOString(),
    undoUntil: new Date(Date.now() + UNDO_MS).toISOString(),
    ...extra,
  });

  it("starts on the critic's pick, builds the chosen option, and offers Undo for ten seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Gate factory="fac" gate="f115-mockup" />);
    const options = await screen.findByRole("radiogroup", {
      name: "Round 2 design options",
    });
    expect(within(options).getByLabelText("Choose option B")).toBeChecked();
    expect(within(options).getByText("Critic's pick")).toBeInTheDocument();
    fireEvent.click(within(options).getByLabelText("Choose option A"));
    const build = screen.getByRole("button", { name: "Build option A" });

    const decision = decided({ option: "a" });
    respond = () => decision;
    await act(async () => {
      fireEvent.click(build);
    });
    expect(calls[0]).toEqual({
      method: "POST",
      url: "/api/browser/factories/fac/gates/f115-mockup/decision",
      body: { decision: "pick", option: "a" },
    });
    await push(
      example({
        waiting: example().waiting.filter((thing) => thing.item !== "F-115"),
        owner: { ranking: null, comments: [], decisions: [decision] },
      }),
    );
    const answer = () => screen.getByRole("region", { name: "Your decision" });
    expect(answer()).toHaveTextContent("Option A chosen.");
    expect(screen.queryByRole("button", { name: /Build option/ })).toBeNull();
    const undo = screen.getByRole("button", { name: /Undo/ });

    respond = () => ({ ok: true });
    await act(async () => {
      fireEvent.click(undo);
    });
    expect(calls[1]).toMatchObject({
      method: "DELETE",
      url: "/api/browser/factories/fac/gates/f115-mockup/decision",
    });
    // Undone: the service sends the gate back open.
    // The choice made before is still the one selected.
    await push(example());
    expect(
      screen.getByRole("button", { name: "Build option A" }),
    ).toBeInTheDocument();

    // Decided again and left alone: Undo goes once the ten seconds are up.
    await push(
      example({
        owner: { ranking: null, comments: [], decisions: [decided({})] },
      }),
    );
    expect(screen.getByRole("button", { name: /Undo/ })).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 500);
    });
    expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
    expect(answer()).toHaveTextContent("Option B chosen.");
  });

  it("asks for another round only with a comment", async () => {
    render(<Gate factory="fac" gate="f115-mockup" />);
    const again = await screen.findByRole("button", {
      name: "Ask for another round",
    });
    fireEvent.click(again);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Say what the next round should change",
    );
    expect(calls).toHaveLength(0);
    const comment = screen.getByLabelText(/^Comment/);
    expect(comment).toHaveFocus();
    fireEvent.change(comment, { target: { value: "Bigger totals" } });
    respond = () => decided({ decision: "another-round", option: null });
    await act(async () => {
      fireEvent.click(again);
    });
    expect(calls[0]!.body).toEqual({
      decision: "another-round",
      comment: "Bigger totals",
    });
  });

  it("keeps earlier rounds for reference", async () => {
    render(<Gate factory="fac" gate="f115-mockup" />);
    fireEvent.click(await screen.findByRole("button", { name: /Round 1/ }));
    expect(
      screen.getByRole("group", { name: "Round 1 design options" }),
    ).toHaveTextContent("Long form");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(
      screen.getByText(/Round 1 is kept for reference/),
    ).toBeInTheDocument();
  });
});

describe("the decision gate", () => {
  const decided = (extra: Partial<FactoryDecision>): FactoryDecision => ({
    gate: "f114-decision",
    item: "F-114",
    round: 1,
    type: "decision",
    decision: "choose",
    option: "send-back",
    comment: null,
    comments: [],
    at: new Date().toISOString(),
    undoUntil: new Date(Date.now() + UNDO_MS).toISOString(),
    ...extra,
  });

  it("asks the question, explains why, and decides once an option is chosen", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Gate factory="fac" gate="f114-decision" />);
    expect(
      await screen.findByRole("heading", {
        level: 2,
        name: "Verify failed 3 times on the same criterion. What should the factory do?",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Quote line items editor",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Decision gate")).toBeInTheDocument();
    // The context is Markdown.
    const why = screen.getByRole("region", { name: "Why it stopped" });
    expect(why.querySelector("strong")).toHaveTextContent(
      "Acceptance criterion 4",
    );
    expect(why.querySelectorAll("li")).toHaveLength(3);

    const options = screen.getByRole("radiogroup");
    expect(within(options).getAllByRole("radio")).toHaveLength(3);
    expect(within(options).getByText("Suggested")).toBeInTheDocument();
    // The suggestion is chosen to start with, as an interview's default is.
    expect(within(options).getByLabelText(/Send back to build/)).toBeChecked();
    expect(
      screen.getByRole("button", { name: "Send back to build" }),
    ).toBeEnabled();

    // Carrying on needs a comment saying why.
    fireEvent.click(within(options).getByLabelText(/Carry on anyway/));
    const carry = screen.getByRole("button", { name: "Carry on anyway" });
    expect(carry).toBeDisabled();
    expect(screen.getByLabelText(/^Comment/)).toBeRequired();
    expect(screen.getByText(/required: say why/)).toBeInTheDocument();
    expect(
      screen.getByText('"Carry on anyway" needs a comment saying why.'),
    ).toBeInTheDocument();

    // Sending it back doesn't.
    fireEvent.click(within(options).getByLabelText(/Send back to build/));
    const send = screen.getByRole("button", { name: "Send back to build" });
    expect(send).toBeEnabled();
    expect(screen.getByLabelText(/^Comment/)).not.toBeRequired();

    const decision = decided({});
    respond = () => decision;
    await act(async () => {
      fireEvent.click(send);
    });
    expect(calls[0]).toEqual({
      method: "POST",
      url: "/api/browser/factories/fac/gates/f114-decision/decision",
      body: { decision: "choose", option: "send-back" },
    });
    await push(
      example({
        waiting: example().waiting.filter((thing) => thing.item !== "F-114"),
        owner: { ranking: null, comments: [], decisions: [decision] },
      }),
    );
    const answer = () => screen.getByRole("region", { name: "Your decision" });
    expect(answer()).toHaveTextContent("You chose “Send back to build”.");
    expect(screen.queryByRole("button", { name: "Decide" })).toBeNull();
    expect(screen.getByLabelText(/Send back to build/)).toBeChecked();
    expect(screen.getByLabelText(/Drop it/)).toBeDisabled();

    respond = () => ({ ok: true });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    });
    expect(calls[1]).toMatchObject({
      method: "DELETE",
      url: "/api/browser/factories/fac/gates/f114-decision/decision",
    });
    await push(example());
    expect(
      screen.getByRole("button", { name: "Send back to build" }),
    ).toBeEnabled();

    // Decided again and left alone: Undo goes after ten seconds.
    await push(
      example({
        owner: { ranking: null, comments: [], decisions: [decided({})] },
      }),
    );
    expect(screen.getByRole("button", { name: /Undo/ })).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 500);
    });
    expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
  });

  it("sends the comment an option needs", async () => {
    render(<Gate factory="fac" gate="f114-decision" />);
    fireEvent.click(await screen.findByLabelText(/Drop it/));
    fireEvent.change(screen.getByLabelText(/^Comment/), {
      target: { value: "Not worth it now" },
    });
    respond = () => decided({ option: "drop", comment: "Not worth it now" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Drop it" }));
    });
    expect(calls[0]!.body).toEqual({
      decision: "choose",
      option: "drop",
      comment: "Not worth it now",
    });
  });
});

describe("the walkthrough gate", () => {
  it("won't ask for changes without a comment; approves", async () => {
    render(<Gate factory="fac" gate="f112-walkthrough-1" />);
    const changes = await screen.findByRole("button", {
      name: "Ask for changes",
    });
    fireEvent.click(changes);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Add at least one comment",
    );
    expect(calls).toHaveLength(0);

    const note = screen.getByLabelText("At 0:00 · Part 1 · Desktop");
    fireEvent.change(note, { target: { value: "Sort A to Z" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
    });
    expect(calls[0]).toEqual({
      method: "POST",
      url: "/api/browser/factories/fac/gates/f112-walkthrough-1/comments",
      body: { part: "1", width: "desktop", seconds: 0, text: "Sort A to Z" },
    });
    await push(
      example({
        owner: {
          ranking: null,
          decisions: [],
          comments: [
            {
              id: "c1",
              gate: "f112-walkthrough-1",
              round: 1,
              part: "2",
              width: "phone",
              seconds: 51,
              text: "Sort A to Z",
              at: new Date().toISOString(),
            },
          ],
        },
      }),
    );
    expect(
      screen.getByRole("button", { name: "Ask for changes (1)" }),
    ).toBeInTheDocument();
    // The comment's stamp takes the recording to its part, width and moment.
    fireEvent.click(
      screen.getByRole("button", {
        name: /^Comment 1: go to 0:51, part 2, phone/,
      }),
    );
    expect(screen.getByRole("button", { name: /^Phone/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.getByRole("button", { name: "Comment 1 at 0:51, phone" }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("At 0:51 · Part 2 · Phone"),
    ).toBeInTheDocument();

    respond = () => ({
      gate: "f112-walkthrough-1",
      round: 1,
      at: new Date().toISOString(),
      undoUntil: new Date(Date.now() + UNDO_MS).toISOString(),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    });
    expect(calls[1]!.body).toEqual({ decision: "approve" });
  });

  it("opens on the phone-width recording on a phone", async () => {
    phone(true);
    render(<Gate factory="fac" gate="f112-walkthrough-1" />);
    expect(
      await screen.findByRole("button", { name: /^Phone/ }),
    ).toHaveAttribute("aria-pressed", "true");
  });
});

describe("the item page", () => {
  it("shows the history, filtered to the owner's events or to failures", async () => {
    render(<Item factory="fac" item="F-107" />);
    const history = await screen.findByRole("region", { name: "History" });
    const events = () =>
      within(history)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent);
    expect(events()).toHaveLength(15);
    fireEvent.click(within(history).getByRole("button", { name: "Yours" }));
    expect(events()).toEqual([
      "You chose option A",
      "You asked for changes",
      "You approved the walkthrough",
    ]);
    // An event's gate is a link when the gate is still in the state.
    expect(
      within(history).getByRole("link", { name: "Open the recording" }),
    ).toHaveAttribute("href", "/f/fac/gates/f107-walkthrough-2");
    fireEvent.click(within(history).getByRole("button", { name: "Failures" }));
    expect(events()).toEqual([
      "Verify failed",
      "You asked for changes",
      "CI failed",
    ]);
    await waitFor(() =>
      expect(
        screen.getByRole("list", { name: "Stations this item goes through" }),
      ).toHaveTextContent("Done"),
    );
  });

  it("offers the decision an item waits for", async () => {
    render(<Item factory="fac" item="F-114" />);
    const decide = await screen.findByRole("link", { name: "Decide" });
    expect(decide).toHaveAttribute("href", "/f/fac/gates/f114-decision");
    expect(
      screen.getByText("Stuck after 3 bounces at verify"),
    ).toBeInTheDocument();
    const gates = screen.getByRole("region", { name: "Your gates" });
    expect(gates).toHaveTextContent("Decision");
    expect(gates).toHaveTextContent("Waiting for you");
  });
});

// ------------------------------------------------------------------ a stage

const SPEC = [
  "# 91: Trades setup",
  "",
  "| Question | Sets |",
  "| --- | --- |",
  "| Your rate | The labour line |",
  "",
  "```ts",
  "setup.answers = { rate: 120 };",
  "```",
  "",
  "See [the packs decision](../adr/0042-packs.md).",
].join("\n");

// The spec's file, as the service sends it.
function serveSpec(text = SPEC) {
  const usual = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) =>
    String(input).includes("/blobs/")
      ? ({
          ok: true,
          status: 200,
          headers: new Headers({ "x-kim-content-type": "text/markdown" }),
          arrayBuffer: async () => new TextEncoder().encode(text).buffer,
        } as Response)
      : usual(input, init),
  );
}

describe("a stage's page", () => {
  beforeEach(() => {
    URL.createObjectURL ??= () => "blob:spec";
    serveSpec();
    window.location.hash = "";
  });

  it("shows the stage, its summary, each step's state and item, and its spec", async () => {
    render(<Stage factory="fac" stage="91" />);
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Stage 91: Trades setup",
      }),
    ).toBeInTheDocument();
    // The state is Stage order's badge; the line under the title is the count.
    const head = screen
      .getByRole("heading", { level: 1 })
      .closest(".gate-head")!;
    expect(head.querySelector(".state-badge.state-agent")).toHaveTextContent(
      "In progress",
    );
    expect(head.querySelector(".gate-meta")).toHaveTextContent(
      "4 of 7 steps built",
    );
    expect(screen.getByRole("region", { name: "Summary" })).toHaveTextContent(
      "It never starts from an empty screen.",
    );
    const steps = screen.getByRole("region", { name: "Steps" });
    const row = (id: string) => steps.querySelector(`#step-${id}`)!;
    expect(row("5")).toHaveTextContent("Building");
    expect(within(row("5") as HTMLElement).getByRole("link")).toHaveAttribute(
      "href",
      "/f/fac/items/F-112",
    );
    expect(within(row("1") as HTMLElement).queryByRole("link")).toBeNull();
    expect(row("1")).toHaveTextContent("Built");
    expect(row("7")).toHaveTextContent("Not built");
    const spec = screen.getByRole("region", { name: "The spec" });
    expect(
      within(spec).getByRole("link", { name: "Open on GitHub" }),
    ).toHaveAttribute(
      "href",
      "https://github.com/example/app/blob/main/docs/stages/91-trades-setup.md",
    );
    expect(await within(spec).findByRole("table")).toHaveTextContent(
      "Your rate",
    );
    expect(spec.querySelector("pre code")).toHaveTextContent("rate: 120");
    expect(
      within(spec).getByRole("link", { name: "the packs decision" }),
    ).toHaveAttribute(
      "href",
      "https://github.com/example/app/blob/main/docs/adr/0042-packs.md",
    );
  });

  it("marks the step it was opened at", async () => {
    window.location.hash = "#step-5";
    Element.prototype.scrollIntoView = vi.fn();
    render(<Stage factory="fac" stage="91" />);
    const steps = await screen.findByRole("region", { name: "Steps" });
    expect(steps.querySelector("#step-5")).toHaveClass("target");
    expect(steps.querySelector("#step-4")).not.toHaveClass("target");
    // The scroll is an effect after the render, so it is waited for.
    await waitFor(() =>
      expect(Element.prototype.scrollIntoView).toHaveBeenCalled(),
    );
  });

  it("says so when the spec is too long, and when there is no such stage", async () => {
    const { unmount } = render(<Stage factory="fac" stage="89" />);
    const spec = await screen.findByRole("region", { name: "The spec" });
    expect(spec).toHaveTextContent("This spec is too long to show here");
    expect(
      within(spec).getAllByRole("link", { name: "Open on GitHub" }),
    ).toHaveLength(1);
    unmount();
    render(<Stage factory="fac" stage="999" />);
    expect(
      await screen.findByText("There's no stage 999 in this factory"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Back to Stage order" }),
    ).toHaveAttribute("href", "/f/fac/stages");
    expect(screen.queryByRole("region", { name: "Steps" })).toBeNull();
    expect(screen.queryByRole("region", { name: "The spec" })).toBeNull();
  });

  it("with no summary and no steps, has no Summary and says it lists none", async () => {
    view = example();
    const s86 = view.state!.stages.find((s) => s.id === "86")!;
    s86.steps = [];
    s86.summary = null;
    render(<Stage factory="fac" stage="86" />);
    const steps = await screen.findByRole("region", { name: "Steps" });
    expect(steps).toHaveTextContent("This spec lists no steps");
    expect(screen.queryByRole("region", { name: "Summary" })).toBeNull();
  });

  it("counts one step as a step, and badges a finished stage Finished", async () => {
    view = example();
    const s86 = view.state!.stages.find((s) => s.id === "86")!;
    s86.steps = [{ ...s86.steps[0]!, state: "not-built" }];
    const { unmount } = render(<Stage factory="fac" stage="86" />);
    const head = (
      await screen.findByRole("heading", {
        level: 1,
        name: "Stage 86: Screen patterns",
      })
    ).closest(".gate-head")!;
    expect(head.querySelector(".gate-meta")).toHaveTextContent(
      "0 of 1 step built",
    );
    expect(head.querySelector(".state-badge.state-done")).toHaveTextContent(
      "Not started",
    );
    unmount();
    render(<Stage factory="fac" stage="88" />);
    const done = (
      await screen.findByRole("heading", {
        level: 1,
        name: "Stage 88: Jobs and visits",
      })
    ).closest(".gate-head")!;
    expect(done.querySelector(".state-badge.state-ok")).toHaveTextContent(
      "Finished",
    );
  });

  it("links Stage order's titles and an item's stage step to the stage's page", async () => {
    render(<StageOrder factory="fac" />);
    expect(
      await screen.findByRole("link", { name: "Stage 91: Trades setup" }),
    ).toHaveAttribute("href", "/f/fac/stages/91");
    const finished = screen.getByRole("region", { name: "Finished stages" });
    expect(
      within(finished).getByRole("link", { name: "Stage 88: Jobs and visits" }),
    ).toHaveAttribute("href", "/f/fac/stages/88");
    cleanup();
    render(<Item factory="fac" item="F-112" />);
    expect(
      await screen.findByRole("link", { name: "Stage 91, step 5" }),
    ).toHaveAttribute("href", "/f/fac/stages/91#step-5");
    // In kim's link style for the item's meta row, as its PR link is.
    expect(screen.getByRole("link", { name: "Stage 91, step 5" })).toHaveClass(
      "pr-link",
    );
  });
});

// ------------------------------------------------------------------ sessions

const SESSION_LINES = [
  { type: "system", subtype: "init", session_id: "s1", tools: [] },
  {
    type: "user",
    message: { role: "user", content: "Build the **quote** screen" },
    session_id: "s1",
  },
  {
    type: "assistant",
    message: {
      role: "assistant",
      content: [{ type: "thinking", thinking: "secret plan" }],
    },
  },
  {
    type: "assistant",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "I'll look at the **files** first." }],
    },
  },
  {
    type: "assistant",
    message: {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "t1",
          name: "Bash",
          input: {
            command: "ls -la src\necho more",
            description: "List files",
          },
        },
      ],
    },
  },
  {
    type: "user",
    message: {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "t1", content: "cli.ts\nweb" },
      ],
    },
  },
  {
    type: "control_request",
    request_id: "r0",
    request: { subtype: "can_use_tool", tool_name: "Bash" },
  },
  { type: "result", subtype: "success", result: "Done" },
].map((line) => JSON.stringify(line));

function session(overrides: Partial<FactorySession> = {}): FactorySession {
  return {
    id: "s1",
    item: "F-112",
    role: "builder",
    title: "Build the quote screen",
    state: "stopped",
    connected: true,
    content: "full",
    startedAt: "2026-12-03T03:00:00Z",
    turnStartedAt: "2026-12-03T03:10:00Z",
    turnStoppedAt: "2026-12-03T03:20:00Z",
    updatedAt: "2026-12-03T03:20:00Z",
    lastMessage: "Done",
    pendingApproval: null,
    lastApproval: null,
    snapshot: {
      at: "2026-12-03T03:20:00Z",
      bytes: 400,
      lines: SESSION_LINES.length,
    },
    exit: null,
    ...overrides,
  };
}

describe("a session's transcript", () => {
  it("sums a tool call up by its command, file or pattern", () => {
    expect(toolSummary({ file_path: "/a/b.ts", content: "x" })).toBe("/a/b.ts");
    expect(toolSummary({ pattern: "TODO", path: "src" })).toBe("src");
    expect(toolSummary({ other: "first string" })).toBe("first string");
    expect(toolSummary({ command: "x".repeat(200) })).toHaveLength(120);
    expect(toolSummary(null)).toBe("");
  });

  it("puts live lines in their places, so a repeat lands once", () => {
    let lines = mergeLines([], 0, ["a", "b"]);
    lines = mergeLines(lines, 4, ["e"]);
    expect(heldThrough(lines)).toBe(2);
    lines = mergeLines(lines, 1, ["b", "c", "d"]);
    expect(lines).toEqual(["a", "b", "c", "d", "e"]);
    expect(heldThrough(lines)).toBe(5);
  });

  it("names a session's state", () => {
    expect(sessionBadge(session()).label).toBe("Stopped");
    expect(sessionBadge(session({ state: "live" })).label).toBe("Working");
    expect(sessionBadge(session({ state: "lost" })).label).toBe("Lost");
    expect(
      sessionBadge(
        session({
          state: "live",
          pendingApproval: {
            requestId: "r",
            tool: "Bash",
            description: null,
            input: null,
            at: "",
          },
        }),
      ).label,
    ).toBe("Needs approval");
  });

  it("reads a session page's address, and words an approval that waits", () => {
    expect(parseRoute("/f/fac/sessions/s%3A1")).toEqual({
      page: "session",
      factory: "fac",
      session: "s:1",
    });
    const thing = {
      gate: null,
      gateType: null,
      reason: "Approve Bash",
      approval: {
        session: "s1",
        role: "builder",
        tool: "Bash",
        requestId: "r1",
      },
    };
    expect(gateAction(thing)).toBe("Approve");
    expect(waitingNote(thing)).toBe("Builder needs approval: Bash");
  });
});

const line = (value: object) => JSON.stringify(value);
const said = (block: object, extra: object = {}, usage = { input_tokens: 0 }) =>
  line({
    type: "assistant",
    message: {
      role: "assistant",
      model: "claude-opus-5-5",
      content: [block],
      usage,
    },
    parent_tool_use_id: null,
    ...extra,
  });
const result = (id: string, content: string, is_error = false, extra = {}) =>
  line({
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content, is_error }],
    },
    parent_tool_use_id: null,
    ...extra,
  });
const bash = (id: string, command: string, extra: object = {}) =>
  said({ type: "tool_use", id, name: "Bash", input: { command } }, extra);

const CHAT_LINES = [
  line({ type: "system", subtype: "init", model: "claude-opus-5-5" }),
  line({ type: "user", message: { role: "user", content: "Fix the timeout" } }),
  said({
    type: "thinking",
    thinking:
      "I should find where the tool timeout is set first. Then change it.",
  }),
  bash("b1", "grep -rn timeout src/server"),
  result("b1", "src/server/tools.ts:4"),
  bash("b2", "rg timeout tests"),
  result("b2", "nothing", true),
  said({ type: "text", text: "Found it." }),
  said({
    type: "tool_use",
    id: "e1",
    name: "Edit",
    input: {
      file_path: "/work/kim/src/server/tools.ts",
      old_string: "const a = 1;\n  timeout: 30000,\n}",
      new_string: "const a = 1;\n  timeout: 60000,\n}",
    },
  }),
  result("e1", "ok"),
  said({
    type: "tool_use",
    id: "w1",
    name: "Write",
    input: { file_path: "/work/kim/notes.txt", content: "one\ntwo" },
  }),
  said({
    type: "tool_use",
    id: "td",
    name: "TodoWrite",
    input: {
      todos: [
        { content: "Find it", status: "completed" },
        { content: "Fix it", status: "in_progress" },
      ],
    },
  }),
  said({
    type: "tool_use",
    id: "ag",
    name: "Agent",
    input: {
      description: "Find callers of the timeout",
      subagent_type: "Explore",
      prompt: "Look",
    },
  }),
  bash("sub1", "grep -rn callers src", { parent_tool_use_id: "ag" }),
  result("sub1", "three", false, { parent_tool_use_id: "ag" }),
  said({ type: "text", text: "Three callers." }, { parent_tool_use_id: "ag" }),
  result("ag", "Three callers found"),
  line({
    type: "control_request",
    request_id: "r1",
    request: {
      subtype: "can_use_tool",
      tool_name: "Bash",
      input: { command: "npm run build" },
    },
  }),
  bash("b3", "npm run build"),
  line({
    type: "permission_decision",
    request_id: "r1",
    behavior: "deny",
    by: "owner",
    message: "Not now",
  }),
  result("b3", "Not now"),
  said(
    { type: "text", text: "Done." },
    {},
    {
      input_tokens: 2_000,
      cache_read_input_tokens: 40_000,
      cache_creation_input_tokens: 10_000,
    },
  ),
  line({ type: "result", subtype: "success", total_cost_usd: 0.4249 }),
];
// The refused call's result is an error.
CHAT_LINES[CHAT_LINES.length - 3] = result("b3", "Not now", true);

describe("a session's chat", () => {
  it("counts a command's own permission error as failed, and only Claude's refusals as refused", () => {
    const items = chat([
      line({ type: "user", message: { role: "user", content: "Go" } }),
      bash("x1", "./run.sh"),
      result("x1", "bash: ./run.sh: Permission denied", true),
      bash("x2", "git push"),
      result("x2", "git@github.com: Permission denied (publickey).", true),
      bash("x3", "curl -X POST localhost"),
      result("x3", "curl: (7) Failed to connect: Connection refused", true),
      bash("x4", "rm -rf dist"),
      result(
        "x4",
        "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.",
        true,
      ),
      bash("x5", "npm publish"),
      result(
        "x5",
        "Permission to use Bash with command npm publish has been denied.",
        true,
      ),
    ]);
    const step = items.find((item) => item.kind === "step")!;
    expect(step).toMatchObject({ failed: 3, refused: 2 });
    expect(
      step.kind === "step" && step.tools.map((tool) => tool.refused),
    ).toEqual([false, false, false, true, true]);
  });

  it("groups the main session's calls into steps between words", () => {
    const items = chat(CHAT_LINES);
    expect(items.map((item) => item.kind)).toEqual([
      "user",
      "thinking",
      "step",
      "assistant",
      "step",
      "assistant",
      "stop",
    ]);
    const [first, second] = items.filter((item) => item.kind === "step");
    expect(first).toMatchObject({
      did: "Searched the code",
      count: "2 commands",
      failed: 1,
      refused: 0,
    });
    expect(items[1]).toMatchObject({
      text: "I should find where the tool timeout is set first.",
    });
    // The subagent's calls are inside it, not steps of their own.
    expect(second).toMatchObject({ count: "5 calls", refused: 1, failed: 0 });
    expect(second!.did).toBe(
      "Changed files, updated the plan, asked a subagent and ran commands",
    );
    const agent = second!.tools.find((tool) => tool.name === "Agent")!;
    expect(agent.description).toBe("Find callers of the timeout");
    expect(agent.children!.map((child) => child.kind)).toEqual([
      "tool",
      "assistant",
    ]);
    expect(agent.output).toBe("Three callers found");
    // The owner's refusal sits at the call it settled, with the reason.
    const build = second!.tools.find((tool) => tool.id === "b3")!;
    expect(build).toMatchObject({
      refused: true,
      decision: { allowed: false, by: "owner", reason: "Not now" },
    });
    expect(decisionWords(build.decision!)).toBe("Refused by you");
    const edit = second!.tools[0]!;
    expect(edit.diff).toEqual([
      { kind: "same", text: "const a = 1;" },
      { kind: "del", text: "  timeout: 30000," },
      { kind: "ins", text: "  timeout: 60000," },
      { kind: "same", text: "}" },
    ]);
    expect(second!.tools[1]!.diff).toEqual([
      { kind: "ins", text: "one" },
      { kind: "ins", text: "two" },
    ]);
    expect(second!.tools[2]!.todos).toEqual([
      { content: "Find it", done: true },
      { content: "Fix it", done: false },
    ]);
  });

  it("treats an older Task call as a subagent, and drops lines of a parent it doesn't know", () => {
    const items = chat([
      said({
        type: "tool_use",
        id: "t",
        name: "Task",
        input: { description: "Look around", prompt: "x" },
      }),
      bash("x", "ls", { parent_tool_use_id: "t" }),
      bash("y", "ls", { parent_tool_use_id: "nobody" }),
    ]);
    expect(items).toHaveLength(1);
    const step = items[0] as Extract<(typeof items)[number], { kind: "step" }>;
    expect(step.tools).toHaveLength(1);
    expect(step.tools[0]!.shape).toBe("agent");
    expect(step.tools[0]!.children).toHaveLength(1);
  });

  it("reads the status line's figures", () => {
    expect(sessionFigures(CHAT_LINES)).toEqual({
      cost: 0.4249,
      context: 52_000,
      model: "claude-opus-5-5",
    });
    expect(modelName("claude-opus-5-5")).toBe("Opus 5.5");
    expect(modelName("claude-sonnet-4-5-20250929")).toBe("Sonnet 4.5");
    expect(modelName("claude-opus-4-6[1m]")).toBe("Opus 4.6");
    expect(modelName("claude-haiku-5-5")).toBe("Haiku 5.5");
    expect(clockText(12_400)).toBe("12s");
    expect(clockText(65_000)).toBe("1m 05s");
    expect(clockText(2 * 3_600_000 + 3 * 60_000)).toBe("2h 03m");
    expect(thousands(52_000)).toBe("52k");
    expect(firstSentence("Plain words")).toBe("Plain words");
    expect(lineDiff("a", "a")).toEqual([{ kind: "same", text: "a" }]);
  });
});

const approvalWaiting = {
  item: "F-112",
  title: "Quote templates: list and editor",
  station: "walkthrough",
  reason: "Approve Bash",
  since: "2026-12-03T03:40:00Z",
  gate: null,
  gateType: null,
  options: null,
  pick: null,
  question: null,
  approval: { session: "s1", role: "builder", tool: "Bash", requestId: "r1" },
};
const pending = {
  requestId: "r1",
  tool: "Bash",
  description: "Run the tests",
  input: JSON.stringify({ command: "npm test" }),
  at: "2026-12-03T03:40:00Z",
};

describe("the session page", () => {
  it("shows the snapshot, then live lines while open, and the reply box once stopped", async () => {
    snapshot = gzipSync(`${SESSION_LINES.join("\n")}\n`);
    view = example({ sessions: [session({ state: "live" })] });
    render(<Session factory="fac" session="s1" />);
    const list = await screen.findByRole("region", { name: "Transcript" });
    expect(await within(list).findByText("files")).toBeInTheDocument();
    expect(list).toHaveTextContent("Build the **quote** screen");
    // A thought is one line.
    expect(list).toHaveTextContent("secret plan");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Build the quote screen",
    );
    expect(screen.getByText("Live")).toBeInTheDocument();
    // The current step is open; its command's output folded under it.
    const step = within(list).getByTestId("step");
    expect(step).toHaveAttribute("open");
    expect(step.querySelector("summary")).toHaveTextContent(
      "Ran commands, 1 command",
    );
    const tool = within(step)
      .getByText("ls -la src", { selector: "code" })
      .closest("details")!;
    expect(tool).not.toHaveAttribute("open");
    fireEvent.click(within(tool).getByText("ls -la src", { selector: "code" }));
    expect(tool).toHaveAttribute("open");
    expect(tool).toHaveTextContent("1 more line");
    expect(tool.querySelector(".call-script")).toHaveTextContent("echo more");
    expect(tool).toHaveTextContent("cli.ts");
    expect(
      screen.getByRole("group", { name: "Session status" }),
    ).toHaveTextContent(/Working/);
    // Working: no reply box.
    expect(screen.queryByRole("form", { name: "Reply" })).toBeNull();
    // The page streams while open: the session's socket.
    const live = sockets.find((socket) => socket.url.includes("/sessions/s1"))!;
    expect(live.url).toMatch(/\/ws\/factories\/fac\/sessions\/s1$/);
    await act(async () => {
      live.onmessage?.({
        data: JSON.stringify({
          type: "lines",
          from: SESSION_LINES.length,
          lines: [
            JSON.stringify({
              type: "assistant",
              message: {
                role: "assistant",
                content: [{ type: "text", text: "Now the **editor**." }],
              },
            }),
          ],
        }),
      });
    });
    expect(await within(list).findByText("editor")).toBeInTheDocument();
    // It follows the end, until the owner scrolls up.
    expect(window.scrollTo).toHaveBeenCalled();
    vi.mocked(window.scrollTo).mockClear();
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 5_000,
    });
    fireEvent.scroll(window);
    await act(async () => {
      live.onmessage?.({
        data: JSON.stringify({
          type: "lines",
          from: SESSION_LINES.length + 1,
          lines: [
            JSON.stringify({
              type: "assistant",
              message: {
                role: "assistant",
                content: [{ type: "text", text: "And the list." }],
              },
            }),
          ],
        }),
      });
    });
    expect(await within(list).findByText("And the list.")).toBeInTheDocument();
    expect(window.scrollTo).not.toHaveBeenCalled();
    Reflect.deleteProperty(document.documentElement, "scrollHeight");
    // The turn ends: a reply goes to the session.
    await push(example({ sessions: [session({ state: "stopped" })] }));
    const reply = await screen.findByRole("form", { name: "Reply" });
    fireEvent.change(within(reply).getByRole("textbox"), {
      target: { value: "Add a test too" },
    });
    fireEvent.click(within(reply).getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        url: "/api/browser/factories/fac/sessions/s1/reply",
        body: { text: "Add a test too" },
      }),
    );
  });

  it("pins a pending approval: approve, or deny with a message", async () => {
    view = example({
      sessions: [session({ state: "live", pendingApproval: pending })],
      waiting: [approvalWaiting],
    });
    render(<Session factory="fac" session="s1" />);
    const card = await screen.findByRole("region", { name: "Approval needed" });
    expect(card).toHaveTextContent("Bash");
    expect(card).toHaveTextContent("Run the tests");
    expect(card).toHaveTextContent("npm test");
    expect(card).not.toHaveTextContent('"command"');
    fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        url: "/api/browser/factories/fac/sessions/s1/approval",
        body: { requestId: "r1", behavior: "allow" },
      }),
    );
    fireEvent.click(within(card).getByRole("button", { name: "Deny" }));
    fireEvent.change(within(card).getByLabelText(/Why not/), {
      target: { value: "Not the whole suite" },
    });
    fireEvent.click(within(card).getByRole("button", { name: "Deny" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        url: "/api/browser/factories/fac/sessions/s1/approval",
        body: {
          requestId: "r1",
          behavior: "deny",
          message: "Not the whole suite",
        },
      }),
    );
    // Settled: the card goes; the decision shows at its call, in the transcript.
    await push(
      example({
        sessions: [
          session({
            state: "live",
            lastApproval: {
              requestId: "r1",
              tool: "Bash",
              behavior: "deny",
              by: "owner",
              at: "2026-12-03T03:41:00Z",
            },
          }),
        ],
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Approval needed" }),
      ).toBeNull(),
    );
    expect(screen.queryByText(/Denied Bash by you/)).toBeNull();
  });

  it("draws each tool its own way, the current step open, and says the status", async () => {
    snapshot = gzipSync(`${CHAT_LINES.join("\n")}\n`);
    view = example({
      sessions: [
        session({ snapshot: { at: "", bytes: 1, lines: CHAT_LINES.length } }),
      ],
    });
    render(<Session factory="fac" session="s1" />);
    const list = await screen.findByRole("region", { name: "Transcript" });
    await within(list).findByText("Done.");
    const steps = within(list).getAllByTestId("step");
    expect(steps.map((step) => step.hasAttribute("open"))).toEqual([
      false,
      true,
    ]);
    expect(steps[0]!.querySelector("summary")).toHaveTextContent(
      "Searched the code, 2 commands, 1 failed",
    );
    expect(within(steps[1]!).getByText("1 refused")).toHaveClass("step-bad");
    expect(steps[1]!.querySelector("del")).toHaveTextContent("timeout: 30000,");
    expect(steps[1]!.querySelector("ins")).toHaveTextContent("timeout: 60000,");
    expect(within(steps[1]!).getByText("src/server/tools.ts")).toBeTruthy();
    expect(
      within(steps[1]!).getByRole("checkbox", { name: "Find it" }),
    ).toHaveAttribute("aria-checked", "true");
    const agent = within(steps[1]!).getByTestId("subagent");
    expect(agent.querySelector("summary")).toHaveTextContent(
      "Find callers of the timeout",
    );
    expect(agent).not.toHaveAttribute("open");
    expect(agent).toHaveTextContent("Three callers.");
    expect(
      within(steps[1]!).getByText("Refused by you:").closest("p"),
    ).toHaveTextContent("Refused by you: Not now");
    // The owner opens the first step: it stays open with the current one.
    fireEvent.click(steps[0]!.querySelector("summary")!);
    expect(steps[0]).toHaveAttribute("open");
    const status = screen.getByRole("group", { name: "Session status" });
    expect(status).toHaveTextContent("Waiting");
    expect(status).toHaveTextContent("10m 00s this turn");
    expect(status).toHaveTextContent("$0.42");
    expect(status).toHaveTextContent("52k context");
    expect(status).toHaveTextContent("Opus 5.5");
    expect(status).not.toHaveTextContent("claude-opus");
  });

  it("shows a subagent's report once when it repeats its last words", async () => {
    const lines = [
      ...CHAT_LINES.slice(0, -1),
      line({ type: "result", subtype: "success", total_cost_usd: 0.4249 }),
    ];
    const at = lines.findIndex((one) => one.includes("Three callers found"));
    lines[at] = result("ag", "Three callers.");
    snapshot = gzipSync(`${lines.join("\n")}\n`);
    view = example({
      sessions: [
        session({ snapshot: { at: "", bytes: 1, lines: lines.length } }),
      ],
    });
    render(<Session factory="fac" session="s1" />);
    const agent = await screen.findByTestId("subagent");
    expect(within(agent).getAllByText("Three callers.")).toHaveLength(1);
  });

  it("types the agent's words as they come, until its finished text lands", async () => {
    snapshot = gzipSync(`${SESSION_LINES.join("\n")}\n`);
    view = example({ sessions: [session({ state: "live" })] });
    render(<Session factory="fac" session="s1" />);
    const list = await screen.findByRole("region", { name: "Transcript" });
    await within(list).findByText("files");
    const live = sockets.find((socket) => socket.url.includes("/sessions/s1"))!;
    await act(async () => {
      live.onmessage?.({
        data: JSON.stringify({ type: "partial", text: "The slow tests are" }),
      });
    });
    expect(await within(list).findByText("The slow tests are")).toBeTruthy();
    await act(async () => {
      live.onmessage?.({
        data: JSON.stringify({
          type: "lines",
          from: SESSION_LINES.length,
          lines: [said({ type: "text", text: "The slow tests are fixed." })],
        }),
      });
    });
    expect(
      await within(list).findByText("The slow tests are fixed."),
    ).toBeTruthy();
    expect(within(list).queryByText("The slow tests are")).toBeNull();
  });

  it("says a finished session can't be replied to, and a stopped one needs its relay", async () => {
    view = example({ sessions: [session({ state: "ended" })] });
    const { unmount } = render(<Session factory="fac" session="s1" />);
    expect(
      await screen.findByText(
        "This session has finished. Replying to a finished session isn't possible from kim yet.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Reply" })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    unmount();
    view = example({
      sessions: [session({ state: "stopped", connected: false })],
    });
    render(<Session factory="fac" session="s1" />);
    const reply = await screen.findByRole("form", { name: "Reply" });
    expect(within(reply).getByRole("button", { name: "Send" })).toBeDisabled();
    expect(reply).toHaveTextContent("relay isn't connected");
  });

  it("says when a session sends no transcript", async () => {
    view = example({
      sessions: [session({ content: "none", snapshot: null })],
    });
    render(<Session factory="fac" session="s1" />);
    expect(
      await screen.findByText(/sends kim no transcript/),
    ).toBeInTheDocument();
    expect(sockets.some((socket) => socket.url.includes("/sessions/"))).toBe(
      false,
    );
  });
});

describe("sessions on the floor and the item page", () => {
  it("offers an approval in Waiting for you, opening the session", async () => {
    view = example({ waiting: [approvalWaiting, ...example().waiting] });
    render(<Floor factory="fac" />);
    const waiting = await screen.findByRole("region", {
      name: "Waiting for you",
    });
    expect(
      within(waiting).getByRole("link", { name: "Approve" }),
    ).toHaveAttribute("href", "/f/fac/sessions/s1");
    expect(waiting).toHaveTextContent("Builder needs approval: Bash");
  });

  it("lists an item's sessions, each linking to its page", async () => {
    view = example({
      sessions: [
        session({
          id: "s2",
          role: "verifier",
          title: null,
          state: "live",
          updatedAt: "2026-12-03T03:50:00Z",
        }),
        session(),
        session({ id: "s3", item: "F-114" }),
      ],
    });
    render(<Item factory="fac" item="F-112" />);
    const sessions = await screen.findByRole("region", { name: "Sessions" });
    const links = within(sessions).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/f/fac/sessions/s2",
      "/f/fac/sessions/s1",
    ]);
    expect(links[0]).toHaveTextContent("verifier");
    expect(links[0]).toHaveTextContent("Working");
    expect(links[1]).toHaveTextContent("Build the quote screen");
    expect(links[1]).toHaveTextContent("Stopped");
  });
});

// ------------------------------------------------- time, tokens, folds, sheets

describe("an item's time and tokens", () => {
  it("writes a length of time in its two largest units", () => {
    expect(compactDuration(20_000)).toBe("<1m");
    expect(compactDuration(42 * 60_000)).toBe("42m");
    expect(compactDuration(60 * 60_000)).toBe("1h");
    expect(compactDuration(190 * 60_000)).toBe("3h 10m");
    expect(compactDuration((2 * 24 + 4) * 3_600_000 + 59 * 60_000)).toBe(
      "2d 4h",
    );
    expect(compactDuration(3 * 24 * 3_600_000)).toBe("3d");
    expect(compactDuration(-5)).toBe("<1m");
  });

  it("writes tokens in a few figures", () => {
    expect(tokensText(0)).toBe("0 tokens");
    expect(tokensText(1)).toBe("1 token");
    expect(tokensText(850)).toBe("850 tokens");
    expect(tokensText(3_400)).toBe("3.4k tokens");
    expect(tokensText(85_000)).toBe("85k tokens");
    expect(tokensText(850_000)).toBe("850k tokens");
    expect(tokensText(999_950)).toBe("1M tokens");
    expect(tokensText(3_400_000)).toBe("3.4M tokens");
    expect(tokensText(12_000_000)).toBe("12M tokens");
    expect(compactCount(2_500_000_000)).toBe("2.5B");
  });

  it("counts to now while it runs, to its finish once done, and shows neither when null", () => {
    const now = Date.parse("2026-12-03T03:10:00Z");
    const running = {
      startedAt: "2026-12-03T00:00:00Z",
      finishedAt: null,
      tokens: 850_000,
    };
    expect(itemDuration(running, now)).toBe("3h 10m");
    expect(itemUsage(running, now)).toBe("3h 10m · 850k tokens");
    expect(
      itemUsage({ ...running, finishedAt: "2026-12-03T00:42:00Z" }, now),
    ).toBe("42m · 850k tokens");
    expect(itemUsage({ ...running, tokens: null }, now)).toBe("3h 10m");
    expect(itemUsage({ ...running, startedAt: null }, now)).toBe("850k tokens");
    expect(
      itemUsage({ startedAt: null, finishedAt: null, tokens: null }, now),
    ).toBeNull();
  });

  const kinds = {
    input: 388,
    cacheWrite: 600_000,
    cacheRead: 8_500_000,
    output: 69_000,
  };

  it("writes the tokens by kind: in, out and the share cached", () => {
    expect(kindsText(kinds)).toBe("600k in · 69k out · 93% cached");
    expect(
      kindsText({
        input: 5_000,
        cacheWrite: 20_000,
        cacheRead: 0,
        output: 900,
      }),
    ).toBe("25k in · 900 out · 0% cached");
  });

  it("rounds the cache hit down, and is 0 with no input at all", () => {
    expect(cacheHitPercent(kinds)).toBe(93);
    expect(
      cacheHitPercent({ input: 4, cacheWrite: 0, cacheRead: 996, output: 0 }),
    ).toBe(99);
    expect(
      cacheHitPercent({ input: 0, cacheWrite: 0, cacheRead: 0, output: 5 }),
    ).toBe(0);
  });

  it("shows the kinds when the engine sent them, else the single total", () => {
    const now = Date.parse("2026-12-03T03:10:00Z");
    const item = {
      startedAt: "2026-12-03T00:00:00Z",
      finishedAt: null,
      tokens: 14_000_000,
    };
    expect(itemUsage({ ...item, kinds }, now)).toBe(
      "3h 10m · 600k in · 69k out · 93% cached",
    );
    expect(itemUsage({ ...item, kinds: null }, now)).toBe(
      "3h 10m · 14M tokens",
    );
    expect(itemUsage({ ...item, tokens: null, kinds: null }, now)).toBe(
      "3h 10m",
    );
    expect(
      itemUsage({ ...item, startedAt: null, tokens: null, kinds }, now),
    ).toBe("600k in · 69k out · 93% cached");
  });
});

describe("a station's fold", () => {
  const build = { id: "build", terminal: false };
  const done = { id: "done", terminal: true };

  it("starts folded when it is empty or a resting place", () => {
    expect(isFolded({}, build, 2)).toBe(false);
    expect(isFolded({}, build, 0)).toBe(true);
    expect(isFolded({}, done, 5)).toBe(true);
  });

  it("keeps the owner's choice, and forgets one that is the default again", () => {
    let folds = withFold({}, build, 2, true);
    expect(folds).toEqual({ build: true });
    expect(isFolded(folds, build, 2)).toBe(true);
    folds = withFold(folds, done, 5, false);
    expect(isFolded(folds, done, 5)).toBe(false);
    folds = withFold(folds, build, 0, false);
    expect(isFolded(folds, build, 0)).toBe(false);
    expect(withFold(folds, build, 2, false)).toEqual({ done: false });
  });

  it("is remembered per factory, and survives blocked or broken storage", () => {
    writeFolds("fac", { build: true });
    expect(readFolds("fac")).toEqual({ build: true });
    expect(readFolds("other")).toEqual({});
    localStorage.setItem(foldsKey("fac"), '{"build":"yes","done":false}');
    expect(readFolds("fac")).toEqual({ done: false });
    localStorage.setItem(foldsKey("fac"), "not json");
    expect(readFolds("fac")).toEqual({});
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readFolds("fac", blocked)).toEqual({});
    expect(() => writeFolds("fac", {}, blocked)).not.toThrow();
  });
});

describe("the floor's sheet, folds and cards", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/f/fac");
  });
  const board = async () => {
    localStorage.setItem(FLOOR_VIEW_KEY, "board");
    render(<Floor factory="fac" />);
    return screen.findByRole("group", { name: "Items by station" });
  };

  it("reads the item a sheet address names", () => {
    expect(sheetUrl("fac", "F 1")).toBe("/f/fac?item=F%201");
    expect(sheetItem("?item=F%201")).toBe("F 1");
    expect(sheetItem("")).toBeNull();
  });

  it("opens an item in a sheet, with its address, and closes it with Escape", async () => {
    const stations = await board();
    const title = within(stations).getByRole("link", {
      name: "Trades product: menu and words",
    });
    expect(title).toHaveAttribute("href", "/f/fac?item=F-113");
    // Beside it, the way straight to the full page.
    expect(
      within(stations).getByRole("link", {
        name: "Trades product: menu and words: open the full page",
      }),
    ).toHaveAttribute("href", "/f/fac/items/F-113");

    fireEvent.click(title);
    const sheet = screen.getByRole("dialog", {
      name: "F-113: Trades product: menu and words",
    });
    expect(window.location.search).toBe("?item=F-113");
    // The item's page, in the sheet.
    expect(
      within(sheet).getByRole("region", { name: "History" }),
    ).toBeInTheDocument();
    expect(
      within(sheet).getByRole("link", { name: "Full page" }),
    ).toHaveAttribute("href", "/f/fac/items/F-113");

    fireEvent.keyDown(sheet, { key: "Escape" });
    // Back is how it closes: the address loses the item.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(window.location.search).toBe("");
  });

  it("opens the sheet an address names, and closes it without a floor behind", async () => {
    window.history.replaceState(null, "", "/f/fac?item=F-113");
    render(<Floor factory="fac" />);
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.location.pathname + window.location.search).toBe("/f/fac");
  });

  it("opens the sheet from anywhere on a card but its links", async () => {
    const stations = await board();
    const card = within(stations)
      .getByRole("link", { name: "Trades product: menu and words" })
      .closest("article")!;
    fireEvent.click(within(card).getByText("F-113"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("folds and opens any station, remembering it for this factory", async () => {
    const stations = await board();
    // Empty stations and resting places start folded; the rest open.
    expect(
      within(stations).getByRole("button", {
        name: "0 Contract: no items. Expand",
      }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(
      within(stations).getByRole("button", { name: "3 Done: 3 items. Expand" }),
    ).toBeInTheDocument();
    expect(
      within(stations).queryByRole("link", { name: "Price list import" }),
    ).toBeNull();

    fireEvent.click(
      within(stations).getByRole("button", { name: "Collapse Queued" }),
    );
    fireEvent.click(
      within(stations).getByRole("button", { name: "3 Done: 3 items. Expand" }),
    );
    fireEvent.click(
      within(stations).getByRole("button", {
        name: "0 Contract: no items. Expand",
      }),
    );
    expect(
      within(stations).getByRole("button", {
        name: "3 Queued: 3 items. Expand",
      }),
    ).toBeInTheDocument();
    expect(
      within(stations).getByRole("link", { name: "Price list import" }),
    ).toBeInTheDocument();
    expect(
      within(
        within(stations).getByRole("region", { name: "Contract" }),
      ).getByText("Nothing here"),
    ).toBeInTheDocument();
    expect(readFolds("fac")).toEqual({
      queued: true,
      done: false,
      contract: false,
    });

    cleanup();
    const again = await board();
    expect(
      within(again).getByRole("button", { name: "Collapse Done" }),
    ).toBeInTheDocument();
    expect(
      within(again).getByRole("button", { name: "3 Queued: 3 items. Expand" }),
    ).toBeInTheDocument();
  });

  it("folds the list's stations with the same choices", async () => {
    render(<Floor factory="fac" />);
    const done = await screen.findByRole("region", { name: "Done" });
    expect(within(done).queryByRole("link")).toBeNull();
    fireEvent.click(within(done).getByRole("button", { name: /^Done/ }));
    expect(
      within(done).getByRole("link", { name: "Price list import" }),
    ).toBeInTheDocument();
    expect(readFolds("fac")).toEqual({ done: false });
  });

  it("marks a card that waits for the owner, with what it waits for", async () => {
    const stations = await board();
    expect(
      within(stations).getByRole("link", {
        name: /Waiting for you\s*Watch the walkthrough/,
      }),
    ).toHaveAttribute("href", "/f/fac/gates/f112-walkthrough-1");
    expect(
      within(stations).getByRole("link", {
        name: /Waiting for you\s*Stuck after 3 bounces at verify/,
      }),
    ).toHaveAttribute("href", "/f/fac/gates/f114-decision");
    // A card nobody waits on says nothing of the kind.
    const card = within(stations)
      .getByRole("link", { name: "Trades product: menu and words" })
      .closest("article")!;
    expect(card).not.toHaveTextContent("Waiting for you");
    // The page's heading counts them.
    expect(screen.getByText("3 waiting for you")).toBeInTheDocument();
  });

  it("shows a card's time and tokens on one line, and neither when null", async () => {
    const state = structuredClone(EXAMPLE);
    const item = state.items.find((known) => known.id === "F-113")!;
    item.startedAt = "2026-12-03T00:00:00Z";
    item.finishedAt = "2026-12-03T03:10:00Z";
    item.tokens = 850_000;
    item.kinds = null;
    const bare = state.items.find((known) => known.id === "F-117")!;
    bare.startedAt = bare.finishedAt = bare.tokens = null;
    view = example({ state });
    const stations = await board();
    const card = (name: string) =>
      within(stations).getByRole("link", { name }).closest("article")!;
    expect(card("Trades product: menu and words")).toHaveTextContent(
      "3h 10m · 850k tokens",
    );
    expect(card("Invoice from a finished job")).not.toHaveTextContent("tokens");

    cleanup();
    render(<Item factory="fac" item="F-113" />);
    const summary = await screen.findByRole("region", { name: "Summary" });
    expect(summary).toHaveTextContent("Time taken3h 10m");
    expect(summary).toHaveTextContent("Tokens850k");
    expect(summary).not.toHaveTextContent("Cached");
  });

  it("shows a card's and the summary's tokens by kind: in, out and the share cached", async () => {
    const state = structuredClone(EXAMPLE);
    const item = state.items.find((known) => known.id === "F-113")!;
    item.startedAt = "2026-12-03T00:00:00Z";
    item.finishedAt = "2026-12-03T03:10:00Z";
    item.tokens = 9_169_388;
    item.kinds = {
      input: 388,
      cacheWrite: 600_000,
      cacheRead: 8_500_000,
      output: 69_000,
    };
    view = example({ state });
    const stations = await board();
    const card = within(stations)
      .getByRole("link", { name: "Trades product: menu and words" })
      .closest("article")!;
    expect(card).toHaveTextContent("3h 10m · 600k in · 69k out · 93% cached");

    cleanup();
    render(<Item factory="fac" item="F-113" />);
    const summary = await screen.findByRole("region", { name: "Summary" });
    expect(summary).not.toHaveTextContent("Tokens");
    const row = (term: string) =>
      within(summary).getByText(term, { selector: "dt" }).nextElementSibling!;
    expect(row("In")).toHaveTextContent("600k");
    expect(row("In")).toHaveAttribute("title", "600,388");
    expect(row("Out")).toHaveTextContent("69k");
    expect(row("Out")).toHaveAttribute("title", "69,000");
    expect(row("Cached")).toHaveTextContent("93%");
    expect(row("Cached")).toHaveAttribute(
      "title",
      "8,500,000 of 9,100,388 input tokens from the cache",
    );
  });
});

describe("a gate's summary", () => {
  it("is drawn as Markdown: a lead, then its list", async () => {
    const state = structuredClone(EXAMPLE);
    state.gates.find((gate) => gate.id === "f112-walkthrough-1")!.summary =
      "Acted out at both widths.\n\n- **Add a template** at 1280 and 390px: checks pass\n- **Edit a line** at 1280px: checks pass";
    view = example({ state });
    render(<Gate factory="fac" gate="f112-walkthrough-1" />);
    expect(
      await screen.findByText("Acted out at both widths."),
    ).toBeInTheDocument();
    const items = screen
      .getAllByRole("listitem")
      .filter((item) => item.closest(".gate-summary"));
    expect(items.map((item) => item.textContent)).toEqual([
      "Add a template at 1280 and 390px: checks pass",
      "Edit a line at 1280px: checks pass",
    ]);
    expect(within(items[0]!).getByText("Add a template").tagName).toBe(
      "STRONG",
    );
    expect(screen.queryByText(/\*\*/)).toBeNull();
  });
});

describe("the backlog", () => {
  const entry = (
    issue: number,
    kind: "bug" | "factory" | "change",
    extra: Partial<FactoryBacklogEntry> = {},
  ): FactoryBacklogEntry => ({
    issue,
    title: `Issue title ${issue}`,
    kind,
    screens: false,
    mockupAgreed: false,
    waits: null,
    url: `https://github.com/o/r/issues/${issue}`,
    stage: null,
    step: null,
    ...extra,
  });
  const issuesView = (backlog: FactoryBacklogEntry[]) => {
    const next = example();
    next.state = { ...next.state!, stages: [], backlog };
    return next;
  };
  const BACKLOG = [
    entry(61, "bug"),
    entry(36, "factory"),
    entry(71, "factory", { waits: "waits on #70" }),
    entry(65, "change", { screens: true }),
    entry(64, "change", { screens: true, mockupAgreed: true }),
  ];

  it("lists the issues in the feed's order, grouped, each row with one link to its issue", async () => {
    view = issuesView(BACKLOG);
    const { container } = render(<Backlog factory="fac" />);
    await screen.findByRole("heading", { level: 1, name: "Backlog" });
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["Bugs 1", "Factory fixes 2", "Changes 2"]);
    const rows = [...container.querySelectorAll("[data-issue]")];
    expect(rows.map((row) => row.getAttribute("data-issue"))).toEqual([
      "61",
      "36",
      "71",
      "65",
      "64",
    ]);
    for (const [at, row] of rows.entries()) {
      const links = within(row as HTMLElement).getAllByRole("link");
      expect(links).toHaveLength(1);
      expect(links[0]).toHaveAttribute("href", BACKLOG[at]!.url);
      expect(links[0]).toHaveTextContent(BACKLOG[at]!.title);
    }
    expect(rows[2]).toHaveTextContent("Waits on #70");
    expect(rows[3]).toHaveTextContent("Needs a mockup");
    expect(rows[4]).not.toHaveTextContent("Needs a mockup");
    expect(rows[0]).toHaveTextContent("Next");
    expect(screen.queryByText(/No stages are waiting to be worked/)).toBeNull();
  });

  it("leaves out an empty group", async () => {
    view = issuesView([entry(65, "change", { screens: true })]);
    render(<Backlog factory="fac" />);
    await screen.findByRole("heading", { level: 1, name: "Backlog" });
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["Changes 1"]);
  });

  it("says nothing waits when the backlog is empty", async () => {
    view = issuesView([]);
    render(<Backlog factory="fac" />);
    expect(
      await screen.findByText(/Nothing is waiting to be added/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/No stages are waiting/)).toBeNull();
  });

  it("links the backlog from an issue project's floor, with its count", async () => {
    view = issuesView(BACKLOG);
    render(<Floor factory="fac" />);
    expect(
      await screen.findByRole("link", { name: "Backlog · 5" }),
    ).toHaveAttribute("href", "/f/fac/backlog");
  });

  it("links an empty backlog as Backlog · 0", async () => {
    view = issuesView([]);
    render(<Floor factory="fac" />);
    expect(
      await screen.findByRole("link", { name: "Backlog · 0" }),
    ).toHaveAttribute("href", "/f/fac/backlog");
  });

  it("keeps a stages project's floor without a backlog link", async () => {
    render(<Floor factory="fac" />);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("link", { name: /^Backlog/ })).toBeNull();
  });
});

// ------------------------------------------------------- several factories

describe("a project with several factories", () => {
  const FAST = ["queued", "contract", "build", "verify", "ci", "merge", "done"];
  const fastItems = new Set(["F-114", "F-117", "F-108"]);
  const factories = (fast = 2) => [
    {
      id: "main",
      name: "Main",
      stations: EXAMPLE.stations.map((station) => station.id),
      parallel: 4,
      working: 3,
    },
    { id: "fast", name: "Fast", stations: FAST, parallel: fast, working: 1 },
  ];
  const several = (fast = 2): FactoryView => {
    const base = example();
    const state = {
      ...base.state!,
      factories: factories(fast),
      items: base.state!.items.map((item) => ({
        ...item,
        factory: fastItems.has(item.id) ? "fast" : "main",
      })),
    };
    return { ...base, state, ownerParallels: {} };
  };

  it("draws a region only for two or more factories", () => {
    expect(floorFactories(EXAMPLE)).toEqual([]);
    expect(
      floorFactories({ factories: factories().slice(0, 1) } as never),
    ).toEqual([]);
    expect(floorFactories(several().state).map((f) => f.id)).toEqual([
      "main",
      "fast",
    ]);
  });

  it("gives each factory its own items and stations", () => {
    const state = several().state!;
    const [main, fast] = state.factories;
    expect(itemsOfFactory(state, "fast").map((item) => item.id)).toEqual([
      "F-114",
      "F-117",
      "F-108",
    ]);
    expect(factoryStations(state, fast!).map((station) => station.id)).toEqual(
      FAST,
    );
    // Dropped, with nothing dropped, is left out as on the one floor.
    expect(factoryStations(state, main!).map((station) => station.id)).toEqual(
      EXAMPLE.stations
        .map((station) => station.id)
        .filter((id) => id !== "dropped"),
    );
  });

  it("keeps each factory's number pending until the snapshot gives it", () => {
    const view = several();
    const fast = view.state!.factories[1]!;
    const owner = { fast: { to: 3, at: "2026-12-03T04:00:00Z" } };
    expect(
      factoryParallelView({ ...view, ownerParallels: owner }, fast),
    ).toMatchObject({ now: 2, pending: 3, wanted: 3, running: 1, backlog: 1 });
    expect(
      factoryParallelView(
        { ...view, ownerParallels: owner },
        view.state!.factories[0]!,
      ).pending,
    ).toBeNull();
    expect(
      factoryParallelView(
        { ...view, ownerParallels: owner },
        { ...fast, parallel: 3 },
      ).pending,
    ).toBeNull();
  });

  it("shows each factory as a region with its own number, stations and items", async () => {
    view = several();
    render(<Floor factory="fac" />);
    const main = await screen.findByRole("region", { name: "Main" });
    const fast = screen.getByRole("region", { name: "Fast" });
    expect(within(fast).getByRole("heading", { name: "Fast" })).toBeVisible();
    expect(fast).toHaveTextContent("2 at a time · 1 working");
    expect(main).toHaveTextContent("4 at a time · 3 working");
    const nav = within(fast).getByRole("navigation", {
      name: "Items at each station",
    });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => link.querySelector(".pipe-name")?.textContent),
    ).toEqual(["Queued", "Contract", "Build", "Verify", "CI", "Merge", "Done"]);
    expect(within(fast).queryByText(/Design check/)).toBeNull();
    for (const item of view.state!.items) {
      const region = fastItems.has(item.id) ? fast : main;
      const other = fastItems.has(item.id) ? main : fast;
      expect(within(region).getAllByText(item.title).length).toBeGreaterThan(0);
      expect(within(other).queryByText(item.title)).toBeNull();
    }
    // What waits stays one list, above the factories, each row naming its factory.
    const waiting = screen.getByRole("region", { name: "Waiting for you" });
    expect(
      waiting.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    for (const row of waiting.querySelectorAll(".floor-row"))
      expect(row.querySelector(".fac-tag")?.textContent).toMatch(
        /^.(Main|Fast)$/,
      );
    // The line keeps Stop/Run; the number is each factory's.
    const line = screen.getByRole("region", { name: "The line" });
    expect(within(line).queryByLabelText("At a time")).toBeNull();
    expect(screen.queryByRole("button", { name: "Board" })).toBeNull();
  });

  it("sends a factory's number with its id, and only that factory waits for it", async () => {
    view = several();
    render(<Floor factory="fac" />);
    const fast = await screen.findByRole("region", { name: "Fast" });
    const main = screen.getByRole("region", { name: "Main" });
    const field = within(fast).getByLabelText("At a time");
    fireEvent.change(field, { target: { value: "3" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(calls).toEqual([
        {
          method: "POST",
          url: "/api/browser/factories/fac/parallel",
          body: { to: 3, factory: "fast" },
        },
      ]),
    );
    await push({
      ...several(),
      ownerParallels: { fast: { to: 3, at: "2026-12-03T04:00:00Z" } },
    });
    expect(fast).toHaveTextContent("2 → 3, waiting for the factory");
    expect(main).not.toHaveTextContent("waiting for the factory");
    expect(within(main).getByLabelText("At a time")).toHaveValue("4");
    await push({
      ...several(3),
      ownerParallels: { fast: { to: 3, at: "2026-12-03T04:00:00Z" } },
    });
    expect(fast).not.toHaveTextContent("waiting for the factory");
    expect(fast).toHaveTextContent("3 at a time");
  });

  it("is today's floor with one factory, naming none", async () => {
    const one = several();
    view = {
      ...one,
      state: { ...one.state!, factories: factories().slice(0, 1) },
    };
    render(<Floor factory="fac" />);
    const line = await screen.findByRole("region", { name: "The line" });
    expect(within(line).getByLabelText("At a time")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Main" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Main" })).toBeNull();
    expect(document.querySelector(".fac-tag, .fac-name")).toBeNull();
    expect(
      screen.getAllByRole("navigation", { name: "Items at each station" }),
    ).toHaveLength(1);
  });
});
