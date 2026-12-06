// The coordinator's commands for kim's chat (chat.mjs; README, "The chat and the coordinator"):
// its drafts of new items, its proposals for items on the line, and its updates. Each writes the
// state's `chat` under the lock; the engine files a draft and applies a proposal only on the
// owner's confirm in kim (floor.mjs, applyEvents).

import { readFileSync } from "node:fs";
import {
  chatOf,
  draftFields,
  newDraft,
  newProposal,
  newUpdate,
  openDraft,
  PROPOSAL_FIELDS,
  withMockups,
} from "./chat.mjs";
import { ITEM_KINDS } from "./cmd-queue.mjs";
import { FINISHED } from "./machine.mjs";
import { peek, update } from "./store.mjs";

const read = (f) => readFileSync(f, "utf8");
const show = (x) => console.log(JSON.stringify(x, null, 2));

export const chatCommands = {
  // factory draft new --title <t> [--kind bug|change|factory] [--size small|normal|large]
  //   [--screens] [--waits 12,14] [--examples-file <f>] [--data-file <f>] [--mockup <name>]...
  //   [--agree <name>]
  // factory draft set <id> (the same flags) | drop <id> | show [<id>]
  draft(f) {
    const [what, id] = f._.map(String);
    if (what === "show") {
      const c = chatOf(peek());
      return show(id ? (c.drafts.find((d) => d.id === id) ?? null) : c.drafts);
    }
    if (!["new", "set", "drop"].includes(what))
      throw new Error("factory draft new|set <id>|drop <id>|show [<id>]");
    const fields = what === "drop" ? {} : draftFields(f, { read });
    const mockups = { add: f.mockup ?? [], agree: f.agree ?? null };
    const draft = update((s) => {
      const c = chatOf(s);
      if (what === "new")
        return newDraft(c, {
          ...fields,
          mockups: withMockups([], mockups),
        });
      const d = openDraft(c, id);
      if (what === "drop") d.state = "dropped";
      else
        Object.assign(d, fields, { mockups: withMockups(d.mockups, mockups) });
      d.updatedAt = new Date().toISOString();
      return d;
    });
    console.log(
      `draft ${draft.id} ${what === "new" ? "made" : what === "drop" ? "dropped" : "changed"}: ${draft.title} (${draft.kind}, ${draft.examples.length} examples)`,
    );
  },

  // factory propose <id> --kind <bug|change|factory> | --title <t> [--detail <why>]
  propose(f) {
    const id = f._[0] === undefined ? null : String(f._[0]);
    const field = PROPOSAL_FIELDS.find((k) => typeof f[k] === "string");
    if (!id || !field)
      throw new Error(
        "factory propose <id> --kind <bug|change|factory> | --title <t> [--detail <why>]",
      );
    const to = String(f[field]).trim();
    if (field === "kind" && !ITEM_KINDS.includes(to))
      throw new Error(`--kind is ${ITEM_KINDS.join(", ")}`);
    if (field === "title" && (!to || to.length > 300))
      throw new Error("--title must be 1 to 300 characters");
    const p = update((s) => {
      const item = s.items[id];
      if (!item) throw new Error(`no item ${id}`);
      if (FINISHED.includes(item.station))
        throw new Error(`${id} is ${item.station}: nothing to change`);
      return newProposal(chatOf(s), {
        item: id,
        field,
        to,
        detail: typeof f.detail === "string" ? f.detail.slice(0, 2000) : null,
      });
    });
    console.log(
      `proposal ${p.id}: ${id}'s ${field} → ${to}, for the owner to confirm in kim`,
    );
  },

  // factory update "<text>" [--item <id>] [--needs-owner] | factory update --settle <id>
  update(f) {
    if (typeof f.settle === "string") {
      const u = update((s) => {
        const u = chatOf(s).updates.find((x) => x.id === f.settle);
        if (!u) throw new Error(`no update ${f.settle}`);
        u.settled = true;
        return u;
      });
      return console.log(`update ${u.id} settled`);
    }
    const text = f._.map(String).join(" ").trim();
    if (!text || text.length > 2000)
      throw new Error(
        'factory update "<what you did, in a line>" [--item <id>] [--needs-owner]',
      );
    const item = typeof f.item === "string" ? f.item : null;
    const u = update((s) => {
      if (item && !s.items[item]) throw new Error(`no item ${item}`);
      return newUpdate(chatOf(s), {
        text,
        item,
        needsOwner: f["needs-owner"] === true,
      });
    });
    console.log(
      `update ${u.id}${u.needsOwner ? " (in the owner's turn until settled)" : ""}`,
    );
  },
};
