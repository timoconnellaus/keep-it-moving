// Bringing an item's branch up to main (README.md, "Holds" and "Design"): origin/<main> merged
// into the branch in its workspace, with no hand resolution, and pushed, so the PR's head is the
// merge. The merge queue brings its front up (merge-queue.mjs); a factory hold's retry
// (cmd-heartbeat.mjs) and the design check's launch (launch.mjs) bring the branch up first, so a
// fix that landed on main reaches the item (issue #269).

import { existsSync } from "node:fs";
import { identity, P, sh } from "./context.mjs";

const git = (cwd, ...args) => sh("git", args, { cwd }).trim();
const short = (sha) => String(sha ?? "").slice(0, 12);
const first = (err) => String(err?.message ?? err).split("\n")[0];

// Brings the item's branch up to main in its workspace. Returns { upToDate, main },
// { pushed, from, main }, { conflict, main, files } (the merge aborted: the branch and workspace
// as they were; `files` one per line), or { error } when the workspace can't do it (no checkout
// there, no network).
export function bringUp(item) {
  const cwd = item.worktree;
  if (!cwd || !existsSync(cwd)) return { error: "no workspace" };
  const ref = `origin/${P.mainBranch}`;
  let main;
  let from;
  try {
    git(cwd, "fetch", "-q", "origin");
    main = git(cwd, "rev-parse", ref);
    from = git(cwd, "rev-parse", "HEAD");
  } catch (err) {
    return { error: first(err) };
  }
  try {
    git(cwd, "merge-base", "--is-ancestor", ref, "HEAD");
    return { upToDate: true, main };
  } catch (err) {
    if (err.status !== 1) return { error: first(err) };
  }
  try {
    git(cwd, ...identity(cwd), "merge", "-q", "--no-edit", ref);
  } catch (err) {
    let conflicted = "";
    try {
      conflicted = git(cwd, "diff", "--name-only", "--diff-filter=U");
    } catch {
      // Not readable: it is no conflict we can name.
    }
    try {
      git(cwd, "merge", "--abort");
    } catch {
      // Nothing to abort.
    }
    if (conflicted) return { conflict: true, main, files: conflicted };
    return { error: first(err) };
  }
  try {
    git(cwd, "push", "-q", "origin", "HEAD");
  } catch (err) {
    try {
      git(cwd, "reset", "-q", "--hard", from);
    } catch {
      // Left as it is: the next beat finds it up to date, or tries again.
    }
    return { error: first(err) };
  }
  return { pushed: git(cwd, "rev-parse", "HEAD"), from, main };
}

// Whether a file the screen checks read (`screens.checks.files`) differs between the branch's
// HEAD and origin/<main>: then the design check would judge the branch by checks main has since
// changed. False when the config names no such files or the workspace can't say.
export function checksBehind(item) {
  const files = P.screens?.checks?.files;
  const cwd = item.worktree;
  if (!files || !cwd || !existsSync(cwd)) return false;
  try {
    git(cwd, "fetch", "-q", "origin");
    return git(cwd, "diff", "--name-only", "HEAD", `origin/${P.mainBranch}`)
      .split("\n")
      .some((f) => f && f.search(files) >= 0);
  } catch (err) {
    console.error(
      `(couldn't compare ${item.id}'s screen checks with ${P.mainBranch}: ${first(err)})`,
    );
    return false;
  }
}

// The machine event for a bring-up made before a station's session (`why`: what it is for), or
// null when there is nothing to record (already up to date; an error, printed).
// A merge: `up-to-main`, a history entry naming main's commit. A conflict: `up-to-main-conflict`,
// a factory hold naming every conflicting file.
export function upToMainEvent(item, up, why) {
  if (up.pushed)
    return {
      type: "up-to-main",
      sha: up.pushed,
      main: up.main,
      detail: `brought up to main${P.mainBranch === "main" ? "" : ` (${P.mainBranch})`} at ${short(up.main)} ${why}: merged into ${short(up.from)} and pushed as ${short(up.pushed)}`,
    };
  if (up.conflict) {
    const files = up.files.split("\n").filter(Boolean);
    return {
      type: "up-to-main-conflict",
      main: up.main,
      files,
      reason: `factory problem: the branch can't be brought up to ${P.mainBranch} by itself: it conflicts in ${files.join(", ")}`,
      detail: `Bringing the branch up to ${P.mainBranch} at ${short(up.main)} ${why} conflicts in ${files.join(", ")}: the merge was aborted, and the branch and its workspace are as they were. Merge origin/${P.mainBranch} into the branch, resolve those files and push, then resolve the hold.`,
    };
  }
  if (up.error)
    console.error(
      `(couldn't bring ${item.id} up to ${P.mainBranch} ${why}: ${up.error})`,
    );
  return null;
}
