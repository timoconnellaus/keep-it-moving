import { afterEach, describe, expect, it, vi } from "vitest";
import { hubHarness } from "./helpers/harness.js";

afterEach(() => vi.restoreAllMocks());

// Each draw fills the array with these bytes, in turn; the rest stay zero.
function draws(...starts: number[][]) {
  const spy = vi.spyOn(crypto, "getRandomValues");
  for (const start of starts)
    spy.mockImplementationOnce(<T extends ArrayBufferView | null>(array: T) => {
      const bytes = array as unknown as Uint8Array;
      bytes.fill(0);
      bytes.set(start);
      return array;
    });
  return spy;
}

describe("a session's token", () => {
  const create = () =>
    hubHarness().store.createSession("", { title: "Venue survey" }).token;

  it('draws again when a draw would start with "--"', () => {
    const spy = draws([0xfb, 0xe0], [0x00]);
    expect(create()).toBe("A".repeat(32));
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('draws again when a draw would start with one "-"', () => {
    const spy = draws([0xf8], [0x04]);
    expect(create()).toBe("BA" + "A".repeat(30));
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("keeps an ordinary draw exactly as encoded", () => {
    const spy = draws([0x03, 0xff, 0xbe]);
    const token = create();
    expect(token).toBe("A_--" + "A".repeat(28));
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("draws as many times as it takes", () => {
    const spy = draws([0xfb, 0xe0], [0xf8], [0xfb], [0x08]);
    expect(create()).toBe("CA" + "A".repeat(30));
    expect(spy).toHaveBeenCalledTimes(4);
  });
});
