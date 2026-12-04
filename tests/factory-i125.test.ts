import { afterEach, describe, expect, it, vi } from "vitest";
import { hubHarness } from "./helpers/harness.js";

/** A session token's shape: 32 characters of base64url. */
const TOKEN = /^[A-Za-z0-9_-]{32}$/;

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * The first draws of random bytes begin with `leads`, one a draw (the rest
 * zero); every later draw is the real one.
 */
function drawsBegin(...leads: number[][]) {
  const real = crypto.getRandomValues.bind(crypto);
  const queue = [...leads];
  vi.spyOn(crypto, "getRandomValues").mockImplementation(
    <T extends ArrayBufferView | null>(array: T): T => {
      if (queue.length && array instanceof Uint8Array && array.length >= 2) {
        const lead = queue.shift()!;
        array.fill(0);
        lead.forEach((byte, index) => (array[index] = byte));
        return array;
      }
      return real(array as never) as T;
    },
  );
}

describe("an interview's session token never starts with a dash", () => {
  it("draws again when the first draw would start with two dashes", () => {
    const { store, sql } = hubHarness();
    drawsBegin([0xfb, 0xe0]); // base64url "--AA…"
    const session = store.createSession("", { title: "Unlucky" });
    expect(session.token).toMatch(TOKEN);
    expect(session.token.startsWith("-")).toBe(false);
    sql.close();
  });

  it("draws again when the first draw would start with one dash", () => {
    const { store, sql } = hubHarness();
    drawsBegin([0xf8, 0x00]); // base64url "-AAA…"
    const session = store.createSession("", { title: "Unlucky too" });
    expect(session.token).toMatch(TOKEN);
    expect(session.token.startsWith("-")).toBe(false);
    sql.close();
  });

  it("keeps an ordinary draw as it is", () => {
    const { store, sql } = hubHarness();
    drawsBegin([0x00, 0x10]); // base64url "ABAA…"
    const session = store.createSession("", { title: "Lucky" });
    expect(session.token).toBe(`ABAA${"A".repeat(28)}`);
    sql.close();
  });

  it("keeps drawing until a draw doesn't start with a dash", () => {
    const { store, sql } = hubHarness();
    drawsBegin([0xfb, 0xe0], [0xf8, 0x00], [0xfb, 0xe0], [0x00, 0x10]);
    const session = store.createSession("", { title: "Very unlucky" });
    expect(session.token).toBe(`ABAA${"A".repeat(28)}`);
    sql.close();
  });
});
