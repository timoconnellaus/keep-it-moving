import { afterEach, describe, expect, it, vi } from "vitest";
import { VIA_KEY_HEADER } from "../src/server/keys.js";
import { hubHarness } from "./helpers/harness.js";

/**
 * i69: the old long-poll routes (`/attach`, `/wait`, `/events/next`) kept the
 * Durable Object awake. They are retired: each answers 410 at once, with the
 * same message telling an old CLI to run `kim update`.
 */

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  while (cleanups.length) cleanups.pop()?.();
});

const ROUTES = ["attach", "wait", "events/next"] as const;
/** The longest waits each old route used to allow. */
const LONG: Record<(typeof ROUTES)[number], string> = {
  attach: "",
  wait: "?idle=0&timeout=3600000",
  "events/next": "?timeout=30000",
};

function setup() {
  const harness = hubHarness();
  const controllers: AbortController[] = [];
  cleanups.push(() => {
    for (const controller of controllers) controller.abort();
    for (const socket of harness.agents.list()) socket.disconnect();
    harness.sql.close();
  });
  const session = harness.store.createSession("", { title: "Plan" });
  const [question] = harness.store.addQuestions(session.id, [
    { type: "text", prompt: "One?" },
  ]);
  /**
   * Calls an old route the way an old CLI did, giving up after `within` ms:
   * null when the hub was still holding the request.
   */
  const old = async (
    route: (typeof ROUTES)[number],
    options: { within?: number; headers?: Record<string, string> } = {},
  ) => {
    const controller = new AbortController();
    controllers.push(controller);
    const request = harness.app.fetch(
      new Request(
        `https://hub/api/sessions/${session.id}/${route}${LONG[route]}`,
        { headers: options.headers ?? {}, signal: controller.signal },
      ),
    ) as Promise<Response>;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const held = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), options.within ?? 1_500);
    });
    try {
      const response = await Promise.race([request, held]);
      if (!response) return null;
      const text = await Promise.race([
        response.text(),
        new Promise<string>((resolve) =>
          setTimeout(() => resolve("<still streaming>"), 500),
        ),
      ]);
      return { status: response.status, text };
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  };
  const errorOf = (text: string) => {
    try {
      return String((JSON.parse(text) as { error?: unknown }).error ?? "");
    } catch {
      return "";
    }
  };
  return { ...harness, session, question: question!, old, errorOf };
}

describe("i69: the retired long-poll routes", () => {
  it("an old CLI calling /wait gets 410 and the message to update", async () => {
    const { old, errorOf } = setup();
    const result = await old("wait");
    expect(result, "/wait still holds the request open").not.toBeNull();
    expect(result!.status).toBe(410);
    expect(errorOf(result!.text)).toMatch(/kim update/);
  });

  it("/events/next answers 410 with the same message", async () => {
    const { old, errorOf } = setup();
    const wait = await old("wait");
    const next = await old("events/next");
    expect(next, "/events/next still holds the request open").not.toBeNull();
    expect(next!.status).toBe(410);
    expect(errorOf(next!.text)).toMatch(/kim update/);
    expect(errorOf(next!.text)).toBe(errorOf(wait!.text));
  });

  it("/attach answers 410 with the same message, not an endless stream", async () => {
    const { old, errorOf } = setup();
    const wait = await old("wait");
    const attach = await old("attach");
    expect(attach, "/attach still holds the request open").not.toBeNull();
    expect(attach!.status).toBe(410);
    expect(attach!.text).not.toBe("<still streaming>");
    expect(errorOf(attach!.text)).toMatch(/kim update/);
    expect(errorOf(attach!.text)).toBe(errorOf(wait!.text));
  });

  it("no old route holds a request open, however long it asks to wait", async () => {
    const { old } = setup();
    for (const route of ROUTES) {
      const started = Date.now();
      const result = await old(route, { within: 2_000 });
      expect(result, `/${route} held the request open`).not.toBeNull();
      // Far under the 30 s ceiling: the answer is immediate.
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(result!.status).toBe(410);
    }
  });

  it("an old CLI on an agent key gets the same 410, not a refusal", async () => {
    const { old, errorOf } = setup();
    for (const route of ROUTES) {
      const result = await old(route, {
        headers: { [VIA_KEY_HEADER]: "cloud agent" },
      });
      expect(
        result,
        `/${route} via a key held the request open`,
      ).not.toBeNull();
      expect(result!.status).toBe(410);
      expect(errorOf(result!.text)).toMatch(/kim update/);
    }
  });

  it("calling an old route again gets 410 again", async () => {
    const { old } = setup();
    for (const route of ROUTES) {
      expect((await old(route))?.status).toBe(410);
      expect((await old(route))?.status).toBe(410);
    }
  });

  it("an old CLI's call takes nothing: the user's answer stays for the current CLI", async () => {
    const { old, store, session, question } = setup();
    store.answerQuestion(session.id, question.id, { answer: "Yes" });
    const before = store.undeliveredEvents(session.id).length;
    expect(before).toBeGreaterThan(0);
    for (const route of ROUTES) expect((await old(route))?.status).toBe(410);
    expect(store.undeliveredEvents(session.id)).toHaveLength(before);
    expect(
      store.getSession(session.id, "").questions[0]!.answer?.delivered ?? false,
    ).toBe(false);
  });

  it("an old CLI's call doesn't count as an agent watching the interview", async () => {
    const { old, app, session } = setup();
    // An attach used to hold the interview as watched while its stream ran.
    const attach = old("attach", { within: 300 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const take = await app.inject({
      method: "POST",
      url: `/api/sessions/${session.id}/take`,
    });
    await attach;
    expect(take.statusCode).toBe(200);
    expect(take.json().watched).toBeUndefined();
  });

  it("the current CLI's socket wait still gets its batch", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { app, agents, store, session, question } = setup();
    const response = await app.fetch(
      new Request(
        `https://hub/api/sessions/${session.id}/socket?mode=wait&idle=0`,
        { headers: { upgrade: "websocket" } },
      ),
    );
    expect(response.status).toBe(200);
    const socket = agents.all.at(-1)!;
    store.answerQuestion(session.id, question.id, { answer: "Yes" });
    await vi.advanceTimersByTimeAsync(1_000);
    const [message] = socket.messages();
    expect(message.type).toBe("batch");
    expect(
      message.batch.answers.map((item: { answer: string }) => item.answer),
    ).toEqual(["Yes"]);
  });
});
