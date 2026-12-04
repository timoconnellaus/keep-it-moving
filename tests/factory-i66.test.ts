import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FactorySnapshotSchema } from "../src/shared/factory.js";
import { InterviewStore } from "../src/server/store.js";
import type { Sql } from "../src/server/sql.js";
import { hubHarness } from "./helpers/harness.js";
import { nodeSql } from "./helpers/nodeSql.js";

/**
 * i66 (#66): the hub stops rewriting delivered events, sends a factory's
 * pages a small, debounced change message instead of the whole view on every
 * event, parses a pushed state once, pings the home list only for what it
 * shows, and answers the overview from an index.
 */

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  while (cleanups.length) cleanups.pop()?.();
});

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const until = async (check: () => boolean, ms = 3_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("Timed out waiting");
    await pause(10);
  }
};

const EXAMPLE = FactorySnapshotSchema.parse(
  JSON.parse(
    readFileSync(
      new URL("../docs/factory/example-state.json", import.meta.url),
      "utf8",
    ),
  ),
);
/** The example without its files or gates, so no blobs are needed. */
const STATE = {
  ...EXAMPLE,
  gates: [],
  items: EXAMPLE.items.map((item) => ({ ...item, waiting: null })),
};
/** A state of a few hundred kB: one item carries a long history. */
const bigState = (title = "Quote templates: list and editor") => ({
  ...STATE,
  items: STATE.items.map((item, index) =>
    index === 0
      ? {
          ...item,
          title,
          history: Array.from({ length: 40 }, (_, n) => ({
            at: "2026-12-03T03:20:00Z",
            type: "note",
            title: `Note ${n}`,
            detail: "x".repeat(9_000),
          })),
        }
      : item,
  ),
});

const SESSION = "0d6f5f2e-6c1b-4a8e-9d43-2f0c3a1b7e55";
const OTHER_SESSION = "1e7a6a3f-7d2c-4b9f-8e54-3a1d4b2c8f66";

/** The hub on node:sqlite, recording what it sends factory and home pages. */
function setup() {
  const pages: Array<[string, string]> = [];
  const everyPage: string[] = [];
  const harness = hubHarness({
    sockets: {
      send: (tag, data) => pages.push([tag, data]),
      sendAll: (data) => everyPage.push(data),
    },
  });
  cleanups.push(() => harness.sql.close());
  const call = (method: string, url: string, payload?: unknown) =>
    harness.app.inject({ method, url, payload });
  const create = async (title = "Kim", state: unknown = STATE) => {
    const id = (await call("POST", "/api/sessions/factories", { title })).json()
      .id as string;
    if (state)
      expect(
        (await call("PUT", `/api/sessions/factories/${id}/state`, state))
          .statusCode,
      ).toBe(200);
    return id;
  };
  const says = (
    id: string,
    event: Record<string, unknown>,
    session = SESSION,
  ) =>
    harness.hub.relayMessage(
      id,
      session,
      JSON.stringify({ type: "event", event: { session, ...event } }),
    );
  /** A relay connects and starts its session, as `kim factory relay` does. */
  const start = async (id: string, session = SESSION) => {
    const response = await harness.app.fetch(
      new Request(
        `https://hub/api/sessions/factories/${id}/sessions/${session}/relay`,
        { headers: { upgrade: "websocket" } },
      ),
    );
    expect(response.status).toBe(200);
    says(
      id,
      {
        type: "session.started",
        item: "F-112",
        role: "builder",
        title: "Build the quote screen",
        at: new Date().toISOString(),
      },
      session,
    );
  };
  const toPages = (id: string) =>
    pages
      .filter(([tag]) => tag === `factory-page:${id}`)
      .map(([, data]) => data);
  const overviewPings = () =>
    everyPage.filter((data) => JSON.parse(data).type === "overview").length;
  /** Waits until the hub has been quiet for a while (debounces settle). */
  const settle = () => pause(900);
  return {
    ...harness,
    pages,
    everyPage,
    call,
    create,
    says,
    start,
    toPages,
    overviewPings,
    settle,
  };
}

/** Counts the rows written to `events` from now on. */
function countEventWrites(sql: Sql) {
  sql.exec(`
    CREATE TEMP TABLE IF NOT EXISTS i66_writes (n INTEGER NOT NULL);
    DELETE FROM i66_writes;
    INSERT INTO i66_writes VALUES (0);
    CREATE TEMP TRIGGER IF NOT EXISTS i66_event_writes AFTER UPDATE ON main.events
    BEGIN UPDATE i66_writes SET n = n + 1; END;
  `);
  return () => Number(sql.all("SELECT n FROM i66_writes")[0]!.n);
}

/** Adds `count` events the agent already had to an interview. */
function deliveredEvents(sql: Sql, sessionId: string, count: number) {
  const at = new Date(Date.now() - 60_000).toISOString();
  sql.transaction(() => {
    for (let n = 0; n < count; n++)
      sql.all(
        "INSERT INTO events (session_id, type, payload, delivered, created_at) VALUES (?, 'chat.user', '{}', 1, ?)",
        sessionId,
        at,
      );
  });
}

/** Every query a store runs, so a test can read their plans. */
function recording(sql: Sql) {
  const queries: string[] = [];
  const wrapped: Sql = {
    ...sql,
    all: (query, ...params) => {
      queries.push(query);
      return sql.all(query, ...params);
    },
  };
  return { sql: wrapped, queries };
}

/** The plan's lines that read the `events` table (by name or alias) other than through a covering index. */
function eventReads(sql: Sql, query: string) {
  if (!/^\s*(SELECT|WITH)\b/i.test(query)) return [];
  const names = new Set(["events"]);
  for (const match of query.matchAll(
    /\bevents\b(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/gi,
  )) {
    const alias = match[1];
    if (
      alias &&
      !/^(WHERE|ON|JOIN|LEFT|INNER|CROSS|ORDER|GROUP|LIMIT|UNION|USING|SET|VALUES|AND|OR)$/i.test(
        alias,
      )
    )
      names.add(alias);
  }
  const plan = sql
    .all(
      `EXPLAIN QUERY PLAN ${query}`,
      ...query
        .split("?")
        .slice(1)
        .map(() => null),
    )
    .map((row) => String(row.detail));
  return plan.filter((detail) => {
    const found = /^(SCAN|SEARCH) (\S+)/.exec(detail);
    if (!found || !names.has(found[2]!)) return false;
    return found[1] === "SCAN" || !/COVERING INDEX/.test(detail);
  });
}

describe("delivering an interview's events", () => {
  it("writes only the events that weren't delivered yet, the second time none", () => {
    const sql = nodeSql();
    cleanups.push(() => sql.close());
    const store = new InterviewStore(sql);
    const session = store.createSession("https://interviewer.test", {
      title: "Long interview",
    });
    store.markDelivered(session.id, Number.MAX_SAFE_INTEGER);
    deliveredEvents(sql, session.id, 1_000);
    sql.all(
      "INSERT INTO events (session_id, type, payload, delivered, created_at) VALUES (?, 'chat.user', '{}', 0, ?)",
      session.id,
      new Date().toISOString(),
    );
    const pending = store.undeliveredEvents(session.id);
    expect(pending).toHaveLength(1);
    const written = countEventWrites(sql);
    store.markDelivered(session.id, pending.at(-1)!.id);
    expect(written()).toBeLessThanOrEqual(1);
    expect(store.undeliveredEvents(session.id)).toEqual([]);
    // Delivering again with nothing new writes nothing.
    store.markDelivered(session.id, pending.at(-1)!.id);
    expect(written()).toBeLessThanOrEqual(1);
  });

  it("a wait batch over HTTP writes only its own events on a session with 1,000 delivered", async () => {
    const s = setup();
    const session = (
      await s.call("POST", "/api/sessions", { title: "Long interview" })
    ).json();
    /** The agent waits for its next batch, as `kim wait` does, over its socket. */
    const wait = async () => {
      const response = await s.app.fetch(
        new Request(
          `https://hub/api/sessions/${session.id}/socket?mode=wait&idle=0&timeout=1000`,
          { headers: { upgrade: "websocket" } },
        ),
      );
      expect(response.status).toBe(200);
      const socket = s.agents.all.at(-1)!;
      await until(() => socket.sent.length > 0);
      return socket.messages()[0];
    };
    await wait();
    deliveredEvents(s.sql, session.id, 1_000);
    expect(
      (
        await s.call("POST", `/api/browser/${session.token}/chat`, {
          text: "One more thing",
        })
      ).statusCode,
    ).toBe(200);
    const pending = s.store.undeliveredEvents(session.id).length;
    expect(pending).toBeGreaterThan(0);
    const written = countEventWrites(s.sql);
    const message = await wait();
    expect(message.type).toBe("batch");
    expect(JSON.stringify(message.batch.messages)).toContain("One more thing");
    expect(written()).toBeLessThanOrEqual(pending);
    expect(s.store.undeliveredEvents(session.id)).toEqual([]);
    // The user's message is still there for the page.
    const view = (
      await s.call("GET", `/api/browser/${session.token}/session`)
    ).json();
    const sent = JSON.stringify(view);
    expect(sent).toContain("One more thing");
  });
});

describe("a factory's pages", () => {
  it("get one small update for ten events within 300 ms, per factory, and another for a later burst", async () => {
    const s = setup();
    const id = await s.create("Kim", bigState());
    const other = await s.create("Other", STATE);
    await s.start(id);
    await s.start(other, OTHER_SESSION);
    await s.settle();
    s.pages.length = 0;
    for (let n = 0; n < 10; n++) {
      s.says(id, { type: "session.running" });
      if (n < 3) s.says(other, { type: "session.running" }, OTHER_SESSION);
    }
    await until(() => s.toPages(id).length > 0 && s.toPages(other).length > 0);
    await s.settle();
    expect(s.toPages(id)).toHaveLength(1);
    expect(s.toPages(other)).toHaveLength(1);
    // A change message, not the factory's whole state (some 360 kB here).
    const first = s.toPages(id)[0]!;
    expect(first.length).toBeLessThan(2_000);
    expect(first).not.toContain("x".repeat(100));

    // A later burst is a later change: one more update, with a new version.
    for (let n = 0; n < 10; n++) s.says(id, { type: "session.running" });
    await until(() => s.toPages(id).length > 1);
    await s.settle();
    expect(s.toPages(id)).toHaveLength(2);
    expect(s.toPages(id)[1]).not.toBe(first);
    // A page that refetches sees the factory as it is.
    const view = (await s.call("GET", `/api/browser/factories/${id}`)).json();
    expect(view.sessions[0]).toMatchObject({ id: SESSION });
    expect(view.state.items[0].history).toHaveLength(40);
  }, 15_000);
});

describe("a push", () => {
  it("parses the state once, however many pages refetch, and the next push is seen", async () => {
    const s = setup();
    const id = await s.create("Kim", null);
    await s.settle();
    const state = bigState("Pushed once");
    const body = JSON.stringify(state);
    const big: string[] = [];
    const parse = JSON.parse;
    vi.spyOn(JSON, "parse").mockImplementation(((
      text: string,
      reviver?: Parameters<typeof JSON.parse>[1],
    ) => {
      if (typeof text === "string" && text.length > 100_000) big.push(text);
      return parse(text, reviver);
    }) as typeof JSON.parse);
    expect(
      (await s.call("PUT", `/api/sessions/factories/${id}/state`, state))
        .statusCode,
    ).toBe(200);
    await s.settle();
    // Two open pages refetch, and the home list refetches. (The test reads
    // the responses only after it stops counting: that parse is the page's.)
    const responses: string[] = [];
    for (let page = 0; page < 2; page++)
      responses.push(
        (await s.call("GET", `/api/browser/factories/${id}`)).body,
      );
    const overview = (await s.call("GET", "/api/browser/overview")).body;
    vi.restoreAllMocks();
    for (const response of responses)
      expect(JSON.parse(response).state.items[0].title).toBe("Pushed once");
    expect(JSON.parse(overview).factories).toHaveLength(1);
    // Reading the request's body is not parsing the stored state.
    const bodyAt = big.indexOf(body);
    if (bodyAt >= 0) big.splice(bodyAt, 1);
    expect(big.length).toBeLessThanOrEqual(1);

    // A second push straight after is what pages see next (the cache follows the push).
    expect(
      (
        await s.call(
          "PUT",
          `/api/sessions/factories/${id}/state`,
          bigState("Pushed twice"),
        )
      ).statusCode,
    ).toBe(200);
    const view = (await s.call("GET", `/api/browser/factories/${id}`)).json();
    expect(view.state.items[0].title).toBe("Pushed twice");
  }, 15_000);
});

describe("the home list", () => {
  it("isn't pinged for a relay's lines or a session's running, but is for an approval it shows", async () => {
    const s = setup();
    const id = await s.create();
    await s.start(id);
    await s.settle();
    s.everyPage.length = 0;
    s.hub.relayMessage(
      id,
      SESSION,
      JSON.stringify({ type: "lines", from: 0, lines: ["building…"] }),
    );
    for (let n = 0; n < 3; n++) s.says(id, { type: "session.running" });
    await s.settle();
    expect(s.overviewPings()).toBe(0);

    // An approval waiting for the owner is on the home list: it pings.
    s.says(id, {
      type: "approval.requested",
      requestId: "req-1",
      tool: "Bash",
      description: "Run the tests",
      input: "npm test",
    });
    await until(() => s.overviewPings() > 0);
    const overview = (await s.call("GET", "/api/browser/overview")).json();
    expect(overview.factories[0].waiting).toHaveLength(1);
  }, 15_000);
});

describe("the overview query", () => {
  it("doesn't read every event, and still lists the latest activity first", async () => {
    const raw = nodeSql();
    cleanups.push(() => raw.close());
    const { sql, queries } = recording(raw);
    const store = new InterviewStore(sql);
    const older = store.createSession("https://interviewer.test", {
      title: "Older",
    });
    await pause(5);
    const newer = store.createSession("https://interviewer.test", {
      title: "Newer",
    });
    deliveredEvents(raw, older.id, 50);
    await pause(5);
    // The older interview gets a new event: it comes first.
    store.addChatMessage(older.id, "user", { text: "Back again" });
    const latest = String(
      raw.all(
        "SELECT MAX(created_at) at FROM events WHERE session_id = ?",
        older.id,
      )[0]!.at,
    );
    queries.length = 0;
    const list = store.summaries();
    expect(list.map((summary) => summary.title)).toEqual(["Older", "Newer"]);
    expect(list[0]!.lastActivity).toBe(latest);
    const reads = queries.flatMap((query) => eventReads(raw, query));
    expect(reads).toEqual([]);
    expect(newer.id).toBeTruthy();
  });

  it("works on a database from before the change, keeping each interview's last event", () => {
    const raw = nodeSql();
    cleanups.push(() => raw.close());
    // The tables as main had them before #66.
    raw.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT 'Untitled interview', token TEXT UNIQUE NOT NULL,
        status TEXT NOT NULL DEFAULT 'active', focused_question_id TEXT, focused_question_ids TEXT NOT NULL DEFAULT '[]',
        stage_artifact_id TEXT, stage_source TEXT,
        stage_visible INTEGER NOT NULL DEFAULT 0, stage_visibility_source TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL,
        type TEXT NOT NULL, payload TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
      );
      CREATE INDEX events_session ON events(session_id, delivered);
      INSERT INTO sessions (id, title, token, created_at, updated_at) VALUES
        ('s-old', 'Busy last week', 'tok-old', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
        ('s-new', 'Made yesterday', 'tok-new', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
      INSERT INTO events (session_id, type, payload, delivered, created_at) VALUES
        ('s-old', 'session.created', '{}', 1, '2026-11-01T00:00:00.000Z'),
        ('s-old', 'chat.user', '{}', 1, '2026-12-03T00:00:00.000Z'),
        ('s-new', 'session.created', '{}', 1, '2026-12-01T00:00:00.000Z');
    `);
    const { sql, queries } = recording(raw);
    const store = new InterviewStore(sql);
    queries.length = 0;
    const list = store.summaries();
    expect(
      list.map((summary) => [summary.title, summary.lastActivity]),
    ).toEqual([
      ["Busy last week", "2026-12-03T00:00:00.000Z"],
      ["Made yesterday", "2026-12-01T00:00:00.000Z"],
    ]);
    expect(queries.flatMap((query) => eventReads(raw, query))).toEqual([]);
  });
});

describe("indexes", () => {
  it("find a GitHub delivery and an interview's key without scanning", () => {
    const s = setup();
    const plan = (query: string) =>
      s.sql
        .all(
          `EXPLAIN QUERY PLAN ${query}`,
          ...query
            .split("?")
            .slice(1)
            .map(() => "x"),
        )
        .map((row) => String(row.detail));
    const delivery = plan(
      "SELECT 1 FROM factory_events WHERE factory_id = ? AND delivery = ?",
    );
    expect(delivery.some((line) => /\bdelivery=\?/.test(line))).toBe(true);
    const kid = plan("SELECT 1 FROM sessions WHERE kid = ?");
    expect(kid.some((line) => /^SEARCH sessions .*\bkid=\?/.test(line))).toBe(
      true,
    );
  });
});
