import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type {
  FactoryDecision,
  FactoryItem,
  FactoryStage,
  FactoryView,
} from "../../shared/factory.js";
import { Account } from "../Account.js";
import { EncryptionBanner, EncryptionDialogHost } from "../Encryption.js";
import { useEncryption } from "../keys.js";
import { Logo } from "../Logo.js";
import { NotifyToggle } from "../Notify.js";
import { ProjectChip, relativeTime } from "../overview.js";
import {
  chatUrl,
  deployView,
  factoryUrl,
  itemUrl,
  itemUsage,
  lineView,
  parallelPreview,
  parallelView,
  factoryParallelView,
  floorFactories,
  type FactoryLine,
  safeHref,
  type ParallelView,
  stageLists,
  stagesUrl,
  stepsBuiltWords,
  undoLeft,
  waitingCount,
} from "./logic.js";
import { send, sealText, useNow, type FactoryPage } from "./useFactory.js";

// --------------------------------------------------------------------- icons

const stroke = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2.4,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};
export const OutIcon = () => (
  <svg width="11" height="11" {...stroke}>
    <path d="M7 17 17 7M8 7h9v9" />
  </svg>
);
export const RightIcon = () => (
  <svg width="14" height="14" {...stroke}>
    <path d="m9 6 6 6-6 6" />
  </svg>
);
export const UpIcon = () => (
  <svg width="14" height="14" {...stroke}>
    <path d="m6 15 6-6 6 6" />
  </svg>
);
export const DownIcon = () => (
  <svg width="14" height="14" {...stroke}>
    <path d="m6 9 6 6 6-6" />
  </svg>
);
export const LeftIcon = () => (
  <svg width="14" height="14" {...stroke}>
    <path d="m15 6-6 6 6 6" />
  </svg>
);
/** Open as a full page: the arrows of "expand". */
export const ExpandIcon = () => (
  <svg width="14" height="14" {...stroke}>
    <path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />
  </svg>
);
export const CloseIcon = () => (
  <svg width="14" height="14" {...stroke}>
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);
export const GripIcon = () => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
  >
    {[6, 12, 18].flatMap((y) =>
      [9, 15].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.7" />),
    )}
  </svg>
);
export const PlayIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
  >
    <path d="M7 4.5v15l13-7.5z" />
  </svg>
);
export const PauseIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
  >
    <rect x="5" y="4" width="5" height="16" rx="1" />
    <rect x="14" y="4" width="5" height="16" rx="1" />
  </svg>
);

// --------------------------------------------------------------------- shell

export interface Crumb {
  label: string;
  href?: string;
  // A class on the crumb, e.g. "crumb-floor", which a narrow screen hides on the stage page.
  className?: string;
}

/**
 * A factory page in the home page's shell: the top bar with where you are,
 * then the page. Until the factory loads it says so, or why it can't.
 */
export function Shell({
  page,
  title,
  crumbs,
  children,
  views,
  className,
}: {
  page: FactoryPage;
  /** The browser tab's title. */
  title: string;
  /** After the project: the last one is this page. */
  crumbs: Crumb[];
  children: (view: FactoryView) => ReactNode;
  /** On the floor and the chat: the switch between them, this one on. */
  views?: "floor" | "chat";
  /** A class on the page, for one that lays the window out its own way. */
  className?: string;
}) {
  const { view, problem, gone } = page;
  const keys = useEncryption();
  useEffect(() => {
    document.title = `${title} · Keep it moving`;
  }, [title]);
  const name = view ? (view.project?.name ?? view.title) : "";
  return (
    <div
      // Every factory page fills the window, as the floor does (owner, 2026-12-05).
      className={`home-page factory-full${className ? ` ${className}` : ""}`}
    >
      <header className="top-bar has-crumbs">
        <a href="/" className="top-bar-brand" aria-label="Keep it moving: home">
          <Logo />
          <span className="top-bar-brand-name">Keep it moving</span>
        </a>
        {view && (
          <nav className="crumbs" aria-label="Where you are">
            <a href="/" className="crumb-project">
              <ProjectChip project={view.project} size={16} />
              <span className="crumb-text">{name}</span>
            </a>
            {crumbs.map((crumb, index) =>
              crumb.href && index < crumbs.length - 1 ? (
                <a key={index} href={crumb.href} className={crumb.className}>
                  <span className="crumb-text">{crumb.label}</span>
                </a>
              ) : (
                <span key={index} aria-current="page">
                  <span className="crumb-text">{crumb.label}</span>
                </span>
              ),
            )}
          </nav>
        )}
        <span className="spacer" />
        {view && views && <ViewSwitch view={view} on={views} />}
        <NotifyToggle />
        <Account />
      </header>
      <main className="home">
        {problem && (
          <div className="notice" role="status">
            {problem}
          </div>
        )}
        {/* Setting encryption up is the home page's to offer; here, only unlocking. */}
        {keys.status === "locked" && <EncryptionBanner />}
        {view ? (
          children(view)
        ) : gone ? (
          <p className="home-empty">
            <a href="/">Back to Home</a>
          </p>
        ) : (
          !problem && <p className="home-empty">Loading…</p>
        )}
      </main>
      <EncryptionDialogHost />
    </div>
  );
}

/** The top bar's switch: the floor, what waits for the owner on it, and the chat. */
function ViewSwitch({ view, on }: { view: FactoryView; on: "floor" | "chat" }) {
  const mine = waitingCount(view);
  return (
    <nav className="seg view-switch" aria-label="Factory views">
      <a
        href={factoryUrl(view.id)}
        className={on === "floor" ? "on" : ""}
        {...(on === "floor" ? { "aria-current": "page" as const } : {})}
      >
        Floor
      </a>
      <a href={`${factoryUrl(view.id)}#st-waiting`} className="view-turn">
        Your turn
        {mine > 0 && <span className="view-count">{mine}</span>}
      </a>
      <a
        href={chatUrl(view.id)}
        className={on === "chat" ? "on" : ""}
        {...(on === "chat" ? { "aria-current": "page" as const } : {})}
      >
        Chat
      </a>
    </nav>
  );
}

/** The crumb every inner page starts with: back to the floor. */
export const floorCrumb = (view: FactoryView): Crumb => ({
  label: "Factory",
  href: factoryUrl(view.id),
});

/** What a page shows before the engine's first push. */
export function NoState() {
  return (
    <div className="empty">
      <h2>Nothing from the factory yet</h2>
      <p>
        Its floor appears here when the engine runs{" "}
        <code>kim factory push</code>.
      </p>
    </div>
  );
}

/** A page for something the factory's state doesn't have (any more). */
export function Missing({ what, view }: { what: string; view: FactoryView }) {
  return (
    <div className="empty">
      <h2>{what} isn't in the factory's state</h2>
      <p>
        The engine may have finished with it.{" "}
        <a href={factoryUrl(view.id)}>Back to the factory</a>
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ the line

/**
 * The machine every project shares, in a line: "Sessions 18 of 20 on this
 * machine · heavy: 3 running, 1 waiting · browser: 1 running". Null when the
 * engine sent none.
 */
export function machineLine(
  machine: NonNullable<FactoryView["state"]>["machine"] | null,
): string | null {
  if (!machine) return null;
  const parts = [
    machine.sessions
      ? `Sessions ${machine.sessions.busy} of ${machine.sessions.max} on this machine`
      : null,
    ...machine.pools.map((pool) =>
      pool.running === 0 && pool.waiting === 0
        ? `${pool.name}: none running`
        : `${pool.name}: ${pool.running} running${pool.waiting ? `, ${pool.waiting} waiting` : ""}`,
    ),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/**
 * The line's state, with the owner's control beside it: Stop (which asks
 * why) or Run. `control` is off where the bar only reports.
 */
/**
 * The deploy banner, at the top of the floor while merged items wait to
 * deploy: how many, which, and one button that deploys them all at once.
 * While a deploy runs the button says Deploying; after a failed one the
 * banner says when, and the button is Retry.
 */
/** "just now", or "5 min ago". */
const failedWhen = (ago: string) => (ago === "now" ? "just now" : ago);

export function DeployBanner({ view }: { view: FactoryView }) {
  const deploy = deployView(view);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const now = useNow(30_000, deploy?.status === "failed");
  if (!deploy) return null;
  const press = async () => {
    setBusy(true);
    setError("");
    try {
      await send(view.id, "POST", "deploy", {});
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  const running = deploy.status === "running";
  const failed = deploy.status === "failed";
  return (
    <section
      className={`deploy-bar${failed ? " is-failed" : ""}`}
      aria-label="Waiting to deploy"
    >
      <div className="deploy-text">
        <h2>{deploy.heading}</h2>
        {failed && deploy.failedAt && (
          <p className="deploy-failed" role="status">
            The deploy failed {failedWhen(relativeTime(deploy.failedAt, now))}.
            The items still wait; its log is kept on your Mac.
          </p>
        )}
        <ul className="deploy-items">
          {deploy.items.map((item) => (
            <li key={item.id}>
              <a href={itemUrl(view.id, item.id)}>{item.title}</a>
            </li>
          ))}
        </ul>
      </div>
      <button
        type="button"
        className="submit"
        disabled={running || busy}
        onClick={() => void press()}
      >
        {running ? "Deploying" : failed ? "Retry" : "Deploy"}
      </button>
      {error && (
        <p className="line-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * The number of items the factory works at once, in the line row: a field
 * with − and + (Enter or Set saves it, 1 to 10), what saving would do, what
 * the factory hasn't taken yet, and while more run than the number, how many
 * must finish before a new one starts.
 */
export function ParallelControl({
  view,
  lineRunning,
  factory,
}: {
  view: FactoryView;
  lineRunning: boolean;
  /** One of several factories: its own number, sent with its id. */
  factory?: FactoryLine;
}) {
  const parallel = factory
    ? factoryParallelView(view, factory)
    : parallelView(view);
  const owner = factory
    ? (view.ownerParallels?.[factory.id] ?? null)
    : (view.ownerParallel ?? null);
  const [draft, setDraft] = useState<string | null>(null);
  const [sent, setSent] = useState<number | null>(null);
  const [refused, setRefused] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fieldId = useId();
  const ownerAt = owner?.at ?? null;
  const wanted = parallel?.wanted ?? null;
  // The view caught up with what was sent: the field shows the view again.
  useEffect(() => setSent(null), [ownerAt, wanted]);
  if (!parallel) return null;

  // Sent, but the view hasn't brought it back yet.
  const unseen = sent !== null && owner?.to !== sent ? sent : null;
  const base = unseen ?? parallel.wanted;
  const shown = draft ?? String(base);
  const typed = /^\s*\d+\s*$/.test(shown) ? Number(shown) : null;
  const valid = typed !== null && typed >= 1 && typed <= 10;
  const dirty = draft !== null && draft.trim() !== String(base);
  const reset = () => {
    setDraft(null);
    setRefused(false);
    setError("");
  };
  const save = async () => {
    if (!dirty) return reset();
    if (!valid) return setRefused(true);
    setRefused(false);
    setError("");
    setBusy(true);
    try {
      await send(
        view.id,
        "POST",
        "parallel",
        factory ? { to: typed, factory: factory.id } : { to: typed },
      );
      setSent(typed);
      setDraft(null);
    } catch (failure) {
      const message =
        failure instanceof Error ? failure.message : String(failure);
      setError(
        /^Can't reach|^HTTP 5/.test(message)
          ? `kim couldn't be reached, so the number is still ${parallel.wanted}. Try again.`
          : message,
      );
    } finally {
      setBusy(false);
    }
  };
  const step = (by: number) => {
    const from = typed ?? parallel.wanted;
    const to = Math.min(10, Math.max(1, from + by));
    setRefused(false);
    setDraft(String(to));
  };
  const preview =
    dirty && valid && !refused
      ? parallelPreview(parallel, typed!, lineRunning)
      : null;
  const waitingFor = unseen === null ? parallel.pending : null;

  return (
    <>
      <span className="par">
        <label htmlFor={fieldId}>At a time</label>
        <span className={`stepper${refused ? " bad" : ""}`}>
          <button
            type="button"
            aria-label="One fewer"
            disabled={busy || (typed !== null && typed <= 1)}
            onClick={() => step(-1)}
          >
            −
          </button>
          <input
            id={fieldId}
            inputMode="numeric"
            autoComplete="off"
            value={shown}
            maxLength={4}
            aria-invalid={refused || undefined}
            aria-describedby={refused ? `${fieldId}-refused` : undefined}
            onChange={(event) => {
              setRefused(false);
              setDraft(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void save();
              } else if (event.key === "Escape") reset();
            }}
          />
          <button
            type="button"
            aria-label="One more"
            disabled={busy || (typed !== null && typed >= 10)}
            onClick={() => step(1)}
          >
            +
          </button>
        </span>
        {refused && (
          <span className="par-err" id={`${fieldId}-refused`} role="alert">
            1 to 10
          </span>
        )}
        {dirty ? (
          <span className="par-act">
            <button
              type="button"
              className="pbtn on"
              disabled={busy}
              onClick={() => void save()}
            >
              Set
            </button>
            <button type="button" className="skip" onClick={reset}>
              Cancel
            </button>
          </span>
        ) : (
          waitingFor !== null && (
            <span className="par-wait" role="status">
              <span
                className={`agent-dot${lineRunning ? " busy" : ""}`}
                aria-hidden="true"
              />
              <span>
                <b>
                  {parallel.now} → {waitingFor}
                </b>
                , waiting for the factory
              </span>
            </span>
          )
        )}
      </span>
      {preview ? (
        <p className="line-note" role="status">
          <span>
            <b>{preview.lead}</b>
            {preview.rest}
          </span>
        </p>
      ) : (
        <ParallelNotes
          parallel={parallel}
          waitingFor={dirty ? null : waitingFor}
          lineRunning={lineRunning}
        />
      )}
      {error && (
        <span className="line-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

/** What the factory does about the number: draining, waiting, or held by the machine. */
function ParallelNotes({
  parallel,
  waitingFor,
  lineRunning,
}: {
  parallel: ParallelView;
  waitingFor: number | null;
  lineRunning: boolean;
}) {
  const notes: ReactNode[] = [];
  if (parallel.draining !== null)
    notes.push(
      <>
        <b>
          {parallel.running} running, {parallel.now} at a time:
        </b>{" "}
        no new items until {parallel.draining} finish. Nothing is stopped.
      </>,
    );
  else if (waitingFor !== null && !lineRunning)
    notes.push(
      <>
        Nothing starts while the line is stopped. It fills to {waitingFor} when
        it runs again.
      </>,
    );
  else if (waitingFor !== null && waitingFor < parallel.running)
    notes.push(
      <>
        <b>Nothing is stopped.</b> The {parallel.running} running carry on.
      </>,
    );
  if (parallel.machineCap !== null)
    notes.push(
      <>
        <b>
          This machine allows {parallel.machineCap} session
          {parallel.machineCap === 1 ? "" : "s"} at once,
        </b>{" "}
        so {parallel.machineCap} run at a time, not {parallel.wanted}.
      </>,
    );
  return (
    <>
      {notes.map((note, index) => (
        <p key={index} className="line-note" role="status">
          <span>{note}</span>
        </p>
      ))}
    </>
  );
}

export function LineBar({ view }: { view: FactoryView }) {
  const line = lineView(view);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLInputElement | null>(null);
  const toggle = useRef<HTMLButtonElement | null>(null);
  const reasonId = useId();
  useEffect(() => {
    if (asking) field.current?.focus();
  }, [asking]);
  if (!line || !view.line) return null;

  const post = async (body: {
    state: "running" | "stopped";
    reason?: string;
  }) => {
    setBusy(true);
    setError("");
    try {
      await send(view.id, "POST", "line", {
        state: body.state,
        ...(body.reason ? { reason: await sealText(view, body.reason) } : {}),
      });
      setAsking(false);
      setReason("");
      requestAnimationFrame(() => toggle.current?.focus());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  const waiting = view.waiting.length;
  const working = view.line.working;
  const stopped = line.state === "stopped" || line.pending === "stopped";
  // Several factories: each has its own number, in its own region.
  const many = floorFactories(view.state).length > 0;
  const pendingParallel = parallelView(view)?.pending ?? null;
  const detail = [
    !many && pendingParallel === null
      ? `${view.line.parallel} at a time`
      : null,
    working === null
      ? null
      : working === 0
        ? "no sessions working"
        : `${working} session${working === 1 ? "" : "s"} working now`,
    `${waiting} item${waiting === 1 ? "" : "s"} waiting for you`,
  ]
    .filter(Boolean)
    .join(" · ");
  const machine = machineLine(view.state?.machine ?? null);

  return (
    <section
      className={`line-bar${stopped ? " is-stopped" : ""}`}
      aria-label="The line"
    >
      <span className="line-state" role="status">
        <span
          className={`agent-dot ${line.state === "stopped" ? "stopped" : "busy"}`}
          aria-hidden="true"
        />
        {line.word}
      </span>
      {!many && (
        <ParallelControl view={view} lineRunning={line.wanted === "running"} />
      )}
      <span className="line-detail">{detail}</span>
      {machine && <span className="line-machine">{machine}</span>}
      {line.reason && <span className="line-reason">{line.reason}</span>}
      <span className="spacer" />
      {!asking &&
        (line.wanted === "running" ? (
          <button
            ref={toggle}
            type="button"
            className="pbtn"
            disabled={busy}
            onClick={() => setAsking(true)}
          >
            Stop the line
          </button>
        ) : (
          <button
            ref={toggle}
            type="button"
            className="pbtn"
            disabled={busy}
            onClick={() => void post({ state: "running" })}
          >
            Run the line
          </button>
        ))}
      {asking && (
        <form
          className="line-stop"
          onSubmit={(event) => {
            event.preventDefault();
            if (!reason.trim()) {
              setError("Say why, so the reason shows on the floor.");
              field.current?.focus();
              return;
            }
            void post({ state: "stopped", reason: reason.trim() });
          }}
        >
          <label htmlFor={reasonId}>Why are you stopping the line?</label>
          <input
            ref={field}
            id={reasonId}
            className="field"
            value={reason}
            maxLength={2000}
            onChange={(event) => setReason(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setAsking(false);
            }}
            aria-describedby={error ? `${reasonId}-error` : undefined}
          />
          <button type="submit" className="pbtn on" disabled={busy}>
            Stop the line
          </button>
          <button
            type="button"
            className="skip"
            onClick={() => {
              setAsking(false);
              setError("");
              requestAnimationFrame(() => toggle.current?.focus());
            }}
          >
            Cancel
          </button>
        </form>
      )}
      {error && (
        <span className="line-error" id={`${reasonId}-error`} role="alert">
          {error}
        </span>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ measures

export function Measures({ view }: { view: FactoryView }) {
  const measures = view.state?.measures;
  if (!measures?.list.length) return null;
  return (
    <dl
      className="measures"
      aria-label={`Measures${measures.window ? `, ${measures.window}` : ""}`}
    >
      {measures.list.map((measure) => (
        <div className="measure" key={measure.id}>
          <dt>{measure.label}</dt>
          <dd>
            <span
              className={`value${/^green$/i.test(measure.value) ? " ok" : /^red$/i.test(measure.value) ? " bad" : ""}`}
            >
              {measure.value}
            </span>
            {measure.detail && <div className="note">{measure.detail}</div>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

// --------------------------------------------------------------------- items

export const KindTag = ({ item }: { item: FactoryItem }) => (
  <span className="tag kind">{item.kind}</span>
);

/** An item's tags, as the yellow marks ("Pulled forward for Stage 91"). */
export const Tags = ({ item }: { item: FactoryItem }) => (
  <>
    {item.tags.map((tag) => (
      <span className="pulled" key={tag}>
        {tag}
      </span>
    ))}
  </>
);

export function PrLink({ item }: { item: FactoryItem }) {
  if (!item.pr) return <span className="no-pr">No PR yet</span>;
  const href = safeHref(item.pr.url);
  return href ? (
    <a className="pr-link" href={href} target="_blank" rel="noreferrer">
      PR #{item.pr.number} <OutIcon />
      <span className="sr"> (opens in a new tab)</span>
    </a>
  ) : (
    <span className="no-pr">PR #{item.pr.number}</span>
  );
}

/**
 * How long an item has run and the tokens it used, on one small line:
 * "3h 10m · 600k in · 69k out · 93% cached", or "3h 10m · 850k tokens" from
 * an engine before kinds. Nothing when the engine sent neither.
 */
export function Usage({ item, now }: { item: FactoryItem; now: number }) {
  const usage = itemUsage(item, now);
  if (!usage) return null;
  return (
    <span className="usage">
      {item.startedAt && (
        <span className="sr">{item.finishedAt ? "Took " : "Running for "}</span>
      )}
      {usage}
    </span>
  );
}

export function Counts({ item }: { item: FactoryItem }) {
  const one = (count: number, single: string, many: string) => (
    <div className={count ? "" : "zero"}>
      <dt>{count === 1 ? single : many}</dt>
      <dd>{count}</dd>
    </div>
  );
  return (
    <dl className="counts">
      {one(item.counts.bounces, "bounce", "bounces")}
      {one(item.counts.ciFixes, "CI fix", "CI fixes")}
      {one(item.counts.changesAsked, "change asked", "changes asked")}
    </dl>
  );
}

// -------------------------------------------------------------------- stages

const PIP: Record<FactoryStage["steps"][number]["state"], string> = {
  built: "built",
  building: "now",
  pulled: "pull",
  "not-built": "",
};

export const Pips = ({ stage }: { stage: FactoryStage }) => (
  <span className="pips" aria-hidden="true">
    {stage.steps.map((step) => (
      <i key={step.id} className={PIP[step.state]} />
    ))}
  </span>
);
export const stepClass = (state: FactoryStage["steps"][number]["state"]) =>
  PIP[state];

/** The stage order, compact: beside the floor's list. */
export function StagePanel({ view }: { view: FactoryView }) {
  const { active } = stageLists(view);
  if (!active.length) return null;
  return (
    <section className="card stage-panel" aria-label="Stage order">
      <div className="stage-panel-head">
        <h2 className="eyebrow">Stage order</h2>
        <span className="spacer" />
        <a href={stagesUrl(view.id)}>Change the order</a>
      </div>
      <ol className="stage-mini">
        {active.map((stage, index) => (
          <li key={stage.id}>
            <span className="rank">{index + 1}</span>
            <span className="row1">
              <span className="name">{stage.title}</span>
              {index === 0 && stage.state === "in-progress" && (
                <span className="state-badge state-agent">In progress</span>
              )}
            </span>
            <span className="sub">
              <Pips stage={stage} />
              <span>{stepsBuiltWords(stage)}</span>
              {index > 0 &&
                stage.notes.map((note, at) => (
                  <span className="pulled" key={at}>
                    {note.label}
                  </span>
                ))}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ----------------------------------------------------------------- decisions

/** This device's clock when each decision came back, by gate and round. */
const decidedHere = new Map<string, number>();
export const noteDecided = (decision: FactoryDecision) =>
  decidedHere.set(`${decision.gate}#${decision.round}`, Date.now());

/**
 * A decision, once made: what it did, and Undo while the engine doesn't
 * have it yet (the service holds it for ten seconds).
 */
export function Decided({
  view,
  decision,
  text,
}: {
  view: FactoryView;
  decision: FactoryDecision;
  text: string;
}) {
  const local = decidedHere.get(`${decision.gate}#${decision.round}`);
  const [over, setOver] = useState(
    () => undoLeft(decision, Date.now(), local) <= 0,
  );
  const now = useNow(250, !over);
  const left = over ? 0 : undoLeft(decision, now, local);
  useEffect(() => {
    if (!over && left <= 0) setOver(true);
  }, [left, over]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const undo = async () => {
    setBusy(true);
    setError("");
    try {
      await send(
        view.id,
        "DELETE",
        `gates/${encodeURIComponent(decision.gate)}/decision`,
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setOver(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="decided">
      <p role="status">{text}</p>
      {left > 0 && (
        <button
          type="button"
          className="pbtn"
          disabled={busy}
          onClick={() => void undo()}
        >
          Undo
          <span className="undo-left" aria-hidden="true">
            {Math.ceil(left / 1000)} s
          </span>
        </button>
      )}
      {error && (
        <span className="line-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

/** The top of a gate or item page: what it is, its facts, and its badge. */
export function GateHead({
  eyebrow,
  title,
  meta,
  badge,
}: {
  eyebrow: string;
  title: string;
  meta: ReactNode;
  badge: { label: string; className: string };
}) {
  return (
    <div className="gate-head">
      <div className="gate-head-main">
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        <p className="gate-meta">{meta}</p>
      </div>
      <span className={`state-badge ${badge.className}`}>{badge.label}</span>
    </div>
  );
}

/**
 * What the engine says about a gate, as Markdown: a lead sentence, then
 * whatever follows it (a list of what was checked).
 */
export function GateSummary({ text }: { text: string | null }) {
  if (!text?.trim()) return null;
  return (
    <div className="gate-summary md">
      <Markdown remarkPlugins={[remarkGfm]}>{text}</Markdown>
    </div>
  );
}

/** A session an agent ran: a link when the engine gave its address. */
export function SessionLink({
  session,
  className = "session",
}: {
  session: { title: string; url: string | null };
  className?: string;
}) {
  const href = safeHref(session.url);
  return href ? (
    <a className={className} href={href} target="_blank" rel="noreferrer">
      {session.title} <OutIcon />
      <span className="sr"> (opens in a new tab)</span>
    </a>
  ) : (
    <span className={className}>{session.title}</span>
  );
}
