// What `built` and `fixed` check on the item's PR before they are accepted (issues #101, #110):
// its body ends with the item's own trailer (i68 posted another project's body, left in a shared
// temp folder), and its head is the commit the event is for (s39-4 sent `built` after a push that
// failed). One `gh pr view` serves both. And whether a `fixed` merged main since a conflict
// (issue #112).

import { gh, sh } from "./context.mjs";

// Why the PR's body can't take the event, or null when its last line is the item's trailer.
export function trailerProblem({ id, type, pr, body }) {
  const trailer = `Factory-Item: ${id}`;
  const last = String(body ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1);
  if (last !== trailer)
    return `PR #${pr}'s body ${last?.startsWith("Factory-Item:") ? `ends \`${last}\`, not \`${trailer}\`` : `has no \`${trailer}\` trailer as its last line`}. Nothing was saved: write the PR's text to a new file of your own, ending \`${trailer}\`, run \`gh pr edit ${pr} --body-file <file>\`, read it back with \`gh pr view ${pr}\`, then send ${type} again`;
  return null;
}

// Why the PR's head can't take the event, or null when it is the event's commit.
export function headProblem({ type, pr, head, sha }) {
  if (sha && head && !head.startsWith(sha) && !sha.startsWith(head))
    return `PR #${pr}'s head is ${head.slice(0, 12)}, not ${sha.slice(0, 12)}, the commit ${type} is for. Nothing was saved: push the branch (with github.com in the command's allowed domains), then send ${type} again`;
  return null;
}

const pause = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Reads the PR and returns the refusal, or null. A head behind the commit is read again for a few
// seconds, so GitHub can catch up after a push. When gh can't read the PR, the event isn't
// refused (as the open-PR check): the error goes to stderr.
export function checkPr({ id, type, pr, sha }) {
  const tries = 4;
  const gap = Number(process.env.FACTORY_PR_RETRY_MS ?? 2000);
  for (let n = 1; ; n++) {
    let got;
    try {
      got = JSON.parse(
        gh(["pr", "view", String(pr), "--json", "body,headRefOid"]),
      );
    } catch (err) {
      console.error(
        `(couldn't read PR #${pr} to check its body and head: ${
          String(err.stderr || err.message)
            .trim()
            .split("\n")[0]
        })`,
      );
      return null;
    }
    const wrongBody = trailerProblem({ id, type, pr, body: got.body });
    if (wrongBody) return wrongBody;
    const behind = headProblem({ type, pr, head: got.headRefOid, sha });
    if (!behind || n >= tries) return behind;
    pause(gap);
  }
}

// Whether the branch merged main between the PR's head at a conflict (`from`) and the fixed
// commit (`to`): a merge commit in from..to with a parent on the workspace's origin/<main>
// that `from` didn't have. Anything git can't answer is no.
export function mergedMainSince({ cwd, from, to, main }) {
  const git = (...a) => sh("git", a, { cwd }).trim();
  const on = (a, b) => {
    try {
      git("merge-base", "--is-ancestor", a, b);
      return true;
    } catch {
      return false;
    }
  };
  try {
    return git("rev-list", "--merges", "--parents", `${from}..${to}`)
      .split("\n")
      .filter(Boolean)
      .some((l) =>
        l
          .split(" ")
          .slice(2)
          .some((p) => on(p, `origin/${main}`) && !on(p, from)),
      );
  } catch {
    return false;
  }
}

// Fetches origin's main in the workspace. A fetch that fails (no network, no remote) leaves the
// last fetched origin/<main>, so the checks below still read what they can.
export function fetchMain({ cwd, main }) {
  try {
    sh("git", ["fetch", "--quiet", "origin", main], { cwd });
    return true;
  } catch (err) {
    console.error(
      `(couldn't fetch origin ${main}: ${
        String(err.stderr || err.message)
          .trim()
          .split("\n")[0]
      })`,
    );
    return false;
  }
}

// Whether `commit` holds origin/<main>'s head, or null when there is no origin/<main> to ask.
export function holdsMain({ cwd, commit, main }) {
  try {
    sh("git", ["rev-parse", "--verify", "--quiet", `origin/${main}^{commit}`], {
      cwd,
    });
  } catch {
    return null;
  }
  try {
    sh("git", ["merge-base", "--is-ancestor", `origin/${main}`, commit], {
      cwd,
    });
    return true;
  } catch {
    return false;
  }
}

// Why `built` or `fixed` can't take a commit behind origin/<main> (issue #76), or null. The
// scenarios and CI run on the PR's merge with main, so a branch behind it is checked as something
// it isn't.
export function behindMainProblem({ cwd, commit, main, type }) {
  fetchMain({ cwd, main });
  if (holdsMain({ cwd, commit, main }) !== false) return null;
  return `the branch is behind origin/${main}: merge it (git merge origin/${main}), resolve, run the checks, commit, push, and send ${type} again. Nothing was saved`;
}

// Brings the builder's branch up to origin/<main> before its session starts (issue #76). Returns
// "merged", "current" (it already holds main's head, or main can't be read) or "conflict" (the
// merge was aborted: the branch and its files are as they were).
export function mergeMainForBuild({ cwd, main }) {
  fetchMain({ cwd, main });
  if (holdsMain({ cwd, commit: "HEAD", main }) !== false) return "current";
  // A workspace with no committer of its own still gets its merge commit.
  let who = [];
  try {
    sh("git", ["config", "user.email"], { cwd });
  } catch {
    who = ["-c", "user.name=factory", "-c", "user.email=factory@localhost"];
  }
  try {
    sh("git", [...who, "merge", "--no-edit", "--quiet", `origin/${main}`], {
      cwd,
    });
    return "merged";
  } catch {
    try {
      sh("git", ["merge", "--abort"], { cwd });
    } catch {
      // Nothing to abort (the merge refused before it started, e.g. local changes in the way).
    }
    return "conflict";
  }
}
