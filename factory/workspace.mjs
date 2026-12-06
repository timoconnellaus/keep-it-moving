// An item's Orca workspace: Orca's paths, the repository's main checkout, the guard's settings and
// sandbox written into a workspace, the standing retro workspace, and cleaning up a finished item.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { P, ROOT, sh } from "./context.mjs";
import { NOTES } from "./prompts.mjs";
import { forget, isLive, readRecords, stopSession } from "./sessions.mjs";
import { keepSessions } from "./times.mjs";
import { engineHome, home, paths, shared } from "./store.mjs";

// The first absolute "path" in Orca's JSON reply, wherever its shape puts it.
export function findPath(v) {
  if (!v || typeof v !== "object") return null;
  if (typeof v.path === "string" && v.path.startsWith("/")) return v.path;
  for (const x of Object.values(v)) {
    const p = findPath(x);
    if (p) return p;
  }
  return null;
}

// The work a stopped session left uncommitted, committed to the item's branch (issue #267), so
// the next station finds it and isn't refused for a dirty workspace (i64, #262). Its tracked
// changes and its new files are committed; the factory's own notes in the workspace (root
// dotfiles such as .design-finding-i64.md, and .claude/) are left out. Hooks don't run. Returns
// the commit, null when there was nothing to commit (or no workspace), or { error }.
export function checkpoint(worktree, { role: r, station, why } = {}) {
  if (!worktree || !existsSync(worktree)) return null;
  const git = (...a) => {
    const out = spawnSync("git", a, { cwd: worktree, encoding: "utf8" });
    if (out.status !== 0)
      throw new Error(
        `git ${a[0]}: ${
          String(out.stderr || out.stdout)
            .trim()
            .split("\n")[0]
        }`,
      );
    return out.stdout;
  };
  try {
    const status = git("status", "--porcelain", "--untracked-files=all");
    if (!status.trim()) return null;
    git("add", "--update");
    const own = (f) => !f.startsWith(".claude/") && !/^\.[^/]+$/.test(f);
    const fresh = git("ls-files", "--others", "--exclude-standard", "-z")
      .split("\0")
      .filter((f) => f && own(f));
    if (fresh.length) git("add", "--", ...fresh);
    const staged = spawnSync("git", ["diff", "--cached", "--quiet"], {
      cwd: worktree,
    });
    if (staged.status === 0) return null;
    git(
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "user.name=factory",
      "-c",
      "user.email=factory@localhost",
      "commit",
      "--quiet",
      "--no-verify",
      "-m",
      `checkpoint: ${r ?? "a"} session stopped at ${station ?? "its station"}${why ? ` (${why})` : ""}`,
    );
    return { sha: git("rev-parse", "HEAD").trim() };
  } catch (err) {
    return { error: err.message };
  }
}

// A finished item (merged or dropped) gives back its Orca workspace and branch, and its hidden
// scenarios (once merged, they are regression tests in the repo) and scenario runs. Its brief and
// its walkthroughs stay for the retro, and so do the sessions' transcripts (Claude keeps them).
export function cleanUp(item) {
  try {
    sh("orca", [
      "worktree",
      "rm",
      "--worktree",
      `path:${item.worktree}`,
      "--force",
      "--delete-branch",
      "--json",
    ]);
  } catch (err) {
    if (existsSync(item.worktree)) {
      console.error(
        `(couldn't remove ${item.id}'s workspace: ${err.message.split("\n")[0]})`,
      );
      return item;
    }
  }
  const records = readRecords(shared(), item.id);
  for (const rec of records.filter((r) => isLive(r))) stopSession(rec);
  // Its sessions' time still counts in the measures (times.mjs).
  keepSessions(shared(), item.id, records);
  forget(shared(), item.id);
  rmSync(paths.scenarios(item.id), { recursive: true, force: true });
  rmSync(join(shared(), "gates", item.id), { recursive: true, force: true });
  rmSync(join(shared(), "gates", `${item.id}.html`), { force: true });
  const runs = join(home(), "runs");
  if (existsSync(runs))
    for (const f of readdirSync(runs).filter((f) =>
      f.startsWith(`${item.id}-`),
    ))
      rmSync(join(runs, f), { recursive: true, force: true });
  console.log(`cleaned up ${item.id}: its workspace, branch and scenarios`);
  return {
    ...item,
    worktree: null,
    workspaceWas: item.worktree,
    cleanedAt: new Date().toISOString(),
  };
}

// The quick retro after an item that had trouble (the project's roles/retro.md, "After an item").
// It runs in one standing workspace on main, kept for retros, since the item's own is removed.
export const retroWorkspace = (s) =>
  standingWorkspace(s.retroWorktree, "retro");

// The coordinator behind kim's chat (README, "The chat and the coordinator") runs in a standing
// workspace of its own on main, kept between its sessions with its memory file in it.
export const coordinatorWorkspace = (s) =>
  standingWorkspace(s.coordinatorWorktree, "coordinator");

// A standing workspace (`factory-<name>` on branch factory/<name>): the one it had, brought to
// origin/main, or a new one.
function standingWorkspace(had, name) {
  if (had && existsSync(had)) {
    try {
      sh("git", ["fetch", "--quiet", "origin", P.mainBranch], { cwd: had });
      sh("git", ["checkout", "--quiet", "--detach", `origin/${P.mainBranch}`], {
        cwd: had,
      });
    } catch {
      // A stale checkout still holds the docs it reads.
    }
    return had;
  }
  const out = JSON.parse(
    sh("orca", [
      "worktree",
      "create",
      "--repo",
      `path:${repoRoot()}`,
      "--name",
      `factory-${name}`,
      "--branch",
      `factory/${name}`,
      "--base-branch",
      `origin/${P.mainBranch}`,
      "--no-parent",
      "--json",
    ]),
  );
  const path = findPath(out);
  if (!path)
    throw new Error(
      `orca worktree create returned no path for the ${name} workspace`,
    );
  return path;
}

// The coordinator's memory file: in its workspace (never committed), kept in the factory's
// shared folder too, so a new workspace starts with it. Returns its text ("" with none yet).
export const COORDINATOR_MEMORY = join(".factory", "coordinator", "memory.md");
export function coordinatorMemory(worktree) {
  const here = join(worktree, COORDINATOR_MEMORY);
  const kept = join(shared(), "coordinator", "memory.md");
  try {
    mkdirSync(dirname(here), { recursive: true });
    if (existsSync(here)) {
      mkdirSync(dirname(kept), { recursive: true });
      writeFileSync(kept, readFileSync(here, "utf8"));
    } else if (existsSync(kept))
      writeFileSync(here, readFileSync(kept, "utf8"));
    else writeFileSync(here, "# The coordinator's memory\n");
    return readFileSync(here, "utf8");
  } catch {
    return "";
  }
}

// Orca knows the repository by its main checkout, not by any worktree of it.
export const repoRoot = () =>
  dirname(
    sh("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: ROOT,
    }).trim(),
  );

// Every session in an item's workspace runs the guard (guard.mjs) before each tool call. It goes in the workspace's local Claude settings, which git ignores, so it needs nothing on
// the branch and no change to the repo's shared settings.
// The builder's notes.md is never committed: git ignores it in every workspace of the repository
// (its info/exclude), whatever the project's own .gitignore says.
// The exclude file of the workspace's own repository, absolute: a plain `--git-common-dir` answers
// `.git` in a plain repo, which would resolve against the factory's own working folder.
function excludeFile(worktree) {
  const common = sh(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: worktree },
  ).trim();
  return join(resolve(worktree, common), "info", "exclude");
}

function ignoreNotes(worktree) {
  try {
    const exclude = excludeFile(worktree);
    const text = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (!text.split("\n").includes(`/${NOTES}`)) {
      mkdirSync(dirname(exclude), { recursive: true });
      writeFileSync(
        exclude,
        `${text}${text && !text.endsWith("\n") ? "\n" : ""}# a factory builder's working notes\n/${NOTES}\n`,
      );
    }
  } catch {
    // Not a checkout (a test's folder): nothing to ignore.
  }
}

export function guardWorkspace(worktree, { role: r, id } = {}) {
  const guard = join(engineHome(), "bin", "guard.mjs");
  if (!existsSync(guard))
    throw new Error("the guard isn't installed: run factory install");
  const file = join(worktree, ".claude", "settings.local.json");
  ignoreNotes(worktree);
  const current = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : {};
  const tilde = (p) =>
    p.startsWith(homedir()) ? `~${p.slice(homedir().length)}` : p;
  const homeRel = tilde(home());
  // Written again before each session, for its role: only the contract session may write its own
  // item's scenarios (the narrower allow wins over the home's deny).
  const own = r === "contract" && id ? tilde(paths.scenarios(id)) : null;
  // Three layers: the OS sandbox denies every Bash process the factory's home (globs, python and
  // node included); permission rules cover the Read, Grep and Glob tools and this file; the guard
  // hook checks every tool call against the item's role. Only the `factory` command runs outside
  // the sandbox, and it checks the caller's role itself.
  current.sandbox = {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: true,
    excludedCommands: ["factory *", "gh *"],
    // Tests need local servers: workerd, the dev server for e2e and the screen checks.
    network: { allowLocalBinding: true },
    filesystem: {
      denyRead: [homeRel],
      ...(own ? { allowRead: [own], allowWrite: [own] } : {}),
    },
  };
  const hidden = own ? [`${homeRel}/briefs`, `${homeRel}/runs`] : [homeRel];
  const deny = [
    ...hidden.flatMap((h) => [`Read(${h}/**)`, `Edit(${h}/**)`]),
    "Edit(.claude/**)",
  ];
  // Permission rules are rewritten whole each time (the previous role's are not kept), and
  // `factory` runs without a prompt, so a session can't stall waiting for one.
  current.permissions = { allow: ["Bash(factory *)"], deny };
  current.hooks = {
    ...current.hooks,
    PreToolUse: [
      {
        matcher: "*",
        hooks: [
          {
            type: "command",
            command: `node ${JSON.stringify(guard)} --project ${JSON.stringify(ROOT)}`,
          },
        ],
      },
    ],
  };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(current, null, 2)}\n`);
  const exclude = excludeFile(worktree);
  // The guard's settings and the designer's mockups (`.factory/mockup/`) stay out of every
  // commit. Not all of `.factory/`, which holds the project's config: an older engine's line for
  // it is narrowed.
  const lines = (existsSync(exclude) ? readFileSync(exclude, "utf8") : "")
    .split("\n")
    .map((l) => (l === ".factory/" ? ".factory/mockup/" : l))
    .join("\n");
  const add = [
    ".claude/settings.local.json",
    ".factory/mockup/",
    ".factory/coordinator/",
  ].filter((l) => !lines.split("\n").includes(l));
  const next = add.length ? `${lines}\n${add.join("\n")}\n` : lines;
  if (!existsSync(exclude) || next !== readFileSync(exclude, "utf8")) {
    mkdirSync(dirname(exclude), { recursive: true });
    writeFileSync(exclude, next);
  }
}
