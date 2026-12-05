// Other open PRs that touch an item's files (issue #36). When `built` or `fixed` sends an item to
// verify, the factory asks GitHub which other open PRs change the files the item changes, with
// each file's change type (the REST list of a PR's files: `gh pr list --json files` has no change
// type, and lists a rename only by its new path). A PR that deletes or moves one of them holds
// the item for the owner; one that only edits them is named in the verifier's prompt.

import { gh, P, sh } from "./context.mjs";

// From the item's changed files, the other open PRs (each `{ number, files }`, `files` GitHub's
// REST list: `{ filename, status, previous_filename? }`) and the item's own PR number, which is
// left out: `{ holds: [{ pr, verb, files, to? }], edits: [{ pr, files }] }`. A hold's `verb` is
// `deletes` or `moves`; a move's `to` lists the new paths, one per file. A PR that deletes or
// moves one of the item's files is a hold, and isn't also listed as an edit.
export function openPrOverlaps(itemFiles, prs, ownPr = null) {
  const mine = new Set(itemFiles);
  const holds = [];
  const edits = [];
  for (const pr of prs ?? []) {
    const n = Number(pr.number);
    if (ownPr != null && n === Number(ownPr)) continue;
    const deleted = [];
    const moved = [];
    const edited = [];
    for (const f of pr.files ?? []) {
      if (f.status === "removed" && mine.has(f.filename)) deleted.push(f);
      else if (f.status === "renamed" && mine.has(f.previous_filename))
        moved.push(f);
      else if (mine.has(f.filename)) edited.push(f.filename);
    }
    if (deleted.length)
      holds.push({
        pr: n,
        verb: "deletes",
        files: deleted.map((f) => f.filename),
      });
    if (moved.length)
      holds.push({
        pr: n,
        verb: "moves",
        files: moved.map((f) => f.previous_filename),
        to: moved.map((f) => f.filename),
      });
    if (!deleted.length && !moved.length && edited.length)
      edits.push({ pr: n, files: [...new Set(edited)] });
  }
  return { holds, edits };
}

// The hold's reason: one part per deleting or moving PR, joined.
export function overlapReason(holds) {
  return holds
    .map((h) => {
      const what =
        h.verb === "moves"
          ? h.files
              .map((f, i) => (h.to?.[i] ? `${f} (to ${h.to[i]})` : f))
              .join(", ")
          : h.files.join(", ");
      return `PR #${h.pr} ${h.verb} ${what}, which this item changes: wait for it, rebase onto its branch, or drop`;
    })
    .join("; ");
}

// The verifier's line for each PR that only edits the item's files.
export function overlapLines(edits) {
  return (edits ?? []).map(
    (e) =>
      `PR #${e.pr} (open) also changes ${e.files.join(", ")}: check this item's change still fits it.`,
  );
}

// `gh api --paginate` prints one array per page, back to back (`[..][..]`): every element.
export function parsePages(text) {
  const out = [];
  let i = 0;
  const s = String(text ?? "");
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    // Find the end of this JSON value by bracket depth, skipping strings.
    let depth = 0;
    let j = i;
    let inStr = false;
    for (; j < s.length; j++) {
      const c = s[j];
      if (inStr) {
        if (c === "\\") j++;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === "[" || c === "{") depth++;
      else if (c === "]" || c === "}") {
        depth--;
        if (depth === 0) break;
      }
    }
    const v = JSON.parse(s.slice(i, j + 1));
    if (Array.isArray(v)) out.push(...v);
    else out.push(v);
    i = j + 1;
  }
  return out;
}

const firstLine = (e) =>
  String(e?.stderr || e?.message || e)
    .trim()
    .split("\n")[0];

// The check, read from git and GitHub: the item's changed files in its workspace (against
// origin/<main>, no fetch), then the other open PRs and each one's files. Returns the overlaps,
// or `{ error }` with the first line of what failed.
export function readOpenPrOverlaps(item, ownPr = null) {
  let files;
  try {
    files = sh(
      "git",
      ["diff", "--name-only", `origin/${P.mainBranch}...HEAD`],
      { cwd: item.worktree },
    )
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  } catch (e) {
    return { error: firstLine(e) };
  }
  if (!files.length) return { holds: [], edits: [] };
  try {
    const list = JSON.parse(
      gh([
        "pr",
        "list",
        "--state",
        "open",
        "--base",
        P.mainBranch,
        "--json",
        "number,headRefName",
        "--limit",
        "200",
      ]) || "[]",
    );
    const others = list.filter(
      (p) =>
        !(ownPr != null && Number(p.number) === Number(ownPr)) &&
        !(item.branch && p.headRefName === item.branch),
    );
    const prs = others.map((p) => ({
      number: p.number,
      files: parsePages(
        sh("gh", [
          "api",
          `repos/${P.repo}/pulls/${p.number}/files`,
          "--paginate",
        ]),
      ),
    }));
    return openPrOverlaps(files, prs, ownPr);
  } catch (e) {
    return { error: firstLine(e) };
  }
}
