/**
 * Every field of the factory snapshot and gate, filled and sealed.
 *
 * PLAIN_KEYS and the sealed schemas (src/shared/factory.ts) agree only by
 * hand: a field whose key isn't plain is sealed before a push, so its
 * sealed schema must take sealed text. These fixtures fill every field the
 * schemas have (`unfilledPaths` checks they do), and `sealedRefusals` seals
 * them as a push does and names each path the sealed schema refuses. A new
 * field fails the check until the fixture fills it, and then fails the
 * sealed parse if the two disagree (issue #247).
 */
import type { z } from "zod";
import { mapText } from "../../src/shared/factory.js";
import { seal, type InterviewKey } from "../../src/shared/crypto.js";

const AT = "2026-05-01T10:00:00.000Z";
const LATER = "2026-05-01T11:30:00.000+01:00";
const BLOB = "a".repeat(32);

const session = {
  title: "Builder session",
  agent: "Claude",
  duration: "12 min",
  url: "https://example.com/sessions/1",
};
const link = {
  label: "The walkthrough",
  url: "https://example.com/pull/7",
  gate: "g1",
};

/** A factory gate with every field filled: a decision, a video and a mockup. */
export const MAXIMAL_GATE = {
  id: "g1",
  item: "i1",
  type: "decision",
  title: "Choose how the item carries on",
  status: "closed",
  openedAt: AT,
  closedAt: LATER,
  round: 2,
  summary: "The verifier bounced it twice on the same finding.",
  by: session,
  video: {
    parts: [
      {
        id: "p1",
        title: "Sign in",
        seconds: 42.5,
        scenes: [{ at: 3, text: "The owner opens the page" }],
        videos: [
          {
            width: "desktop",
            px: 1280,
            blob: BLOB,
            contentType: "video/webm",
            seconds: 42.5,
          },
        ],
      },
    ],
  },
  mockup: {
    maxRounds: 4,
    rounds: [
      {
        round: 1,
        request: "Make the list denser",
        options: [
          {
            id: "o1",
            label: "A",
            title: "A dense list",
            blob: BLOB,
            contentType: "text/html",
            overall: 4.5,
            scores: [{ criterion: "Clarity", score: 4 }],
            strongest: "Reads at a glance",
            weakest: "Small targets",
          },
        ],
        pick: "o1",
      },
    ],
  },
  decision: {
    question: "Send it back or carry on?",
    context: "The finding repeats: **the list overflows** at 390 wide.",
    options: [
      {
        id: "back",
        label: "Send back",
        detail: "The builder fixes the overflow",
        primary: true,
        needsComment: true,
      },
      { id: "on", label: "Carry on", detail: null },
    ],
  },
};

/** A factory snapshot with every field filled, every union member present. */
export const MAXIMAL_SNAPSHOT = {
  factories: [
    {
      // Ids as long as real ones: a sealed id would overflow an id's 64.
      id: "screens-and-walkthroughs",
      name: "Main line",
      stations: ["build", "walkthrough-recording"],
      parallel: 2,
      working: 1,
    },
  ],
  stations: [
    { id: "build", label: "Build", terminal: false },
    { id: "done", label: "Done", terminal: true },
  ],
  line: {
    state: "stopped",
    reason: "The owner stopped it",
    since: AT,
    parallel: 3,
    parallelSince: AT,
    working: 2,
  },
  machine: {
    pools: [{ name: "browser", size: 2, running: 1, waiting: 3 }],
    sessions: { busy: 4, max: 6 },
  },
  measures: {
    window: "Last 7 days",
    list: [
      {
        id: "lead",
        label: "Lead time",
        value: "2.5 days",
        detail: "From issue to merge",
      },
    ],
  },
  changes: [
    {
      n: 1,
      at: AT,
      kind: "parallel",
      text: "parallel 3 → 5",
      verdict: "Held up: more items moved",
    },
  ],
  items: [
    {
      id: "i1",
      title: "The list shows every item",
      kind: "change",
      station: "build",
      factory: "screens-and-walkthroughs",
      activity: "Walkthrough recorded in 3 parts",
      updatedAt: AT,
      startedAt: AT,
      finishedAt: LATER,
      tokens: 120_000,
      kinds: {
        input: 1_000,
        cacheWrite: 2_000,
        cacheRead: 100_000,
        output: 17_000,
      },
      retro: {
        cause: "The browser pool was full",
        issue: 12,
        fix: "Give the browser pool more slots",
        action: { kind: "slots", pool: "browser", to: 3 },
        applied: { at: AT, change: 4 },
        troubles: ["1 CI fix", "2 verify returns"],
        url: "https://github.com/me/app/issues/12",
        followed: {
          state: "off",
          station: "build",
          reason: "Issue 12 has 0 examples",
        },
      },
      waiting: {
        reason: "Waits on the factory fix",
        since: AT,
        gate: "g1",
        class: "factory",
        repeat: true,
        prevent: "A test of the sealed schema",
        issues: [247],
        behind: ["i2 waits on the same fix"],
      },
      source: "issue #7",
      stage: "s1",
      pr: { number: 7, url: "https://example.com/pull/7", state: "open" },
      counts: { bounces: 1, ciFixes: 2, changesAsked: 3 },
      tags: ["screens"],
      history: [
        {
          at: AT,
          type: "verify-fail",
          title: "Verify failed",
          station: "verify",
          summary: "The list overflows at 390 wide.",
          detail: "## Finding\nThe list overflows.",
          actor: "agent",
          outcome: "fail",
          tag: "bounce",
          sessions: [session],
          links: [link],
        },
      ],
      links: [link],
      summary: [
        { label: "Tests", value: "12 passed", detail: "In 40 seconds" },
      ],
    },
    {
      id: "i2",
      title: "A retro that filed an issue",
      kind: "bug",
      station: "done",
      updatedAt: AT,
      retro: {
        cause: "A flaky test",
        action: { kind: "issue", number: 13 },
      },
    },
  ],
  stages: [
    {
      id: "s1",
      title: "Sign in",
      state: "in-progress",
      finishedAt: AT,
      summary: "People **sign in** with Google.",
      spec: { blob: BLOB, contentType: "text/markdown" },
      url: "https://example.com/specs/s1.md",
      steps: [
        {
          id: "s1.1",
          title: "The sign-in page",
          state: "building",
          note: "Waits on the mockup",
          item: "i1",
        },
      ],
      notes: [
        {
          label: "Risk",
          title: "Google's review",
          detail: "It may take a week",
        },
      ],
    },
  ],
  backlog: [
    {
      issue: 61,
      title: "Backlog rows wrap their long titles",
      kind: "bug",
      screens: true,
      mockupAgreed: true,
      waits: "waits on #70",
      url: "https://example.com/issues/61",
      stage: "s1",
      // Long, as real ids are: sealed, it could never pass for an id.
      step: "sign-in.the-google-button",
    },
  ],
  waiting: [
    {
      issue: 70,
      item: "i1",
      title: "A blocked issue",
      blockedBy: [61],
      cycle: true,
    },
  ],
  gates: [MAXIMAL_GATE],
  chat: {
    drafts: [
      {
        id: "d1",
        title: "Show the queue on a phone",
        kind: "change",
        size: "small",
        screens: true,
        waits: [61],
        examples: ["1. Given a queue, when I open it, then I see it."],
        mockups: [{ name: "a-list.html", agreed: true }],
        state: "drafting",
        issue: 80,
        at: AT,
        updatedAt: AT,
      },
    ],
    proposals: [
      {
        id: "p1",
        item: "i1",
        field: "title",
        to: "A better title",
        detail: "The old one named the wrong screen",
        state: "proposed",
        at: AT,
      },
    ],
    updates: [
      {
        id: "u1",
        at: AT,
        text: "Resolved i1's spec hold",
        item: "i1",
        needsOwner: true,
        settled: false,
      },
    ],
  },
  deploy: {
    waiting: ["i1"],
    running: true,
    last: { at: AT, ok: true, sha: "abc1234" },
  },
};

/* ------------------------------------------------------------ the walk */

type Node = z.core.$ZodType;
// The parts of a Zod node's definition the walk reads.
interface Def {
  type: string;
  innerType?: Node;
  element?: Node;
  shape?: Record<string, Node>;
  options?: Node[];
  valueType?: Node;
}
const defOf = (schema: Node) => (schema as { _zod: { def: Def } })._zod.def;

const LEAVES = new Set(["string", "number", "boolean", "enum", "literal"]);

const join = (path: string, key: string) => (path ? `${path}.${key}` : key);

/**
 * Every path of `schema` the fixture leaves unfilled: a field left out, a
 * nullable field only ever null, an empty array or record, and a union
 * member no value matches (`<path>|<n>`). `[]` when it fills everything.
 * Entries of an array are walked together: a field is filled when any
 * entry fills it. A schema type the walk doesn't know throws, naming it.
 */
export function unfilledPaths(schema: Node, fixture: unknown): string[] {
  const out: string[] = [];
  walk(schema, [fixture], "", out, true);
  return out;
}

function walk(
  schema: Node,
  given: unknown[],
  path: string,
  out: string[],
  report: boolean,
): void {
  const def = defOf(schema);
  const values = given.filter((value) => value !== undefined);
  // Below an unfilled path the walk goes on, only to check every type.
  if (report && values.length === 0) {
    out.push(path);
    report = false;
  }
  switch (def.type) {
    case "optional":
    case "default":
      return walk(def.innerType!, values, path, out, report);
    case "nullable": {
      const present = values.filter((value) => value !== null);
      if (report && present.length === 0) {
        out.push(path);
        report = false;
      }
      return walk(def.innerType!, present, path, out, report);
    }
    case "object":
      for (const [key, child] of Object.entries(def.shape!))
        walk(
          child,
          values.map((value) => (value as Record<string, unknown>)?.[key]),
          join(path, key),
          out,
          report,
        );
      return;
    case "array": {
      const entries = values.flatMap((value) =>
        Array.isArray(value) ? value : [],
      );
      if (report && entries.length === 0) {
        out.push(path);
        report = false;
      }
      return walk(def.element!, entries, `${path}[]`, out, report);
    }
    case "record": {
      const entries = values.flatMap((value) =>
        value && typeof value === "object" ? Object.values(value) : [],
      );
      if (report && entries.length === 0) {
        out.push(path);
        report = false;
      }
      return walk(def.valueType!, entries, `${path}{}`, out, report);
    }
    case "union": {
      const options = def.options!;
      // Each value goes to the first member that takes it, as Zod's union does.
      const matched = options.map(() => [] as unknown[]);
      for (const value of values) {
        const at = options.findIndex(
          (option) => (option as z.ZodType).safeParse(value).success,
        );
        if (at >= 0) matched[at].push(value);
      }
      options.forEach((option, n) => {
        const found = matched[n].length > 0;
        if (report && !found) out.push(`${path}|${n}`);
        // An unmatched member is walked silently, already named above.
        walk(
          option,
          found ? matched[n] : [undefined],
          path,
          out,
          report && found,
        );
      });
      return;
    }
    default:
      if (LEAVES.has(def.type)) return;
      throw new Error(
        `The sealed-fields walk doesn't know the schema type ${def.type}, at ${path || "the root"}`,
      );
  }
}

/* ------------------------------------------------------------ sealing */

/** A value sealed as a push seals it (src/sealedApi.ts): text outside PLAIN_KEYS. */
export function sealFixture<T>(value: T, key: InterviewKey): Promise<T> {
  return mapText(value, (text) => seal(key, text));
}

/**
 * Seals the fixture as a push does and parses it with the (sealed) schema:
 * each refused path, Zod's issue path joined by `.`; `[]` when it parses.
 */
export async function sealedRefusals(
  schema: Node,
  fixture: unknown,
  key: InterviewKey,
): Promise<string[]> {
  const sealed = await sealFixture(fixture, key);
  const result = (schema as z.ZodType).safeParse(sealed);
  if (result.success) return [];
  return [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
}
