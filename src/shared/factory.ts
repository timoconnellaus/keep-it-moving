import { z } from "zod";
import type { FactorySession } from "./factorySessions.js";
import { sealedText } from "./schema.js";

/**
 * A software factory's shape, shared by the service, the CLI and the web
 * app (docs/factory.md). An engine on the owner's machine moves work items
 * through stations and pushes its whole state here as one snapshot; the
 * owner sees it and answers gates; their inputs go back to the engine as
 * events.
 *
 * In an encrypted account every text field is sealed under the factory's
 * own key, as an interview's are. What stays plain is structure: ids,
 * states, kinds of gate, counts, times, sizes and blob ids.
 */

/** An id the engine chooses: an item, station, stage, step, gate or part. */
export const FactoryIdSchema = z
  .string()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/,
    "An id is 1 to 64 letters, digits and . _ : -, starting with a letter or digit",
  );

/** A blob's id: a hash of its file (see crypto.ts `blobId`). */
export const BlobIdSchema = z.string().regex(/^[A-Za-z0-9_-]{32}$/);

const IsoSchema = z.iso.datetime({ offset: true });

/** What a blob may hold, as plain metadata the browser renders it by. */
export const BLOB_TYPES = [
  "video/mp4",
  "video/webm",
  "text/html",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
  "text/markdown",
] as const;
export const BlobTypeSchema = z.enum(BLOB_TYPES);

/** The widths a walkthrough is recorded at. */
export const VideoWidthSchema = z.enum(["desktop", "phone"]);

/**
 * Keys whose string values stay plain in a sealed snapshot or input;
 * every other string is text, and sealed. The schemas below agree, and
 * tests/factory-sealed-fields.test.ts checks they do: it fills every field
 * of a snapshot and a gate, seals them as a push does and parses them with
 * the sealed schemas. A new field fails it until its fixture fills it.
 */
export const PLAIN_KEYS = new Set([
  "id",
  "station",
  "state",
  "status",
  "type",
  "at",
  "since",
  "updatedAt",
  "startedAt",
  "openedAt",
  "closedAt",
  "finishedAt",
  "parallelSince",
  "item",
  "stage",
  "gate",
  "blob",
  "contentType",
  "width",
  "part",
  "pick",
  "chosen",
  "actor",
  "outcome",
  "decision",
  "option",
  // The deploy: the ids of the items waiting for it, and the commit it shipped.
  "waiting",
  "sha",
  // A hold's class, an item's factory and a factory's stations: words and ids.
  "class",
  "factory",
  "stations",
]);

/** Text in a snapshot: plain, or sealed under the factory's key. */
type Text = (max: number) => z.ZodType<string>;
const plainText: Text = (max) => z.string().max(max);

// The kinds of change in the engine's change log (`factory changes`).
export const CHANGE_KINDS = [
  "engine",
  "parallel",
  "sessions",
  "slots",
  "models",
  "kind",
  "item",
] as const;

function schemas(text: Text) {
  // A machine word from a fixed set (a change's kind, an action's): checked
  // as the set when plain; sealed like any other text when the factory is
  // (its key, `kind`, is text elsewhere: an item's kind).
  const sealedMode = text !== plainText;
  const word = <T extends readonly [string, ...string[]]>(values: T) =>
    sealedMode ? text(30) : z.enum(values);
  const literal = <T extends string>(value: T) =>
    sealedMode ? text(30) : z.literal(value);
  // A retro's fix the owner can apply from kim: more slots for a pool, or the
  // factory-fix issue the retro filed (its button links to it).
  const action = z.union([
    z.strictObject({
      kind: literal("slots"),
      pool: text(30),
      to: z.number().int().min(1).max(1_000),
    }),
    z.strictObject({
      kind: literal("issue"),
      number: z.number().int().positive(),
    }),
  ]);
  // An item's retro (the Retro station, after Merge): what went wrong, and
  // once recorded its verdict, the issue it filed and how that issue is
  // getting on. Null `cause` until recorded; an older engine's retro has no
  // `troubles`, `url` or `followed`.
  const retro = z.object({
    troubles: z.array(text(200)).max(50).default([]),
    cause: text(200).nullable().default(null),
    issue: z.number().int().positive().nullable().default(null),
    fix: text(1_000).nullable().default(null),
    action: action.nullable().default(null),
    // When the owner's apply ran, and the change it logged.
    applied: z
      .object({
        at: IsoSchema,
        change: z.number().int().positive().nullable().default(null),
      })
      .nullable()
      .default(null),
    // The filed issue's page on GitHub.
    url: text(2_000).nullable().default(null),
    // The filed issue's own item: on the line (at `station`), merged, or not
    // on the line (`reason` says why). Null with no issue.
    followed: z
      .object({
        state: z.enum(["line", "off", "merged"]),
        station: FactoryIdSchema.nullable().default(null),
        reason: text(1_000).nullable().default(null),
      })
      .nullable()
      .default(null),
  });
  // One change in the machine's change log, with the coordinator's verdict.
  const change = z.object({
    n: z.number().int().positive(),
    at: IsoSchema,
    kind: word(CHANGE_KINDS),
    text: text(300),
    verdict: text(1_000).nullable().default(null),
  });
  const session = z.object({
    title: text(200),
    agent: text(100).nullable().default(null),
    duration: text(50).nullable().default(null),
    url: text(2_000).nullable().default(null),
  });
  const fact = z.object({
    label: text(100),
    value: text(200),
    detail: text(500).nullable().default(null),
  });
  const link = z.object({
    label: text(100),
    url: text(2_000).nullable().default(null),
    gate: FactoryIdSchema.nullable().default(null),
  });
  const history = z.object({
    at: IsoSchema,
    /** The engine's event, e.g. verify-fail. */
    type: FactoryIdSchema,
    title: text(200),
    station: FactoryIdSchema.nullable().default(null),
    /** One plain sentence for the owner; the detail (for the agents) folds away under it. */
    summary: text(500).nullable().default(null),
    detail: text(10_000).nullable().default(null),
    actor: z.enum(["owner", "agent", "engine", "github"]).default("engine"),
    outcome: z.enum(["ok", "fail"]).nullable().default(null),
    tag: text(100).nullable().default(null),
    sessions: z.array(session).max(10).default([]),
    links: z.array(link).max(10).default([]),
  });
  const item = z.object({
    id: FactoryIdSchema,
    title: text(300),
    kind: text(50),
    station: FactoryIdSchema,
    /** The factory (of the project's definition) the item runs in. */
    factory: FactoryIdSchema.default("main"),
    /** What is happening to it now, e.g. "Walkthrough recorded in 3 parts". */
    activity: text(500).nullable().default(null),
    updatedAt: IsoSchema,
    /** When work on it started; null when the engine doesn't say. */
    startedAt: IsoSchema.nullable().default(null),
    /** When it reached done or dropped; null while it is on the line. */
    finishedAt: IsoSchema.nullable().default(null),
    /** The tokens its agent sessions have used, in all. */
    tokens: z.number().int().min(0).nullable().default(null),
    /**
     * The same tokens by kind: fresh input, cache writes, cache reads and
     * output. Null when they can't be read, or from an engine before kinds.
     */
    kinds: z
      .object({
        input: z.number().int().min(0),
        cacheWrite: z.number().int().min(0),
        cacheRead: z.number().int().min(0),
        output: z.number().int().min(0),
      })
      .nullable()
      .default(null),
    // Its quick retro's verdict and fix; null when it has had none.
    retro: retro.nullable().default(null),
    waiting: z
      .object({
        reason: text(1_000),
        since: IsoSchema,
        gate: FactoryIdSchema.nullable().default(null),
        /**
         * What kind of hold: the factory's own fault (it waits on a fix), a
         * spec defect (it waits on the coordinator) or a product choice (the
         * owner's). Null for a hold from before holds were classed, taken as
         * the owner's.
         */
        class: z.enum(["factory", "spec", "product"]).nullable().default(null),
        /** It repeats the hold before it: no retry without something new. */
        repeat: z.boolean().default(false),
        /** What would have prevented it, as the session that raised it said. */
        prevent: text(1_000).nullable().default(null),
        /** The factory-fix issues it waits on; it retries when they close. */
        issues: z.array(z.number().int().positive()).max(10).default([]),
        /** What waits behind it: items held on the same fix, steps that need it. */
        behind: z.array(text(300)).max(50).default([]),
      })
      .nullable()
      .default(null),
    source: text(200).nullable().default(null),
    stage: FactoryIdSchema.nullable().default(null),
    pr: z
      .object({
        number: z.number().int().positive(),
        url: text(500).nullable().default(null),
        state: z.enum(["open", "merged", "closed"]).nullable().default(null),
      })
      .nullable()
      .default(null),
    counts: z
      .object({
        bounces: z.number().int().min(0).default(0),
        ciFixes: z.number().int().min(0).default(0),
        changesAsked: z.number().int().min(0).default(0),
      })
      .default({ bounces: 0, ciFixes: 0, changesAsked: 0 }),
    tags: z.array(text(100)).max(10).default([]),
    history: z.array(history).max(200).default([]),
    links: z.array(link).max(20).default([]),
    summary: z.array(fact).max(20).default([]),
  });
  const stage = z.object({
    id: FactoryIdSchema,
    title: text(200),
    state: z.enum(["not-started", "in-progress", "finished"]),
    finishedAt: IsoSchema.nullable().default(null),
    // What the stage gives a business, as Markdown: its spec's Goal, or the config's summary.
    summary: text(2_000).nullable().default(null),
    // The spec as agreed, from the main branch; null when it is too long to send.
    spec: z
      .object({ blob: BlobIdSchema, contentType: z.literal("text/markdown") })
      .nullable()
      .default(null),
    // The spec on GitHub.
    url: text(2_000).nullable().default(null),
    steps: z
      .array(
        z.object({
          id: FactoryIdSchema,
          title: text(300),
          state: z.enum(["built", "building", "pulled", "not-built"]),
          note: text(300).nullable().default(null),
          // The step's item: its open one, else the one done last.
          item: FactoryIdSchema.nullable().default(null),
        }),
      )
      .max(100)
      .default([]),
    notes: z
      .array(
        z.object({
          label: text(100),
          title: text(300).nullable().default(null),
          detail: text(500).nullable().default(null),
        }),
      )
      .max(20)
      .default([]),
  });
  const video = z.object({
    width: VideoWidthSchema,
    /** The width it was recorded at, in CSS pixels. */
    px: z.number().int().min(200).max(4_000),
    blob: BlobIdSchema,
    contentType: z.enum(["video/mp4", "video/webm"]).default("video/mp4"),
    seconds: z.number().min(0).max(36_000).nullable().default(null),
  });
  const part = z.object({
    id: FactoryIdSchema,
    title: text(200),
    seconds: z.number().min(0).max(36_000),
    scenes: z
      .array(z.object({ at: z.number().min(0).max(36_000), text: text(500) }))
      .max(50)
      .default([]),
    videos: z.array(video).min(1).max(4),
  });
  const option = z.object({
    id: FactoryIdSchema,
    /** What the page calls it, e.g. A. */
    label: text(10),
    title: text(200),
    blob: BlobIdSchema,
    contentType: z.enum([
      "text/html",
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
      "image/svg+xml",
    ]),
    overall: z.number().min(0).max(5).nullable().default(null),
    scores: z
      .array(
        z.object({ criterion: text(100), score: z.number().min(0).max(5) }),
      )
      .max(20)
      .default([]),
    strongest: text(1_000).nullable().default(null),
    weakest: text(1_000).nullable().default(null),
  });
  const round = z.object({
    round: z.number().int().min(1).max(20),
    /** What the owner asked for that started this round. */
    request: text(2_000).nullable().default(null),
    options: z.array(option).min(1).max(6),
    /** The critic's pick. */
    pick: FactoryIdSchema.nullable().default(null),
  });
  const choice = z.object({
    id: FactoryIdSchema,
    label: text(100),
    detail: text(1_000).nullable().default(null),
    /** The engine's suggestion: the option the page offers first. */
    primary: z.boolean().default(false),
    /** The owner must say why when they choose it. */
    needsComment: z.boolean().default(false),
  });
  const decision = z
    .object({
      question: text(300),
      /** Markdown: the finding, why it stopped. */
      context: text(10_000).nullable().default(null),
      options: z.array(choice).min(2).max(5),
    })
    .superRefine((value, context) => {
      const ids = value.options.map((option) => option.id);
      if (new Set(ids).size !== ids.length)
        context.addIssue({
          code: "custom",
          message: "A decision's options need different ids",
        });
    });
  const gate = z
    .object({
      id: FactoryIdSchema,
      item: FactoryIdSchema,
      type: z.enum(["video", "mockup", "decision"]),
      title: text(300),
      status: z.enum(["open", "closed"]).default("open"),
      openedAt: IsoSchema,
      closedAt: IsoSchema.nullable().default(null),
      /** Which round the owner decides now: a walkthrough's recording, a mockup's round. */
      round: z.number().int().min(1).max(20).default(1),
      summary: text(5_000).nullable().default(null),
      by: session.nullable().default(null),
      video: z
        .object({ parts: z.array(part).min(1).max(20) })
        .nullable()
        .default(null),
      mockup: z
        .object({
          maxRounds: z.number().int().min(1).max(20).default(3),
          rounds: z.array(round).min(1).max(20),
        })
        .nullable()
        .default(null),
      /** A choice the owner makes: send back, carry on, drop. */
      decision: decision.nullable().default(null),
    })
    .superRefine((value, context) => {
      if (value.type === "decision" && !value.decision)
        context.addIssue({
          code: "custom",
          message: "A decision gate needs `decision`",
        });
      if (value.type === "video" && !value.video)
        context.addIssue({
          code: "custom",
          message: "A video gate needs `video`",
        });
      if (value.type === "mockup" && !value.mockup)
        context.addIssue({
          code: "custom",
          message: "A mockup gate needs `mockup`",
        });
    });
  const snapshot = z.object({
    /**
     * The project's factories in definition order; `working` counts the
     * factory's items neither queued nor finished. An older engine sends
     * none.
     */
    factories: z
      .array(
        z.object({
          id: FactoryIdSchema,
          name: text(100),
          stations: z.array(FactoryIdSchema).max(30).default([]),
          parallel: z.number().int().min(0).max(100).default(1),
          working: z.number().int().min(0).max(1_000).default(0),
        }),
      )
      .max(30)
      .default([]),
    stations: z
      .array(
        z.object({
          id: FactoryIdSchema,
          label: text(100),
          /** Where finished items rest, such as done or dropped. */
          terminal: z.boolean().default(false),
        }),
      )
      .min(1)
      .max(30),
    line: z.object({
      state: z.enum(["running", "stopped"]),
      reason: text(2_000).nullable().default(null),
      since: IsoSchema.nullable().default(null),
      parallel: z.number().int().min(0).max(100).default(1),
      /** When the engine's number was last set, or null. */
      parallelSince: IsoSchema.nullable().default(null),
      /** Agent sessions working now. */
      working: z.number().int().min(0).max(1_000).nullable().default(null),
    }),
    /**
     * The machine the engine runs on, shared by every project on it: each
     * slot pool (how many of its runs go at once, how many run and wait now)
     * and the items every project works, against the machine's cap.
     */
    machine: z
      .object({
        pools: z
          .array(
            z.object({
              name: text(30),
              size: z.number().int().min(0).max(1_000),
              running: z.number().int().min(0).max(1_000),
              waiting: z.number().int().min(0).max(10_000),
            }),
          )
          .max(20)
          .default([]),
        sessions: z
          .object({
            busy: z.number().int().min(0).max(10_000),
            max: z.number().int().min(0).max(10_000),
          })
          .nullable()
          .default(null),
      })
      .nullable()
      .default(null),
    measures: z
      .object({
        window: text(100).nullable().default(null),
        list: z
          .array(
            z.object({
              id: FactoryIdSchema,
              label: text(100),
              value: text(100),
              detail: text(500).nullable().default(null),
            }),
          )
          .max(20)
          .default([]),
      })
      .default({ window: null, list: [] }),
    // The machine's log of factory changes (engine installs, settings, the
    // models table) and this project's, oldest first, with their verdicts.
    changes: z.array(change).max(500).default([]),
    items: z.array(item).max(500).default([]),
    stages: z.array(stage).max(200).default([]),
    /**
     * The Backlog: the open factory issues not yet items, in the order the
     * feed takes them (bugs, factory fixes, then changes). A stages project
     * may send its ready steps too (`kind: "step"`, no issue).
     */
    backlog: z
      .array(
        z.object({
          issue: z.number().int().positive().nullable().default(null),
          title: text(300),
          // Sealed with the text in a sealed factory (`kind` isn't a plain key).
          kind: word(["bug", "factory", "change", "step"]),
          screens: z.boolean().default(false),
          mockupAgreed: z.boolean().default(false),
          // What it waits on, as the engine words it ("waits on 89.5").
          waits: text(300).nullable().default(null),
          url: text(2_000).nullable().default(null),
          stage: FactoryIdSchema.nullable().default(null),
          // An id, but `step` isn't a plain key: sealed in a sealed factory.
          step: (sealedMode ? text(60) : FactoryIdSchema)
            .nullable()
            .default(null),
        }),
      )
      .max(500)
      .default([]),
    /**
     * The open issues waiting on others by GitHub's blocked-by links: the
     * issue, its item if it is one, the issues blocking it (this repository's)
     * and whether its links go round in a cycle.
     */
    waiting: z
      .array(
        z.object({
          issue: z.number().int().positive(),
          item: FactoryIdSchema.nullable().default(null),
          title: text(300),
          blockedBy: z.array(z.number().int().positive()).max(50).default([]),
          cycle: z.boolean().default(false),
        }),
      )
      .max(200)
      .default([]),
    gates: z.array(gate).max(200).default([]),
    /**
     * The factory chat's engine-owned records (docs/factory.md, "The chat"):
     * the coordinator's drafts of new items, its proposed changes to items
     * on the line, and its short updates on what it did. A draft is filed
     * and a proposal applied only on the owner's confirm, by the engine.
     */
    chat: z
      .object({
        drafts: z
          .array(
            z.object({
              id: FactoryIdSchema,
              title: text(300),
              kind: word(["bug", "factory", "change"]),
              size: word(["small", "normal", "large"]).nullable().default(null),
              screens: z.boolean().default(false),
              /** The issues it waits behind (blocked by on GitHub once filed). */
              waits: z.array(z.number().int().positive()).max(50).default([]),
              examples: z.array(text(2_000)).max(15).default([]),
              /** Its mockups: at most one agreed, the rest not chosen. */
              mockups: z
                .array(
                  z.object({
                    name: text(300),
                    agreed: z.boolean().default(false),
                  }),
                )
                .max(20)
                .default([]),
              state: z.enum(["drafting", "filed", "dropped"]),
              /** Its issue once filed. */
              issue: z.number().int().positive().nullable().default(null),
              at: IsoSchema,
              updatedAt: IsoSchema,
            }),
          )
          .max(100)
          .default([]),
        proposals: z
          .array(
            z.object({
              id: FactoryIdSchema,
              item: FactoryIdSchema,
              /** What it changes: the item's kind or its title, and to what. */
              field: word(["kind", "title"]),
              to: text(300),
              detail: text(2_000).nullable().default(null),
              state: z.enum(["proposed", "applied", "failed"]),
              at: IsoSchema,
            }),
          )
          .max(100)
          .default([]),
        updates: z
          .array(
            z.object({
              id: FactoryIdSchema,
              at: IsoSchema,
              text: text(2_000),
              item: FactoryIdSchema.nullable().default(null),
              /** It asks something of the owner: in Your turn until settled. */
              needsOwner: z.boolean().default(false),
              settled: z.boolean().default(false),
            }),
          )
          .max(200)
          .default([]),
      })
      .default({ drafts: [], proposals: [], updates: [] }),
    /**
     * The owner's Deploy: the items merged and waiting for it, whether one
     * is running, and how the last one went (its log stays with the engine).
     */
    deploy: z
      .object({
        waiting: z.array(FactoryIdSchema).max(500).default([]),
        running: z.boolean().default(false),
        last: z
          .object({
            at: IsoSchema,
            ok: z.boolean(),
            sha: z
              .string()
              .regex(/^[0-9a-f]{7,40}$/)
              .nullable()
              .default(null),
          })
          .nullable()
          .default(null),
      })
      .default({ waiting: [], running: false, last: null }),
  });
  return { snapshot, gate };
}

const plain = schemas(plainText);
const sealed = schemas(sealedText);

/** The engine's snapshot, as `kim factory push` reads it (plain). */
export const FactorySnapshotSchema = plain.snapshot;
export type FactorySnapshot = z.output<typeof FactorySnapshotSchema>;
export type FactoryItem = FactorySnapshot["items"][number];
export type FactoryStage = FactorySnapshot["stages"][number];
export type FactoryBacklogEntry = FactorySnapshot["backlog"][number];
export type FactoryGate = FactorySnapshot["gates"][number];
export type FactoryChange = FactorySnapshot["changes"][number];
export type FactoryLineFactory = FactorySnapshot["factories"][number];
export type FactoryKinds = NonNullable<FactoryItem["kinds"]>;
export type FactoryRetro = NonNullable<FactoryItem["retro"]>;
export type FactoryChatRecords = FactorySnapshot["chat"];
export const FactoryGateSchema = plain.gate;

/** The schemas the service checks a factory's writes with. */
export const snapshotSchema = (encrypted: boolean) =>
  encrypted ? sealed.snapshot : plain.snapshot;
export const gateSchema = (encrypted: boolean) =>
  encrypted ? sealed.gate : plain.gate;
export const textSchema = (encrypted: boolean, max: number) =>
  encrypted ? sealedText(max) : plainText(max);

/**
 * Every text string in a value, mapped by `fn` (to seal it), leaving the
 * plain keys alone; arrays of strings (tags) are text too.
 */
export async function mapText<T>(
  value: T,
  fn: (text: string) => Promise<string>,
  key?: string,
): Promise<T> {
  if (typeof value === "string")
    return (key !== undefined && PLAIN_KEYS.has(key) ? value : fn(value)) as T;
  if (Array.isArray(value))
    return (await Promise.all(
      value.map((item) => mapText(item, fn, key)),
    )) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      await Promise.all(
        Object.entries(value).map(async ([name, item]) => [
          name,
          await mapText(item, fn, name),
        ]),
      ),
    ) as T;
  return value;
}

// ------------------------------------------------------------ owner inputs

/** The owner drags stages into order: their ids, first first. */
export const RankingInputSchema = z.object({
  stages: z.array(FactoryIdSchema).max(200),
});

// The owner applies an item's retro fix (its slots action) from kim.
export const FixInputSchema = z.object({ item: FactoryIdSchema });

export const lineInputSchema = (encrypted: boolean) =>
  z.object({
    state: z.enum(["running", "stopped"]),
    reason: textSchema(encrypted, 2_000).nullable().default(null),
  });

/** A comment pinned to a moment of a walkthrough. */
export const commentInputSchema = (encrypted: boolean) =>
  z.object({
    round: z.number().int().min(1).max(20).optional(),
    part: FactoryIdSchema,
    width: VideoWidthSchema,
    seconds: z.number().min(0).max(36_000),
    text: textSchema(encrypted, 5_000),
  });

/** The owner's message in the factory chat. */
export const chatInputSchema = (encrypted: boolean) =>
  z.object({ text: textSchema(encrypted, 10_000) });

/** The engine's wake for the coordinator: what happened, and its item. */
export const wakeInputSchema = (encrypted: boolean) =>
  z.object({
    type: z.literal("wake"),
    text: textSchema(encrypted, 4_000),
    item: FactoryIdSchema.nullable().default(null),
  });

/**
 * The owner's decision on a gate: a walkthrough is approved or sent back
 * with its comments; a mockup round ends with a pick or another round; a
 * decision gate ends with one of its options chosen.
 */
export const decisionInputSchema = (encrypted: boolean) =>
  z.object({
    decision: z.enum(["approve", "changes", "pick", "another-round", "choose"]),
    option: FactoryIdSchema.nullable().default(null),
    comment: textSchema(encrypted, 5_000).nullable().default(null),
  });

// ------------------------------------------------------------------- views

export interface FactoryComment {
  id: string;
  gate: string;
  round: number;
  part: string;
  width: "desktop" | "phone";
  seconds: number;
  text: string;
  at: string;
}

export interface FactoryDecision {
  gate: string;
  item: string;
  round: number;
  type: "video" | "mockup" | "decision";
  decision: "approve" | "changes" | "pick" | "another-round" | "choose";
  /** The picked mockup option, or the chosen decision option. */
  option: string | null;
  comment: string | null;
  comments: Array<Omit<FactoryComment, "id" | "gate" | "round" | "at">>;
  at: string;
  /** Until when the owner can take it back; null once the engine may have it. */
  undoUntil: string | null;
}

/**
 * One entry of the factory chat: the owner's message, the coordinator's
 * reply (its turn's last message, from the session relay), or the engine's
 * wake for the coordinator. `delivered` says where an owner's message or a
 * wake went: to the coordinator's live session, to the engine (which
 * launches or resumes the coordinator with it), or nowhere yet.
 */
export interface FactoryChatEntry {
  id: number;
  at: string;
  from: "owner" | "coordinator" | "engine";
  type: "message" | "reply" | "wake";
  /** Sealed in an encrypted factory. */
  text: string;
  item: string | null;
  /** The coordinator's session it came from, for a reply. */
  session: string | null;
  delivered: "session" | "engine" | null;
}

/** Something on the line that waits for the owner. */
export interface FactoryWaiting {
  item: string;
  /** The item's title (sealed in an encrypted factory). */
  title: string;
  /** The station it waits in. */
  station: string;
  reason: string;
  since: string;
  /** The gate it waits at, or null when it is blocked without one. */
  gate: string | null;
  gateType: "video" | "mockup" | "decision" | null;
  /**
   * A mockup gate's options this round, or a decision gate's options; and
   * the critic's pick's label.
   */
  options: number | null;
  pick: string | null;
  /** A decision gate's question (sealed in an encrypted factory). */
  question: string | null;
  /**
   * A session's tool call that waits for the owner's permission; its gate
   * fields are null. The tool's name stays plain.
   */
  approval: {
    session: string;
    role: string;
    tool: string;
    requestId: string;
  } | null;
  /** The coordinator's update that asks something of the owner (its id). */
  update?: string;
}

/** A factory as the home page and the service worker list it. */
export interface FactorySummary {
  id: string;
  title: string;
  kid: string | null;
  url: string;
  project: { id: string; key: string; name: string; color: string } | null;
  line: FactorySnapshot["line"] | null;
  /** The owner's last stop or run, which the engine may not have taken yet. */
  ownerLine: {
    state: "running" | "stopped";
    reason: string | null;
    at: string;
  } | null;
  /** The owner's last number at a time, which the engine may not have taken yet. */
  ownerParallel: { to: number; at: string } | null;
  /**
   * The owner's last number at a time for each of the project's factories
   * (by factory id), set with `{ to, factory }`; the engine may not have
   * taken them yet.
   */
  ownerParallels: Record<string, { to: number; at: string }>;
  /** The first stage in progress, in the owner's order. */
  current: { id: string; title: string; built: number; total: number } | null;
  /** `byStation` has every station, in floor order. */
  counts: { items: number; byStation: Record<string, number> };
  waiting: FactoryWaiting[];
  pushedAt: string | null;
  lastActivity: string;
  /**
   * The linked account whose workspace it is in, on the home page of
   * another of the person's accounts; absent for the signed-in one's own.
   */
  account?: string;
}

/** A factory whole: what its pages show. */
export interface FactoryView extends FactorySummary {
  /**
   * Counts the factory's changes: a page whose view is older than a
   * `{ type: "factory", version }` message refetches it.
   */
  version: number;
  state: FactorySnapshot | null;
  /** The stages' ids in the order the factory works them: the owner's first. */
  order: string[];
  owner: {
    ranking: { stages: string[]; at: string } | null;
    comments: FactoryComment[];
    decisions: FactoryDecision[];
    /** The owner's last Deploy (or Retry), which the engine may not have taken yet. */
    deploy?: { at: string } | null;
  };
  webhook: {
    configured: boolean;
    lastDelivery: string | null;
    lastEvent: string | null;
  };
  engine: { watching: boolean; seenAt: string | null };
  /** The factory's agent sessions, newest first (factorySessions.ts). */
  sessions: FactorySession[];
  /**
   * The factory chat: its entries, oldest first (the last CHAT_LIMITS.view),
   * and the coordinator's session now, whose words stream live on its
   * session socket while it works.
   */
  chat: {
    entries: FactoryChatEntry[];
    session: string | null;
    /**
     * The drafts and proposals the owner confirmed that the engine hasn't
     * filed or applied yet: a second press doesn't queue them again.
     */
    confirming: Array<{ kind: "draft" | "proposal"; id: string; at: string }>;
  };
  createdAt: string;
}

/** What `kim factory wait` hands the engine. */
export interface FactoryEvent {
  id: number;
  type: string;
  at: string;
  payload: Record<string, unknown>;
}
