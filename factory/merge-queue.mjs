// The merge station's queue (README.md, "The merge queue"): the verified items at ci, first in,
// first out. Only the front is brought up to main (origin/<main> merged into its branch, in its
// workspace, and pushed: the one CI run GitHub makes on it) and read: green, it moves to merge;
// red, to ci-fix with the main commit it failed against, and the next one comes forward. When the
// front fails on the same checks as main's latest run, main is red: the queue pauses, with no
// hold, until main's latest run is green, then the front is brought up to main again. Items
// behind the front are never pushed to, read or moved, however often main moves.

import { existsSync } from "node:fs";
import { P, ROOT, sh } from "./context.mjs";
import { print } from "./line.mjs";
import {
  apply,
  failingChecks,
  failsOnMain,
  mainRun,
  mergeQueue,
} from "./machine.mjs";

const at = () => new Date().toISOString();
const short = (sha) => String(sha ?? "").slice(0, 12);

// Main, read once a beat and only when asked: its head commit (origin/<main>, fetched in the
// project's checkout) and its latest run (GitHub's check runs on that commit).
export function readMain() {
  let sha;
  let run;
  return {
    sha() {
      if (sha !== undefined) return sha;
      try {
        sh("git", ["fetch", "-q", "origin", P.mainBranch], { cwd: ROOT });
        sha = sh("git", ["rev-parse", `origin/${P.mainBranch}`], {
          cwd: ROOT,
        }).trim();
      } catch (err) {
        console.error(
          `(couldn't read ${P.mainBranch}'s head: ${String(err.message).split("\n")[0]})`,
        );
        sha = null;
      }
      return sha;
    },
    run() {
      if (run !== undefined) return run;
      const head = this.sha();
      run = { state: null, failing: [], sha: head };
      if (!head) return run;
      try {
        const json = JSON.parse(
          sh("gh", ["api", `repos/${P.repo}/commits/${head}/check-runs`]),
        );
        run = { ...mainRun(json), sha: head };
      } catch (err) {
        console.error(
          `(couldn't read ${P.mainBranch}'s CI: ${String(err.message).split("\n")[0]})`,
        );
      }
      return run;
    },
  };
}

const git = (cwd, ...args) => sh("git", args, { cwd }).trim();

// A merge commit needs a name: the workspace's own, or the factory's when it has none.
function identity(cwd) {
  try {
    if (git(cwd, "config", "user.email")) return [];
  } catch {
    // Not set.
  }
  return ["-c", "user.name=factory", "-c", "user.email=factory@localhost"];
}

// Brings the front's branch up to main in its workspace. Returns { upToDate, main },
// { pushed, from, main }, { conflict, main }, or { error } when the workspace can't do it (no
// checkout there): then its CI is read as it is.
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
    return { error: String(err.message).split("\n")[0] };
  }
  try {
    git(cwd, "merge-base", "--is-ancestor", ref, "HEAD");
    return { upToDate: true, main };
  } catch (err) {
    if (err.status !== 1) return { error: String(err.message).split("\n")[0] };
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
    return { error: String(err.message).split("\n")[0] };
  }
  try {
    git(cwd, "push", "-q", "origin", "HEAD");
  } catch (err) {
    try {
      git(cwd, "reset", "-q", "--hard", from);
    } catch {
      // Left as it is: the next beat finds it up to date, or tries again.
    }
    return { error: String(err.message).split("\n")[0] };
  }
  return { pushed: git(cwd, "rev-parse", "HEAD"), from, main };
}

const save = (s, next) => {
  s.items[next.id] = next;
  console.log(print(next));
  return next;
};

// One beat of the queue. `prs` are the PRs as read on this beat (by item id); `main` is readMain().
export function runQueue(s, prs, main) {
  // Each front that leaves the queue (to ci-fix) brings the next one forward on this beat.
  for (let round = 0; round < 50; round++) {
    const queue = mergeQueue(s.items);
    const front = queue[0];
    if (!front) {
      if (s.mergeQueue?.paused) delete s.mergeQueue;
      return;
    }
    if (front.station !== "ci") return; // at merge: it waits for `factory merge`
    const pr = prs[front.id];
    if (!pr || pr.state !== "OPEN") return;

    // Paused: nothing moves until main's latest run is green.
    const paused = s.mergeQueue?.paused;
    if (paused) {
      const run = main.run();
      if (run.state !== "green") return;
      delete s.mergeQueue;
      console.log(
        `the merge queue resumes: ${P.mainBranch} is green at ${short(run.sha)}`,
      );
    }

    let item = front;
    if (!item.queue?.frontAt)
      item = { ...item, queue: { ...(item.queue ?? {}), frontAt: at() } };
    const up = bringUp(item);
    if (up.conflict) {
      save(
        s,
        apply(item, {
          type: "conflict",
          sha: pr.headRefOid,
          detail: `the branch conflicts with ${P.mainBranch} at ${short(up.main)}${up.files ? ` (${up.files.split("\n").join(", ")})` : ""}: merge origin/${P.mainBranch} and resolve it`,
        }),
      );
      continue;
    }
    if (up.pushed) {
      // Its one CI run starts on the pushed commit; it is read on a later beat.
      save(
        s,
        apply(item, {
          type: "brought-up",
          sha: up.pushed,
          main: up.main,
          detail: `brought up to ${P.mainBranch} at ${short(up.main)}`,
        }),
      );
      return;
    }
    if (up.upToDate && item.queue?.main !== up.main)
      item = { ...item, queue: { ...item.queue, main: up.main } };
    if (up.error)
      console.error(
        `(couldn't bring ${item.id} up to ${P.mainBranch}: ${up.error})`,
      );
    if (item !== front) s.items[item.id] = item;

    // GitHub still reports the commit before the bring-up: its run hasn't been seen yet.
    if (item.verdict?.from && pr.headRefOid === item.verdict.from) return;

    const checks = pr.statusCheckRollup ?? [];
    const done =
      checks.length > 0 &&
      checks.every((c) => (c.status ?? "COMPLETED") === "COMPLETED");
    const failing = failingChecks(checks);
    const last = item.history.at(-1)?.at ?? at();
    const from = [last, item.queue?.frontAt].filter(Boolean).sort().at(-1);
    const since = Date.now() - new Date(from);
    if (checks.length === 0 && since > 30 * 60_000) {
      save(
        s,
        apply(item, {
          type: "ci-silent",
          detail: `no check started in ${Math.round(since / 60_000)} min`,
        }),
      );
      continue;
    }
    if (!done) return;
    if (!failing.length) {
      save(s, apply(item, { type: "ci-passed", sha: pr.headRefOid }));
      return;
    }
    const run = main.run();
    if (failsOnMain(failing, run)) {
      s.mergeQueue = {
        paused: { main: run.sha, checks: failing, since: at() },
      };
      console.log(
        `the merge queue is paused: ${P.mainBranch} is red at ${short(run.sha)} (${failing.join(", ")}); ${item.id} waits at the front`,
      );
      return;
    }
    const against = item.queue?.main ?? main.sha();
    save(
      s,
      apply(item, {
        type: "ci-failed",
        sha: pr.headRefOid,
        fixRounds: P.ci.fixRounds,
        detail: `failed against main at ${against ? short(against) : "its latest commit"}: ${failing.join(", ")}`,
      }),
    );
  }
}

// The items whose CI fixer sent `main-red`: once main's latest run is green, each is cleared
// (`main-green`) and returned, so the heartbeat relaunches its fixer, once.
export function wakeMainRed(s, main) {
  const waiting = Object.values(s.items).filter(
    (i) => i.station === "ci-fix" && i.mainRed && !i.waiting,
  );
  if (!waiting.length) return [];
  const run = main.run();
  if (run.state !== "green") return [];
  return waiting.map((i) => {
    save(
      s,
      apply(i, {
        type: "main-green",
        detail: `${P.mainBranch}'s CI is green at ${short(run.sha)}: merge origin/${P.mainBranch} into the branch (or re-run its CI), check the failure is gone, and send fixed${i.mainRed.detail ? ` (it waited on: ${i.mainRed.detail})` : ""}`,
      }),
    );
    return i.id;
  });
}
