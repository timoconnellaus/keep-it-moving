import { useId, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type {
  FactoryDecision,
  FactoryGate,
  FactoryItem,
  FactoryView,
} from "../../shared/factory.js";
import { AlsoWaiting, GateHeading } from "./Gate.js";
import { choiceReady, chosenOption, decisionFor } from "./logic.js";
import { Decided, noteDecided } from "./parts.js";
import { send, sealText } from "./useFactory.js";

/**
 * The decision gate: an item the factory can't take further on its own
 * (stuck after its bounces, a blocked session). The question, the finding
 * that stopped it, and the options; the owner chooses one, with a comment
 * when the option asks for one.
 */
export function DecisionGate({
  view,
  gate,
  item,
}: {
  view: FactoryView;
  gate: FactoryGate;
  item: FactoryItem | undefined;
}) {
  const asked = gate.decision!;
  const decision = decisionFor(view, gate);
  const open = gate.status === "open" && !decision;

  // The engine's suggestion is chosen to start with, as an interview's default is, unless it
  // needs the owner to say why.
  const [picked, setPicked] = useState<string | null>(
    () => asked.options.find((o) => o.primary && !o.needsComment)?.id ?? null,
  );
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const commentId = useId();
  const hintId = useId();
  const chosen = chosenOption(asked.options, picked);
  const { ready, missing } = choiceReady(chosen, comment);
  const needsComment = chosen?.needsComment ?? false;

  const decide = async () => {
    if (!chosen || !ready) return;
    const text = comment.trim();
    setBusy(true);
    setError("");
    try {
      noteDecided(
        await send<FactoryDecision>(
          view.id,
          "POST",
          `gates/${encodeURIComponent(gate.id)}/decision`,
          {
            decision: "choose",
            option: chosen.id,
            ...(text ? { comment: await sealText(view, text) } : {}),
          },
        ),
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  const labelOf = (id: string | null) =>
    asked.options.find((option) => option.id === id)?.label ?? id ?? "";

  return (
    <>
      <GateHeading view={view} gate={gate} item={item} made="Raised" />
      {gate.summary && <p className="lead">{gate.summary}</p>}
      <div className={`decision-grid${asked.context ? "" : " single"}`}>
        <div className="decision-main">
          <h2 className="decision-question">{asked.question}</h2>
          {asked.context && (
            <section
              className="card decision-context md"
              aria-label="Why it stopped"
            >
              <Markdown remarkPlugins={[remarkGfm]}>{asked.context}</Markdown>
            </section>
          )}
        </div>
        <div className="decision-side">
          <div
            className={`decision-options${open ? "" : " past"}`}
            role="radiogroup"
            aria-label={asked.question}
            aria-disabled={open ? undefined : true}
          >
            {asked.options.map((option) => {
              const selected = open
                ? option.id === chosen?.id
                : decision?.option === option.id;
              return (
                <label
                  key={option.id}
                  className={`choice-card decision-option${selected ? " selected" : ""}`}
                >
                  <input
                    type="radio"
                    name={`decision-${gate.id}`}
                    value={option.id}
                    checked={selected}
                    disabled={!open}
                    onChange={() => {
                      setPicked(option.id);
                      setError("");
                    }}
                  />
                  <span className="decision-option-text">
                    <span className="decision-option-top">
                      <b>{option.label}</b>
                      {option.primary && (
                        <span className="default-mark">Suggested</span>
                      )}
                    </span>
                    {option.detail && (
                      <span className="decision-option-detail">
                        {option.detail}
                      </span>
                    )}
                    {option.needsComment && open && (
                      <span className="decision-option-needs">
                        Needs a comment
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </div>

          {open ? (
            <section
              className="card answer decision-answer"
              aria-label="Your decision"
            >
              <div className="answer-main">
                <label htmlFor={commentId} className="answer-label">
                  Comment{" "}
                  <span>
                    {needsComment
                      ? "required: say why, for the factory"
                      : "optional, goes to the factory with your choice"}
                  </span>
                </label>
                <textarea
                  id={commentId}
                  className="field"
                  rows={3}
                  maxLength={5000}
                  required={needsComment}
                  aria-describedby={hintId}
                  placeholder={
                    needsComment
                      ? "For example: the spec is wrong about the discount rule; follow the PR's reading"
                      : "Anything the factory should know"
                  }
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                />
              </div>
              <div className="answer-actions">
                <button
                  type="button"
                  className="submit big"
                  disabled={busy || !ready}
                  onClick={() => void decide()}
                >
                  {chosen ? chosen.label : "Decide"}
                </button>
              </div>
              <p
                id={hintId}
                className={`hint${error ? " error" : ""}`}
                role={error ? "alert" : undefined}
              >
                {error ||
                  missing ||
                  "You can undo for ten seconds after deciding."}
              </p>
            </section>
          ) : decision ? (
            <section
              className="card answer decision-answer"
              aria-label="Your decision"
            >
              <Decided
                view={view}
                decision={decision}
                text={`You chose “${labelOf(decision.option)}”. The factory carries on from there.`}
              />
              {decision.comment && (
                <p className="round-note">
                  Your comment: <q>{decision.comment}</q>
                </p>
              )}
            </section>
          ) : (
            <p className="hint">This gate is closed.</p>
          )}
        </div>
      </div>
      <AlsoWaiting view={view} gate={gate} />
    </>
  );
}
