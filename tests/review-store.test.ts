import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REVIEW_PATH, startReviewProxy } from "../src/review.js";
import { createReviewHandler } from "../src/reviewServer.js";
import {
  isReviewId,
  newReviewId,
  REVIEW_SETTLE_MS,
  ReviewStore,
} from "../src/reviewStore.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const ID = "rv_abcdefghijkl";

/** A review whose clock the test moves. */
function review() {
  const dir = mkdtempSync(join(tmpdir(), "kim-review-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, `${ID}.data.json`);
  const clock = { now: Date.parse("2026-11-30T09:00:00Z") };
  const store = new ReviewStore(
    file,
    { id: ID, title: "Checkout" },
    () => clock.now,
  );
  return { store, file, clock };
}

const pin = (extra: Record<string, unknown> = {}) => ({
  comment: "Bigger",
  element: 'button "Pay"',
  selector: "#pay",
  fx: 0.5,
  fy: 0.5,
  x: 600.4,
  y: 420,
  width: 1280,
  route: "/checkout?step=2",
  component: "PayButton < Checkout",
  source: "/src/Checkout.tsx:42",
  ...extra,
});

describe("a review's id", () => {
  it("is its own shape, which names its files safely", () => {
    expect(isReviewId(newReviewId())).toBe(true);
    expect(isReviewId("../../etc/passwd")).toBe(false);
    expect(isReviewId("5b0c1f6e-7d2a-4c3b-9e8f-1a2b3c4d5e6f")).toBe(false);
  });
});

describe("a review's pins", () => {
  it("are numbered as placed, and reach the agent with where they are and what they're on", () => {
    const { store } = review();
    store.addPin(pin());
    store.addPin(pin({ comment: "Wrong colour", route: "/cart" }));
    const batch = store.take();
    expect(batch).toMatchObject({
      reviewId: ID,
      status: "active",
      openPins: 2,
      closed: [],
      messages: [],
    });
    expect(batch.pins).toEqual([
      expect.objectContaining({
        n: 1,
        state: "open",
        comment: "Bigger",
        element: 'button "Pay"',
        selector: "#pay",
        x: 600,
        route: "/checkout?step=2",
        component: "PayButton < Checkout",
        source: "/src/Checkout.tsx:42",
        thread: [],
      }),
      expect.objectContaining({ n: 2, route: "/cart" }),
    ]);
    expect(batch.pins[0]).not.toHaveProperty("fx");
    // Taken is delivered: nothing is handed over twice.
    expect(store.take()).toMatchObject({ pins: [], events: [] });
  });

  it("refuse what isn't a pin on this app", () => {
    const { store } = review();
    expect(() => store.addPin(pin({ comment: "  " }))).toThrow();
    expect(() => store.addPin(pin({ route: "https://evil.test/" }))).toThrow();
    expect(() => store.addPin(pin({ shot: "../x" }))).toThrow();
  });

  it("go open, seen and fixed by the agent, then closed or reopened by the user", () => {
    const { store } = review();
    store.addPin(pin());
    store.take();
    expect(store.setPinState(1, "agent", { state: "seen" }).state).toBe("seen");
    expect(store.setPinState("#1", "agent", { state: "fixed" }).state).toBe(
      "fixed",
    );
    // The agent's own moves are no news to it.
    expect(store.take().events).toEqual([]);

    store.setPinState(1, "user", { state: "open" });
    const reopened = store.take();
    expect(reopened.pins).toEqual([
      expect.objectContaining({ n: 1, state: "open", comment: "Bigger" }),
    ]);

    store.setPinState(1, "user", { state: "closed" });
    expect(store.take()).toMatchObject({
      pins: [],
      closed: [{ n: 1, element: 'button "Pay"', comment: "Bigger" }],
      openPins: 0,
    });
  });

  it("are each side's own to move", () => {
    const { store } = review();
    store.addPin(pin());
    expect(() => store.setPinState(1, "agent", { state: "closed" })).toThrow(
      /only the user closes or reopens/,
    );
    expect(() => store.setPinState(1, "user", { state: "fixed" })).toThrow(
      /Only the agent marks/,
    );
    expect(() => store.setPinState(9, "agent", { state: "seen" })).toThrow(
      /No pin 9/,
    );
  });

  it("placed and closed before the agent looked are only closed", () => {
    const { store } = review();
    store.addPin(pin());
    store.setPinState(1, "user", { state: "closed" });
    expect(store.take()).toMatchObject({ pins: [], closed: [{ n: 1 }] });
  });

  it("get their screenshot and mapped source whenever those come", () => {
    const { store } = review();
    const shot = "abcdefghij0123456789wxyz";
    // The source map answers before the pin is sent, the screenshot after.
    store.resolveShot(shot, {
      source: "/src/Pay.tsx:14",
      compiledSource: "/src/Pay.tsx:31:9",
    });
    store.addPin(pin({ shot, source: "/src/Pay.tsx:31:9" }));
    store.resolveShot(shot, { screenshot: "/tmp/shot.png" });
    expect(store.agentPins()[0]).toMatchObject({
      source: "/src/Pay.tsx:14",
      compiledSource: "/src/Pay.tsx:31:9",
      screenshot: "/tmp/shot.png",
    });
    expect(store.agentPins()[0]).not.toHaveProperty("shot");
  });
});

describe("a review's messages", () => {
  it("are about the whole review or one pin, and the user's reach the agent", () => {
    const { store } = review();
    store.addPin(pin());
    store.take();
    store.addMessage("user", { text: "Also check the footer" });
    store.addMessage("agent", { text: "Will do" });
    store.addMessage("user", { text: "In blue, please", pin: 1 });
    const batch = store.take();
    expect(batch.messages).toEqual([
      expect.objectContaining({ text: "Also check the footer" }),
      {
        messageId: expect.any(String),
        text: "In blue, please",
        pin: 1,
        element: 'button "Pay"',
      },
    ]);
    // The pin it is on comes along, with what was said on it.
    expect(batch.pins).toEqual([
      expect.objectContaining({
        n: 1,
        thread: [{ author: "user", text: "In blue, please" }],
      }),
    ]);
  });

  it("from the user on a fixed or closed pin reopen it", () => {
    const { store } = review();
    store.addPin(pin());
    store.setPinState(1, "agent", { state: "fixed" });
    store.take();
    store.addMessage("user", { text: "Still small on a phone", pin: 1 });
    expect(store.snapshot().pins[0]!.state).toBe("open");
    expect(store.take().pins).toEqual([
      expect.objectContaining({ n: 1, state: "open" }),
    ]);
  });
});

describe("a review", () => {
  it("is kept in its file, and carries on from it", () => {
    const { store, file } = review();
    store.addPin(pin());
    store.take();
    store.addMessage("user", { text: "One more thing" });
    expect(JSON.parse(readFileSync(file, "utf8")).pins).toHaveLength(1);
    const again = new ReviewStore(file, { id: ID, title: "" });
    expect(again.snapshot()).toMatchObject({
      title: "Checkout",
      pins: [{ n: 1 }],
    });
    // Only what the agent hadn't had yet.
    expect(again.take()).toMatchObject({
      pins: [],
      messages: [{ text: "One more thing" }],
    });
  });

  it("tells the agent when the user finishes, and takes nothing more", () => {
    const { store } = review();
    store.addPin(pin());
    store.finish();
    expect(store.take()).toMatchObject({
      finished: true,
      status: "finished",
      openPins: 1,
    });
    expect(() => store.addPin(pin())).toThrow(/finished/);
    expect(() => store.setPinState(1, "agent", { state: "seen" })).toThrow(
      /finished/,
    );
    expect(store.take()).not.toHaveProperty("finished");
  });

  it("hands a waiting agent what the user did once it settles, or nothing when time runs out", async () => {
    const { store } = review();
    // Real time from here: the wait runs on timers.
    const real = new ReviewStore(
      join(mkdtempSync(join(tmpdir(), "kim-review-")), "r.json"),
      { id: ID, title: "T" },
    );
    expect(store.dueAt()).toBeNull();
    const waiting = real.wait(5_000);
    expect(real.snapshot().agent).toEqual({ waiting: true, here: true });
    const before = Date.now();
    real.addPin(pin());
    const batch = await waiting;
    expect(batch?.pins).toHaveLength(1);
    expect(Date.now() - before).toBeGreaterThanOrEqual(REVIEW_SETTLE_MS - 50);
    expect(real.snapshot().agent.waiting).toBe(false);
    expect(await real.wait(20)).toMatchObject({ pins: [], events: [] });
  });

  it("takes nothing for a wait whose asker left", async () => {
    const { store } = review();
    store.addPin(pin());
    const gone = new AbortController();
    const waiting = store.wait(60_000, gone.signal);
    gone.abort();
    expect(await waiting).toBeNull();
    expect(store.take().pins).toHaveLength(1);
  });
});

describe("the review's page and API", () => {
  async function served() {
    const app = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<!doctype html><html><head></head><body>App</body></html>");
    });
    await new Promise<void>((done) => app.listen(0, "127.0.0.1", done));
    const address = app.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const { store } = review();
    const proxy = await startReviewProxy({
      target: new URL(`http://127.0.0.1:${port}/`),
      script: "",
      local: createReviewHandler({
        store,
        token: "secret-token",
        info: () => ({
          start: "/",
          routes: ["/cart"],
          target: `http://127.0.0.1:${port}/`,
          command: null,
          serverExited: null,
          interview: null,
          agent: "Claude",
        }),
      }),
    });
    cleanups.push(async () => {
      await proxy.close();
      await new Promise<void>((done) => {
        app.closeAllConnections();
        app.close(() => done());
      });
    });
    const page = (path: string, body: unknown, headers = {}) =>
      fetch(`${proxy.origin}/__kim/api/${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-kim": "1",
          ...headers,
        },
        body: JSON.stringify(body),
      });
    const agent = (path: string, body?: unknown, token = "secret-token") =>
      fetch(`${proxy.origin}/__kim/api/agent/${path}`, {
        ...(body === undefined
          ? {}
          : { method: "POST", body: JSON.stringify(body) }),
        headers: { authorization: `Bearer ${token}` },
      });
    return { proxy, store, page, agent };
  }

  it("serves the page beside the app, with what it shows", async () => {
    const { proxy } = await served();
    const page = await fetch(proxy.origin + REVIEW_PATH);
    expect(page.headers.get("content-type")).toMatch(/^text\/html/);
    expect(page.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(await page.text()).toContain('id="frame"');
    const state = await (await fetch(`${proxy.origin}/__kim/api/state`)).json();
    expect(state).toMatchObject({
      id: ID,
      title: "Checkout",
      pins: [],
      app: { start: "/", routes: ["/cart"], agent: "Claude" },
    });
  });

  it("takes the user's moves only from its own page", async () => {
    const { proxy, page, store } = await served();
    expect((await page("pins", pin())).status).toBe(200);
    expect(store.snapshot().pins).toHaveLength(1);
    // Another site: no custom header, a foreign origin, or a name pointed here.
    const bare = await fetch(`${proxy.origin}/__kim/api/finish`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "{}",
    });
    expect(bare.status).toBe(403);
    expect(
      (await page("finish", {}, { origin: "https://evil.test" })).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${proxy.origin}/__kim/api/state`, {
          headers: { origin: "https://evil.test" },
        })
      ).status,
    ).toBe(403);
    expect(store.status).toBe("active");
    // And says what was wrong with one that isn't a pin.
    const bad = await page("pins", pin({ comment: "" }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/comment/);
    // A user can't do the agent's part.
    expect((await page("pins/1/state", { state: "fixed" })).status).toBe(400);
  });

  it("keeps the agent's routes for the holder of its token", async () => {
    const { page, agent } = await served();
    await page("pins", pin());
    expect((await agent("pins", undefined, "wrong")).status).toBe(401);
    expect((await agent("take", {}, "")).status).toBe(401);
    const batch = await (await agent("take", {})).json();
    expect(batch.pins).toHaveLength(1);
    expect(
      await (await agent("pins/1/state", { state: "seen" })).json(),
    ).toMatchObject({ n: 1, state: "seen" });
    await agent("messages", { text: "On it", pin: 1 });
    const { pins } = await (await agent("pins")).json();
    expect(pins[0].thread).toEqual([{ author: "agent", text: "On it" }]);
    expect(await (await agent("wait?timeout=0")).json()).toMatchObject({
      pins: [],
    });
  });
});
