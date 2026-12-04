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
  chat,
  clockText,
  decisionWords,
  endsTyping,
  heldThrough,
  itemUrl,
  mergeLines,
  modelName,
  sessionBadge,
  sessionFigures,
  thousands,
  type ChatInner,
  type ChatItem,
  type ChatStep,
  type ChatTool,
  type SessionFigures,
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
  // What the agent is typing now: shown until its finished text lands.
  const [partial, setPartial] = useState("");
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
        let message: {
          type?: string;
          from?: number;
          lines?: string[];
          text?: string;
        };
        try {
          message = JSON.parse(data) as typeof message;
        } catch {
          return;
        }
        if (message.type === "partial" && typeof message.text === "string") {
          const sealed = message.text;
          opening = opening.then(async () =>
            setPartial(await encryption.unseal(sealed)),
          );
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
          if (opened.some(endsTyping)) setPartial("");
        });
      },
      onStop: () => setPartial(""),
    });
  }, [id, session.id, full, connected]);

  return {
    lines,
    partial: connected ? partial : "",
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
  const { lines, partial, problem, loaded } = useSessionLines(view, session);
  const items = chat(lines);
  const figures = sessionFigures(lines);
  const item = view.state?.items.find((known) => known.id === session.item);
  const badge = sessionBadge(session);
  const now = useNow(30_000);
  // The steps the owner opened or folded themselves; the rest follow the current one.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const current = items.filter((entry) => entry.kind === "step").pop()?.key;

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
  const size = lines.length + (partial ? 1 : 0);
  useLayoutEffect(() => {
    if (following.current && size)
      window.scrollTo({ top: document.documentElement.scrollHeight });
  }, [size, partial.length, session.pendingApproval?.requestId]);

  const live = session.connected && session.state !== "ended";
  const empty = items.length === 0 && !partial;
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
        ) : empty ? (
          <p className="transcript-none">
            {problem ||
              (session.connected
                ? "Nothing yet. The transcript appears here as the session works."
                : "No transcript yet: it is saved each time a turn ends.")}
          </p>
        ) : (
          <ol className="session-chat">
            {items.map((entry) =>
              entry.kind === "step" ? (
                <li key={entry.key} className="chat-step">
                  <Step
                    step={entry}
                    open={toggled[entry.key] ?? entry.key === current}
                    onToggle={(open) =>
                      setToggled((was) => ({ ...was, [entry.key]: open }))
                    }
                  />
                </li>
              ) : (
                <ChatRow key={entry.key} entry={entry} />
              ),
            )}
            {partial && (
              <li className="chat-agent typing" aria-live="polite">
                <p>
                  {partial}
                  <span className="caret" aria-hidden="true" />
                </p>
              </li>
            )}
          </ol>
        )}
        {problem && !empty && (
          <p className="hint error" role="alert">
            {problem}
          </p>
        )}
        {session.lastMessage && empty && (
          <div className="transcript-last md">
            <p className="eyebrow">Last message</p>
            <Markdown remarkPlugins={[remarkGfm]}>
              {session.lastMessage}
            </Markdown>
          </div>
        )}
      </section>
      {session.state === "stopped" && (
        <ReplyBox view={view} session={session} />
      )}
      {session.state === "ended" && (
        <p className="card session-ended">
          This session has finished. Replying to a finished session isn't
          possible from kim yet.
        </p>
      )}
      <div className="session-dock">
        {session.pendingApproval &&
          session.state !== "ended" &&
          session.state !== "lost" && (
            <ApprovalCard
              view={view}
              session={session}
              pending={session.pendingApproval}
            />
          )}
        <StatusLine session={session} figures={figures} />
      </div>
    </div>
  );
}

// The dock's status line: working or waiting, this turn's time and the
// total, the cost so far, the context used and the model.
function StatusLine({
  session,
  figures,
}: {
  session: FactorySession;
  figures: SessionFigures;
}) {
  const working =
    session.state === "live" && !session.pendingApproval && session.connected;
  const now = useNow(1_000, session.state !== "ended");
  const time = (iso: string | null) => (iso ? Date.parse(iso) : now);
  const turnEnd = session.state === "live" ? now : time(session.turnStoppedAt);
  const end =
    session.state === "ended"
      ? time(session.turnStoppedAt ?? session.updatedAt)
      : now;
  const parts = [
    ...(session.state === "ended"
      ? []
      : [
          `${clockText(turnEnd - Date.parse(session.turnStartedAt))} this turn`,
        ]),
    `${clockText(end - Date.parse(session.startedAt))} total`,
    ...(figures.cost !== null ? [`$${figures.cost.toFixed(2)}`] : []),
    ...(figures.context !== null
      ? [`${thousands(figures.context)} context`]
      : []),
    ...(figures.model ? [modelName(figures.model)] : []),
  ];
  return (
    <div
      className={`card status-line${working ? " working" : ""}`}
      role="group"
      aria-label="Session status"
    >
      <b className="status-state">
        <span className="status-dot" aria-hidden="true" />
        {session.state === "ended"
          ? "Finished"
          : working
            ? "Working"
            : "Waiting"}
      </b>
      {parts.map((part) => (
        <span key={part} className="status-part">
          {part}
        </span>
      ))}
    </div>
  );
}

function ChatRow({ entry }: { entry: Exclude<ChatItem, { kind: "step" }> }) {
  if (entry.kind === "user")
    return (
      <li className="chat-user">
        <p className="bubble">{entry.text}</p>
      </li>
    );
  if (entry.kind === "assistant")
    return (
      <li className="chat-agent md">
        <Markdown remarkPlugins={[remarkGfm]}>{entry.text}</Markdown>
      </li>
    );
  if (entry.kind === "thinking")
    return (
      <li className="chat-thinking">
        <Thought text={entry.text} />
      </li>
    );
  return (
    <li className="chat-stop">
      <span>{entry.text}</span>
    </li>
  );
}

const Thought = ({ text }: { text: string }) => (
  <p className="thought">
    <span className="thought-mark" aria-hidden="true">
      ✻
    </span>
    {text}
  </p>
);

// A step: a run of tool calls between words, folded to one line that says
// what it did, how many calls, and how many failed or were refused.
function Step({
  step,
  open,
  onToggle,
}: {
  step: ChatStep;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  return (
    <details data-testid="step" className="step" open={open}>
      <summary
        onClick={(event) => {
          event.preventDefault();
          onToggle(!open);
        }}
      >
        <span className="step-line">
          {step.did}, {step.count}
          {step.failed > 0 && (
            <>
              , <span className="step-bad">{step.failed} failed</span>
            </>
          )}
          {step.refused > 0 && (
            <>
              , <span className="step-bad">{step.refused} refused</span>
            </>
          )}
        </span>
      </summary>
      <div className="step-body">
        <Inner entries={step.entries} />
      </div>
    </details>
  );
}

function Inner({ entries }: { entries: ChatInner[] }) {
  return (
    <ul className="step-list">
      {entries.map((entry) => (
        <li key={entry.key}>
          {entry.kind === "thinking" ? (
            <Thought text={entry.text} />
          ) : entry.kind === "assistant" ? (
            <div className="md sub-words">
              <Markdown remarkPlugins={[remarkGfm]}>{entry.text}</Markdown>
            </div>
          ) : (
            <Tool tool={entry} />
          )}
        </li>
      ))}
    </ul>
  );
}

// A file's path as the page shows it: from the project's own folders, not
// the machine's.
function shortPath(path: string) {
  const at = path.search(/\/(src|tests?|e2e|docs|lib|app|packages)\//);
  if (at >= 0) return path.slice(at + 1);
  const parts = path.split("/").filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-3).join("/")}` : path;
}

const Pending = () => (
  <span className="call-pending" aria-label="Waiting for its result">
    …
  </span>
);

function ToolOutput({ tool }: { tool: ChatTool }) {
  if (tool.output === null) return null;
  return (
    <pre className={`call-output${tool.error ? " failed" : ""}`} tabIndex={0}>
      {tool.output || "(no output)"}
    </pre>
  );
}

// A call, and under it the answer to its permission request, if it had one.
function Tool({ tool }: { tool: ChatTool }) {
  if (!tool.decision) return <ToolRow tool={tool} />;
  const { allowed, reason } = tool.decision;
  return (
    <>
      <ToolRow tool={tool} />
      <p className={`call-decision${allowed ? "" : " refused"}`}>
        <b>
          {decisionWords(tool.decision)}
          {reason ? ":" : ""}
        </b>
        {reason && <span className="call-reason"> {reason}</span>}
      </p>
    </>
  );
}

// A subagent's report, when it only repeats its last words.
const saidLast = (tool: ChatTool) => {
  const last = tool.children?.at(-1);
  return last?.kind === "assistant" && last.text.trim() === tool.output?.trim();
};

function ToolRow({ tool }: { tool: ChatTool }) {
  const failed = tool.error ? " failed" : "";
  const said = tool.refused
    ? tool.decision
      ? null
      : "Refused"
    : tool.error
      ? "Failed"
      : null;
  const mark = said && <span className="call-bad">{said}</span>;
  if (tool.shape === "bash") {
    // A script's first line stands for it; the whole of it is inside, above its output.
    const [first = "", ...more] = (tool.command ?? "").split("\n");
    return (
      <details className={`call call-bash${failed}`}>
        <summary>
          <span className="call-prompt" aria-hidden="true">
            $
          </span>
          <code className="call-command">{first}</code>
          {more.length > 0 && (
            <span className="call-more">
              {more.length === 1 ? "1 more line" : `${more.length} more lines`}
            </span>
          )}
          {mark}
          {tool.output === null && <Pending />}
        </summary>
        {more.length > 0 && (
          <pre className="call-script" tabIndex={0}>
            {tool.command}
          </pre>
        )}
        <ToolOutput tool={tool} />
      </details>
    );
  }
  if (tool.shape === "read")
    return (
      <div className={`call call-read${failed}`}>
        <span className="call-verb">Read</span>
        <code className="call-path" title={tool.path!}>
          {shortPath(tool.path!)}
        </code>
        {mark}
      </div>
    );
  if (tool.shape === "edit")
    return (
      <div className={`call call-edit${failed}`}>
        <div className="call-file">
          <span className="call-verb">
            {tool.name === "Write" ? "Wrote" : "Edited"}
          </span>
          <code className="call-path" title={tool.path!}>
            {shortPath(tool.path!)}
          </code>
          {mark}
        </div>
        <pre className="diff" tabIndex={0}>
          {tool.diff!.map((line, at) =>
            line.kind === "del" ? (
              <del key={at}>{line.text}</del>
            ) : line.kind === "ins" ? (
              <ins key={at}>{line.text}</ins>
            ) : (
              <span key={at}>{line.text}</span>
            ),
          )}
        </pre>
        {tool.error && <ToolOutput tool={tool} />}
      </div>
    );
  if (tool.shape === "todo")
    return (
      <div className="call call-todo">
        <span className="call-verb">Plan</span>
        <ul className="todo-list">
          {tool.todos!.map((todo, at) => (
            <li key={at} className={todo.done ? "done" : undefined}>
              {/* The whole row is the checkbox: a box the size of a tap. */}
              <span
                role="checkbox"
                aria-checked={todo.done}
                aria-readonly="true"
                aria-label={todo.content}
                className="todo"
              >
                <span className="todo-box" aria-hidden="true" />
                <span className="todo-text">{todo.content}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  if (tool.shape === "agent")
    return (
      <details data-testid="subagent" className={`call subagent${failed}`}>
        <summary>
          <span className="call-verb">Subagent</span>
          <span className="subagent-name">{tool.description}</span>
          {mark}
          {tool.output === null && <Pending />}
        </summary>
        <div className="subagent-body">
          {tool.children!.length > 0 && <Inner entries={tool.children!} />}
          {tool.output !== null && !saidLast(tool) && (
            <div className="md subagent-report">
              <Markdown remarkPlugins={[remarkGfm]}>{tool.output}</Markdown>
            </div>
          )}
        </div>
      </details>
    );
  return (
    <details className={`call call-other${failed}`}>
      <summary>
        <b>{tool.name}</b>
        <span className="call-summary">{tool.summary}</span>
        {mark}
        {tool.output === null && <Pending />}
      </summary>
      <pre className="call-output">{tool.input}</pre>
      <ToolOutput tool={tool} />
    </details>
  );
}

// What the approval card shows of a call: a Bash command, a file, or the
// input itself for a tool it doesn't know.
const shownInput = (tool: string, input: string | null) => {
  if (!input) return null;
  try {
    const parsed = JSON.parse(input) as Record<string, unknown> | null;
    const field = (name: string) =>
      typeof parsed?.[name] === "string" ? (parsed[name] as string) : null;
    if (tool === "Bash" && field("command")) return field("command");
    const path = field("file_path") ?? field("notebook_path");
    if (path) return path;
    return JSON.stringify(parsed, null, 2);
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
  const input = shownInput(pending.tool, pending.input);
  return (
    <section className="card approval-card" aria-label="Approval needed">
      <div className="approval-top">
        <span className="state-badge state-you">Needs approval</span>
        <b className="approval-tool">{pending.tool}</b>
        {pending.description && (
          <span className="approval-description" tabIndex={0}>
            {pending.description}
          </span>
        )}
      </div>
      {/* Focusable: a long command scrolls in its box, by keyboard too. */}
      {input && (
        <pre className="approval-input" tabIndex={0}>
          {input}
        </pre>
      )}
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
        Reply{" "}
        {session.connected && (
          <span>the session waits for its next message</span>
        )}
      </label>
      <textarea
        id={replyId}
        className="field"
        rows={3}
        maxLength={20_000}
        value={text}
        disabled={!session.connected}
        placeholder={
          session.connected ? "Tell the agent what to do next" : undefined
        }
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey))
            void reply();
        }}
      />
      {!session.connected && (
        <p className="hint">
          The session's relay isn't connected, so a reply can't reach it now.
        </p>
      )}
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
