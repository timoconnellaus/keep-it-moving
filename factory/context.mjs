// The project a factory command runs for, and running commands in it (factory.mjs sets it before
// any command runs): `P` is its config, `ROOT` its checkout, `rest` the command line after the
// command, and `commands` every command by name (the cmd-*.mjs files), for a command that runs
// another.

import { execFileSync } from "node:child_process";

// The project this command runs for (project.mjs, set before any command runs): `P` is its
// config, and `ROOT` the checkout it is read from, with its stages, role briefs and docs. The
// installed project's checkout is found from any of its worktrees, so item workspaces branched
// from an older main still get today's rules.
export let P = null;
export let ROOT = null;
// The command line after the command (`factory run` passes it on).
export let rest = [];
export function setProject(project) {
  P = project;
  ROOT = project.root;
}
export function setRest(args) {
  rest = args;
}

// Every command by name, from the cmd-*.mjs files (factory.mjs fills it before any command runs).
export const commands = {};

export const modelFor = (r) =>
  P.models.ids[P.models.roles[r]] ?? P.models.ids[r] ?? r;

export function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  });
}

// A commit the factory makes (a merge of main, the adopted scenarios) needs a name: the
// workspace's own, or the factory's when it has none.
export function identity(cwd) {
  try {
    if (sh("git", ["config", "user.email"], { cwd }).trim()) return [];
  } catch {
    // Not set.
  }
  return ["-c", "user.name=factory", "-c", "user.email=factory@localhost"];
}

// gh, on the project's repository whatever folder it runs in: `gh issue list ...` and the like.
export const gh = (args, opts) =>
  sh("gh", [...args.slice(0, 2), "--repo", P.repo, ...args.slice(2)], opts);
