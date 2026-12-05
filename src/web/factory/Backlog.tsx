import { LOCKED } from "../../shared/crypto.js";
import type { FactoryBacklogEntry, FactoryView } from "../../shared/factory.js";
import { backlogGroups, backlogOf, nextInBacklog, safeHref } from "./logic.js";
import { floorCrumb, NoState, Shell } from "./parts.js";
import { useFactory } from "./useFactory.js";

/** The open issues the factory hasn't added yet, in the order it adds them. Read only. */
export function Backlog({ factory }: { factory: string }) {
  const page = useFactory(factory);
  return (
    <Shell
      page={page}
      title="Backlog"
      crumbs={[
        ...(page.view ? [floorCrumb(page.view)] : []),
        { label: "Backlog" },
      ]}
    >
      {(view) =>
        view.state ? (
          <Entries view={view} />
        ) : (
          <>
            <Head />
            <NoState />
          </>
        )
      }
    </Shell>
  );
}

function Head({ summary }: { summary?: string }) {
  return (
    <div className="home-head sub">
      <h1>Backlog</h1>
      {summary && <span className="home-summary">{summary}</span>}
    </div>
  );
}

const plural = (n: number, [one, many]: readonly [string, string]) =>
  `${n} ${n === 1 ? one : many}`;

function Entries({ view }: { view: FactoryView }) {
  const backlog = backlogOf(view);
  if (backlog.length === 0)
    return (
      <>
        <Head />
        <p className="home-empty backlog-empty">
          Nothing is waiting to be added.
        </p>
        <p className="lead backlog-empty-more">
          An issue you give the factory appears here until the factory starts on
          it.
        </p>
      </>
    );
  const groups = backlogGroups(backlog);
  const next = nextInBacklog(backlog);
  const waiting = backlog.filter((entry) => entry.waits).length;
  return (
    <>
      <Head
        summary={`${plural(backlog.length, ["issue waits", "issues wait"])} to be added.${backlog.length > 1 ? " The factory takes them from the top." : ""}`}
      />
      <p className="lead">
        When the factory has room it adds the top issue: bugs first, then fixes
        to the factory itself, then changes. An issue that waits for another is
        passed over until that one merges.
      </p>
      {(groups.length > 1 || waiting > 0) && (
        <nav className="backlog-jump" aria-label="Groups">
          {groups.length > 1 &&
            groups.map((group) => (
              <a key={group.id} href={`#${group.id}`}>
                <b>{group.entries.length}</b>{" "}
                {group.entries.length === 1 ? group.words[0] : group.words[1]}
              </a>
            ))}
          {waiting > 0 && (
            <span className="backlog-jump-wait">
              <span className="pulled">
                {waiting} {waiting === 1 ? "waits" : "wait"} for other work
              </span>
            </span>
          )}
        </nav>
      )}
      {groups.map((group) => (
        <section key={group.id} aria-labelledby={`backlog-${group.id}`}>
          <h2
            className="eyebrow backlog-group"
            id={group.id}
            data-group={group.kind}
          >
            <span id={`backlog-${group.id}`}>{group.name}</span>{" "}
            <span className="backlog-count">{group.entries.length}</span>
          </h2>
          <ol
            className="stage-list"
            aria-label={`${group.name}, in the order the factory adds them`}
          >
            {group.entries.map(({ entry, place }) => (
              <Row
                key={entry.issue ?? `${entry.stage}.${entry.step}`}
                entry={entry}
                place={place}
                next={entry === next}
              />
            ))}
          </ol>
        </section>
      ))}
    </>
  );
}

function Row({
  entry,
  place,
  next,
}: {
  entry: FactoryBacklogEntry;
  place: number;
  next: boolean;
}) {
  const locked = entry.title.includes(LOCKED);
  const name = locked
    ? entry.issue
      ? `Issue #${entry.issue}`
      : `Step ${entry.stage}.${entry.step}`
    : entry.title;
  const href = safeHref(entry.url);
  return (
    <li
      className={`stage-item backlog-item${next ? " top" : ""}${entry.waits ? " waits" : ""}`}
      data-issue={entry.issue ?? undefined}
    >
      <span className="stage-rank" aria-hidden="true">
        {place}
      </span>
      <div className="stage-body">
        <div className="stage-title">
          <b data-rank={place}>{href ? <a href={href}>{name}</a> : name}</b>
          {locked && <span className="backlog-locked">Title locked</span>}
          {next && <span className="state-badge state-agent">Next</span>}
          {entry.screens && !entry.mockupAgreed && (
            <span className="state-badge state-held">Needs a mockup</span>
          )}
        </div>
        {entry.waits && (
          <p className="backlog-waits">
            <span className="pulled">{sentence(entry.waits)}</span>
          </p>
        )}
        {entry.screens && entry.mockupAgreed && (
          <div className="stage-progress">
            <span>Its mockup is agreed</span>
          </div>
        )}
      </div>
      {entry.issue && (
        // The title is the row's one link and covers the whole card (see factory.css): this
        // is what says it opens the issue on GitHub, and turns blue with it.
        <span className="backlog-num" aria-hidden="true">
          #{entry.issue} <OpensElsewhere />
        </span>
      )}
    </li>
  );
}

/** The engine's words, as a pill starts them: with a capital ("Waits on 89.5"). */
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function OpensElsewhere() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 5h5v5" />
      <path d="M19 5 10 14" />
      <path d="M19 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h4" />
    </svg>
  );
}
