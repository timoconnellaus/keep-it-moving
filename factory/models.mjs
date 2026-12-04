// Model by the work (README.md, "Models"; the owner's decision, 2026-12-04). The contract tags
// each item when it sends contract-ok: its `kind` (screens, risky, routine or docs) and its
// `size` (small, normal or large). A project's config picks each station's model from the tag:
// `models.byWork` by kind (a kind's row may hold a row per size, which wins over the kind's own:
// `routine: { builder: "opus", small: { builder: "sonnet" } }`), then `models.bySize`, which may
// only raise a model, never lower it.
// A station the table doesn't name runs on `models.roles`. The builder's `advisor` is the model
// Claude Code's advisor tool consults (`claude --advisor`), used only when it ranks above the
// builder. An item's own `--builder` still wins over the table. Pure, so it is tested directly.

export const WORK_KINDS = ["screens", "risky", "routine", "docs"];
export const WORK_SIZES = ["small", "normal", "large"];
// The stations a row may name. The contract isn't one: it tags the item, so it runs before the
// tag exists. `judge` and `reverify` are the verifier's short sessions; `advisor` is the builder's.
export const WORK_STATIONS = [
  "designer",
  "design",
  "builder",
  "advisor",
  "verifier",
  "judge",
  "reverify",
  "ci-fixer",
];

// The models by strength, for "raise only" and the advisor's pairing (it must rank above the
// model it advises). A name a project adds in `models.ids` has no rank: it is taken as given.
export const RANK = { haiku: 0, sonnet: 1, opus: 2, fable: 3 };
const above = (a, b) => a in RANK && b in RANK && RANK[a] > RANK[b];

// What the contract may tag an item with, or a problem in words.
export function workProblem({ kind, size } = {}) {
  if (!WORK_KINDS.includes(kind))
    return `--kind is one of ${WORK_KINDS.join(", ")}`;
  if (!WORK_SIZES.includes(size))
    return `--size is one of ${WORK_SIZES.join(", ")}`;
  return null;
}

// A station's model for an item's work: the kind's row, else `fallback`; then the size's row
// when it ranks higher. Null when neither names one (the advisor, with no fallback).
export function pick(models, work, station, fallback = null) {
  const kindRow = (work && models?.byWork?.[work.kind]) || {};
  const sized = (work && kindRow[work.size]) || {};
  const base = Object.hasOwn(sized, station)
    ? sized[station]
    : Object.hasOwn(kindRow, station)
      ? kindRow[station]
      : fallback;
  const raise = work && models?.bySize?.[work.size]?.[station];
  if (raise && (base == null || above(raise, base))) return raise;
  return base;
}

// The builder and its advisor for an item tagged `work`. `pinned` is the item's own --builder.
export function builderFor(models, work, pinned = null) {
  const builder = pinned ?? pick(models, work, "builder", models.roles.builder);
  const advisor = pick(models, work, "advisor", null);
  const keep =
    advisor &&
    advisor !== builder &&
    (above(advisor, builder) || !(advisor in RANK) || !(builder in RANK));
  return { builder, advisor: keep ? advisor : null };
}

// The plain line for `factory status` and kim's card: "routine, normal: builder Sonnet with Opus
// advice". Null for an item the contract hasn't tagged.
const title = (m) => `${m[0].toUpperCase()}${m.slice(1)}`;
export function workLine(item) {
  if (!item?.work) return null;
  const builder = title(item.builderModel ?? "opus");
  return `${item.work.kind}, ${item.work.size}: builder ${builder}${item.advisorModel ? ` with ${title(item.advisorModel)} advice` : ""}`;
}

// The config's `models.byWork` and `models.bySize`, checked: `bad(path, message)` takes each
// problem. Returns the tables as the engine uses them.
export function validateWork(models, ids, bad) {
  const table = (at, raw, keys, sizes = false) => {
    const out = {};
    if (raw === undefined || raw === null) return out;
    if (typeof raw !== "object" || Array.isArray(raw)) {
      bad(at, `must be an object of { ${keys[0]}: { builder: "sonnet" } }`);
      return out;
    }
    for (const [k, row] of Object.entries(raw)) {
      if (!keys.includes(k)) {
        bad(`${at}.${k}`, `is not one of ${keys.join(", ")}`);
        continue;
      }
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        bad(`${at}.${k}`, 'must be an object of { station: "model" }');
        continue;
      }
      out[k] = {};
      for (const [st, m] of Object.entries(row)) {
        if (sizes && WORK_SIZES.includes(st)) {
          const sub = table(`${at}.${k}`, { [st]: m }, WORK_SIZES)[st];
          if (sub) out[k][st] = sub;
          continue;
        }
        if (!WORK_STATIONS.includes(st))
          bad(
            `${at}.${k}.${st}`,
            `is not a station (stations: ${WORK_STATIONS.join(", ")}; the contract tags the item, so its model is models.roles.contract)`,
          );
        else if (m === null && st === "advisor") out[k][st] = null;
        else if (!(m in ids))
          bad(`${at}.${k}.${st}`, `names ${m}, which isn't in models.ids`);
        else out[k][st] = m;
      }
    }
    return out;
  };
  return {
    byWork: table("models.byWork", models.byWork, WORK_KINDS, true),
    bySize: table("models.bySize", models.bySize, WORK_SIZES),
  };
}
