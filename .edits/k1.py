def edit(p, pairs):
    s=open(p).read()
    for old,new in pairs:
        assert old in s, (p, old[:80])
        s=s.replace(old,new,1)
    open(p,'w').write(s)

a_old='''// An item's quick retro, once it has a verdict: its cause, the issue it filed, its fix in words,
// the action the owner can apply from kim, and when it was applied. Null before (or without) one.
export function toRetro(retro) {
  if (!retro?.cause) return null;'''
a_new='''// How a retro's fix issue is getting on: its own item (`source.issue`), on the line at its
// station, merged, or not on the line and why (dropped, its add refused, or not added yet).
function followed(n, retroItem, items) {
  const own = items
    .filter((i) => Number(i.source?.issue) === n)
    .sort(
      (a, b) =>
        (a.station === "dropped") - (b.station === "dropped") ||
        String(b.history?.[0]?.at ?? "").localeCompare(
          String(a.history?.[0]?.at ?? ""),
        ),
    )[0];
  if (own && ["done", "deployable"].includes(own.station))
    return { state: "merged", station: own.station, reason: null };
  if (own && own.station !== "dropped")
    return { state: "line", station: own.station, reason: null };
  if (own)
    return {
      state: "off",
      station: null,
      reason: cut(
        `it was dropped${own.history?.at(-1)?.detail ? `: ${own.history.at(-1).detail}` : ""}`,
        500,
      ),
    };
  const said = `fix #${n} wasn't added to the line: `;
  const refused = [
    retroItem?.waiting?.reason,
    ...(retroItem?.history ?? []).map((h) => h.summary).reverse(),
  ]
    .map((t) => String(t ?? ""))
    .find((t) => t.includes(said));
  return {
    state: "off",
    station: null,
    reason: refused
      ? cut(refused.slice(refused.indexOf(said) + said.length), 500)
      : "not added yet",
  };
}

// An item's retro (README.md, "Retros"): what went wrong (`troubles`), and once recorded, its
// cause, the issue it filed (with its page and how it is getting on), its fix in words, the action
// the owner can apply from kim, and when it was applied. Null for an item with no retro and not at
// the Retro station. `item` is the retro's item, `items` every item, `repo` the project's.
export function toRetro(retro, { item = null, items = [], repo = null } = {}) {
  const atRetro = item?.station === "retro";
  if (!retro?.cause && !atRetro) return null;
  const list = Array.isArray(retro?.troubles)
    ? retro.troubles
    : item
      ? troubles(item)
      : [];
  const issue =
    retro?.cause && Number.isInteger(retro.issue) && retro.issue > 0
      ? retro.issue
      : null;
  const shared = {
    troubles: list.map((t) => cut(String(t), 200)),
    url: issue && repo ? `https://github.com/${repo}/issues/${issue}` : null,
    followed: issue ? followed(issue, item, items) : null,
  };
  if (!retro?.cause)
    return {
      ...shared,
      cause: null,
      issue: null,
      fix: null,
      action: null,
      applied: null,
    };'''
edit('factory/kim.mjs', [
(a_old, a_new),
('''  return {
    cause: cut(String(retro.cause), 200),
    issue:
      Number.isInteger(retro.issue) && retro.issue > 0 ? retro.issue : null,''','''  return {
    ...shared,
    cause: cut(String(retro.cause), 200),
    issue,'''),
('''    retro: toRetro(item.retro),''','''    retro: toRetro(item.retro, { item, items, repo }),'''),
('''  merge: "Merge",
  deployable: "Deployable",''','''  merge: "Merge",
  retro: "Retro",
  deployable: "Deployable",'''),
])
