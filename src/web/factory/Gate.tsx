import type { ReactNode } from "react";
import type {
  FactoryGate,
  FactoryItem,
  FactoryView,
} from "../../shared/factory.js";
import { relativeTime } from "../overview.js";
import { DecisionGate } from "./DecisionGate.js";
import {
  decisionFor,
  decisionWord,
  factoryUrl,
  GATE_NAMES,
  itemUrl,
} from "./logic.js";
import { MockupGate } from "./MockupGate.js";
import {
  floorCrumb,
  GateHead,
  KindTag,
  Missing,
  NoState,
  PrLink,
  RightIcon,
  SessionLink,
  Shell,
  Tags,
} from "./parts.js";
import { useFactory } from "./useFactory.js";
import { VideoGate } from "./VideoGate.js";

/** What the crumb calls a gate, after its item's id. */
const CRUMB = {
  video: "walkthrough",
  mockup: "mockups",
  decision: "decision",
} as const;

/** A gate: the walkthrough to watch, the mockups or the options to choose from. */
export function Gate({ factory, gate }: { factory: string; gate: string }) {
  const page = useFactory(factory);
  const found = page.view?.state?.gates.find((known) => known.id === gate);
  const label = found ? `${found.item} ${CRUMB[found.type]}` : "Gate";
  return (
    <Shell
      page={page}
      title={`${GATE_NAMES[found?.type ?? "video"]} gate`}
      crumbs={[...(page.view ? [floorCrumb(page.view)] : []), { label }]}
      // Mockups fill the window, like the floor: the options are pictures to compare.
      wide={found?.type !== "mockup"}
      full={found?.type === "mockup"}
    >
      {(view) => {
        if (!view.state) return <NoState />;
        if (!found) return <Missing what="This gate" view={view} />;
        const item = view.state.items.find((known) => known.id === found.item);
        if (found.type === "decision")
          return <DecisionGate view={view} gate={found} item={item} />;
        return found.type === "video" ? (
          <VideoGate view={view} gate={found} item={item} />
        ) : (
          <MockupGate view={view} gate={found} item={item} />
        );
      }}
    </Shell>
  );
}

/** A gate's heading: the item it holds, who made it, and where it stands. */
export function GateHeading({
  view,
  gate,
  item,
  made,
}: {
  view: FactoryView;
  gate: FactoryGate;
  item: FactoryItem | undefined;
  /** "Recorded", "Drawn and scored", "Raised". */
  made: string;
}) {
  const decision = decisionFor(view, gate);
  const badge = decision
    ? { label: decisionWord(decision, gate), className: "state-done" }
    : gate.status === "open"
      ? { label: "Waiting for you", className: "state-you" }
      : { label: "Closed", className: "state-done" };
  return (
    <GateHead
      eyebrow={`${GATE_NAMES[gate.type]} gate`}
      title={gate.title}
      badge={badge}
      meta={
        <>
          <span className="item-id">{gate.item}</span>
          {item && <KindTag item={item} />}
          {item?.source && <span>{item.source}</span>}
          {item && <Tags item={item} />}
          {item?.pr && <PrLink item={item} />}
          <a className="pr-link" href={itemUrl(view.id, gate.item)}>
            History
          </a>
          <span>
            {made} {relativeTime(gate.openedAt)}
            {gate.by && (
              <>
                {" "}
                by <SessionLink session={gate.by} />
              </>
            )}
          </span>
        </>
      }
    />
  );
}

/** Under a gate: what else waits for the owner, one tap away. */
export function AlsoWaiting({
  view,
  gate,
}: {
  view: FactoryView;
  gate: FactoryGate;
}): ReactNode {
  const others = view.waiting.filter((thing) => thing.gate !== gate.id);
  if (!others.length) return null;
  return (
    <a className="gate-more" href={factoryUrl(view.id)}>
      {others.length} more wait{others.length === 1 ? "s" : ""} for you:{" "}
      {others[0]!.title}
      {others.length > 1 ? ` and ${others.length - 1} more` : ""} <RightIcon />
    </a>
  );
}
