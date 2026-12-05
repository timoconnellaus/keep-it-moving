// Which open issues wait on others (issue #70): GitHub's own issue dependencies ("blocked by"),
// never words in a body. An open `factory` issue with an open blocker waits: it isn't fed, and
// `add issue` and `start` refuse it. A blocker counts as closed once an item built from it is
// merged (`deployable` or `done`), so the line never waits on an issue that closes late. Among
// the issues that can go, the one that frees the most waiting issues (counted through chains)
// goes first, after the order's own keys (machine.mjs, order). A cycle of links is reported and
// neither side is fed.
//
// The state keeps the last read (`issueBlocks`): { repo, issues: { "<n>": { title,
// blockedBy: [{ number, state, repo }] } }, error }, so next, start, status and kim plan as feed
// does without asking GitHub. The pure part (issueOrder) is tested directly.

import { sh } from "./context.mjs";

const BLOCKER = "number state repository { nameWithOwner }";

const LIST = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    issues(states: OPEN, labels: ["factory"], first: 100) {
      nodes { number title blockedBy(first: 50) { nodes { ${BLOCKER} } } }
    }
  }
}`;

const ONE = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) { number title blockedBy(first: 50) { nodes { ${BLOCKER} } } }
  }
}`;

const firstLine = (err) =>
  String(err?.stderr || err?.message || err)
    .trim()
    .split("\n")[0] || "unknown error";

function graphql(repo, query, vars = {}) {
  const [owner, name] = String(repo).split("/");
  const args = ["api", "graphql", "-f", `query=${query}`];
  args.push("-f", `owner=${owner}`, "-f", `name=${name}`);
  for (const [k, v] of Object.entries(vars)) args.push("-F", `${k}=${v}`);
  const out = JSON.parse(sh("gh", args));
  if (out?.errors?.length)
    throw new Error(out.errors.map((e) => e.message).join("; "));
  if (!out?.data?.repository) throw new Error("no repository in the answer");
  return out.data.repository;
}

const blockersOf = (node) =>
  (node?.blockedBy?.nodes ?? []).map((b) => ({
    number: Number(b.number),
    state: String(b.state ?? "").toUpperCase() === "CLOSED" ? "CLOSED" : "OPEN",
    repo: b.repository?.nameWithOwner ?? null,
  }));

// Every open factory issue's blockers, in one query: { issues } or { error }.
export function readAllBlockers(repo) {
  try {
    const r = graphql(repo, LIST);
    const issues = {};
    for (const n of r.issues?.nodes ?? [])
      issues[n.number] = { title: n.title ?? "", blockedBy: blockersOf(n) };
    return { issues, error: null };
  } catch (err) {
    return { issues: null, error: firstLine(err) };
  }
}

// One issue's blockers: { entry: { title, blockedBy } } or { error }.
export function readBlockers(repo, n) {
  try {
    const r = graphql(repo, ONE, { number: n });
    if (!r.issue) throw new Error(`no issue #${n}`);
    return {
      entry: { title: r.issue.title ?? "", blockedBy: blockersOf(r.issue) },
      error: null,
    };
  } catch (err) {
    return { entry: null, error: firstLine(err) };
  }
}

// Links issue `n` as blocked by issue `m` on GitHub (REST, by m's numeric id), unless it is
// already. Throws with gh's words when it can't, or when #m is closed (nothing to wait for).
export function addBlocker(repo, n, m) {
  const [id, state] = sh("gh", [
    "api",
    `repos/${repo}/issues/${m}`,
    "--jq",
    '"\\(.id) \\(.state)"',
  ])
    .trim()
    .split(/\s+/);
  if (!/^\d+$/.test(id ?? "")) throw new Error(`issue #${m} has no id (${id})`);
  if (String(state).toLowerCase() === "closed")
    throw new Error(`#${m} is closed: there is nothing to wait for`);
  const now = readBlockers(repo, n);
  if (
    now.entry?.blockedBy.some(
      (b) => b.number === m && (!b.repo || b.repo === repo),
    )
  )
    return;
  sh("gh", [
    "api",
    "-X",
    "POST",
    `repos/${repo}/issues/${n}/dependencies/blocked_by`,
    "-F",
    `issue_id=${id}`,
  ]);
}

// Whether an item built from issue `n` is merged (so the issue counts as closed).
export const builtByItem = (items, n) =>
  Object.values(items ?? {}).some(
    (i) => i.source?.issue === n && ["deployable", "done"].includes(i.station),
  );

export const blockerLabel = (b, repo) =>
  b.repo && repo && b.repo !== repo ? `${b.repo}#${b.number}` : `#${b.number}`;

// The blockers of an entry that still hold it: open on GitHub, and (in this repository) not
// built by a merged item.
export function openBlockers(entry, items, repo) {
  return (entry?.blockedBy ?? []).filter(
    (b) =>
      b.state === "OPEN" &&
      !((!b.repo || !repo || b.repo === repo) && builtByItem(items, b.number)),
  );
}

// The plan from the links (pure): `waits` ({ <n>: "waits on #16, #22" } for each issue with an
// open blocker), `blockedBy` ({ <n>: [16, 22] }, this repository's), `cycles` (each a list of
// issue numbers whose links go round), and `unblocks` ({ <n>: how many waiting issues it frees,
// through chains }).
export function issueOrder(blocks) {
  const issues = blocks?.issues ?? {};
  const repo = blocks?.repo ?? null;
  const items = blocks?.items ?? {};
  const waits = {};
  const blockedBy = {};
  const edges = new Map();
  for (const [k, entry] of Object.entries(issues)) {
    const n = Number(k);
    const open = openBlockers(entry, items, repo);
    if (!open.length) continue;
    waits[n] = `waits on ${open.map((b) => blockerLabel(b, repo)).join(", ")}`;
    const local = open.filter((b) => !b.repo || !repo || b.repo === repo);
    blockedBy[n] = local.map((b) => b.number);
    edges.set(
      n,
      local.map((b) => b.number).filter((m) => issues[m] !== undefined),
    );
  }
  // Cycles: the strongly connected parts of the links with more than one issue, or one linked to
  // itself (Tarjan).
  const cycles = [];
  const index = new Map();
  const low = new Map();
  const stack = [];
  const on = new Set();
  let next = 0;
  const visit = (v) => {
    index.set(v, next);
    low.set(v, next++);
    stack.push(v);
    on.add(v);
    for (const w of edges.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
    }
    if (low.get(v) === index.get(v)) {
      const part = [];
      let w;
      do {
        w = stack.pop();
        on.delete(w);
        part.push(w);
      } while (w !== v);
      if (part.length > 1 || (edges.get(v) ?? []).includes(v))
        cycles.push(part.sort((a, b) => a - b));
    }
  };
  for (const v of [...edges.keys()].sort((a, b) => a - b))
    if (!index.has(v)) visit(v);
  for (const c of cycles)
    for (const n of c)
      waits[n] =
        `${waits[n]} (a cycle: ${[...c, c[0]].map((x) => `#${x}`).join(" → ")})`;
  // What each issue frees: the waiting issues its links reach, backwards, through chains.
  const dependents = new Map();
  for (const [n, bs] of edges)
    for (const b of bs) dependents.set(b, [...(dependents.get(b) ?? []), n]);
  const unblocks = {};
  for (const k of Object.keys(issues)) {
    const start = Number(k);
    const seen = new Set();
    const todo = [...(dependents.get(start) ?? [])];
    while (todo.length) {
      const x = todo.pop();
      if (x === start || seen.has(x)) continue;
      seen.add(x);
      todo.push(...(dependents.get(x) ?? []));
    }
    if (seen.size) unblocks[start] = seen.size;
  }
  return { waits, blockedBy, cycles, unblocks };
}

// The state's links with its items, for issueOrder.
export const linksOf = (s) => ({ ...(s.issueBlocks ?? {}), items: s.items });

// What a queued issue item waits on by its links, or null.
export const linkWaits = (s, item) =>
  item.source?.issue === undefined
    ? null
    : (issueOrder(linksOf(s)).waits[item.source.issue] ?? null);

// Keeps an issue's blockers in the state's links (after add reads them, or `needs-issue` adds
// one), so the plan has them before the next feed reads them all.
export function keepBlockers(s, repo, n, entry) {
  s.issueBlocks = {
    repo,
    error: s.issueBlocks?.error ?? null,
    issues: { ...(s.issueBlocks?.issues ?? {}), [n]: entry },
  };
}
