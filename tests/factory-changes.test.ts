import { afterEach, describe, expect, it } from "vitest";
import { newInterviewKey, seal } from "../src/shared/crypto.js";
import {
  FactorySnapshotSchema,
  mapText,
  snapshotSchema,
} from "../src/shared/factory.js";
import { hubHarness } from "./helpers/harness.js";

// Item i135 (issue #135): the engine's log of factory changes, with the coordinator's verdicts,
// and retro fixes the owner can apply from kim. The snapshot gains `changes` and each item's
// `retro`; the owner's apply is `POST /api/browser/factories/<id>/fixes`, which queues
// `fix.requested` for the engine.

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

const at = "2026-12-05T09:30:00.000Z";
const CHANGES = [
  {
    n: 7,
    at,
    kind: "parallel",
    text: "parallel 3 → 5",
    verdict: "more merged per day",
  },
  { n: 8, at, kind: "slots", text: "slots browser 2 → 3", verdict: null },
];
const RETRO = {
  cause: "slots",
  issue: null,
  fix: "Raise the browser slots to 3",
  action: { kind: "slots", pool: "browser", to: 3 },
  applied: null,
};

// An older engine's retro, as kim reads it: no troubles, no page, nothing followed.
const RETRO_READ = { ...RETRO, troubles: [], url: null, followed: null };

const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Item ${id}`,
  kind: "change",
  station: "done",
  updatedAt: at,
  ...extra,
});

const snapshot = (extra: Record<string, unknown> = {}) => ({
  stations: [
    { id: "build", label: "Build" },
    { id: "done", label: "Done", terminal: true },
  ],
  line: { state: "running", since: at },
  items: [
    item("i51", { retro: RETRO }),
    item("i52", {
      retro: {
        cause: "factory",
        issue: 140,
        fix: "Fix the sandbox",
        action: { kind: "issue", number: 140 },
        applied: null,
      },
    }),
    item("i53"),
  ],
  changes: CHANGES,
  ...extra,
});

describe("the change log and retro fixes in a factory's snapshot", () => {
  it("keeps the changes and each item's retro whole", () => {
    const parsed = FactorySnapshotSchema.parse(snapshot());
    expect(parsed.changes).toEqual(CHANGES);
    expect(parsed.items[0]!.retro).toEqual(RETRO_READ);
    expect(parsed.items[1]!.retro!.action).toEqual({
      kind: "issue",
      number: 140,
    });
    expect(parsed.items[2]!.retro).toBeNull();
  });

  it("keeps a retro's troubles, its issue's page and how the issue is getting on", () => {
    const retro = {
      troubles: ["1 CI fix"],
      cause: "stale-branch",
      issue: 301,
      fix: "Merge main first",
      action: { kind: "issue", number: 301 },
      applied: null,
      url: "https://github.com/me/app/issues/301",
      followed: { state: "line", station: "build", reason: null },
    };
    const parsed = FactorySnapshotSchema.parse(
      snapshot({ items: [item("i60", { retro })] }),
    );
    expect(parsed.items[0]!.retro).toEqual(retro);
    // At the Retro station, before it is recorded: troubles only.
    const pending = FactorySnapshotSchema.parse(
      snapshot({
        items: [
          item("i61", {
            station: "retro",
            retro: { troubles: ["1 CI fix"], cause: null },
          }),
        ],
      }),
    ).items[0]!.retro!;
    expect(pending.cause).toBeNull();
    expect(pending.troubles).toEqual(["1 CI fix"]);
    expect(pending.followed).toBeNull();
  });

  it("reads a snapshot from before them as no changes and no retros", () => {
    const old = snapshot();
    delete (old as Record<string, unknown>).changes;
    const parsed = FactorySnapshotSchema.parse(old);
    expect(parsed.changes).toEqual([]);
    expect(
      FactorySnapshotSchema.parse({ ...old, items: [item("i9")] }).items[0]!
        .retro,
    ).toBeNull();
  });

  it("keeps an applied fix with its change", () => {
    const applied = { at, change: 8 };
    const parsed = FactorySnapshotSchema.parse(
      snapshot({ items: [item("i51", { retro: { ...RETRO, applied } })] }),
    );
    expect(parsed.items[0]!.retro!.applied).toEqual(applied);
  });

  it.each([
    ["slots to 0", { kind: "slots", pool: "browser", to: 0 }],
    ["slots to 2.5", { kind: "slots", pool: "browser", to: 2.5 }],
    ["slots with no pool", { kind: "slots", to: 3 }],
    ["a negative issue", { kind: "issue", number: -3 }],
    ["another kind", { kind: "label", name: "x" }],
  ])("refuses an action that is none of the known ones: %s", (_, action) => {
    expect(
      FactorySnapshotSchema.safeParse(
        snapshot({ items: [item("i51", { retro: { ...RETRO, action } })] }),
      ).success,
    ).toBe(false);
  });

  it("refuses a change of another kind", () => {
    expect(
      FactorySnapshotSchema.safeParse(
        snapshot({ changes: [{ ...CHANGES[0], kind: "colour" }] }),
      ).success,
    ).toBe(false);
  });

  it("seals their text in an encrypted factory, keeping the numbers", async () => {
    const key = await newInterviewKey();
    const plain = FactorySnapshotSchema.parse(snapshot());
    const sealed = await mapText(plain, (text) => seal(key, text));
    expect(snapshotSchema(true).safeParse(sealed).success).toBe(true);
    expect(snapshotSchema(true).safeParse(plain).success).toBe(false);
    expect(sealed.changes[0]!.n).toBe(7);
    expect(sealed.changes[0]!.text).not.toContain("parallel");
    expect(sealed.items[0]!.retro!.action).toMatchObject({ to: 3 });
  });
});

describe("the owner's apply of a retro fix", () => {
  const setup = async () => {
    const harness = hubHarness();
    cleanups.push(() => harness.sql.close());
    const { app } = harness;
    const call = (method: string, url: string, payload?: unknown) =>
      app.inject({ method, url, payload });
    const created = await call("POST", "/api/sessions/factories", {
      title: "Fixes",
      origin: { projectKey: "github.com/me/i135" },
    });
    const id = created.json().id as string;
    const pushed = await call(
      "PUT",
      `/api/sessions/factories/${id}/state`,
      snapshot(),
    );
    expect(pushed.statusCode).toBe(200);
    const events = async () =>
      (await call("GET", `/api/sessions/factories/${id}/events`)).json()
        .events as Array<{ type: string; payload: unknown }>;
    return { call, id, events };
  };

  it("the owner's view has the changes and the retros", async () => {
    const { call, id } = await setup();
    const view = (await call("GET", `/api/browser/factories/${id}`)).json();
    expect(view.state.changes).toEqual(CHANGES);
    expect(view.state.items[0].retro).toEqual(RETRO_READ);
    expect(view.state.items[2].retro).toBeNull();
  });

  it("queues fix.requested for the engine, once a press", async () => {
    const { call, id, events } = await setup();
    const pressed = await call("POST", `/api/browser/factories/${id}/fixes`, {
      item: "i51",
    });
    expect(pressed.statusCode).toBe(200);
    expect(pressed.json()).toEqual({ at: expect.any(String), item: "i51" });
    await call("POST", `/api/browser/factories/${id}/fixes`, { item: "i51" });
    expect(await events()).toMatchObject([
      { type: "fix.requested", payload: { item: "i51" } },
      { type: "fix.requested", payload: { item: "i51" } },
    ]);
  });

  it("refuses no item, an unknown item, and another factory, queuing nothing", async () => {
    const { call, id, events } = await setup();
    const none = await call("POST", `/api/browser/factories/${id}/fixes`, {});
    expect(none.statusCode).toBe(400);
    expect(none.json().error).toBeTruthy();
    const unknown = await call("POST", `/api/browser/factories/${id}/fixes`, {
      item: "i99",
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error).toBeTruthy();
    const other = await call("POST", `/api/browser/factories/nope/fixes`, {
      item: "i51",
    });
    expect(other.statusCode).toBe(404);
    expect(await events()).toEqual([]);
  });
});
