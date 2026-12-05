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
// Issue #70: the line may name other issues too (`Needs: #17, #64`, `Follows #17`, the bold
// `**Needs #17**` with words after it), each { issue: 17, raw: "#17" }: the item waits until
// that issue is closed. Text in code spans and code blocks is never read.
const NEEDS_LINE =
  /^([\s>*_-]*(?:\d+\.\s+)?[*_]*)\s*(needs|depends on|follows)\b[*_]*\s*:?[*_]*\s*(.*)$/i;
const INDEPENDENT_LINE =
  /^[\s>*_-]*(?:\d+\.\s+)?[*_]*\s*independent of\b[*_]*\s*:?[*_]*\s*(.*)$/i;
const ISSUE_TOKEN = /(?<![\w&/])#(\d+)\b/g;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

// A text's lines with its code blocks blanked and its code spans taken out, line for line.
export function withoutCode(text) {
  let fence = null;
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => {
      const m = FENCE.exec(line);
      if (fence) {
        if (m && m[1][0] === fence[0] && m[1].length >= fence.length)
          fence = null;
        return "";
      }
      if (m) {
        fence = m[1];
        return "";
      }
      return line.replace(/(`+)(?:(?!\1).)*?\1/g, " ");
    });
}

// The issue numbers a piece of text names (`#17`), in order.
const issuesIn = (text) =>
  [...String(text).matchAll(ISSUE_TOKEN)].map((m) => Number(m[1]));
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
  for (const t of text
    .replace(ISSUE_TOKEN, " ")
    .replace(STEPS_OF_STAGE, "$2 $1")
    .matchAll(NEED_TOKENS)) {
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
  for (const n of issuesIn(text)) out.push({ issue: n, raw: `#${n}` });
  return out;
}

// An engine item's title set against the unfinished items' (issue #130): work another item is
// already doing shows in a shared word, and the filer says they checked by naming its issue.
const STOP_WORDS = new Set(
  "factory item session issue when only with that from into".split(" "),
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
  const lines = withoutCode(body);
  // A `Follows` line names issues only (`Follows #17`): "Follows up on the stage 89 review" is
  // prose, not a need.
  const read = (text, issuesOnly = false) => {
    const found = issuesOnly
      ? issuesIn(text).map((n) => ({ issue: n, raw: `#${n}` }))
      : needsIn(text);
    if (!found.length && !issuesOnly && NAMES_A_STEP.test(text))
      found.push({ raw: text.trim(), unreadable: true });
    for (const n of found) out.set(n.raw, n);
  };
  for (let i = 0; i < lines.length; i++) {
    const m = NEEDS_LINE.exec(lines[i]);
    if (!m) continue;
    // The bold form (`**Needs #17** (why)`): only what is in bold.
    const issuesOnly = /^follows$/i.test(m[2]);
    let rest = m[3];
    if (/[*_]{2}/.test(m[1])) {
      const cut = rest.split(/\*\*|__/)[0];
      if (cut.trim()) rest = cut;
    }
    if (rest.trim()) {
      read(rest, issuesOnly);
      continue;
    }
    // `Needs:` alone: the list below it.
    let j = i + 1;
    while (j < lines.length && !lines[j].trim()) j++;
    for (; j < lines.length; j++) {
      const li = LIST_ITEM.exec(lines[j]);
      if (!li) break;
      read(li[1], issuesOnly);
    }
    i = j - 1;
  }
  // A screens issue's `## Data` list items ending `Needs: #<n>` (issue #136) wait the same way.
  for (const d of parseData(lines.join("\n")) ?? [])
    if (d.needs !== undefined && !out.has(`#${d.needs}`))
      out.set(`#${d.needs}`, { issue: d.needs, raw: `#${d.needs}` });
  return [...out.values()];
}

// An issue's needs from its body and its comments (issue #70), oldest first: the latest text
// (the body or a comment) that names any need wins, so a comment can change what the body said.
export function issueNeedsOf(body, comments = []) {
  let needs = parseNeeds(body);
  for (const c of comments ?? []) {
    const found = parseNeeds(typeof c === "string" ? c : c?.body);
    if (found.length) needs = found;
  }
  return needs;
}

// The lines of a body with `Needs: #<n>` outside code that aren't read as a needs line (issue
// #70): mid-line or in a heading. A `## Data` list item's ending is read, so it isn't one.
export function misplacedNeeds(body) {
  const raw = String(body ?? "").split(/\r?\n/);
  const lines = withoutCode(body);
  const data = dataLines(lines);
  return lines
    .map((line, i) => ({ line, i }))
    .filter(
      ({ line, i }) =>
        /\bneeds\s*:\s*#\d+/i.test(line) &&
        !NEEDS_LINE.test(line) &&
        !(data.has(i) && DATA_NEEDS.test(DATA_ITEM.exec(line)?.[1] ?? "")),
    )
    .map(({ i }) => raw[i].trim());
}

// The `#<n>` a body mentions (outside code) that are open factory issues (`open`, a Set of
// numbers) but declared neither in a needs line (the body's or a comment's) nor an
// `Independent of: #<n>` line (issue #70), ascending; `self` (the issue's own number) aside.
export function undeclaredMentions(body, comments, open, self) {
  const texts = [
    body,
    ...(comments ?? []).map((c) => (typeof c === "string" ? c : c?.body)),
  ];
  const declared = new Set();
  for (const t of texts) {
    for (const n of parseNeeds(t))
      if (n.issue !== undefined) declared.add(n.issue);
    for (const line of withoutCode(t)) {
      const m = INDEPENDENT_LINE.exec(line);
      if (m) for (const n of issuesIn(m[1])) declared.add(n);
    }
  }
  const mentioned = new Set(issuesIn(withoutCode(body).join("\n")));
  return [...mentioned]
    .filter((n) => n !== Number(self) && open.has(n) && !declared.has(n))
    .sort((a, b) => a - b);
}

// Which lines of a text are in its `## Data` section.
function dataLines(lines) {
  const out = new Set();
  const at = lines.findIndex((l) => DATA_HEADING.test(l));
  if (at < 0) return out;
  for (let i = at + 1; i < lines.length && !SECTION_END.test(lines[i]); i++)
    out.add(i);
  return out;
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
// An issue need (issue #70) waits while that issue is open: `open` says which are (a Set of
// numbers, or a function of the number); an issue whose state isn't known waits.
const openTest = (open) =>
  typeof open === "function"
    ? open
    : open instanceof Set
      ? (n) => open.has(Number(n))
      : () => true;

export function unmetNeeds(needs, stages, open) {
  const isOpen = openTest(open);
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
    if (n.issue !== undefined) {
      if (isOpen(n.issue)) waits.push(n.raw);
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
export function waitsOn(needs, stages, open) {
  const { waits, unknown, unreadable, unchecked } = unmetNeeds(
    needs,
    stages,
    open,
  );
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
    const w = waitsOn(x.needs, stages, openIssuesOf(state));
    if (!w) continue;
    waits[x.id] = w;
    // A step's own stage pulls what it needs (pulls, by the ranking); only issues are pulled for.
    if (!x.step) waiting.push({ for: `#${x.issue ?? x.id}`, needs: x.needs });
  }
  const read = stages ?? [];
  return { stages: read, ranking, pulls: pulls(read, ranking, waiting), waits };
}

// Which issues an item's needs wait on as open (issue #70), from what feed, add, start and
// resolve last read of them (the state's `issueStates`, { <n>: "open" | "closed" }): one not read
// yet counts as open.
export const openIssuesOf = (state) => (n) =>
  state?.issueStates?.[n] !== "closed";

// Who a step is pulled forward for, in words: a stage (a number) or an issue ("#720").
export const pulledForLabel = (v) =>
  typeof v === "number" ? `stage ${v}` : `issue ${v}`;
