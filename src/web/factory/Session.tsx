import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openBytes, sealedBlobKid } from "../../shared/crypto.js";
import type { FactoryView } from "../../shared/factory.js";
import type { FactorySession } from "../../shared/factorySessions.js";
import { encryption, useEncryption } from "../keys.js";
import { liveSocket, probeStatus } from "../liveSocket.js";
import { relativeTime } from "../overview.js";
import {
  heldThrough,
  itemUrl,
  mergeLines,
  sessionBadge,
  settledWords,
  transcript,
  type TranscriptEntry,
} from "./logic.js";
import { floorCrumb, GateHead, Missing, Shell } from "./parts.js";
import { send, sealText, useFactory, useNow } from "./useFactory.js";

/** A factory's agent session: its transcript, live while open, and the owner's answers. */
export function Session({
  factory,
  session,
}: {
  factory: string;
  session: string;
}) {
  const page = useFactory(factory);
  const found = page.view?.sessions?.find((known) => known.id === session);
  return (
    <Shell
      page={page}
      title={found ? `${found.item} ${found.role}` : "Session"}
      crumbs={[
        ...(page.view ? [floorCrumb(page.view)] : []),
        ...(found
          ? [
              {
                label: found.item,
                href: itemUrl(page.view!.id, found.item),
              },
              { label: found.role },
            ]
          : [{ label: "Session" }]),
      ]}
      wide
    >
      {(view) =>
        found ? (
          <SessionPage view={view} session={found} />
        ) : (
          <Missing what="This session" view={view} />
        )
      }
    </Shell>
  );
}

/** The snapshot's bytes, opened and unzipped, as lines. */
async function loadSnapshot(view: FactoryView, session: string) {
  const response = await fetch(
    `/api/browser/factories/${encodeURIComponent(view.id)}/sessions/${encodeURIComponent(session)}/snapshot`,
  );
  if (response.status === 404) return [];
  if (!response.ok) throw new Error("The transcript couldn't be loaded.");
  let bytes = new Uint8Array(await response.arrayBuffer());
  if (sealedBlobKid(bytes)) {
    const key = view.kid ? await encryption.keyring.get(view.kid) : null;
    if (!key) throw new Error("Unlock this browser to read the transcript.");
    bytes = await openBytes(key, bytes);
  }
  return (await gunzip(bytes)).split("\n").filter(Boolean);
}

/** Unzips a snapshot with the browser's own DecompressionStream. */
async function gunzip(bytes: Uint8Array): Promise<string> {
  const reader = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  })
    .pipeThrough(
      new DecompressionStream("gzip") as unknown as ReadableWritablePair<
        Uint8Array,
        Uint8Array
      >,
    )
    .getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * The session's lines: its last snapshot, then, while the page is open and
 * its relay connected, every new line as the relay streams it.
 */
function useSessionLines(view: FactoryView, session: FactorySession) {
  const keys = useEncryption();
  const [lines, setLines] = useState<Array<string | undefined>>([]);
  const [problem, setProblem] = useState("");
  const [loaded, setLoaded] = useState(false);
  const held = heldThrough(lines);
  const wanted = session.snapshot?.lines ?? 0;
  const full = session.content === "full";
  const { id, kid } = view;

  // The snapshot, again whenever a newer one holds lines this page lacks
  // (a turn that ended while nothing streamed).
  // No snapshot yet (a first turn still running): nothing to fetch.
  const lacking = (!loaded || held < wanted) && session.snapshot !== null;
  useEffect(() => {
    if (!full || !lacking) return;
    let live = true;
    loadSnapshot({ id, kid } as FactoryView, session.id).then(
      (snapshot) => {
        if (!live) return;
        setLines((current) => mergeLines(current, 0, snapshot));
        setProblem("");
        setLoaded(true);
      },
      (failure: Error) => {
        if (!live) return;
        setProblem(failure.message);
        setLoaded(true);
      },
    );
    return () => {
      live = false;
    };
  }, [id, kid, session.id, wanted, full, keys.status]);

  // Live: the page counts as a viewer while its socket is open.
  const connected = session.connected;
  useEffect(() => {
    if (!full || !connected) return;
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    // Lines open in turn, so the newest never lands before an older one.
    let opening = Promise.resolve();
    return liveSocket({
      url: `${protocol}//${location.host}/ws/factories/${encodeURIComponent(id)}/sessions/${encodeURIComponent(session.id)}`,
      probe: probeStatus(`/api/browser/factories/${encodeURIComponent(id)}`),
      onMessage: (data) => {
        let message: { type?: string; from?: number; lines?: string[] };
        try {
          message = JSON.parse(data) as typeof message;
        } catch {
          return;
        }
        if (message.type !== "lines" || !Array.isArray(message.lines)) return;
        const from = message.from ?? 0;
        const sealed = message.lines;
        opening = opening.then(async () => {
          const opened = await Promise.all(
            sealed.map((line) => encryption.unseal(line)),
          );
          setLines((current) => mergeLines(current, from, opened));
        });
      },
      onStop: () => undefined,
    });
  }, [id, session.id, full, connected]);

  return {
    lines,
    problem,
    loaded: loaded || !full || session.snapshot === null,
  };
}

function SessionPage({
  view,
  session,
}: {
  view: FactoryView;
  session: FactorySession;
}) {
  const { lines, problem, loaded } = useSessionLines(view, session);
  const entries = transcript(lines);
  const item = view.state?.items.find((known) => known.id === session.item);
  const badge = sessionBadge(session);
  const now = useNow(30_000);

  // Follow the end while the owner is there; not once they scroll up.
  const following = useRef(true);
  useEffect(() => {
    const onScroll = () => {
      const bottom = document.documentElement.scrollHeight - 80;
      following.current = window.innerHeight + window.scrollY >= bottom;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useLayoutEffect(() => {
    if (following.current && entries.length)
      window.scrollTo({ top: document.documentElement.scrollHeight });
  }, [entries.length, session.pendingApproval?.requestId]);

  const live = session.connected && session.state !== "ended";
  return (
    <div className="session-page">
      <GateHead
        eyebrow="Agent session"
        title={session.title ?? `${item?.title ?? session.item}`}
        badge={badge}
        meta={
          <>
            <a className="item-id" href={itemUrl(view.id, session.item)}>
              {session.item}
            </a>
            <span className="tag kind">{session.role}</span>
            {item && session.title && <span>{item.title}</span>}
            <span className="session-live" role="status">
              <span
                className={`live-dot${live ? " on" : ""}`}
                aria-hidden="true"
              />
              {live
                ? "Live"
                : session.state === "ended"
                  ? "Ended"
                  : session.state === "lost"
                    ? "Relay lost"
                    : "Not connected"}
            </span>
            <span>Started {relativeTime(session.startedAt, now)}</span>
          </>
        }
      />
      <section className="card transcript" aria-label="Transcript">
        {session.content === "none" ? (
          <p className="transcript-none">
            This session sends kim no transcript: it was started with{" "}
            <code>--content none</code>.
          </p>
        ) : !loaded ? (
          <p className="transcript-none">Loading the transcript…</p>
        ) : entries.length === 0 ? (
          <p className="transcript-none">
            {problem ||
              (session.connected
                ? "Nothing yet. The transcript appears here as the session works."
                : "No transcript yet: it is saved each time a turn ends.")}
          </p>
        ) : (
          <ol className="transcript-list">
            {entries.map((entry) => (
              <Entry key={entry.key} entry={entry} />
            ))}
          </ol>
        )}
        {problem && entries.length > 0 && (
          <p className="hint error" role="alert">
            {problem}
          </p>
        )}
        {session.lastMessage && entries.length === 0 && (
          <div className="transcript-last md">
            <p className="eyebrow">Last message</p>
            <Markdown remarkPlugins={[remarkGfm]}>
              {session.lastMessage}
            </Markdown>
          </div>
        )}
      </section>
      <div className="session-dock">
        {session.pendingApproval &&
        session.state !== "ended" &&
        session.state !== "lost" ? (
          <ApprovalCard
            view={view}
            session={session}
            pending={session.pendingApproval}
          />
        ) : (
          session.lastApproval && (
            <p className="settled" role="status">
              {settledWords(session.lastApproval)}{" "}
              <span className="when">
                · {relativeTime(session.lastApproval.at, now)}
              </span>
            </p>
          )
        )}
        {session.state === "stopped" && (
          <ReplyBox view={view} session={session} />
        )}
      </div>
    </div>
  );
}

function Entry({ entry }: { entry: TranscriptEntry }) {
  if (entry.kind === "user")
    return (
      <li className="turn-user">
        <span className="eyebrow">Message</span>
        <p>{entry.text}</p>
      </li>
    );
  if (entry.kind === "assistant")
    return (
      <li className="turn-assistant md">
        <Markdown remarkPlugins={[remarkGfm]}>{entry.text}</Markdown>
      </li>
    );
  if (entry.kind === "stop")
    return (
      <li className="turn-stop">
        <span>{entry.text}</span>
      </li>
    );
  return (
    <li className={`turn-tool${entry.error ? " failed" : ""}`}>
      <details>
        <summary>
          <b>{entry.name}</b>
          <span className="tool-summary">{entry.summary}</span>
          {entry.output === null && (
            <span className="tool-pending" aria-label="Waiting for its result">
              …
            </span>
          )}
        </summary>
        <div className="tool-body">
          <p className="eyebrow">Input</p>
          <pre>{entry.input}</pre>
          {entry.output !== null && (
            <>
              <p className="eyebrow">{entry.error ? "Error" : "Output"}</p>
              <pre>{entry.output}</pre>
            </>
          )}
        </div>
      </details>
    </li>
  );
}

/** The input as the card shows it: pretty when it is JSON. */
const shownInput = (input: string | null) => {
  if (!input) return null;
  try {
    return JSON.stringify(JSON.parse(input), null, 2);
  } catch {
    return input;
  }
};

function ApprovalCard({
  view,
  session,
  pending,
}: {
  view: FactoryView;
  session: FactorySession;
  pending: NonNullable<FactorySession["pendingApproval"]>;
}) {
  const [denying, setDenying] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const messageId = useId();
  const field = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (denying) field.current?.focus();
  }, [denying]);
  const answer = async (behavior: "allow" | "deny") => {
    setBusy(true);
    setError("");
    try {
      const text = message.trim();
      await send(
        view.id,
        "POST",
        `sessions/${encodeURIComponent(session.id)}/approval`,
        {
          requestId: pending.requestId,
          behavior,
          ...(behavior === "deny" && text
            ? { message: await sealText(view, text) }
            : {}),
        },
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  const input = shownInput(pending.input);
  return (
    <section className="card approval-card" aria-label="Approval needed">
      <div className="approval-top">
        <span className="state-badge state-you">Needs approval</span>
        <b className="approval-tool">{pending.tool}</b>
        {pending.description && (
          <span className="approval-description">{pending.description}</span>
        )}
      </div>
      {input && <pre className="approval-input">{input}</pre>}
      {!session.connected && (
        <p className="hint">
          The session's relay isn't connected now; answer it where it runs.
        </p>
      )}
      {denying ? (
        <form
          className="approval-deny"
          onSubmit={(event) => {
            event.preventDefault();
            void answer("deny");
          }}
        >
          <label htmlFor={messageId}>Why not? (optional, for the agent)</label>
          <input
            ref={field}
            id={messageId}
            className="field"
            value={message}
            maxLength={2000}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setDenying(false);
            }}
          />
          <div className="approval-actions">
            <button type="submit" className="pbtn on" disabled={busy}>
              Deny
            </button>
            <button
              type="button"
              className="skip"
              onClick={() => setDenying(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="approval-actions">
          <button
            type="button"
            className="submit"
            disabled={busy || !session.connected}
            onClick={() => void answer("allow")}
          >
            Approve
          </button>
          <button
            type="button"
            className="pbtn"
            disabled={busy || !session.connected}
            onClick={() => setDenying(true)}
          >
            Deny
          </button>
        </div>
      )}
      {error && (
        <p className="hint error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function ReplyBox({
  view,
  session,
}: {
  view: FactoryView;
  session: FactorySession;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const replyId = useId();
  const reply = async () => {
    const said = text.trim();
    if (!said) return;
    setBusy(true);
    setError("");
    try {
      await send(
        view.id,
        "POST",
        `sessions/${encodeURIComponent(session.id)}/reply`,
        { text: await sealText(view, said) },
      );
      setText("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="card reply-box"
      aria-label="Reply"
      onSubmit={(event) => {
        event.preventDefault();
        void reply();
      }}
    >
      <label htmlFor={replyId} className="answer-label">
        Reply <span>the session waits for its next message</span>
      </label>
      <textarea
        id={replyId}
        className="field"
        rows={3}
        maxLength={20_000}
        value={text}
        disabled={!session.connected}
        placeholder={
          session.connected
            ? "Tell the agent what to do next"
            : "The session's relay isn't connected"
        }
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey))
            void reply();
        }}
      />
      <div className="reply-actions">
        <button
          type="submit"
          className="submit"
          disabled={busy || !text.trim() || !session.connected}
        >
          Send
        </button>
      </div>
      {error && (
        <p className="hint error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
