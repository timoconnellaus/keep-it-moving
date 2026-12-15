import { afterEach, describe, expect, it, vi } from "vitest";
import type { Sql } from "../src/server/sql.js";
import { hubHarness } from "./helpers/harness.js";

// Work the owner's one Durable Object does on every event: it must not grow
// with a session's length (issue #66).

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (cleanups.length) cleanups.pop()?.();
});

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
  return { ...harness, call, pages, overviews };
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
  });
});
