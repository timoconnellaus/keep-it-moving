import { afterEach, describe, expect, it, vi } from "vitest";
import { hubHarness } from "./helpers/harness.js";

afterEach(() => vi.useRealTimers());

function harness(status = 201) {
  const sent: string[] = [];
  const result = hubHarness({
    push: {
      publicKey: "public",
      send: async (endpoint) => {
        sent.push(endpoint);
        return status;
      },
    },
  });
  return { ...result, sent };
}

/** Lets the hub's settle timer fire and its sends finish. */
async function settle() {
  await vi.advanceTimersByTimeAsync(2_000);
}

describe("push notifications", () => {
  it("notifies once when an interview with nothing open gains questions", async () => {
    vi.useFakeTimers();
    const { store, sent, sql } = harness();
    store.addPushSubscription("https://fcm.googleapis.com/fcm/send/phone");
    const session = store.createSession("", {});
    store.addQuestions(session.id, [{ prompt: "One?" }, { prompt: "Two?" }]);
    await settle();
    expect(sent).toEqual(["https://fcm.googleapis.com/fcm/send/phone"]);

    // More questions while some are still open: the user already knows.
    store.addQuestions(session.id, [{ prompt: "Three?" }]);
    await settle();
    expect(sent).toHaveLength(1);

    // Once everything is answered, the next question notifies again.
    const open = store.getSession(session.id, "").questions;
    for (const question of open)
      store.answerQuestion(session.id, question.id, { answer: "Yes" });
    store.addQuestions(session.id, [{ prompt: "Four?" }]);
    await settle();
    expect(sent).toHaveLength(2);
    sql.close();
  });

  it("forgets a device whose push service says it is gone", async () => {
    vi.useFakeTimers();
    const { store, sql } = harness(410);
    store.addPushSubscription("https://fcm.googleapis.com/fcm/send/old-phone");
    const session = store.createSession("", {});
    store.addQuestions(session.id, [{ prompt: "One?" }]);
    await settle();
    expect(store.pushSubscriptions()).toEqual([]);
    sql.close();
  });

  it("subscribes a device and sends a test from the page", async () => {
    const { app, sent, sql } = harness();
    expect(
      (
        await app.inject({ method: "GET", url: "/api/browser/push/key" })
      ).json(),
    ).toEqual({ publicKey: "public" });
    await app.inject({
      method: "POST",
      url: "/api/browser/push/subscribe",
      payload: { endpoint: "https://fcm.googleapis.com/fcm/send/phone" },
    });
    const refused = await app.inject({
      method: "POST",
      url: "/api/browser/push/subscribe",
      payload: { endpoint: "javascript:alert(1)" },
    });
    expect(refused.statusCode).toBe(400);
    const elsewhere = await app.inject({
      method: "POST",
      url: "/api/browser/push/subscribe",
      payload: { endpoint: "https://attacker.example/collect" },
    });
    expect(elsewhere.statusCode).toBe(400);
    expect(elsewhere.json().error).toContain("not a known push service");
    const test = await app.inject({
      method: "POST",
      url: "/api/browser/push/test",
    });
    expect(test.json()).toEqual({ ok: true, devices: 1 });
    expect(sent).toEqual(["https://fcm.googleapis.com/fcm/send/phone"]);
    sql.close();
  });

  it("hands what it pushed to its linked accounts, which skip those devices", async () => {
    vi.useFakeTimers();
    const skips: string[][] = [];
    const { store, sql } = hubHarness({
      push: { publicKey: "public", send: async () => 201 },
      pushLinked: async (skip) => void skips.push(skip),
    });
    store.addPushSubscription("https://fcm.googleapis.com/fcm/send/laptop");
    const session = store.createSession("", {});
    store.addQuestions(session.id, [{ prompt: "One?" }]);
    await settle();
    expect(skips).toEqual([["https://fcm.googleapis.com/fcm/send/laptop"]]);
    sql.close();

    // A linked hub's side: its own devices, but those already pushed.
    const linked = harness();
    linked.store.addPushSubscription(
      "https://fcm.googleapis.com/fcm/send/laptop",
    );
    linked.store.addPushSubscription(
      "https://fcm.googleapis.com/fcm/send/phone",
    );
    const response = await linked.app.inject({
      method: "POST",
      url: "/internal/push",
      payload: { skip: ["https://fcm.googleapis.com/fcm/send/laptop"] },
    });
    expect(response.json()).toEqual({
      pushed: ["https://fcm.googleapis.com/fcm/send/phone"],
    });
    expect(linked.sent).toEqual(["https://fcm.googleapis.com/fcm/send/phone"]);
    linked.sql.close();
  });

  it("keeps the newest devices, and refuses an oversized endpoint", async () => {
    const { app, store, sql } = harness();
    const subscribe = (endpoint: string) =>
      app.inject({
        method: "POST",
        url: "/api/browser/push/subscribe",
        payload: { endpoint },
      });
    const device = (n: number) => `https://fcm.googleapis.com/fcm/send/${n}`;
    for (let n = 0; n < 25; n++) await subscribe(device(n));
    const kept = store.pushSubscriptions();
    expect(kept).toHaveLength(20);
    expect(kept).not.toContain(device(0));
    expect(kept).toContain(device(24));
    expect((await subscribe(device(0) + "x".repeat(5_000))).statusCode).toBe(
      400,
    );
    sql.close();
  });
});

describe("cross-site requests", () => {
  it("refuses browser writes from another site but allows its own pages and the CLI", async () => {
    const { app, store, sql } = harness();
    const session = store.createSession("", {});
    const write = (headers: Record<string, string>) =>
      app.inject({
        method: "POST",
        url: `/api/browser/${session.token}/stage/visibility`,
        payload: { visible: true },
        headers,
      });
    expect((await write({ "sec-fetch-site": "cross-site" })).statusCode).toBe(
      403,
    );
    expect((await write({ origin: "https://evil.example" })).statusCode).toBe(
      403,
    );
    expect((await write({ "sec-fetch-site": "same-origin" })).statusCode).toBe(
      200,
    );
    expect((await write({})).statusCode).toBe(200);
    // Reads stay open: a cross-site page can't read the response anyway.
    const read = await app.inject({
      method: "GET",
      url: "/api/browser/overview",
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(read.statusCode).toBe(200);
    sql.close();
  });
});
