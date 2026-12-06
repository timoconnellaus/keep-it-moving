// The chat's events from kim (floor.mjs, applyEvents; chat.mjs): the owner's messages and the
// engine's wakes that no coordinator session could take (`chat.message`), the owner's confirm of a
// draft (`draft.confirmed`) and of a proposal (`proposal.confirmed`). Only these change the line
// for the chat: the coordinator prepares, the owner confirms, the engine acts and logs it.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addBlocker } from "./blockers.mjs";
import { listChanges, logChange } from "./changes.mjs";
import {
  chatOf,
  draftIssue,
  newUpdate,
  noteWakes,
  wakeMessage,
  wakeReasons,
} from "./chat.mjs";
import { changeKind, queueCommands } from "./cmd-queue.mjs";
import { gh, P, sh } from "./context.mjs";
import { launchCoordinator } from "./launch.mjs";
import { examplesProblem } from "./plan.mjs";
import { load, peek, save, update } from "./store.mjs";

const now = () => new Date().toISOString();
const firstLine = (err) => String(err?.message ?? err).split("\n")[0];

// Wakes the coordinator with `text`, through kim's chat: kim hands it to the coordinator's
// session, or back to the engine as `chat.message` when none runs. A factory not on kim has no
// chat, and its coordinator is the owner's own session, so nothing is woken.
export function wakeCoordinator(s, { text, item = null }) {
  if (!s.kim?.id) return null;
  sh("kim", [
    "factory",
    "chat",
    s.kim.id,
    "--type",
    "wake",
    ...(item ? ["--item", item] : []),
    "--text",
    text,
  ]);
  return "kim";
}

// What this beat wakes the coordinator for (chat.mjs, wakeReasons): each reason once, all in one
// wake. `findings` are `factory doctor`'s it doesn't repair itself.
export function wakeForBeat({ findings = [] } = {}) {
  const s = load();
  if (!s.kim?.id) return [];
  const changes = listChanges(P.name);
  const reasons = wakeReasons(s, { changes, findings });
  const seenBefore = chatOf(peek()).changeSeen;
  if (reasons.length) {
    wakeCoordinator(s, wakeMessage(reasons));
    console.log(`woke the coordinator: ${reasons.length} reason(s)`);
  }
  noteWakes(s, reasons, { changes });
  if (reasons.length || s.chat.changeSeen !== seenBefore) save(s);
  return reasons;
}

// The owner's messages and the engine's wakes of one batch, for one launch (or resume) of the
// coordinator, with the chat's recent history from the last of them.
export function chatMessages(s, events) {
  const entries = events.flatMap((e) => e.payload?.entries ?? []);
  const recent = events.at(-1)?.payload?.recent ?? [];
  const how = launchCoordinator(s, { entries, recent });
  console.log(
    how === "running"
      ? `the coordinator runs already: kim gives it the chat's ${entries.length} message(s)`
      : `the coordinator (${how}) has the chat's ${entries.length} message(s)`,
  );
  return how;
}

// What `s` changed is saved, and the state as the file then has it goes into `s` in place: after
// writes made under the lock (update) or by a command that loads and saves itself (add), so the
// batch's own later save neither undoes them nor drops what it changed before.
function reload(s) {
  save(s);
  refresh(s);
}

// The state as the file has it, into `s` in place, after a command that loads and saves itself
// (add): it moved this process's base on, so `s`, saved now, would undo what it wrote. Only
// right after a reload, while `s` has nothing of its own to save.
function refresh(s) {
  const fresh = load();
  for (const k of Object.keys(s)) if (!(k in fresh)) delete s[k];
  Object.assign(s, fresh);
}

// A note to the coordinator that something it prepared didn't go through, as an update and a wake.
function tellCoordinator(s, text, item = null) {
  update((d) => {
    newUpdate(chatOf(d), { text: text.slice(0, 2000), item });
  });
  try {
    wakeCoordinator(s, { text, item });
  } catch (err) {
    console.error(`(couldn't wake the coordinator: ${firstLine(err)})`);
  }
}

// The owner's Add to the line on a draft: the engine files one issue (its examples, labels,
// mockups), links the issues it waits behind as its blockers, marks the draft filed, and adds
// the issue to the line (with --force when it waits: it waits queued). A draft whose examples
// don't pass is not filed, and the coordinator is told why.
export function fileDraft(s, payload) {
  const id = String(payload?.draft ?? "");
  const d = chatOf(peek()).drafts.find((x) => x.id === id);
  if (!d)
    return console.log(
      `(draft ${id} confirmed in kim, but the engine has none)`,
    );
  if (d.state !== "drafting")
    return console.log(`(draft ${id} is ${d.state} already)`);
  const issue = draftIssue(d);
  const problem = examplesProblem(`draft ${id}`, issue.body);
  if (problem) {
    tellCoordinator(s, `Draft ${id} (${d.title}) wasn't filed: ${problem}`);
    return console.log(`draft ${id} not filed: ${problem}`);
  }
  const dir = mkdtempSync(join(tmpdir(), "factory-draft-"));
  let n;
  try {
    const body = join(dir, "body.md");
    writeFileSync(body, issue.body);
    const out = gh([
      "issue",
      "create",
      "--title",
      issue.title,
      "--body-file",
      body,
      ...issue.labels.flatMap((l) => ["--label", l]),
    ]);
    n = Number(
      /\/issues\/(\d+)/.exec(out)?.[1] ?? out.trim().match(/(\d+)\s*$/)?.[1],
    );
    if (!Number.isInteger(n) || n < 1)
      throw new Error(`gh issue create said no issue number (${out.trim()})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const unlinked = [];
  for (const m of d.waits)
    try {
      addBlocker(P.repo, n, m);
    } catch (err) {
      unlinked.push(`#${m} (${firstLine(err)})`);
    }
  update((x) => {
    const draft = chatOf(x).drafts.find((y) => y.id === id);
    if (!draft) return;
    draft.state = "filed";
    draft.issue = n;
    draft.updatedAt = now();
  });
  console.log(`draft ${id} filed as #${n} (${issue.labels.join(", ")})`);
  // `add` reads and writes the state itself: what this batch changed goes first, and after it
  // the batch carries on from the file.
  reload(s);
  let added = null;
  try {
    queueCommands.add({ _: ["issue", String(n)], force: d.waits.length > 0 });
    added = `i${n}`;
  } catch (err) {
    console.error(`(#${n} wasn't added to the line: ${firstLine(err)})`);
  }
  refresh(s);
  if (added)
    update((x) => {
      const item = x.items[added];
      if (item)
        item.history = [
          ...(item.history ?? []),
          {
            at: now(),
            event: "filed",
            station: item.station,
            detail: `filed from draft ${id} on the owner's confirm`,
            by: "owner",
          },
        ];
    });
  const notes = [
    ...(unlinked.length
      ? [`its waits weren't linked: ${unlinked.join(", ")}`]
      : []),
    ...(added ? [] : ["it isn't on the line yet: see the engine's log"]),
  ];
  if (notes.length)
    tellCoordinator(
      s,
      `Draft ${id} was filed as #${n}, but ${notes.join("; ")}`,
      added,
    );
  reload(s);
  return n;
}

// The owner's confirm of a proposal: its kind or title changed by the engine, in the item's
// history and the change log, `by` the owner; the proposal marked applied (or failed, with why).
export function applyProposal(s, payload) {
  const id = String(payload?.proposal ?? "");
  const p = chatOf(peek()).proposals.find((x) => x.id === id);
  if (!p)
    return console.log(
      `(proposal ${id} confirmed in kim, but the engine has none)`,
    );
  if (p.state !== "proposed")
    return console.log(`(proposal ${id} is ${p.state} already)`);
  let state = "applied";
  let why = null;
  try {
    if (p.field === "kind") {
      const { from, change } = changeKind(p.item, p.to, {
        why: p.detail ?? `proposal ${id}`,
        by: "owner",
      });
      console.log(
        change
          ? `${p.item} kind ${from} → ${p.to} (change ${change.n}, proposal ${id})`
          : `${p.item} is already ${p.to}`,
      );
    } else if (p.field === "title") retitle(p);
    else throw new Error(`a proposal can't change ${p.field}`);
  } catch (err) {
    state = "failed";
    why = firstLine(err);
    console.error(`(proposal ${id} failed: ${why})`);
  }
  update((x) => {
    const q = chatOf(x).proposals.find((y) => y.id === id);
    if (q) Object.assign(q, { state, ...(why ? { why } : {}) });
  });
  if (why) tellCoordinator(s, `Proposal ${id} failed: ${why}`, p.item);
  reload(s);
  return state;
}

// An item's new title: its issue's on GitHub first, then the item's, in its history and the
// change log.
function retitle(p) {
  const item = peek().items?.[p.item];
  if (!item) throw new Error(`no item ${p.item}`);
  if (item.source?.issue !== undefined)
    gh(["issue", "edit", String(item.source.issue), "--title", p.to]);
  const from = update((x) => {
    const it = x.items[p.item];
    if (!it) throw new Error(`no item ${p.item}`);
    const was = it.title;
    it.title = p.to;
    it.history = [
      ...(it.history ?? []),
      {
        at: now(),
        event: "title",
        station: it.station,
        detail: `title "${was}" → "${p.to}" (owner, proposal ${p.id})${p.detail ? `: ${p.detail}` : ""}`,
        from: was,
        to: p.to,
        by: "owner",
      },
    ];
    return was;
  });
  const change = logChange({
    kind: "item",
    text: `title ${p.item} "${from}" → "${p.to}"`.slice(0, 300),
    project: P.name,
    by: "owner",
  });
  console.log(
    `${p.item} title → ${p.to} (change ${change.n}, proposal ${p.id})`,
  );
}
