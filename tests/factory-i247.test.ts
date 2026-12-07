import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  FactoryIdSchema,
  PLAIN_KEYS,
  gateSchema,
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

// The object inside a schema's default/nullable/optional wrappers.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function inner(schema: any): any {
  let node = schema;
  while (node?.def?.innerType) node = node.def.innerType;
  return node;
}

// The snapshot's backlog entry schema, plain or sealed.
function backlogEntry(encrypted: boolean) {
  const backlog = inner(snapshotSchema(encrypted).shape.backlog);
  return inner(backlog.element) as z.ZodObject;
}

const clone = <T>(value: T): T => structuredClone(value);

describe("i247: a test seals every field of the factory snapshot and gate", () => {
  it("1. both maximal fixtures parse plain and, sealed, parse sealed", async () => {
    expect(() => snapshotSchema(false).parse(MAXIMAL_SNAPSHOT)).not.toThrow();
    expect(() => gateSchema(false).parse(MAXIMAL_GATE)).not.toThrow();
    expect(unfilledPaths(snapshotSchema(false), MAXIMAL_SNAPSHOT)).toEqual([]);
    expect(unfilledPaths(gateSchema(false), MAXIMAL_GATE)).toEqual([]);
    const key = await newInterviewKey();
    expect(
      await sealedRefusals(snapshotSchema(true), MAXIMAL_SNAPSHOT, key),
    ).toEqual([]);
    expect(await sealedRefusals(gateSchema(true), MAXIMAL_GATE, key)).toEqual(
      [],
    );
  });

  it("2. a new optional or defaulted field the fixture leaves out is named", () => {
    const schema = snapshotSchema(false).extend({
      i247Optional: z.string().max(100).optional(),
      i247Defaulted: z.number().int().default(3),
    });
    const unfilled = unfilledPaths(schema, MAXIMAL_SNAPSHOT);
    expect(unfilled).toContain("i247Optional");
    expect(unfilled).toContain("i247Defaulted");
    // Filled, they are no longer named.
    expect(
      unfilledPaths(schema, {
        ...clone(MAXIMAL_SNAPSHOT),
        i247Optional: "words",
        i247Defaulted: 4,
      }),
    ).toEqual([]);
  });

  it("3. a new field inside an array entry is named with []", () => {
    const schema = snapshotSchema(false).extend({
      backlog: z
        .array(
          backlogEntry(false).extend({
            note: z.string().nullable().default(null),
          }),
        )
        .default([]),
    });
    expect(unfilledPaths(schema, MAXIMAL_SNAPSHOT)).toContain("backlog[].note");
    const filled = clone(MAXIMAL_SNAPSHOT) as { backlog: object[] };
    expect(filled.backlog.length).toBeGreaterThan(0);
    filled.backlog = filled.backlog.map((entry) => ({
      ...entry,
      note: "a note",
    }));
    expect(unfilledPaths(schema, filled)).toEqual([]);
  });

  it("4. an enum under a key that isn't plain is refused sealed, by path", async () => {
    expect(PLAIN_KEYS.has("i247Mood")).toBe(false);
    const fixture = { ...clone(MAXIMAL_SNAPSHOT), i247Mood: "calm" };
    const plain = snapshotSchema(false).extend({
      i247Mood: z.enum(["calm", "busy"]),
    });
    expect(unfilledPaths(plain, fixture)).toEqual([]);
    const sealed = snapshotSchema(true).extend({
      i247Mood: z.enum(["calm", "busy"]),
    });
    const key = await newInterviewKey();
    expect(await sealedRefusals(sealed, fixture, key)).toContain("i247Mood");
    // The backlog's kind as an enum, as at a777baf, is refused at its entry.
    const backlogSealed = snapshotSchema(true).extend({
      backlog: z
        .array(
          backlogEntry(true).extend({
            kind: z.enum(["bug", "factory", "change", "step"]),
          }),
        )
        .default([]),
    });
    const refused = await sealedRefusals(backlogSealed, MAXIMAL_SNAPSHOT, key);
    expect(refused.some((path) => /^backlog\.\d+\.kind$/.test(path))).toBe(
      true,
    );
  });

  it("5. an id under a key that isn't plain is refused sealed, by path", async () => {
    expect(PLAIN_KEYS.has("step")).toBe(false);
    const key = await newInterviewKey();
    const sealed = snapshotSchema(true).extend({
      backlog: z
        .array(
          backlogEntry(true).extend({
            step: FactoryIdSchema.nullable().default(null),
          }),
        )
        .default([]),
    });
    // A step id long enough that, sealed, it no longer fits an id.
    const LONG_ID = "stage-2.step-" + "a".repeat(40);
    expect(FactoryIdSchema.safeParse(LONG_ID).success).toBe(true);
    const fixture = clone(MAXIMAL_SNAPSHOT) as { backlog: object[] };
    expect(fixture.backlog.length).toBeGreaterThan(0);
    fixture.backlog = fixture.backlog.map((entry) => ({
      ...entry,
      step: LONG_ID,
    }));
    const refused = await sealedRefusals(sealed, fixture, key);
    expect(refused.some((path) => /^backlog\.\d+\.step$/.test(path))).toBe(
      true,
    );
    // A top-level one too.
    const top = snapshotSchema(true).extend({ i247Ref: FactoryIdSchema });
    expect(
      await sealedRefusals(
        top,
        { ...clone(MAXIMAL_SNAPSHOT), i247Ref: LONG_ID },
        key,
      ),
    ).toContain("i247Ref");
  });

  it("6. a union member with no fixture value is named", () => {
    const schema = snapshotSchema(false).extend({
      i247Pick: z.union([
        z.strictObject({ kind: z.literal("slots"), to: z.number() }),
        z.strictObject({ kind: z.literal("pause"), minutes: z.number() }),
      ]),
    });
    const fixture = {
      ...clone(MAXIMAL_SNAPSHOT),
      i247Pick: { kind: "slots", to: 2 },
    };
    const unfilled = unfilledPaths(schema, fixture);
    expect(unfilled).toContain("i247Pick|1");
    expect(unfilled).not.toContain("i247Pick|0");
  });

  it("7. a nullable field left only null counts as unfilled", () => {
    const fixture = clone(MAXIMAL_SNAPSHOT) as {
      backlog: { waits?: string | null }[];
    };
    fixture.backlog = fixture.backlog.map((entry) => ({
      ...entry,
      waits: null,
    }));
    expect(unfilledPaths(snapshotSchema(false), fixture)).toContain(
      "backlog[].waits",
    );
    const schema = snapshotSchema(false).extend({
      i247Maybe: z.string().nullable(),
    });
    expect(
      unfilledPaths(schema, { ...clone(MAXIMAL_SNAPSHOT), i247Maybe: null }),
    ).toContain("i247Maybe");
  });

  it("8. a schema type the walker doesn't know fails, naming the type and path", () => {
    const schema = snapshotSchema(false).extend({
      i247Odd: z.map(z.string(), z.string()),
    });
    const fixture = {
      ...clone(MAXIMAL_SNAPSHOT),
      i247Odd: new Map([["a", "b"]]),
    };
    let message = "";
    try {
      unfilledPaths(schema, fixture);
    } catch (error) {
      message = String((error as Error).message);
    }
    expect(message).toMatch(/map/i);
    expect(message).toContain("i247Odd");
  });

  it("9. a made-up marker in every text value never shows in the sealed JSON", async () => {
    const MARKER = "zq-i247-plaintext-marker";
    const mark = (value: unknown, key?: string): unknown => {
      if (typeof value === "string")
        return key !== undefined && PLAIN_KEYS.has(key) ? value : MARKER;
      if (Array.isArray(value)) return value.map((item) => mark(item, key));
      if (value && typeof value === "object")
        return Object.fromEntries(
          Object.entries(value).map(([name, item]) => [name, mark(item, name)]),
        );
      return value;
    };
    const key = await newInterviewKey();
    for (const fixture of [MAXIMAL_SNAPSHOT, MAXIMAL_GATE]) {
      const marked = mark(fixture);
      expect(JSON.stringify(marked)).toContain(MARKER);
      const sealed = await sealFixture(marked, key);
      expect(JSON.stringify(sealed)).not.toContain(MARKER);
    }
  });
});
