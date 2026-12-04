import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHANGE_DEBOUNCE_MS } from "../src/server/factoryRoutes.js";
import type { Sql } from "../src/server/sql.js";
import { FactorySnapshotSchema } from "../src/shared/factory.js";
import { hubHarness } from "./helpers/harness.js";

// Work the owner's one Durable Object does on every event: it must not grow
// with a session's length or a factory's size (issue #66).

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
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
// Without its files: these tests are about what a change costs.
const STATE = {
  ...EXAMPLE,
  gates: [],
  items: EXAMPLE.items.map((item) => ({ ...item, waiting: null })),
};
const SESSION = "0d6f5f2e-6c1b-4a8e-9d43-2f0c3a1b7e55";

function setup() {
  const pages: Array<[string, string]> = [];
  const overviews: string[] = [];
  const harness = hubHarness({
    sockets: {
      send: (tag, data) => pages.push([tag, data]),
      sendAll: (data) => overviews.push(data),
    },
  });
  cleanups.push(() => harness.sql.close());
  const call = (method: string, url: string, payload?: unknown) =>
    harness.app.inject({ method, url, payload });
  const create = async () => {
    const id = (
      await call("POST", "/api/sessions/factories", { title: "Kim" })
    ).json().id as string;
    expect(
      (await call("PUT", `/api/sessions/factories/${id}/state`, STATE))
        .statusCode,
    ).toBe(200);
    return id;
  };
  return { ...harness, call, create, pages, overviews };
}

// Counts rows.
const RESET = "DELETE FROM event_writes; INSERT INTO event_writes VALUES (0);";
const BODY = "BEGIN UPDATE event_writes SET n = n + 1; END;";
const MADE = "CREATE TABLE IF NOT EXISTS event_writes (n INTEGER NOT NULL);";
const TRIGGER =
  "CREATE TRIGGER IF NOT EXISTS events_written AFTER UPDATE ON events";
function eventRowsWritten(sql: Sql) {
  countWrites(sql);
  return () => {
    const rows = sql.all("SELECT n FROM event_writes");
    return Number(rows.map((row) => row.n).join(""));
  };
}
function countWrites(sql: Sql) {
  sql.exec(`${MADE}\n${RESET}\n${TRIGGER}\n${BODY}`);
}

describe("delivering an interview's events", () => {
  it("writes only the events not delivered yet", () => {
    const { store, sql } = setup();
    const { id } = store.createSession("https://interviewer.test");
    const at = new Date().toISOString();
    // Its own first event, delivered.
    store.markDelivered(id, Number.MAX_SAFE_INTEGER);
    for (let count = 0; count < 1_000; count++)
      sql.all(
        "INSERT INTO events (session_id, type, payload, delivered, created_at) VALUES (?, 'chat.added', '{}', 1, ?)",
        id,
        at,
      );
    for (let count = 0; count < 3; count++)
      sql.all(
        "INSERT INTO events (session_id, type, payload, created_at) VALUES (?, 'chat.added', '{}', ?)",
        id,
        at,
      );
    const written = eventRowsWritten(sql);
    const batch = store.undeliveredEvents(id);
    expect(batch).toHaveLength(3);
    const through = batch.at(-1)!.id;
    store.markDelivered(id, through);
    expect(written()).toBe(3);
    expect(store.undeliveredEvents(id)).toEqual([]);
    // Delivering again writes nothing.
    store.markDelivered(id, through);
    expect(written()).toBe(3);
  });
});

// Plans.
const EXPLAIN = "EXPLAIN QUERY PLAN ";
function planOf(sql: Sql, query: string, ...params: unknown[]) {
  return sql.all(EXPLAIN + query, ...params).map((row) => String(row.detail));
}

describe("the home list's query", () => {
  it("never reads every event: each interview keeps when it last changed", () => {
    const { store, sql } = setup();
    const queries: string[] = [];
    const all = sql.all;
    sql.all = (query, ...params) => {
      queries.push(query);
      return all(query, ...params);
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T09:00:00Z"));
    const older = store.createSession("https://interviewer.test").id;
    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    const newer = store.createSession("https://interviewer.test").id;
    // The older one's event makes it the most recently active.
    vi.setSystemTime(new Date("2026-12-01T11:00:00Z"));
    store.addChatMessage(older, "user", { text: "Later" });
    const listed = store.summaries();
    const query = queries.find((text) => text.includes("FROM sessions s"));
    expect(query).toBeDefined();
    const plan = planOf(sql, String(query));
    expect(plan.join("\n")).not.toContain("events");
    // Only the interviews themselves are read whole.
    const scans = plan.filter((step) => step.startsWith("SCAN"));
    expect(scans).toEqual(["SCAN s"]);
    // Still the most recently active first.
    expect(listed.map((summary) => summary.id)).toEqual([older, newer]);
    expect(listed.map((summary) => summary.lastActivity)).toEqual([
      "2026-12-01T11:00:00.000Z",
      "2026-12-01T10:00:00.000Z",
    ]);
  });

  it("has an index for each lookup an event makes", () => {
    const { sql } = setup();
    const kid = planOf(sql, "SELECT 1 FROM sessions WHERE kid = ?", "x");
    expect(kid.join(" ")).toContain("INDEX sessions_kid");
    const delivery = planOf(
      sql,
      "SELECT 1 FROM factory_events WHERE factory_id = ? AND delivery = ?",
      "x",
      "y",
    );
    expect(delivery.join(" ")).toContain("INDEX factory_events_delivery");
  });
});

describe("a factory's pages", () => {
  it("hear a burst of changes once, as a version to refetch at", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const s = setup();
    const id = await s.create();
    await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS);
    const path = "/api/browser/factories/" + id;
    const before = (await s.call("GET", path)).json().version as number;
    s.pages.length = 0;
    for (let count = 0; count < 10; count++)
      await s.call("POST", path + "/ranking", {
        stages: count % 2 ? ["91", "89"] : ["89", "91"],
      });
    expect(s.pages).toEqual([]);
    await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS);
    expect(s.pages).toHaveLength(1);
    const sent = s.pages.at(0);
    expect(sent).toBeDefined();
    const tag = String(sent && sent.at(0));
    const data = String(sent && sent.at(1));
    expect(tag).toBe("factory-page:" + id);
    const message = JSON.parse(data) as { version: number };
    expect(message).toEqual({ type: "factory", id, version: before + 1 });
    // Small: the page fetches the view itself, only when it is behind.
    expect(data.length).toBeLessThan(200);
    const view = (await s.call("GET", path)).json();
    expect(view.version).toBe(message.version);
  });

  it("cost one parse of a push's state", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const s = setup();
    const id = await s.create();
    await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS);
    const body = JSON.stringify(STATE);
    const parse = vi.spyOn(JSON, "parse");
    const pushed = await s.app.fetch(
      new Request("https://hub/api/sessions/factories/" + id + "/state", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body,
      }),
    );
    expect(pushed.status).toBe(200);
    await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS);
    // The page refetches, and the engine reads its ranking.
    await s.call("GET", "/api/browser/factories/" + id);
    await s.call("GET", "/api/sessions/factories/" + id + "/ranking");
    const big = parse.mock.calls.filter(
      (call) => String(call.at(0)).length > body.length / 2,
    );
    expect(big.length).toBe(1);
  });
});

describe("the home list", () => {
  it("isn't told to refetch for a change it doesn't show", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const s = setup();
    const id = await s.create();
    const relay = await s.app.fetch(
      new Request(
        "https://hub/api/sessions/factories/" +
          id +
          "/sessions/" +
          SESSION +
          "/relay",
        { headers: { upgrade: "websocket" } },
      ),
    );
    expect(relay.status).toBe(200);
    const says = (event: Record<string, unknown>) =>
      s.hub.relayMessage(
        id,
        SESSION,
        JSON.stringify({
          type: "event",
          event: { session: SESSION, at: new Date().toISOString(), ...event },
        }),
      );
    says({
      type: "session.started",
      item: "F-112",
      role: "builder",
      title: "Build the quote screen",
    });
    await vi.advanceTimersByTimeAsync(5_000);
    s.overviews.length = 0;
    s.pages.length = 0;
    says({ type: "session.running" });
    says({ type: "session.stopped", subtype: "success", lastMessage: "Done" });
    await vi.advanceTimersByTimeAsync(5_000);
    // The factory's pages hear it; the home list doesn't.
    expect(s.pages).toHaveLength(1);
    expect(s.overviews).toEqual([]);
    // A change it shows still tells it.
    await s.call("POST", "/api/browser/factories/" + id + "/line", {
      state: "stopped",
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(s.overviews).toEqual([JSON.stringify({ type: "overview" })]);
  });
});
