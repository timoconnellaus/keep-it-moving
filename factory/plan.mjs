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
export function pulls(stages, ranking) {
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
  for (const stage of ranking) {
    const s = byStage.get(stage);
    if (!s) continue;
    const seen = new Set();
    const walk = (steps) => {
      for (const st of steps) {
        for (const need of st.needs ?? []) {
          for (const [ns, nst] of targets(need)) {
            const k = key(ns, nst);
            if (seen.has(k) || !unbuilt(ns, nst) || blocked(ns, nst)) continue;
            seen.add(k);
            if (ns !== stage && pos(ns) > pos(stage) && !(k in out))
              out[k] = stage;
            const next = byStage
              .get(ns)
              ?.steps.find((x) => String(x.id) === String(nst));
            if (next) walk([next]);
          }
        }
      }
    };
    walk(s.steps.filter((x) => unbuilt(stage, x.id) && !blocked(stage, x.id)));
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
