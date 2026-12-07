import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/**
 * kim's skills, installed once and linked into each agent that should see
 * them: one canonical copy of each in ~/.agents/skills/<name>, and a
 * symlink to it from each chosen agent's skills folder, so refreshing the
 * copy updates them all. It only ever replaces or removes what it made.
 */

/** The skills kim ships with. The interviewer is the one the rest follow. */
export const SKILLS = ["interviewer", "live-review"] as const;
export type SkillName = (typeof SKILLS)[number];

/**
 * The agents a skill can be linked into: `home` is the folder in ~ that shows
 * they're installed, and their skills folder is `home`/skills unless `skills`
 * says otherwise. Paths follow the agents' docs, as collected in
 * github.com/vercel-labs/skills (docs/agents.md). Agents that read
 * ~/.agents/skills themselves, such as Cline, Warp and Zed, see the canonical
 * copy without a link.
 */
interface SkillAgent {
  readonly id: string;
  readonly name: string;
  readonly home: string;
  readonly skills?: string;
}
export const SKILL_AGENTS = [
  { id: "claude", name: "Claude Code", home: ".claude" },
  { id: "codex", name: "Codex", home: ".codex" },
  { id: "pi", name: "Pi", home: ".pi/agent" },
  { id: "cursor", name: "Cursor", home: ".cursor" },
  { id: "gemini", name: "Gemini CLI", home: ".gemini" },
  { id: "copilot", name: "GitHub Copilot", home: ".copilot" },
  { id: "opencode", name: "OpenCode", home: ".config/opencode" },
  {
    id: "amp",
    name: "Amp",
    home: ".config/amp",
    skills: ".config/agents/skills",
  },
  { id: "droid", name: "Factory Droid", home: ".factory" },
  { id: "windsurf", name: "Windsurf", home: ".codeium/windsurf" },
  { id: "antigravity", name: "Antigravity", home: ".gemini/antigravity" },
  { id: "goose", name: "Goose", home: ".config/goose" },
  { id: "kiro", name: "Kiro CLI", home: ".kiro" },
  { id: "roo", name: "Roo Code", home: ".roo" },
  { id: "kilo", name: "Kilo Code", home: ".kilo" },
  { id: "qwen", name: "Qwen Code", home: ".qwen" },
] as const satisfies readonly SkillAgent[];
export type AgentId = (typeof SKILL_AGENTS)[number]["id"];

/** Marks the canonical copy as ours, and holds the hash of what was copied. */
export const SKILL_MARKER = ".installed-by-kim";

export interface SkillPaths {
  /** The user's home folder. */
  home: string;
  /** The interviewer skill this CLI ships with; its other skills sit beside it. */
  source: string;
  /** Where the agents chosen at install are remembered. */
  choiceFile: string;
}

export const canonicalSkill = (home: string, name: SkillName = "interviewer") =>
  join(home, ".agents", "skills", name);
/** A skill as this CLI ships it. */
const bundledSkill = (paths: SkillPaths, name: SkillName) =>
  name === "interviewer" ? paths.source : join(dirname(paths.source), name);
/** The agent's skills folder, relative to ~. */
export const skillsFolder = (agent: SkillAgent) =>
  agent.skills ?? join(agent.home, "skills");
const agentSkill = (
  home: string,
  agent: SkillAgent,
  name: SkillName = "interviewer",
) => join(home, skillsFolder(agent), name);

/** The agents whose folder exists, so they're probably installed. */
export function installedAgents(home: string): AgentId[] {
  return SKILL_AGENTS.filter((agent) => existsSync(join(home, agent.home))).map(
    (agent) => agent.id,
  );
}

/** "claude,codex" → ["claude", "codex"], or an error naming what's unknown. */
export function parseAgents(list: string): AgentId[] {
  const ids = list
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const known = new Set<string>(SKILL_AGENTS.map((agent) => agent.id));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length || !ids.length)
    throw new Error(
      `Unknown agent ${unknown.join(", ") || "(none)"}: choose from ${[...known].join(", ")}`,
    );
  return [...new Set(ids)] as AgentId[];
}

export function rememberedAgents(choiceFile: string): AgentId[] | null {
  try {
    const { agents } = JSON.parse(readFileSync(choiceFile, "utf8")) as {
      agents?: string[];
    };
    return agents ? parseAgents(agents.join(",")) : null;
  } catch {
    return null;
  }
}

/** A hash of every file in the skill folder, by path and content. */
export function skillHash(dir: string): string {
  const hash = createHash("sha256");
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort(
      (a, b) => a.name.localeCompare(b.name),
    )) {
      if (entry.name === SKILL_MARKER) continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else
        hash
          .update(relative(dir, path))
          .update("\0")
          .update(readFileSync(path))
          .update("\0");
    }
  };
  walk(dir);
  return hash.digest("hex");
}

type Kind = "missing" | "ours" | "our-link" | "other-link" | "other";

/** What is at `path`, relative to the canonical copy at `canonical`. */
function kindOf(path: string, canonical: string): Kind {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return "missing";
  }
  if (stat.isSymbolicLink())
    return resolve(dirname(path), readlinkSync(path)) === canonical
      ? "our-link"
      : "other-link";
  return stat.isDirectory() && existsSync(join(path, SKILL_MARKER))
    ? "ours"
    : "other";
}

/** Removes what's at `path`; a symlink itself, never what it points to. */
function remove(path: string, kind: Kind) {
  if (kind === "our-link" || kind === "other-link") unlinkSync(path);
  else if (kind !== "missing") rmSync(path, { recursive: true, force: true });
}

function copySkill(source: string, canonical: string) {
  cpSync(source, canonical, { recursive: true });
  writeFileSync(
    join(canonical, SKILL_MARKER),
    `${JSON.stringify({ hash: skillHash(source), source })}\n`,
  );
}

export interface InstallResult {
  canonical: string;
  agents: AgentId[];
  linked: string[];
  unlinked: string[];
  skipped: Array<{ path: string; reason: string }>;
}

const refusal = (kind: Kind) =>
  `${kind === "other-link" ? "a symlink" : "a folder"} kim didn't make; pass --force to replace it`;

/**
 * Copies each skill to its canonical folder and links it into each of
 * `agents`, removing our links from the others. Replaces a link or folder
 * it didn't make only with `force`; without the interviewer's canonical
 * copy, it links nothing.
 */
export function installSkill(
  paths: SkillPaths,
  agents: AgentId[],
  force = false,
): InstallResult {
  const { home, source } = paths;
  if (!existsSync(join(source, "SKILL.md")))
    throw new Error(`The bundled skill is missing: ${source}`);
  const result: InstallResult = {
    canonical: canonicalSkill(home),
    agents,
    linked: [],
    unlinked: [],
    skipped: [],
  };
  // The choice is kept even when the skill folder isn't kim's to replace
  // (say, a link to a checkout), so every run still keeps the hooks current.
  mkdirSync(dirname(paths.choiceFile), { recursive: true });
  writeFileSync(paths.choiceFile, `${JSON.stringify({ agents })}\n`);
  for (const name of SKILLS) {
    const bundled = bundledSkill(paths, name);
    if (!existsSync(join(bundled, "SKILL.md"))) continue;
    const canonical = canonicalSkill(home, name);
    const kind = kindOf(canonical, canonical);
    if ((kind === "other" || kind === "other-link") && !force) {
      result.skipped.push({ path: canonical, reason: refusal(kind) });
      if (name === "interviewer") return result;
      continue;
    }
    remove(canonical, kind);
    mkdirSync(dirname(canonical), { recursive: true });
    copySkill(bundled, canonical);

    for (const agent of SKILL_AGENTS) {
      const link = agentSkill(home, agent, name);
      const kind = kindOf(link, canonical);
      if (!agents.includes(agent.id)) {
        if (kind === "our-link") {
          unlinkSync(link);
          result.unlinked.push(link);
        }
        continue;
      }
      if (kind === "our-link") {
        result.linked.push(link);
        continue;
      }
      if (kind !== "missing" && !force) {
        result.skipped.push({ path: link, reason: refusal(kind) });
        continue;
      }
      remove(link, kind);
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(canonical, link, "dir");
      result.linked.push(link);
    }
  }
  return result;
}

/** Removes our links and our canonical copies, and forgets the chosen agents. */
export function uninstallSkill(paths: SkillPaths): { removed: string[] } {
  const removed: string[] = [];
  for (const name of SKILLS) {
    const canonical = canonicalSkill(paths.home, name);
    for (const agent of SKILL_AGENTS) {
      const link = agentSkill(paths.home, agent, name);
      if (kindOf(link, canonical) !== "our-link") continue;
      unlinkSync(link);
      removed.push(link);
    }
    if (kindOf(canonical, canonical) === "ours") {
      rmSync(canonical, { recursive: true, force: true });
      removed.push(canonical);
    }
  }
  rmSync(paths.choiceFile, { force: true });
  return { removed };
}

/** The hash a canonical copy's marker holds, of what was copied into it. */
function installedHash(canonical: string): string | undefined {
  try {
    return (
      JSON.parse(readFileSync(join(canonical, SKILL_MARKER), "utf8")) as {
        hash?: string;
      }
    ).hash;
  } catch {
    // An unreadable marker is still ours: rewrite it.
    return undefined;
  }
}

/**
 * Brings our canonical copies up to date with the bundled skills when they
 * differ; the agents' links then see them. A skill this CLI gained since
 * the install goes to the agents the interviewer is linked into. Cheap
 * enough for every run: a small marker file read and a hash per skill.
 */
export function refreshSkill(paths: SkillPaths): boolean {
  const { home } = paths;
  const main = canonicalSkill(home);
  if (kindOf(main, main) !== "ours") return false;
  if (!existsSync(join(paths.source, "SKILL.md"))) return false;
  let changed = false;
  for (const name of SKILLS) {
    const bundled = bundledSkill(paths, name);
    if (!existsSync(join(bundled, "SKILL.md"))) continue;
    const canonical = canonicalSkill(home, name);
    const kind = kindOf(canonical, canonical);
    if (kind === "missing") {
      mkdirSync(dirname(canonical), { recursive: true });
      copySkill(bundled, canonical);
      for (const agent of SKILL_AGENTS) {
        const link = agentSkill(home, agent, name);
        if (
          kindOf(agentSkill(home, agent), main) !== "our-link" ||
          kindOf(link, canonical) !== "missing"
        )
          continue;
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(canonical, link, "dir");
      }
      changed = true;
      continue;
    }
    if (kind !== "ours" || installedHash(canonical) === skillHash(bundled))
      continue;
    rmSync(canonical, { recursive: true, force: true });
    copySkill(bundled, canonical);
    changed = true;
  }
  return changed;
}
