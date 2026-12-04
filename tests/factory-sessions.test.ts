import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keyMayCall } from "../src/server/hub.js";
import { FactorySnapshotSchema } from "../src/shared/factory.js";
import {
  LOST_AFTER_MS,
  SESSION_LIMITS,
} from "../src/shared/factorySessions.js";
import {
  grantFor,
  newAccountKey,
  newInterviewKey,
  seal,
} from "../src/shared/crypto.js";
import { hubHarness } from "./helpers/harness.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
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
// Without its files: these tests are about sessions.
const STATE = {
  ...EXAMPLE,
  gates: [],
  items: EXAMPLE.items.map((item) => ({ ...item, waiting: null })),
};

const SESSION = "0d6f5f2e-6c1b-4a8e-9d43-2f0c3a1b7e55";

function setup() {
  const pushes: string[] = [];
  const pages: Array<[string, string]> = [];
  const harness = hubHarness({
    push: {
      publicKey: "test",
      send: async (endpoint) => {
        pushes.push(endpoint);
        return 201;
      },
    },
    sockets: {
      send: (tag, data) => pages.push([tag, data]),
      sendAll: () => undefined,
    },
  });
  cleanups.push(() => harness.sql.close());
  harness.store.addPushSubscription("https://fcm.googleapis.com/fcm/send/a");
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
  /** A relay connects, as `kim factory relay` does. */
  const connect = async (id: string, session = SESSION) => {
    const response = await harness.app.fetch(
      new Request(
        `https://hub/api/sessions/factories/${id}/sessions/${session}/relay`,
        { headers: { upgrade: "websocket" } },
      ),
    );
    expect(response.status).toBe(200);
    return harness.factorySessions.relays.at(-1)!;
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
  const start = async (id: string, session = SESSION) => {
    const relay = await connect(id, session);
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
    return relay;
  };
  const view = async (id: string) =>
    (await call("GET", `/api/browser/factories/${id}`)).json();
  return {
    ...harness,
    call,
    create,
    connect,
    says,
    start,
    view,
    pushes,
    pages,
  };
}

describe("a factory's sessions", () => {
  it("records a session from its relay's events, and lists it on the view", async () => {
    const s = setup();
    const id = await s.create();
    await s.start(id);
    let session = (await s.view(id)).sessions[0];
    expect(session).toMatchObject({
      id: SESSION,
      item: "F-112",
      role: "builder",
      title: "Build the quote screen",
      state: "live",
      connected: true,
      content: "full",
      pendingApproval: null,
      snapshot: null,
      turnStoppedAt: null,
    });
    // The first turn starts with the session.
    expect(session.turnStartedAt).toBe(session.startedAt);
    s.says(id, {
      type: "session.stopped",
      subtype: "success",
      lastMessage: "Done",
      snapshot: { at: new Date().toISOString(), bytes: 120, lines: 8 },
    });
    session = (await s.view(id)).sessions[0];
    expect(session).toMatchObject({
      state: "stopped",
      lastMessage: "Done",
      snapshot: { bytes: 120, lines: 8 },
    });
    const stopped = session.turnStoppedAt;
    expect(stopped).toEqual(expect.any(String));
    s.says(id, { type: "session.running" });
    session = (await s.view(id)).sessions[0];
    // The next message starts a new turn.
    expect(session).toMatchObject({ state: "live", turnStoppedAt: null });
    expect(Date.parse(session.turnStartedAt)).toBeGreaterThanOrEqual(
      Date.parse(stopped),
    );
    s.says(id, { type: "session.ended", code: 0, signal: null });
    session = (await s.view(id)).sessions[0];
    expect(session).toMatchObject({
      state: "ended",
      exit: { code: 0, signal: null },
      snapshot: { lines: 8 },
    });
    // The factory's pages heard each change.
    await vi.waitFor(() => expect(s.pages.length).toBeGreaterThan(0));
  });

  it("refuses an event for another session than the relay's, and tells the relay", async () => {
    const s = setup();
    const id = await s.create();
    const relay = await s.start(id);
    s.hub.relayMessage(
      id,
      SESSION,
      JSON.stringify({
        type: "event",
        event: { type: "session.running", session: "someone-else" },
      }),
    );
    expect(relay.messages().at(-1)).toMatchObject({
      type: "error",
      message: expect.stringMatching(/another session/),
    });
  });

  it("asks the owner to approve, notifies, and sends the answer to the relay", async () => {
    const s = setup();
    const id = await s.create();
    const relay = await s.start(id);
    s.says(id, {
      type: "approval.requested",
      requestId: "req-1",
      tool: "Bash",
      description: "List files",
      input: '{"command":"ls"}',
    });
    await vi.waitFor(() => expect(s.pushes).toHaveLength(1));
    const view = await s.view(id);
    expect(view.sessions[0].pendingApproval).toMatchObject({
      requestId: "req-1",
      tool: "Bash",
      description: "List files",
      input: '{"command":"ls"}',
    });
    // It waits for the owner, on the floor and the home page.
    expect(view.waiting).toContainEqual(
      expect.objectContaining({
        item: "F-112",
        station: "walkthrough",
        reason: "Approve Bash",
        gate: null,
        approval: {
          session: SESSION,
          role: "builder",
          tool: "Bash",
          requestId: "req-1",
        },
      }),
    );
    const overview = (await s.call("GET", "/api/browser/overview")).json();
    expect(
      overview.factories[0].waiting.some(
        (thing: { approval: unknown }) => thing.approval,
      ),
    ).toBe(true);
    // A stale answer is refused.
    const approval = `/api/browser/factories/${id}/sessions/${SESSION}/approval`;
    const stale = await s.call("POST", approval, {
      requestId: "req-0",
      behavior: "allow",
    });
    expect(stale.statusCode).toBe(409);
    const answered = await s.call("POST", approval, {
      requestId: "req-1",
      behavior: "deny",
      message: "Not that",
    });
    expect(answered.statusCode).toBe(200);
    expect(relay.messages().at(-1)).toEqual({
      type: "approve",
      requestId: "req-1",
      behavior: "deny",
      message: "Not that",
    });
    let session = (await s.view(id)).sessions[0];
    expect(session.pendingApproval).toBeNull();
    expect(session.lastApproval).toMatchObject({
      requestId: "req-1",
      behavior: "deny",
      by: "owner",
    });
    expect(
      (await s.view(id)).waiting.some(
        (thing: { approval: unknown }) => thing.approval,
      ),
    ).toBe(false);
    // Answering again is stale; the relay's own word changes nothing.
    expect(
      (
        await s.call("POST", approval, {
          requestId: "req-1",
          behavior: "allow",
        })
      ).statusCode,
    ).toBe(409);
    s.says(id, {
      type: "approval.settled",
      requestId: "req-1",
      behavior: "deny",
      by: "owner",
    });
    session = (await s.view(id)).sessions[0];
    expect(session.lastApproval).toMatchObject({
      behavior: "deny",
      by: "owner",
    });
    // The same request isn't news twice when the engine pushes again.
    await s.call("PUT", `/api/sessions/factories/${id}/state`, STATE);
    expect(s.pushes).toHaveLength(1);
  });

  it("notes an approval Orca answered", async () => {
    const s = setup();
    const id = await s.create();
    await s.start(id);
    s.says(id, {
      type: "approval.requested",
      requestId: "req-1",
      tool: "Edit",
    });
    s.says(id, {
      type: "approval.settled",
      requestId: "req-1",
      behavior: "allow",
      by: "orca",
    });
    const session = (await s.view(id)).sessions[0];
    expect(session.pendingApproval).toBeNull();
    expect(session.lastApproval).toMatchObject({
      tool: "Edit",
      behavior: "allow",
      by: "orca",
    });
  });

  it("expires an open request when the relay restarts the session", async () => {
    const s = setup();
    const id = await s.create();
    const first = await s.start(id);
    s.says(id, {
      type: "approval.requested",
      requestId: "req-1",
      tool: "Bash",
    });
    // A resume: a new relay replaces the old one.
    const second = await s.connect(id);
    expect(first.closed).toBe(4409);
    expect(first.messages().at(-1)).toMatchObject({ type: "replaced" });
    s.says(id, {
      type: "session.resumed",
      item: "F-112",
      role: "builder",
      at: new Date().toISOString(),
    });
    const session = (await s.view(id)).sessions[0];
    expect(session.pendingApproval).toBeNull();
    expect(session.lastApproval).toMatchObject({
      requestId: "req-1",
      behavior: "expired",
      by: null,
    });
    expect(
      (
        await s.call(
          "POST",
          `/api/browser/factories/${id}/sessions/${SESSION}/approval`,
          {
            requestId: "req-1",
            behavior: "allow",
          },
        )
      ).statusCode,
    ).toBe(409);
    expect(second.closed).toBeNull();
  });

  it("takes a reply only while the session is stopped and its relay is there", async () => {
    const s = setup();
    const id = await s.create();
    const relay = await s.start(id);
    const reply = `/api/browser/factories/${id}/sessions/${SESSION}/reply`;
    const early = await s.call("POST", reply, { text: "Go on" });
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toMatch(/not stopped/);
    s.says(id, {
      type: "session.stopped",
      subtype: "success",
      lastMessage: "Done",
    });
    expect((await s.call("POST", reply, { text: "Go on" })).statusCode).toBe(
      200,
    );
    expect(relay.messages().at(-1)).toEqual({ type: "reply", text: "Go on" });
    expect((await s.view(id)).sessions[0].state).toBe("live");
    s.says(id, {
      type: "session.stopped",
      subtype: "success",
      lastMessage: "Done",
    });
    s.factorySessions.dropRelay(relay);
    const away = await s.call("POST", reply, { text: "Hello?" });
    expect(away.statusCode).toBe(409);
    expect(away.json().error).toMatch(/not connected/);
  });

  it("turns streaming on at the first page and off after the last, and forwards live lines", async () => {
    const s = setup();
    const id = await s.create();
    const relay = await s.start(id);
    s.says(id, {
      type: "session.stopped",
      snapshot: { at: new Date().toISOString(), bytes: 50, lines: 12 },
    });
    const watches = () =>
      relay.messages().filter((message) => message.type === "watch");
    expect(watches()).toEqual([]);
    const one = s.factorySessions.openViewer(id, SESSION);
    expect(watches()).toEqual([{ type: "watch", on: true, from: 12 }]);
    // A second page catches up too.
    const two = s.factorySessions.openViewer(id, SESSION);
    expect(watches()).toHaveLength(2);
    s.hub.relayMessage(
      id,
      SESSION,
      JSON.stringify({ type: "lines", from: 12, lines: ["{}", "{}"] }),
    );
    expect(one.socket.messages()).toEqual([
      { type: "lines", from: 12, lines: ["{}", "{}"] },
    ]);
    expect(two.socket.messages()).toHaveLength(1);
    // What the agent is typing goes to the pages too.
    s.hub.relayMessage(
      id,
      SESSION,
      JSON.stringify({ type: "partial", text: "The slow tests are" }),
    );
    expect(one.socket.messages().at(-1)).toEqual({
      type: "partial",
      text: "The slow tests are",
    });
    expect(two.socket.messages()).toHaveLength(2);
    one.close();
    expect(watches()).toHaveLength(2);
    two.close();
    expect(watches().at(-1)).toEqual({ type: "watch", on: false });
    // A relay that connects while a page is open is told at once.
    const three = s.factorySessions.openViewer(id, SESSION);
    const next = await s.connect(id);
    expect(next.messages()).toContainEqual({
      type: "watch",
      on: true,
      from: 12,
    });
    three.close();
  });

  it("never streams a session started with --content none", async () => {
    const s = setup();
    const id = await s.create();
    const relay = await s.connect(id);
    s.says(id, {
      type: "session.started",
      item: "F-112",
      role: "secrets",
      at: new Date().toISOString(),
      content: "none",
    });
    const page = s.factorySessions.openViewer(id, SESSION);
    s.hub.relayMessage(
      id,
      SESSION,
      JSON.stringify({ type: "lines", from: 0, lines: ["{}"] }),
    );
    expect(
      relay.messages().filter((message) => message.type === "watch"),
    ).toEqual([]);
    expect(page.socket.messages()).toEqual([]);
  });

  it("calls a session lost when its relay went without ending it and didn't come back", async () => {
    const s = setup();
    const id = await s.create();
    const relay = await s.start(id);
    s.factorySessions.dropRelay(relay);
    expect((await s.view(id)).sessions[0]).toMatchObject({
      state: "live",
      connected: false,
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + LOST_AFTER_MS + 1_000);
    expect((await s.view(id)).sessions[0].state).toBe("lost");
    // It comes back: it isn't lost.
    await s.connect(id);
    expect((await s.view(id)).sessions[0]).toMatchObject({
      state: "live",
      connected: true,
    });
    // An ended session is never lost.
    s.says(id, { type: "session.ended", code: 0 });
    s.factorySessions.dropRelay(s.factorySessions.relays.at(-1)!);
    vi.setSystemTime(Date.now() + LOST_AFTER_MS * 2);
    expect((await s.view(id)).sessions[0].state).toBe("ended");
  });

  it("keeps the newest sessions, and drops the oldest's snapshots", async () => {
    const s = setup();
    const id = await s.create();
    const at = (n: number) =>
      new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
    for (let n = 0; n <= SESSION_LIMITS.sessions; n++) {
      s.hub.relayMessage(
        id,
        `s-${n}`,
        JSON.stringify({
          type: "event",
          event: {
            type: "session.started",
            session: `s-${n}`,
            item: "F-112",
            role: "builder",
            at: at(n),
          },
        }),
      );
    }
    const sessions = (await s.view(id)).sessions;
    expect(sessions).toHaveLength(SESSION_LIMITS.sessions);
    expect(sessions[0].id).toBe(`s-${SESSION_LIMITS.sessions}`);
    expect(
      sessions.some((session: { id: string }) => session.id === "s-0"),
    ).toBe(false);
  });

  it("seals a session's words in an encrypted factory", async () => {
    const s = setup();
    const account = await newAccountKey();
    s.store.setAccountKey(account.publicKey, account.fingerprint, [
      {
        id: "recovery-1",
        method: "recovery",
        salt: "a".repeat(43),
        wrapped: "b".repeat(120),
      },
    ]);
    const key = await newInterviewKey();
    const id = (
      await s.call("POST", "/api/sessions/factories", {
        title: await seal(key, "Kim"),
        encryption: {
          kid: key.kid,
          grants: [
            {
              fp: account.fingerprint,
              wrapped: await grantFor(account.publicKey, key),
            },
          ],
        },
      })
    ).json().id as string;
    const relay = await s.connect(id);
    const started = {
      type: "session.started",
      item: "F-112",
      role: "builder",
      at: new Date().toISOString(),
    };
    s.says(id, { ...started, title: "Plain title" });
    expect(relay.messages().at(-1)).toMatchObject({ type: "error" });
    s.says(id, { ...started, title: await seal(key, "Sealed title") });
    s.says(id, {
      type: "session.stopped",
      lastMessage: await seal(key, "Done"),
    });
    expect(
      JSON.stringify(s.sql.all("SELECT * FROM factory_sessions")),
    ).not.toContain("Done");
    const reply = `/api/browser/factories/${id}/sessions/${SESSION}/reply`;
    expect((await s.call("POST", reply, { text: "Plain" })).statusCode).toBe(
      400,
    );
    expect(
      (await s.call("POST", reply, { text: await seal(key, "Sealed") }))
        .statusCode,
    ).toBe(200);
  });

  it("ends a deleted factory's relays and pages", async () => {
    const s = setup();
    const id = await s.create();
    const relay = await s.start(id);
    const page = s.factorySessions.openViewer(id, SESSION);
    await s.call("DELETE", `/api/sessions/factories/${id}`);
    expect(relay.closed).toBe(4404);
    expect(page.socket.closed).toBe(4404);
    expect(s.sql.all("SELECT * FROM factory_sessions")).toEqual([]);
  });

  it("lets an agent key run a relay, and nothing else of a session's", () => {
    expect(
      keyMayCall("GET", `/api/sessions/factories/f1/sessions/${SESSION}/relay`),
    ).toBe(true);
    expect(
      keyMayCall(
        "POST",
        `/api/sessions/factories/f1/sessions/${SESSION}/relay`,
      ),
    ).toBe(false);
    expect(
      keyMayCall(
        "POST",
        `/api/browser/factories/f1/sessions/${SESSION}/approval`,
      ),
    ).toBe(false);
  });
});
