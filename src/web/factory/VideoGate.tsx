import { useEffect, useId, useRef, useState } from "react";
import type {
  FactoryComment,
  FactoryDecision,
  FactoryGate,
  FactoryItem,
  FactoryView,
} from "../../shared/factory.js";
import { AlsoWaiting, GateHeading } from "./Gate.js";
import { clock, commentOrder, decisionFor, sceneAt } from "./logic.js";
import {
  Decided,
  GateSummary,
  noteDecided,
  PauseIcon,
  PlayIcon,
} from "./parts.js";
import { send, sealText, useBlob, usePhone } from "./useFactory.js";

type Width = "desktop" | "phone";
const WIDTH_WORD: Record<Width, string> = {
  desktop: "Desktop",
  phone: "Phone",
};
const SPEEDS = [1, 0.5, 0.25, 2, 4];
// The owner's playback speed, kept between walkthroughs in this browser.
const SPEED_KEY = "kim.walkthrough.speed";
function savedSpeed(): number {
  try {
    const n = Number(localStorage.getItem(SPEED_KEY));
    return SPEEDS.includes(n) ? n : 1;
  } catch {
    return 1;
  }
}

/**
 * The walkthrough gate: the recording, part by part at desktop and phone
 * widths, the owner's comments pinned to its moments, and their decision.
 */
export function VideoGate({
  view,
  gate,
  item,
}: {
  view: FactoryView;
  gate: FactoryGate;
  item: FactoryItem | undefined;
}) {
  const parts = gate.video!.parts;
  const phone = usePhone();
  const [partId, setPartId] = useState(parts[0]!.id);
  const part = parts.find((known) => known.id === partId) ?? parts[0]!;
  const partNumber = parts.indexOf(part) + 1;
  // On a phone the phone-width recording comes first.
  const [chosenWidth, setWidth] = useState<Width | null>(null);
  const wanted: Width = chosenWidth ?? (phone ? "phone" : "desktop");
  const recording =
    part.videos.find((video) => video.width === wanted) ?? part.videos[0]!;
  const width = recording.width;
  const { file, error: fileError } = useBlob(view, recording.blob);

  const video = useRef<HTMLVideoElement | null>(null);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(recording.seconds ?? part.seconds);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(savedSpeed);
  // Where to start once a recording loads: kept across a change of width.
  const startAt = useRef(0);

  useEffect(() => {
    setLength(recording.seconds ?? part.seconds);
  }, [recording, part]);
  useEffect(() => {
    if (video.current) video.current.playbackRate = speed;
  }, [speed, file]);
  useEffect(() => {
    try {
      localStorage.setItem(SPEED_KEY, String(speed));
    } catch {
      // No storage (a private window): the speed is kept for this page only.
    }
  }, [speed]);

  const seek = (seconds: number) => {
    const next = Math.max(0, Math.min(length, seconds));
    setTime(next);
    startAt.current = next;
    if (video.current && video.current.readyState > 0)
      video.current.currentTime = next;
  };
  const pause = () => video.current?.pause();
  const go = (to: { part: string; width: Width; seconds: number }) => {
    pause();
    startAt.current = to.seconds;
    setTime(to.seconds);
    setPartId(to.part);
    setWidth(to.width);
    if (
      to.part === part.id &&
      to.width === width &&
      video.current &&
      video.current.readyState > 0
    )
      video.current.currentTime = to.seconds;
  };
  const toggle = () => {
    const element = video.current;
    if (!element) return;
    if (element.paused) {
      if (element.ended || element.currentTime >= length)
        element.currentTime = 0;
      void element.play().catch(() => undefined);
    } else element.pause();
  };

  // ------------------------------------------------------------- comments
  const decision = decisionFor(view, gate);
  const open = gate.status === "open" && !decision;
  const comments = commentOrder(
    view.owner.comments.filter(
      (comment) => comment.gate === gate.id && comment.round === gate.round,
    ),
    parts,
  );
  const partNumberOf = (id: string) =>
    parts.findIndex((known) => known.id === id) + 1;
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [hint, setHint] = useState("");
  const noteField = useRef<HTMLTextAreaElement | null>(null);
  const noteId = useId();
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  const base = `gates/${encodeURIComponent(gate.id)}`;
  const add = () =>
    act(async () => {
      const text = note.trim();
      if (!text) return noteField.current?.focus();
      await send<FactoryComment>(view.id, "POST", `${base}/comments`, {
        part: part.id,
        width,
        seconds: Math.round(time),
        text: await sealText(view, text),
      });
      setNote("");
      setHint("");
    });
  const decide = (choice: "approve" | "changes") => {
    if (choice === "changes" && !comments.length) {
      setHint("Add at least one comment saying what to change.");
      noteField.current?.focus();
      return;
    }
    void act(async () => {
      noteDecided(
        await send<FactoryDecision>(view.id, "POST", `${base}/decision`, {
          decision: choice,
        }),
      );
    });
  };

  const scene = sceneAt(part.scenes, time);
  const percent = length > 0 ? Math.min(100, (time / length) * 100) : 0;
  const scrub = useRef<HTMLDivElement | null>(null);
  const seekTo = (event: React.PointerEvent) => {
    const box = scrub.current!.getBoundingClientRect();
    seek(
      Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * length,
    );
  };
  const stations = view.state?.stations ?? [];
  const next =
    stations[stations.findIndex((station) => station.id === item?.station) + 1];
  const onward = next ? ` to ${next.label}` : "";

  return (
    <>
      <GateHeading view={view} gate={gate} item={item} made="Recorded" />
      <GateSummary text={gate.summary} />
      <div className="gate-grid">
        <section className="card player" aria-label="Walkthrough recording">
          <div className="player-bar">
            <div className="seg" role="group" aria-label="Width">
              {(["desktop", "phone"] as const)
                .filter((option) =>
                  part.videos.some((known) => known.width === option),
                )
                .map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={width === option ? "on" : ""}
                    aria-pressed={width === option}
                    onClick={() => {
                      startAt.current = time;
                      setWidth(option);
                    }}
                  >
                    {WIDTH_WORD[option]}{" "}
                    <span className="seg-num">
                      {part.videos.find((known) => known.width === option)!.px}
                    </span>
                  </button>
                ))}
            </div>
            <span className="spacer" />
            <div className="seg parts" role="group" aria-label="Part">
              {parts.map((known, index) => (
                <button
                  key={known.id}
                  type="button"
                  className={known.id === part.id ? "on" : ""}
                  aria-pressed={known.id === part.id}
                  aria-label={`Part ${index + 1}: ${known.title}, ${clock(known.seconds)}`}
                  onClick={() => go({ part: known.id, width, seconds: 0 })}
                >
                  <span className="seg-num">{index + 1}</span>
                  <span className="part-name">{known.title}</span>
                  <span className="seg-num">{clock(known.seconds)}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="player-stage">
            <div
              className={`device walk ${width === "phone" ? "bezel" : "desktop"}`}
            >
              {width === "desktop" && (
                <div className="browser-bar" aria-hidden="true">
                  <span className="dots">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="url">{part.title}</span>
                </div>
              )}
              <div className="screen">
                {file ? (
                  <video
                    key={recording.blob}
                    ref={video}
                    src={file.url}
                    playsInline
                    preload="auto"
                    aria-label={`Part ${partNumber}: ${part.title}, ${WIDTH_WORD[width].toLowerCase()} width`}
                    onClick={toggle}
                    onLoadedMetadata={(event) => {
                      const element = event.currentTarget;
                      if (Number.isFinite(element.duration))
                        setLength(element.duration);
                      element.playbackRate = speed;
                      if (startAt.current > 0)
                        element.currentTime = Math.min(
                          startAt.current,
                          element.duration || startAt.current,
                        );
                    }}
                    onTimeUpdate={(event) =>
                      setTime(event.currentTarget.currentTime)
                    }
                    onPlay={() => setPlaying(true)}
                    onPause={() => setPlaying(false)}
                    onEnded={() => setPlaying(false)}
                  />
                ) : (
                  <p className="player-wait" role="status">
                    {fileError || "Opening the recording…"}
                  </p>
                )}
              </div>
            </div>
          </div>
          <p className="caption" aria-live="polite">
            <b>
              Part {partNumber}: {part.title}.
            </b>{" "}
            {scene}
          </p>
          <div className="controls">
            <button
              type="button"
              className="pbtn on play"
              aria-label={playing ? "Pause" : "Play"}
              disabled={!file}
              onClick={toggle}
            >
              {playing ? <PauseIcon /> : <PlayIcon />}
            </button>
            <span className="time">
              {clock(time)} / {clock(length)}
            </span>
            <div className="scrub-wrap">
              <div
                className="scrub"
                ref={scrub}
                role="slider"
                tabIndex={0}
                aria-label="Position in this part"
                aria-valuemin={0}
                aria-valuemax={Math.round(length)}
                aria-valuenow={Math.round(time)}
                aria-valuetext={`${clock(time)} of ${clock(length)}`}
                onPointerDown={(event) => {
                  event.currentTarget.setPointerCapture?.(event.pointerId);
                  seekTo(event);
                }}
                onPointerMove={(event) => {
                  if (event.buttons & 1 || event.pointerType === "touch")
                    if (
                      event.currentTarget.hasPointerCapture?.(event.pointerId)
                    )
                      seekTo(event);
                }}
                onKeyDown={(event) => {
                  const step =
                    event.key === "ArrowLeft"
                      ? -5
                      : event.key === "ArrowRight"
                        ? 5
                        : null;
                  if (step !== null) seek(time + step);
                  else if (event.key === "Home") seek(0);
                  else if (event.key === "End") seek(length);
                  else if (event.key === " " || event.key === "Enter") toggle();
                  else return;
                  event.preventDefault();
                }}
              >
                <div className="scrub-track">
                  <div
                    className="scrub-fill"
                    style={{ width: `${percent}%` }}
                  />
                </div>
                <div className="scrub-thumb" style={{ left: `${percent}%` }} />
              </div>
              <div className="scrub-marks">
                {comments.map((comment, index) =>
                  comment.part !== part.id ? null : (
                    <button
                      key={comment.id}
                      type="button"
                      className={comment.width === width ? "" : "other"}
                      style={{
                        left: `${length > 0 ? Math.min(100, (comment.seconds / length) * 100) : 0}%`,
                      }}
                      aria-label={`Comment ${index + 1} at ${clock(comment.seconds)}, ${WIDTH_WORD[comment.width].toLowerCase()}`}
                      onClick={() => go(comment)}
                    >
                      {index + 1}
                    </button>
                  ),
                )}
              </div>
            </div>
            <button
              type="button"
              className="pbtn speed"
              aria-label={`Playback speed: ${speed} times. Change`}
              onClick={() =>
                setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!)
              }
            >
              {speed}×
            </button>
          </div>
        </section>

        <aside className="card side" aria-label="Your comments and decision">
          <div className="side-head">
            <h2>Comments</h2>
            <span className="tabs-count">{comments.length}</span>
          </div>
          <ol className="comments">
            {comments.length === 0 && (
              <li className="none">
                {open
                  ? "No comments yet. Pause where something looks wrong and say what."
                  : "No comments."}
              </li>
            )}
            {comments.map((comment, index) => (
              <li
                key={comment.id}
                className={
                  comment.part === part.id && comment.width === width
                    ? "current"
                    : ""
                }
              >
                <span className="num" aria-hidden="true">
                  {index + 1}
                </span>
                <span className="comment-top">
                  <button
                    type="button"
                    className="where"
                    aria-label={`Comment ${index + 1}: go to ${clock(comment.seconds)}, part ${partNumberOf(comment.part)}, ${WIDTH_WORD[comment.width].toLowerCase()}`}
                    onClick={() => go(comment)}
                  >
                    <b>{clock(comment.seconds)}</b>
                    <span>
                      Part {partNumberOf(comment.part)} ·{" "}
                      {WIDTH_WORD[comment.width]}
                    </span>
                  </button>
                  {open && (
                    <button
                      type="button"
                      className="comment-remove"
                      disabled={busy}
                      aria-label={`Remove comment ${index + 1}`}
                      onClick={() =>
                        void act(async () => {
                          await send(
                            view.id,
                            "DELETE",
                            `${base}/comments/${encodeURIComponent(comment.id)}`,
                          );
                        })
                      }
                    >
                      Remove
                    </button>
                  )}
                </span>
                <p>{comment.text}</p>
              </li>
            ))}
          </ol>
          {open && (
            <form
              className="compose"
              onSubmit={(event) => {
                event.preventDefault();
                void add();
              }}
            >
              <label htmlFor={noteId} className="at-chip">
                Comment at {clock(time)} · Part {partNumber} ·{" "}
                {WIDTH_WORD[width]}
              </label>
              <textarea
                ref={noteField}
                id={noteId}
                className="field"
                rows={2}
                maxLength={5000}
                placeholder="Comment on this moment"
                value={note}
                onFocus={pause}
                onChange={(event) => setNote(event.target.value)}
              />
              <div className="compose-row">
                <span className="hint">
                  Pauses the recording while you type.
                </span>
                <button type="submit" className="pbtn" disabled={busy}>
                  Add comment
                </button>
              </div>
            </form>
          )}
          {open && (
            <div className="decide">
              <button
                type="button"
                className="submit big"
                disabled={busy}
                onClick={() => decide("approve")}
              >
                Approve
              </button>
              <button
                type="button"
                className="pbtn big"
                disabled={busy}
                onClick={() => decide("changes")}
              >
                Ask for changes
                {comments.length > 0 ? ` (${comments.length})` : ""}
              </button>
              <p
                className={`hint${hint ? " error" : ""}`}
                role={hint ? "alert" : undefined}
              >
                {hint ||
                  `Approve sends it on${onward}. Ask for changes sends it back with your comments.`}
              </p>
            </div>
          )}
          {decision && (
            <Decided
              view={view}
              decision={decision}
              text={
                decision.decision === "approve"
                  ? `Approved. It goes on${onward}${decision.comments.length ? `; your ${count(decision.comments.length)} ${decision.comments.length === 1 ? "is" : "are"} kept on the item` : ""}.`
                  : `Changes asked. It goes back with your ${count(decision.comments.length)}.`
              }
            />
          )}
          {!open && !decision && (
            <div className="decided">
              <p>This gate is closed.</p>
            </div>
          )}
          {error && (
            <p className="side-error" role="alert">
              {error}
            </p>
          )}
        </aside>
      </div>
      <AlsoWaiting view={view} gate={gate} />
    </>
  );
}

const count = (comments: number) =>
  comments === 1 ? "1 comment" : `${comments} comments`;
