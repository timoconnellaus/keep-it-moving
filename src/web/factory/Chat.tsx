import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import Markdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { FactoryChatEntry, FactoryView } from "../../shared/factory.js";
import {
  CHIP_SCHEME,
  chipDoc,
  docKey,
  draftHint,
  linkChips,
  openDrafts,
  quietSummary,
  replying,
  timeline,
  timeOfDay,
  updateParts,
  withDoc,
  type Doc,
  type Draft,
  type OpenDoc,
  type TimelineEntry,
  type Update,
} from "./chatLogic.js";
import { Canvas, DocSheet } from "./ChatCanvas.js";
import { WaitingAction } from "./Floor.js";
import { DownIcon, RightIcon, Shell, UpIcon } from "./parts.js";
import { send, sealText, useFactory, useNow, usePhone } from "./useFactory.js";

/**
 * The factory chat: the owner and the coordinator, with the coordinator's
 * updates between; and beside it the canvas, where its drafts, proposals,
 * items and interviews open. A phone gets the chat, and a document opens
 * over it.
 */
export function Chat({ factory }: { factory: string }) {
  const page = useFactory(factory);
  const phone = usePhone();
  const [docs, setDocs] = useState<Doc[]>([]);
  const [active, setActive] = useState<string>("board");
  const [sheet, setSheet] = useState<Doc | null>(null);
  const open: OpenDoc = (doc) => {
    if (phone) {
      setSheet(doc);
      return;
    }
    setDocs((now) => withDoc(now, doc));
    setActive(docKey(doc));
  };
  return (
    <Shell
      page={page}
      title="Factory chat"
      crumbs={[{ label: "Chat" }]}
      views="chat"
      className="chat-page"
    >
      {(view) => (
        <div className="fc">
          <ChatPane view={view} open={open} phone={phone} active={active} />
          {!phone && (
            <Canvas
              view={view}
              docs={docs}
              active={active}
              choose={setActive}
              open={open}
            />
          )}
          {phone && sheet && (
            <DocSheet
              key={docKey(sheet)}
              view={view}
              doc={sheet}
              open={open}
              onClose={() => setSheet(null)}
            />
          )}
        </div>
      )}
    </Shell>
  );
}

// ------------------------------------------------------------------ the chat

function ChatPane({
  view,
  open,
  phone,
  active,
}: {
  view: FactoryView;
  open: OpenDoc;
  phone: boolean;
  active: string;
}) {
  const now = useNow(60_000);
  const entries = view.chat.entries;
  const updates = view.state?.chat.updates ?? [];
  const lines = timeline(entries, updates, now);
  const busy = replying(entries);
  const scroller = useRef<HTMLDivElement | null>(null);
  const last = lines.at(-1)?.key;
  // A new line scrolls the chat to it.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [last, busy]);
  return (
    <section className="fc-chat" aria-label="Factory chat">
      <header className="fc-chat-head">
        <h1>Factory chat</h1>
        <span className={`fc-status${busy ? " busy" : ""}`}>
          <span className="fc-status-dot" aria-hidden="true" />
          Coordinator · {busy ? "replying" : "idle"}
        </span>
      </header>
      <DraftStrip view={view} open={open} phone={phone} active={active} />
      <div className="fc-lines" ref={scroller}>
        {lines.map((line) => (
          <Line
            key={line.key}
            line={line}
            view={view}
            open={open}
            phone={phone}
          />
        ))}
        {busy && (
          <div className="fc-typing" role="status" aria-label="Replying">
            <span />
            <span />
            <span />
          </div>
        )}
      </div>
      <Composer view={view} />
    </section>
  );
}

function DraftStrip({
  view,
  open,
  phone,
  active,
}: {
  view: FactoryView;
  open: OpenDoc;
  phone: boolean;
  active: string;
}) {
  const drafts = openDrafts(view);
  const [unfolded, setUnfolded] = useState(!phone);
  if (!drafts.length) return null;
  return (
    <section className="fc-drafts" aria-label="Drafts">
      <button
        type="button"
        className="fc-drafts-head"
        aria-expanded={unfolded}
        onClick={() => setUnfolded(!unfolded)}
      >
        <span className="eyebrow">Drafts</span>
        <span className="fc-drafts-count">{drafts.length}</span>
        {!unfolded && (
          <span className="fc-drafts-first">{drafts[0]!.title}</span>
        )}
        <span className="spacer" />
        {unfolded ? <UpIcon /> : <DownIcon />}
      </button>
      {unfolded &&
        drafts.map((draft) => (
          <DraftRow
            key={draft.id}
            draft={draft}
            on={active === docKey({ kind: "draft", id: draft.id })}
            open={open}
          />
        ))}
    </section>
  );
}

function DraftRow({
  draft,
  on,
  open,
}: {
  draft: Draft;
  on: boolean;
  open: OpenDoc;
}) {
  const hint = draftHint(draft);
  return (
    <button
      type="button"
      className={`fc-draft-row${on ? " on" : ""}`}
      onClick={() => open({ kind: "draft", id: draft.id })}
    >
      <span
        className={`fc-draft-dot${hint === "Ready to add" ? " ready" : ""}`}
        aria-hidden="true"
      />
      <span className="fc-draft-title">{draft.title}</span>
      <span className="fc-draft-hint">
        {hint} · {weekday(draft.updatedAt)}
      </span>
    </button>
  );
}

const weekday = (at: string) =>
  new Date(at).toLocaleDateString("en-GB", { weekday: "short" });

function Line({
  line,
  view,
  open,
  phone,
}: {
  line: TimelineEntry;
  view: FactoryView;
  open: OpenDoc;
  phone: boolean;
}) {
  if (line.kind === "day")
    return (
      <div className="fc-day" role="separator">
        <span>{line.label}</span>
      </div>
    );
  if (line.kind === "owner") return <OwnerMessage entry={line.entry} />;
  if (line.kind === "reply")
    return <Reply entry={line.entry} view={view} open={open} />;
  if (line.kind === "needs")
    return <NeedsYou update={line.update} view={view} open={open} />;
  return (
    <Quiet
      updates={line.updates}
      wakes={line.wakes}
      view={view}
      open={open}
      folded={phone}
    />
  );
}

function OwnerMessage({ entry }: { entry: FactoryChatEntry }) {
  return (
    <div className="fc-owner">
      <p>{entry.text}</p>
      {entry.delivered === null && (
        <span className="fc-owner-note">Not delivered yet</span>
      )}
    </div>
  );
}

/** The coordinator's reply, its drafts, proposals, items and interviews as chips. */
function Reply({
  entry,
  view,
  open,
}: {
  entry: FactoryChatEntry;
  view: FactoryView;
  open: OpenDoc;
}) {
  return (
    <div className="fc-reply">
      <Markdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) =>
          url.startsWith(CHIP_SCHEME) ? url : defaultUrlTransform(url)
        }
        components={{
          a: ({ href, children }) => {
            const doc = chipDoc(href, window.location.origin);
            if (doc)
              return (
                <Chip view={view} doc={doc} open={open}>
                  {children}
                </Chip>
              );
            return (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            );
          },
        }}
      >
        {linkChips(entry.text, view)}
      </Markdown>
    </div>
  );
}

/** A document named in the chat: it opens on the canvas. */
export function Chip({
  view,
  doc,
  open,
  children,
}: {
  view: FactoryView;
  doc: Doc;
  open: OpenDoc;
  children?: ReactNode;
}) {
  const { mark, label, sub } = chipWords(view, doc);
  return (
    <button
      type="button"
      className={`fc-chip fc-chip-${doc.kind}`}
      onClick={() => open(doc)}
    >
      <span className="fc-chip-mark">{mark}</span>
      <span className="fc-chip-text">
        <span className="fc-chip-label">{label ?? children}</span>
        {sub && <span className="fc-chip-sub">{sub}</span>}
      </span>
      <span className="fc-chip-go" aria-hidden="true">
        <RightIcon />
      </span>
    </button>
  );
}

function chipWords(
  view: FactoryView,
  doc: Doc,
): { mark: string; label: string | null; sub: string | null } {
  const state = view.state;
  if (doc.kind === "draft") {
    const draft = state?.chat.drafts.find((one) => one.id === doc.id);
    return {
      mark: "D",
      label: draft?.title ?? doc.id,
      sub: draft
        ? `Draft · ${draft.examples.length} examples${draft.mockups.some((one) => one.agreed) ? " · mockup agreed" : ""}`
        : null,
    };
  }
  if (doc.kind === "proposal") {
    const proposal = state?.chat.proposals.find((one) => one.id === doc.id);
    return {
      mark: proposal?.item ?? doc.id,
      label: proposal
        ? proposal.field === "title"
          ? "New title"
          : `Kind to ${proposal.to}`
        : doc.id,
      sub: "Proposed change",
    };
  }
  if (doc.kind === "item") {
    const item = state?.items.find((one) => one.id === doc.id);
    const station = state?.stations.find((one) => one.id === item?.station);
    return {
      mark: doc.id,
      label: item?.title ?? null,
      sub: station?.label ?? null,
    };
  }
  if (doc.kind === "interview")
    return { mark: "?", label: null, sub: "Interview" };
  return { mark: "", label: null, sub: null };
}

/** An update that asks something of the owner, until the engine settles it. */
function NeedsYou({
  update,
  view,
  open,
}: {
  update: Update;
  view: FactoryView;
  open: OpenDoc;
}) {
  const { lead, rest } = updateParts(update.text);
  // What the item waits at, when it does: its gate's button.
  const gate = update.item
    ? view.waiting.find((thing) => thing.item === update.item && !thing.update)
    : undefined;
  const known = view.state?.items.some((item) => item.id === update.item);
  return (
    <article className="fc-needs" aria-label="Needs you">
      <header>
        <span className="state-badge state-you">Needs you</span>
        <time dateTime={update.at}>{timeOfDay(update.at)}</time>
      </header>
      <p className="fc-needs-lead">{lead}</p>
      {rest && <p className="fc-needs-rest">{rest}</p>}
      {(gate || known) && (
        <div className="fc-needs-actions">
          {gate && <WaitingAction view={view} thing={gate} />}
          {known && update.item && (
            <Chip
              view={view}
              doc={{ kind: "item", id: update.item }}
              open={open}
            >
              Open the item
            </Chip>
          )}
        </div>
      )}
    </article>
  );
}

/** The coordinator's updates between two messages; folded to a line on a phone. */
function Quiet({
  updates,
  wakes,
  view,
  open,
  folded,
}: {
  updates: Update[];
  wakes: number;
  view: FactoryView;
  open: OpenDoc;
  folded: boolean;
}) {
  const [unfolded, setUnfolded] = useState(!folded);
  if (!unfolded)
    return (
      <button
        type="button"
        className="fc-quiet-fold"
        aria-expanded={false}
        onClick={() => setUnfolded(true)}
      >
        <span className="fc-quiet-dot" aria-hidden="true" />
        <span className="fc-quiet-summary">{quietSummary(updates)}</span>
        <DownIcon />
      </button>
    );
  return (
    <section className="fc-quiet" aria-label="Updates">
      {wakes > 1 && (
        <p className="fc-quiet-head">The coordinator woke {wakes} times</p>
      )}
      <ol>
        {updates.map((update) => {
          const { lead, rest } = updateParts(update.text);
          const known = view.state?.items.some(
            (item) => item.id === update.item,
          );
          return (
            <li key={update.id} className="fc-update">
              <time dateTime={update.at}>{timeOfDay(update.at)}</time>
              <div>
                <p>
                  <b>{lead}</b> {rest}
                </p>
                {known && update.item && (
                  <Chip
                    view={view}
                    doc={{ kind: "item", id: update.item }}
                    open={open}
                  />
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Composer({ view }: { view: FactoryView }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const box = useRef<HTMLTextAreaElement | null>(null);
  // The box grows with what is written, to a point.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
  }, [text]);
  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const message = text.trim();
    if (!message || busy) return;
    setBusy(true);
    setError("");
    try {
      await send(view.id, "POST", "chat", {
        text: await sealText(view, message),
      });
      setText("");
    } catch (failed) {
      setError((failed as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void submit();
    }
  };
  return (
    <form className="fc-composer" onSubmit={submit}>
      {error && (
        <p className="hint error" role="alert">
          {error}
        </p>
      )}
      <div className="fc-composer-box">
        <textarea
          ref={box}
          rows={1}
          value={text}
          placeholder="Message the factory"
          aria-label="Message the factory"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKey}
        />
        <button
          type="submit"
          className="fc-send"
          aria-label="Send"
          disabled={busy || !text.trim()}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M12 19V5M5 12l7-7 7 7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
    </form>
  );
}
