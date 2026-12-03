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
  type FactoryView,
} from "../src/shared/factory.js";
import { Floor } from "../src/web/factory/Floor.js";
import { Gate } from "../src/web/factory/Gate.js";
import { Item } from "../src/web/factory/Item.js";
import {
  choiceReady,
  chosenOption,
  clock,
  commentOrder,
  decisionWord,
  gateAction,
  dropIndex,
  eventKind,
  FLOOR_VIEW_KEY,
  floorStations,
  floorSummary,
  historyMatches,
  itemState,
  lineView,
  listOrder,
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
/** The service sends the factory again, as after any change. */
const push = async (next: FactoryView) => {
  view = next;
  await act(async () => {
    for (const socket of sockets)
      socket.onmessage?.({
        data: JSON.stringify({ type: "factory", factory: next }),
      });
  });
};

beforeEach(() => {
  view = example();
  calls = [];
  sockets = [];
  respond = () => ({ ok: true });
  vi.stubGlobal("WebSocket", FakeSocket);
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
