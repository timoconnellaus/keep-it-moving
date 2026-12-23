/**
 * A project's design rules and its list of corrections, and the record that a
 * mockup was compared with every one of them.
 *
 * The rules are .kim/design-rules/rules.md (each "## <n>. <title>" is one) and
 * the corrections are .kim/design-rules/corrections/<id>.json, a file each so
 * two agents adding one at once don't collide. A comparison is one file per
 * mockup under .kim/compared, kept in git beside it, for the mockup as it
 * stood (by the hash of its file) and for each entry as it was worded (`of`):
 * an edited mockup is compared again, a new correction only needs its own
 * answer.
 *
 * The TV's server judges the same files (tv-screen, server/design.ts) with
 * the list `kim corrections --for-tv` prints: change the shapes in both.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { KIM_DIR } from "./designSync.js";
import { sha256 } from "./recordings.js";
import { normalizeRemote } from "./shared/remote.js";

export const DESIGN_RULES = "design-rules";
const RULES_PATH = `${KIM_DIR}/${DESIGN_RULES}/rules.md`;
const CORRECTIONS_DIR = `${KIM_DIR}/${DESIGN_RULES}/corrections`;

export const STATUSES = ["done", "open", "not checked"] as const;

export const CorrectionSchema = z.strictObject({
  /** The day it was given, with the time when it is known. */
  given: z.string().regex(/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/),
  /** The product it was about, or "every". It is compared with every product's mockups all the same. */
  product: z.string().min(1),
  /** What was wrong on the mockup. */
  wrong: z.string().min(1),
  /** What holds for every design from now on. */
  lesson: z.string().min(1),
  status: z.enum(STATUSES),
  /** What the status rests on: the mockup or code that was looked at, or what is missing. */
  where: z.string().min(1).optional(),
  /** Asked for once, then left out of a later design. */
  lostOnce: z.literal(true).optional(),
  /** What this took the place of. */
  replaces: z.string().min(1).optional(),
  /** Another check already covers it, so a comparison doesn't ask. */
  coveredBy: z.string().min(1).optional(),
});
export type Correction = z.infer<typeof CorrectionSchema>;

/** One thing a mockup is compared with. */
export interface Entry {
  key: string;
  ask: string;
  /** Which wording of it an answer is for. */
  of: string;
}
/** The list as it stands on the default branch, and what this checkout adds or changes. */
export interface DesignList {
  remote: string | null;
  readAt: string;
  main: Entry[];
  own: Entry[];
  /** The default branch couldn't be fetched: `main` is as it was last seen. */
  notFetched?: true;
}
export type Listed =
  | { list: null; error?: undefined }
  | {
      list: DesignList;
      corrections: Map<string, Correction>;
      error?: undefined;
    }
  | { list?: undefined; error: string };

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();
const versionOf = (text: string) =>
  sha256(Buffer.from(tidy(text))).slice(0, 12);

/** The numbered rules in rules.md. Any other heading (such as Taste) is for reading, and isn't asked about. */
export function parseRules(markdown: string): Entry[] {
  const rules = markdown.split(/^(?=## )/m).flatMap((section) => {
    const head = /^## (\d+)\. (.+)$/m.exec(section.split("\n")[0]!);
    return head
      ? [
          {
            key: `rule-${head[1]}`,
            ask: head[2]!.trim(),
            of: versionOf(section),
          },
        ]
      : [];
  });
  if (!rules.length)
    throw new Error('rules.md has no rules: each starts "## 1. <the rule>"');
  if (new Set(rules.map((rule) => rule.key)).size !== rules.length)
    throw new Error("rules.md uses a number twice");
  return rules;
}

interface Source {
  rules: Entry[];
  corrections: Map<string, Correction>;
}
type Files = Map<string, string>;

/** The files of .kim/design-rules, by their path in it, read into rules and corrections. */
function parse(files: Files): Source {
  const rules = files.get("rules.md");
  if (rules === undefined) throw new Error("rules.md is missing");
  const corrections = new Map<string, Correction>();
  for (const [path, text] of files) {
    const id = /^corrections\/([^/]+)\.json$/.exec(path)?.[1];
    if (!id) continue;
    let read;
    try {
      read = CorrectionSchema.safeParse(JSON.parse(text));
    } catch {
      throw new Error(`${path} isn't JSON`);
    }
    if (!read.success)
      throw new Error(
        `${path}: ${read.error.issues.map((issue) => `${issue.path.join(".") || "it"}: ${issue.message}`).join("; ")}`,
      );
    corrections.set(id, read.data);
  }
  return { rules: parseRules(rules), corrections };
}

const entriesOf = ({ rules, corrections }: Source): Entry[] => [
  ...rules,
  ...[...corrections]
    .filter(([, each]) => !each.coveredBy)
    .sort(([a, x], [b, y]) =>
      `${x.given} ${a}`.localeCompare(`${y.given} ${b}`),
    )
    .map(([id, each]) => ({
      key: id,
      ask: each.lesson,
      of: versionOf(each.lesson),
    })),
];

function git(cwd: string, args: string[], input?: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
    timeout: 10_000,
    maxBuffer: 1 << 26,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=5",
    },
  });
}
const maybe = (cwd: string, ...args: string[]): string | null => {
  try {
    return git(cwd, args).trim() || null;
  } catch {
    return null;
  }
};

/** origin's default branch as this checkout last saw it, such as origin/main. */
function defaultBranch(root: string): string | null {
  const head = maybe(
    root,
    "symbolic-ref",
    "--short",
    "refs/remotes/origin/HEAD",
  );
  return (
    [head, "origin/main", "origin/master"].find(
      (ref) =>
        ref && maybe(root, "rev-parse", "--verify", "-q", `${ref}^{commit}`),
    ) ?? null
  );
}

/** .kim/design-rules at a commit; empty when it has none. */
function filesAt(root: string, commit: string): Files {
  const folder = `${KIM_DIR}/${DESIGN_RULES}/`;
  const files: Files = new Map();
  const tree = git(root, ["ls-tree", "-r", "-z", commit, "--", folder]);
  for (const line of tree.split("\0")) {
    const at = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    if (at) files.set(at[2]!.slice(folder.length), at[1]!);
  }
  if (!files.size) return files;
  // All in one go: a git call a file would take seconds.
  const out = Buffer.from(
    git(root, ["cat-file", "--batch"], `${[...files.values()].join("\n")}\n`),
  );
  let at = 0;
  for (const path of files.keys()) {
    const end = out.indexOf("\n", at);
    const size = Number(out.subarray(at, end).toString().split(" ")[2]);
    if (!Number.isInteger(size)) throw new Error(`git couldn't read ${path}`);
    files.set(path, out.subarray(end + 1, end + 1 + size).toString("utf8"));
    at = end + 1 + size + 1;
  }
  return files;
}

/** .kim/design-rules as it is in the checkout, uncommitted edits and all. */
function filesHere(root: string): Files {
  const folder = join(root, KIM_DIR, DESIGN_RULES);
  const files: Files = new Map();
  if (!existsSync(folder)) return files;
  for (const path of readdirSync(folder, { recursive: true }) as string[])
    if (/\.(md|json)$/.test(path))
      files.set(
        path.split("\\").join("/"),
        readFileSync(join(folder, path), "utf8"),
      );
  return files;
}

/**
 * The rules and corrections a mockup in this checkout is compared with: the
 * default branch's as it is now, so a branch cut before a correction (or
 * before the list itself) still meets it, with what this checkout adds or
 * rewords on top. `list` is null for a project that has none.
 */
export function designList(root: string): Listed {
  try {
    let ref = defaultBranch(root);
    const here = filesHere(root);
    if (
      !here.size &&
      !(ref && git(root, ["ls-tree", ref, "--", `${KIM_DIR}/${DESIGN_RULES}`]))
    )
      return { list: null };
    const remote = maybe(root, "remote", "get-url", "origin");
    const fetched =
      !ref || !remote || fetch(root, ref.replace(/^origin\//, ""));
    ref = defaultBranch(root);
    const mainFiles: Files = ref ? filesAt(root, ref) : new Map();
    const main = mainFiles.size ? parse(mainFiles) : null;
    // What this checkout changed itself, not what it is merely behind on.
    const own = here.size ? parse(here) : null;
    const fork = ref && maybe(root, "merge-base", "HEAD", ref);
    const forkFiles: Files = fork ? filesAt(root, fork) : new Map();
    const base = forkFiles.size ? parse(forkFiles) : null;
    const was = new Map(
      (base ? entriesOf(base) : []).map((entry) => [entry.key, entry.of]),
    );
    const corrections = new Map(main?.corrections);
    for (const [id, each] of own?.corrections ?? [])
      if (JSON.stringify(each) !== JSON.stringify(base?.corrections.get(id)))
        corrections.set(id, each);
    return {
      list: {
        remote: remote && normalizeRemote(remote),
        readAt: new Date().toISOString(),
        main: main ? entriesOf(main) : [],
        own: own
          ? entriesOf(own).filter((entry) => was.get(entry.key) !== entry.of)
          : [],
        ...(fetched ? {} : { notFetched: true as const }),
      },
      corrections,
    };
  } catch (error) {
    return { error: (error as Error).message.split("\n")[0]! };
  }
}

function fetch(root: string, branch: string): boolean {
  try {
    git(root, ["fetch", "--quiet", "--no-tags", "origin", branch]);
    return true;
  } catch {
    return false;
  }
}

/** Every entry, once: this checkout's wording of one it changed, else the default branch's. */
export function entries(list: Pick<DesignList, "main" | "own">): Entry[] {
  const own = new Map(list.own.map((entry) => [entry.key, entry]));
  return [
    ...list.main.map((entry) => own.get(entry.key) ?? entry),
    ...list.own.filter(
      (entry) => !list.main.some((each) => each.key === entry.key),
    ),
  ];
}

export const ANSWERS = ["met", "not for this", "departs"] as const;
const AnswerSchema = z.object({
  is: z.enum(ANSWERS),
  /** How it is met, why it doesn't apply, or why it departs. */
  how: z.string().min(1),
  of: z.string(),
  at: z.string(),
});
const ComparedSchema = z.object({
  checks: z.array(
    z.object({
      /** sha256 of the mockup's file when it was compared. */
      hash: z.string(),
      at: z.string(),
      /** Not compared again: why this change touched nothing the list is about. */
      unchanged: z.string().min(1).optional(),
    }),
  ),
  answers: z.record(z.string(), AnswerSchema),
});
type Compared = z.infer<typeof ComparedSchema>;

/** mockups/gym/classes.html → compared/gym/classes.json, both under .kim. */
export const comparedPath = (mockup: string) =>
  `compared/${mockup.replace(/^mockups\//, "").replace(/\.html?$/i, "")}.json`;

function compared(root: string, mockup: string): Compared {
  const none = { checks: [], answers: {} };
  const file = join(root, KIM_DIR, comparedPath(mockup));
  if (!existsSync(file)) return none;
  try {
    return ComparedSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return none; // Not one that can be read counts as never compared.
  }
}

const hashOf = (root: string, mockup: string) =>
  sha256(readFileSync(join(root, KIM_DIR, mockup)));

export type ComparedState = "compared" | "never" | "changed" | "new entries";
export interface Standing {
  state: ComparedState;
  /** What still needs an answer. */
  missing: Entry[];
  answers: Compared["answers"];
  departs: { key: string; how: string }[];
}

/** Where a mockup's comparison stands against the whole list. */
export function comparedState(
  root: string,
  mockup: string,
  list: DesignList,
): Standing {
  const { checks, answers } = compared(root, mockup);
  const all = entries(list);
  const last = checks.at(-1);
  const current = last?.hash === hashOf(root, mockup);
  const missing = all.filter(
    (entry) => !current || answers[entry.key]?.of !== entry.of,
  );
  return {
    state: !last
      ? "never"
      : !current
        ? "changed"
        : missing.length
          ? "new entries"
          : "compared",
    missing,
    answers,
    departs: all.flatMap(({ key }) =>
      answers[key]?.is === "departs" ? [{ key, how: answers[key].how }] : [],
    ),
  };
}

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Why a set of answers isn't a comparison: too thin to show anyone looked. */
function thin(
  given: Map<string, { is: (typeof ANSWERS)[number]; how: string }>,
  all: Map<string, Entry>,
): string[] {
  const problems: string[] = [];
  const said = new Map<string, string[]>();
  for (const [key, { is, how }] of given) {
    const words = plain(how);
    if (words.split(" ").length < 5)
      problems.push(
        `${key}: "${how}" doesn't say ${is === "met" ? "how the mockup meets it: name what is on the screen" : is === "departs" ? "why it departs" : "why it doesn't apply to this mockup"}`,
      );
    else if (words === plain(all.get(key)!.ask))
      problems.push(`${key}: that is the entry itself, not an answer to it`);
    const same = `${is === "not for this" ? "" : "met "}${words}`;
    said.set(same, [...(said.get(same) ?? []), key]);
  }
  for (const [text, keys] of said)
    if (keys.length > (text.startsWith("met ") ? 1 : 5))
      problems.push(
        `${keys.join(", ")}: one answer given for all of them; look at each and say what is true of it`,
      );
  return problems;
}

const GivenSchema = z.record(
  z.string(),
  z
    .strictObject({
      met: z.string().optional(),
      "not for this": z.string().optional(),
      departs: z.string().optional(),
    })
    .refine((each) => Object.keys(each).length === 1, {
      message: 'one of "met", "not for this" or "departs"',
    }),
);

/**
 * Write down a comparison: an answer for everything still missing one, or
 * with `unchanged`, the answers carried over to the file as it is now.
 */
export function saveComparison(
  root: string,
  mockup: string,
  list: DesignList,
  given: unknown,
  unchanged?: string,
): Standing {
  const now = comparedState(root, mockup, list);
  if (unchanged && now.state === "never")
    throw new Error(
      "This mockup was never compared, so there is nothing to carry over: answer the list (--json)",
    );
  const all = new Map(entries(list).map((entry) => [entry.key, entry]));
  const read = GivenSchema.safeParse(given ?? {});
  if (!read.success)
    throw new Error(
      `Answers are {"<key>": {"met": "<how>"}, …}: ${read.error.issues.map((issue) => `${issue.path.join(".") || "it"}: ${issue.message}`).join("; ")}`,
    );
  const answers = new Map(
    Object.entries(read.data).map(([key, each]) => {
      const [is, how] = Object.entries(each)[0]!;
      return [key, { is: is as (typeof ANSWERS)[number], how: how!.trim() }];
    }),
  );
  const unknown = [...answers.keys()].filter((key) => !all.has(key));
  if (unknown.length) throw new Error(`Not on the list: ${unknown.join(", ")}`);
  const problems = thin(answers, all);
  if (problems.length)
    throw new Error(
      `Not written down: a comparison says what was found for each entry.\n${problems.join("\n")}`,
    );
  const before = compared(root, mockup);
  // An edited mockup is looked at afresh; the same one keeps the answers it has.
  const keep =
    unchanged || now.state === "new entries" || now.state === "compared";
  const left = now.missing.filter(
    (entry) =>
      !answers.has(entry.key) &&
      !(keep && before.answers[entry.key]?.of === entry.of),
  );
  if (left.length && !unchanged)
    throw new Error(
      `Not written down: ${left.length} still ${left.length === 1 ? "needs" : "need"} an answer: ${left.map((entry) => entry.key).join(", ")}`,
    );
  const at = new Date().toISOString();
  const record: Compared = {
    checks: [
      ...before.checks,
      { hash: hashOf(root, mockup), at, ...(unchanged ? { unchanged } : {}) },
    ],
    // In the list's order, without answers to what has left it.
    answers: Object.fromEntries(
      [...all.values()].flatMap((entry) => {
        const answer = answers.get(entry.key);
        const kept = keep ? before.answers[entry.key] : undefined;
        return answer
          ? [[entry.key, { ...answer, of: entry.of, at }]]
          : kept
            ? [[entry.key, kept]]
            : [];
      }),
    ),
  };
  const file = join(root, KIM_DIR, comparedPath(mockup));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  return comparedState(root, mockup, list);
}

/** What holds a mockup back, and how to clear it; null when nothing does. */
export function comparisonRefusal(root: string, mockup: string): string | null {
  const page = `${KIM_DIR}/${mockup}`;
  const { list, error } = designList(root);
  if (error !== undefined)
    return [
      `${page} is held back: this project has a list of design rules and corrections, and it can't be read (${error}).`,
      `Fix ${KIM_DIR}/${DESIGN_RULES}, then:`,
      `  kim compare ${page}`,
    ].join("\n");
  if (!list) return null;
  const { state, missing } = comparedState(root, mockup, list);
  if (state === "compared") return null;
  const count = `${missing.length} ${missing.length === 1 ? "entry" : "entries"}`;
  return [
    state === "never"
      ? `${page} is held back: it hasn't been compared with this project's design rules and corrections (${count}).`
      : state === "changed"
        ? `${page} is held back: it changed since it was compared with this project's design rules and corrections.`
        : `${page} is held back: ${count} ${missing.length === 1 ? "was" : "were"} added to this project's design rules and corrections since it was compared.`,
    "See what needs an answer, and how to give it:",
    `  kim compare ${page}`,
    ...(state === "changed"
      ? [
          "If this change touched nothing the list is about, say so instead; it is written down:",
          `  kim compare ${page} --unchanged "<why>"`,
        ]
      : []),
  ].join("\n");
}

/** Add a correction to this checkout's list. Returns its id. */
export function addCorrection(root: string, given: Correction): string {
  if (!existsSync(join(root, RULES_PATH)))
    throw new Error(
      `This checkout has no ${RULES_PATH}. If the default branch has one, merge or rebase onto it first; otherwise write the project's rules there`,
    );
  const correction = CorrectionSchema.parse(given);
  const base = `${correction.given.slice(0, 10)}-${plain(correction.lesson).split(" ").slice(0, 6).join("-")}`;
  let id = base;
  for (let n = 2; existsSync(join(root, CORRECTIONS_DIR, `${id}.json`)); n++)
    id = `${base}-${n}`;
  writeCorrection(root, id, correction);
  return id;
}

export function setCorrection(
  root: string,
  id: string,
  change: Partial<Correction>,
): Correction {
  const file = join(root, CORRECTIONS_DIR, `${id}.json`);
  if (!/^[\w-]+$/.test(id) || !existsSync(file))
    throw new Error(
      `No correction ${id} in this checkout: \`kim corrections\` lists them (one on the default branch only needs merging in first)`,
    );
  const correction = CorrectionSchema.parse({
    ...JSON.parse(readFileSync(file, "utf8")),
    ...change,
  });
  writeCorrection(root, id, correction);
  return correction;
}

function writeCorrection(root: string, id: string, correction: Correction) {
  mkdirSync(join(root, CORRECTIONS_DIR), { recursive: true });
  writeFileSync(
    join(root, CORRECTIONS_DIR, `${id}.json`),
    `${JSON.stringify(correction, null, 2)}\n`,
  );
}
