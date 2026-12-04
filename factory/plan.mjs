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
// in the specs' grammar: `Needs: stage 89 step 5, stage 78 step 2`, `steps 5 and 6`, or `89.5`.
// Only a line that starts with it counts, so prose that quotes the grammar mid-sentence doesn't.
// Each need is in a stage step's shape: { stage, step, raw }.
const NEEDS_LINE =
  /^[\s>*_-]*(?:\d+\.\s+)?[*_]*\s*(?:needs|depends on)\b[*_]*\s*:?[*_]*\s*(.*)$/i;
const NEED_TOKENS =
  /\bstage\s+(\d+)|\bsteps?\s+(\d+)\b|\b(\d+)\.(\d+)\b|(?:,|\band\b|&)\s*(\d+)\b(?!\.\d)/gi;
export function parseNeeds(body) {
  const out = new Map();
  for (const line of String(body ?? "").split(/\r?\n/)) {
    const m = NEEDS_LINE.exec(line);
    if (!m) continue;
    let stage = null;
    let inSteps = false;
    const add = (st, step) =>
      out.set(`${st}.${step}`, {
        stage: Number(st),
        step: String(Number(step)),
        raw: `${Number(st)}.${Number(step)}`,
      });
    for (const t of m[1].matchAll(NEED_TOKENS)) {
      if (t[1] !== undefined) {
        stage = t[1];
        inSteps = false;
      } else if (t[2] !== undefined) {
        if (stage !== null) add(stage, t[2]);
        inSteps = stage !== null;
      } else if (t[3] !== undefined) {
        add(t[3], t[4]);
        stage = t[3];
        inSteps = false;
      } else if (inSteps && t[5] !== undefined) add(stage, t[5]);
    }
  }
  return [...out.values()];
}

// Which of an issue's needs aren't built yet (`waits`), and which name a step no spec has
// (`unknown`), against the stages as `stages.read` reports them on the main branch.
export function unmetNeeds(needs, stages) {
  const byStage = new Map((stages ?? []).map((s) => [s.stage, s]));
  const waits = [];
  const unknown = [];
  for (const n of needs ?? []) {
    const st = byStage
      .get(Number(n.stage))
      ?.steps?.find((x) => String(x.id) === String(n.step));
    if (!st) unknown.push(n.raw);
    else if (st.state !== "built") waits.push(n.raw);
  }
  return { waits, unknown };
}

// What an item waits on, in the owner's words ("waits on 89.5"), or null when it can start.
export function waitsOn(needs, stages) {
  const { waits, unknown } = unmetNeeds(needs, stages);
  return (
    [
      unknown.length ? `needs ${unknown.join(", ")}, which no spec has` : null,
      waits.length ? `waits on ${waits.join(", ")}` : null,
    ]
      .filter(Boolean)
      .join("; ") || null
  );
}

// Who a step is pulled forward for, in words: a stage (a number) or an issue ("#720").
export const pulledForLabel = (v) =>
  typeof v === "number" ? `stage ${v}` : `issue ${v}`;
