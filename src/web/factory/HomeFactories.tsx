import type { FactorySummary } from "../../shared/factory.js";
import { relativeTime } from "../overview.js";
import { builtOfWords, factoryUrl, lineView, waitingKey } from "./logic.js";

const WAITS_AT = {
  video: "Walkthrough",
  mockup: "Mockup",
  decision: "Decision",
} as const;

/** The home page's factories: each one's line, stage and what waits. */
export function FactoryRows({ factories }: { factories: FactorySummary[] }) {
  return (
    <>
      {factories.map((factory) => {
        const line = lineView(factory);
        const stopped = line?.state === "stopped";
        const waitingAt = new Set(
          factory.waiting.map((thing) => thing.station),
        );
        const stations = Object.entries(factory.counts.byStation);
        return (
          <a
            key={factory.id}
            className="home-row factory-row"
            href={factoryUrl(factory.id)}
          >
            <span className="home-row-main">
              <span className="home-row-title">
                {factory.project?.name ?? factory.title}
              </span>
              <span className="home-row-meta">
                {line && factory.line ? (
                  <span className={`line-word${stopped ? " stopped" : ""}`}>
                    <span
                      className={`agent-dot ${stopped ? "stopped" : "busy"}`}
                      aria-hidden="true"
                    />
                    {stopped
                      ? `Stopped${line.reason ? `: ${line.reason}` : ""}`
                      : `${line.word} · ${factory.line.parallel} at a time`}
                  </span>
                ) : (
                  <span>Waiting for the engine's first push</span>
                )}
                {factory.current && (
                  <span>
                    {factory.current.title},{" "}
                    {builtOfWords(factory.current.built, factory.current.total)}
                  </span>
                )}
                {factory.account && <span>In {factory.account}</span>}
                <span>{relativeTime(factory.lastActivity)}</span>
              </span>
              {factory.waiting.length > 0 && (
                <span className="waiting-lines">
                  {factory.waiting.slice(0, 3).map((thing) => (
                    <span key={waitingKey(thing)}>
                      <b>
                        {thing.approval
                          ? "Approval"
                          : thing.gateType
                            ? WAITS_AT[thing.gateType]
                            : "Blocked"}
                      </b>{" "}
                      {thing.approval
                        ? `${thing.item} ${thing.approval.role}: ${thing.approval.tool}`
                        : thing.title}
                    </span>
                  ))}
                  {factory.waiting.length > 3 && (
                    <span>
                      <b>and</b> {factory.waiting.length - 3} more
                    </span>
                  )}
                </span>
              )}
            </span>
            {stations.length > 0 && (
              <span className="mini-line" aria-hidden="true">
                {stations.map(([station, count]) => (
                  <i
                    key={station}
                    className={
                      waitingAt.has(station) ? "you" : count ? "has" : ""
                    }
                  />
                ))}
              </span>
            )}
            {factory.line &&
              (factory.waiting.length > 0 ? (
                <span className="state-badge state-you">
                  {factory.waiting.length} waiting for you
                </span>
              ) : (
                <span className="state-badge state-done">Nothing for you</span>
              ))}
          </a>
        );
      })}
    </>
  );
}
