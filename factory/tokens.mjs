// How many tokens an item's agent sessions have used, for its card in kim (the owner's ask,
// 2026-12-04). Every session for an item runs in its workspace, so Claude Code keeps their
// transcripts in a projects folder named after that path: under ~/.claude, and under each Orca
// profile's home. The same session can appear in more than one of them; it is counted once.
// A message's usage is repeated on each of its content lines; it is counted once too.
// Counted: input, cache writes and output. Cache reads are left out: they are the same context
// read again every turn and would swamp the number.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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

// The tokens in one transcript's text.
export function countTokens(text) {
  const seen = new Set();
  let total = 0;
  for (const line of text.split("\n")) {
    if (!line.includes('"usage"')) continue;
    let m;
    try {
      m = JSON.parse(line).message;
    } catch {
      continue;
    }
    const u = m?.usage;
    if (!u || (m.id && seen.has(m.id))) continue;
    if (m.id) seen.add(m.id);
    for (const x of [u, ...advisorTurns(u)])
      total +=
        (x.input_tokens ?? 0) +
        (x.cache_creation_input_tokens ?? 0) +
        (x.output_tokens ?? 0);
  }
  return total;
}

// A transcript's count, kept while its size and time are unchanged, so the heartbeat
// rereads only the sessions that moved.
const cache = new Map();
function fileTokens(path) {
  const { size, mtimeMs } = statSync(path);
  const hit = cache.get(path);
  if (hit && hit.size === size && hit.mtimeMs === mtimeMs) return hit.tokens;
  const tokens = countTokens(readFileSync(path, "utf8"));
  cache.set(path, { size, mtimeMs, tokens });
  return tokens;
}

// The tokens every session in a workspace used, or null when none is found.
export function workspaceTokens(worktree, { roots = transcriptRoots() } = {}) {
  if (!worktree) return null;
  const byName = new Map(); // the same session in several roots: the fullest copy
  for (const root of roots) {
    const dir = join(root, projectDir(worktree));
    if (!existsSync(dir)) continue;
    for (const f of jsonl(dir)) {
      const rel = f.slice(dir.length);
      const tokens = fileTokens(f);
      if ((byName.get(rel) ?? -1) < tokens) byName.set(rel, tokens);
    }
  }
  if (!byName.size) return null;
  return [...byName.values()].reduce((a, b) => a + b, 0);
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
  Object.entries(PRICES).find(([id]) => model?.startsWith(id))?.[1] ??
  PRICES["claude-opus-5-5"];

// The list dollars of one transcript's text, cache reads included (they are paid for).
export function countCost(text) {
  const seen = new Set();
  let total = 0;
  for (const line of text.split("\n")) {
    if (!line.includes('"usage"')) continue;
    let m;
    try {
      m = JSON.parse(line).message;
    } catch {
      continue;
    }
    const u = m?.usage;
    if (!u || (m.id && seen.has(m.id))) continue;
    if (m.id) seen.add(m.id);
    for (const [x, model] of [
      [u, m.model],
      ...advisorTurns(u).map((a) => [a, a.model ?? m.model]),
    ]) {
      const p = priceOf(model);
      total +=
        ((x.input_tokens ?? 0) * p.input +
          (x.cache_creation_input_tokens ?? 0) * p.write +
          (x.cache_read_input_tokens ?? 0) * p.read +
          (x.output_tokens ?? 0) * p.output) /
        1e6;
    }
  }
  return total;
}

const costCache = new Map();
function fileCost(path) {
  const { size, mtimeMs } = statSync(path);
  const hit = costCache.get(path);
  if (hit && hit.size === size && hit.mtimeMs === mtimeMs) return hit.cost;
  const cost = countCost(readFileSync(path, "utf8"));
  costCache.set(path, { size, mtimeMs, cost });
  return cost;
}

// The list dollars every session in a workspace has cost, or null when none is found.
export function workspaceCost(worktree, { roots = transcriptRoots() } = {}) {
  if (!worktree) return null;
  const byName = new Map();
  for (const root of roots) {
    const dir = join(root, projectDir(worktree));
    if (!existsSync(dir)) continue;
    for (const f of jsonl(dir)) {
      const rel = f.slice(dir.length);
      const cost = fileCost(f);
      if ((byName.get(rel) ?? -1) < cost) byName.set(rel, cost);
    }
  }
  if (!byName.size) return null;
  return [...byName.values()].reduce((a, b) => a + b, 0);
}
