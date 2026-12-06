import { afterEach, describe, expect, it } from "vitest";
import { FactorySnapshotSchema } from "../src/shared/factory.js";
import { hubHarness } from "./helpers/harness.js";

// Item i135 (issue #135): the engine's snapshot gains the factory's change log
// (`changes: [{ n, at, kind, text, verdict }]`) and each item's retro, with its
// fix's structured action and whether the owner applied it. The owner applies a
// retro's fix from kim (`POST /api/browser/factories/<id>/fixes` with
// `{ item }`), which reaches the engine as a `fix.requested` event, the same
// channel as their gate decisions and Deploy.

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

const at = "2026-12-04T09:30:00.000Z";
const later = "2026-12-04T11:00:00.000Z";

const CHANGES = [
  {
    n: 1,
    at,
    kind: "parallel",
    text: "parallel 3 → 5",
    verdict: "more merged per day, cost per item unchanged",
  },
  {
    n: 2,
    at: later,
    kind: "slots",
    text: "slots browser 2 → 3",
    verdict: null,
  },
];

const SLOTS_RETRO = {
  cause: "capacity",
  issue: null,
  fix: "Raise the browser slots to 3",
  action: { kind: "slots", pool: "browser", to: 3 },
  applied: { at: later, change: 2 },
};
const ISSUE_RETRO = {
  cause: "spec",
  issue: 142,
  fix: "Open a factory fix",
  action: { kind: "issue", number: 142 },
  applied: null,
};
const PLAIN_RETRO = {
  cause: "spec",
  issue: null,
  fix: null,
  action: null,
  applied: null,
};

const item = (id: string, title: string, retro?: unknown) => ({
  id,
  title,
  kind: "change",
  station: "done",
  updatedAt: at,
  ...(retro === undefined ? {} : { retro }),
});

const snapshot = (extra: Record<string, unknown> = {}) => ({
  stations: [
    { id: "build", label: "Build" },
    { id: "done", label: "Done", terminal: true },
  ],
  line: { state: "running", since: at },
  items: [
    item("i51", "Waited on browser slots", SLOTS_RETRO),
    item("i52", "Its spec was thin", ISSUE_RETRO),
    item("i53", "A plain retro", PLAIN_RETRO),
    item("i54", "No retro"),
  ],
  ...extra,
});

function setup() {
  const harness = hubHarness();
  cleanups.push(() => harness.sql.close());
  const { app } = harness;
  const call = (method: string, url: string, payload?: unknown) =>
    app.inject({ method, url, payload });
  const create = async () => {
    const created = await call("POST", "/api/sessions/factories", {
      title: "Changes",
      origin: { projectKey: "github.com/me/i135" },
    });
    expect(created.statusCode).toBe(200);
    return created.json().id as string;
  };
  const push = async (id: string, state: unknown) => {
    const pushed = await call(
      "PUT",
      `/api/sessions/factories/${id}/state`,
      state,
    );
    expect(pushed.statusCode).toBe(200);
  };
  const events = async (id: string) =>
    (await call("GET", `/api/sessions/factories/${id}/events`)).json()
      .events as Array<{ type: string; payload: Record<string, unknown> }>;
  return { call, create, push, events };
}

describe("the change log and retro fixes in a factory's snapshot", () => {
  it("1. Given a snapshot with changes, one with a verdict and one without, when it is read, then the change log is kept whole and in order", () => {
    const parsed = FactorySnapshotSchema.parse(snapshot({ changes: CHANGES }));
    expect(parsed.changes).toEqual(CHANGES);
  });

  it("2. Given items with a slots fix, an issue fix, a plain retro and none, when the snapshot is read, then each item's retro is kept, and an item without one has none", () => {
    const parsed = FactorySnapshotSchema.parse(snapshot({ changes: CHANGES }));
    const retro = (id: string) => parsed.items.find((i) => i.id === id)?.retro;
    expect(retro("i51")).toMatchObject(SLOTS_RETRO);
    expect(retro("i52")).toMatchObject(ISSUE_RETRO);
    expect(retro("i53")).toMatchObject(PLAIN_RETRO);
    expect(retro("i54")).toBeNull();
  });

  it("3. Given a snapshot from an engine before the change log, when it is read, then it has no changes and no retros", () => {
    const parsed = FactorySnapshotSchema.parse({
      ...snapshot(),
      items: [item("i54", "No retro")],
    });
    expect(parsed.changes).toEqual([]);
    expect(parsed.items[0].retro).toBeNull();
  });

  it("4. Given a retro fix whose action is not one kim knows, when the snapshot is read, then it is refused", () => {
    for (const action of [
      { kind: "slots", pool: "browser", to: 0 },
      { kind: "issue", number: -1 },
      { kind: "restart-everything" },
    ])
      expect(
        FactorySnapshotSchema.safeParse({
          ...snapshot(),
          items: [item("i51", "Bad", { ...SLOTS_RETRO, action })],
        }).success,
      ).toBe(false);
  });

  it("5. Given the engine pushes a snapshot with changes and retros, when the owner opens the factory, then its view has them", async () => {
    const { call, create, push } = setup();
    const id = await create();
    await push(id, snapshot({ changes: CHANGES }));
    const view = (await call("GET", `/api/browser/factories/${id}`)).json();
    expect(view.state.changes).toEqual(CHANGES);
    expect(
      view.state.items.find((i: { id: string }) => i.id === "i51").retro,
    ).toMatchObject(SLOTS_RETRO);
  });
});

describe("the owner applies a retro's fix from kim", () => {
  it("6. Given an item with a retro's slots fix, when the owner applies it, then the engine hears fix.requested for that item; asked of another factory, nothing is queued", async () => {
    const { call, create, push, events } = setup();
    const id = await create();
    await push(id, snapshot({ changes: CHANGES }));
    const applied = await call("POST", `/api/browser/factories/${id}/fixes`, {
      item: "i51",
    });
    expect(applied.statusCode).toBe(200);
    expect(applied.json()).toMatchObject({ item: "i51" });
    expect(applied.json().at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const queued = await events(id);
    expect(queued.map((e) => e.type)).toEqual(["fix.requested"]);
    expect(queued[0].payload).toEqual({ item: "i51" });
    // Someone else's factory (or none) is not found, and queues nothing here.
    const other = await call(
      "POST",
      "/api/browser/factories/00000000-0000-4000-8000-000000000000/fixes",
      { item: "i51" },
    );
    expect(other.statusCode).toBeGreaterThanOrEqual(400);
    expect(other.statusCode).toBeLessThan(500);
    expect(await events(id)).toHaveLength(1);
  });

  it("7. Given the owner applies the same fix a second time, then the engine hears it again and decides (it logs nothing new)", async () => {
    const { call, create, push, events } = setup();
    const id = await create();
    await push(id, snapshot({ changes: CHANGES }));
    for (let k = 0; k < 2; k++)
      expect(
        (
          await call("POST", `/api/browser/factories/${id}/fixes`, {
            item: "i51",
          })
        ).statusCode,
      ).toBe(200);
    expect((await events(id)).map((e) => e.type)).toEqual([
      "fix.requested",
      "fix.requested",
    ]);
  });

  it("8. Given an item the factory doesn't have, or no item, when the owner asks to apply its fix, then it is refused and the engine hears nothing", async () => {
    const { call, create, push, events } = setup();
    const id = await create();
    await push(id, snapshot({ changes: CHANGES }));
    const unknown = await call("POST", `/api/browser/factories/${id}/fixes`, {
      item: "i999",
    });
    expect(unknown.statusCode).toBeGreaterThanOrEqual(400);
    expect(unknown.statusCode).toBeLessThan(500);
    expect(unknown.json().error).toBeTruthy();
    const none = await call("POST", `/api/browser/factories/${id}/fixes`, {});
    expect(none.statusCode).toBe(400);
    expect(await events(id)).toEqual([]);
  });
});
