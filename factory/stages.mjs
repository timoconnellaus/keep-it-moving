// The stages as the main branch has them on GitHub (README, "Stages"): never the installed
// checkout's working tree, which may be on any branch or behind (s35-7 was started from a stale
// spec, issue #73). Each read fetches the main branch, moves a detached worktree the engine owns
// to it, and reads the stages there. A fetch that fails reads nothing: no stage step starts on a
// stale read.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { dirname } from "node:path";

const git = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

// Why a git command failed, in one line.
const why = (err) =>
  String(err.stderr || err.message || err)
    .trim()
    .split("\n")
    .filter(Boolean)
    .at(-1) ?? "unknown error";

// Fetches `origin/<mainBranch>` in `root` and puts the detached worktree at `dir` on it, made if
// missing. Returns the commit it is at. Throws when the fetch (or the worktree) fails.
export function mainCheckout({ root, mainBranch = "main", dir }) {
  const ref = `origin/${mainBranch}`;
  try {
    git(root, "fetch", "-q", "origin", mainBranch);
  } catch (err) {
    throw new Error(`git fetch origin ${mainBranch} failed: ${why(err)}`);
  }
  const sha = git(root, "rev-parse", `${ref}^{commit}`);
  let ok = false;
  if (existsSync(dir)) {
    try {
      // Only a worktree of this repository, at its own top, is reused.
      ok = sameRepo(root, dir);
      if (ok) {
        git(dir, "checkout", "-q", "--force", "--detach", sha);
        git(dir, "clean", "-q", "-f", "-d");
      }
    } catch {
      ok = false;
    }
  }
  if (!ok) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dirname(dir), { recursive: true });
    git(root, "worktree", "prune");
    git(root, "worktree", "add", "-q", "--force", "--detach", dir, sha);
  }
  return sha;
}

// Whether `dir` is a worktree (at its top) of the same repository as `root`.
function sameRepo(root, dir) {
  const common = (cwd) =>
    git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const top = git(
    dir,
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
  );
  return (
    realpathSync(common(root)) === realpathSync(common(dir)) &&
    realpathSync(top) === realpathSync(dir)
  );
}

// The stages from the main branch: `{ stages, sha, error }`. `read` is the config's
// `stages.read`, given the engine's worktree as its root. With an error (the fetch failed, or the
// read did), `stages` is empty: the caller starts no stage step this time and tries again later.
export function readMainStages({ root, mainBranch = "main", dir, read }) {
  let sha;
  try {
    sha = mainCheckout({ root, mainBranch, dir });
  } catch (err) {
    return { stages: [], sha: null, error: err.message };
  }
  try {
    return { stages: read(dir) ?? [], sha, error: null };
  } catch (err) {
    return {
      stages: [],
      sha,
      error: `reading the stages at origin/${mainBranch} (${sha.slice(0, 12)}) failed: ${why(err)}`,
    };
  }
}
