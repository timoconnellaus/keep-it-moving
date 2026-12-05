import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { FactorySnapshotSchema } from "../src/shared/factory.js";
import { hubHarness } from "./helpers/harness.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

const RAW = JSON.parse(
  readFileSync(
    new URL("../docs/factory/example-state.json", import.meta.url),
    "utf8",
  ),
) as {
  stations: Array<{ id: string }>;
  items: Array<Record<string, unknown>>;
  [key: string]: unknown;
};

describe("the snapshot's factories", () => {
  it("keeps factories and each item's factory", () => {
    const factories = [
      {
        id: "main",
        name: "Main",
        stations: [RAW.stations[0].id],
        parallel: 3,
        working: 2,
      },
    ];
    const parsed = FactorySnapshotSchema.parse({
      ...RAW,
      factories,
      items: RAW.items.map((item: object) => ({ ...item, factory: "web" })),
    });
    expect(parsed.factories).toEqual(factories);
    expect(parsed.items.every((item) => item.factory === "web")).toBe(true);
  });

  it("still parses a snapshot without them", () => {
    const rest = { ...RAW };
    delete rest.factories;
    const items = RAW.items.map((item) => {
      const copy = { ...item };
      delete copy.factory;
      return copy;
    });
    const parsed = FactorySnapshotSchema.parse({ ...rest, items });
    expect(parsed.factories).toEqual([]);
    expect(parsed.items.every((item) => item.factory === "main")).toBe(true);
  });
});

describe("parallel.changed with a factory", () => {
  it("passes the factory on only when given, and refuses a bad id", async () => {
    const harness = hubHarness();
    cleanups.push(() => harness.sql.close());
    const call = (method: string, url: string, payload?: unknown) =>
      harness.app.inject({ method, url, payload });
    const created = await call("POST", "/api/sessions/factories", {
      title: "kim",
      origin: { projectKey: "github.com/example/factories" },
    });
    const id = created.json().id as string;
    const url = `/api/browser/factories/${id}/parallel`;
    expect((await call("POST", url, { to: 2 })).statusCode).toBe(200);
    expect(
      (await call("POST", url, { to: 4, factory: "web" })).statusCode,
    ).toBe(200);
    expect(
      (await call("POST", url, { to: 4, factory: "bad id!" })).statusCode,
    ).toBe(400);
    const events = (
      await call("GET", `/api/sessions/factories/${id}/events`)
    ).json().events as Array<{ type: string; payload: unknown }>;
    expect(
      events.filter((e) => e.type === "parallel.changed").map((e) => e.payload),
    ).toEqual([{ to: 2 }, { to: 4, factory: "web" }]);
  });
});

describe("the owner's number for each factory", () => {
  it("keeps each factory's number apart from the others and from the line's", async () => {
    const harness = hubHarness();
    cleanups.push(() => harness.sql.close());
    const call = (method: string, url: string, payload?: unknown) =>
      harness.app.inject({ method, url, payload });
    const created = await call("POST", "/api/sessions/factories", {
      title: "kim",
      origin: { projectKey: "github.com/example/factories-owner" },
    });
    const id = created.json().id as string;
    const url = `/api/browser/factories/${id}/parallel`;
    await call("POST", url, { to: 3, factory: "fast" });
    const set = await call("POST", url, { to: 5, factory: "main" });
    await call("POST", url, { to: 6, factory: "fast" });
    const view = (await call("GET", `/api/browser/factories/${id}`)).json() as {
      ownerParallel: unknown;
      ownerParallels: Record<string, { to: number; at: string }>;
    };
    expect(view.ownerParallel).toBeNull();
    expect(view.ownerParallels).toEqual({
      main: { to: 5, at: set.json().at },
      fast: { to: 6, at: expect.any(String) },
    });
    await call("POST", url, { to: 2 });
    const after = (await call("GET", `/api/browser/factories/${id}`)).json();
    expect(after.ownerParallel).toMatchObject({ to: 2 });
    expect(Object.keys(after.ownerParallels).sort()).toEqual(["fast", "main"]);
  });
});
