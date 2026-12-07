import { afterEach, describe, expect, it, vi } from "vitest";
import { keyMayCall, RETIRED_MESSAGE } from "../src/server/hub.js";
import { VIA_KEY_HEADER } from "../src/server/keys.js";
import { InterviewHub } from "../src/worker/hub.js";
import { hubHarness } from "./helpers/harness.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

function setup() {
  const harness = hubHarness();
  cleanups.push(() => harness.sql.close());
  const session = harness.store.createSession("", { title: "Plan" });
  return { ...harness, session };
}

const OLD_ROUTES = ["attach", "wait?idle=0&timeout=3600000", "events/next"];

describe("the long-polls older CLIs waited on", () => {
  it("answer 410 with the message to update, at once", async () => {
    const { app, session } = setup();
    for (const route of OLD_ROUTES) {
      const started = Date.now();
      const response = await app.inject({
        method: "GET",
        url: `/api/sessions/${session.id}/${route}`,
      });
      expect(response.statusCode).toBe(410);
      expect(response.json().error).toBe(RETIRED_MESSAGE);
      expect(response.json().error).toContain("kim update");
      expect(Date.now() - started).toBeLessThan(1_000);
    }
  });

  it("answer the same through an agent key, and for an interview that isn't there", async () => {
    const { app } = setup();
    for (const route of OLD_ROUTES) {
      const response = await app.inject({
        method: "GET",
        url: `/api/sessions/no-such-interview/${route}`,
        headers: { [VIA_KEY_HEADER]: "1" },
      });
      expect(response.statusCode).toBe(410);
      expect(response.json().error).toBe(RETIRED_MESSAGE);
    }
  });

  it("are no longer routes an agent key may use, while the socket is", () => {
    for (const route of ["attach", "wait", "events/next"])
      expect(keyMayCall("GET", `/api/sessions/abc/${route}`)).toBe(false);
    expect(keyMayCall("GET", "/api/sessions/abc/socket")).toBe(true);
  });

  it("leave the agent unwatched: only a socket counts", async () => {
    const { app, session } = setup();
    await app.inject({
      method: "GET",
      url: `/api/sessions/${session.id}/attach`,
    });
    const view = (
      await app.inject({
        method: "GET",
        url: `/api/browser/${session.token}/session`,
      })
    ).json();
    expect(view.agentWatching).toBe(false);
  });
});

describe("a socket the Durable Object sees close", () => {
  // webSocketClose on a hub whose socket refuses reserved codes, as workerd does.
  const close = (code: number) => {
    const sent: number[] = [];
    const socket = {
      close: vi.fn((echo: number) => {
        if ([1004, 1005, 1006, 1015].includes(echo))
          throw new TypeError(`Invalid close code ${echo}`);
        sent.push(echo);
      }),
    };
    const agentSocketClosed = vi.fn();
    const host = {
      ctx: { getTags: () => ["agent:abc"] },
      hub: { agentSocketClosed },
    };
    InterviewHub.prototype.webSocketClose.call(
      host as unknown as InterviewHub,
      socket as unknown as WebSocket,
      code,
    );
    return { sent, agentSocketClosed };
  };

  it.each([1004, 1005, 1006, 1015])(
    "closes its end normally for the reserved code %i",
    (code) => {
      const { sent, agentSocketClosed } = close(code);
      expect(sent).toEqual([1000]);
      expect(agentSocketClosed).toHaveBeenCalledWith("abc");
    },
  );

  it("echoes a code it may send", () => {
    expect(close(1000).sent).toEqual([1000]);
    expect(close(4409).sent).toEqual([4409]);
  });
});
