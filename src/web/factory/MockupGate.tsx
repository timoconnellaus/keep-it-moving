import { useEffect, useId, useRef, useState } from "react";
import type {
  FactoryDecision,
  FactoryGate,
  FactoryItem,
  FactoryView,
} from "../../shared/factory.js";
import { AlsoWaiting, GateHeading } from "./Gate.js";
import { decisionFor } from "./logic.js";
import { Decided, noteDecided, OutIcon } from "./parts.js";
import { send, sealText, useBlob } from "./useFactory.js";

type Round = NonNullable<FactoryGate["mockup"]>["rounds"][number];
type Option = Round["options"][number];

/** The size a mockup is drawn at before it is scaled into its card. */
const DRAWN = { width: 1280, height: 853 };

/**
 * The mockup gate: a round's options as cards with the critic's scores;
 * the owner builds one, or asks for another round and says what to change.
 */
export function MockupGate({
  view,
  gate,
  item,
}: {
  view: FactoryView;
  gate: FactoryGate;
  item: FactoryItem | undefined;
}) {
  const mockup = gate.mockup!;
  const rounds = [...mockup.rounds].sort((a, b) => a.round - b.round);
  const current =
    rounds.find((round) => round.round === gate.round) ??
    rounds[rounds.length - 1]!;
  const [shownRound, setShownRound] = useState(current.round);
  const round = rounds.find((known) => known.round === shownRound) ?? current;
  const decision = decisionFor(view, gate, round.round);
  const open =
    gate.status === "open" && round === current && !decisionFor(view, gate);

  const [picked, setPicked] = useState<string | null>(null);
  const selected =
    current.options.find((option) => option.id === picked) ??
    current.options.find((option) => option.id === current.pick) ??
    current.options[0]!;
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [hint, setHint] = useState("");
  const [viewing, setViewing] = useState<Option | null>(null);
  const commentField = useRef<HTMLTextAreaElement | null>(null);
  const commentId = useId();
  const lastRound = current.round >= mockup.maxRounds;

  const decide = async (choice: "pick" | "another-round") => {
    const text = comment.trim();
    if (choice === "another-round" && !text) {
      setHint("Say what the next round should change, then ask again.");
      commentField.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    setHint("");
    try {
      noteDecided(
        await send<FactoryDecision>(
          view.id,
          "POST",
          `gates/${encodeURIComponent(gate.id)}/decision`,
          {
            decision: choice,
            ...(choice === "pick" ? { option: selected.id } : {}),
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
  const label = (round: Round, id: string | null) =>
    round.options.find((option) => option.id === id)?.label ?? id ?? "";

  return (
    <>
      <GateHeading
        view={view}
        gate={gate}
        item={item}
        made="Drawn and scored"
      />
      {gate.summary && <p className="lead">{gate.summary}</p>}
      <div className="round-bar">
        <div className="seg" role="group" aria-label="Round">
          {rounds.map((known) => (
            <button
              key={known.round}
              type="button"
              className={known === round ? "on" : ""}
              aria-pressed={known === round}
              onClick={() => setShownRound(known.round)}
            >
              Round {known.round}{" "}
              <span className="seg-num">{known.options.length}</span>
              <span className="sr"> options</span>
            </button>
          ))}
        </div>
        {round.request && (
          <p className="round-note">
            You asked for another round: <q>{round.request}</q>
          </p>
        )}
      </div>

      <div
        className={`options${open ? "" : " past"}`}
        role={open ? "radiogroup" : "group"}
        aria-label={`Round ${round.round} design options`}
      >
        {round.options.map((option) => (
          <OptionCard
            key={`${round.round}-${option.id}`}
            view={view}
            option={option}
            criticsPick={round.pick === option.id}
            selected={
              open
                ? option.id === selected.id
                : decision?.decision === "pick" && decision.option === option.id
            }
            onSelect={open ? () => setPicked(option.id) : undefined}
            onView={() => setViewing(option)}
          />
        ))}
      </div>

      {open ? (
        <section className="card answer" aria-label="Your decision">
          <div className="answer-main">
            <label htmlFor={commentId} className="answer-label">
              Comment{" "}
              <span>optional, goes to the builder with your choice</span>
            </label>
            <textarea
              ref={commentField}
              id={commentId}
              className="field"
              rows={2}
              maxLength={5000}
              placeholder={`For example: ${selected.label}, but keep photos on the first tab`}
              value={comment}
              onChange={(event) => setComment(event.target.value)}
            />
          </div>
          <div className="answer-actions">
            <button
              type="button"
              className="submit big"
              disabled={busy}
              onClick={() => void decide("pick")}
            >
              Build option {selected.label}
            </button>
            <button
              type="button"
              className="pbtn big"
              disabled={busy || lastRound}
              onClick={() => void decide("another-round")}
            >
              Ask for another round
            </button>
          </div>
          <p
            className={`hint${hint || error ? " error" : ""}`}
            role={hint || error ? "alert" : undefined}
          >
            {error ||
              hint ||
              (lastRound
                ? `This is the last round: ${mockup.maxRounds} at most.`
                : `Another round needs a comment saying what to change. ${mockup.maxRounds} rounds at most.`)}
          </p>
        </section>
      ) : decision ? (
        <section className="card answer" aria-label="Your decision">
          <Decided
            view={view}
            decision={decision}
            text={
              decision.decision === "pick"
                ? `Option ${label(round, decision.option)} chosen. The item goes on to be built.`
                : `Round ${decision.round + 1} asked for. You'll be told when the new options are scored.`
            }
          />
          {decision.comment && (
            <p className="round-note">
              Your comment: <q>{decision.comment}</q>
            </p>
          )}
        </section>
      ) : (
        <p className="hint">
          {round === current
            ? "This gate is closed."
            : `Round ${round.round} is kept for reference. None of these was chosen.`}
        </p>
      )}
      <AlsoWaiting view={view} gate={gate} />
      {viewing && (
        <FullSize
          view={view}
          option={viewing}
          onClose={() => setViewing(null)}
        />
      )}
    </>
  );
}

function OptionCard({
  view,
  option,
  criticsPick,
  selected,
  onSelect,
  onView,
}: {
  view: FactoryView;
  option: Option;
  criticsPick: boolean;
  selected: boolean;
  /** Absent in a round that is only for reference. */
  onSelect?: (() => void) | undefined;
  onView: () => void;
}) {
  return (
    <article
      className={`choice-card option${selected ? " selected" : ""}`}
      onClick={(event) => {
        if (!(event.target as HTMLElement).closest(".thumb")) onSelect?.();
      }}
    >
      <div className="option-top">
        <span className="option-key" aria-hidden="true">
          {option.label}
        </span>
        <h3>
          <span className="sr">Option {option.label}: </span>
          {option.title}
        </h3>
        {criticsPick && <span className="default-mark">Critic's pick</span>}
      </div>
      <div className="thumb">
        <Mockup view={view} option={option} />
        <button
          type="button"
          className="thumb-button"
          aria-label={`Open option ${option.label} full size`}
          onClick={onView}
        >
          <span className="thumb-open">
            Open <OutIcon />
          </span>
        </button>
      </div>
      {option.overall !== null && (
        <div className="overall">
          <span className="overall-num">{option.overall.toFixed(1)}</span>
          <span className="overall-of">out of 5 overall</span>
        </div>
      )}
      {option.scores.length > 0 && (
        <dl className="scores">
          {option.scores.map((score) => (
            <div className="score" key={score.criterion}>
              <dt>{score.criterion}</dt>
              <dd>
                <span className="dots5" aria-hidden="true">
                  {Array.from({ length: 5 }, (_, index) => (
                    <i
                      key={index}
                      className={index < Math.round(score.score) ? "on" : ""}
                    />
                  ))}
                </span>
                <span className="num">
                  {score.score}
                  <span className="sr"> out of 5</span>
                </span>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {(option.strongest || option.weakest) && (
        <ul className="critic">
          {option.strongest && (
            <li>
              <b>Strongest</b> {option.strongest}
            </li>
          )}
          {option.weakest && (
            <li>
              <b>Weakest</b> {option.weakest}
            </li>
          )}
        </ul>
      )}
      {onSelect && (
        <label className="pick">
          <input
            type="radio"
            name="option"
            value={option.id}
            checked={selected}
            onChange={onSelect}
          />
          <span>Choose option {option.label}</span>
        </label>
      )}
    </article>
  );
}

/**
 * A mockup, drawn: an HTML one framed from memory in an opaque origin
 * (scripts run, but can't reach this page or its API), an image as it is.
 * In a card it is drawn at desktop size and scaled to fit.
 */
function Mockup({
  view,
  option,
  full = false,
}: {
  view: FactoryView;
  option: Option;
  full?: boolean;
}) {
  const { file, error } = useBlob(view, option.blob);
  const box = useRef<HTMLSpanElement | null>(null);
  const [scale, setScale] = useState(0.25);
  useEffect(() => {
    const element = box.current;
    if (full || !element || typeof ResizeObserver !== "function") return;
    const fit = () => setScale(element.clientWidth / DRAWN.width);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
    // The box is drawn once the file has opened.
  }, [full, file]);
  const title = `Option ${option.label}: ${option.title}`;
  if (!file)
    return (
      <span className="mockup-wait" role="status">
        {error || "Opening…"}
      </span>
    );
  if (file.html === null)
    return <img className="mockup-image" src={file.url} alt={title} />;
  return full ? (
    <iframe
      className="mockup-frame"
      title={title}
      srcDoc={file.html}
      sandbox="allow-scripts"
    />
  ) : (
    <span className="mockup-scaled" ref={box}>
      <iframe
        title={title}
        srcDoc={file.html}
        sandbox="allow-scripts"
        tabIndex={-1}
        aria-hidden="true"
        style={{
          width: DRAWN.width,
          height: DRAWN.height,
          transform: `scale(${scale})`,
        }}
      />
    </span>
  );
}

/** One option at full size, at desktop or phone width, over the page. */
function FullSize({
  view,
  option,
  onClose,
}: {
  view: FactoryView;
  option: Option;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const [width, setWidth] = useState<"desktop" | "phone">("desktop");
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal?.();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="mockup-dialog"
      aria-label={`Option ${option.label}: ${option.title}`}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) dialog.current?.close();
      }}
    >
      <div className="mockup-dialog-bar">
        <span className="option-key" aria-hidden="true">
          {option.label}
        </span>
        <b>{option.title}</b>
        <span className="spacer" />
        <div className="seg" role="group" aria-label="Width">
          {(["desktop", "phone"] as const).map((known) => (
            <button
              key={known}
              type="button"
              className={width === known ? "on" : ""}
              aria-pressed={width === known}
              onClick={() => setWidth(known)}
            >
              {known === "desktop" ? "Desktop" : "Phone"}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="pbtn"
          onClick={() => dialog.current?.close()}
        >
          Close
        </button>
      </div>
      <div className={`mockup-dialog-body ${width}`}>
        <Mockup view={view} option={option} full />
      </div>
    </dialog>
  );
}
