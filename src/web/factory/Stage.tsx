import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { FactoryStage, FactoryView } from "../../shared/factory.js";
import {
  itemUrl,
  resolveSpecLink,
  safeHref,
  stagesUrl,
  stepsBuilt,
} from "./logic.js";
import {
  floorCrumb,
  GateHead,
  NoState,
  OutIcon,
  Pips,
  RightIcon,
  Shell,
  stepClass,
} from "./parts.js";
import { useBlob, useFactory } from "./useFactory.js";

type Step = FactoryStage["steps"][number];

// A step's state, as its badge says it.
const STEP_BADGE: Record<Step["state"], { word: string; className: string }> = {
  built: { word: "Built", className: "built" },
  building: { word: "Building", className: "now" },
  pulled: { word: "Pulled", className: "pull" },
  "not-built": { word: "Not built", className: "none" },
};

// A stage's state, as Stage order's badge says it.
const STAGE_BADGE: Record<
  FactoryStage["state"],
  { label: string; className: string }
> = {
  "in-progress": { label: "In progress", className: "state-agent" },
  "not-started": { label: "Not started", className: "state-done" },
  finished: { label: "Finished", className: "state-ok" },
};

// The step the address names (#step-3), kept as the address changes.
function useStepHash(): string | null {
  const read = () => {
    const hash = window.location.hash;
    if (!hash.startsWith("#step-")) return null;
    try {
      return decodeURIComponent(hash.slice("#step-".length));
    } catch {
      return hash.slice("#step-".length);
    }
  };
  const [step, setStep] = useState(read);
  useEffect(() => {
    const changed = () => setStep(read());
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  return step;
}

export function Stage({ factory, stage }: { factory: string; stage: string }) {
  const page = useFactory(factory);
  const found = page.view?.state?.stages.find((s) => s.id === stage);
  return (
    <Shell
      page={page}
      title={found?.title ?? `Stage ${stage}`}
      crumbs={[
        ...(page.view
          ? [{ ...floorCrumb(page.view), className: "crumb-floor" }]
          : []),
        { label: "Stage order", href: stagesUrl(factory) },
        { label: `Stage ${stage}` },
      ]}
    >
      {(view) =>
        !view.state ? (
          <NoState />
        ) : found ? (
          <StagePage view={view} stage={found} />
        ) : (
          <div className="empty">
            <h2>There's no stage {stage} in this factory</h2>
            <p>It may have been renumbered or taken out of the specs.</p>
            <p className="empty-actions">
              <a className="pbtn" href={stagesUrl(view.id)}>
                Back to Stage order
              </a>
            </p>
          </div>
        )
      }
    </Shell>
  );
}

function StagePage({
  view,
  stage,
}: {
  view: FactoryView;
  stage: FactoryStage;
}) {
  const target = useStepHash();
  const total = stage.steps.length;
  const built = stepsBuilt(stage);
  const finishedOn = stage.finishedAt
    ? new Date(stage.finishedAt).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
      })
    : null;
  const progress = total
    ? `${built} of ${total} ${total === 1 ? "step" : "steps"} built`
    : "No steps yet";

  // Opened at a step (from its item): that row, in view.
  useEffect(() => {
    if (!target) return;
    const row = document.getElementById(`step-${target}`);
    row?.scrollIntoView({ block: "center" });
  }, [target]);

  return (
    <>
      <GateHead
        eyebrow="Stage"
        title={stage.title}
        badge={STAGE_BADGE[stage.state]}
        meta={
          <>
            {total > 0 && <Pips stage={stage} />}
            <span>{progress}</span>
            {stage.state === "finished" && finishedOn && (
              <span>finished {finishedOn}</span>
            )}
          </>
        }
      />
      <Hero view={view} stage={stage} target={target} />
      <section className="card step-card compact" aria-label="Steps">
        <div className="card-head">
          <h2>All steps</h2>
        </div>
        {total === 0 ? (
          <p className="card-empty">This spec lists no steps.</p>
        ) : (
          <ol className="step-rows">
            {stage.steps.map((step) => (
              <StepRow
                key={step.id}
                view={view}
                step={step}
                target={step.id === target}
              />
            ))}
          </ol>
        )}
      </section>
      <Spec view={view} stage={stage} />
    </>
  );
}

// Where its item is: "Its item is at Verify", or that it waits for the owner.
function itemLine(view: FactoryView, id: string | null): string | null {
  const state = view.state;
  const item = id ? state?.items.find((i) => i.id === id) : null;
  if (!state || !item) return null;
  const at =
    state.stations.find((s) => s.id === item.station)?.label ?? item.station;
  return item.waiting?.gate
    ? `Its item waits for you at ${at}`
    : `Its item is at ${at}`;
}

// The summary, and what is moving now: the step building, the next, or the step you came from.
function Hero({
  view,
  stage,
  target,
}: {
  view: FactoryView;
  stage: FactoryStage;
  target: string | null;
}) {
  const came = target ? stage.steps.find((s) => s.id === target) : undefined;
  const building = stage.steps.filter((s) => s.state === "building");
  const next = stage.steps.find(
    (s) => s.state === "not-built" || s.state === "pulled",
  );
  const now = (step: Step, back: boolean) => {
    const line = itemLine(view, step.item);
    return (
      <div className="now-step" key={step.id}>
        <p className="now-title">
          Step {step.id}: {step.title}
        </p>
        {line && (
          <p className={`now-line${line.includes("for you") ? " you" : ""}`}>
            {line}.
          </p>
        )}
        {step.item && (
          <a className="submit" href={itemUrl(view.id, step.item)}>
            {back ? "Back to its item" : "Open its item"}
          </a>
        )}
      </div>
    );
  };
  let card = null;
  if (came)
    card = (
      <>
        <p className="eyebrow">
          The step you came from · {STEP_BADGE[came.state].word}
        </p>
        {now(came, true)}
      </>
    );
  else if (building.length)
    card = (
      <>
        <p className="eyebrow">
          Building now
          {building.length > 1 ? ` · ${building.length} steps` : ""}
        </p>
        {building.map((step) => now(step, false))}
      </>
    );
  else if (stage.state !== "finished" && next)
    card = (
      <>
        <p className="eyebrow">
          {stage.state === "not-started" ? "Not started" : "Next"}
        </p>
        <div className="now-step">
          <p className="now-title">
            Step {next.id}: {next.title}
          </p>
          <p className="now-line">
            {stage.state === "not-started"
              ? "The factory starts this stage when it reaches the top of Stage order."
              : "No item is building it yet. The factory starts it when it has room for another item."}
          </p>
          <a className="pbtn" href={stagesUrl(view.id)}>
            See Stage order
          </a>
        </div>
      </>
    );
  if (!stage.summary && !card) return null;
  return (
    <div className={`stage-hero${card ? "" : " one"}`}>
      {stage.summary && (
        <section className="stage-lede md" aria-label="Summary">
          <Markdown remarkPlugins={[remarkGfm]}>{stage.summary}</Markdown>
        </section>
      )}
      {card && (
        <section className="now-card" aria-label="Where this stage is up to">
          {card}
        </section>
      )}
    </div>
  );
}

function StepRow({
  view,
  step,
  target,
}: {
  view: FactoryView;
  step: Step;
  target: boolean;
}) {
  const badge = STEP_BADGE[step.state];
  const line =
    step.state === "built"
      ? step.item
        ? "See the item that built it"
        : null
      : itemLine(view, step.item);
  const body = (
    <>
      <span className="steps step-pip" aria-hidden="true">
        <span className={stepClass(step.state)}>{step.id}</span>
      </span>
      <span className="step-title">
        <span className="sr">Step {step.id}: </span>
        {step.title}
      </span>
      <span className={`step-word ${badge.className}`}>{badge.word}</span>
      {(line || step.note) && (
        <span className="step-sub">
          {step.note && <span className="pulled">{step.note}</span>}
          {line && step.item && (
            <span
              className={`step-go${line.includes("for you") ? " you" : ""}`}
            >
              {line}
            </span>
          )}
        </span>
      )}
    </>
  );
  return (
    <li id={`step-${step.id}`} className={target ? "target" : undefined}>
      {step.item ? (
        <a
          className="step-row compact"
          href={itemUrl(view.id, step.item)}
          aria-current={target ? "true" : undefined}
        >
          {body}
          <span className="step-chev">
            <RightIcon />
          </span>
        </a>
      ) : (
        <div className="step-row compact">{body}</div>
      )}
    </li>
  );
}

function Spec({ view, stage }: { view: FactoryView; stage: FactoryStage }) {
  const { file, error } = useBlob(view, stage.spec?.blob ?? null);
  const github = safeHref(stage.url);
  const open = github && (
    <a
      className="pbtn"
      href={github}
      target="_blank"
      rel="noreferrer"
      title="Opens in a new tab"
    >
      Open on GitHub <OutIcon />
    </a>
  );
  let body;
  if (!stage.spec)
    body = (
      <div className="spec-note">
        <p>
          <b>This spec is too long to show here.</b>
          {github ? " Read it on GitHub." : ""}
        </p>
        {github && <p className="spec-note-actions">{open}</p>}
      </div>
    );
  else if (error)
    body = (
      <div className="spec-note">
        <p>
          <b>The spec can't be shown here.</b> {error}
        </p>
      </div>
    );
  else if (file?.text == null)
    body = (
      <p className="card-empty" role="status">
        Loading the spec…
      </p>
    );
  else
    body = (
      <div className="doc spec-doc">
        <Markdown
          remarkPlugins={[remarkGfm]}
          components={{
            // The page has one top heading, the stage's: the spec's own title sits under it.
            h1: ({ children }) => <h2 className="spec-title">{children}</h2>,
            a: ({ href, children }) => (
              <a href={resolveSpecLink(href, github ?? null)}>{children}</a>
            ),
            // Wide tables and code scroll sideways on a phone; a keyboard can reach them to scroll.
            table: ({ children }) => (
              <div
                className="doc-table"
                tabIndex={0}
                role="region"
                aria-label="Table"
              >
                <table>{children}</table>
              </div>
            ),
            pre: ({ children }) => (
              <pre tabIndex={0} aria-label="Code">
                {children}
              </pre>
            ),
          }}
        >
          {file.text}
        </Markdown>
      </div>
    );
  return (
    <section className="card spec-card" aria-label="The spec">
      <div className="card-head">
        <h2>The spec</h2>
        <span className="hint">As agreed, from the repository</span>
        <span className="spacer" />
        {stage.spec && open}
      </div>
      {body}
    </section>
  );
}
