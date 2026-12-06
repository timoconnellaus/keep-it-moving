import { z } from "zod";
import { kidsIn } from "../shared/crypto.js";
import {
  chatInputSchema,
  commentInputSchema,
  decisionInputSchema,
  FixInputSchema,
  gateSchema,
  lineInputSchema,
  RankingInputSchema,
  FactoryIdSchema,
  snapshotSchema,
  textSchema,
  wakeInputSchema,
  type FactoryChatEntry,
  type FactoryComment,
  type FactoryDecision,
  type FactoryEvent,
  type FactoryGate,
  type FactorySnapshot,
  type FactorySummary,
  type FactoryView,
  type FactoryWaiting,
} from "../shared/factory.js";
import {
  ARTIFACT_MAX_BYTES,
  GrantSchema,
  KidSchema,
  type Grant,
} from "../shared/schema.js";
import type { FactorySession } from "../shared/factorySessions.js";
import { ChatStore, CHAT_LIMITS, type ChatConfirm } from "./factoryChat.js";
import { SESSIONS_TABLE, SessionStore } from "./factorySessions.js";
import { first, type Row, type Sql } from "./sql.js";
import { LIMIT_REACHED, type InterviewStore } from "./store.js";

const now = () => new Date().toISOString();
/** A factory's columns but its snapshot, which `state` reads and keeps parsed. */
const ROW = [
  "id",
  "project_id",
  "title",
  "kid",
  "summary",
  "pushed_at",
  "ranking",
  "ranking_at",
  "line",
  "hook_id",
  "hook_secret",
  "hook_seen_at",
  "hook_event",
  "acked_through",
  "notified",
  "engine_seen_at",
  "deploy_at",
  "parallel",
  "parallels",
  "created_at",
  "updated_at",
].join(", ");
const json = <T>(value: unknown): T => JSON.parse(String(value)) as T;
const optional = (value: unknown) =>
  value === null || value === undefined ? null : String(value);

/**
 * Caps on a workspace's factories, so an open sign-up can't fill a Durable
 * Object or the blob bucket (docs/billing.md).
 */
export const FACTORY_LIMITS = {
  factories: 50,
  /** A snapshot is one row; a Durable Object row holds at most 2 MB. */
  snapshotBytes: ARTIFACT_MAX_BYTES,
  /** Events waiting for the engine; past this the oldest GitHub ones go. */
  queuedEvents: 5_000,
  commentsPerGate: 200,
  blobsPerFactory: 1_000,
  /** One file: the engine shrinks a walkthrough part to about 1.25 MB. */
  blobBytes: 25 * 1024 * 1024,
  /** Every factory's files in a workspace together. */
  workspaceBlobBytes: 2 * 1024 * 1024 * 1024,
} as const;

/** How long the owner can take a gate decision back before the engine sees it. */
export const UNDO_MS = 10_000;
/** Files nothing in the snapshot uses are removed after this long. */
const UNUSED_BLOB_MS = 60 * 60_000;

/** A blob's place in the bucket, under the factory's workspace. */
export const blobKey = (factoryId: string, blobId: string) =>
  `factories/${factoryId}/${blobId}`;

const CreateInputSchema = z.object({
  /** Checked as text once the key is known. */
  title: z.string().max(2_000).optional(),
  origin: z
    .object({
      projectKey: z.string().trim().min(1).max(300).optional(),
      projectName: z.string().trim().min(1).max(100).optional(),
      project: z.string().trim().min(1).max(100).optional(),
    })
    .default({}),
  encryption: z
    .object({
      kid: KidSchema,
      grants: z.array(GrantSchema).min(1).max(20),
    })
    .optional(),
});

interface Owned {
  kid: string | null;
}

/**
 * A workspace's factories: the engine's last snapshot of each, the owner's
 * inputs (ranking, line control, comments, gate decisions), the events the
 * engine hasn't acknowledged, their files and their GitHub webhook.
 */
export class FactoryStore {
  /** Each factory's agent sessions, as their relays report them. */
  readonly sessions: SessionStore;
  /** Each factory's chat: what the owner, the coordinator and the engine said. */
  readonly chat: ChatStore;

  constructor(
    private readonly sql: Sql,
    private readonly interviews: InterviewStore,
  ) {
    this.sessions = new SessionStore(sql, (id) => this.kidOf(id));
    sql.exec(SESSIONS_TABLE);
    this.chat = new ChatStore(sql);
    sql.exec(`
      CREATE TABLE IF NOT EXISTS factories (
        id TEXT PRIMARY KEY, project_id TEXT UNIQUE, title TEXT NOT NULL, kid TEXT,
        state TEXT, summary TEXT, pushed_at TEXT,
        ranking TEXT, ranking_at TEXT, line TEXT,
        hook_id TEXT UNIQUE, hook_secret TEXT, hook_seen_at TEXT, hook_event TEXT,
        acked_through INTEGER NOT NULL DEFAULT 0, notified TEXT NOT NULL DEFAULT '[]',
        engine_seen_at TEXT, deploy_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS factory_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, factory_id TEXT NOT NULL, type TEXT NOT NULL,
        payload TEXT NOT NULL, delivery TEXT, available_at TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS factory_grants (
        factory_id TEXT NOT NULL, fp TEXT NOT NULL, role TEXT NOT NULL, wrapped TEXT NOT NULL,
        created_at TEXT NOT NULL, PRIMARY KEY (factory_id, fp)
      );
      CREATE TABLE IF NOT EXISTS factory_comments (
        id TEXT PRIMARY KEY, factory_id TEXT NOT NULL, gate_id TEXT NOT NULL, round INTEGER NOT NULL,
        part TEXT NOT NULL, width TEXT NOT NULL, seconds REAL NOT NULL, text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS factory_decisions (
        factory_id TEXT NOT NULL, gate_id TEXT NOT NULL, round INTEGER NOT NULL,
        item_id TEXT NOT NULL, type TEXT NOT NULL, decision TEXT NOT NULL, option_id TEXT,
        comment TEXT, comments TEXT NOT NULL, event_id INTEGER, undo_until TEXT NOT NULL,
        decided_at TEXT NOT NULL, PRIMARY KEY (factory_id, gate_id, round)
      );
      CREATE TABLE IF NOT EXISTS factory_blobs (
        factory_id TEXT NOT NULL, id TEXT NOT NULL, content_type TEXT NOT NULL,
        size INTEGER NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (factory_id, id)
      );
      CREATE INDEX IF NOT EXISTS factory_events_factory ON factory_events(factory_id, id);
      CREATE TABLE IF NOT EXISTS factory_versions (
        factory_id TEXT PRIMARY KEY, version INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS factory_comments_gate ON factory_comments(factory_id, gate_id, round);
      CREATE INDEX IF NOT EXISTS factory_events_delivery ON factory_events(factory_id, delivery);
    `);
    // Columns added after the first deploy; adding one that exists throws.
    for (const column of ["deploy_at", "parallel", "parallels"])
      try {
        sql.exec(`ALTER TABLE factories ADD COLUMN ${column} TEXT`);
      } catch {
        /* already there */
      }
    for (const column of ["turn_started_at", "turn_stopped_at"])
      try {
        sql.exec(`ALTER TABLE factory_sessions ADD COLUMN ${column} TEXT`);
      } catch {
        /* already there */
      }
  }

  /**
   * Each factory's last snapshot, parsed, by when it was pushed: a snapshot
   * is up to 2 MB, so a push is parsed once, not by every read after it.
   */
  private readonly snapshots = new Map<
    string,
    { pushedAt: string; state: FactorySnapshot }
  >();
  /** Factories whose home-list summary changed since the hub last asked. */
  private readonly moved = new Set<string>();

  // ------------------------------------------------------------ factories

  /**
   * A project's factory, made on first use; asking again returns the one
   * there is. Encrypted when the account is: the CLI sends the key's grants.
   */
  create(input: unknown): { id: string; created: boolean } {
    const { title, origin, encryption } = CreateInputSchema.parse(input ?? {});
    if (!encryption && this.interviews.accountKey())
      throw new Error(
        "This account encrypts end to end; update kim (`kim update`) and sign in again (`kim login`)",
      );
    const projectId =
      origin.project || origin.projectKey
        ? this.interviews.resolveProject(origin)
        : null;
    if (projectId) {
      const existing = first(
        this.sql,
        "SELECT id FROM factories WHERE project_id = ?",
        projectId,
      );
      if (existing) return { id: String(existing.id), created: false };
    }
    if (
      Number(first(this.sql, "SELECT COUNT(*) n FROM factories")!.n) >=
      FACTORY_LIMITS.factories
    )
      throw new Error(
        `${LIMIT_REACHED}: a workspace holds at most ${FACTORY_LIMITS.factories} factories`,
      );
    const kid = encryption?.kid ?? null;
    const name =
      title ?? this.interviews.projectFor(projectId)?.name ?? "Factory";
    textSchema(Boolean(kid), 200).parse(name);
    if (kid) this.sealedUnder({ kid }, { title: name });
    const id = crypto.randomUUID();
    const time = now();
    this.sql.all(
      `INSERT INTO factories (id, project_id, title, kid, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      projectId,
      name,
      kid,
      time,
      time,
    );
    if (encryption) this.addGrants(id, encryption.grants);
    this.refresh(id);
    return { id, created: true };
  }

  has(id: string): boolean {
    return Boolean(first(this.sql, "SELECT 1 FROM factories WHERE id = ?", id));
  }

  ids(): string[] {
    return this.sql
      .all("SELECT id FROM factories ORDER BY created_at")
      .map((row) => String(row.id));
  }

  /** A factory's row, without its snapshot (`state` reads that). */
  private row(id: string): Row {
    const row = first(
      this.sql,
      `SELECT ${ROW} FROM factories WHERE id = ?`,
      id,
    );
    if (!row) throw new Error("Factory not found");
    return row;
  }

  kidOf(id: string): string | null {
    return optional(this.row(id).kid);
  }

  /** What the engine pushed last, or null before its first push. */
  state(id: string): FactorySnapshot | null {
    const at = first(
      this.sql,
      "SELECT pushed_at FROM factories WHERE id = ?",
      id,
    );
    if (!at) throw new Error("Factory not found");
    const pushedAt = optional(at.pushed_at);
    if (!pushedAt) return null;
    const known = this.snapshots.get(id);
    if (known?.pushedAt === pushedAt) return known.state;
    const row = first(this.sql, "SELECT state FROM factories WHERE id = ?", id);
    if (!row?.state) return null;
    // Read back through the schema: a snapshot an older engine pushed, before
    // a field was added (the chat's records), gets that field's default. One
    // a later rule would refuse is kept as it was stored.
    const stored = json<FactorySnapshot>(row.state);
    const read = snapshotSchema(Boolean(this.kidOf(id))).safeParse(stored);
    const state = read.success ? read.data : stored;
    this.snapshots.set(id, { pushedAt, state });
    return state;
  }

  /**
   * Counts a change to a factory, for its pages: they refetch the view when
   * theirs is older than this. Kept apart from the factory's big row.
   */
  bump(id: string): number {
    const row = first(
      this.sql,
      `INSERT INTO factory_versions (factory_id, version) VALUES (?, 1)
       ON CONFLICT(factory_id) DO UPDATE SET version = version + 1 RETURNING version`,
      id,
    )!;
    return Number(row.version);
  }

  /** The factory's version, as its last change left it (0 before any). */
  version(id: string): number {
    const row = first(
      this.sql,
      "SELECT version FROM factory_versions WHERE factory_id = ?",
      id,
    );
    return row ? Number(row.version) : 0;
  }

  /** Whether the summary the home list shows changed since this was last asked. */
  summaryMoved(id: string): boolean {
    return this.moved.delete(id);
  }

  /** Every factory's summary, for the home page and notifications. */
  summaries(baseUrl: string): FactorySummary[] {
    return this.sql
      .all("SELECT id, summary FROM factories ORDER BY created_at")
      .map((row) =>
        withUrl(
          row.summary
            ? json<FactorySummary>(row.summary)
            : this.refresh(String(row.id)),
          baseUrl,
        ),
      )
      .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
  }

  view(
    id: string,
    baseUrl: string,
    engine: { watching: boolean },
    sessions: FactorySession[] = [],
  ): FactoryView {
    const row = this.row(id);
    const state = this.state(id);
    const summary = this.refresh(id);
    return {
      ...withUrl(summary, baseUrl),
      version: this.version(id),
      state,
      order: stageOrder(state, this.ranking(id)),
      owner: {
        ranking: this.ranking(id),
        comments: this.comments(id),
        decisions: this.decisions(id),
        deploy: row.deploy_at ? { at: String(row.deploy_at) } : null,
      },
      webhook: {
        configured: Boolean(row.hook_id),
        lastDelivery: optional(row.hook_seen_at),
        lastEvent: optional(row.hook_event),
      },
      engine: {
        watching: engine.watching,
        seenAt: optional(row.engine_seen_at),
      },
      sessions,
      chat: {
        entries: this.chat.list(id),
        session: this.sessions.coordinator(id)?.id ?? null,
        confirming: this.confirmingAll(id, state),
      },
      createdAt: String(row.created_at),
    };
  }

  /** Removes a factory and everything of it; the caller removes its files. */
  delete(id: string): { hookId: string | null; blobs: string[] } {
    const row = this.row(id);
    const blobs = this.sql
      .all("SELECT id FROM factory_blobs WHERE factory_id = ?", id)
      .map((blob) => blobKey(id, String(blob.id)));
    this.sql.transaction(() => {
      blobs.push(...this.sessions.deleteAll(id));
      this.chat.deleteAll(id);
      for (const table of [
        "factory_events",
        "factory_grants",
        "factory_comments",
        "factory_decisions",
        "factory_blobs",
        "factory_versions",
      ])
        this.sql.all(`DELETE FROM ${table} WHERE factory_id = ?`, id);
      this.sql.all("DELETE FROM factories WHERE id = ?", id);
    });
    this.snapshots.delete(id);
    this.moved.delete(id);
    return { hookId: optional(row.hook_id), blobs };
  }

  /** The engine came to wait or push: the page says when it was last here. */
  seen(id: string): void {
    this.sql.all(
      "UPDATE factories SET engine_seen_at = ? WHERE id = ?",
      now(),
      id,
    );
  }

  // ------------------------------------------------------------ the engine

  /**
   * The engine's whole state, replacing the last. Returns whether something
   * newly waits for the owner, so the hub can notify them.
   */
  push(
    id: string,
    input: unknown,
  ): { pushedAt: string; notify: boolean; waiting: number } {
    const owned = this.owned(id);
    const state = snapshotSchema(Boolean(owned.kid)).parse(input);
    this.sealedUnder(owned, state);
    this.checkSnapshot(id, state);
    const body = JSON.stringify(state);
    const bytes = new TextEncoder().encode(body).length;
    if (bytes > FACTORY_LIMITS.snapshotBytes)
      throw new Error(
        `${LIMIT_REACHED}: a factory's state holds at most ${(FACTORY_LIMITS.snapshotBytes / 1e6).toFixed(1)} MB; this is ${(bytes / 1e6).toFixed(1)} MB. Send fewer history events or finished items`,
      );
    const time = now();
    this.sql.all(
      "UPDATE factories SET state = ?, pushed_at = ?, engine_seen_at = ?, updated_at = ? WHERE id = ?",
      body,
      time,
      time,
      time,
      id,
    );
    this.snapshots.set(id, { pushedAt: time, state });
    const summary = this.refresh(id);
    return {
      pushedAt: time,
      notify: this.newlyWaiting(id, summary),
      waiting: summary.waiting.length,
    };
  }

  /** One gate, added or replaced in the last snapshot (`kim factory gate`). */
  upsertGate(id: string, input: unknown): { notify: boolean } {
    const owned = this.owned(id);
    const gate = gateSchema(Boolean(owned.kid)).parse(input);
    this.sealedUnder(owned, gate);
    const state = this.state(id);
    if (!state) throw new Error("Push the factory's state before a gate");
    const gates = state.gates.filter((known) => known.id !== gate.id);
    gates.push(gate);
    return { notify: this.push(id, { ...state, gates }).notify };
  }

  /**
   * Ids in a snapshot must agree: an item at a known station, a gate for a
   * known item, files that were uploaded.
   */
  private checkSnapshot(id: string, state: FactorySnapshot): void {
    const unique = (what: string, ids: string[]) => {
      const seen = new Set<string>();
      for (const value of ids) {
        if (seen.has(value))
          throw new Error(`Two ${what} have the id ${value}`);
        seen.add(value);
      }
      return seen;
    };
    const stations = unique(
      "stations",
      state.stations.map((station) => station.id),
    );
    const items = unique(
      "items",
      state.items.map((item) => item.id),
    );
    const gates = unique(
      "gates",
      state.gates.map((gate) => gate.id),
    );
    unique(
      "stages",
      state.stages.map((stage) => stage.id),
    );
    for (const item of state.items) {
      if (!stations.has(item.station))
        throw new Error(
          `Item ${item.id} is at ${item.station}, which isn't a station`,
        );
      if (item.waiting?.gate && !gates.has(item.waiting.gate))
        throw new Error(
          `Item ${item.id} waits at gate ${item.waiting.gate}, which isn't in gates`,
        );
    }
    for (const waiting of state.deploy.waiting)
      if (!items.has(waiting))
        throw new Error(`Item ${waiting} waits to deploy, but isn't in items`);
    const blobs = new Set<string>();
    for (const gate of state.gates) {
      if (!items.has(gate.item))
        throw new Error(
          `Gate ${gate.id} is for item ${gate.item}, which isn't in items`,
        );
      for (const part of gate.video?.parts ?? [])
        for (const video of part.videos) blobs.add(video.blob);
      for (const round of gate.mockup?.rounds ?? [])
        for (const option of round.options) blobs.add(option.blob);
      if (gate.type === "mockup" && gate.mockup) {
        const current = gate.mockup.rounds.find(
          (round) => round.round === gate.round,
        );
        if (!current)
          throw new Error(
            `Gate ${gate.id} is at round ${gate.round}, which isn't in its rounds`,
          );
      }
    }
    const missing = this.missingBlobs(id, [...blobs]);
    if (missing.length)
      throw new Error(
        `Upload these files before the state that uses them: ${missing.join(", ")}`,
      );
  }

  /** The engine has these events: they go, and never come back. */
  ack(id: string, cursor: number): void {
    this.row(id);
    if (!Number.isInteger(cursor) || cursor < 0)
      throw new Error("A cursor is the id of the last event handled");
    this.sql.all(
      "DELETE FROM factory_events WHERE factory_id = ? AND id <= ? AND available_at <= ?",
      id,
      cursor,
      now(),
    );
    this.sql.all(
      "UPDATE factories SET acked_through = MAX(acked_through, ?) WHERE id = ?",
      cursor,
      id,
    );
  }

  /** Events the engine hasn't acknowledged, that it may have now. */
  pending(id: string, at = now()): FactoryEvent[] {
    return this.sql
      .all(
        "SELECT * FROM factory_events WHERE factory_id = ? AND available_at <= ? ORDER BY id LIMIT 500",
        id,
        at,
      )
      .map((row) => ({
        id: Number(row.id),
        type: String(row.type),
        at: String(row.created_at),
        payload: json<Record<string, unknown>>(row.payload),
      }));
  }

  /** When the next held event (a decision in its undo time) becomes the engine's. */
  nextAvailable(id: string, at = now()): number | null {
    const row = first(
      this.sql,
      "SELECT MIN(available_at) at FROM factory_events WHERE factory_id = ? AND available_at > ?",
      id,
      at,
    );
    return row?.at ? Date.parse(String(row.at)) : null;
  }

  /**
   * When a GitHub event queued now becomes the engine's: with the burst
   * it joins (one still held), or `settleMs` from now as a burst's first.
   */
  githubAvailableAt(id: string, settleMs: number, at = Date.now()): string {
    const row = first(
      this.sql,
      "SELECT MIN(available_at) at FROM factory_events WHERE factory_id = ? AND type LIKE 'github.%' AND available_at > ?",
      id,
      new Date(at).toISOString(),
    );
    return row?.at ? String(row.at) : new Date(at + settleMs).toISOString();
  }

  /** The last event id the engine acknowledged. */
  cursor(id: string): number {
    return Number(this.row(id).acked_through);
  }

  /** Queues an event for the engine; it stays until acknowledged. */
  queue(
    id: string,
    type: string,
    payload: Record<string, unknown>,
    options: { availableAt?: string; delivery?: string | null } = {},
  ): number {
    const time = now();
    const row = first(
      this.sql,
      `INSERT INTO factory_events (factory_id, type, payload, delivery, available_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
      id,
      type,
      JSON.stringify(payload),
      options.delivery ?? null,
      options.availableAt ?? time,
      time,
    )!;
    // An engine away for weeks: CI results are the first to go.
    const queued = Number(
      first(
        this.sql,
        "SELECT COUNT(*) n FROM factory_events WHERE factory_id = ?",
        id,
      )!.n,
    );
    if (queued > FACTORY_LIMITS.queuedEvents)
      this.sql.all(
        `DELETE FROM factory_events WHERE id IN (SELECT id FROM factory_events
           WHERE factory_id = ? AND type LIKE 'github.%' ORDER BY id LIMIT ?)`,
        id,
        queued - FACTORY_LIMITS.queuedEvents,
      );
    return Number(row.id);
  }

  // ------------------------------------------------------------ the owner

  ranking(id: string): { stages: string[]; at: string } | null {
    const row = this.row(id);
    return row.ranking
      ? { stages: json<string[]>(row.ranking), at: String(row.ranking_at) }
      : null;
  }

  /** The owner's order of stages; the engine hears it as `ranking.changed`. */
  setRanking(id: string, input: unknown): { stages: string[]; at: string } {
    this.row(id);
    const { stages } = RankingInputSchema.parse(input);
    if (new Set(stages).size !== stages.length)
      throw new Error("A stage is in the order twice");
    const known = new Set(this.state(id)?.stages.map((stage) => stage.id));
    const unknown = stages.filter((stage) => !known.has(stage));
    if (unknown.length)
      throw new Error(`Not stages of this factory: ${unknown.join(", ")}`);
    const at = now();
    this.sql.all(
      "UPDATE factories SET ranking = ?, ranking_at = ?, updated_at = ? WHERE id = ?",
      JSON.stringify(stages),
      at,
      at,
      id,
    );
    this.queue(id, "ranking.changed", {
      stages: stageOrder(this.state(id), { stages }),
      ranked: stages,
    });
    this.refresh(id);
    return { stages, at };
  }

  /** The owner stops the line, with a reason, or runs it again. */
  setLine(
    id: string,
    input: unknown,
  ): { state: "running" | "stopped"; reason: string | null; at: string } {
    const owned = this.owned(id);
    const { state, reason } = lineInputSchema(Boolean(owned.kid)).parse(input);
    this.sealedUnder(owned, { reason });
    const line = {
      state,
      reason: state === "stopped" ? reason : null,
      at: now(),
    };
    this.sql.all(
      "UPDATE factories SET line = ?, updated_at = ? WHERE id = ?",
      JSON.stringify(line),
      line.at,
      id,
    );
    this.queue(
      id,
      state === "stopped" ? "line.stopped" : "line.running",
      state === "stopped" ? { reason: line.reason } : {},
    );
    this.refresh(id);
    return line;
  }

  /**
   * The owner's number of items at a time, from 1 to 10: the engine hears
   * it as `parallel.changed` and sets its own.
   */
  setParallel(id: string, input: unknown): { to: number; at: string } {
    const row = this.row(id);
    const { to, factory } = (input ?? {}) as {
      to?: unknown;
      factory?: unknown;
    };
    if (typeof to !== "number" || !Number.isInteger(to) || to < 1 || to > 10)
      throw new Error("1 to 10");
    if (factory !== undefined && !FactoryIdSchema.safeParse(factory).success)
      throw new Error("Unknown factory");
    const parallel = { to, at: now() };
    if (factory === undefined)
      this.sql.all(
        "UPDATE factories SET parallel = ?, updated_at = ? WHERE id = ?",
        JSON.stringify(parallel),
        parallel.at,
        id,
      );
    else {
      // Each factory keeps its own number, so one's pending number never shows on another.
      const kept = row.parallels
        ? json<FactorySummary["ownerParallels"]>(row.parallels)
        : {};
      this.sql.all(
        "UPDATE factories SET parallels = ?, updated_at = ? WHERE id = ?",
        JSON.stringify({ ...kept, [factory as string]: parallel }),
        parallel.at,
        id,
      );
    }
    this.queue(
      id,
      "parallel.changed",
      factory === undefined ? { to } : { to, factory },
    );
    this.refresh(id);
    return parallel;
  }

  /**
   * The owner's Deploy (or Retry, after a failed one): the engine hears it
   * as `deploy.requested` and deploys every merged item waiting for it. It
   * decides what to do: nothing when none waits or a deploy is running.
   */
  requestDeploy(id: string): { at: string; waiting: string[] } {
    this.row(id);
    const at = now();
    const waiting = this.state(id)?.deploy?.waiting ?? [];
    this.sql.all(
      "UPDATE factories SET deploy_at = ?, updated_at = ? WHERE id = ?",
      at,
      at,
      id,
    );
    this.queue(id, "deploy.requested", { waiting });
    this.refresh(id);
    return { at, waiting };
  }

  // The owner's apply of an item's retro fix: queued for the engine, which
  // applies a slots action once (a second press changes nothing there).
  requestFix(id: string, input: unknown): { at: string; item: string } {
    this.row(id);
    const { item } = FixInputSchema.parse(input ?? {});
    if (!this.state(id)?.items.some((known) => known.id === item))
      throw new Error("Item not found");
    const at = now();
    this.queue(id, "fix.requested", { item });
    this.refresh(id);
    return { at, item };
  }

  // ---------------------------------------------------------------- chat

  /** The owner's message in the factory chat; the routes deliver it. */
  say(id: string, input: unknown): FactoryChatEntry {
    const owned = this.owned(id);
    const { text } = chatInputSchema(Boolean(owned.kid)).parse(input ?? {});
    this.sealedUnder(owned, { text });
    const entry = this.chat.add(id, { from: "owner", type: "message", text });
    this.touch(id);
    return entry;
  }

  /** The engine's wake for the coordinator (`kim factory chat --type wake`). */
  wake(id: string, input: unknown): FactoryChatEntry {
    const owned = this.owned(id);
    const { text, item } = wakeInputSchema(Boolean(owned.kid)).parse(
      input ?? {},
    );
    this.sealedUnder(owned, { text });
    return this.chat.add(id, { from: "engine", type: "wake", text, item });
  }

  /** The coordinator's turn ended: its last message is its reply. */
  replied(id: string, session: string, text: string): FactoryChatEntry {
    const entry = this.chat.add(id, {
      from: "coordinator",
      type: "reply",
      text,
      session,
    });
    this.touch(id);
    return entry;
  }

  /** The chat's last entries, for a coordinator starting afresh. */
  recentChat(id: string): FactoryChatEntry[] {
    return this.chat.list(id, CHAT_LIMITS.recent);
  }

  /**
   * The owner confirms Add to the line on a draft: the engine files its
   * issue and adds it (`draft.confirmed`). Only a draft still drafting.
   */
  confirmDraft(id: string, draft: string): { at: string; draft: string } {
    this.row(id);
    const known = this.state(id)?.chat.drafts.find((one) => one.id === draft);
    if (!known) throw new Error("Draft not found");
    if (known.state !== "drafting")
      throw new Error(`This draft is ${known.state} already`);
    // Pressed again before the engine took the first: one filing, not two.
    const waiting = this.confirming(id, "draft", draft);
    if (waiting) return { at: waiting.at, draft };
    const at = now();
    const event = this.queue(id, "draft.confirmed", { draft });
    this.chat.confirmed(id, { kind: "draft", target: draft, event, at });
    return { at, draft };
  }

  /** The owner confirms a proposed change; the engine applies it (`proposal.confirmed`). */
  confirmProposal(
    id: string,
    proposal: string,
  ): { at: string; proposal: string } {
    this.row(id);
    const known = this.state(id)?.chat.proposals.find(
      (one) => one.id === proposal,
    );
    if (!known) throw new Error("Proposal not found");
    if (known.state !== "proposed")
      throw new Error(`This proposal is ${known.state} already`);
    const waiting = this.confirming(id, "proposal", proposal);
    if (waiting) return { at: waiting.at, proposal };
    const at = now();
    const event = this.queue(id, "proposal.confirmed", { proposal });
    this.chat.confirmed(id, { kind: "proposal", target: proposal, event, at });
    return { at, proposal };
  }

  /**
   * The owner's confirm of a draft or a proposal the engine hasn't taken
   * yet: its event is unacknowledged, or no snapshot came after it. Once the
   * engine has pushed with the draft still drafting (its examples failed the
   * check, say), the confirm is over and the owner may confirm again.
   */
  private confirming(
    id: string,
    kind: ChatConfirm["kind"],
    target: string,
  ): ChatConfirm | null {
    const known = this.chat.confirm(id, kind, target);
    if (!known) return null;
    const row = this.row(id);
    const pushed = optional(row.pushed_at);
    return known.event > Number(row.acked_through) ||
      !pushed ||
      pushed < known.at
      ? known
      : null;
  }

  /** The drafts and proposals the owner confirmed that the engine hasn't done yet. */
  private confirmingAll(
    id: string,
    state: FactorySnapshot | null,
  ): FactoryView["chat"]["confirming"] {
    const open = {
      draft: new Set(
        (state?.chat.drafts ?? [])
          .filter((one) => one.state === "drafting")
          .map((one) => one.id),
      ),
      proposal: new Set(
        (state?.chat.proposals ?? [])
          .filter((one) => one.state === "proposed")
          .map((one) => one.id),
      ),
    };
    return this.chat
      .confirms(id)
      .filter(
        (one) =>
          open[one.kind].has(one.target) &&
          this.confirming(id, one.kind, one.target),
      )
      .map(({ kind, target, at }) => ({ kind, id: target, at }));
  }

  private touch(id: string): void {
    this.sql.all("UPDATE factories SET updated_at = ? WHERE id = ?", now(), id);
  }

  /** An open gate of the last snapshot, and the round the owner decides. */
  private openGate(id: string, gateId: string): FactoryGate {
    const gate = this.state(id)?.gates.find((known) => known.id === gateId);
    if (!gate) throw new Error("Gate not found");
    if (gate.status !== "open") throw new Error("This gate is closed");
    return gate;
  }

  private decision(id: string, gateId: string, round: number) {
    return first(
      this.sql,
      "SELECT * FROM factory_decisions WHERE factory_id = ? AND gate_id = ? AND round = ?",
      id,
      gateId,
      round,
    );
  }

  /** A comment pinned to a moment of a walkthrough, before the decision. */
  addComment(id: string, gateId: string, input: unknown): FactoryComment {
    const owned = this.owned(id);
    const gate = this.openGate(id, gateId);
    if (gate.type !== "video")
      throw new Error("Comments pinned to a time are for walkthroughs");
    const comment = commentInputSchema(Boolean(owned.kid)).parse(input);
    this.sealedUnder(owned, comment);
    const round = comment.round ?? gate.round;
    if (round !== gate.round)
      throw new Error(`This gate is at round ${gate.round}`);
    if (this.decision(id, gateId, round))
      throw new Error("This round is decided; undo the decision to add more");
    const part = gate.video!.parts.find((known) => known.id === comment.part);
    if (!part)
      throw new Error(`Part ${comment.part} isn't in this walkthrough`);
    if (
      Number(
        first(
          this.sql,
          "SELECT COUNT(*) n FROM factory_comments WHERE factory_id = ? AND gate_id = ?",
          id,
          gateId,
        )!.n,
      ) >= FACTORY_LIMITS.commentsPerGate
    )
      throw new Error(
        `${LIMIT_REACHED}: a gate holds at most ${FACTORY_LIMITS.commentsPerGate} comments`,
      );
    const saved: FactoryComment = {
      id: crypto.randomUUID(),
      gate: gateId,
      round,
      part: comment.part,
      width: comment.width,
      seconds: comment.seconds,
      text: comment.text,
      at: now(),
    };
    this.sql.all(
      `INSERT INTO factory_comments (id, factory_id, gate_id, round, part, width, seconds, text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      saved.id,
      id,
      gateId,
      round,
      saved.part,
      saved.width,
      saved.seconds,
      saved.text,
      saved.at,
    );
    return saved;
  }

  deleteComment(id: string, gateId: string, commentId: string): void {
    const row = first(
      this.sql,
      "SELECT round FROM factory_comments WHERE id = ? AND factory_id = ? AND gate_id = ?",
      commentId,
      id,
      gateId,
    );
    if (!row) throw new Error("Comment not found");
    if (this.decision(id, gateId, Number(row.round)))
      throw new Error("This round is decided; undo the decision first");
    this.sql.all("DELETE FROM factory_comments WHERE id = ?", commentId);
  }

  comments(id: string): FactoryComment[] {
    return this.sql
      .all(
        "SELECT * FROM factory_comments WHERE factory_id = ? ORDER BY gate_id, round, seconds, created_at",
        id,
      )
      .map(mapComment);
  }

  /**
   * The owner's decision on a gate's current round. It reaches the engine
   * as `gate.decided` once the undo time is up.
   */
  decide(id: string, gateId: string, input: unknown): FactoryDecision {
    const owned = this.owned(id);
    const gate = this.openGate(id, gateId);
    const { decision, option, comment } = decisionInputSchema(
      Boolean(owned.kid),
    ).parse(input);
    this.sealedUnder(owned, { comment });
    if (this.decision(id, gateId, gate.round))
      throw new Error("This round is decided already");
    const comments = this.comments(id)
      .filter((item) => item.gate === gateId && item.round === gate.round)
      .map(({ part, width, seconds, text }) => ({
        part,
        width,
        seconds,
        text,
      }));
    if (gate.type === "video") {
      if (decision !== "approve" && decision !== "changes")
        throw new Error("A walkthrough is approved, or changes are asked for");
      if (decision === "changes" && !comments.length && !comment)
        throw new Error("Asking for changes needs a comment saying what");
    } else if (gate.type === "decision") {
      if (decision !== "choose")
        throw new Error("A decision ends with one of its options chosen");
      const chosen = gate.decision!.options.find((item) => item.id === option);
      if (!chosen) throw new Error("Choose one of this decision's options");
      if (chosen.needsComment && !comment)
        throw new Error(
          "This option needs a comment saying why, for the factory",
        );
    } else {
      const mockup = gate.mockup!;
      const round = mockup.rounds.find((item) => item.round === gate.round)!;
      if (decision === "pick") {
        if (!option || !round.options.some((item) => item.id === option))
          throw new Error("Pick one of this round's options");
      } else if (decision === "another-round") {
        if (!comment)
          throw new Error(
            "Another round needs a comment saying what to change",
          );
        if (gate.round >= mockup.maxRounds)
          throw new Error(
            `This is round ${gate.round} of ${mockup.maxRounds}; pick an option`,
          );
      } else
        throw new Error("A mockup round ends with a pick or another round");
    }
    const at = now();
    const undoUntil = new Date(Date.parse(at) + UNDO_MS).toISOString();
    const chosen = decision === "pick" || decision === "choose" ? option : null;
    const eventId = this.queue(
      id,
      "gate.decided",
      {
        gate: gateId,
        item: gate.item,
        type: gate.type,
        round: gate.round,
        decision,
        option: chosen,
        comment,
        comments,
      },
      { availableAt: undoUntil },
    );
    this.sql.all(
      `INSERT INTO factory_decisions (factory_id, gate_id, round, item_id, type, decision, option_id, comment,
         comments, event_id, undo_until, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      gateId,
      gate.round,
      gate.item,
      gate.type,
      decision,
      chosen,
      comment,
      JSON.stringify(comments),
      eventId,
      undoUntil,
      at,
    );
    this.refresh(id);
    return this.decisions(id).find(
      (item) => item.gate === gateId && item.round === gate.round,
    )!;
  }

  /** Takes a decision back, while the engine can't have it yet. */
  undo(id: string, gateId: string): void {
    this.row(id);
    const row = first(
      this.sql,
      `SELECT * FROM factory_decisions WHERE factory_id = ? AND gate_id = ?
       ORDER BY round DESC LIMIT 1`,
      id,
      gateId,
    );
    if (!row) throw new Error("Nothing to undo");
    if (Date.parse(String(row.undo_until)) <= Date.now())
      throw new Error("Too late to undo: the factory has it");
    this.sql.transaction(() => {
      this.sql.all(
        "DELETE FROM factory_events WHERE id = ? AND factory_id = ?",
        Number(row.event_id),
        id,
      );
      this.sql.all(
        "DELETE FROM factory_decisions WHERE factory_id = ? AND gate_id = ? AND round = ?",
        id,
        gateId,
        Number(row.round),
      );
    });
    this.refresh(id);
  }

  decisions(id: string): FactoryDecision[] {
    const time = Date.now();
    return this.sql
      .all(
        "SELECT * FROM factory_decisions WHERE factory_id = ? ORDER BY decided_at, rowid",
        id,
      )
      .map((row) => ({
        gate: String(row.gate_id),
        item: String(row.item_id),
        round: Number(row.round),
        type: row.type as FactoryDecision["type"],
        decision: row.decision as FactoryDecision["decision"],
        option: optional(row.option_id),
        comment: optional(row.comment),
        comments: json<FactoryDecision["comments"]>(row.comments),
        at: String(row.decided_at),
        undoUntil:
          Date.parse(String(row.undo_until)) > time
            ? String(row.undo_until)
            : null,
      }));
  }

  // ------------------------------------------------------------- summary

  /**
   * Works out the summary the home page lists and notifications read, and
   * keeps it, so listing never parses every snapshot.
   */
  refresh(id: string): FactorySummary {
    const row = this.row(id);
    const state = this.state(id);
    const decided = new Set(
      this.sql
        .all(
          "SELECT gate_id, round FROM factory_decisions WHERE factory_id = ?",
          id,
        )
        .map((item) => `${String(item.gate_id)}#${Number(item.round)}`),
    );
    const gates = new Map(state?.gates.map((gate) => [gate.id, gate]));
    const waiting: FactoryWaiting[] = (state?.items ?? []).flatMap((item) => {
      if (!item.waiting) return [];
      // A factory fault waits on its fix and a spec defect on the coordinator: only a product
      // choice is the owner's. The item's card still says what holds it.
      if (item.waiting.class === "factory" || item.waiting.class === "spec")
        return [];
      const gate = item.waiting.gate ? gates.get(item.waiting.gate) : undefined;
      // Decided, and the engine hasn't moved it on yet: not the owner's now.
      if (gate && decided.has(`${gate.id}#${gate.round}`)) return [];
      const round = gate?.mockup?.rounds.find(
        (known) => known.round === gate.round,
      );
      return [
        {
          item: item.id,
          title: item.title,
          station: item.station,
          reason: item.waiting.reason,
          since: item.waiting.since,
          gate: gate?.id ?? null,
          gateType: gate?.type ?? null,
          options: round
            ? round.options.length
            : (gate?.decision?.options.length ?? null),
          pick: round?.pick
            ? (round.options.find((option) => option.id === round.pick)
                ?.label ?? null)
            : null,
          question: gate?.decision?.question ?? null,
          approval: null,
        },
      ];
    });
    // A session's tool call waiting for permission waits for the owner too.
    const items = new Map(state?.items.map((item) => [item.id, item]));
    for (const { session, item, role, pending } of this.sessions.approvals(
      id,
    )) {
      const known = items.get(item);
      waiting.push({
        item,
        title: known?.title ?? item,
        station: known?.station ?? "",
        reason: `Approve ${pending.tool}`,
        since: pending.at,
        gate: null,
        gateType: null,
        options: null,
        pick: null,
        question: null,
        approval: {
          session,
          role,
          tool: pending.tool,
          requestId: pending.requestId,
        },
      });
    }
    // The coordinator's update that asks something of the owner, until settled.
    for (const update of state?.chat.updates ?? []) {
      if (!update.needsOwner || update.settled) continue;
      const known = update.item ? items.get(update.item) : undefined;
      waiting.push({
        item: update.item ?? "coordinator",
        title: known?.title ?? "Coordinator",
        station: known?.station ?? "",
        reason: update.text,
        since: update.at,
        gate: null,
        gateType: null,
        options: null,
        pick: null,
        question: null,
        approval: null,
        update: update.id,
      });
    }
    waiting.sort((a, b) => b.since.localeCompare(a.since));
    const ranking = row.ranking
      ? { stages: json<string[]>(row.ranking), at: String(row.ranking_at) }
      : null;
    const stages = new Map(state?.stages.map((stage) => [stage.id, stage]));
    const current = stageOrder(state, ranking)
      .map((stageId) => stages.get(stageId)!)
      .find((stage) => stage.state === "in-progress");
    // In floor order, the empty stations too: the home page draws a strip.
    const byStation: Record<string, number> = {};
    for (const station of state?.stations ?? []) byStation[station.id] = 0;
    for (const item of state?.items ?? [])
      byStation[item.station] = (byStation[item.station] ?? 0) + 1;
    const project = this.interviews.projectFor(row.project_id);
    const summary: FactorySummary = {
      id,
      title: String(row.title),
      kid: optional(row.kid),
      url: "",
      project,
      line: state?.line ?? null,
      ownerLine: row.line ? json<FactorySummary["ownerLine"]>(row.line) : null,
      ownerParallel: row.parallel
        ? json<FactorySummary["ownerParallel"]>(row.parallel)
        : null,
      ownerParallels: row.parallels
        ? json<FactorySummary["ownerParallels"]>(row.parallels)
        : {},
      current: current
        ? {
            id: current.id,
            title: current.title,
            built: current.steps.filter((step) => step.state === "built")
              .length,
            total: current.steps.length,
          }
        : null,
      counts: { items: state?.items.length ?? 0, byStation },
      waiting,
      pushedAt: optional(row.pushed_at),
      lastActivity: String(row.updated_at),
    };
    const text = JSON.stringify(summary);
    if (text !== optional(row.summary)) {
      this.sql.all("UPDATE factories SET summary = ? WHERE id = ?", text, id);
      this.moved.add(id);
    }
    return summary;
  }

  /**
   * Whether something waits for the owner that they haven't been told
   * about: an item newly held, or the line newly stopped by the engine.
   */
  private newlyWaiting(id: string, summary: FactorySummary): boolean {
    const row = this.row(id);
    const told = new Set(json<string[]>(row.notified));
    const keys = summary.waiting.map((thing) =>
      thing.approval
        ? `approval:${thing.approval.session}:${thing.approval.requestId}`
        : thing.update
          ? `update:${thing.update}`
          : `item:${thing.item}:${thing.gate ?? ""}:${thing.since}`,
    );
    const line = summary.line;
    // A stop the owner made themselves from kim isn't news to them.
    const ownStop =
      summary.ownerLine?.state === "stopped" &&
      (!line?.since || summary.ownerLine.at >= line.since);
    if (line?.state === "stopped" && !ownStop)
      keys.push(`line:${line.since ?? line.reason ?? ""}`);
    this.sql.all(
      "UPDATE factories SET notified = ? WHERE id = ?",
      JSON.stringify(keys),
      id,
    );
    return keys.some((key) => !told.has(key));
  }

  /**
   * Works the summary out again after something besides a push (a
   * session's event); returns whether something newly waits for the owner.
   */
  news(id: string): boolean {
    return this.newlyWaiting(id, this.refresh(id));
  }

  // ---------------------------------------------------------- encryption

  private owned(id: string): Owned {
    return { kid: this.kidOf(id) };
  }

  /** Every sealed field must be under the factory's key, if any. */
  private sealedUnder(owned: Owned, value: unknown): void {
    for (const found of kidsIn(value))
      if (found !== owned.kid)
        throw new Error(
          "A field is sealed with another key than this factory's",
        );
  }

  grants(id: string): Grant[] {
    return this.sql
      .all(
        "SELECT fp, role, wrapped FROM factory_grants WHERE factory_id = ? ORDER BY created_at, rowid",
        id,
      )
      .map((row) => ({
        fp: String(row.fp),
        role: row.role as Grant["role"],
        wrapped: String(row.wrapped),
      }));
  }

  addGrants(id: string, input: unknown[]): Grant[] {
    if (!this.kidOf(id)) throw new Error("This factory isn't encrypted");
    const grants = input.map((grant) => GrantSchema.parse(grant));
    if (this.grants(id).length + grants.length > 40)
      throw new Error(`${LIMIT_REACHED}: a factory has at most 40 grants`);
    for (const grant of grants)
      this.sql.all(
        `INSERT INTO factory_grants (factory_id, fp, role, wrapped, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (factory_id, fp) DO NOTHING`,
        id,
        grant.fp,
        "owner",
        grant.wrapped,
        now(),
      );
    return this.grants(id);
  }

  /** The grants to one key, for these key ids (or every factory's). */
  grantsTo(
    fp: string,
    kids: string[] | null,
  ): Array<{ kid: string; wrapped: string }> {
    return this.sql
      .all(
        "SELECT f.kid, g.wrapped FROM factory_grants g JOIN factories f ON f.id = g.factory_id WHERE g.fp = ?",
        fp,
      )
      .filter((row) => !kids || kids.includes(String(row.kid)))
      .map((row) => ({ kid: String(row.kid), wrapped: String(row.wrapped) }));
  }

  /** The account's key was reset: its grants open nothing now. */
  dropGrants(fp: string): void {
    this.sql.all("DELETE FROM factory_grants WHERE fp = ?", fp);
  }

  // --------------------------------------------------------------- files

  missingBlobs(id: string, ids: string[]): string[] {
    const known = new Set(
      this.sql
        .all("SELECT id FROM factory_blobs WHERE factory_id = ?", id)
        .map((row) => String(row.id)),
    );
    return [...new Set(ids)].filter((blob) => !known.has(blob));
  }

  blob(
    id: string,
    blobId: string,
  ): { contentType: string; size: number } | null {
    const row = first(
      this.sql,
      "SELECT content_type, size FROM factory_blobs WHERE factory_id = ? AND id = ?",
      id,
      blobId,
    );
    return row
      ? { contentType: String(row.content_type), size: Number(row.size) }
      : null;
  }

  /** Checks a file can be stored before its bytes go to the bucket. */
  checkBlob(id: string, size: number): void {
    this.row(id);
    if (size > FACTORY_LIMITS.blobBytes + 64)
      throw new Error(
        `${LIMIT_REACHED}: a file holds at most ${FACTORY_LIMITS.blobBytes / 1024 / 1024} MB`,
      );
    const count = Number(
      first(
        this.sql,
        "SELECT COUNT(*) n FROM factory_blobs WHERE factory_id = ?",
        id,
      )!.n,
    );
    if (count >= FACTORY_LIMITS.blobsPerFactory)
      throw new Error(
        `${LIMIT_REACHED}: a factory holds at most ${FACTORY_LIMITS.blobsPerFactory} files; files its state no longer uses go after an hour`,
      );
    const used = Number(
      first(this.sql, "SELECT COALESCE(SUM(size), 0) n FROM factory_blobs")!.n,
    );
    if (used + size > FACTORY_LIMITS.workspaceBlobBytes)
      throw new Error(
        `${LIMIT_REACHED}: a workspace's factories hold at most ${FACTORY_LIMITS.workspaceBlobBytes / 1024 ** 3} GB of files; files their states no longer use go after an hour`,
      );
  }

  addBlob(id: string, blobId: string, contentType: string, size: number) {
    this.sql.all(
      `INSERT INTO factory_blobs (factory_id, id, content_type, size, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (factory_id, id) DO NOTHING`,
      id,
      blobId,
      contentType,
      size,
      now(),
    );
  }

  /**
   * Files the last snapshot doesn't use, uploaded over an hour ago, for
   * the hub to delete from the bucket; their rows go now.
   */
  unusedBlobs(id: string): string[] {
    const state = this.state(id);
    const used = new Set<string>();
    for (const gate of state?.gates ?? []) {
      for (const part of gate.video?.parts ?? [])
        for (const video of part.videos) used.add(video.blob);
      for (const round of gate.mockup?.rounds ?? [])
        for (const option of round.options) used.add(option.blob);
    }
    const before = new Date(Date.now() - UNUSED_BLOB_MS).toISOString();
    const unused = this.sql
      .all(
        "SELECT id FROM factory_blobs WHERE factory_id = ? AND created_at < ?",
        id,
        before,
      )
      .map((row) => String(row.id))
      .filter((blob) => !used.has(blob));
    for (const blob of unused)
      this.sql.all(
        "DELETE FROM factory_blobs WHERE factory_id = ? AND id = ?",
        id,
        blob,
      );
    return unused.map((blob) => blobKey(id, blob));
  }

  // -------------------------------------------------------------- GitHub

  /** A new webhook secret (and URL id); the old one stops working. */
  setHook(id: string): {
    hookId: string;
    secret: string;
    previous: string | null;
  } {
    const row = this.row(id);
    const hookId = randomId(18);
    const secret = randomId(32);
    this.sql.all(
      "UPDATE factories SET hook_id = ?, hook_secret = ?, updated_at = ? WHERE id = ?",
      hookId,
      secret,
      now(),
      id,
    );
    return { hookId, secret, previous: optional(row.hook_id) };
  }

  hook(id: string): { hookId: string; secret: string } | null {
    const row = this.row(id);
    return row.hook_id
      ? { hookId: String(row.hook_id), secret: String(row.hook_secret) }
      : null;
  }

  clearHook(id: string): string | null {
    const row = this.row(id);
    this.sql.all(
      "UPDATE factories SET hook_id = NULL, hook_secret = NULL WHERE id = ?",
      id,
    );
    return optional(row.hook_id);
  }

  byHook(hookId: string): { id: string; secret: string } | null {
    const row = first(
      this.sql,
      "SELECT id, hook_secret FROM factories WHERE hook_id = ?",
      hookId,
    );
    return row ? { id: String(row.id), secret: String(row.hook_secret) } : null;
  }

  /** A delivery came in; returns false when it came before. */
  delivered(id: string, event: string, delivery: string | null): boolean {
    this.sql.all(
      "UPDATE factories SET hook_seen_at = ?, hook_event = ? WHERE id = ?",
      now(),
      event,
      id,
    );
    return !(
      delivery &&
      first(
        this.sql,
        "SELECT 1 FROM factory_events WHERE factory_id = ? AND delivery = ?",
        id,
        delivery,
      )
    );
  }
}

/** The stages in the order the factory works them: the owner's, then the engine's. */
export function stageOrder(
  state: FactorySnapshot | null,
  ranking: { stages: string[] } | null,
): string[] {
  const ids = state?.stages.map((stage) => stage.id) ?? [];
  const known = new Set(ids);
  const ranked = (ranking?.stages ?? []).filter((stage) => known.has(stage));
  const rankedSet = new Set(ranked);
  return [...ranked, ...ids.filter((stage) => !rankedSet.has(stage))];
}

const withUrl = (summary: FactorySummary, baseUrl: string): FactorySummary => ({
  ...summary,
  url: `${baseUrl}/f/${summary.id}`,
});

function mapComment(row: Row): FactoryComment {
  return {
    id: String(row.id),
    gate: String(row.gate_id),
    round: Number(row.round),
    part: String(row.part),
    width: row.width as FactoryComment["width"],
    seconds: Number(row.seconds),
    text: String(row.text),
    at: String(row.created_at),
  };
}

function randomId(bytes: number): string {
  const random = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...random))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
