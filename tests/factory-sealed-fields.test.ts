import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  FactoryIdSchema,
  gateSchema,
  mapText,
  snapshotSchema,
} from "../src/shared/factory.js";
import { newInterviewKey } from "../src/shared/crypto.js";
import {
  MAXIMAL_GATE,
  MAXIMAL_SNAPSHOT,
  sealFixture,
  sealedRefusals,
  unfilledPaths,
} from "./helpers/sealedFields.js";

// Every field of the snapshot and the gate, filled and sealed as a push seals
// it: a field whose key isn't in PLAIN_KEYS must take sealed text in the
// sealed schema, or an encrypted account's pushes are refused (issue #247).
describe.each([
  ["snapshot", snapshotSchema, MAXIMAL_SNAPSHOT],
  ["gate", gateSchema, MAXIMAL_GATE],
] as const)("the maximal %s", (_, schema, fixture) => {
  it("parses plain", () => {
    expect(schema(false).safeParse(fixture).error).toBeUndefined();
  });

  it("fills every field and union member the schema has", () => {
    expect(unfilledPaths(schema(false), fixture)).toEqual([]);
  });

  it("sealed as a push seals it, parses with the sealed schema", async () => {
    const key = await newInterviewKey();
    expect(await sealedRefusals(schema(true), fixture, key)).toEqual([]);
  });
});

describe("the sealed-fields check", () => {
  const backlogSchema = (entry: z.ZodRawShape) =>
    z.object({
      backlog: z.array(z.object({ title: z.string(), ...entry })).default([]),
    });

  it("names a field the fixture leaves out", () => {
    const schema = snapshotSchema(false).extend({
      extraOptional: z.string().optional(),
      extraDefaulted: z.number().default(1),
    });
    expect(unfilledPaths(schema, MAXIMAL_SNAPSHOT)).toEqual([
      "extraOptional",
      "extraDefaulted",
    ]);
  });

  it("names a field no array entry fills, and not one any entry fills", () => {
    const schema = backlogSchema({
      note: z.string().optional(),
      waits: z.string().nullable().default(null),
    });
    expect(
      unfilledPaths(schema, {
        backlog: [
          { title: "One", waits: null },
          { title: "Two", waits: null },
        ],
      }),
    ).toEqual(["backlog[].note", "backlog[].waits"]);
    expect(
      unfilledPaths(schema, {
        backlog: [
          { title: "One", note: "A note", waits: null },
          { title: "Two", waits: "waits on 61" },
        ],
      }),
    ).toEqual([]);
    expect(unfilledPaths(schema, {})).toEqual(["backlog"]);
  });

  it("names a union member no value matches, by its place", () => {
    const action = z.union([
      z.object({ kind: z.literal("slots"), to: z.number() }),
      z.object({ kind: z.literal("issue"), number: z.number() }),
    ]);
    const schema = z.object({ retro: z.object({ action }) });
    expect(
      unfilledPaths(schema, { retro: { action: { kind: "slots", to: 2 } } }),
    ).toEqual(["retro.action|1"]);
  });

  it("names a record left empty, and its values' fields", () => {
    const schema = z.object({
      byPool: z.record(z.string(), z.object({ size: z.number().optional() })),
    });
    expect(unfilledPaths(schema, { byPool: {} })).toEqual(["byPool"]);
    expect(unfilledPaths(schema, { byPool: { a: {} } })).toEqual([
      "byPool{}.size",
    ]);
  });

  it("throws on a schema type it doesn't know, naming it and its path", () => {
    const schema = backlogSchema({
      seen: z.map(z.string(), z.string()).optional(),
    });
    expect(() =>
      unfilledPaths(schema, { backlog: [{ title: "One" }] }),
    ).toThrow(/map.*backlog\[\]\.seen/);
  });

  it("names a sealed field whose schema wants a word or an id", async () => {
    const key = await newInterviewKey();
    const schema = snapshotSchema(true).extend({
      mood: z.enum(["calm", "busy"]),
      lane: FactoryIdSchema,
    });
    const fixture = {
      ...MAXIMAL_SNAPSHOT,
      mood: "calm",
      lane: "a-lane-id-long-enough-that-sealed-it-overflows",
    };
    expect(await sealedRefusals(schema, fixture, key)).toEqual([
      "mood",
      "lane",
    ]);
  });

  it("leaves no fixture text readable once sealed", async () => {
    const key = await newInterviewKey();
    const MARKER = "MARKER-7f3a";
    for (const fixture of [MAXIMAL_SNAPSHOT, MAXIMAL_GATE]) {
      const marked = await mapText(
        fixture,
        async (text) => `${MARKER} ${text}`,
      );
      expect(JSON.stringify(marked)).toContain(MARKER);
      const sealed = await sealFixture(marked, key);
      expect(JSON.stringify(sealed)).not.toContain(MARKER);
    }
  });
});
