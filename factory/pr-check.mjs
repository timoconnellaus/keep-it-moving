// What `built` and `fixed` check on the item's PR before they are accepted (issues #101, #110):
// its body ends with the item's own trailer (i68 posted another project's body, left in a shared
// temp folder), and its head is the commit the event is for (s39-4 sent `built` after a push that
// failed). One `gh pr view` serves both, and an issue item's body says `Closes #<issue>` (#282). And whether a `fixed` merged main since a conflict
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

// Why an issue item's PR can't take the event, or null when its body has a line `Closes #<issue>`
// (so the merge closes the issue on GitHub too), or `Part of #<issue>` (it builds only part of it,
// and the issue stays open: machine.mjs, partOf). Items with no issue (stage steps, briefs) pass.
export function closesProblem({ issue, type, pr, body }) {
  const n = Number(issue);
  if (!(n > 0)) return null;
  const said = String(body ?? "")
    .split(/\r?\n/)
    .some((line) => {
      const m = /^\s*(?:closes|part of) #(\d+)\b/i.exec(line);
      return !!m && Number(m[1]) === n;
    });
  if (said) return null;
  return `PR #${pr}'s body has no line \`Closes #${n}\`, so its merge wouldn't close issue #${n}. Nothing was saved: write the PR's text to a new file of your own with a line \`Closes #${n}\` (or \`Part of #${n}\` when it builds only part of the issue), still ending with its \`Factory-Item:\` trailer, run \`gh pr edit ${pr} --body-file <file>\`, read it back with \`gh pr view ${pr}\`, then send ${type} again`;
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
export function checkPr({ id, type, pr, sha, issue = null }) {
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
    const noCloses = closesProblem({ issue, type, pr, body: got.body });
    if (noCloses) return noCloses;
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

// The builder's launch brings its branch up to the main branch (i75): fetch origin/<main> and
// merge it in. A conflict is aborted, so the workspace is as it was, and its files are returned
// for the builder's prompt. Anything else that fails leaves the launch to go on (`built` refuses
// a branch behind main). `merged` is whether a merge commit was made.
export function mergeMain({ cwd, main }) {
  const git = (...a) => sh("git", a, { cwd }).trim();
  try {
    git("fetch", "--quiet", "origin", main);
  } catch {
    return { merged: false, conflicts: [] };
  }
  let before;
  try {
    before = git("rev-parse", "HEAD");
    git("merge", "--no-edit", `origin/${main}`);
    return { merged: git("rev-parse", "HEAD") !== before, conflicts: [] };
  } catch {
    let conflicts = [];
    try {
      conflicts = git("diff", "--name-only", "--diff-filter=U")
        .split("\n")
        .filter(Boolean);
    } catch {
      // No list: the merge failed before it started.
    }
    try {
      git("merge", "--abort");
    } catch {
      // No merge in progress (it refused to start, a dirty tree): nothing to undo.
    }
    return { merged: false, conflicts };
  }
}

// How many commits origin/<main> has that `sha` hasn't, after fetching it: 0 when the main
// branch's head is in `sha`, or when git can't say (the PR's checks and CI still guard it).
export function behindMain({ cwd, sha, main }) {
  const git = (...a) => sh("git", a, { cwd }).trim();
  try {
    git("fetch", "--quiet", "origin", main);
  } catch {
    // Offline: check against the origin/<main> already fetched.
  }
  try {
    git("merge-base", "--is-ancestor", `origin/${main}`, sha);
    return 0;
  } catch (e) {
    // Exit 1 is "not an ancestor"; anything else is git unable to answer.
    if (e?.status !== 1) return 0;
  }
  try {
    return Number(git("rev-list", "--count", `${sha}..origin/${main}`)) || 0;
  } catch {
    return 0;
  }
}

// The refusal of a `built` on a branch behind the main branch, with the fix.
export const behindRefusal = ({ id, n, main }) =>
  `${id}'s branch is behind ${main}: origin/${main} is ${n} ${n === 1 ? "commit" : "commits"} ahead of the built commit. Bring it up to ${main} first: git merge origin/${main}, resolve any conflicts, run the tests, commit, then send built again.`;
