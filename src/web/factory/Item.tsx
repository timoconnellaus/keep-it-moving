import { useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type {
  FactoryItem,
  FactoryKinds,
  FactoryRetro,
  FactoryView,
} from "../../shared/factory.js";
import {
  decisionFor,
  decisionWord,
  eventKind,
  GATE_NAMES,
  gateUrl,
  historyMatches,
  cacheHitPercent,
  compactCount,
  itemBadge,
  itemDuration,
  itemSessions,
  sessionBadge,
  sessionUrl,
  safeHref,
  stageStepOf,
  stageUrl,
  foldDetail,
  retroFollowed,
  type HistoryEvent,
  type Station,
  type HistoryFilter,
} from "./logic.js";
import {
  floorCrumb,
  GateHead,
  KindTag,
  Missing,
  NoState,
  OutIcon,
  PrLink,
  RightIcon,
  Shell,
  Tags,
} from "./parts.js";
import { relativeTime } from "../overview.js";
import { useFactory, useNow } from "./useFactory.js";

// Where the item came from; a stage's step links to that step on its stage's page.
function Source({ view, source }: { view: FactoryView; source: string }) {
  const at = stageStepOf(source);
  if (!at) return <span>{source}</span>;
  return (
    <a className="pr-link" href={stageUrl(view.id, at.stage, at.step)}>
      {source}
    </a>
  );
}

export function Item({ factory, item }: { factory: string; item: string }) {
  const page = useFactory(factory);
  return (
    <Shell
      page={page}
      title={`${item} history`}
      crumbs={[...(page.view ? [floorCrumb(page.view)] : []), { label: item }]}
    >
      {(view) => {
        if (!view.state) return <NoState />;
        const found = view.state.items.find((known) => known.id === item);
        return found ? (
          <ItemView view={view} item={found} />
        ) : (
          <Missing what={`Item ${item}`} view={view} />
        );
      }}
    </Shell>
  );
}

const FILTERS: Array<[HistoryFilter, string]> = [
  ["all", "All"],
  ["yours", "Yours"],
  ["failures", "Failures"],
];

const dayOf = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

/** An item: its page, and what its sheet on the floor shows. */
export function ItemView({
  view,
  item,
}: {
  view: FactoryView;
  item: FactoryItem;
}) {
  const state = view.state!;
  const now = useNow(60_000, Boolean(item.startedAt && !item.finishedAt));
  const duration = itemDuration(item, now);
  const [filter, setFilter] = useState<HistoryFilter>("all");
  // An item with a retro has two views: its history, and its retro.
  const [tab, setTab] = useState<"history" | "retro">("history");
  const shownTab = item.retro ? tab : "history";
  const shown = item.history.filter((event) => historyMatches(event, filter));
  // The stations it passes through, and the resting place it is in, if any.
  const here = state.stations.findIndex(
    (station) => station.id === item.station,
  );
  const track = state.stations.filter(
    (station, index) =>
      !station.terminal ||
      index === here ||
      (!state.stations[here]?.terminal &&
        station === state.stations.find((known) => known.terminal)),
  );
  const at = track.findIndex((station) => station.id === item.station);
  const gates = state.gates.filter((gate) => gate.item === item.id);
  const waiting = view.waiting.find(
    (thing) => thing.item === item.id && !thing.approval,
  );
  const approval = view.waiting.find(
    (thing) => thing.item === item.id && thing.approval,
  );
  const sessions = itemSessions(view, item.id);
  const stationLabel = (id: string | null) =>
    state.stations.find((station) => station.id === id)?.label;

  let day = "";
  const historyCard = (
    <section
      className={item.retro ? "history-panel" : "card history"}
      aria-label="History"
    >
      <div className="history-head">
        <h2>History</h2>
        <span className="hint">
          {shown.length === item.history.length
            ? `${item.history.length} event${item.history.length === 1 ? "" : "s"}`
            : `${shown.length} of ${item.history.length} events`}{" "}
          · oldest first
        </span>
        <span className="spacer" />
        <div className="seg" role="group" aria-label="Show">
          {FILTERS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={filter === value ? "on" : ""}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="history-none">
          {item.history.length === 0
            ? "Nothing has happened to this item yet."
            : filter === "yours"
              ? "You haven't decided anything on this item."
              : "Nothing has failed on this item."}
        </p>
      ) : (
        <ol className="timeline">
          {shown.map((event, index) => {
            const heading = dayOf(event.at);
            const first = heading !== day;
            day = heading;
            return (
              <Event
                key={`${event.at}-${index}`}
                view={view}
                event={event}
                day={first ? heading : null}
                station={stationLabel(event.station)}
              />
            );
          })}
        </ol>
      )}
    </section>
  );
  return (
    <>
      <GateHead
        eyebrow="Item"
        title={item.title}
        badge={itemBadge(item, view)}
        meta={
          <>
            <span className="item-id">{item.id}</span>
            <KindTag item={item} />
            {item.source && <Source view={view} source={item.source} />}
            <Tags item={item} />
            <PrLink item={item} />
            {item.links.map((link, index) => (
              <EventLink key={index} view={view} link={link} />
            ))}
          </>
        }
      />
      {waiting && (
        <div className="item-waiting">
          <span>
            <b>Waiting for you.</b> {waiting.reason}
          </span>
          {waiting.gate && (
            <a className="submit" href={gateUrl(view.id, waiting.gate)}>
              {waiting.gateType === "decision" ? "Decide" : "Open the gate"}
            </a>
          )}
        </div>
      )}

      {approval?.approval && (
        <div className="item-waiting">
          <span>
            <b>Waiting for you.</b>{" "}
            {`The ${approval.approval.role} needs approval: ${approval.approval.tool}`}
          </span>
          <a
            className="submit"
            href={sessionUrl(view.id, approval.approval.session)}
          >
            Approve
          </a>
        </div>
      )}

      <ol className="track" aria-label="Stations this item goes through">
        {track.map((station, index) => (
          <li
            key={station.id}
            className={`${index <= at ? "passed" : ""}${index === at ? " here" : ""}`}
            aria-current={index === at ? "step" : undefined}
          >
            <span>{station.label}</span>
          </li>
        ))}
      </ol>

      <div className="item-grid">
        {item.retro ? (
          <div className="card history">
            <ItemTabs tab={shownTab} onChoose={setTab} />
            <div
              role="tabpanel"
              id={`item-panel-${shownTab}`}
              aria-labelledby={`item-tab-${shownTab}`}
            >
              {shownTab === "retro" ? (
                <RetroPanel retro={item.retro} stations={state.stations} />
              ) : (
                historyCard
              )}
            </div>
          </div>
        ) : (
          historyCard
        )}
        <aside className="item-aside">
          <section className="card facts" aria-label="Summary">
            <h2 className="eyebrow">Summary</h2>
            <dl>
              {duration && (
                <div>
                  <dt>{item.finishedAt ? "Time taken" : "Running for"}</dt>
                  <dd>{duration}</dd>
                </div>
              )}
              {item.kinds ? (
                <KindRows kinds={item.kinds} />
              ) : (
                item.tokens !== null && (
                  <div>
                    <dt>Tokens</dt>
                    <dd title={item.tokens.toLocaleString("en")}>
                      {compactCount(item.tokens)}
                    </dd>
                  </div>
                )
              )}
              {item.summary.map((fact, index) => (
                <div key={index}>
                  <dt>{fact.label}</dt>
                  <dd>
                    {fact.value} {fact.detail && <span>{fact.detail}</span>}
                  </dd>
                </div>
              ))}
              <div>
                <dt>Bounces</dt>
                <dd>{item.counts.bounces}</dd>
              </div>
              <div>
                <dt>CI fixes</dt>
                <dd>{item.counts.ciFixes}</dd>
              </div>
              <div>
                <dt>Changes asked</dt>
                <dd>{item.counts.changesAsked}</dd>
              </div>
            </dl>
          </section>
          {sessions.length > 0 && (
            <section className="card facts" aria-label="Sessions">
              <h2 className="eyebrow">Sessions</h2>
              {sessions.map((session) => {
                const badge = sessionBadge(session);
                return (
                  <a
                    className="gate-row session-row"
                    key={session.id}
                    href={sessionUrl(view.id, session.id)}
                  >
                    <span className="session-row-main">
                      <span className="session-row-role">
                        {session.connected && session.state === "live" && (
                          <span className="agent-dot busy" aria-hidden="true" />
                        )}
                        {session.role}
                      </span>
                      {session.title && (
                        <span className="session-row-title">
                          {session.title}
                        </span>
                      )}
                      <span className="session-row-when">
                        {relativeTime(session.updatedAt)}
                      </span>
                    </span>
                    <span className={`state-badge ${badge.className}`}>
                      {badge.label}
                    </span>
                  </a>
                );
              })}
            </section>
          )}
          {gates.length > 0 && (
            <section className="card facts" aria-label="Your gates">
              <h2 className="eyebrow">Your gates</h2>
              {gates.map((gate) => {
                const decision = decisionFor(view, gate);
                return (
                  <a
                    className="gate-row"
                    key={gate.id}
                    href={gateUrl(view.id, gate.id)}
                  >
                    <span>
                      {GATE_NAMES[gate.type]}
                      {gate.round > 1 || gate.type === "mockup"
                        ? `, round ${gate.round}`
                        : ""}
                    </span>
                    {decision ? (
                      <span className="state-badge state-done">
                        {decisionWord(decision, gate)}
                      </span>
                    ) : gate.status === "open" ? (
                      <span className="state-badge state-you">
                        Waiting for you
                      </span>
                    ) : (
                      <span className="state-badge state-done">Closed</span>
                    )}
                  </a>
                );
              })}
            </section>
          )}
        </aside>
      </div>
    </>
  );
}

const ITEM_TABS = [
  ["history", "History"],
  ["retro", "Retro"],
] as const;

// The item page's views, when it has a retro: History and Retro.
function ItemTabs({
  tab,
  onChoose,
}: {
  tab: "history" | "retro";
  onChoose: (tab: "history" | "retro") => void;
}) {
  return (
    <div className="tabs item-tabs" role="tablist" aria-label="Item views">
      {ITEM_TABS.map(([key, label]) => (
        <button
          key={key}
          type="button"
          role="tab"
          id={`item-tab-${key}`}
          aria-selected={key === tab}
          aria-controls={`item-panel-${key}`}
          tabIndex={key === tab ? 0 : -1}
          className={key === tab ? "on" : ""}
          onClick={() => onChoose(key)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
            const next: "history" | "retro" =
              key === "history" ? "retro" : "history";
            onChoose(next);
            document.getElementById(`item-tab-${next}`)?.focus();
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

// What went wrong on the item, and once its retro is recorded: the cause,
// the fix, the issue it filed and how that issue is getting on.
function RetroPanel({
  retro,
  stations,
}: {
  retro: FactoryRetro;
  stations: Station[];
}) {
  const href = retro.url ? safeHref(retro.url) : null;
  const followed = retroFollowed(retro, stations);
  return (
    <div className="retro-panel">
      <h2>Retro</h2>
      <section aria-label="What went wrong">
        <h3 className="eyebrow">What went wrong</h3>
        {retro.troubles.length ? (
          <ul className="retro-troubles">
            {retro.troubles.map((trouble, index) => (
              <li key={index}>{trouble}</li>
            ))}
          </ul>
        ) : (
          <p className="hint">Nothing was noted.</p>
        )}
      </section>
      {retro.cause === null ? (
        <p className="retro-pending">
          The retro is looking at what went wrong. The item is done once it
          records its findings.
        </p>
      ) : (
        <dl className="retro-facts">
          <div>
            <dt>Cause</dt>
            <dd>{retro.cause}</dd>
          </div>
          {retro.fix && (
            <div>
              <dt>Fix</dt>
              <dd>{retro.fix}</dd>
            </div>
          )}
          {retro.issue && (
            <div>
              <dt>Fix issue</dt>
              <dd>
                {href ? (
                  <a
                    className="pr-link"
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                  >
                    #{retro.issue} <OutIcon />
                    <span className="sr"> (opens in a new tab)</span>
                  </a>
                ) : (
                  `#${retro.issue}`
                )}
              </dd>
            </div>
          )}
          {followed && (
            <div>
              <dt>Progress</dt>
              <dd>{followed}</dd>
            </div>
          )}
          {!retro.action && (
            <div>
              <dt>Follow-up</dt>
              <dd>Recorded with no fix filed</dd>
            </div>
          )}
        </dl>
      )}
    </div>
  );
}

function EventLink({
  view,
  link,
}: {
  view: FactoryView;
  link: HistoryEvent["links"][number];
}) {
  if (link.gate)
    return view.state?.gates.some((gate) => gate.id === link.gate) ? (
      <a className="gate-link" href={gateUrl(view.id, link.gate)}>
        {link.label} <RightIcon />
      </a>
    ) : null;
  const href = safeHref(link.url);
  return href ? (
    <a className="pr-link" href={href} target="_blank" rel="noreferrer">
      {link.label} <OutIcon />
      <span className="sr"> (opens in a new tab)</span>
    </a>
  ) : (
    <span>{link.label}</span>
  );
}

function Event({
  view,
  event,
  day,
  station,
}: {
  view: FactoryView;
  event: HistoryEvent;
  day: string | null;
  station: string | undefined;
}) {
  const kind = eventKind(event);
  const { lead, more } = foldDetail(event.summary, event.detail);
  return (
    <>
      {day && <li className="day">{day}</li>}
      <li className={`event ${kind}`}>
        <span className="event-dot" aria-hidden="true" />
        <div className="event-main">
          <div className="event-top">
            <h3>{event.title}</h3>
            {station && <span className="tag">{station}</span>}
            {event.tag && <span className="count-mark">{event.tag}</span>}
            <span className="spacer" />
            <time dateTime={event.at}>{timeOf(event.at)}</time>
          </div>
          {lead && (
            <div className="event-lead md">
              <Markdown remarkPlugins={[remarkGfm]}>{lead}</Markdown>
            </div>
          )}
          {more && (
            <details className="event-more">
              <summary>
                {event.outcome === "fail" ? "Full finding" : "More"}
              </summary>
              <div className="event-detail md">
                <Markdown remarkPlugins={[remarkGfm]}>{more}</Markdown>
              </div>
            </details>
          )}
          {(event.sessions.length > 0 || event.links.length > 0) && (
            <div className="event-links">
              {event.sessions.map((session, index) => {
                const href = safeHref(session.url);
                const inner = (
                  <>
                    <span className="session-name">{session.title}</span>
                    {(session.agent || session.duration) && (
                      <span className="session-meta">
                        {[session.agent, session.duration]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    )}
                  </>
                );
                return href ? (
                  <a
                    key={index}
                    className="session-link"
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {inner}
                    <OutIcon />
                    <span className="sr"> (opens in a new tab)</span>
                  </a>
                ) : (
                  <span key={index} className="session-link">
                    {inner}
                  </span>
                );
              })}
              {event.links.map((link, index) => (
                <EventLink key={index} view={view} link={link} />
              ))}
            </div>
          )}
        </div>
      </li>
    </>
  );
}

/**
 * What an item's sessions used, by kind: in (what wasn't read from the
 * cache), out, and the share of input read from the cache, each with its
 * full numbers on hover.
 */
function KindRows({ kinds }: { kinds: FactoryKinds }) {
  const full = (count: number) => count.toLocaleString("en");
  const fresh = kinds.input + kinds.cacheWrite;
  const all = fresh + kinds.cacheRead;
  return (
    <>
      <div>
        <dt>In</dt>
        <dd title={full(fresh)}>{compactCount(fresh)}</dd>
      </div>
      <div>
        <dt>Out</dt>
        <dd title={full(kinds.output)}>{compactCount(kinds.output)}</dd>
      </div>
      <div>
        <dt>Cached</dt>
        <dd
          title={`${full(kinds.cacheRead)} of ${full(all)} input tokens from the cache`}
        >
          {cacheHitPercent(kinds)}%
        </dd>
      </div>
    </>
  );
}
