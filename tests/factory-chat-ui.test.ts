import { describe, expect, it } from "vitest";
import type { FactoryChatEntry, FactoryView } from "../src/shared/factory.js";
import {
  chipDoc,
  draftHint,
  draftLabels,
  draftReady,
  firstStation,
  isConfirming,
  linkChips,
  quietSummary,
  replying,
  timeline,
  withDoc,
  type Draft,
  type Update,
} from "../src/web/factory/chatLogic.js";

// The factory chat's screen logic (issue #26): how the timeline is drawn, when a draft can be
// added to the line, and which words of a reply become chips.

const NOW = Date.parse("2026-12-06T10:00:00");
const at = (hour: number, day = 6) =>
  new Date(2026, 11, day, hour, 0, 0).toISOString();

const entry = (
  id: number,
  from: FactoryChatEntry["from"],
  hour: number,
  overrides: Partial<FactoryChatEntry> = {},
): FactoryChatEntry => ({
  id,
  at: at(hour),
  from,
  type: from === "owner" ? "message" : "reply",
  text: `${from} ${id}`,
  item: null,
  session: null,
  delivered: "session",
  ...overrides,
});

const update = (id: string, hour: number, overrides: Partial<Update> = {}) =>
  ({
    id,
    at: at(hour),
    text: `Update ${id}. It did a thing.`,
    item: null,
    needsOwner: false,
    settled: false,
    ...overrides,
  }) as Update;

const draft = (overrides: Partial<Draft> = {}): Draft => ({
  id: "d1",
  title: "Time at station",
  kind: "change",
  size: null,
  screens: false,
  waits: [],
  examples: ["1", "2", "3", "4", "5"],
  mockups: [],
  state: "drafting",
  issue: null,
  at: at(8),
  updatedAt: at(9),
  ...overrides,
});

function view(chat: Partial<NonNullable<FactoryView["state"]>["chat"]> = {}) {
  return {
    id: "fac",
    state: {
      items: [{ id: "i61" }, { id: "i6" }],
      chat: { drafts: [draft()], proposals: [], updates: [], ...chat },
    },
    chat: { entries: [], session: null, confirming: [] },
  } as unknown as FactoryView;
}

describe("the chat's timeline", () => {
  it("gathers the updates between two messages and keeps an ask on its own", () => {
    const lines = timeline(
      [entry(1, "owner", 4, { at: at(20, 5) }), entry(2, "coordinator", 9)],
      [
        update("u1", 6),
        update("u2", 7, { needsOwner: true }),
        update("u3", 8),
        update("u4", 8, { needsOwner: true, settled: true }),
      ],
      NOW,
    );
    expect(lines.map((line) => line.kind)).toEqual([
      "day",
      "owner",
      "day",
      "quiet",
      "needs",
      "quiet",
      "reply",
    ]);
    expect(lines[0]).toMatchObject({ label: "Yesterday" });
    expect(lines[2]).toMatchObject({ label: "Today" });
    const quiet = lines[5] as Extract<
      (typeof lines)[number],
      { kind: "quiet" }
    >;
    expect(quiet.updates.map((one) => one.id)).toEqual(["u3", "u4"]);
  });

  it("draws no run of the engine's wakes alone", () => {
    const lines = timeline(
      [
        entry(1, "engine", 6, { type: "wake" }),
        entry(2, "engine", 7, { type: "wake" }),
        entry(3, "coordinator", 8),
      ],
      [],
      NOW,
    );
    expect(lines.map((line) => line.kind)).toEqual(["day", "reply"]);
  });

  it("folds a run of updates to one line on a phone", () => {
    expect(
      quietSummary([
        update("u1", 6, { text: "Hold cleared. i61 runs again." }),
        update("u2", 7, { text: "Doctor! Two worktrees removed." }),
      ]),
    ).toBe("2 updates · hold cleared, doctor");
  });

  it("is replying while the owner's last message is with the coordinator", () => {
    expect(replying([entry(1, "owner", 8)])).toBe(true);
    expect(replying([entry(1, "owner", 8, { delivered: null })])).toBe(false);
    expect(replying([entry(1, "owner", 8), entry(2, "coordinator", 9)])).toBe(
      false,
    );
  });
});

describe("a draft", () => {
  it("can be added to the line with 5 to 15 examples", () => {
    expect(draftReady(draft({ examples: ["1", "2"] }))).toEqual({
      ready: false,
      lacks: "2 of 5 examples",
    });
    expect(draftReady(draft()).ready).toBe(true);
    expect(draftHint(draft())).toBe("Ready to add");
    expect(
      draftHint(
        draft({ screens: true, mockups: [{ name: "a", agreed: false }] }),
      ),
    ).toBe("Mockup to pick");
  });

  it("says what its issue is filed with and where it starts", () => {
    const agreed = draft({
      kind: "bug",
      screens: true,
      mockups: [
        { name: "a.html", agreed: true },
        { name: "b.html", agreed: false },
      ],
    });
    expect(draftLabels(agreed)).toEqual([
      "factory",
      "bug",
      "screens",
      "mockup-agreed",
    ]);
    expect(firstStation(agreed)).toBe(
      "Contract, with a.html as the binding design",
    );
    expect(firstStation(draft({ screens: true }))).toBe("Mockups");
    expect(firstStation(draft({ kind: "factory" }))).toBe("Contract");
    expect(draftLabels(draft({ kind: "factory" }))).toEqual([
      "factory",
      "factory-fix",
    ]);
  });

  it("is confirming until the engine takes it", () => {
    const one = view();
    expect(isConfirming(one, "draft", "d1")).toBe(false);
    one.chat.confirming = [{ kind: "draft", id: "d1", at: at(9) }];
    expect(isConfirming(one, "draft", "d1")).toBe(true);
    expect(isConfirming(one, "proposal", "d1")).toBe(false);
  });
});

describe("a reply's chips", () => {
  it("makes the drafts, proposals and items it names chips, and leaves code and links", () => {
    const text = linkChips(
      "Drafted d1 for i61, not i6x or #i6. `i61` [see i6](https://x.test/i6) i6.",
      view(),
    );
    expect(text).toBe(
      "Drafted [d1](kim-chip:draft/d1) for [i61](kim-chip:item/i61), not i6x or #i6. `i61` [see i6](https://x.test/i6) [i6](kim-chip:item/i6).",
    );
  });

  it("opens a chip, or an interview on this site, on the canvas", () => {
    const origin = "http://localhost";
    expect(chipDoc("kim-chip:draft/d1", origin)).toEqual({
      kind: "draft",
      id: "d1",
    });
    expect(chipDoc("kim-chip:nope/d1", origin)).toBeNull();
    expect(chipDoc("/s/abc", origin)).toEqual({ kind: "interview", id: "abc" });
    expect(chipDoc("https://elsewhere.test/s/abc", origin)).toBeNull();
    expect(chipDoc("https://x.test", origin)).toBeNull();
  });

  it("keeps the four documents opened last, newest first", () => {
    let open = withDoc([], { kind: "draft", id: "d1" });
    for (const id of ["i1", "i2", "i3", "i4"])
      open = withDoc(open, { kind: "item", id });
    open = withDoc(open, { kind: "item", id: "i2" });
    open = withDoc(open, { kind: "board" });
    expect(open.map((doc) => ("id" in doc ? doc.id : doc.kind))).toEqual([
      "i2",
      "i4",
      "i3",
      "i1",
    ]);
  });
});
