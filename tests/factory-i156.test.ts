// Factory item i156: the owner sets how many items run at once on the floor. The hub stores the
// request (as it stores the line and the ranking), sends the engine `parallel.changed` `{ to }`,
// and refuses anything but a whole number from 1 to 10 with "1 to 10", sending nothing.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  FactorySnapshotSchema,
  type FactorySnapshot,
} from "../src/shared/factory.js";
import { hubHarness } from "./helpers/harness.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

const EXAMPLE = FactorySnapshotSchema.parse(
  JSON.parse(
    readFileSync(
      new URL("../docs/factory/example-state.json", import.meta.url),
      "utf8",
    ),
  ),
);

/** A snapshot with no gates (so no files to upload) and the line as given. */
const snapshot = (line: Record<string, unknown>): FactorySnapshot =>
  ({
    ...EXAMPLE,
    gates: [],
    items: EXAMPLE.items.map((item) => ({ ...item, waiting: null })),
    line: { ...EXAMPLE.line, ...line },
  }) as FactorySnapshot;

function setup() {
  const harness = hubHarness();
  cleanups.push(() => harness.sql.close());
  const call = async (method: string, url: string, payload?: unknown) =>
    harness.app.inject({ method, url, payload });
  const create = async () => {
    const created = await call("POST", "/api/sessions/factories", {
      title: "kim",
      origin: { projectKey: "github.com/example/i156" },
    });
    expect(created.statusCode).toBe(200);
    const id = created.json().id as string;
    const pushed = await call(
      "PUT",
      `/api/sessions/factories/${id}/state`,
      snapshot({ parallel: 3, parallelSince: "2026-12-01T09:00:00.000Z" }),
    );
    expect(pushed.statusCode).toBe(200);
    return id;
  };
  const events = async (id: string) =>
    (await call("GET", `/api/sessions/factories/${id}/events`)).json()
      .events as Array<{ type: string; payload: unknown }>;
  const view = async (id: string) =>
    (await call("GET", `/api/browser/factories/${id}`)).json();
  const setParallel = (id: string, body: unknown) =>
    call("POST", `/api/browser/factories/${id}/parallel`, body);
  return { call, create, events, view, setParallel };
}

describe("i156: the owner sets how many items run at once", () => {
  it("1. Given kim's line running at 3, when the owner changes it to 5, then the hub stores the request and sends the engine parallel.changed { to: 5 }", async () => {
    const { create, events, view, setParallel } = setup();
    const id = await create();
    const set = await setParallel(id, { to: 5 });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({ to: 5 });
    expect(Date.parse(set.json().at)).not.toBeNaN();
    const sent = (await events(id)).filter(
      (event) => event.type === "parallel.changed",
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload).toEqual({ to: 5 });
    const shown = await view(id);
    // Stored as the owner's request; the engine's number is still 3 until it applies it.
    expect(shown.ownerParallel).toMatchObject({ to: 5, at: set.json().at });
    expect(shown.line.parallel).toBe(3);
  });

  it("2. Given that change, when the engine's next snapshot carries 5 and when it set it, then the floor's data has the line at 5 and when it was set", async () => {
    const { call, create, view, setParallel } = setup();
    const id = await create();
    await setParallel(id, { to: 5 });
    const since = new Date(Date.now() + 1000).toISOString();
    const pushed = await call(
      "PUT",
      `/api/sessions/factories/${id}/state`,
      snapshot({ parallel: 5, parallelSince: since }),
    );
    expect(pushed.statusCode).toBe(200);
    const shown = await view(id);
    expect(shown.line).toMatchObject({ parallel: 5, parallelSince: since });
  });

  it.each([
    ["0", { to: 0 }],
    ["11", { to: 11 }],
    ["a word", { to: "five" }],
    ["a fraction", { to: 2.5 }],
    ["nothing", {}],
  ])(
    "6. Given the owner enters %s, when they save, then kim refuses it with '1 to 10' and sends no event",
    async (_, body) => {
      const { create, events, view, setParallel } = setup();
      const id = await create();
      const refused = await setParallel(id, body);
      expect(refused.statusCode).toBe(400);
      expect(refused.json().error).toBe("1 to 10");
      expect(
        (await events(id)).filter((e) => e.type === "parallel.changed"),
      ).toHaveLength(0);
      expect((await view(id)).ownerParallel ?? null).toBeNull();
    },
  );

  it("6b. Given 1 and 10, the edges, when the owner saves each, then both are accepted", async () => {
    const { create, events, setParallel } = setup();
    const id = await create();
    expect((await setParallel(id, { to: 1 })).statusCode).toBe(200);
    expect((await setParallel(id, { to: 10 })).statusCode).toBe(200);
    expect(
      (await events(id))
        .filter((e) => e.type === "parallel.changed")
        .map((e) => e.payload),
    ).toEqual([{ to: 1 }, { to: 10 }]);
  });

  it("7. Given the engine is offline, when the owner changes it to 4 then 6, then the events it will read end at 6 and the stored request is 6", async () => {
    const { create, events, view, setParallel } = setup();
    const id = await create();
    expect((await setParallel(id, { to: 4 })).statusCode).toBe(200);
    expect((await setParallel(id, { to: 6 })).statusCode).toBe(200);
    const sent = (await events(id)).filter(
      (event) => event.type === "parallel.changed",
    );
    expect(sent.at(-1)!.payload).toEqual({ to: 6 });
    expect((await view(id)).ownerParallel).toMatchObject({ to: 6 });
  });
});
