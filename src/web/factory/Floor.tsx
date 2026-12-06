import { useEffect, useState, type MouseEvent } from "react";
import { LOCKED } from "../../shared/crypto.js";
import type { FactoryItem, FactoryView } from "../../shared/factory.js";
import { relativeTime } from "../overview.js";
import { ItemSheet } from "./ItemSheet.js";
import {
  factoryStations,
  factoryUrl,
  floorFactories,
  floorStations,
  itemsOfFactory,
  lineView,
  floorSummary,
  gateAction,
  gateUrl,
  waitingNote,
  heldOn,
  isFolded,
  itemState,
  itemUrl,
  listOrder,
  readFolds,
  sessionUrl,
  waitingKey,
  newestFirst,
  readFloorView,
  sheetItem,
  sheetUrl,
  shownFloorView,
  backlogOf,
  backlogUrl,
  chatUrl,
  firstSentence,
  nextInBacklog,
  runsFromIssues,
  stageLists,
  stagesUrl,
  stepsBuiltWords,
  TERMINAL_SHOWN,
  waitingCount,
  withFold,
  writeFloorView,
  writeFolds,
  type FactoryLine,
  type Folds,
  type FloorView,
  type Station,
} from "./logic.js";
import {
  Counts,
  DeployBanner,
  DownIcon,
  ExpandIcon,
  KindTag,
  LeftIcon,
  LineBar,
  Measures,
  NoState,
  ParallelControl,
  Pips,
  PrLink,
  RightIcon,
  Shell,
  StagePanel,
  Tags,
  UpIcon,
  Usage,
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

  const fold = useFold(factory);

  // The item whose sheet is open: the address says which, so Back closes it.
  const [sheet, setSheet] = useState<string | null>(() =>
    sheetItem(window.location.search),
  );
  useEffect(() => {
    const read = () => setSheet(sheetItem(window.location.search));
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, []);
  const open = (item: string) => {
    window.history.pushState({ kimSheet: true }, "", sheetUrl(factory, item));
    setSheet(item);
  };
  const close = () => {
    // Opened here: Back is the way out. Opened by its address: there is no
    // floor behind it to go back to.
    if ((window.history.state as { kimSheet?: boolean } | null)?.kimSheet)
      window.history.back();
    else {
      window.history.replaceState(null, "", factoryUrl(factory));
      setSheet(null);
    }
  };

  return (
    <Shell
      page={page}
      title="Factory"
      crumbs={[{ label: "Factory" }]}
      views="floor"
    >
      {(view) => {
        const opened = view.state?.items.find((item) => item.id === sheet);
        const mine = waitingCount(view);
        const many = floorFactories(view.state);
        return (
          <>
            <div className="home-head sub">
              <h1>Factory</h1>
              {view.state && mine > 0 && (
                <span className="state-badge state-you">
                  {mine} waiting for you
                </span>
              )}
              {view.state && (
                <span className="home-summary">
                  {floorSummary(view, false)}
                </span>
              )}
              <span className="spacer" />
              {view.state && !phone && !many.length && (
                <div
                  className="seg floor-switch"
                  role="group"
                  aria-label="View"
                >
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
            {view.state && <DeployBanner view={view} />}
            {!view.state ? (
              <NoState />
            ) : many.length ? (
              <Factories view={view} factories={many} open={open} />
            ) : shown === "board" ? (
              <Board view={view} open={open} fold={fold} />
            ) : (
              <List view={view} open={open} fold={fold} />
            )}
            {opened && (
              <ItemSheet
                key={opened.id}
                view={view}
                item={opened}
                onClose={close}
              />
            )}
          </>
        );
      }}
    </Shell>
  );
}

/** Opens an item's sheet. */
export type Open = (item: string) => void;

/** The stations' folds: whether one is folded, and the owner's toggle. */
export interface Fold {
  folded: (station: Station, count: number) => boolean;
  toggle: (station: Station, count: number) => void;
}

/** Each station's fold, where the owner chose one: kept for this factory. */
export function useFold(factory: string): Fold {
  const [folds, setFolds] = useState<Folds>(() => readFolds(factory));
  return {
    folded: (station, count) => isFolded(folds, station, count),
    toggle: (station, count) => {
      const next = withFold(
        folds,
        station,
        count,
        !isFolded(folds, station, count),
      );
      setFolds(next);
      writeFolds(factory, next);
    },
  };
}

/** A click that should stay on this page, not one for a new tab. */
const plain = (event: MouseEvent) =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

/** An item's title: it opens the item's sheet over the floor. */
function SheetLink({
  view,
  item,
  className,
  open,
}: {
  view: FactoryView;
  item: FactoryItem;
  className: string;
  open: Open;
}) {
  return (
    <a
      className={className}
      href={sheetUrl(view.id, item.id)}
      onClick={(event) => {
        if (!plain(event)) return;
        event.preventDefault();
        open(item.id);
      }}
    >
      {item.title}
    </a>
  );
}

/** Straight to an item's full page, without the sheet. */
const FullLink = ({ view, item }: { view: FactoryView; item: FactoryItem }) => (
  <a
    className="full-link"
    href={itemUrl(view.id, item.id)}
    title="Open the full page"
    aria-label={`${item.title}: open the full page`}
  >
    <ExpandIcon />
  </a>
);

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
  // The coordinator's updates that ask something of the owner about no item.
  const asks = view.waiting.filter(
    (thing) =>
      thing.update && !state.items.some((known) => known.id === thing.item),
  );
  return { state, stations, at, label, waiting, asks };
};

/** A coordinator's update that waits for the owner, with no item to show. */
function AskRow({
  view,
  thing,
  now,
}: {
  view: FactoryView;
  thing: FactoryView["waiting"][number];
  now: number;
}) {
  return (
    <div className="home-row floor-row you">
      <span className="home-row-main">
        <a className="home-row-title" href={chatUrl(view.id)}>
          {firstSentence(thing.reason)}
        </a>
        <span className="home-row-meta">
          <span className="station-word">{thing.title}</span>
          <span className="when">{relativeTime(thing.since, now)}</span>
        </span>
      </span>
      <WaitingAction view={view} thing={thing} />
    </div>
  );
}

/**
 * What the owner does about an item that waits: open its gate, or the item;
 * or, for the coordinator's update, answer it in the chat.
 */
export function WaitingAction({
  view,
  thing,
}: {
  view: FactoryView;
  thing: FactoryView["waiting"][number];
}) {
  if (thing.update)
    return (
      <a className="submit" href={chatUrl(view.id)}>
        Answer in the chat
      </a>
    );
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
  factory,
  thing,
  open,
}: {
  view: FactoryView;
  item: FactoryItem;
  now: number;
  open: Open;
  /** The station's name, where the row isn't under it. */
  station?: string;
  /** The item's factory, where the project has several. */
  factory?: FactoryName | undefined;
  thing?: FactoryView["waiting"][number];
}) {
  const state = itemState(item, view);
  return (
    <div className={`home-row floor-row ${state}`}>
      <span className="home-row-main">
        <SheetLink
          view={view}
          item={item}
          className="home-row-title"
          open={open}
        />
        <span className="home-row-meta">
          {factory && <FactoryTag factory={factory} />}
          {station && <span className="station-word">{station}</span>}
          <span className="item-id">{item.id}</span>
          <KindTag item={item} />
          <Tags item={item} />
          {state === "held" && <HeldBadge item={item} />}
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
        <Usage item={item} now={now} />
        <span className="row-links">
          <PrLink item={item} />
          <FullLink view={view} item={item} />
        </span>
      </span>
      {thing && <WaitingAction view={view} thing={thing} />}
    </div>
  );
}

// An item held on a factory fix or the coordinator: no agent has it, and it isn't the owner's.
function HeldBadge({ item }: { item: FactoryItem }) {
  return <span className="state-badge state-held">{heldOn(item)}</span>;
}

function List({
  view,
  open,
  fold,
}: {
  view: FactoryView;
  open: Open;
  fold: Fold;
}) {
  const { state, stations, at, label, waiting, asks } = floorItems(view);
  const now = useNow(30_000);
  const [all, setAll] = useState<ReadonlySet<string>>(new Set());
  const waitingIds = new Set(waiting.map(({ item }) => item.id));
  return (
    <>
      <LineBar view={view} />
      <BacklogNow view={view} />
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
          {waiting.length + asks.length > 0 && (
            <section
              className="home-list waiting-list"
              id="st-waiting"
              aria-label="Waiting for you"
            >
              <h2>
                Waiting for you{" "}
                <span className="waiting-dot">
                  {waiting.length + asks.length}
                </span>
              </h2>
              {asks.map((thing) => (
                <AskRow
                  key={waitingKey(thing)}
                  view={view}
                  thing={thing}
                  now={now}
                />
              ))}
              {waiting.map(({ item, thing }) => (
                <Row
                  key={waitingKey(thing)}
                  view={view}
                  item={item}
                  now={now}
                  station={label(item.station)}
                  thing={thing}
                  open={open}
                />
              ))}
            </section>
          )}
          {listOrder(stations).map((station) => {
            const here = at(station);
            const items = here.filter((item) => !waitingIds.has(item.id));
            if (!items.length) return null;
            const folded = fold.folded(station, here.length);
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
                  <button
                    type="button"
                    className="fold-head"
                    aria-expanded={!folded}
                    onClick={() => fold.toggle(station, here.length)}
                  >
                    {station.label}{" "}
                    <span className="group-count">{items.length}</span>
                    <span className="spacer" />
                    {folded ? <DownIcon /> : <UpIcon />}
                  </button>
                </h2>
                {!folded &&
                  trimmed.map((item) => (
                    <Row
                      key={item.id}
                      view={view}
                      item={item}
                      now={now}
                      open={open}
                    />
                  ))}
                {!folded && trimmed.length < items.length && (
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
  open,
}: {
  view: FactoryView;
  item: FactoryItem;
  now: number;
  open: Open;
}) {
  const state = itemState(item, view);
  const things = view.waiting.filter((thing) => thing.item === item.id);
  return (
    <article
      className={`item-card ${state}`}
      onClick={(event) => {
        // Anywhere on the card opens the sheet; its links and buttons are theirs.
        if (!plain(event) || (event.target as Element).closest("a, button"))
          return;
        open(item.id);
      }}
    >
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
        {state === "held" && <HeldBadge item={item} />}
        <FullLink view={view} item={item} />
      </div>
      {things.map((thing) => (
        <CardWaiting key={waitingKey(thing)} view={view} thing={thing} />
      ))}
      <SheetLink
        view={view}
        item={item}
        className="item-card-title"
        open={open}
      />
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
        <Usage item={item} now={now} />
      </div>
    </article>
  );
}

/**
 * On a card that waits for the owner: that it does, and what it waits for
 * ("Watch the walkthrough", "Decide"), opening the gate or the session.
 */
function CardWaiting({
  view,
  thing,
}: {
  view: FactoryView;
  thing: FactoryView["waiting"][number];
}) {
  const href = thing.approval
    ? sessionUrl(view.id, thing.approval.session)
    : thing.gate
      ? gateUrl(view.id, thing.gate)
      : null;
  const inner = (
    <>
      <b>Waiting for you</b>
      <span>{waitingNote(thing) ?? gateAction(thing)}</span>
    </>
  );
  return href ? (
    <a className="card-waiting" href={href}>
      {inner}
      <RightIcon />
    </a>
  ) : (
    <p className="card-waiting">{inner}</p>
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
        <Pips stage={top} /> {stepsBuiltWords(top)}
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

// A project that runs from issues: what the factory adds next, and the link to its Backlog.
function BacklogNow({ view }: { view: FactoryView }) {
  if (!runsFromIssues(view)) return null;
  const backlog = backlogOf(view);
  const next = nextInBacklog(backlog) ?? backlog[0];
  const title = next
    ? next.title.includes(LOCKED) && next.issue
      ? `Issue #${next.issue}`
      : next.title
    : null;
  return (
    <div className="stage-now backlog-now">
      <span className="eyebrow">Next to add</span>
      {title ? (
        <span className="stage-now-name">{title}</span>
      ) : (
        <span className="stage-now-steps">Nothing is waiting to be added</span>
      )}
      <span className="spacer" />
      <a className="stage-now-link" href={backlogUrl(view.id)}>
        Backlog · {backlog.length} <RightIcon />
      </a>
    </div>
  );
}

export function Board({
  view,
  open,
  fold,
}: {
  view: FactoryView;
  open: Open;
  fold: Fold;
}) {
  const { stations, at, label, waiting, asks } = floorItems(view);
  const now = useNow(30_000);
  const [all, setAll] = useState<ReadonlySet<string>>(new Set());
  const waitingIds = new Set(waiting.map(({ item }) => item.id));
  return (
    <>
      <LineBar view={view} />
      <Measures view={view} />
      <StageNow view={view} />
      <BacklogNow view={view} />
      {waiting.length + asks.length > 0 && (
        <section
          className="home-list waiting-lane"
          aria-label="Waiting for you"
        >
          <h2>
            Waiting for you{" "}
            <span className="waiting-dot">{waiting.length + asks.length}</span>
          </h2>
          {asks.map((thing) => (
            <AskRow
              key={waitingKey(thing)}
              view={view}
              thing={thing}
              now={now}
            />
          ))}
          {waiting.map(({ item, thing }) => (
            <div className="home-row" key={waitingKey(thing)}>
              <span className="home-row-main">
                <SheetLink
                  view={view}
                  item={item}
                  className="home-row-title"
                  open={open}
                />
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
            const mine = items.some((item) => waitingIds.has(item.id));
            const count = `${items.length || "no"} item${items.length === 1 ? "" : "s"}`;
            if (fold.folded(station, items.length))
              return (
                <section
                  key={station.id}
                  className={`station folded${items.length ? "" : " none"}${mine ? " waiting" : ""}`}
                  aria-label={`${station.label}: ${count}`}
                >
                  <button
                    type="button"
                    className="station-fold"
                    aria-expanded={false}
                    // The name begins with what the rail shows ("0 Mockup"), then says it in words.
                    aria-label={`${items.length} ${station.label}: ${count}. Expand`}
                    title={`Expand ${station.label}`}
                    onClick={() => fold.toggle(station, items.length)}
                  >
                    <span className="station-count">{items.length}</span>{" "}
                    <span className="station-name">{station.label}</span>
                  </button>
                </section>
              );
            const trimmed =
              station.terminal && !all.has(station.id)
                ? items.slice(0, TERMINAL_SHOWN)
                : items;
            return (
              <section
                key={station.id}
                className={`station${mine ? " waiting" : ""}`}
                aria-label={station.label}
              >
                <header>
                  <h3>{station.label}</h3>
                  <span className="station-count">{items.length}</span>
                  <span className="spacer" />
                  <button
                    type="button"
                    className="fold-btn"
                    aria-expanded
                    aria-label={`Collapse ${station.label}`}
                    title={`Collapse ${station.label}`}
                    onClick={() => fold.toggle(station, items.length)}
                  >
                    <LeftIcon />
                  </button>
                </header>
                {!items.length && <p className="station-none">Nothing here</p>}
                {trimmed.map((item) => (
                  <Card
                    key={item.id}
                    view={view}
                    item={item}
                    now={now}
                    open={open}
                  />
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
        Fold a station to a rail with the arrow by its name, and open a rail by
        pressing it. Scroll the board sideways for the rest.
      </p>
    </>
  );
}

// ---------------------------------------------------------- several factories

/** A factory's name and the mark that tells it apart, even when its name is locked. */
interface FactoryName {
  name: string;
  mark: string;
  /** Its place in the project's order, from 0: the mark's colour. */
  index: number;
}

const factoryName = (factory: FactoryLine, index: number): FactoryName => ({
  name: factory.name,
  mark: factory.name.includes(LOCKED)
    ? String(index + 1)
    : (factory.name.trim()[0] ?? String(index + 1)).toUpperCase(),
  index,
});

const FactoryMark = ({ factory }: { factory: FactoryName }) => (
  <span className={`fac-mark m${(factory.index % 3) + 1}`} aria-hidden="true">
    {factory.mark}
  </span>
);

/** On a row of "Waiting for you": the item's factory, by its name. */
const FactoryTag = ({ factory }: { factory: FactoryName }) => (
  <span className="fac-tag">
    <FactoryMark factory={factory} />
    {factory.name}
  </span>
);

/** "Contract, CI or Merge". */
const orList = (words: string[]) =>
  words.length < 2
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;

/**
 * The floor of a project with several factories: the line and what waits
 * for the owner once, then each factory a lane of its own stations, with its
 * own number at a time.
 */
function Factories({
  view,
  factories,
  open,
}: {
  view: FactoryView;
  factories: FactoryLine[];
  open: Open;
}) {
  const { state, label, waiting, asks } = floorItems(view);
  const now = useNow(30_000);
  const names = new Map(
    factories.map((factory, index) => [
      factory.id,
      factoryName(factory, index),
    ]),
  );
  return (
    <>
      <LineBar view={view} />
      <StageNow view={view} />
      <BacklogNow view={view} />
      {waiting.length + asks.length > 0 && (
        <section
          className="home-list waiting-list"
          id="st-waiting"
          aria-label="Waiting for you"
        >
          <h2>
            Waiting for you{" "}
            <span className="waiting-dot">{waiting.length + asks.length}</span>
          </h2>
          {asks.map((thing) => (
            <AskRow
              key={waitingKey(thing)}
              view={view}
              thing={thing}
              now={now}
            />
          ))}
          {waiting.map(({ item, thing }) => (
            <Row
              key={waitingKey(thing)}
              view={view}
              item={item}
              now={now}
              station={label(item.station)}
              factory={names.get(item.factory)}
              thing={thing}
              open={open}
            />
          ))}
        </section>
      )}
      {factories.map((factory, index) => (
        <FactoryLane
          key={factory.id}
          view={view}
          factory={factory}
          name={names.get(factory.id) ?? factoryName(factory, index)}
          now={now}
          open={open}
        />
      ))}
      {!state.items.length && (
        <p className="home-empty">Nothing is on the line.</p>
      )}
      <Measures view={view} />
    </>
  );
}

/**
 * One factory: its name, its number at a time and how many it works, its
 * stations as columns (stacked on a phone), and its items in them.
 */
function FactoryLane({
  view,
  factory,
  name,
  now,
  open,
}: {
  view: FactoryView;
  factory: FactoryLine;
  name: FactoryName;
  now: number;
  open: Open;
}) {
  const state = view.state!;
  const [all, setAll] = useState<ReadonlySet<string>>(new Set());
  const stations = factoryStations(state, factory);
  const items = itemsOfFactory(state, factory.id);
  const at = (station: Station) =>
    newestFirst(items.filter((item) => item.station === station.id));
  const waitingIds = new Set(view.waiting.map((thing) => thing.item));
  const lineRunning = lineView(view)?.wanted === "running";
  const stopped = view.line?.state === "stopped";
  const columns = stations
    .map((station) => (at(station).length ? "minmax(0, 1fr)" : "46px"))
    .join(" ");
  const empty = stations.filter((station) => !at(station).length);
  const anchor = (station: Station) => `st-${factory.id}-${station.id}`;
  return (
    <section className="fac lane" aria-label={factory.name}>
      <header className="fac-head">
        <h2 className="fac-name">
          <FactoryMark factory={name} />
          <span>{factory.name}</span>
        </h2>
        <ParallelControl
          view={view}
          lineRunning={lineRunning}
          factory={factory}
        />
        <span className="fac-working">
          {!stopped &&
            items.some((item) => itemState(item, view) === "agent") && (
              <span className="agent-dot busy" aria-hidden="true" />
            )}
          {factory.parallel} at a time · {factory.working} working
        </span>
      </header>
      <nav
        className={`pipeline lane-pipe${items.length ? "" : " bare"}`}
        aria-label="Items at each station"
        style={{
          ["--cells" as string]: stations.length,
          ["--lane-cols" as string]: columns,
        }}
      >
        {stations.map((station) => {
          const here = at(station);
          const mine = here.filter((item) => waitingIds.has(item.id)).length;
          const busy =
            !station.terminal &&
            !stopped &&
            here.some((item) => itemState(item, view) === "agent");
          return (
            <a
              key={station.id}
              className={`pipe-cell${mine ? " you" : ""}${here.length ? "" : " none"}`}
              href={`#${mine ? "st-waiting" : anchor(station)}`}
            >
              <span className="pipe-count">
                {here.length}
                {busy && <span className="agent-dot busy" aria-hidden="true" />}
              </span>
              <span className="pipe-name">{station.label}</span>
              {mine > 0 && <span className="sr">, {mine} waiting for you</span>}
            </a>
          );
        })}
      </nav>
      {items.length ? (
        <>
          <div
            className="lane-grid"
            style={{ ["--lane-cols" as string]: columns }}
          >
            {stations.map((station) => {
              const here = at(station);
              if (!here.length)
                return (
                  <div
                    key={station.id}
                    className="lane-col none"
                    aria-hidden="true"
                  >
                    <span>{station.label}</span>
                  </div>
                );
              const shown =
                station.terminal && !all.has(station.id)
                  ? here.slice(0, TERMINAL_SHOWN)
                  : here;
              const mine = here.some((item) => waitingIds.has(item.id));
              return (
                <section
                  key={station.id}
                  className={`lane-col${mine ? " you" : ""}`}
                  id={anchor(station)}
                  aria-label={station.label}
                >
                  <h3 className="lane-col-head">
                    {station.label} <span className="n">{here.length}</span>
                  </h3>
                  {shown.map((item) => (
                    <Chip
                      key={item.id}
                      view={view}
                      item={item}
                      now={now}
                      open={open}
                      busy={!stopped}
                    />
                  ))}
                  {shown.length < here.length && (
                    <button
                      type="button"
                      className="more"
                      onClick={() => setAll(new Set([...all, station.id]))}
                    >
                      Show {here.length - shown.length} more
                    </button>
                  )}
                </section>
              );
            })}
          </div>
          {empty.length > 0 && (
            <p className="lane-none-note">
              Nothing at {orList(empty.map((station) => station.label))}.
            </p>
          )}
        </>
      ) : (
        <p className="home-empty fac-empty">
          Nothing is on {factory.name}&apos;s line.
        </p>
      )}
    </section>
  );
}

/** An item in its factory's lane: its title, what it is, and what it waits for or does. */
function Chip({
  view,
  item,
  now,
  open,
  busy,
}: {
  view: FactoryView;
  item: FactoryItem;
  now: number;
  open: Open;
  /** The line runs: an agent's item shows it is being worked. */
  busy: boolean;
}) {
  const state = itemState(item, view);
  const things = view.waiting.filter((thing) => thing.item === item.id);
  return (
    <article className={`chip ${state}`}>
      <SheetLink view={view} item={item} className="chip-title" open={open} />
      <span className="chip-meta">
        <span className="item-id">{item.id}</span>
        <KindTag item={item} />
        <Tags item={item} />
        {state === "held" && <HeldBadge item={item} />}
        <PrLink item={item} />
      </span>
      {things.length ? (
        things.map((thing) => (
          <CardWaiting key={waitingKey(thing)} view={view} thing={thing} />
        ))
      ) : (
        <Last item={item} now={now} busy={busy && state === "agent"} />
      )}
    </article>
  );
}
