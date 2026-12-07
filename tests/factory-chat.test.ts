import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keyMayCall } from "../src/server/hub.js";
import { FactorySnapshotSchema } from "../src/shared/factory.js";
import {
  grantFor,
  newAccountKey,
  newInterviewKey,
  seal,
} from "../src/shared/crypto.js";
import { hubHarness } from "./helpers/harness.js";

// Issue #312: the factory chat's engine half on the hub. The owner's
// messages, the coordinator's replies and the engine's wakes are stored and
// delivered; drafts, proposals and updates are the engine's, in its snapshot.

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
const STATE = {
  ...EXAMPLE,
  gates: [],
  items: EXAMPLE.items.map((item) => ({ ...item, waiting: null })),
};
const AT = "2026-12-06T10:00:00.000Z";
const DRAFT = {
  id: "d-1",
  title: "Quotes show the deposit",
  kind: "change",
  size: "small",
  screens: true,
  waits: [301],
  examples: [
    "Given a quote with a deposit, when the customer opens it, then the deposit shows.",
  ],
  mockups: [
    { name: "deposit-a.html", agreed: true },
    { name: "deposit-b.html", agreed: false },
  ],
  state: "drafting",
  issue: null,
  at: AT,
  updatedAt: AT,
};
const PROPOSAL = {
  id: "p-1",
  item: STATE.items[0]!.id,
  field: "kind",
  to: "factory",
  detail: "It is the engine's fault, not the product's",
  state: "proposed",
  at: AT,
};

const COORDINATOR = "7a1e5b2c-1111-4a8e-9d43-2f0c3a1b7e55";

function setup() {
  const pushes: string[] = [];
  const harness = hubHarness({
    push: {
      publicKey: "test",
      send: async (endpoint) => {
        pushes.push(endpoint);
        return 201;
      },
    },
  });
  cleanups.push(() => harness.sql.close());
  harness.store.addPushSubscription("https://fcm.googleapis.com/fcm/send/a");
  const call = (method: string, url: string, payload?: unknown) =>
    harness.app.inject({ method, url, payload });
  const create = async (chat: Record<string, unknown> = {}) => {
    const id = (
      await call("POST", "/api/sessions/factories", { title: "Kim" })
    ).json().id as string;
    await push(id, chat);
    return id;
  };
  const push = async (id: string, chat: Record<string, unknown>) =>
    expect(
      (
        await call("PUT", `/api/sessions/factories/${id}/state`, {
          ...STATE,
          chat,
        })
      ).statusCode,
    ).toBe(200);
  const says = (id: string, event: Record<string, unknown>) =>
    harness.hub.relayMessage(
      id,
      COORDINATOR,
      JSON.stringify({
        type: "event",
        event: { session: COORDINATOR, ...event },
      }),
    );
  /** The coordinator's session comes up through its relay. */
  const coordinator = async (id: string) => {
    const response = await harness.app.fetch(
      new Request(
        `https://hub/api/sessions/factories/${id}/sessions/${COORDINATOR}/relay`,
        { headers: { upgrade: "websocket" } },
      ),
    );
    expect(response.status).toBe(200);
    const relay = harness.factorySessions.relays.at(-1)!;
    says(id, {
      type: "session.started",
      item: "coordinator",
      role: "coordinator",
      title: "Coordinator",
      at: new Date().toISOString(),
    });
    return relay;
  };
  const view = async (id: string) =>
    (await call("GET", `/api/browser/factories/${id}`)).json();
  const events = async (id: string) =>
    (await call("GET", `/api/sessions/factories/${id}/events`)).json()
      .events as Array<{ type: string; payload: Record<string, unknown> }>;
  const message = (id: string, text: string) =>
    call("POST", `/api/browser/factories/${id}/chat`, { text });
  return {
    ...harness,
    call,
    create,
    push,
    says,
    coordinator,
    view,
    events,
    message,
    pushes,
  };
}

describe("the factory chat", () => {
  it("loads a factory whose snapshot an older engine pushed, before the chat", async () => {
    const s = setup();
    const id = await s.create();
    // Stored as the engine before the chat pushed it: no chat records.
    const older: Record<string, unknown> = { ...STATE };
    delete older.chat;
    s.sql.all(
      "UPDATE factories SET state = ?, pushed_at = ? WHERE id = ?",
      JSON.stringify(older),
      "2026-12-05T07:00:00.000Z",
      id,
    );
    const response = await s.call("GET", `/api/browser/factories/${id}`);
    expect(response.statusCode).toBe(200);
    expect(response.json().state.chat).toEqual({
      drafts: [],
      proposals: [],
      updates: [],
    });
  });

  it("stores the owner's message and hands it to the engine when no coordinator runs", async () => {
    const s = setup();
    const id = await s.create();
    const sent = await s.message(id, "Why is F-112 held?");
    expect(sent.statusCode).toBe(200);
    expect(sent.json()).toMatchObject({
      from: "owner",
      type: "message",
      text: "Why is F-112 held?",
      delivered: "engine",
    });
    const [event] = await s.events(id);
    // The engine resumes the coordinator's session, or starts one with the
    // factory's memory and this recent history.
    expect(event).toMatchObject({
      type: "chat.message",
      payload: {
        entries: [
          { from: "owner", type: "message", text: "Why is F-112 held?" },
        ],
        recent: [],
        session: null,
      },
    });
    expect((await s.view(id)).chat.entries).toHaveLength(1);
  });

  it("gives the owner's message to a stopped coordinator as its next turn, and waits while it works", async () => {
    const s = setup();
    const id = await s.create();
    const relay = await s.coordinator(id);
    // At work: the message waits for its turn to end.
    await s.message(id, "First");
    expect(relay.messages().some((m) => m.type === "reply")).toBe(false);
    expect(await s.events(id)).toEqual([]);
    s.says(id, { type: "session.stopped", lastMessage: "Looking at it" });
    expect(relay.messages().filter((m) => m.type === "reply")).toEqual([
      { type: "reply", text: "First" },
    ]);
    s.says(id, { type: "session.stopped", lastMessage: "F-112 waits on #301" });
    await s.message(id, "Then file the fix");
    expect(relay.messages().at(-1)).toEqual({
      type: "reply",
      text: "Then file the fix",
    });
    const { chat, sessions } = await s.view(id);
    expect(
      chat.entries.map((entry: { from: string; text: string }) => [
        entry.from,
        entry.text,
      ]),
    ).toEqual([
      ["owner", "First"],
      ["coordinator", "Looking at it"],
      ["coordinator", "F-112 waits on #301"],
      ["owner", "Then file the fix"],
    ]);
    // The same session took every message: no engine event, no new session.
    expect(await s.events(id)).toEqual([]);
    expect(chat.session).toBe(COORDINATOR);
    expect(sessions[0]).toMatchObject({ role: "coordinator", state: "live" });
  });

  it("streams the coordinator's words live to the chat's page, on its session", async () => {
    const s = setup();
    const id = await s.create();
    await s.coordinator(id);
    const page = s.factorySessions.openViewer(id, COORDINATOR);
    s.hub.relayMessage(
      id,
      COORDINATOR,
      JSON.stringify({ type: "partial", text: "F-112 is" }),
    );
    expect(page.socket.messages().at(-1)).toEqual({
      type: "partial",
      text: "F-112 is",
    });
    s.says(id, { type: "session.stopped", lastMessage: "F-112 is held" });
    expect((await s.view(id)).chat.entries.at(-1)).toMatchObject({
      from: "coordinator",
      type: "reply",
      text: "F-112 is held",
      session: COORDINATOR,
    });
  });

  it("hands what waited for an ended coordinator to the engine, with the recent history", async () => {
    const s = setup();
    const id = await s.create();
    const relay = await s.coordinator(id);
    s.says(id, { type: "session.stopped", lastMessage: "Done for now" });
    s.says(id, { type: "session.running" });
    await s.message(id, "One more thing");
    s.says(id, { type: "session.ended", code: 0, signal: null });
    expect(relay.messages().some((m) => m.type === "reply")).toBe(false);
    const [event] = await s.events(id);
    expect(event).toMatchObject({
      type: "chat.message",
      payload: {
        entries: [{ text: "One more thing" }],
        recent: [{ from: "coordinator", text: "Done for now" }],
      },
    });
  });

  it("hands a lost coordinator's messages to the engine when its relay goes", async () => {
    const s = setup();
    const id = await s.create();
    const relay = await s.coordinator(id);
    await s.message(id, "Are you there?");
    s.factorySessions.dropRelay(relay);
    expect((await s.events(id)).map((event) => event.type)).toEqual([
      "chat.message",
    ]);
  });

  it("lets messages wait for a coordinator the engine is starting, instead of starting two", async () => {
    const s = setup();
    const id = await s.create();
    await s.message(id, "First");
    await s.message(id, "Second");
    expect((await s.events(id)).length).toBe(1);
    const relay = await s.coordinator(id);
    s.says(id, { type: "session.stopped", lastMessage: "Read the first" });
    expect(relay.messages().at(-1)).toEqual({ type: "reply", text: "Second" });
  });

  it("stores the engine's wake and delivers it like a message", async () => {
    const s = setup();
    const id = await s.create();
    const woke = await s.call("POST", `/api/sessions/factories/${id}/chat`, {
      type: "wake",
      text: "F-112 is held for you: its spec names no data",
      item: "F-112",
    });
    expect(woke.statusCode).toBe(200);
    const [event] = await s.events(id);
    expect(event).toMatchObject({
      type: "chat.message",
      payload: {
        entries: [{ from: "engine", type: "wake", item: "F-112" }],
      },
    });
    expect(keyMayCall("POST", `/api/sessions/factories/${id}/chat`)).toBe(true);
    expect(
      (
        await s.call("POST", `/api/sessions/factories/${id}/chat`, {
          type: "message",
          text: "Pretending to be the owner",
        })
      ).statusCode,
    ).toBe(400);
  });

  it("records a draft's fields in the snapshot, and the owner's confirm queues its filing", async () => {
    const s = setup();
    const id = await s.create({ drafts: [DRAFT] });
    expect((await s.view(id)).state.chat.drafts[0]).toEqual(DRAFT);
    const confirm = `/api/browser/factories/${id}/drafts/d-1/confirm`;
    expect((await s.call("POST", confirm)).statusCode).toBe(200);
    expect(await s.events(id)).toMatchObject([
      { type: "draft.confirmed", payload: { draft: "d-1" } },
    ]);
    // Filed already: nothing more to confirm.
    await s.push(id, { drafts: [{ ...DRAFT, state: "filed", issue: 320 }] });
    expect((await s.call("POST", confirm)).statusCode).toBe(400);
    expect(
      (await s.call("POST", `/api/browser/factories/${id}/drafts/nope/confirm`))
        .statusCode,
    ).toBe(404);
  });

  // Issue #26: the canvas says a confirmed draft is being filed until the
  // engine has it, and a second press doesn't file it twice.
  it("keeps a confirm until the engine takes it, and queues a second press only once", async () => {
    const s = setup();
    const id = await s.create({ drafts: [DRAFT], proposals: [PROPOSAL] });
    expect((await s.view(id)).chat.confirming).toEqual([]);
    const draft = `/api/browser/factories/${id}/drafts/d-1/confirm`;
    const proposal = `/api/browser/factories/${id}/proposals/p-1/confirm`;
    const first = (await s.call("POST", draft)).json();
    const again = await s.call("POST", draft);
    expect(again.statusCode).toBe(200);
    expect(again.json().at).toBe(first.at);
    expect((await s.call("POST", proposal)).statusCode).toBe(200);
    await s.call("POST", proposal);
    const queued = await s.events(id);
    expect(queued.map((event) => event.type)).toEqual([
      "draft.confirmed",
      "proposal.confirmed",
    ]);
    expect(
      (await s.view(id)).chat.confirming.map(
        (one: { kind: string; id: string }) => `${one.kind}:${one.id}`,
      ),
    ).toEqual(expect.arrayContaining(["draft:d-1", "proposal:p-1"]));

    // The engine takes both: it applies the proposal, but refuses the
    // draft (its examples failed the check), and pushes.
    const { cursor } = (
      await s.call("GET", `/api/sessions/factories/${id}/events`)
    ).json() as { cursor: number };
    await s.call("POST", `/api/sessions/factories/${id}/ack`, { cursor });
    await s.push(id, {
      drafts: [DRAFT],
      proposals: [{ ...PROPOSAL, state: "applied" }],
    });
    expect((await s.view(id)).chat.confirming).toEqual([]);
    // The coordinator mended the draft: the owner's next press files it.
    expect((await s.call("POST", draft)).statusCode).toBe(200);
    expect(
      (await s.events(id)).filter((event) => event.type === "draft.confirmed"),
    ).toHaveLength(1);
    expect((await s.view(id)).chat.confirming).toMatchObject([
      { kind: "draft", id: "d-1" },
    ]);
  });

  it("queues a confirmed proposal for the engine, and only a proposed one", async () => {
    const s = setup();
    const id = await s.create({ proposals: [PROPOSAL] });
    const confirm = `/api/browser/factories/${id}/proposals/p-1/confirm`;
    expect((await s.call("POST", confirm)).statusCode).toBe(200);
    expect(await s.events(id)).toMatchObject([
      { type: "proposal.confirmed", payload: { proposal: "p-1" } },
    ]);
    await s.push(id, { proposals: [{ ...PROPOSAL, state: "applied" }] });
    expect((await s.call("POST", confirm)).statusCode).toBe(400);
    // Confirming is the owner's: an agent key can't.
    expect(keyMayCall("POST", confirm)).toBe(false);
  });

  it("counts an update that needs the owner in Your turn until it is settled, and notifies once", async () => {
    const s = setup();
    const update = {
      id: "u-1",
      at: AT,
      text: "Filed #320 for the deposit; which colour should it be?",
      item: STATE.items[0]!.id,
      needsOwner: true,
      settled: false,
    };
    const id = await s.create({
      updates: [
        update,
        { ...update, id: "u-2", text: "Moved F-112 on", needsOwner: false },
      ],
    });
    const { waiting } = await s.view(id);
    expect(waiting).toEqual([
      expect.objectContaining({
        item: update.item,
        reason: update.text,
        update: "u-1",
      }),
    ]);
    await vi.waitFor(() => expect(s.pushes.length).toBe(1));
    await s.push(id, { updates: [{ ...update, settled: true }] });
    expect((await s.view(id)).waiting).toEqual([]);
  });

  it("refuses plain chat text in an encrypted factory", async () => {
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
    expect((await s.message(id, "Plain")).statusCode).toBe(400);
    expect((await s.message(id, await seal(key, "Sealed"))).statusCode).toBe(
      200,
    );
    expect(
      (
        await s.call("POST", `/api/sessions/factories/${id}/chat`, {
          type: "wake",
          text: "Plain wake",
        })
      ).statusCode,
    ).toBe(400);
    expect(
      JSON.stringify(s.sql.all("SELECT * FROM factory_chat")),
    ).not.toContain("Sealed");
  });

  it("forgets a deleted factory's chat", async () => {
    const s = setup();
    const id = await s.create();
    await s.message(id, "Hello");
    await s.call("DELETE", `/api/sessions/factories/${id}`);
    expect(s.sql.all("SELECT * FROM factory_chat")).toEqual([]);
  });
});
