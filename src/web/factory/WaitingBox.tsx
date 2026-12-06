import { useId, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type {
  FactoryDecision,
  FactoryGate,
  FactoryView,
  FactoryWaiting,
} from "../../shared/factory.js";
import { choiceReady, decisionWord, gateUrl } from "./logic.js";
import { Decided, noteDecided, OutIcon, undoable } from "./parts.js";
import { send, sealText } from "./useFactory.js";

/** One choice in the box: what its button says, and what Send posts for it. */
interface BoxOption {
  id: string;
  label: string;
  detail: string | null;
  mark: string | null;
  needsComment: boolean;
  body: { decision: FactoryDecision["decision"]; option?: string };
}

/** The choices a gate offers in the box, and the one selected to start with. */
function boxOptions(gate: FactoryGate): {
  options: BoxOption[];
  start: string | null;
} {
  if (gate.decision) {
    const options = gate.decision.options.map((option) => ({
      id: option.id,
      label: option.label,
      detail: option.detail || null,
      mark: option.primary ? "Recommended" : null,
      needsComment: option.needsComment,
      body: { decision: "choose" as const, option: option.id },
    }));
    return {
      options,
      start: gate.decision.options.find((option) => option.primary)?.id ?? null,
    };
  }
  if (gate.type === "mockup" && gate.mockup) {
    const rounds = [...gate.mockup.rounds].sort((a, b) => a.round - b.round);
    const round =
      rounds.find((known) => known.round === gate.round) ?? rounds.at(-1)!;
    return {
      options: round.options.map((option) => ({
        id: option.id,
        label: option.label,
        detail: option.title,
        mark: round.pick === option.id ? "Critic's pick" : null,
        needsComment: false,
        body: { decision: "pick" as const, option: option.id },
      })),
      start: round.pick,
    };
  }
  return {
    options: [
      {
        id: "approve",
        label: "Approve",
        detail: "The walkthrough is right: the item carries on.",
        mark: null,
        needsComment: false,
        body: { decision: "approve" },
      },
      {
        id: "changes",
        label: "Send back with a comment",
        detail: "Say what to change: the builder gets it.",
        mark: null,
        needsComment: true,
        body: { decision: "changes" },
      },
    ],
    start: null,
  };
}

/** What a decision did, for the box once it is made. */
function decidedText(decision: FactoryDecision, gate: FactoryGate): string {
  if (decision.decision === "approve")
    return "You approved the walkthrough. The factory carries on from there.";
  if (decision.decision === "changes")
    return "You sent it back with your comment.";
  if (decision.decision === "choose")
    return `You chose “${decisionWord(decision, gate)}”. The factory carries on from there.`;
  if (decision.decision === "pick" && decision.option) {
    const option = gate.mockup?.rounds
      .find((round) => round.round === decision.round)
      ?.options.find((known) => known.id === decision.option);
    const label = option?.label ?? decision.option.toUpperCase();
    return `You chose ${label}${option?.title ? `, “${option.title}”` : ""}. The factory carries on from there.`;
  }
  return `${decisionWord(decision, gate)}. The factory carries on from there.`;
}

/**
 * The Waiting-for-you box on an item's sheet and page: the question, why it
 * waits, and the gate's choices, answered in place with a comment and Send.
 * Once sent it shows what was decided, with Undo while the server allows.
 */
export function WaitingBox({
  view,
  waiting,
  gate,
  decision,
}: {
  view: FactoryView;
  /** Why the item waits; gone once the decision is made. */
  waiting: FactoryWaiting | undefined;
  gate: FactoryGate | undefined;
  /** The owner's decision on the gate's round, once made. */
  decision: FactoryDecision | undefined;
}) {
  const [sent, setSent] = useState<FactoryDecision | null>(null);
  // Set when Undo's ten seconds run out: the box goes (the item's gates list keeps the answer).
  const [over, setOver] = useState(false);
  const done = decision ?? sent;
  const reason = waiting?.reason;
  const question = gate?.decision?.question;
  if (gate && done) {
    if (over || !undoable(done)) return null;
    // Answered: no longer waiting, so a plain panel with its own heading.
    return (
      <section
        className="waiting-box waiting-box-answered"
        aria-label="Waiting for you"
      >
        <h2 className="waiting-box-head">Your answer</h2>
        {question && <p className="waiting-box-question">{question}</p>}
        <div className="waiting-box-decided">
          <Decided
            view={view}
            decision={done}
            text={decidedText(done, gate)}
            onUndone={() => setSent(null)}
            onOver={() => setOver(true)}
          />
        </div>
      </section>
    );
  }
  return (
    <section className="waiting-box" aria-label="Waiting for you">
      <h2 className="waiting-box-head">Waiting for you</h2>
      {question && <p className="waiting-box-question">{question}</p>}
      {reason && reason !== question && (
        <p className="waiting-box-reason">{reason}</p>
      )}
      {gate?.decision?.context && (
        <details className="waiting-box-report">
          <summary>Full report</summary>
          <div className="md">
            <Markdown remarkPlugins={[remarkGfm]}>
              {gate.decision.context}
            </Markdown>
          </div>
        </details>
      )}
      {gate && gate.status === "open" && (
        <Answer view={view} gate={gate} onSent={setSent} />
      )}
    </section>
  );
}

function Answer({
  view,
  gate,
  onSent,
}: {
  view: FactoryView;
  gate: FactoryGate;
  onSent: (decision: FactoryDecision) => void;
}) {
  const { options, start } = boxOptions(gate);
  const [picked, setPicked] = useState<string | null>(start);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const commentId = useId();
  const hintId = useId();
  const chosen = options.find((option) => option.id === picked) ?? null;
  const { ready, missing } = choiceReady(
    chosen && { ...chosen, primary: false },
    comment,
  );
  const needed = Boolean(chosen?.needsComment && !comment.trim());

  const decide = async () => {
    if (!chosen || !ready) return;
    const text = comment.trim();
    setBusy(true);
    setError("");
    try {
      const decision = await send<FactoryDecision>(
        view.id,
        "POST",
        `gates/${encodeURIComponent(gate.id)}/decision`,
        {
          ...chosen.body,
          ...(text ? { comment: await sealText(view, text) } : {}),
        },
      );
      noteDecided(decision);
      onSent(decision);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  // A walkthrough's or mockup's comment goes to the builder; a decision's to the factory.
  const forBuilder = !gate.decision;
  const link =
    gate.type === "video"
      ? "Open the walkthrough"
      : gate.type === "mockup"
        ? "Open the mockups"
        : null;

  return (
    <div className="waiting-box-answer">
      <div className="waiting-box-options" role="group" aria-label="Options">
        {options.map((option) => {
          const selected = option.id === chosen?.id;
          return (
            <button
              key={option.id}
              type="button"
              className={`choice-card waiting-box-option${selected ? " selected" : ""}`}
              aria-pressed={selected}
              onClick={() => {
                setPicked(option.id);
                setError("");
              }}
            >
              <span className="decision-option-top">
                <b>{option.label}</b>{" "}
                {option.mark && (
                  <span className="default-mark">{option.mark}</span>
                )}
              </span>{" "}
              {option.detail && (
                <span className="decision-option-detail">{option.detail}</span>
              )}
            </button>
          );
        })}
      </div>
      {link && (
        <a className="waiting-box-link" href={gateUrl(view.id, gate.id)}>
          {link} <OutIcon />
        </a>
      )}
      <label htmlFor={commentId} className="answer-label">
        Comment{" "}
        <span>
          {chosen?.needsComment
            ? forBuilder
              ? "required: say what to change, for the builder"
              : "required: say why, for the factory"
            : `optional, goes to the ${forBuilder ? "builder" : "factory"} with your choice`}
        </span>
      </label>
      <textarea
        id={commentId}
        className="field"
        rows={3}
        maxLength={5000}
        required={chosen?.needsComment ?? false}
        aria-describedby={hintId}
        placeholder={`Anything the ${forBuilder ? "builder" : "factory"} should know`}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
      />
      <p
        id={hintId}
        className={`hint${error || needed ? " error" : ""}`}
        role={error ? "alert" : undefined}
      >
        {error ||
          (needed
            ? `A comment is needed for “${chosen!.label}”.`
            : missing || "You can undo for ten seconds after sending.")}
      </p>
      <button
        type="button"
        className="submit waiting-box-send"
        disabled={busy || !ready}
        onClick={() => void decide()}
      >
        Send
      </button>
    </div>
  );
}
