import { useState } from "react";
import type { FactoryItem, FactoryView } from "../../shared/factory.js";
import { relativeTime } from "../overview.js";
import {
  floorStations,
  floorSummary,
  gateAction,
  gateUrl,
  waitingNote,
  itemState,
  itemUrl,
  listOrder,
  sessionUrl,
  waitingKey,
  newestFirst,
  readFloorView,
  shownFloorView,
  stageLists,
  stagesUrl,
  stepsBuilt,
  TERMINAL_SHOWN,
  writeFloorView,
  type FloorView,
  type Station,
} from "./logic.js";
import {
  Counts,
  KindTag,
  LineBar,
  Measures,
  NoState,
  Pips,
  PrLink,
  RightIcon,
  Shell,
  StagePanel,
  Tags,
} from "./parts.js";
import { useFactory, useNow, usePhone } from "./useFactory.js";

/**
 * The factory's floor: what waits for the owner first, then every item by
 * station, as a list or as a board of station columns. A phone always
 * gets the list.
 */
export function Floor({ factory }: { factory: string }) {
  const page = useFactory(factory);
  const phone = usePhone();
  const [chosen, setChosen] = useState<FloorView>(() => readFloorView());
  const shown = shownFloorView(chosen, phone);
  const choose = (next: FloorView) => {
    setChosen(next);
    writeFloorView(next);
  };
  return (
    <Shell page={page} title="Factory" crumbs={[{ label: "Factory" }]} wide>
      {(view) => (
        <>
          <div className="home-head sub">
            <h1>Factory</h1>
            {view.state && (
              <span className="home-summary">{floorSummary(view)}</span>
            )}
            <span className="spacer" />
            {view.state && !phone && (
              <div className="seg floor-switch" role="group" aria-label="View">
                {(["list", "board"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={shown === option ? "on" : ""}
                    aria-pressed={shown === option}
                    onClick={() => choose(option)}
                  >
                    {option === "list" ? "List" : "Board"}
                  </button>
                ))}
              </div>
            )}
          </div>
          {!view.state ? (
            <NoState />
          ) : shown === "board" ? (
            <Board view={view} />
          ) : (
            <List view={view} />
          )}
        </>
      )}
    </Shell>
  );
}

const floorItems = (view: FactoryView) => {
  const state = view.state!;
  const stations = floorStations(state);
  const at = (station: Station) =>
    newestFirst(state.items.filter((item) => item.station === station.id));
  const label = (id: string) =>
    state.stations.find((station) => station.id === id)?.label ?? id;
  const waiting = view.waiting.flatMap((thing) => {
    const item = state.items.find((known) => known.id === thing.item);
    return item ? [{ item, thing }] : [];
  });
  return { state, stations, at, label, waiting };
};

/** What the owner does about an item that waits: open its gate, or the item. */
function WaitingAction({
  view,
  thing,
}: {
  view: FactoryView;
  thing: FactoryView["waiting"][number];
}) {
  if (thing.approval)
    return (
      <a className="submit" href={sessionUrl(view.id, thing.approval.session)}>
        {gateAction(thing)}
      </a>
    );
  return thing.gate ? (
    <a className="submit" href={gateUrl(view.id, thing.gate)}>
      {gateAction(thing)}
    </a>
  ) : (
    <a className="submit" href={itemUrl(view.id, thing.item)}>
      See what it needs
    </a>
  );
}

function Last({
  item,
  busy,
  now,
  note,
}: {
  item: FactoryItem;
  busy: boolean;
  now: number;
  /** Shown instead of the item's activity: why it is blocked. */
  note?: string | undefined;
}) {
  return (
    <span className="floor-row-last">
      {busy && <span className="agent-dot busy" aria-hidden="true" />}
      <span>
        {note ?? item.activity}{" "}
        <span className="when">
          {(note ?? item.activity) ? "· " : ""}
          {relativeTime(item.updatedAt, now)}
        </span>
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------- list

function Row({
  view,
  item,
  now,
  station,
  thing,
}: {
  view: FactoryView;
  item: FactoryItem;
  now: number;
  /** The station's name, where the row isn't under it. */
  station?: string;
  thing?: FactoryView["waiting"][number];
}) {
  const state = itemState(item, view);
  return (
    <div className={`home-row floor-row ${state}`}>
      <span className="home-row-main">
        <a className="home-row-title" href={itemUrl(view.id, item.id)}>
          {item.title}
        </a>
        <span className="home-row-meta">
          {station && <span className="station-word">{station}</span>}
          <span className="item-id">{item.id}</span>
          <KindTag item={item} />
          <Tags item={item} />
        </span>
        <Last
          item={item}
          now={now}
          busy={state === "agent" && view.line?.state !== "stopped"}
          note={thing ? waitingNote(thing) : undefined}
        />
      </span>
      <span className="floor-row-side">
        <Counts item={item} />
        <PrLink item={item} />
      </span>
      {thing && <WaitingAction view={view} thing={thing} />}
    </div>
  );
}

function List({ view }: { view: FactoryView }) {
  const { state, stations, at, label, waiting } = floorItems(view);
  const now = useNow(30_000);
  const [all, setAll] = useState<ReadonlySet<string>>(new Set());
  const waitingIds = new Set(waiting.map(({ item }) => item.id));
  return (
    <>
      <LineBar view={view} />
      <nav
        className="pipeline"
        aria-label="Items at each station"
        style={{ ["--cells" as string]: stations.length }}
      >
        {stations.map((station) => {
          const items = at(station);
          const mine = items.filter((item) => waitingIds.has(item.id)).length;
          const busy =
            !station.terminal &&
            view.line?.state !== "stopped" &&
            items.some((item) => itemState(item, view) === "agent");
          return (
            <a
              key={station.id}
              className={`pipe-cell${mine ? " you" : ""}${items.length ? "" : " none"}`}
              href={`#st-${mine ? "waiting" : station.id}`}
            >
              <span className="pipe-count">
                {items.length}
                {busy && <span className="agent-dot busy" aria-hidden="true" />}
              </span>
              <span className="pipe-name">{station.label}</span>
              {mine > 0 && <span className="sr">, {mine} waiting for you</span>}
            </a>
          );
        })}
      </nav>
      <div className="floor-grid">
        <div className="floor-main">
          {waiting.length > 0 && (
            <section
              className="home-list waiting-list"
              id="st-waiting"
              aria-label="Waiting for you"
            >
              <h2>
                Waiting for you{" "}
                <span className="waiting-dot">{waiting.length}</span>
              </h2>
              {waiting.map(({ item, thing }) => (
                <Row
                  key={waitingKey(thing)}
                  view={view}
                  item={item}
                  now={now}
                  station={label(item.station)}
                  thing={thing}
                />
              ))}
            </section>
          )}
          {listOrder(stations).map((station) => {
            const items = at(station).filter(
              (item) => !waitingIds.has(item.id),
            );
            if (!items.length) return null;
            const trimmed =
              station.terminal && !all.has(station.id)
                ? items.slice(0, TERMINAL_SHOWN)
                : items;
            return (
              <section
                key={station.id}
                className="home-list"
                id={`st-${station.id}`}
                aria-label={station.label}
              >
                <h2>
                  {station.label}{" "}
                  <span className="group-count">{items.length}</span>
                </h2>
                {trimmed.map((item) => (
                  <Row key={item.id} view={view} item={item} now={now} />
                ))}
                {trimmed.length < items.length && (
                  <button
                    type="button"
                    className="home-row more-row"
                    onClick={() => setAll(new Set([...all, station.id]))}
                  >
                    Show {items.length - trimmed.length} more
                  </button>
                )}
              </section>
            );
          })}
          {!state.items.length && (
            <p className="home-empty">Nothing is on the line.</p>
          )}
        </div>
        <aside className="floor-aside">
          <StagePanel view={view} />
          {state.measures.list.length > 0 && (
            <section className="card measures-card" aria-label="Measures">
              <h2 className="eyebrow">
                Measures{" "}
                {state.measures.window && (
                  <span className="eyebrow-note">{state.measures.window}</span>
                )}
              </h2>
              <Measures view={view} />
            </section>
          )}
        </aside>
      </div>
    </>
  );
}

// --------------------------------------------------------------------- board

function Card({
  view,
  item,
  now,
}: {
  view: FactoryView;
  item: FactoryItem;
  now: number;
}) {
  const state = itemState(item, view);
  return (
    <article className={`item-card ${state}`}>
      <div className="item-card-top">
        <KindTag item={item} />
        <span className="item-id">{item.id}</span>
        <span className="spacer" />
        {state === "agent" && view.line?.state !== "stopped" && (
          <span
            className="agent-dot busy"
            role="img"
            aria-label="An agent is working on this"
          />
        )}
      </div>
      <a className="item-card-title" href={itemUrl(view.id, item.id)}>
        {item.title}
      </a>
      <Tags item={item} />
      <p className="item-card-last">
        {item.activity}{" "}
        <span className="when">
          {item.activity ? "· " : ""}
          {relativeTime(item.updatedAt, now)}
        </span>
      </p>
      <Counts item={item} />
      <div className="item-card-foot">
        <PrLink item={item} />
        {state === "you" && (
          <span className="state-badge state-you">Waiting for you</span>
        )}
      </div>
    </article>
  );
}

function StageNow({ view }: { view: FactoryView }) {
  const { active } = stageLists(view);
  const top = active[0];
  if (!top) return null;
  const pulled = active
    .slice(1)
    .reduce(
      (count, stage) =>
        count + stage.steps.filter((step) => step.state === "pulled").length,
      0,
    );
  const next = active[1];
  return (
    <a className="stage-now" href={stagesUrl(view.id)}>
      <span className="eyebrow">Working on</span>
      <span className="stage-now-name">{top.title}</span>
      <span className="stage-now-steps">
        <Pips stage={top} /> {stepsBuilt(top)} of {top.steps.length} steps built
      </span>
      {pulled > 0 && (
        <span className="pulled">
          {pulled} step{pulled === 1 ? "" : "s"} pulled forward from other
          stages
        </span>
      )}
      <span className="spacer" />
      <span className="stage-now-link">
        {next ? `Next: ${next.title.split(":")[0]} · ` : ""}Stage order{" "}
        <RightIcon />
      </span>
    </a>
  );
}

function Board({ view }: { view: FactoryView }) {
  const { stations, at, label, waiting } = floorItems(view);
  const now = useNow(30_000);
  const [all, setAll] = useState<ReadonlySet<string>>(new Set());
  const waitingIds = new Set(waiting.map(({ item }) => item.id));
  return (
    <>
      <LineBar view={view} />
      <Measures view={view} />
      <StageNow view={view} />
      {waiting.length > 0 && (
        <section
          className="home-list waiting-lane"
          aria-label="Waiting for you"
        >
          <h2>
            Waiting for you{" "}
            <span className="waiting-dot">{waiting.length}</span>
          </h2>
          {waiting.map(({ item, thing }) => (
            <div className="home-row" key={waitingKey(thing)}>
              <span className="home-row-main">
                <a className="home-row-title" href={itemUrl(view.id, item.id)}>
                  {item.title}
                </a>
                <span className="home-row-meta">
                  <span className="station-word">{label(item.station)}</span>
                  <span className="item-id">{item.id}</span>
                  <span>
                    {waitingNote(thing) ?? item.activity}
                    {(waitingNote(thing) ?? item.activity) ? " · " : ""}
                    {relativeTime(item.updatedAt, now)}
                  </span>
                </span>
              </span>
              <WaitingAction view={view} thing={thing} />
            </div>
          ))}
        </section>
      )}
      <div className="board-wrap">
        <div
          className="board"
          tabIndex={0}
          role="group"
          aria-label="Items by station"
        >
          {stations.map((station) => {
            const items = at(station);
            if (!items.length)
              return (
                <section
                  key={station.id}
                  className="station empty-station"
                  aria-label={`${station.label}: no items`}
                >
                  <h3>{station.label}</h3>
                  <span className="station-count">0</span>
                </section>
              );
            const trimmed =
              station.terminal && !all.has(station.id)
                ? items.slice(0, TERMINAL_SHOWN)
                : items;
            return (
              <section
                key={station.id}
                className={`station${items.some((item) => waitingIds.has(item.id)) ? " waiting" : ""}`}
                aria-label={station.label}
              >
                <header>
                  <h3>{station.label}</h3>
                  <span className="station-count">{items.length}</span>
                </header>
                {trimmed.map((item) => (
                  <Card key={item.id} view={view} item={item} now={now} />
                ))}
                {trimmed.length < items.length && (
                  <button
                    type="button"
                    className="more"
                    onClick={() => setAll(new Set([...all, station.id]))}
                  >
                    Show {items.length - trimmed.length} more
                  </button>
                )}
              </section>
            );
          })}
        </div>
      </div>
      <p className="board-hint">
        Stations with nothing in them fold to a rail. Scroll the board sideways
        for the rest.
      </p>
    </>
  );
}
