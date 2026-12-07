import { kidsIn } from "../shared/crypto.js";
import {
  approvalInputSchema,
  LOST_AFTER_MS,
  relayEventSchema,
  replyInputSchema,
  SESSION_LIMITS,
  snapshotKey,
  type FactorySession,
  type RelayEvent,
  type ToRelay,
} from "../shared/factorySessions.js";
import { first, type Row, type Sql } from "./sql.js";

const now = () => new Date().toISOString();
const parsed = <T>(value: unknown): T | null =>
  value === null || value === undefined
    ? null
    : (JSON.parse(String(value)) as T);
const optional = (value: unknown) =>
  value === null || value === undefined ? null : String(value);

/** Made with the factories' tables (FactoryStore's constructor runs it). */
export const SESSIONS_TABLE = `
  CREATE TABLE IF NOT EXISTS factory_sessions (
    factory_id TEXT NOT NULL, id TEXT NOT NULL, item TEXT NOT NULL, role TEXT NOT NULL,
    title TEXT, content TEXT NOT NULL DEFAULT 'full', state TEXT NOT NULL,
    started_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_message TEXT,
    pending TEXT, last_approval TEXT, snapshot TEXT, exit TEXT, disconnected_at TEXT,
    turn_started_at TEXT, turn_stopped_at TEXT,
    PRIMARY KEY (factory_id, id)
  );
  CREATE INDEX IF NOT EXISTS factory_sessions_newest ON factory_sessions(factory_id, started_at);
`;

/** What an event did, for the hub to tell the pages, the phone and the bucket. */
export interface Applied {
  /** A permission request came in: the owner's devices hear of it. */
  notify: boolean;
  /** Snapshots of sessions dropped past the cap, to delete from the bucket. */
  dropped: string[];
}

/**
 * A factory's agent sessions, as their relays report them: one small row
 * each, kept newest first up to a cap. The transcript itself is never
 * here: it is in the bucket (a snapshot) or streams past (live lines).
 */
export class SessionStore {
  constructor(
    private readonly sql: Sql,
    private readonly kidOf: (factory: string) => string | null,
  ) {}

  private row(factory: string, id: string): Row | undefined {
    return first(
      this.sql,
      "SELECT * FROM factory_sessions WHERE factory_id = ? AND id = ?",
      factory,
      id,
    );
  }

  private sealedUnder(factory: string, value: unknown) {
    const kid = this.kidOf(factory);
    for (const found of kidsIn(value))
      if (found !== kid)
        throw new Error(
          "A field is sealed with another key than this factory's",
        );
  }

  /** A relay's event, checked and applied to its session's record. */
  event(factory: string, session: string, input: unknown): Applied {
    const event = relayEventSchema(Boolean(this.kidOf(factory))).parse(input);
    if (event.session !== session)
      throw new Error("The event is for another session than this relay's");
    this.sealedUnder(factory, event);
    return this.apply(factory, event);
  }

  private apply(factory: string, event: RelayEvent): Applied {
    const time = now();
    const row = this.row(factory, event.session);
    const update = (fields: Record<string, string | null>) => {
      const names = Object.keys(fields);
      this.sql.all(
        `UPDATE factory_sessions SET ${names.map((name) => `${name} = ?`).join(", ")}, updated_at = ?
         WHERE factory_id = ? AND id = ?`,
        ...names.map((name) => fields[name]!),
        time,
        factory,
        event.session,
      );
    };
    if (event.type === "session.started" || event.type === "session.resumed") {
      if (!row) {
        this.sql.all(
          `INSERT INTO factory_sessions (factory_id, id, item, role, title, content, state, started_at, updated_at, turn_started_at)
           VALUES (?, ?, ?, ?, ?, ?, 'live', ?, ?, ?)`,
          factory,
          event.session,
          event.item,
          event.role,
          event.title,
          event.content,
          event.at,
          time,
          event.at,
        );
        return { notify: false, dropped: this.prune(factory) };
      }
      // A restarted relay: the old process's open request can't be answered.
      const pending = parsed<FactorySession["pendingApproval"]>(row.pending);
      update({
        item: event.item,
        role: event.role,
        title: event.title,
        content: event.content,
        state: "live",
        exit: null,
        pending: null,
        disconnected_at: null,
        turn_started_at: time,
        turn_stopped_at: null,
        ...(pending ? { last_approval: expired(pending, time) } : {}),
      });
      return { notify: false, dropped: [] };
    }
    if (!row) throw new Error("Session not found: the relay starts it first");
    if (event.type === "session.running") {
      if (row.state === "ended") return { notify: false, dropped: [] };
      // A new turn starts when a stopped session gets its next message.
      const turn =
        row.state === "live" && !row.turn_stopped_at
          ? {}
          : { turn_started_at: time, turn_stopped_at: null };
      update({ state: "live", ...turn });
      return { notify: false, dropped: [] };
    }
    if (event.type === "approval.requested") {
      const pending: FactorySession["pendingApproval"] = {
        requestId: event.requestId,
        tool: event.tool,
        description: event.description,
        input: event.input,
        at: time,
      };
      update({ state: "live", pending: JSON.stringify(pending) });
      return { notify: true, dropped: [] };
    }
    if (event.type === "approval.settled") {
      const pending = parsed<FactorySession["pendingApproval"]>(row.pending);
      const last = parsed<FactorySession["lastApproval"]>(row.last_approval);
      // Settled here already (the owner answered and kim noted it).
      if (pending?.requestId !== event.requestId) {
        if (last?.requestId === event.requestId && !last.by)
          update({
            last_approval: JSON.stringify({ ...last, by: event.by }),
          });
        return { notify: false, dropped: [] };
      }
      update({
        pending: null,
        last_approval: JSON.stringify({
          requestId: event.requestId,
          tool: pending.tool,
          behavior: event.behavior,
          by: event.by,
          at: time,
        } satisfies FactorySession["lastApproval"]),
      });
      return { notify: false, dropped: [] };
    }
    const pending = parsed<FactorySession["pendingApproval"]>(row.pending);
    const settled = pending ? { last_approval: expired(pending, time) } : {};
    if (event.type === "session.stopped") {
      update({
        state: "stopped",
        turn_stopped_at: time,
        last_message: event.lastMessage,
        pending: null,
        ...settled,
        ...(event.snapshot ? { snapshot: JSON.stringify(event.snapshot) } : {}),
      });
      return { notify: false, dropped: [] };
    }
    if (event.type !== "session.ended") return { notify: false, dropped: [] };
    update({
      state: "ended",
      turn_stopped_at: optional(row.turn_stopped_at) ?? time,
      pending: null,
      ...settled,
      exit: JSON.stringify({ code: event.code, signal: event.signal }),
      ...(event.snapshot ? { snapshot: JSON.stringify(event.snapshot) } : {}),
    });
    return { notify: false, dropped: [] };
  }

  /** The relay's socket opened: it isn't lost. */
  connected(factory: string, session: string): void {
    this.sql.all(
      "UPDATE factory_sessions SET disconnected_at = NULL WHERE factory_id = ? AND id = ?",
      factory,
      session,
    );
  }

  /** The relay's socket closed; without `session.ended` and a return, it is lost. */
  disconnected(factory: string, session: string): void {
    this.sql.all(
      `UPDATE factory_sessions SET disconnected_at = ? WHERE factory_id = ? AND id = ?
         AND state != 'ended' AND disconnected_at IS NULL`,
      now(),
      factory,
      session,
    );
  }

  /** One session as the pages see it. */
  get(
    factory: string,
    session: string,
    connected: (session: string) => boolean,
  ): FactorySession {
    const row = this.row(factory, session);
    if (!row) throw new Error("Session not found");
    return view(row, connected(session), Date.now());
  }

  /** The factory's sessions, newest first. */
  list(
    factory: string,
    connected: (session: string) => boolean,
  ): FactorySession[] {
    const time = Date.now();
    return this.sql
      .all(
        "SELECT * FROM factory_sessions WHERE factory_id = ? ORDER BY started_at DESC, rowid DESC",
        factory,
      )
      .map((row) => view(row, connected(String(row.id)), time));
  }

  /** Requests waiting for the owner, while their relays are there to take an answer. */
  approvals(factory: string): Array<{
    session: string;
    item: string;
    role: string;
    pending: NonNullable<FactorySession["pendingApproval"]>;
  }> {
    return this.sql
      .all(
        `SELECT id, item, role, pending FROM factory_sessions
         WHERE factory_id = ? AND pending IS NOT NULL AND disconnected_at IS NULL`,
        factory,
      )
      .map((row) => ({
        session: String(row.id),
        item: String(row.item),
        role: String(row.role),
        pending: parsed<NonNullable<FactorySession["pendingApproval"]>>(
          row.pending,
        )!,
      }));
  }

  /**
   * The owner's answer to the session's open request, as the relay takes
   * it. Refused for a request that isn't the open one, or with no relay.
   */
  approve(
    factory: string,
    session: string,
    input: unknown,
    connected: boolean,
  ): Extract<ToRelay, { type: "approve" }> {
    const { requestId, behavior, message } = approvalInputSchema(
      Boolean(this.kidOf(factory)),
    ).parse(input);
    this.sealedUnder(factory, { message });
    const row = this.row(factory, session);
    if (!row) throw new Error("Session not found");
    const pending = parsed<FactorySession["pendingApproval"]>(row.pending);
    if (pending?.requestId !== requestId)
      throw new Error(
        "That request is no longer waiting: it was answered, or the session moved on",
      );
    if (!connected)
      throw new Error(
        "The session's relay is not connected; answer it where it runs",
      );
    const time = now();
    this.sql.all(
      `UPDATE factory_sessions SET pending = NULL, last_approval = ?, updated_at = ?
       WHERE factory_id = ? AND id = ?`,
      JSON.stringify({
        requestId,
        tool: pending.tool,
        behavior,
        by: "owner",
        at: time,
      } satisfies FactorySession["lastApproval"]),
      time,
      factory,
      session,
    );
    return { type: "approve", requestId, behavior, message };
  }

  /** The owner's reply to a stopped session; it is working again. */
  reply(
    factory: string,
    session: string,
    input: unknown,
    connected: boolean,
  ): Extract<ToRelay, { type: "reply" }> {
    const { text } = replyInputSchema(Boolean(this.kidOf(factory))).parse(
      input,
    );
    this.sealedUnder(factory, { text });
    const row = this.row(factory, session);
    if (!row) throw new Error("Session not found");
    if (row.state !== "stopped")
      throw new Error(
        "This session is not stopped: reply once its turn is over",
      );
    if (!connected)
      throw new Error(
        "The session's relay is not connected; reply where it runs",
      );
    this.sql.all(
      "UPDATE factory_sessions SET state = 'live', updated_at = ? WHERE factory_id = ? AND id = ?",
      now(),
      factory,
      session,
    );
    return { type: "reply", text };
  }

  /**
   * The factory's coordinator now: its newest session with the role
   * coordinator that hasn't ended, or null. The chat's messages go to it.
   */
  coordinator(factory: string): {
    id: string;
    state: "live" | "stopped";
    startedAt: string;
    disconnected: boolean;
  } | null {
    const row = first(
      this.sql,
      `SELECT id, state, started_at, disconnected_at FROM factory_sessions
         WHERE factory_id = ? AND role = 'coordinator' AND state != 'ended'
         ORDER BY started_at DESC, rowid DESC LIMIT 1`,
      factory,
    );
    if (!row) return null;
    return {
      id: String(row.id),
      state: row.state === "stopped" ? "stopped" : "live",
      startedAt: String(row.started_at),
      disconnected: row.disconnected_at !== null,
    };
  }

  /** When the factory's newest coordinator session started, ended or not. */
  coordinatorStarted(factory: string): string | null {
    return optional(
      first(
        this.sql,
        "SELECT MAX(started_at) at FROM factory_sessions WHERE factory_id = ? AND role = 'coordinator'",
        factory,
      )?.at,
    );
  }

  /** Whether the session streams its words (not `--content none`). */
  hasContent(factory: string, session: string): boolean {
    const row = this.row(factory, session);
    return Boolean(row) && row!.content !== "none";
  }

  /** The line a viewer's snapshot ends at: live lines start there. */
  snapshotLines(factory: string, session: string): number {
    const row = this.row(factory, session);
    return parsed<{ lines: number }>(row?.snapshot)?.lines ?? 0;
  }

  /** Sessions past the cap go, oldest first; their snapshots' keys come back. */
  private prune(factory: string): string[] {
    const old = this.sql
      .all(
        `SELECT id FROM factory_sessions WHERE factory_id = ?
         ORDER BY started_at DESC, rowid DESC LIMIT -1 OFFSET ?`,
        factory,
        SESSION_LIMITS.sessions,
      )
      .map((row) => String(row.id));
    for (const id of old)
      this.sql.all(
        "DELETE FROM factory_sessions WHERE factory_id = ? AND id = ?",
        factory,
        id,
      );
    return old.map((id) => snapshotKey(factory, id));
  }

  /** Every session of a deleted factory; their snapshots' keys come back. */
  deleteAll(factory: string): string[] {
    const ids = this.sql
      .all("SELECT id FROM factory_sessions WHERE factory_id = ?", factory)
      .map((row) => String(row.id));
    this.sql.all("DELETE FROM factory_sessions WHERE factory_id = ?", factory);
    return ids.map((id) => snapshotKey(factory, id));
  }
}

const expired = (
  pending: NonNullable<FactorySession["pendingApproval"]>,
  at: string,
) =>
  JSON.stringify({
    requestId: pending.requestId,
    tool: pending.tool,
    behavior: "expired",
    by: null,
    at,
  } satisfies FactorySession["lastApproval"]);

function view(row: Row, connected: boolean, time: number): FactorySession {
  const gone = optional(row.disconnected_at);
  const state = String(row.state) as FactorySession["state"];
  return {
    id: String(row.id),
    item: String(row.item),
    role: String(row.role),
    title: optional(row.title),
    state:
      state !== "ended" &&
      !connected &&
      gone &&
      time - Date.parse(gone) >= LOST_AFTER_MS
        ? "lost"
        : state,
    connected,
    content: row.content === "none" ? "none" : "full",
    startedAt: String(row.started_at),
    turnStartedAt: optional(row.turn_started_at) ?? String(row.started_at),
    turnStoppedAt: optional(row.turn_stopped_at),
    updatedAt: String(row.updated_at),
    lastMessage: optional(row.last_message),
    pendingApproval: parsed(row.pending),
    lastApproval: parsed(row.last_approval),
    snapshot: parsed(row.snapshot),
    exit: parsed(row.exit),
  };
}
