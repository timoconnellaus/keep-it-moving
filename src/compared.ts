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
  | { list: null; notFetched?: true; error?: undefined }
  | {
      list: DesignList;
      corrections: Map<string, Correction>;
      /** Each rule in full, by its key. */
      rules: Map<string, string>;
      notFetched?: undefined;
      error?: undefined;
    }
  | { list?: undefined; notFetched?: undefined; error: string };

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();
const versionOf = (text: string) =>
  sha256(Buffer.from(tidy(text))).slice(0, 12);

/** The numbered rules in rules.md, each in full. Any other heading (such as Taste) is for reading, and isn't asked about. */
export function parseRules(markdown: string): (Entry & { text: string })[] {
  if (/^(<{7}|>{7}) /m.test(markdown))
    throw new Error("rules.md has a merge conflict in it");
  const rules = markdown.split(/^(?=## )/m).flatMap((section) => {
    const title = section.split("\n")[0]!;
    const head = /^## (\d+)\. (.+)$/.exec(title);
    if (!head && /^## \d/.test(title))
      throw new Error(`rules.md: "${title}" needs a dot after its number`);
    return head
      ? [
          {
            key: `rule-${head[1]}`,
            ask: head[2]!.trim(),
            of: versionOf(section),
            text: section.trim(),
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
  rules: ReturnType<typeof parseRules>;
  corrections: Map<string, Correction>;
}
type Files = Map<string, string>;

const correctionId = (path: string) =>
  /^corrections\/([^/]+)\.json$/.exec(path)?.[1];

const issuesOf = (error: z.ZodError) =>
  error.issues
    .map((issue) => `${issue.path.join(".") || "it"}: ${issue.message}`)
    .join("; ");

function parseCorrection(path: string, text: string): Correction {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${path} isn't JSON`);
  }
  const read = CorrectionSchema.safeParse(json);
  if (!read.success) throw new Error(`${path}: ${issuesOf(read.error)}`);
  return read.data;
}

/** The files of .kim/design-rules, by their path in it, read into rules and corrections. `at` says whose they are. */
function parse(files: Files, at: string): Source {
  try {
    const rules = files.get("rules.md");
    if (rules === undefined) throw new Error("rules.md is missing");
    const corrections = new Map<string, Correction>();
    for (const [path, text] of files) {
      const id = correctionId(path);
      if (id) corrections.set(id, parseCorrection(path, text));
    }
    return { rules: parseRules(rules), corrections };
  } catch (error) {
    throw new Error(`${at}: ${(error as Error).message}`);
  }
}

const entriesOf = ({ rules, corrections }: Source): Entry[] => [
  ...rules.map(({ key, ask, of }) => ({ key, ask, of })),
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

const FOLDER = `${KIM_DIR}/${DESIGN_RULES}/`;

/** Blobs' contents, in the order given. All in one go: a git call each would take seconds. */
function blobs(root: string, ids: string[]): string[] {
  if (!ids.length) return [];
  const out = Buffer.from(
    git(root, ["cat-file", "--batch"], `${ids.join("\n")}\n`),
  );
  let at = 0;
  return ids.map((id) => {
    const end = out.indexOf("\n", at);
    const size = Number(out.subarray(at, end).toString().split(" ")[2]);
    if (!Number.isInteger(size)) throw new Error(`git couldn't read ${id}`);
    at = end + 1 + size + 1;
    return out.subarray(end + 1, end + 1 + size).toString("utf8");
  });
}

/** .kim/design-rules at a commit; empty when it has none. */
function filesAt(root: string, commit: string): Files {
  const tree = git(root, ["ls-tree", "-r", "-z", commit, "--", FOLDER]);
  const found = tree.split("\0").flatMap((line) => {
    const at = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    return at ? [{ id: at[1]!, path: at[2]!.slice(FOLDER.length) }] : [];
  });
  const texts = blobs(
    root,
    found.map(({ id }) => id),
  );
  return new Map(found.map(({ path }, n) => [path, texts[n]!]));
}

/**
 * Everything the default branch has ever said: each correction as it stood,
 * and each wording of each rule. What a checkout has beyond this is its own;
 * the rest it is only behind on, however it got there (a merge, a squash, a
 * cherry-pick).
 */
function everOn(root: string, ref: string) {
  const log = git(root, [
    "log",
    "-m",
    "--raw",
    "-z",
    "--no-abbrev",
    "--no-renames",
    "--format=",
    ref,
    "--",
    FOLDER,
  ]);
  const seen = new Map<string, { id: string; path: string }>();
  for (const [, id, path] of log.matchAll(
    /:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) \w+\0([^\0]+)\0/g,
  ))
    if (!/^0+$/.test(id!))
      seen.set(`${id} ${path}`, {
        id: id!,
        path: path!.slice(FOLDER.length),
      });
  const versions = [...seen.values()];
  const texts = blobs(
    root,
    versions.map(({ id }) => id),
  );
  const said = new Set<string>();
  versions.forEach(({ path }, n) => {
    // One that couldn't be read then says nothing now.
    try {
      const id = correctionId(path);
      if (id) {
        const correction = parseCorrection(path, texts[n]!);
        said.add(`${id} ${versionOf(correction.lesson)}`);
        said.add(`${id} ${JSON.stringify(correction)}`);
      } else if (path === "rules.md")
        for (const rule of parseRules(texts[n]!))
          said.add(`${rule.key} ${rule.of}`);
    } catch {
      /* as above */
    }
  });
  return said;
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
 * Bring origin's default branch up to date here. Asked of origin itself: a
 * checkout can be behind it, not have it (one branch cloned), or remember an
 * old name for it. `fresh` is false when origin couldn't be asked.
 */
function latestDefault(root: string): { ref: string | null; fresh: boolean } {
  if (!maybe(root, "remote", "get-url", "origin"))
    return { ref: defaultBranch(root), fresh: true };
  try {
    const told = git(root, ["ls-remote", "--symref", "origin", "HEAD"]);
    const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(told)?.[1];
    const commit = /^([0-9a-f]{40,})\tHEAD$/m.exec(told)?.[1];
    if (!branch || !commit) return { ref: defaultBranch(root), fresh: true };
    const ref = `origin/${branch}`;
    const full = `refs/remotes/${ref}`;
    if (maybe(root, "rev-parse", "--verify", "-q", full) !== commit)
      git(root, [
        "fetch",
        "--quiet",
        "--no-tags",
        "origin",
        `+refs/heads/${branch}:${full}`,
      ]);
    return { ref, fresh: true };
  } catch {
    return { ref: defaultBranch(root), fresh: false };
  }
}

/**
 * The rules and corrections a mockup in this checkout is compared with: the
 * default branch's as it is now, so a branch cut before a correction (or
 * before the list itself) still meets it, with what this checkout adds or
 * rewords on top. `list` is null for a project that has none.
 */
export function designList(root: string): Listed {
  try {
    const { ref, fresh } = latestDefault(root);
    const here = filesHere(root);
    const mainFiles: Files = ref ? filesAt(root, ref) : new Map();
    const notFetched = fresh ? {} : { notFetched: true as const };
    if (!here.size && !mainFiles.size) return { list: null, ...notFetched };
    const main = mainFiles.size
      ? parse(mainFiles, `on ${ref}`)
      : { rules: [], corrections: new Map<string, Correction>() };
    const own = here.size
      ? parse(here, "in this checkout")
      : { rules: [], corrections: new Map<string, Correction>() };
    const said = ref && here.size ? everOn(root, ref) : new Set<string>();
    const mains = entriesOf(main);
    // A shallow clone can't tell its own wording from an old one: the default branch's stands.
    const shallow =
      maybe(root, "rev-parse", "--is-shallow-repository") === "true";
    const onMain = new Set(mains.map((entry) => entry.key));
    const isOwn = ({ key, of }: Entry) =>
      !said.has(`${key} ${of}`) && !(shallow && onMain.has(key));
    const owns = entriesOf(own).filter(isOwn);
    // Nothing left to ask: the list was taken off the default branch.
    if (!mains.length && !owns.length) return { list: null, ...notFetched };
    const remote = maybe(root, "remote", "get-url", "origin");
    return {
      list: {
        remote: remote && normalizeRemote(remote),
        readAt: new Date().toISOString(),
        main: mains,
        own: owns,
        ...notFetched,
      },
      // As they read now, a change of status here included.
      corrections: new Map([
        ...main.corrections,
        ...[...own.corrections].filter(
          ([id, each]) =>
            isOwn({ key: id, ask: "", of: versionOf(each.lesson) }) ||
            (each.lesson === main.corrections.get(id)?.lesson &&
              !said.has(`${id} ${JSON.stringify(each)}`)),
        ),
      ]),
      rules: new Map(
        [...main.rules, ...own.rules.filter(isOwn)].map(({ key, text }) => [
          key,
          text,
        ]),
      ),
    };
  } catch (error) {
    return { error: (error as Error).message.split("\n")[0]! };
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

/** An answer without what only names or repeats the entry it is for: "Yes, meets rule 3" says as much as "yes, meets it". */
const said = ({ key, ask }: Entry, how: string) => {
  const number = /^rule-(\d+)$/.exec(key)?.[1];
  let words = ` ${plain(how)} `;
  for (const name of [
    plain(ask),
    plain(key),
    ...(number ? ["rule", number] : []),
  ])
    words = words.replaceAll(` ${name} `, " ");
  return plain(words);
};
const NOT_A_REASON =
  /^(it |this |the )?(mockup |page |screen |one |entry )?(does not|doesn t|do not|is not|isn t|not) (apply|applicable|relevant|for)( (to|for|on|in|at|here|this|the|mockup|page|screen|one|all))*$/;

/** Why a set of answers isn't a comparison: too thin to show anyone looked. `kept` are ones given before. */
function thin(
  given: Map<string, { is: (typeof ANSWERS)[number]; how: string }>,
  all: Map<string, Entry>,
  kept: Compared["answers"],
): string[] {
  const problems: string[] = [];
  const same = new Map<string, string[]>();
  const count = (key: string, is: string, words: string) => {
    const text = `${is === "not for this" ? "" : "met "}${words}`;
    same.set(text, [...(same.get(text) ?? []), key]);
  };
  for (const [key, { is, how }] of given) {
    const words = said(all.get(key)!, how);
    if (plain(how) === plain(all.get(key)!.ask))
      problems.push(`${key}: that is the entry itself, not an answer to it`);
    else if (
      plain(how).split(" ").length < 5 ||
      words.split(" ").length < 3 ||
      (is === "not for this" && NOT_A_REASON.test(words))
    )
      problems.push(
        `${key}: "${how}" doesn't say ${is === "met" ? "how the mockup meets it: name what is on the screen" : is === "departs" ? "why it departs" : "why it doesn't apply to this mockup"}`,
      );
    count(key, is, words);
  }
  for (const [key, { is, how }] of Object.entries(kept))
    if (!given.has(key) && all.has(key))
      count(key, is, said(all.get(key)!, how));
  for (const [text, keys] of same) {
    // One reason can hold for a few entries ("it has no form"), never for most of a list.
    const most = text.startsWith("met ")
      ? 1
      : Math.max(1, Math.min(5, Math.floor(all.size / 3)));
    if (keys.length > most && keys.some((key) => given.has(key)))
      problems.push(
        `${keys.join(", ")}: one answer given for all of them; look at each and say what is true of it`,
      );
  }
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
      `Answers are {"<key>": {"met": "<how>"}, …}: ${issuesOf(read.error)}`,
    );
  const answers = new Map(
    Object.entries(read.data).map(([key, each]) => {
      const [is, how] = Object.entries(each)[0]!;
      return [key, { is: is as (typeof ANSWERS)[number], how: how!.trim() }];
    }),
  );
  const unknown = [...answers.keys()].filter((key) => !all.has(key));
  if (unknown.length) throw new Error(`Not on the list: ${unknown.join(", ")}`);
  const before = compared(root, mockup);
  // An edited mockup is looked at afresh; the same one keeps the answers it has.
  const keep =
    unchanged || now.state === "new entries" || now.state === "compared";
  const problems = thin(answers, all, keep ? before.answers : {});
  if (problems.length)
    throw new Error(
      `Not written down: a comparison says what was found for each entry.\n${problems.join("\n")}`,
    );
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
  const { list, error, notFetched } = designList(root);
  if (notFetched)
    process.stderr.write(
      "The default branch couldn't be fetched: a list of design rules added there since isn't checked.\n",
    );
  if (error !== undefined)
    return [
      `${page} is held back: this project has a list of design rules and corrections, and it can't be read (${error}).`,
      `Fix that copy of ${KIM_DIR}/${DESIGN_RULES}, then:`,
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
  if (!/^[^./\\][^/\\]*$/.test(id) || !existsSync(file))
    throw new Error(
      `No correction ${id} in this checkout: \`kim corrections\` lists them (one on the default branch only needs merging in first)`,
    );
  const read = CorrectionSchema.safeParse({
    ...JSON.parse(readFileSync(file, "utf8")),
    ...change,
  });
  if (!read.success) throw new Error(issuesOf(read.error));
  const correction = read.data;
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
