import { z } from "zod";
import { FactoryIdSchema, textSchema } from "./factory.js";

/**
 * A factory's agent sessions (docs/factory.md, "Sessions"). The engine runs
 * each Claude Code session through `kim factory relay`, which passes its
 * stream through untouched and tells kim only the key events: started or
 * resumed, an approval needed and settled, a turn stopped, the session
 * ended. The transcript goes to the bucket as a snapshot at every stop, and
 * streams live only while the owner has the session open.
 *
 * In an encrypted factory the words (a title, a tool's description and
 * input, the last message, the owner's reply) are sealed under the
 * factory's key; ids, states, times, tool names and counts stay plain.
 */

/** A Claude Code session's id: a UUID, or any id the engine gives it. */
export const SessionIdSchema = FactoryIdSchema;

export const SESSION_LIMITS = {
  /** Session records kept per factory, newest first; older ones go, snapshot and all. */
  sessions: 100,
  /** A snapshot in the bucket: the session's transcript, gzipped. */
  snapshotBytes: 20 * 1024 * 1024,
  /** A tool's input in an approval, as JSON text. */
  input: 2_000,
  /**
   * The last assistant text of a turn: the coordinator's reply in the
   * factory chat, so a whole answer, not a preview.
   */
  lastMessage: 8_000,
  description: 1_000,
  /** One message from a relay (a batch of live lines): under the platform's 1 MiB. */
  relayMessage: 900 * 1024,
  /** The owner's reply. */
  reply: 20_000,
} as const;

/** How long a relay may be gone before its session counts as lost. */
export const LOST_AFTER_MS = 2 * 60_000;

export type SessionState = "live" | "stopped" | "ended" | "lost";

export interface FactorySession {
  id: string;
  item: string;
  /** The engine's name for what it does: builder, verifier… */
  role: string;
  /** Sealed in an encrypted factory. */
  title: string | null;
  /**
   * live: working on a turn; stopped: a turn ended, it waits for a reply;
   * ended: the process exited; lost: its relay went away without saying so.
   */
  state: SessionState;
  /** Its relay is connected now: the page can stream it and answer it. */
  connected: boolean;
  /** "none": the relay sends no words, no snapshot and no live lines. */
  content: "full" | "none";
  startedAt: string;
  // When this turn began (its user message went in), and when it stopped:
  // null while it runs.
  turnStartedAt: string;
  turnStoppedAt: string | null;
  updatedAt: string;
  /** The last assistant text of the last turn (sealed). */
  lastMessage: string | null;
  /** A tool call waiting for permission. */
  pendingApproval: {
    requestId: string;
    tool: string;
    description: string | null;
    /** The tool's input as JSON text, cut to 2,000 characters (sealed). */
    input: string | null;
    at: string;
  } | null;
  /** The last request settled: by Orca, by the owner here, or expired by a restart. */
  lastApproval: {
    requestId: string;
    tool: string;
    behavior: "allow" | "deny" | "expired";
    by: "orca" | "owner" | null;
    at: string;
  } | null;
  /** The last transcript snapshot in the bucket. */
  snapshot: { at: string; bytes: number; lines: number } | null;
  /** How the process ended. */
  exit: { code: number | null; signal: string | null } | null;
}

/** Where a session's snapshot is kept, under the factory's workspace. */
export const snapshotKey = (factory: string, session: string) =>
  `factories/${factory}/sessions/${session}.jsonl.gz`;

const IsoSchema = z.iso.datetime({ offset: true });

/** The events a relay sends; words sealed in an encrypted factory. */
export const relayEventSchema = (encrypted: boolean) => {
  const text = (max: number) => textSchema(encrypted, max);
  const snapshot = z
    .object({
      at: IsoSchema,
      bytes: z.number().int().min(0).max(SESSION_LIMITS.snapshotBytes),
      lines: z.number().int().min(0),
    })
    .nullable()
    .default(null);
  const session = SessionIdSchema;
  return z.discriminatedUnion("type", [
    z.object({
      type: z.enum(["session.started", "session.resumed"]),
      session,
      item: FactoryIdSchema,
      role: FactoryIdSchema,
      title: text(300).nullable().default(null),
      at: IsoSchema,
      content: z.enum(["full", "none"]).default("full"),
    }),
    z.object({ type: z.literal("session.running"), session }),
    z.object({
      type: z.literal("approval.requested"),
      session,
      requestId: z.string().min(1).max(200),
      tool: z.string().min(1).max(200),
      description: text(SESSION_LIMITS.description).nullable().default(null),
      input: text(SESSION_LIMITS.input).nullable().default(null),
    }),
    z.object({
      type: z.literal("approval.settled"),
      session,
      requestId: z.string().min(1).max(200),
      behavior: z.enum(["allow", "deny"]),
      by: z.enum(["orca", "owner"]),
    }),
    z.object({
      type: z.literal("session.stopped"),
      session,
      subtype: z.string().max(100).nullable().default(null),
      lastMessage: text(SESSION_LIMITS.lastMessage).nullable().default(null),
      snapshot,
    }),
    z.object({
      type: z.literal("session.ended"),
      session,
      code: z.number().int().nullable().default(null),
      signal: z.string().max(30).nullable().default(null),
      snapshot,
    }),
  ]);
};
export type RelayEvent = z.output<ReturnType<typeof relayEventSchema>>;

/** The owner answers a pending permission request. */
export const approvalInputSchema = (encrypted: boolean) =>
  z.object({
    requestId: z.string().min(1).max(200),
    behavior: z.enum(["allow", "deny"]),
    message: textSchema(encrypted, 2_000).nullable().default(null),
  });

/** The owner replies to a stopped session. */
export const replyInputSchema = (encrypted: boolean) =>
  z.object({ text: textSchema(encrypted, SESSION_LIMITS.reply) });

/**
 * What goes over a relay's socket. From the relay: an event, or live lines
 * (spool lines `from`, `from + 1`…). From kim: watch on or off (`from`: the
 * line the owner's snapshot ends at), an answer to a permission request, a
 * reply.
 */
export type FromRelay =
  | { type: "event"; event: Record<string, unknown> }
  | { type: "lines"; from: number; lines: string[] }
  // What the agent is typing (sealed), only while a page watches.
  | { type: "partial"; text: string };
export type ToRelay =
  | { type: "watch"; on: boolean; from?: number }
  | {
      type: "approve";
      requestId: string;
      behavior: "allow" | "deny";
      message: string | null;
    }
  | { type: "reply"; text: string }
  | { type: "replaced"; message: string };

/** What a session page's socket hears: live lines, as the relay sent them. */
export type ToViewer =
  | { type: "lines"; from: number; lines: string[] }
  | { type: "partial"; text: string };
