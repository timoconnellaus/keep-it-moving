// How many tokens an item's agent sessions have used, for its card in kim (the owner's ask,
// 2026-12-04). Every session for an item runs in its workspace, so Claude Code keeps their
// transcripts in a projects folder named after that path: under ~/.claude, and under each Orca
// profile's home. A message (`message.id`) counts once across all of one item's transcripts:
// its usage is repeated on each of its content lines, a session can appear in more than one
// root, and a resumed session's transcript repeats the earlier session's messages.
// Counted: input, cache writes, cache reads and output. `workspaceKinds` sums each kind over a
// workspace's sessions, for the item's in, out and cache hit % in kim (issue #211). `countKinds` keeps them apart, by model,
// for the measures (README.md, "Measures"); `planCost` prices them at the plan's rates.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PLAN_FACTOR } from "./project.mjs";

// The folder name Claude Code gives a working directory.
export const projectDir = (path) => path.replace(/[^a-zA-Z0-9]/g, "-");

export function transcriptRoots(home = homedir()) {
  const roots = [join(home, ".claude", "projects")];
  const profiles = join(
    home,
    "Library",
    "Application Support",
    "orca",
    "claude-profiles",
  );
  if (existsSync(profiles))
    for (const p of readdirSync(profiles))
      roots.push(join(profiles, p, "home", "projects"));
  return roots;
}

// Every .jsonl under a folder (sessions, and their subagents' folders).
function jsonl(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...jsonl(p));
    else if (e.name.endsWith(".jsonl")) out.push(p);
  }
  return out;
}

// The advisor's turns inside a message (Claude Code's advisor tool, models.mjs): its usage is in
// the message's `usage.iterations`, on the advisor's own model, and not in the message's totals.
const advisorTurns = (u) =>
  (Array.isArray(u?.iterations) ? u.iterations : []).filter(
    (it) => it?.type === "advisor_message",
  );

// The messages with a usage in one transcript's text: those with an id once each (their first
// line), by id, and those without one, every line.
function parseMessages(text) {
  const byId = new Map();
  const anon = [];
  for (const line of (text ?? "").split("\n")) {
    if (!line.includes('"usage"')) continue;
    let m;
    try {
      m = JSON.parse(line).message;
    } catch {
      continue;
    }
    const u = m?.usage;
    if (!u || typeof u !== "object") continue;
    const message = { model: m.model, usage: u };
    if (!m.id) anon.push(message);
    else if (!byId.has(m.id)) byId.set(m.id, message);
  }
  return { byId, anon };
}

// A transcript's messages, kept while its size and time are unchanged, so the heartbeat rereads
// only the sessions that moved. Callers must not change what it returns.
const cache = new Map();
function fileMessages(path) {
  const { size, mtimeMs } = statSync(path);
  const hit = cache.get(path);
  if (hit && hit.size === size && hit.mtimeMs === mtimeMs) return hit.messages;
  const messages = parseMessages(readFileSync(path, "utf8"));
  cache.set(path, { size, mtimeMs, messages });
  return messages;
}

const allOf = ({ byId, anon }) => [...byId.values(), ...anon];

// Each usage in the messages with the model it ran on: the message's own, and its advisor turns.
const turns = (messages) =>
  messages.flatMap(({ model, usage }) => [
    [usage, model],
    ...advisorTurns(usage).map((a) => [a, a.model ?? model]),
  ]);

function tokensIn(messages) {
  let total = 0;
  for (const [x] of turns(messages))
    total +=
      (x.input_tokens ?? 0) +
      (x.cache_creation_input_tokens ?? 0) +
      (x.cache_read_input_tokens ?? 0) +
      (x.output_tokens ?? 0);
  return total;
}

function costIn(messages) {
  let total = 0;
  for (const [x, model] of turns(messages)) {
    const p = priceOf(model);
    total +=
      ((x.input_tokens ?? 0) * p.input +
        (x.cache_creation_input_tokens ?? 0) * p.write +
        (x.cache_read_input_tokens ?? 0) * p.read +
        (x.output_tokens ?? 0) * p.output) /
      1e6;
  }
  return total;
}

function kindsIn(messages) {
  const out = {};
  for (const [x, model] of turns(messages)) {
    const k = (out[shortModel(model)] ??= zeroKinds());
    k.input += x.input_tokens ?? 0;
    k.cacheWrite += x.cache_creation_input_tokens ?? 0;
    k.cacheRead += x.cache_read_input_tokens ?? 0;
    k.output += x.output_tokens ?? 0;
  }
  return out;
}

// The tokens in one transcript's text.
export const countTokens = (text) => tokensIn(allOf(parseMessages(text)));

// Every distinct message of a workspace's transcripts, over all roots, or null when no
// transcript is found. A line without an id can't be matched: each counts, from the copy of its
// file (the same name in several roots) that has the most of them.
function workspaceMessages(worktree, roots) {
  if (!worktree) return null;
  const byId = new Map();
  const anonByName = new Map();
  for (const root of roots) {
    const dir = join(root, projectDir(worktree));
    if (!existsSync(dir)) continue;
    for (const f of jsonl(dir)) {
      const messages = fileMessages(f);
      for (const [id, m] of messages.byId) if (!byId.has(id)) byId.set(id, m);
      const rel = f.slice(dir.length);
      if ((anonByName.get(rel)?.length ?? -1) < messages.anon.length)
        anonByName.set(rel, messages.anon);
    }
  }
  if (!anonByName.size) return null;
  return [...byId.values(), ...[...anonByName.values()].flat()];
}

// The tokens every session in a workspace used, or null when none is found.
export function workspaceTokens(worktree, { roots = transcriptRoots() } = {}) {
  const messages = workspaceMessages(worktree, roots);
  return messages && tokensIn(messages);
}

// The same tokens by kind, summed over every model: `{ input, cacheWrite, cacheRead, output }`
// (for the item's in, out and cache hit % in kim), or null when no transcript is found.
export function workspaceKinds(worktree, { roots = transcriptRoots() } = {}) {
  const messages = workspaceMessages(worktree, roots);
  if (!messages) return null;
  const sum = zeroKinds();
  for (const k of Object.values(kindsIn(messages)))
    for (const key of Object.keys(sum)) sum[key] += k[key];
  return sum;
}

// List prices in dollars per million tokens (Anthropic's published API rates, 2026-11), by the
// model a transcript names: input, cache write (5-minute, 1.25 × input), cache read, output. A
// model not listed is priced as Opus. The per-item budget (README.md, "Budget") is in these
// dollars: what the sessions would cost at list price, whatever the account actually pays.
export const PRICES = {
  "claude-opus-5-5": { input: 4, write: 5, read: 0.2, output: 20 },
  "claude-fable-5-2": { input: 8, write: 10, read: 0.2, output: 40 },
  "claude-sonnet-5-5": { input: 2, write: 2.5, read: 0.1, output: 10 },
  "claude-haiku-5-5": { input: 0.1, write: 0.125, read: 0.01, output: 0.5 },
};
const priceOf = (model) =>
  PRICES[model] ??
  PRICES[idOfShort(model)] ??
  Object.entries(PRICES).find(([id]) => model?.startsWith(id))?.[1] ??
  PRICES["claude-opus-5-5"];

// A model's short name (`opus`, `fable`, `sonnet`, `haiku`) from its id: `claude-opus-5-5` (or an
// id starting with one in PRICES) is `opus`. Any other id is priced as Opus, so it is named so.
export function shortModel(model) {
  const id =
    (PRICES[model] && model) ??
    Object.keys(PRICES).find((id) => model?.startsWith(id));
  if (id) return id.split("-")[1];
  if (typeof model === "string" && idOfShort(model)) return model;
  return "opus";
}
function idOfShort(name) {
  return Object.keys(PRICES).find((id) => id.split("-")[1] === name);
}

const zeroKinds = () => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });

// One transcript's tokens by kind, under each model that used them (short names): each message
// once (by its id), an advisor's turns under the advisor's own model.
export const countKinds = (text) => kindsIn(allOf(parseMessages(text)));

// What tokens of each kind cost on the plan: the model's list rates (PRICES) × `factor`
// (project.mjs, PLAN_FACTOR; 1 gives the list price). `model` is a short name or an id.
export function planCost(kinds, model, factor = PLAN_FACTOR) {
  const p = priceOf(model);
  return (
    (((kinds?.input ?? 0) * p.input +
      (kinds?.cacheWrite ?? 0) * p.write +
      (kinds?.cacheRead ?? 0) * p.read +
      (kinds?.output ?? 0) * p.output) /
      1e6) *
    factor
  );
}

// A transcript file's kinds (as countKinds) of the messages whose ids aren't in `seen`, which
// takes them: one set over an item's sessions, in their start order, counts a resume's copied
// messages once, under the earlier session.
export function fileKinds(path, seen = new Set()) {
  const { byId, anon } = fileMessages(path);
  const fresh = [...anon];
  for (const [id, m] of byId) {
    if (seen.has(id)) continue;
    seen.add(id);
    fresh.push(m);
  }
  return kindsIn(fresh);
}

// The list dollars of one transcript's text, cache reads included (they are paid for).
export const countCost = (text) => costIn(allOf(parseMessages(text)));

// The list dollars every session in a workspace has cost, or null when none is found.
export function workspaceCost(worktree, { roots = transcriptRoots() } = {}) {
  const messages = workspaceMessages(worktree, roots);
  return messages && costIn(messages);
}
