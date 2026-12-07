// Factory item i211 (issue #211): an item shows its input, output and cache hit %, not one token
// total. The snapshot's item carries its tokens by kind; the card's meta line reads
// "<in> in · <out> out · <hit>% cached" after the time, and an engine that sends no kinds falls
// back to the single total.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FactorySnapshotSchema } from "../src/shared/factory.js";
import {
  cacheHitPercent,
  itemUsage,
  kindsText,
} from "../src/web/factory/logic.js";

const EXAMPLE = JSON.parse(
  readFileSync(resolve("docs/factory/example-state.json"), "utf8"),
);
const withItem = (fields: Record<string, unknown>) => {
  const state = structuredClone(EXAMPLE) as {
    items: Array<Record<string, unknown>>;
  };
  const item = state.items[0]!;
  delete item.tokens;
  delete item.kinds;
  Object.assign(item, fields);
  return FactorySnapshotSchema.safeParse(state);
};

// Example 1's item: 600,388 in (388 fresh + 600k written to the cache), 69k out, 8.5M read from
// the cache: 8,500,000 ÷ 9,100,388 is 93.4%.
const KINDS = {
  input: 388,
  cacheWrite: 600_000,
  cacheRead: 8_500_000,
  output: 69_000,
};
const now = Date.parse("2026-12-03T03:10:00Z");
const running = {
  startedAt: "2026-12-03T00:00:00Z",
  finishedAt: null,
  tokens: 388 + 600_000 + 8_500_000 + 69_000,
  kinds: KINDS,
};

describe("i211: an item's tokens by kind in the snapshot", () => {
  it("example 1: the snapshot's item takes its input, cache writes, cache reads and output", () => {
    const parsed = withItem({ tokens: running.tokens, kinds: KINDS });
    expect(parsed.success).toBe(true);
    expect(parsed.data!.items[0]).toMatchObject({ kinds: KINDS });
  });

  it("example 6: a snapshot from an engine before kinds parses, with kinds null and its total kept", () => {
    const parsed = withItem({ tokens: 14_000_000 });
    expect(parsed.success).toBe(true);
    expect(parsed.data!.items[0]).toMatchObject({
      tokens: 14_000_000,
      kinds: null,
    });
  });

  it("refuses kinds that aren't whole, non-negative numbers", () => {
    expect(withItem({ kinds: { ...KINDS, output: -1 } }).success).toBe(false);
    expect(withItem({ kinds: { ...KINDS, input: 1.5 } }).success).toBe(false);
    expect(withItem({ kinds: null }).success).toBe(true);
  });
});

describe("i211: in, out and cache hit %", () => {
  it("example 1: the meta line reads in, out and cached, after the time", () => {
    expect(kindsText(KINDS)).toBe("600k in · 69k out · 93% cached");
    expect(itemUsage(running, now)).toBe(
      "3h 10m · 600k in · 69k out · 93% cached",
    );
    expect(
      itemUsage({ ...running, finishedAt: "2026-12-03T00:42:00Z" }, now),
    ).toBe("42m · 600k in · 69k out · 93% cached");
    expect(itemUsage({ ...running, startedAt: null }, now)).toBe(
      "600k in · 69k out · 93% cached",
    );
  });

  it("example 2: an item with no sessions has no token part, only its time", () => {
    expect(itemUsage({ ...running, tokens: null, kinds: null }, now)).toBe(
      "3h 10m",
    );
    expect(
      itemUsage(
        { startedAt: null, finishedAt: null, tokens: null, kinds: null },
        now,
      ),
    ).toBeNull();
  });

  it("example 3: an item that read nothing from the cache says 0% cached", () => {
    const none = {
      input: 5_000,
      cacheWrite: 20_000,
      cacheRead: 0,
      output: 900,
    };
    expect(cacheHitPercent(none)).toBe(0);
    expect(kindsText(none)).toBe("25k in · 900 out · 0% cached");
  });

  it("example 6: with no kinds, the card falls back to today's single total", () => {
    expect(
      itemUsage({ ...running, tokens: 14_000_000, kinds: null }, now),
    ).toBe("3h 10m · 14M tokens");
  });

  it("example 8: the hit rate rounds down, so 99.6% reads 99%, never 100%", () => {
    const k = { input: 2, cacheWrite: 2, cacheRead: 996, output: 10 };
    expect(cacheHitPercent(k)).toBe(99);
    expect(kindsText(k)).toBe("4 in · 10 out · 99% cached");
    expect(cacheHitPercent(KINDS)).toBe(93);
    expect(
      cacheHitPercent({
        input: 1,
        cacheWrite: 0,
        cacheRead: 999_999,
        output: 0,
      }),
    ).toBe(99);
  });
});
