import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FactoryStage, FactoryView } from "../../shared/factory.js";
import {
  dropIndex,
  moveBy,
  moveTo,
  sameOrder,
  stageLists,
  stageUrl,
  stepsBuilt,
  STEP_WORDS,
  type Box,
} from "./logic.js";
import {
  DownIcon,
  floorCrumb,
  GripIcon,
  NoState,
  Shell,
  stepClass,
  UpIcon,
} from "./parts.js";
import { send, useFactory } from "./useFactory.js";

/** The gap between rows (`.stage-list`), which a dragged row's place includes. */
const GAP = 8;
/** How long a moved stage takes to slide to its new place. */
const SLIDE_MS = 200;

export function StageOrder({ factory }: { factory: string }) {
  const page = useFactory(factory);
  return (
    <Shell
      page={page}
      title="Stage order"
      crumbs={[
        ...(page.view ? [floorCrumb(page.view)] : []),
        { label: "Stage order" },
      ]}
    >
      {(view) => (
        <>
          <div className="home-head sub">
            <h1>Stage order</h1>
            <span className="home-summary">
              The factory works the top stage until it is finished.
            </span>
          </div>
          {view.state ? <Stages view={view} /> : <NoState />}
        </>
      )}
    </Shell>
  );
}

interface Drag {
  id: string;
  from: number;
  startY: number;
  dy: number;
  boxes: Box[];
}

function Stages({ view }: { view: FactoryView }) {
  const { active, finished } = stageLists(view);
  const served = active.map((stage) => stage.id);
  // The owner's order while it saves, so the list doesn't jump back.
  const [mine, setMine] = useState<string[] | null>(null);
  const [status, setStatus] = useState<{ text: string; error: boolean }>({
    text: "",
    error: false,
  });
  const [said, setSaid] = useState("");
  const [drag, setDrag] = useState<Drag | null>(null);
  const focus = useRef<{ id: string; on: "grip" | "up" | "down" } | null>(null);
  const list = useRef<HTMLOListElement | null>(null);
  const saves = useRef(0);

  const servedKey = served.join("\n");
  useEffect(() => {
    // The service has caught up with what was saved here.
    setMine((current) =>
      current && sameOrder(current, servedKey.split("\n")) ? null : current,
    );
  }, [servedKey]);

  const known = new Set(served);
  const order =
    mine && mine.length === served.length && mine.every((id) => known.has(id))
      ? mine
      : served;
  const byId = new Map(active.map((stage) => [stage.id, stage]));
  const stages = order.map((id) => byId.get(id)!);

  useLayoutEffect(() => {
    const wanted = focus.current;
    if (!wanted) return;
    focus.current = null;
    const row = list.current?.querySelector(
      `[data-stage="${CSS.escape(wanted.id)}"]`,
    );
    const button = row?.querySelector<HTMLButtonElement>(
      `[data-move="${wanted.on}"]`,
    );
    (button && !button.disabled
      ? button
      : row?.querySelector<HTMLButtonElement>('[data-move="grip"]')
    )?.focus();
  });

  // Where each row was when the owner moved one: from there each slides to
  // its new place (first, last, invert, play).
  const from = useRef<Map<string, number> | null>(null);
  const sliding = useRef(new Map<Element, Animation>());
  useLayoutEffect(() => {
    const before = from.current;
    if (!before) return;
    from.current = null;
    for (const row of list.current?.children ?? []) {
      // Where it lies now, without a slide that was still playing.
      sliding.current.get(row)?.cancel();
      sliding.current.delete(row);
      const was = before.get((row as HTMLElement).dataset.stage ?? "");
      const dy = was === undefined ? 0 : was - row.getBoundingClientRect().top;
      if (!dy || typeof row.animate !== "function") continue;
      const slide = row.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: "none" }],
        { duration: SLIDE_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" },
      );
      sliding.current.set(row, slide);
      slide.onfinish = () => sliding.current.delete(row);
    }
  });

  const save = async (next: string[], moved: FactoryStage) => {
    if (sameOrder(next, order)) return;
    // Measured before the order changes; not at all for reduced motion.
    from.current =
      list.current &&
      !(
        typeof matchMedia === "function" &&
        matchMedia("(prefers-reduced-motion: reduce)").matches
      )
        ? new Map(
            [...list.current.children].map((row) => [
              (row as HTMLElement).dataset.stage ?? "",
              row.getBoundingClientRect().top,
            ]),
          )
        : null;
    setMine(next);
    setSaid(
      `${moved.title} is now ${next.indexOf(moved.id) + 1} of ${next.length}.`,
    );
    const ticket = ++saves.current;
    setStatus({ text: "Saving…", error: false });
    try {
      await send(view.id, "POST", "ranking", { stages: next });
      if (ticket === saves.current)
        setStatus({
          text: "Saved. The factory reads this order when it next takes an item.",
          error: false,
        });
    } catch (failure) {
      if (ticket !== saves.current) return;
      setMine(null);
      setStatus({
        text: `The order wasn't saved: ${failure instanceof Error ? failure.message : String(failure)}`,
        error: true,
      });
    }
  };
  const move = (
    stage: FactoryStage,
    by: number,
    on: "grip" | "up" | "down",
  ) => {
    focus.current = { id: stage.id, on };
    void save(moveBy(order, stage.id, by), stage);
  };

  // While a row is dragged it follows the pointer and the others make room;
  // the order itself changes once, when it is dropped.
  const target = drag ? dropIndex(drag.boxes, drag.from, drag.dy) : -1;
  const shift = (index: number): number => {
    if (!drag) return 0;
    if (index === drag.from) return drag.dy;
    const room = drag.boxes[drag.from]!.height + GAP;
    if (index < drag.from && index >= target) return room;
    if (index > drag.from && index <= target) return -room;
    return 0;
  };
  const begin = (
    event: React.PointerEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (event.button !== 0 || !list.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.focus();
    const boxes = [...list.current.children].map((row) => {
      const rect = row.getBoundingClientRect();
      return { top: rect.top, height: rect.height };
    });
    setDrag({
      id: stages[index]!.id,
      from: index,
      startY: event.clientY,
      dy: 0,
      boxes,
    });
  };
  const drop = (cancelled: boolean) => {
    if (!drag) return;
    const stage = byId.get(drag.id);
    setDrag(null);
    if (cancelled || !stage || target === drag.from) return;
    focus.current = { id: stage.id, on: "grip" };
    void save(moveTo(order, stage.id, target), stage);
  };

  return (
    <>
      <p className="lead">
        Drag a stage to change the order, or use its arrows. When the top stage
        needs a step from another stage, that step is pulled forward and built
        first; the rest of that stage waits its turn.
      </p>
      <p className="key">
        {(
          [
            ["built", "Built"],
            ["now", "Building now"],
            ["pull", "Pulled forward"],
            ["", "Not built"],
          ] as const
        ).map(([className, word]) => (
          <span key={word}>
            <span className="steps" aria-hidden="true">
              <span className={className} />
            </span>
            {word}
          </span>
        ))}
      </p>
      {stages.length === 0 && (
        <p className="home-empty">No stages are waiting to be worked.</p>
      )}
      <ol
        className={`stage-list${drag ? " dragging" : ""}`}
        ref={list}
        aria-label="Stages, in the order the factory works them"
      >
        {stages.map((stage, index) => (
          <li
            key={stage.id}
            data-stage={stage.id}
            className={`stage-item${index === 0 ? " top" : ""}${drag?.id === stage.id ? " dragged" : ""}`}
            style={
              drag ? { transform: `translateY(${shift(index)}px)` } : undefined
            }
          >
            <button
              type="button"
              className="grip"
              data-move="grip"
              aria-label={`Reorder ${stage.title}: place ${index + 1} of ${stages.length}. Drag, or press the up and down arrow keys`}
              onPointerDown={(event) => begin(event, index)}
              onPointerMove={(event) => {
                if (drag?.id === stage.id)
                  setDrag({ ...drag, dy: event.clientY - drag.startY });
              }}
              onPointerUp={() => drop(false)}
              onPointerCancel={() => drop(true)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                  return;
                event.preventDefault();
                move(stage, event.key === "ArrowUp" ? -1 : 1, "grip");
              }}
            >
              <GripIcon />
            </button>
            <span className="stage-rank" aria-hidden="true">
              {index + 1}
            </span>
            <div className="stage-body">
              <div className="stage-title">
                <b data-rank={index + 1}>
                  <a href={stageUrl(view.id, stage.id)}>{stage.title}</a>
                </b>
                {index === 0 && stage.state === "in-progress" ? (
                  <span className="state-badge state-agent">In progress</span>
                ) : (
                  (index === 0 ||
                    (index === 1 && stages[0]!.state === "in-progress")) && (
                    <span className="state-badge state-done">Next</span>
                  )
                )}
              </div>
              <div className="stage-progress">
                <ol className="steps" aria-label="Steps">
                  {stage.steps.map((step, at) => (
                    <li
                      key={step.id}
                      className={stepClass(step.state)}
                      title={`${step.title}: ${STEP_WORDS[step.state]}`}
                    >
                      {at + 1}
                      <span className="sr">
                        : {step.title}, {STEP_WORDS[step.state]}
                      </span>
                    </li>
                  ))}
                </ol>
                <span>
                  {stepsBuilt(stage)} of {stage.steps.length} steps built
                </span>
              </div>
              {stage.notes.length > 0 && (
                <ul className="stage-notes">
                  {stage.notes.map((note, at) => (
                    <li key={at}>
                      <span className="pulled">{note.label}</span>
                      {note.title && (
                        <span>
                          <b>{note.title}</b>
                        </span>
                      )}
                      {note.detail && (
                        <span className="why">{note.detail}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="move">
              <button
                type="button"
                className="pbtn"
                data-move="up"
                aria-label={`Move ${stage.title} up`}
                disabled={index === 0}
                onClick={() => move(stage, -1, "up")}
              >
                <UpIcon />
              </button>
              <button
                type="button"
                className="pbtn"
                data-move="down"
                aria-label={`Move ${stage.title} down`}
                disabled={index === stages.length - 1}
                onClick={() => move(stage, 1, "down")}
              >
                <DownIcon />
              </button>
            </div>
          </li>
        ))}
      </ol>
      <p
        className={`saved${status.text ? " show" : ""}${status.error ? " failed" : ""}`}
        role={status.error ? "alert" : "status"}
      >
        {status.text}
      </p>
      <p className="sr" aria-live="polite">
        {said}
      </p>
      {finished.length > 0 && (
        <section className="home-list finished" aria-label="Finished stages">
          <h2>Finished</h2>
          {finished.map((stage) => (
            <div className="home-row stopped" key={stage.id}>
              <span className="home-row-main">
                <a
                  className="home-row-title"
                  href={stageUrl(view.id, stage.id)}
                >
                  {stage.title}
                </a>
                <span className="home-row-meta">
                  <span>
                    {stepsBuilt(stage)} of {stage.steps.length} steps built
                  </span>
                  {stage.finishedAt && (
                    <span>
                      finished{" "}
                      {new Date(stage.finishedAt).toLocaleDateString(
                        undefined,
                        {
                          day: "numeric",
                          month: "short",
                        },
                      )}
                    </span>
                  )}
                </span>
              </span>
              <span className="state-badge state-done">Done</span>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
