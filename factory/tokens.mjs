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
    total +=
      (u.input_tokens ?? 0) +
      (u.cache_creation_input_tokens ?? 0) +
      (u.output_tokens ?? 0);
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
