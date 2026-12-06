// The factory chat's engine half (README.md, "The chat and the coordinator"; kim issue #312).
// The owner talks to the coordinator in kim's chat; kim keeps what was said. The engine keeps
// what the coordinator prepares and what it tells the owner, in the state's `chat`:
//
//   drafts     a new item being worked out with the owner: its title, kind, size, screens, the
//              issues it waits behind, its examples, its mockups (agreed and not chosen) and its
//              state (drafting, filed, dropped). Filed only on the owner's confirm, by the engine.
//   proposals  a change to an item on the line (its kind or its title), applied only on the
//              owner's confirm, by the engine, and logged in the item's history and the change log.
//   updates    the coordinator's short note of what it did on its own; one that needs the owner
//              counts in their turn until it is settled.
//   wakes      what the heartbeat already woke the coordinator for, so it wakes it once for each.
//
// Pure where it can be: the commands (cmd-chat.mjs) and the events (floor.mjs) do the writing.

export const CHAT_CAPS = {
  drafts: 100,
  proposals: 100,
  updates: 200,
  wakes: 500,
  examples: 15,
  mockups: 20,
};
export const DRAFT_KINDS = ["change", "bug", "factory"];
export const DRAFT_SIZES = ["small", "normal", "large"];
export const PROPOSAL_FIELDS = ["kind", "title"];

// The state's chat records, made when missing.
export function chatOf(s) {
  const c = (s.chat ??= {});
  c.drafts ??= [];
  c.proposals ??= [];
  c.updates ??= [];
  c.wakes ??= {};
  c.next ??= {};
  return c;
}

// The next id of a kind of record: d1, d2... for drafts, p1 for proposals, u1 for updates.
export function nextId(c, prefix) {
  c.next[prefix] = (c.next[prefix] ?? 0) + 1;
  return `${prefix}${c.next[prefix]}`;
}

// Keeps the newest `n` of a list (records are appended, oldest first).
const capped = (list, n) => (list.length > n ? list.slice(-n) : list);

const now = () => new Date().toISOString();

// A draft's fields from the command's flags, checked. `f` is the parsed flags; `files` reads an
// examples or data file. Returns the fields given (only those), or throws naming what is wrong.
export function draftFields(f, { read } = {}) {
  const out = {};
  if (typeof f.title === "string") {
    const t = f.title.trim();
    if (!t || t.length > 300)
      throw new Error("--title must be 1 to 300 characters");
    out.title = t;
  } else if (f.title === true)
    throw new Error("--title needs the draft's title");
  if (f.kind !== undefined) {
    if (!DRAFT_KINDS.includes(f.kind))
      throw new Error(`--kind is ${DRAFT_KINDS.join(", ")}`);
    out.kind = f.kind;
  }
  if (f.size !== undefined) {
    if (!DRAFT_SIZES.includes(f.size))
      throw new Error(`--size is ${DRAFT_SIZES.join(", ")}`);
    out.size = f.size;
  }
  if (f.screens) out.screens = true;
  if (f["no-screens"]) out.screens = false;
  if (f.waits !== undefined) {
    const list = String(f.waits === true ? "" : f.waits)
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((x) => Number(String(x).replace(/^#/, "")));
    if (list.some((n) => !Number.isInteger(n) || n < 1))
      throw new Error("--waits is a list of issue numbers: --waits 12,14");
    out.waits = [...new Set(list)].slice(0, 50);
  }
  if (f["examples-file"] !== undefined) {
    const examples = parseDraftExamples(read(String(f["examples-file"])));
    if (examples.length > CHAT_CAPS.examples)
      throw new Error(
        `${examples.length} examples is too many for one item: split it into drafts of 5 to 15`,
      );
    out.examples = examples;
  }
  if (f["data-file"] !== undefined)
    out.data = read(String(f["data-file"]))
      .split("\n")
      .map((l) => l.replace(/^\s*[-*+]\s+/, "").trim())
      .filter(Boolean)
      .slice(0, 50);
  return out;
}

// The examples in a file: each list item or line that begins "Given", without its bullet or
// number, joined with the lines that continue it.
export function parseDraftExamples(text) {
  const out = [];
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(?:[-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line);
    const body = (m ? m[1] : line).trim();
    if (/^(?:[*_]{1,3}\s*)?given\b/i.test(body)) out.push(body.slice(0, 2000));
    else if (out.length && !m)
      out[out.length - 1] = `${out.at(-1)} ${body}`.slice(0, 2000);
  }
  return out;
}

// A draft's mockups after `--mockup <name>` (once or more: each added, not chosen) and
// `--agree <name>` (that one agreed, every other not chosen; at most one is agreed).
export function withMockups(mockups, { add = [], agree = null } = {}) {
  let out = [...mockups];
  for (const name of [].concat(add).filter((x) => typeof x === "string"))
    if (!out.some((m) => m.name === name)) out.push({ name, agreed: false });
  if (typeof agree === "string") {
    if (!out.some((m) => m.name === agree))
      out.push({ name: agree, agreed: false });
    out = out.map((m) => ({ ...m, agreed: m.name === agree }));
  }
  return out.slice(0, CHAT_CAPS.mockups);
}

export function newDraft(c, fields, at = now()) {
  if (!fields.title) throw new Error("a new draft needs --title");
  const draft = {
    id: nextId(c, "d"),
    title: fields.title,
    kind: fields.kind ?? "change",
    size: fields.size ?? null,
    screens: fields.screens ?? false,
    waits: fields.waits ?? [],
    examples: fields.examples ?? [],
    data: fields.data ?? [],
    mockups: fields.mockups ?? [],
    state: "drafting",
    issue: null,
    at,
    updatedAt: at,
  };
  c.drafts = capped([...c.drafts, draft], CHAT_CAPS.drafts);
  return draft;
}

// A draft still being drafted, by id, or a refusal naming its state.
export function openDraft(c, id) {
  const d = c.drafts.find((x) => x.id === id);
  if (!d) throw new Error(`no draft ${id}`);
  if (d.state !== "drafting")
    throw new Error(
      `draft ${id} is ${d.state}${d.issue ? ` (#${d.issue})` : ""}: it can't change`,
    );
  return d;
}

// The issue a confirmed draft is filed as: its title, labels and body. The body has its
// examples as a numbered list (what `factory add issue` checks), its size, its data lines for a
// screens issue, and its mockups, the agreed one and those not chosen.
export function draftIssue(d) {
  const labels = ["factory"];
  if (d.kind === "bug") labels.push("bug");
  if (d.kind === "factory") labels.push("factory-fix");
  if (d.screens) labels.push("screens");
  const agreed = d.mockups.find((m) => m.agreed);
  if (agreed) labels.push("mockup-agreed");
  const lines = [
    "## Examples",
    "",
    ...d.examples.map((e, k) => `${k + 1}. ${e}`),
  ];
  if (d.size) lines.push("", `Size: ${d.size}`);
  if (d.screens && d.data?.length)
    lines.push("", "## Data", "", ...d.data.map((x) => `- ${x}`));
  if (d.mockups.length) {
    lines.push("", "## Mockups", "");
    if (agreed) lines.push(`- Agreed: ${agreed.name}`);
    for (const m of d.mockups.filter((x) => !x.agreed))
      lines.push(`- Not chosen: ${m.name}`);
  }
  if (d.waits.length)
    lines.push("", `Waits behind: ${d.waits.map((n) => `#${n}`).join(", ")}`);
  lines.push(
    "",
    `Filed by the factory from draft ${d.id}, on the owner's confirm.`,
  );
  return { title: d.title, labels, body: `${lines.join("\n")}\n` };
}

export function newProposal(c, { item, field, to, detail = null }, at = now()) {
  const p = {
    id: nextId(c, "p"),
    item,
    field,
    to,
    detail,
    state: "proposed",
    at,
  };
  c.proposals = capped([...c.proposals, p], CHAT_CAPS.proposals);
  return p;
}

export function newUpdate(
  c,
  { text, item = null, needsOwner = false },
  at = now(),
) {
  const u = { id: nextId(c, "u"), at, text, item, needsOwner, settled: false };
  c.updates = capped([...c.updates, u], CHAT_CAPS.updates);
  return u;
}

// What the heartbeat wakes the coordinator for (README, "The chat and the coordinator"), from
// the state as this beat left it: each reason once, by its key. `changes` is the change log;
// `findings` are `factory doctor`'s (when the engine has it). Returns the new reasons, each
// { key, item, text }, without recording them (noteWakes does).
export function wakeReasons(s, { changes = [], findings = [] } = {}) {
  const c = chatOf(s);
  const out = [];
  const add = (key, item, text) => {
    if (!c.wakes[key] && !out.some((x) => x.key === key))
      out.push({ key, item, text });
  };
  for (const item of Object.values(s.items ?? {})) {
    if (["done", "dropped", "deployable"].includes(item.station)) continue;
    const w = item.waiting;
    // A hold that is the coordinator's: a spec hold (not one off the feed, which is GitHub's).
    if (w?.class === "spec" && w.reason !== "off-feed")
      add(
        `hold:${item.id}:${w.since ?? ""}`,
        item.id,
        `${item.id} is held for you (spec): ${w.reason}`,
      );
    // A queued item that can't start: its spec waits on a step not yet built.
    const last = item.history?.at(-1);
    if (item.station === "queued" && last?.event === "spec-waits")
      add(
        `queued:${item.id}:${last.detail ?? ""}`,
        item.id,
        `${item.id} is queued and can't start: ${last.detail ?? "its spec waits"}`,
      );
  }
  // A retro's fix issue, once the retro has filed it.
  for (const item of Object.values(s.items ?? {}))
    if (Number.isInteger(item.retro?.issue))
      add(
        `retro:${item.id}:${item.retro.issue}`,
        item.id,
        `${item.id}'s retro filed fix issue #${item.retro.issue} (${item.retro.cause ?? "no cause"})`,
      );
  // A merged engine change: an engine install in the change log newer than the last one seen
  // (the first beat only notes where the log is, so the old ones wake nothing).
  const engine = changes.filter(
    (ch) => ch.kind === "engine" && Number.isInteger(ch.n),
  );
  const seen = c.changeSeen ?? Math.max(0, ...engine.map((ch) => ch.n));
  for (const ch of engine)
    if (ch.n > seen)
      add(`change:${ch.n}`, null, `engine change ${ch.n}: ${ch.text}`);
  for (const f of findings)
    add(
      `doctor:${f.invariant}:${f.item ?? ""}:${f.detail}`,
      f.item ?? null,
      `factory doctor: ${f.detail} (repair: ${f.repair})`,
    );
  return out;
}

// Records reasons as woken, keeping the newest CHAT_CAPS.wakes, and the change log's last
// number as seen.
export function noteWakes(s, reasons, { changes = [], at = now() } = {}) {
  const c = chatOf(s);
  const last = Math.max(
    0,
    ...changes.map((ch) => ch.n).filter(Number.isInteger),
  );
  c.changeSeen = Math.max(c.changeSeen ?? 0, last);
  for (const r of reasons) c.wakes[r.key] = at;
  const keys = Object.entries(c.wakes).sort((a, b) =>
    String(a[1]).localeCompare(String(b[1])),
  );
  if (keys.length > CHAT_CAPS.wakes)
    c.wakes = Object.fromEntries(keys.slice(-CHAT_CAPS.wakes));
}

// The wake's text, one line a reason, and its item when there is one.
export function wakeMessage(reasons) {
  const items = [...new Set(reasons.map((r) => r.item).filter(Boolean))];
  return {
    item: items.length === 1 ? items[0] : null,
    text: reasons
      .map((r) => `- ${r.text}`)
      .join("\n")
      .slice(0, 4000),
  };
}

// What a coordinator's session may run of `factory` (factory.mjs): the rest is the owner's, or
// the engine's on the owner's confirm. `event` only for a hold's resolve or reclass, and `line`
// only to stop it.
export const COORDINATOR_COMMANDS = [
  "status",
  "where",
  "queue",
  "next",
  "start",
  "launch",
  "feed",
  "reconcile",
  "install-now",
  "line",
  "changes",
  "change",
  "measures",
  "rework",
  "action",
  "config",
  "event",
  "draft",
  "propose",
  "update",
];
export function coordinatorRefusal(cmd, rest = []) {
  if (!COORDINATOR_COMMANDS.includes(cmd)) {
    const why =
      cmd === "merge"
        ? "the heartbeat merges what is verified and green"
        : cmd === "add"
          ? "a new item is a draft (factory draft), filed by the engine on the owner's confirm"
          : cmd === "kind"
            ? "propose it (factory propose <id> --kind <k>): the engine applies it on the owner's confirm"
            : "it is the owner's, in kim";
    return `the coordinator may not run factory ${cmd}: ${why}`;
  }
  if (cmd === "event" && !["resolve", "reclass"].includes(String(rest[1])))
    return "the coordinator sends only a hold's resolve or reclass: a gate is the owner's to answer, in kim";
  if (cmd === "line" && rest[0] !== "stop")
    return "the coordinator may only stop the line: running it again is the owner's, in kim";
  return null;
}
