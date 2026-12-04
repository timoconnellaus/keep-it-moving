import { describe, expect, it } from "vitest";
import { InterviewHub } from "../src/worker/hub.js";

/**
 * i69: when a socket closes, the Durable Object closes its end with the same
 * code, but the runtime refuses the reserved codes 1004, 1005, 1006 and 1015
 * (it throws). Those must not be echoed; the socket still closes, and the hub
 * still hears that it went.
 */

const RESERVED = [1004, 1005, 1006, 1015];

/** A socket as the Workers runtime treats `close`: a reserved or out-of-range code throws. */
function runtimeSocket() {
  const closes: number[] = [];
  const socket = {
    close(code?: number) {
      if (
        code !== undefined &&
        (RESERVED.includes(code) || code < 1000 || code > 4999)
      )
        throw new TypeError(`Invalid WebSocket close code: ${code}.`);
      closes.push(code ?? 1000);
    },
  };
  return { socket, closes };
}

/** The Durable Object without its constructor: only what webSocketClose touches. */
function durableObject(tags: string[]) {
  const heard: string[] = [];
  const object = Object.create(InterviewHub.prototype) as InterviewHub;
  Object.assign(object, {
    ctx: { getTags: () => tags },
    hub: {
      agentSocketClosed: (id: string) => heard.push(`agent:${id}`),
      relayClosed: (factory: string, session: string) =>
        heard.push(`relay:${factory}:${session}`),
      viewerClosed: (factory: string, session: string) =>
        heard.push(`viewer:${factory}:${session}`),
    },
  });
  return { object, heard };
}

describe("i69: closing sockets with reserved codes", () => {
  it("closing with code 1006 doesn't throw, and the socket still closes", () => {
    const { object, heard } = durableObject(["agent:abc"]);
    const { socket, closes } = runtimeSocket();
    expect(() =>
      object.webSocketClose(socket as unknown as WebSocket, 1006),
    ).not.toThrow();
    expect(closes).toHaveLength(1);
    expect(RESERVED).not.toContain(closes[0]);
    expect(heard).toEqual(["agent:abc"]);
  });

  for (const code of [1004, 1005, 1015])
    it(`closing with reserved code ${code} isn't echoed either`, () => {
      const { object, heard } = durableObject(["agent:abc"]);
      const { socket, closes } = runtimeSocket();
      expect(() =>
        object.webSocketClose(socket as unknown as WebSocket, code),
      ).not.toThrow();
      expect(closes).toHaveLength(1);
      expect(RESERVED).not.toContain(closes[0]);
      expect(heard).toEqual(["agent:abc"]);
    });

  it("an ordinary code is still echoed back", () => {
    for (const code of [1000, 4409]) {
      const { object } = durableObject([]);
      const { socket, closes } = runtimeSocket();
      object.webSocketClose(socket as unknown as WebSocket, code);
      expect(closes).toEqual([code]);
    }
  });
});
