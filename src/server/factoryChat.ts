import type { FactoryChatEntry } from "../shared/factory.js";
import { first, type Row, type Sql } from "./sql.js";

/**
 * The factory chat (docs/factory.md, "The chat"): the owner's messages, the
 * coordinator's replies and the engine's wakes, one row each, oldest first.
 * Drafts, proposals and updates are the engine's, in its snapshot; this is
 * only what was said and where it went.
 */
export const CHAT_LIMITS = {
  /** Entries kept per factory; older ones go. */
  entries: 1_000,
  /** Entries a factory's view carries. */
  view: 200,
  /** Entries a fresh coordinator gets as the chat's recent history. */
  recent: 20,
  /**
   * How long an owner's message handed to the engine may wait for the
   * coordinator it launches: messages meanwhile wait for its first stop
   * instead of launching another.
   */
  startingMs: 3 * 60_000,
} as const;

export const CHAT_TABLE = `
  CREATE TABLE IF NOT EXISTS factory_chat (
    id INTEGER PRIMARY KEY AUTOINCREMENT, factory_id TEXT NOT NULL, at TEXT NOT NULL,
    sender TEXT NOT NULL, type TEXT NOT NULL, text TEXT NOT NULL, item TEXT, session TEXT,
    delivered TEXT, delivered_at TEXT
  );
  CREATE INDEX IF NOT EXISTS factory_chat_factory ON factory_chat(factory_id, id);
  CREATE TABLE IF NOT EXISTS factory_chat_confirms (
    factory_id TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL,
    event_id INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (factory_id, kind, target)
  );
`;

/** The owner's last confirm of a draft or a proposal, and the event it queued. */
export interface ChatConfirm {
  kind: "draft" | "proposal";
  target: string;
  event: number;
  at: string;
}

const now = () => new Date().toISOString();
const optional = (value: unknown) =>
  value === null || value === undefined ? null : String(value);

const entry = (row: Row): FactoryChatEntry => ({
  id: Number(row.id),
  at: String(row.at),
  from: row.sender as FactoryChatEntry["from"],
  type: row.type as FactoryChatEntry["type"],
  text: String(row.text),
  item: optional(row.item),
  session: optional(row.session),
  delivered: optional(row.delivered) as FactoryChatEntry["delivered"],
});

const confirmOf = (row: Row): ChatConfirm => ({
  kind: row.kind === "proposal" ? "proposal" : "draft",
  target: String(row.target),
  event: Number(row.event_id),
  at: String(row.at),
});

export class ChatStore {
  constructor(private readonly sql: Sql) {
    sql.exec(CHAT_TABLE);
  }

  /** Adds an entry, checked by the caller; past the cap the oldest go. */
  add(
    factory: string,
    input: Pick<FactoryChatEntry, "from" | "type" | "text"> &
      Partial<Pick<FactoryChatEntry, "item" | "session">>,
  ): FactoryChatEntry {
    const row = first(
      this.sql,
      `INSERT INTO factory_chat (factory_id, at, sender, type, text, item, session)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      factory,
      now(),
      input.from,
      input.type,
      input.text,
      input.item ?? null,
      input.session ?? null,
    )!;
    this.sql.all(
      `DELETE FROM factory_chat WHERE factory_id = ? AND id IN (
         SELECT id FROM factory_chat WHERE factory_id = ? ORDER BY id DESC LIMIT -1 OFFSET ?)`,
      factory,
      factory,
      CHAT_LIMITS.entries,
    );
    return entry(row);
  }

  /** The last `limit` entries, oldest first. */
  list(factory: string, limit: number = CHAT_LIMITS.view): FactoryChatEntry[] {
    return this.sql
      .all(
        "SELECT * FROM factory_chat WHERE factory_id = ? ORDER BY id DESC LIMIT ?",
        factory,
        limit,
      )
      .map(entry)
      .reverse();
  }

  get(factory: string, id: number): FactoryChatEntry | null {
    const row = first(
      this.sql,
      "SELECT * FROM factory_chat WHERE factory_id = ? AND id = ?",
      factory,
      id,
    );
    return row ? entry(row) : null;
  }

  /** Owner's messages and wakes not yet handed to the coordinator or the engine. */
  undelivered(factory: string): FactoryChatEntry[] {
    return this.sql
      .all(
        `SELECT * FROM factory_chat WHERE factory_id = ? AND sender != 'coordinator'
           AND delivered IS NULL ORDER BY id`,
        factory,
      )
      .map(entry);
  }

  markDelivered(
    factory: string,
    ids: number[],
    to: "session" | "engine",
  ): void {
    const time = now();
    for (const id of ids)
      this.sql.all(
        "UPDATE factory_chat SET delivered = ?, delivered_at = ? WHERE factory_id = ? AND id = ?",
        to,
        time,
        factory,
        id,
      );
  }

  /** When the engine was last handed messages to launch the coordinator with. */
  lastToEngine(factory: string): string | null {
    return optional(
      first(
        this.sql,
        "SELECT MAX(delivered_at) at FROM factory_chat WHERE factory_id = ? AND delivered = 'engine'",
        factory,
      )?.at,
    );
  }

  /** The owner's last confirm of a draft or a proposal, if any. */
  confirm(
    factory: string,
    kind: ChatConfirm["kind"],
    target: string,
  ): ChatConfirm | null {
    const row = first(
      this.sql,
      "SELECT * FROM factory_chat_confirms WHERE factory_id = ? AND kind = ? AND target = ?",
      factory,
      kind,
      target,
    );
    return row ? confirmOf(row) : null;
  }

  /** Every confirm the owner made, newest first. */
  confirms(factory: string): ChatConfirm[] {
    return this.sql
      .all(
        "SELECT * FROM factory_chat_confirms WHERE factory_id = ? ORDER BY at DESC",
        factory,
      )
      .map(confirmOf);
  }

  /** Keeps the owner's confirm, in place of an earlier one of the same. */
  confirmed(factory: string, confirm: ChatConfirm): void {
    this.sql.all(
      `INSERT INTO factory_chat_confirms (factory_id, kind, target, event_id, at)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT(factory_id, kind, target)
       DO UPDATE SET event_id = excluded.event_id, at = excluded.at`,
      factory,
      confirm.kind,
      confirm.target,
      confirm.event,
      confirm.at,
    );
    // Drafts and proposals are capped in the snapshot (100 each): so are confirms.
    this.sql.all(
      `DELETE FROM factory_chat_confirms WHERE factory_id = ? AND rowid IN (
         SELECT rowid FROM factory_chat_confirms WHERE factory_id = ? ORDER BY at DESC LIMIT -1 OFFSET 200)`,
      factory,
      factory,
    );
  }

  deleteAll(factory: string): void {
    this.sql.all("DELETE FROM factory_chat WHERE factory_id = ?", factory);
    this.sql.all(
      "DELETE FROM factory_chat_confirms WHERE factory_id = ?",
      factory,
    );
  }
}
