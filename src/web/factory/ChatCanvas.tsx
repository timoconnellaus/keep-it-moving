import { useEffect, useRef, useState, type ReactNode } from "react";
import type { FactoryView } from "../../shared/factory.js";
import { relativeTime } from "../overview.js";
import {
  agreedMockup,
  docKey,
  draftLabels,
  draftReady,
  firstStation,
  isConfirming,
  KIND_NAMES,
  SIZE_NAMES,
  type Doc,
  type Draft,
  type OpenDoc,
  type Proposal,
} from "./chatLogic.js";
import { Board, useFold, WaitingAction } from "./Floor.js";
import { ItemView } from "./Item.js";
import { firstSentence, itemUrl, waitingKey, waitingNote } from "./logic.js";
import { ExpandIcon, LeftIcon, NoState } from "./parts.js";
import { send, useNow } from "./useFactory.js";

/** The canvas beside the chat: the documents opened, then the board and Your turn. */
export function Canvas({
  view,
  docs,
  active,
  choose,
  open,
}: {
  view: FactoryView;
  docs: Doc[];
  active: string;
  choose: (key: string) => void;
  open: OpenDoc;
}) {
  const tabs: Doc[] = [...docs, { kind: "board" }, { kind: "turn" }];
  const shown = tabs.find((doc) => docKey(doc) === active) ?? tabs.at(-2)!;
  return (
    <section className="fc-canvas" aria-label="Canvas">
      <div className="fc-tabs" role="tablist" aria-label="Open on the canvas">
        {tabs.map((doc) => {
          const key = docKey(doc);
          const on = key === docKey(shown);
          const { label, waits } = tabWords(view, doc);
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={on}
              className={`fc-tab${on ? " on" : ""}${"id" in doc ? " doc" : ""}`}
              onClick={() => choose(key)}
            >
              {waits && <span className="fc-tab-dot" aria-hidden="true" />}
              <span className="fc-tab-label">{label}</span>
            </button>
          );
        })}
      </div>
      <div className="fc-canvas-body" role="tabpanel">
        <DocBody key={docKey(shown)} view={view} doc={shown} open={open} />
      </div>
    </section>
  );
}

/** A tab's name, and whether it waits for the owner's confirm. */
function tabWords(
  view: FactoryView,
  doc: Doc,
): { label: string; waits: boolean } {
  const chat = view.state?.chat;
  if (doc.kind === "draft") {
    const draft = chat?.drafts.find((one) => one.id === doc.id);
    return {
      label: `Draft · ${draft?.title ?? doc.id}`,
      waits: draft?.state === "drafting",
    };
  }
  if (doc.kind === "proposal") {
    const proposal = chat?.proposals.find((one) => one.id === doc.id);
    return {
      label: `${proposal?.item ?? doc.id} · proposed change`,
      waits: proposal?.state === "proposed",
    };
  }
  if (doc.kind === "item") {
    const item = view.state?.items.find((one) => one.id === doc.id);
    return {
      label: item ? `${item.id} · ${item.title}` : doc.id,
      waits: false,
    };
  }
  if (doc.kind === "interview") return { label: "Interview", waits: false };
  if (doc.kind === "board") return { label: "Board", waits: false };
  return {
    label: `Your turn · ${view.waiting.length}`,
    waits: false,
  };
}

/** A document opened over the chat on a phone, with the way back to it. */
export function DocSheet({
  view,
  doc,
  open,
  onClose,
}: {
  view: FactoryView;
  doc: Doc;
  open: OpenDoc;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    if (typeof element.showModal === "function") element.showModal();
    else element.setAttribute("open", "");
  }, []);
  const { label } = tabWords(view, doc);
  const draft =
    doc.kind === "draft"
      ? view.state?.chat.drafts.find((one) => one.id === doc.id)
      : undefined;
  return (
    <dialog
      ref={dialog}
      className="fc-sheet"
      aria-label={label}
      onClose={onClose}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
    >
      <div className="fc-sheet-bar">
        <button type="button" className="fc-back" onClick={onClose}>
          <LeftIcon /> Chat
        </button>
        <span className="fc-sheet-title">
          {doc.kind === "draft" ? "Draft" : label}
        </span>
        {draft?.state === "drafting" && (
          <span className="state-badge state-you">Not filed</span>
        )}
      </div>
      <DocBody view={view} doc={doc} open={open} />
    </dialog>
  );
}

function DocBody({
  view,
  doc,
  open,
}: {
  view: FactoryView;
  doc: Doc;
  open: OpenDoc;
}) {
  if (doc.kind === "board")
    return view.state ? (
      <div className="fc-doc fc-board">
        <BoardDoc view={view} open={open} />
      </div>
    ) : (
      <NoState />
    );
  if (doc.kind === "turn") return <TurnDoc view={view} open={open} />;
  if (doc.kind === "interview") return <InterviewDoc id={doc.id} />;
  if (doc.kind === "item") {
    const item = view.state?.items.find((one) => one.id === doc.id);
    if (!item) return <Gone what={doc.id} />;
    return (
      <div className="fc-doc">
        <div className="fc-doc-body fc-item">
          <a className="pbtn fc-full" href={itemUrl(view.id, item.id)}>
            <ExpandIcon /> Full page
          </a>
          <ItemView view={view} item={item} />
        </div>
      </div>
    );
  }
  if (doc.kind === "draft") {
    const draft = view.state?.chat.drafts.find((one) => one.id === doc.id);
    return draft ? (
      <DraftDoc view={view} draft={draft} />
    ) : (
      <Gone what={doc.id} />
    );
  }
  const proposal = view.state?.chat.proposals.find((one) => one.id === doc.id);
  return proposal ? (
    <ProposalDoc view={view} proposal={proposal} />
  ) : (
    <Gone what={doc.id} />
  );
}

const Gone = ({ what }: { what: string }) => (
  <div className="fc-doc">
    <div className="fc-doc-body">
      <p className="home-empty">{what} isn't in the factory's state.</p>
    </div>
  </div>
);

function BoardDoc({ view, open }: { view: FactoryView; open: OpenDoc }) {
  const fold = useFold(view.id);
  return (
    <Board view={view} open={(id) => open({ kind: "item", id })} fold={fold} />
  );
}

/** What waits for the owner, as the floor lists it. */
function TurnDoc({ view, open }: { view: FactoryView; open: OpenDoc }) {
  const now = useNow(30_000);
  return (
    <div className="fc-doc">
      <div className="fc-doc-body">
        {!view.waiting.length && (
          <p className="home-empty">Nothing waits for you.</p>
        )}
        <div className="home-list">
          {view.waiting.map((thing) => {
            const item = view.state?.items.find((one) => one.id === thing.item);
            return (
              <div className="home-row" key={waitingKey(thing)}>
                <span className="home-row-main">
                  {item ? (
                    <button
                      type="button"
                      className="home-row-title fc-link"
                      onClick={() => open({ kind: "item", id: item.id })}
                    >
                      {item.title}
                    </button>
                  ) : (
                    <span className="home-row-title">
                      {firstSentence(thing.reason)}
                    </span>
                  )}
                  <span className="home-row-meta">
                    <span className="item-id">{item?.id ?? thing.title}</span>
                    <span>
                      {waitingNote(thing) ?? thing.reason} ·{" "}
                      {relativeTime(thing.since, now)}
                    </span>
                  </span>
                </span>
                {!thing.update && <WaitingAction view={view} thing={thing} />}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** An interview the coordinator started, open beside the chat. */
function InterviewDoc({ id }: { id: string }) {
  const href = `/s/${encodeURIComponent(id)}`;
  return (
    <div className="fc-doc fc-interview">
      <a className="pbtn fc-full" href={href} target="_blank" rel="noreferrer">
        <ExpandIcon /> Full page
      </a>
      <iframe src={href} title="Interview" />
    </div>
  );
}

// --------------------------------------------------------------------- drafts

function DraftDoc({ view, draft }: { view: FactoryView; draft: Draft }) {
  const waits = draft.waits;
  return (
    <article className="fc-doc">
      <div className="fc-doc-body">
        <p className="fc-doc-eyebrow">
          <span className="eyebrow">New item</span>
          <DraftBadge draft={draft} />
        </p>
        <h2 className="fc-doc-title">{draft.title}</h2>
        <dl className="fc-facts">
          <Fact name="Kind">{KIND_NAMES[draft.kind]}</Fact>
          <Fact name="Size">
            {draft.size ? SIZE_NAMES[draft.size] : "Not set"}
          </Fact>
          <Fact name="Screens">{draft.screens ? "Yes" : "No"}</Fact>
          <Fact name="Waits behind">
            {waits.length
              ? waits.map((issue) => (
                  <span key={issue} className="fc-issue">
                    #{issue}
                  </span>
                ))
              : "Nothing"}
          </Fact>
        </dl>
        {draft.mockups.length > 0 && (
          <section className="fc-section" aria-label="Design">
            <h3>Design</h3>
            <ul className="fc-mockups">
              {draft.mockups.map((mockup) => (
                <li
                  key={mockup.name}
                  className={mockup.agreed ? "agreed" : undefined}
                >
                  <span className="fc-mockup-name">{mockup.name}</span>
                  <span
                    className={`state-badge ${mockup.agreed ? "state-agent" : "state-done"}`}
                  >
                    {mockup.agreed ? "Agreed" : "Not chosen"}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section className="fc-section" aria-label="Examples">
          <h3>
            Examples{" "}
            <span className="fc-section-note">{draft.examples.length}</span>
          </h3>
          {draft.examples.length ? (
            <ol className="fc-examples">
              {draft.examples.map((example, index) => (
                <li key={index}>
                  <span className="fc-example-n">{index + 1}</span>
                  <span>{example}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="home-empty">None yet.</p>
          )}
        </section>
      </div>
      <footer className="fc-doc-foot">
        <DraftConfirm view={view} draft={draft} />
      </footer>
    </article>
  );
}

function DraftBadge({ draft }: { draft: Draft }) {
  if (draft.state === "filed")
    return (
      <span className="state-badge state-ok">
        Filed{draft.issue ? ` as #${draft.issue}` : ""}
      </span>
    );
  if (draft.state === "dropped")
    return <span className="state-badge state-done">Dropped</span>;
  return <span className="state-badge state-you">Draft, not filed</span>;
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="fc-fact">
    <dt>{name}</dt>
    <dd>{children}</dd>
  </div>
);

/**
 * A press is pending from the moment it is sent until the engine has the
 * confirm (the view lists it) or has filed it; a refusal is shown.
 */
function useConfirm(view: FactoryView, kind: "draft" | "proposal", id: string) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const confirming = isConfirming(view, kind, id);
  useEffect(() => {
    if (confirming) setSending(false);
  }, [confirming]);
  // The view may say so a moment after the answer.
  useEffect(() => {
    if (!sending) return;
    const timer = setTimeout(() => setSending(false), 5_000);
    return () => clearTimeout(timer);
  }, [sending]);
  const confirm = async () => {
    setSending(true);
    setError("");
    try {
      await send(
        view.id,
        "POST",
        `${kind === "draft" ? "drafts" : "proposals"}/${encodeURIComponent(id)}/confirm`,
      );
    } catch (failed) {
      setSending(false);
      setError((failed as Error).message);
    }
  };
  return { pending: sending || confirming, error, confirm };
}

function DraftConfirm({ view, draft }: { view: FactoryView; draft: Draft }) {
  const { ready, lacks } = draftReady(draft);
  const { pending, error, confirm } = useConfirm(view, "draft", draft.id);
  const [asked, setAsked] = useState(true);
  if (draft.state !== "drafting") return null;
  if (pending)
    return (
      <div className="fc-confirm-bar" role="status">
        <span className="agent-dot busy" aria-hidden="true" />
        Adding it to the line…
      </div>
    );
  if (!ready || !asked)
    return (
      <div className="fc-confirm-bar">
        <button
          type="button"
          className="submit"
          disabled={!ready}
          onClick={() => setAsked(true)}
        >
          Add to the line
        </button>
        {!ready && <span className="hint">{lacks}</span>}
      </div>
    );
  const agreed = agreedMockup(draft);
  return (
    <section className="fc-confirm" aria-label="Add this to the line?">
      <h3>Add this to the line?</h3>
      <dl>
        <div>
          <dt>Files</dt>
          <dd>
            An issue in {view.project?.name ?? view.title}, labelled{" "}
            {draftLabels(draft).join(", ")}
          </dd>
        </div>
        {draft.waits.length > 0 && (
          <div>
            <dt>Waits behind</dt>
            <dd>{draft.waits.map((issue) => `#${issue}`).join(", ")}</dd>
          </div>
        )}
        <div>
          <dt>First station</dt>
          <dd>{firstStation(draft)}</dd>
        </div>
        {agreed && draft.mockups.length > 1 && (
          <div>
            <dt>Not chosen</dt>
            <dd>
              {draft.mockups
                .filter((mockup) => !mockup.agreed)
                .map((mockup) => mockup.name)
                .join(", ")}
            </dd>
          </div>
        )}
      </dl>
      {error && (
        <p className="hint error" role="alert">
          {error}
        </p>
      )}
      <div className="fc-confirm-actions">
        <button type="button" className="submit" onClick={() => void confirm()}>
          Yes, add it
        </button>
        <button type="button" className="pbtn" onClick={() => setAsked(false)}>
          Not yet
        </button>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ proposals

function ProposalDoc({
  view,
  proposal,
}: {
  view: FactoryView;
  proposal: Proposal;
}) {
  const item = view.state?.items.find((one) => one.id === proposal.item);
  const station = view.state?.stations.find((one) => one.id === item?.station);
  const [after, setAfter] = useState(proposal.state === "proposed");
  const title =
    proposal.field === "title" && after ? proposal.to : (item?.title ?? "");
  const kind = proposal.field === "kind" && after ? proposal.to : item?.kind;
  return (
    <article className="fc-doc">
      <div className="fc-doc-body">
        <p className="fc-doc-eyebrow">
          <span className="item-id">{proposal.item}</span>
          {station && (
            <span className="state-badge state-done">{station.label}</span>
          )}
          {kind && (
            <span
              className={`tag kind${proposal.field === "kind" && after ? " fc-changed" : ""}`}
            >
              {kind}
            </span>
          )}
        </p>
        <h2
          className={`fc-doc-title${proposal.field === "title" && after ? " fc-changed" : ""}`}
        >
          {title || proposal.item}
        </h2>
        <div className="fc-proposed">
          <span className="eyebrow">Proposed</span>
          <span className="fc-change-chip">
            {proposal.field === "title"
              ? "Title reworded"
              : `Kind to ${proposal.to}`}
          </span>
          <span className="spacer" />
          {proposal.state === "proposed" && (
            <div className="seg" role="group" aria-label="Show">
              <button
                type="button"
                className={after ? "on" : ""}
                aria-pressed={after}
                onClick={() => setAfter(true)}
              >
                With changes
              </button>
              <button
                type="button"
                className={after ? "" : "on"}
                aria-pressed={!after}
                onClick={() => setAfter(false)}
              >
                As it is now
              </button>
            </div>
          )}
        </div>
        <section className="fc-section" aria-label="The change">
          <h3>{proposal.field === "title" ? "Title" : "Kind"}</h3>
          <div className="fc-diff">
            <p className="fc-diff-old">
              <span className="fc-diff-mark">Now</span>
              <del>
                {(proposal.field === "title" ? item?.title : item?.kind) ??
                  "Not on the line"}
              </del>
            </p>
            <p className="fc-diff-new">
              <span className="fc-diff-mark">After</span>
              <ins>{proposal.to}</ins>
            </p>
          </div>
          {proposal.detail && <p className="fc-detail">{proposal.detail}</p>}
        </section>
      </div>
      <footer className="fc-doc-foot">
        <ProposalConfirm view={view} proposal={proposal} />
      </footer>
    </article>
  );
}

function ProposalConfirm({
  view,
  proposal,
}: {
  view: FactoryView;
  proposal: Proposal;
}) {
  const { pending, error, confirm } = useConfirm(view, "proposal", proposal.id);
  const [asked, setAsked] = useState(true);
  if (proposal.state === "applied")
    return (
      <div className="fc-confirm-bar">
        <span className="state-badge state-ok">Changed</span>
      </div>
    );
  if (proposal.state === "failed")
    return (
      <div className="fc-confirm-bar">
        <span className="state-badge state-fail">Not changed</span>
      </div>
    );
  if (pending)
    return (
      <div className="fc-confirm-bar" role="status">
        <span className="agent-dot busy" aria-hidden="true" />
        Changing {proposal.item}…
      </div>
    );
  if (!asked)
    return (
      <div className="fc-confirm-bar">
        <button type="button" className="submit" onClick={() => setAsked(true)}>
          Change {proposal.item}
        </button>
      </div>
    );
  return (
    <section className="fc-confirm row" aria-label={`Change ${proposal.item}?`}>
      <div className="fc-confirm-words">
        <h3>Change {proposal.item}?</h3>
        <p>
          {proposal.field === "title" ? (
            <>
              Its title becomes <b>{proposal.to}</b>.
            </>
          ) : (
            <>
              Its kind becomes <b>{proposal.to}</b>.
            </>
          )}{" "}
          Nothing has changed yet.
        </p>
        {error && (
          <p className="hint error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="fc-confirm-actions">
        <button type="button" className="submit" onClick={() => void confirm()}>
          Confirm changes
        </button>
        <button type="button" className="pbtn" onClick={() => setAsked(false)}>
          Not yet
        </button>
      </div>
    </section>
  );
}
