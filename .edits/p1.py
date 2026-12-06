def edit(p, pairs):
    s=open(p).read()
    for old,new in pairs:
        assert old in s, (p, old[:80])
        s=s.replace(old,new,1)
    open(p,'w').write(s)

edit('factory/pr-check.mjs', [
('''// Why the PR's head can't take the event''','''// Why an issue item's PR can't take the event, or null when its body has a line `Closes #<issue>`
// (so the merge closes the issue on GitHub too), or `Part of #<issue>` (it builds only part of it,
// and the issue stays open: machine.mjs, partOf). Items with no issue (stage steps, briefs) pass.
export function closesProblem({ issue, type, pr, body }) {
  const n = Number(issue);
  if (!(n > 0)) return null;
  const said = String(body ?? "")
    .split(/\\r?\\n/)
    .some((line) => {
      const m = /^\\s*(?:closes|part of) #(\\d+)\\b/i.exec(line);
      return !!m && Number(m[1]) === n;
    });
  if (said) return null;
  return `PR #${pr}'s body has no line \\`Closes #${n}\\`, so its merge wouldn't close issue #${n}. Nothing was saved: write the PR's text to a new file of your own with a line \\`Closes #${n}\\` (or \\`Part of #${n}\\` when it builds only part of the issue), still ending with its \\`Factory-Item:\\` trailer, run \\`gh pr edit ${pr} --body-file <file>\\`, read it back with \\`gh pr view ${pr}\\`, then send ${type} again`;
}

// Why the PR's head can't take the event'''),
('''export function checkPr({ id, type, pr, sha }) {''','''export function checkPr({ id, type, pr, sha, issue = null }) {'''),
('''    if (wrongBody) return wrongBody;
''','''    if (wrongBody) return wrongBody;
    const noCloses = closesProblem({ issue, type, pr, body: got.body });
    if (noCloses) return noCloses;
'''),
('''// failed). One `gh pr view` serves both.''','''// failed). One `gh pr view` serves both, and an issue item's body says `Closes #<issue>` (#282).'''),
])
edit('factory/cmd-items.mjs', [('''      const problem = checkPr({ id, type, pr: prNumber, sha });''','''      const problem = checkPr({
        id,
        type,
        pr: prNumber,
        sha,
        issue: item.source?.issue ?? null,
      });''')])
