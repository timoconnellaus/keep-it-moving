import { useEffect, useState } from "react";
import { Account } from "./Account.js";
import { EncryptionBanner, EncryptionDialogHost } from "./Encryption.js";
import { encryption, useEncryption } from "./keys.js";
import { GetStarted } from "./GetStarted.js";
import { liveSocket, probeStatus, STOP_MESSAGES } from "./liveSocket.js";
import { Logo } from "./Logo.js";
import { NotifyToggle } from "./Notify.js";
import {
  homeOrder,
  ProjectChip,
  Progress,
  relativeTime,
  sessionState,
  useOverviewAll,
  waitingOn,
} from "./overview.js";
import { FactoryRows } from "./factory/HomeFactories.js";

/** An interview someone else assigned to the signed-in user to answer. */
interface SharedInterview {
  token: string;
  title: string;
  from: string;
  /** The linked account it was sent to, when not the signed-in one. */
  to?: string;
}

/**
 * The site root: the factories and what each needs from you, then every
 * interview and what's left to do on it, those waiting on you first, plus
 * the ones others have shared with you. The badge says who each waits on,
 * or that it's stopped.
 */
export function Home() {
  const [version, setVersion] = useState(0);
  const keys = useEncryption();
  // Unlocking opens what was locked: load again.
  const overview = useOverviewAll(
    version * 4 + ["loading", "off", "locked", "unlocked"].indexOf(keys.status),
  );
  const sessions = overview?.sessions ?? null;
  const factories = overview?.factories ?? [];
  const [shared, setShared] = useState<SharedInterview[]>([]);
  const [live, setLive] = useState("");

  useEffect(() => {
    // The server pings open pages whenever an interview changes.
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    return liveSocket({
      url: `${protocol}//${location.host}/ws/overview`,
      probe: probeStatus("/api/browser/me"),
      onOpen: () => setLive(""),
      onMessage: () => setVersion((value) => value + 1),
      onStop: (reason) => setLive(STOP_MESSAGES[reason]),
    });
  }, []);

  useEffect(() => {
    void fetch("/api/browser/shared")
      .then((response) =>
        response.ok
          ? (response.json() as Promise<{ interviews: SharedInterview[] }>)
          : null,
      )
      .then(async (body) => {
        const interviews = body?.interviews ?? [];
        for (const item of interviews) encryption.noteToken(item.token);
        setShared(await encryption.unseal(interviews));
      })
      .catch(() => undefined);
  }, [keys.status]);

  const count = (who: string) =>
    (sessions ?? []).filter((item) => waitingOn(item)?.who === who).length;
  const active = (sessions ?? []).filter(
    (item) => item.status === "active",
  ).length;
  const waiting =
    count("you") +
    factories.reduce((sum, factory) => sum + factory.waiting.length, 0);
  const running = factories.filter(
    (factory) => factory.line?.state === "running",
  ).length;

  return (
    <div className="home-page">
      <header className="top-bar">
        <a href="/" className="top-bar-brand">
          <Logo />
          Keep it moving
        </a>
        <span className="spacer" />
        <NotifyToggle />
        <Account />
      </header>
      <main className="home">
        {live && (
          <div className="notice" role="status">
            {live}
          </div>
        )}
        <div className="home-head">
          <h1>Home</h1>
          {sessions && (
            <span className="home-summary">
              {[
                `${waiting} waiting on you`,
                factories.length > 0 &&
                  `${running} ${running === 1 ? "factory" : "factories"} running`,
                `${active} ${active === 1 ? "interview" : "interviews"} active`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
        </div>
        <EncryptionBanner />
        <GetStarted />
        {factories.length > 0 && (
          <section className="home-list" aria-label="Factories">
            <h2>Factories</h2>
            <FactoryRows factories={factories} />
          </section>
        )}
        {shared.length > 0 && (
          <section className="home-list" aria-label="Shared with you">
            <h2>Shared with you</h2>
            {shared.map((interview) => (
              <a
                key={interview.token}
                className="home-row"
                href={`/s/${interview.token}`}
              >
                <span className="home-row-main">
                  <span className="home-row-title">{interview.title}</span>
                  <span className="home-row-meta">
                    From {interview.from || "someone"}
                    {interview.to && `, sent to ${interview.to}`}
                  </span>
                </span>
                <span className="state-badge state-you">For you to answer</span>
              </a>
            ))}
          </section>
        )}
        {sessions === null && <p className="home-empty">Loading…</p>}
        {sessions !== null && !sessions.length && (
          <div className="empty">
            <h2>No interviews yet</h2>
            <p>
              Interviews appear here when an agent runs{" "}
              <code>kim session create</code>.
            </p>
          </div>
        )}
        {sessions !== null && sessions.length > 0 && (
          <section className="home-list" aria-label="Your interviews">
            {(shared.length > 0 || factories.length > 0) && (
              <h2>
                {shared.length === 0
                  ? "Interviews"
                  : factories.length > 0
                    ? "Your interviews"
                    : "Yours"}
              </h2>
            )}
            {homeOrder(sessions).map((item) => {
              const state = sessionState(item);
              return (
                <a
                  key={item.id}
                  className={`home-row ${item.status === "stopped" ? "stopped" : ""}`}
                  href={`/s/${item.token}`}
                >
                  <span className="home-row-main">
                    <span className="home-row-title">{item.title}</span>
                    <span className="home-row-meta">
                      {item.project && (
                        <span className="home-row-project">
                          <ProjectChip project={item.project} size={16} />
                          {item.project.name}
                        </span>
                      )}
                      {item.assignee && (
                        <span>Assigned to {item.assignee}</span>
                      )}
                      <span>{relativeTime(item.lastActivity)}</span>
                    </span>
                  </span>
                  <Progress answered={item.answered} total={item.total} long />
                  <span className={`state-badge ${state.className}`}>
                    {state.label}
                  </span>
                </a>
              );
            })}
          </section>
        )}
      </main>
      <EncryptionDialogHost />
    </div>
  );
}
