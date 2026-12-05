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
