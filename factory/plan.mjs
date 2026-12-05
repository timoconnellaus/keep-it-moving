// Which stage the factory works on, from the owner's ranking and the stage specs (pure; the
// project's config reads its stages, `stages.read`). Two rules the owner agreed on 2026-12-03:
//
// - A stage once started is finished before the next is started: started stages go first, in
//   the owner's order, then the rest of the ranking.
// - A step another stage waits on is pulled forward: when a not-built step of a stage needs a
//   step of another stage (directly, or through a not-built step in between), that step takes
//   the rank of the best-ranked stage waiting on it.
//
// A whole-stage need ("the trades product (stage 89)") pulls every step of that stage. A step
// that waits on something outside the specs (the owner's agreement, a client) is blocked, and so
// is every step that needs it: nothing is pulled for a blocked step.

import { issueOrder } from "./blockers.mjs";

const key = (stage, step) => `${stage}.${step}`;

// The ranking with started stages first. `started` is a set of stage numbers.
export function effectiveRanking(ranking, started) {
  const first = ranking.filter((s) => started.has(s));
  return [...first, ...ranking.filter((s) => !started.has(s))];
}

// { "<stage>.<step>": <stage it is pulled for> } for each step needed by a better-ranked stage.
// `waiting` lists the issues that wait on steps (issue #48), as { for: "#720", needs }: a step
// one waits on is pulled for it ("#720") before any stage, as issues go before stage steps.
export function pulls(stages, ranking, waiting = []) {
  const byStage = new Map(stages.map((s) => [s.stage, s]));
  const pos = (stage) =>
    ranking.includes(stage) ? ranking.indexOf(stage) : Infinity;
  const unbuilt = (stage, step) => {
    const st = byStage
      .get(stage)
      ?.steps.find((x) => String(x.id) === String(step));
    return st && !["built", "superseded"].includes(st.state);
  };
  // The steps a need stands for: one step, or every unbuilt step of a whole stage.
  const targets = (need) => {
    if (need.stage === undefined) {
      const m = /stage (\d+)/i.exec(need.raw ?? "");
      if (!m) return [];
      const s = byStage.get(Number(m[1]));
      return s
        ? s.steps
            .filter((x) => unbuilt(s.stage, x.id))
            .map((x) => [s.stage, x.id])
        : [];
    }
    return need.step === undefined ? [] : [[need.stage, need.step]];
  };
  const stepOf = (stage, step) =>
    byStage.get(stage)?.steps.find((x) => String(x.id) === String(step));
  const memo = new Map();
  const blocked = (stage, step, path = new Set()) => {
    const k = key(stage, step);
    if (memo.has(k)) return memo.get(k);
    if (path.has(k)) return false;
    path.add(k);
    const st = stepOf(stage, step);
    const b =
      !!st &&
      unbuilt(stage, step) &&
      (st.needs ?? []).some((n) =>
        n.stage === undefined && !/stage \d+/i.test(n.raw ?? "")
          ? true
          : targets(n).some(
              ([s2, x2]) => unbuilt(s2, x2) && blocked(s2, x2, path),
            ),
      );
    memo.set(k, b);
    return b;
  };
  const out = {};
  // Walks the steps `steps` need (and what those need), pulling each for `forWhom` when `pull`
  // says so.
  const walker = (forWhom, pull) => {
    const seen = new Set();
    const walk = (steps) => {
      for (const st of steps) {
        for (const need of st.needs ?? []) {
          for (const [ns, nst] of targets(need)) {
            const k = key(ns, nst);
            if (seen.has(k) || !unbuilt(ns, nst) || blocked(ns, nst)) continue;
            seen.add(k);
            if (pull(ns) && !(k in out)) out[k] = forWhom;
            const next = byStage
              .get(ns)
              ?.steps.find((x) => String(x.id) === String(nst));
            if (next) walk([next]);
          }
        }
      }
    };
    return walk;
  };
  for (const w of waiting) walker(w.for, () => true)([{ needs: w.needs }]);
  for (const stage of ranking) {
    const s = byStage.get(stage);
    if (!s) continue;
    walker(
      stage,
      (ns) => ns !== stage && pos(ns) > pos(stage),
    )(s.steps.filter((x) => unbuilt(stage, x.id) && !blocked(stage, x.id)));
  }
  return out;
}

// Whether a step's words say it builds or changes a screen: those wait until the factory has
// proved screens on small fixes (the owner's choice, 2026-12-03). A project may name its own
// words (its config's `screens.words`).
export const SCREEN_WORDS =
  /\b(screens?|blocks?|page|mockups?|layout|ui|card|sheet|form|picker|dashboard)\b/i;
export function looksLikeScreens(text, words = SCREEN_WORDS) {
  return words.test(text ?? "");
}

// What a `factory` issue needs built first (issue #48): a line in its body that starts with
// `Needs:` (or `Depends on`, the wording an issue split from a step tends to use), naming steps
// in the specs' grammar: `Needs: stage 89 step 5, stage 78 step 2`, `steps 5 and 6`, `89.5`,
// `step 5 of stage 89`, or a whole stage (`stage 89`: every step of it not yet built). A `Needs:`
// with nothing after it reads the list on the lines below it (`- stage 89 step 5`). Only a line
// that starts with it counts, so prose that quotes the grammar mid-sentence doesn't.
// Each need is in a stage step's shape: { stage, step, raw }; a whole stage is { raw: "stage 89" }
// (as in the specs), and a line that names a stage or step but can't be read is
// { raw: <the line>, unreadable: true }, so the issue is held rather than fed at once.
const NEEDS_LINE =
  /^[\s>*_-]*(?:\d+\.\s+)?[*_]*\s*(?:needs|depends on)\b[*_]*\s*:?[*_]*\s*(.*)$/i;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const NAMES_A_STEP = /\bstages?\b|\bsteps?\b|\b\d+\.\d+\b/i;
const NEED_TOKENS =
  /\bstage\s+(\d+)|\bsteps?\s+(\d+)\b|\b(\d+)\.(\d+)\b|(?:,|\band\b|&)\s*(\d+)\b(?!\.\d)/gi;
// `step 5 of stage 89`, `steps 5 and 6 in stage 89` → `stage 89 steps 5 and 6`.
const STEPS_OF_STAGE =
  /\b(steps?\s+\d+(?:\s*(?:,|\band\b|&)\s*\d+)*)\s+(?:of|in|from)\s+(stage\s+\d+)/gi;

// The needs one piece of text names.
function needsIn(text) {
  const out = [];
  let stage = null;
  let inSteps = false;
  let whole = null; // a `stage N` with no step after it yet
  const add = (st, step) =>
    out.push({
      stage: Number(st),
      step: String(Number(step)),
      raw: `${Number(st)}.${Number(step)}`,
    });
  const endWhole = () => {
    if (whole !== null) out.push({ raw: `stage ${Number(whole)}` });
    whole = null;
  };
  for (const t of text.replace(STEPS_OF_STAGE, "$2 $1").matchAll(NEED_TOKENS)) {
    if (t[1] !== undefined) {
      endWhole();
      stage = t[1];
      whole = t[1];
      inSteps = false;
    } else if (t[2] !== undefined) {
      if (stage !== null) add(stage, t[2]);
      if (stage === whole) whole = null;
      inSteps = stage !== null;
    } else if (t[3] !== undefined) {
      endWhole();
      add(t[3], t[4]);
      stage = t[3];
      inSteps = false;
    } else if (inSteps && t[5] !== undefined) add(stage, t[5]);
  }
  endWhole();
  return out;
}

// An engine item's title set against the unfinished items' (issue #130): work another item is
// already doing shows in a shared word, and the filer says they checked by naming its issue.
const STOP_WORDS = new Set(
  "factory item session issue main station when only with that from into".split(
    " ",
  ),
);

// The singulars a word may be the plural of, itself included.
const forms = (w) => [
  w,
  ...(/[^s]s$/.test(w) ? [w.slice(0, -1)] : []),
  ...(/(s|x|z|ch|sh|o)es$/.test(w) ? [w.slice(0, -2)] : []),
  ...(/ies$/.test(w) ? [`${w.slice(0, -3)}y`] : []),
];

// The singular to say, when both titles have the same plural.
function singular(w) {
  if (/ies$/.test(w) && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(ss|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
  return /[^siu]s$/.test(w) ? w.slice(0, -1) : w;
}

export function titleWords(title) {
  return String(title ?? "")
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((w) => w.length >= 4 && !forms(w).some((x) => STOP_WORDS.has(x)));
}

function sharedWord(a, b) {
  for (const x of titleWords(a))
    for (const y of titleWords(b)) {
      if (x === y) return singular(x);
      if (forms(x).includes(y)) return y;
      if (forms(y).includes(x)) return x;
    }
  return null;
}

// The first of `items` (unfinished ones, from issues) whose title shares a word with `title` and
// whose issue the body doesn't name as #N: { item, word }, or null.
export function unnamedOverlap(title, body, items) {
  for (const item of items) {
    if (new RegExp(`#${item.source.issue}(?!\\d)`).test(body ?? "")) continue;
    const word = sharedWord(title, item.title);
    if (word) return { item, word };
  }
  return null;
}

export function parseNeeds(body) {
  const out = new Map();
  const lines = String(body ?? "").split(/\r?\n/);
  const read = (text) => {
    const found = needsIn(text);
    if (!found.length && NAMES_A_STEP.test(text))
      found.push({ raw: text.trim(), unreadable: true });
    for (const n of found) out.set(n.raw, n);
  };
  for (let i = 0; i < lines.length; i++) {
    const m = NEEDS_LINE.exec(lines[i]);
    if (!m) continue;
    if (m[1].trim()) {
      read(m[1]);
      continue;
    }
    // `Needs:` alone: the list below it.
    let j = i + 1;
    while (j < lines.length && !lines[j].trim()) j++;
    for (; j < lines.length; j++) {
      const li = LIST_ITEM.exec(lines[j]);
      if (!li) break;
      read(li[1]);
    }
    i = j - 1;
  }
  return [...out.values()];
}

// A screens issue's `## Data` section (issue #136): one list item per piece of data its page
// shows, each ending in where main has it (`on main: <repo path>`, bare or in backticks) or the
// issue that will record it (`Needs: #<n>`). The section runs from its heading to the next `## `
// (or `# `) heading. Returns null when there is no section, else its list items as
// { text, onMain? , needs? }. A list item's `Needs: #<n>` ends the line, so it is never read as a
// stage `Needs:` line (parseNeeds reads only lines that start with it).
const DATA_HEADING = /^\s{0,3}##\s+data\s*#*\s*$/i;
const SECTION_END = /^\s{0,3}#{1,2}\s/;
const DATA_ITEM = /^\s*[-*]\s+(.*\S)\s*$/;
const ON_MAIN = /\bon main:\s*(`?)(?:\.\/)?([^\s`]+?)\1\s*[.,;]?\s*$/i;
const DATA_NEEDS = /\bneeds:\s*#(\d+)\s*[.,;]?\s*$/i;
export function parseData(body) {
  const lines = String(body ?? "").split(/\r?\n/);
  const at = lines.findIndex((l) => DATA_HEADING.test(l));
  if (at < 0) return null;
  const out = [];
  for (const line of lines.slice(at + 1)) {
    if (SECTION_END.test(line)) break;
    const li = DATA_ITEM.exec(line);
    if (!li) continue;
    const text = li[1];
    const main = ON_MAIN.exec(text);
    const needs = DATA_NEEDS.exec(text);
    out.push({
      text,
      ...(main
        ? { onMain: main[2] }
        : needs
          ? { needs: Number(needs[1]) }
          : {}),
    });
  }
  return out;
}

// Why a screens issue can't be added or started for its `## Data` section, or null when every line
// says where its data is. `onMain(path)` says whether the path is a file on origin/<main> (it
// throws when main can't be read); `issueExists(n)` whether issue n exists. Proves each piece of
// data was accounted for and the named file exists, not that the file records the value.
export function dataProblem(
  issue,
  body,
  { onMain, issueExists, mainBranch = "main" },
) {
  const lines = parseData(body);
  if (!lines?.length)
    return `issue ${issue} is a screens issue with ${lines ? "an empty" : "no"} ## Data section: add a ## Data section to the issue, one list item per piece of data its page shows, each ending "on main: <repo path>" (check main has it first) or "Needs: #<n>" (the issue that will record it)`;
  const problems = [];
  for (const l of lines) {
    if (l.onMain !== undefined) {
      let has;
      try {
        has = onMain(l.onMain);
      } catch (err) {
        return `issue ${issue}'s ## Data section can't be checked yet: origin/${mainBranch} wasn't read (${err.message}). Try again once it can be read`;
      }
      if (!has)
        problems.push(
          `"${l.text}": ${l.onMain} is not a file on origin/${mainBranch}`,
        );
    } else if (l.needs !== undefined) {
      if (l.needs === Number(issue))
        problems.push(`"${l.text}": #${l.needs} is this issue itself`);
      else if (!issueExists(l.needs))
        problems.push(`"${l.text}": #${l.needs} is not an issue`);
    } else
      problems.push(
        `"${l.text}": it ends in neither "on main: <path>" nor "Needs: #<n>"`,
      );
  }
  if (!problems.length) return null;
  return `issue ${issue}'s ## Data section doesn't say where each piece of data its page shows is:\n${problems.map((p) => `  - ${p}`).join("\n")}\nFile the work that records the data as its own item first, then end the line "Needs: #<n>" with its issue (or "on main: <path>" once main has it).`;
}

// Which of an issue's needs aren't built yet (`waits`), which name a step or stage no spec has
// (`unknown`), and which are lines that can't be read (`unreadable`), against the stages as
// `stages.read` reports them on the main branch. A whole stage waits while any step of it is
// neither built nor superseded. `stages` null means they weren't read (the fetch failed): then no
// need is called unknown, each is `unchecked`, and the issue waits until they can be read.
export function unmetNeeds(needs, stages) {
  const byStage = new Map((stages ?? []).map((s) => [s.stage, s]));
  const waits = [];
  const unknown = [];
  const unreadable = [];
  const unchecked = [];
  for (const n of needs ?? []) {
    if (n.unreadable) {
      unreadable.push(n.raw);
      continue;
    }
    if (stages === null) {
      unchecked.push(n.raw);
      continue;
    }
    if (n.stage === undefined) {
      const m = /stage (\d+)/i.exec(n.raw ?? "");
      const s = m && byStage.get(Number(m[1]));
      if (!s) unknown.push(n.raw);
      else if (
        (s.steps ?? []).some((x) => !["built", "superseded"].includes(x.state))
      )
        waits.push(n.raw);
      continue;
    }
    const st = byStage
      .get(Number(n.stage))
      ?.steps?.find((x) => String(x.id) === String(n.step));
    if (!st) unknown.push(n.raw);
    else if (st.state !== "built") waits.push(n.raw);
  }
  return { waits, unknown, unreadable, unchecked };
}

// What an item waits on, in the owner's words ("waits on 89.5"), or null when it can start.
export function waitsOn(needs, stages) {
  const { waits, unknown, unreadable, unchecked } = unmetNeeds(needs, stages);
  return (
    [
      unreadable.length
        ? `has a Needs: line the factory can't read (${unreadable.map((x) => `"${x}"`).join(", ")})`
        : null,
      unknown.length ? `needs ${unknown.join(", ")}, which no spec has` : null,
      unchecked.length
        ? `waits on ${unchecked.join(", ")}, not checked: the stages weren't read`
        : null,
      waits.length ? `waits on ${waits.join(", ")}` : null,
    ]
      .filter(Boolean)
      .join("; ") || null
  );
}

// A stage step's spec as the stages report it (`stages.read`), or null: the step `step` of stage
// `stage`.
export function stepOf(stages, stage, step) {
  return (
    (stages ?? [])
      .find((x) => x.stage === Number(stage))
      ?.steps?.find((x) => String(x.id) === String(step)) ?? null
  );
}

// A stage step's needs (its spec's `needs`), each with the words the owner reads ("39.4") when
// the reader gave none.
export function stepNeeds(stages, stage, step) {
  return (stepOf(stages, stage, step)?.needs ?? []).map((n) => ({
    ...n,
    raw:
      n.raw ??
      (n.step === undefined ? `stage ${n.stage}` : `${n.stage}.${n.step}`),
  }));
}

// The factory's plan (issue #48 adds the waits): which queued items and open issues wait on a
// step not yet built (`waits`, by item id, in words), and the pulls with the steps they wait on
// pulled forward for them. `issues` are the open factory issues not yet items, as
// { issue, needs }: by default the ones feed or queue last read (the state's `issueNeeds`), so
// next, status and kim plan as feed does without asking GitHub. `stages` null means they weren't
// read: every issue with needs waits (unmetNeeds), and there is nothing to pull.
export function planOf(
  state,
  stages,
  ranking,
  issues = state.issueNeeds ?? [],
) {
  const waits = {};
  const waiting = [];
  const queued = Object.values(state.items ?? {}).filter(
    (i) => i.station === "queued",
  );
  // A queued stage step waits on what its spec needs now (issue #43), as an issue waits on its
  // Needs: line; when the stages weren't read there is nothing to check it against.
  for (const x of [
    ...queued.map((i) => ({
      id: i.id,
      issue: i.source?.issue,
      step: i.source?.stage !== undefined,
      needs:
        i.source?.stage !== undefined
          ? stepNeeds(stages, i.source.stage, i.source.step)
          : i.needs,
    })),
    ...issues
      .filter((x) => !state.items?.[`i${x.issue}`])
      .map((x) => ({ id: `i${x.issue}`, issue: x.issue, needs: x.needs })),
  ]) {
    const w = waitsOn(x.needs, stages);
    if (!w) continue;
    waits[x.id] = w;
    // A step's own stage pulls what it needs (pulls, by the ranking); only issues are pulled for.
    if (!x.step) waiting.push({ for: `#${x.issue ?? x.id}`, needs: x.needs });
  }
  // An issue with an open blocker on GitHub waits too (blockers.mjs, issue #70): a queued item
  // from it, or the open issue not yet an item.
  const links = issueOrder({
    ...(state.issueBlocks ?? {}),
    items: state.items,
  });
  const both = (a, b) => (a ? `${a}; ${b}` : b);
  for (const i of queued)
    if (i.source?.issue !== undefined && links.waits[i.source.issue])
      waits[i.id] = both(waits[i.id], links.waits[i.source.issue]);
  for (const [n, w] of Object.entries(links.waits))
    if (!state.items?.[`i${n}`]) waits[`i${n}`] = both(waits[`i${n}`], w);
  const read = stages ?? [];
  return {
    stages: read,
    ranking,
    pulls: pulls(read, ranking, waiting),
    waits,
    blockedBy: links.blockedBy,
    cycles: links.cycles,
    unblocks: links.unblocks,
  };
}

// Who a step is pulled forward for, in words: a stage (a number) or an issue ("#720").
export const pulledForLabel = (v) =>
  typeof v === "number" ? `stage ${v}` : `issue ${v}`;

// An issue's examples (issue #47): the list items (`- `, `* `, `+ `, `1. `, `1) `) and headings
// (`#` to `######`) whose text, after the bullet or number and any `**`, begins with "Given". Each
// is { n, text }: n its place among the examples (the first is 1), text its
// line plus the continuation lines up to the next list item, heading or blank line. Lines inside
// a fenced code block are skipped.
const EXAMPLE_START =
  /^\s{0,3}(?:(#{1,6})\s+|([-*+])\s+|(\d{1,9})[.)]\s+)(.*)$/;
const IS_GIVEN = /^(?:[*_]{1,3}\s*)?given\b/i;

export function parseExamples(body) {
  const lines = String(body ?? "").split(/\r?\n/);
  const out = [];
  let fence = null;
  let current = null;
  const close = () => {
    if (current) out.push(current);
    current = null;
  };
  for (const line of lines) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length)
        fence = null;
      continue;
    }
    if (f) {
      close();
      fence = f[1];
      continue;
    }
    if (!line.trim()) {
      close();
      continue;
    }
    const m = EXAMPLE_START.exec(line);
    if (m) {
      close();
      const text = m[4].replace(/\s#+\s*$/, "");
      if (IS_GIVEN.test(text.trim()))
        current = { n: out.length + 1, text: text.trim() };
      continue;
    }
    if (current) current.text += ` ${line.trim()}`;
  }
  close();
  return out;
}

// Why an issue's examples don't pass (issue #47): fewer than 5, more than 15, or one without a
// "when" or a "then" after its "Given". null when they pass.
export function examplesProblem(issue, body) {
  const examples = parseExamples(body);
  const k = examples.length;
  if (k < 5)
    return `issue ${issue} has ${k} examples; 5 to 15 are needed, each a list item or heading with a given, a when and a then: agree them with the owner at intake (the coordinator's brief, Intake)`;
  if (k > 15)
    return `issue ${issue} has ${k} examples, too many for one item: split it into items of 5 to 15`;
  const bad = [];
  for (const e of examples) {
    const after = e.text.replace(IS_GIVEN, "");
    const lacks = ["when", "then"].filter(
      (w) => !new RegExp(`\\b${w}\\b`, "i").test(after),
    );
    if (lacks.length)
      bad.push(
        `example ${e.n} has no ${lacks.map((w) => `"${w}"`).join(" and no ")}`,
      );
  }
  if (bad.length)
    return `issue ${issue}'s ${bad.join("; ")}: write each as "Given …, when …, then …"`;
  return null;
}
