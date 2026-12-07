// A project's factories (README.md, "Factories"): each a named line with its own ordered list of
// the engine's stations and its own number at a time. A project defines them in
// `.factory/factories.ts` (the types are in factories.ts, beside this file); with none it has one,
// `main`, with today's stations. Loading and checking the file is here, and the questions the
// engine asks of it: an item's factory and stations, a factory's number and what it is working.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_STATIONS, FINISHED } from "./machine.mjs";

export const FACTORIES_FILE = join(".factory", "factories.ts");

// The stations a factory may list (factories.ts, `StationId`).
export const KNOWN_STATIONS = [...DEFAULT_STATIONS];

// The factory of a project with no factories.ts: today's stations; its number is the state's
// `parallel` (`parallel: null`).
export const mainFactory = () => ({
  id: "main",
  name: "Main",
  stations: [...DEFAULT_STATIONS],
  parallel: null,
});

const isStr = (v) => typeof v === "string" && v.trim() !== "";

// The problems with a definition, each a sentence naming the factory, or [] when it is good.
export function validateFactories(list) {
  if (!Array.isArray(list))
    return [
      "the factories must be a list: export default defineFactories([...])",
    ];
  const problems = [];
  const seen = new Set();
  const used = new Set();
  list.forEach((f, n) => {
    if (!f || typeof f !== "object") {
      problems.push(`factory ${n + 1} in the list is not a factory`);
      return;
    }
    const id = isStr(f.id) ? f.id : null;
    const who = `factory ${id ?? n + 1}`;
    if (!id) problems.push(`${who}: needs an id`);
    else if (seen.has(id)) {
      if (!used.has(id)) problems.push(`factory id ${id} is used twice`);
      used.add(id);
    } else seen.add(id);
    if (!isStr(f.name)) problems.push(`${who}: needs a name`);
    if (!Array.isArray(f.stations) || f.stations.length === 0)
      problems.push(`${who}: no stations`);
    else {
      const listed = new Set();
      const twice = new Set();
      for (const st of f.stations) {
        if (!KNOWN_STATIONS.includes(st))
          problems.push(`${who}: unknown station ${st}`);
        else if (listed.has(st)) {
          if (!twice.has(st))
            problems.push(`${who}: station ${st} is listed twice`);
          twice.add(st);
        }
        listed.add(st);
      }
    }
    if (!Number.isInteger(f.parallel) || f.parallel < 1)
      problems.push(`${who}: parallel must be a whole number, 1 or more`);
    if (f.takes !== undefined) problems.push(...takesProblems(who, f.takes));
  });
  return problems;
}

// The kinds and sources a routing rule may name (factories.ts, `Takes`).
export const KINDS = ["bug", "change", "factory", "step"];
export const SOURCES = ["issue", "brief", "step"];
const TAKES_KEYS = ["label", "kind", "screens", "source"];

// The problems with a factory's `takes` (its routing rule), each naming the factory.
function takesProblems(who, takes) {
  if (!takes || typeof takes !== "object" || Array.isArray(takes))
    return [
      `${who}: takes must be an object with any of ${TAKES_KEYS.join(", ")}`,
    ];
  const problems = [];
  for (const k of Object.keys(takes))
    if (!TAKES_KEYS.includes(k))
      problems.push(
        `${who}: takes ${k} is not a rule; a rule has any of ${TAKES_KEYS.join(", ")}`,
      );
  if ("label" in takes && !isStr(takes.label))
    problems.push(`${who}: takes label must be a label's name`);
  if ("kind" in takes && !KINDS.includes(takes.kind))
    problems.push(
      `${who}: takes kind ${takes.kind}, not one of ${KINDS.join(", ")}`,
    );
  if ("screens" in takes && typeof takes.screens !== "boolean")
    problems.push(`${who}: takes screens ${takes.screens}, not true or false`);
  if ("source" in takes && !SOURCES.includes(takes.source))
    problems.push(
      `${who}: takes source ${takes.source}, not one of ${SOURCES.join(", ")}`,
    );
  return problems;
}

// The parts of a rule that match an item (`{ labels, kind, screens, source }`, what is known when
// it is added), as the reason's words, or null when a part given doesn't hold.
function ruleMatches(takes, { labels = [], kind, screens = false, source }) {
  const parts = [];
  if ("label" in takes) {
    if (!labels.includes(takes.label)) return null;
    parts.push(`label ${takes.label}`);
  }
  if ("kind" in takes) {
    if (kind !== takes.kind) return null;
    parts.push(`kind ${takes.kind}`);
  }
  if ("screens" in takes) {
    if (Boolean(screens) !== takes.screens) return null;
    parts.push(takes.screens ? "screens" : "not screens");
  }
  if ("source" in takes) {
    if (source !== takes.source) return null;
    parts.push(`source ${takes.source}`);
  }
  return parts;
}

// The project's default factory: its named `defaultFactory`, else main.
export const defaultFactoryOf = (project) => project?.defaultFactory ?? "main";

// The factory a new item goes to, and why (the history's detail): the first factory in the
// file's order whose `takes` matches, else the project's default. A factory with no `takes`
// takes nothing by routing.
export function route(
  project,
  { labels = [], kind, screens = false, source } = {},
) {
  for (const f of factoriesOf(project)) {
    if (!f.takes) continue;
    const parts = ruleMatches(f.takes, { labels, kind, screens, source });
    if (parts)
      return { factory: f.id, reason: `to ${f.id}: ${parts.join(", ")}` };
  }
  const d = defaultFactoryOf(project);
  return { factory: d, reason: `to ${d}: default` };
}

// The project's factories from `<root>/.factory/factories.ts`, in the file's order, or `[main]`
// when it has none. Throws (with every problem) when the file doesn't load or is bad; `ErrorType`
// is the config's error, so a bad definition stops every command as a bad config does.
export async function loadFactories(root, ErrorType = Error) {
  const file = join(root, FACTORIES_FILE);
  if (!existsSync(file))
    return { file: null, factories: [mainFactory()], default: "main" };
  let mod;
  try {
    mod = await import(pathToFileURL(file).href);
  } catch (err) {
    throw new ErrorType(`${file} doesn't load: ${err.message.split("\n")[0]}`);
  }
  const problems = validateFactories(mod.default);
  const def = mod.defaultFactory === undefined ? "main" : mod.defaultFactory;
  if (Array.isArray(mod.default) && !problems.length) {
    const ids = mod.default.map((f) => f.id);
    if (!ids.includes(def))
      problems.push(
        `defaultFactory ${def} is not one of the factories: ${ids.join(", ")}`,
      );
  }
  if (problems.length)
    throw new ErrorType(
      `${file} has ${problems.length} problem(s):\n${problems.map((p) => `  - ${p}`).join("\n")}`,
    );
  return {
    file,
    factories: mod.default.map((f) => ({
      id: f.id,
      name: f.name,
      stations: [...f.stations],
      parallel: f.parallel,
      ...(f.takes ? { takes: { ...f.takes } } : {}),
    })),
    default: def,
  };
}

// The source a rule names for an item: an issue, a private brief or a stage step.
export const sourceOf = (item) =>
  item?.source?.issue !== undefined
    ? "issue"
    : item?.source?.stage !== undefined
      ? "step"
      : "brief";

// A new item in the factory it is routed to (`route`), or in `named` (`--factory`), its first
// history entry saying why. `labels` are its issue's (none for a brief or a step).
export function routeItem(project, item, labels = [], named = null) {
  const to = named
    ? { factory: named, reason: `to ${named}: --factory` }
    : route(project, {
        labels,
        kind: item.kind,
        screens: !!item.screens,
        source: sourceOf(item),
      });
  const [first, ...rest] = item.history ?? [];
  return {
    ...item,
    factory: to.factory,
    history: [{ ...first, detail: to.reason }, ...rest],
  };
}

// The id of the factory an item belongs to: an item from before factories belongs to main.
export const factoryId = (item) => item?.factory ?? "main";

// A project's factories (`P.factories`), or `[main]` for a project loaded without them.
export const factoriesOf = (project) =>
  project?.factories?.length ? project.factories : [mainFactory()];

// The factory an item belongs to; one the definition no longer has runs as main does.
export function factoryOf(project, item) {
  const list = factoriesOf(project);
  const id = factoryId(item);
  return (
    list.find((f) => f.id === id) ??
    list.find((f) => f.id === "main") ?? { ...mainFactory(), id }
  );
}

// The stations an item moves through, for the machine's events (`stations` on the event).
export const stationsOf = (project, item) => factoryOf(project, item).stations;

// A factory's number at a time: the owner's (kept in state) wins, then the definition's, then
// (main with no factories.ts) the state's `parallel`.
export function parallelOf(s, factory) {
  const own = s?.parallels?.[factory.id];
  if (Number.isInteger(own) && own >= 1) return own;
  if (Number.isInteger(factory.parallel) && factory.parallel >= 1)
    return factory.parallel;
  return s?.parallel ?? 1;
}

// The items a factory is working: neither queued nor finished.
export function workingIn(s, project, factory) {
  return Object.values(s?.items ?? {}).filter(
    (i) =>
      i.station !== "queued" &&
      !FINISHED.includes(i.station) &&
      factoryOf(project, i).id === factory.id,
  );
}
