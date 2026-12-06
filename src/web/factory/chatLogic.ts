import type {
  FactoryChatEntry,
  FactoryChatRecords,
  FactoryView,
} from "../../shared/factory.js";
import { firstSentence } from "./logic.js";

export type Draft = FactoryChatRecords["drafts"][number];
export type Proposal = FactoryChatRecords["proposals"][number];
export type Update = FactoryChatRecords["updates"][number];

/** The fewest and most examples an item is filed with (the engine's check). */
export const EXAMPLES_MIN = 5;
export const EXAMPLES_MAX = 15;

// ------------------------------------------------------------------ the timeline

/** One line of the chat as it is drawn, oldest first. */
export type TimelineEntry =
  | { kind: "day"; key: string; label: string }
  | { kind: "owner"; key: string; entry: FactoryChatEntry }
  | { kind: "reply"; key: string; entry: FactoryChatEntry }
  /** The coordinator's updates and the engine's wakes between two messages. */
  | { kind: "quiet"; key: string; updates: Update[]; wakes: number }
  /** An update that asks something of the owner, until the engine settles it. */
  | { kind: "needs"; key: string; update: Update };

const asks = (update: Update) => update.needsOwner && !update.settled;

/** A day's name for its divider: "Today", "Yesterday", or its date. */
export function dayLabel(at: string, now: number): string {
  const day = new Date(at);
  const today = new Date(now);
  const start = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((start(today) - start(day)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return day.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

/** A time of day, as the timeline's rows show it: 07:15. */
export const timeOfDay = (at: string) =>
  new Date(at).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });

const dayKey = (at: string) => {
  const date = new Date(at);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
};

/**
 * The chat's messages and the coordinator's updates in one timeline, by
 * time: a divider where the day changes, the wakes and updates between two
 * messages gathered into one quiet run, and an update that asks something
 * of the owner on its own.
 */
export function timeline(
  entries: FactoryChatEntry[],
  updates: Update[],
  now: number,
): TimelineEntry[] {
  type Dated =
    { at: string; entry: FactoryChatEntry } | { at: string; update: Update };
  const dated: Dated[] = [
    ...entries.map((entry) => ({ at: entry.at, entry })),
    ...updates.map((update) => ({ at: update.at, update })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const out: TimelineEntry[] = [];
  let day = "";
  let quiet: Extract<TimelineEntry, { kind: "quiet" }> | null = null;
  for (const one of dated) {
    if (dayKey(one.at) !== day) {
      day = dayKey(one.at);
      quiet = null;
      out.push({
        kind: "day",
        key: `day:${day}`,
        label: dayLabel(one.at, now),
      });
    }
    if ("update" in one && asks(one.update)) {
      out.push({
        kind: "needs",
        key: `u:${one.update.id}`,
        update: one.update,
      });
      // What comes after it is drawn after it.
      quiet = null;
      continue;
    }
    const isWake = "entry" in one && one.entry.type === "wake";
    if ("update" in one || isWake) {
      if (!quiet) {
        const first =
          "update" in one ? `u${one.update.id}` : `e${one.entry.id}`;
        quiet = { kind: "quiet", key: `q:${first}`, updates: [], wakes: 0 };
        out.push(quiet);
      }
      if ("update" in one) quiet.updates.push(one.update);
      else quiet.wakes += 1;
      continue;
    }
    quiet = null;
    const entry = (one as { entry: FactoryChatEntry }).entry;
    out.push({
      kind: entry.from === "owner" ? "owner" : "reply",
      key: `e:${entry.id}`,
      entry,
    });
  }
  // A run of wakes alone has nothing to read.
  return out.filter((one) => one.kind !== "quiet" || one.updates.length > 0);
}

/** An update's lead (its first sentence) and the rest. */
export function updateParts(text: string): { lead: string; rest: string } {
  const lead = firstSentence(text);
  return { lead, rest: text.slice(lead.length).trim() };
}

/** A quiet run folded to one line: "4 updates · hold cleared, fix queued". */
export function quietSummary(updates: Update[]): string {
  const leads = updates.map((update) =>
    updateParts(update.text)
      .lead.replace(/[.!?]$/, "")
      .toLowerCase(),
  );
  const count = `${updates.length} ${updates.length === 1 ? "update" : "updates"}`;
  return [count, leads.join(", ")].filter(Boolean).join(" · ");
}

/**
 * Whether the coordinator is working on an answer: the last thing said is
 * the owner's (or the engine's wake) and it reached the coordinator or the
 * engine.
 */
export function replying(entries: FactoryChatEntry[]): boolean {
  const last = entries.at(-1);
  return !!last && last.from !== "coordinator" && last.delivered !== null;
}

// --------------------------------------------------------------------- drafts

export const openDrafts = (view: FactoryView): Draft[] =>
  (view.state?.chat.drafts ?? []).filter((draft) => draft.state === "drafting");

/** Whether the owner can add a draft to the line, or what it lacks first. */
export function draftReady(draft: Draft): { ready: boolean; lacks: string } {
  const count = draft.examples.length;
  if (count < EXAMPLES_MIN)
    return {
      ready: false,
      lacks: `${count} of ${EXAMPLES_MIN} examples`,
    };
  if (count > EXAMPLES_MAX)
    return {
      ready: false,
      lacks: `${count} examples, more than ${EXAMPLES_MAX}`,
    };
  return { ready: true, lacks: "" };
}

/** What a draft's row in the strip says it needs next. */
export function draftHint(draft: Draft): string {
  const { ready, lacks } = draftReady(draft);
  if (!ready) return lacks;
  if (draft.screens && draft.mockups.length && !agreedMockup(draft))
    return "Mockup to pick";
  return "Ready to add";
}

export const agreedMockup = (draft: Draft) =>
  draft.mockups.find((mockup) => mockup.agreed) ?? null;

/** The labels its issue is filed with (as the engine's draftIssue gives them). */
export function draftLabels(draft: Draft): string[] {
  const labels = ["factory"];
  if (draft.kind === "bug") labels.push("bug");
  if (draft.kind === "factory") labels.push("factory-fix");
  if (draft.screens) labels.push("screens");
  if (agreedMockup(draft)) labels.push("mockup-agreed");
  return labels;
}

/** The station a filed draft starts at, and with what. */
export function firstStation(draft: Draft): string {
  const agreed = agreedMockup(draft);
  if (agreed) return `Contract, with ${agreed.name} as the binding design`;
  if (draft.screens) return "Mockups";
  return "Contract";
}

export const KIND_NAMES: Record<Draft["kind"], string> = {
  change: "Change",
  bug: "Bug",
  factory: "Factory fix",
};

export const SIZE_NAMES: Record<NonNullable<Draft["size"]>, string> = {
  small: "Small",
  normal: "Normal",
  large: "Large",
};

/** A confirm the engine hasn't taken yet. */
export const isConfirming = (
  view: FactoryView,
  kind: "draft" | "proposal",
  id: string,
) =>
  (view.chat.confirming ?? []).some(
    (one) => one.kind === kind && one.id === id,
  );

// ------------------------------------------------------------------ the canvas

/** What the canvas can show. */
export type Doc =
  | { kind: "draft"; id: string }
  | { kind: "proposal"; id: string }
  | { kind: "item"; id: string }
  | { kind: "interview"; id: string }
  | { kind: "board" }
  | { kind: "turn" };

/** Opens a document: on the canvas, or in a sheet on a phone. */
export type OpenDoc = (doc: Doc) => void;

export const docKey = (doc: Doc) =>
  "id" in doc ? `${doc.kind}:${doc.id}` : doc.kind;

/** The canvas's tabs: the documents opened, newest first, then the board and Your turn. */
export function withDoc(open: Doc[], doc: Doc): Doc[] {
  if (doc.kind === "board" || doc.kind === "turn") return open;
  const key = docKey(doc);
  return [doc, ...open.filter((one) => docKey(one) !== key)].slice(0, 4);
}

// ------------------------------------------------------------- links in a reply

/** The scheme a reply's chips are linked with before they are drawn. */
export const CHIP_SCHEME = "kim-chip:";

/** The document a chip's link opens, or null for an ordinary link. */
export function chipDoc(href: string | undefined, origin: string): Doc | null {
  if (!href) return null;
  if (href.startsWith(CHIP_SCHEME)) {
    const [kind, ...rest] = href.slice(CHIP_SCHEME.length).split("/");
    const id = decodeURIComponent(rest.join("/"));
    if (!id) return null;
    if (kind === "draft" || kind === "proposal" || kind === "item")
      return { kind, id };
    return null;
  }
  // An interview on this site opens on the canvas.
  try {
    const url = new URL(href, origin);
    const match = /^\/s\/([^/]+)\/?$/.exec(url.pathname);
    if (url.origin === origin && match)
      return { kind: "interview", id: decodeURIComponent(match[1]!) };
  } catch {
    return null;
  }
  return null;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A reply's text with each draft, proposal and item it names made a chip's
 * link; code, and the text and address of a link it already has, stay as
 * they are.
 */
export function linkChips(text: string, view: FactoryView): string {
  const state = view.state;
  if (!state) return text;
  const known = new Map<string, string>();
  for (const draft of state.chat.drafts) known.set(draft.id, "draft");
  for (const proposal of state.chat.proposals)
    known.set(proposal.id, "proposal");
  for (const item of state.items) known.set(item.id, "item");
  if (!known.size) return text;
  const names = [...known.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(
    `(?<![\\w/#-])(${names.map(escape).join("|")})(?![\\w-])`,
    "g",
  );
  // Fenced code, inline code and links are left alone.
  const keep =
    /(```[\s\S]*?```|`[^`\n]*`|!?\[[^\]\n]*\]\([^)\n]*\)|<[^>\n]+>)/g;
  return text
    .split(keep)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(
            pattern,
            (id) =>
              `[${id}](${CHIP_SCHEME}${known.get(id)}/${encodeURIComponent(id)})`,
          ),
    )
    .join("");
}
