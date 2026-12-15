import { first, type Sql } from "./sql.js";
import { sha256 } from "./keys.js";

/**
 * Embed links and wake targets.
 *
 * An embed link opens one interview without Google sign-in, for a frame in
 * another app (a Multica issue) where sign-in can't happen. Its token is
 * stored hashed; the Worker sends its requests here with the token in
 * EMBED_HEADER, and the hub checks it against the interview's hash on every
 * one, so revoking it locks the frame out at once.
 *
 * A wake target is told when the user does something on an interview no
 * agent is waiting on: a signed webhook, or a reply under a Multica comment.
 */

/** The header the Worker sets, to the embed token, on an embed's requests. */
export const EMBED_HEADER = "x-kim-embed";

/** A wake target fires at most this often. */
export const WAKE_EVERY_MS = 2 * 60_000;

/** Webhooks and Multica replies give up after this long. */
const WAKE_TIMEOUT_MS = 10_000;

export type WakeKind = "webhook" | "multica";

export interface WebhookConfig {
  url: string;
  secret: string;
}

export interface MulticaConfig {
  /** The issue as given (a key like COS-7, or its UUID) and its UUID. */
  issue: string;
  issueId: string;
  workspaceId: string;
  /** The comment wake replies go under. */
  commentId: string;
}

export interface WakeTarget {
  id: string;
  sessionId: string;
  kind: WakeKind;
  config: WebhookConfig | MulticaConfig;
  lastFiredAt: string | null;
  createdAt: string;
}

/** A Multica connection: its API, a personal access token, a default workspace. */
export interface MulticaAccount {
  serverUrl: string;
  token: string;
  workspaceId: string | null;
}

const now = () => new Date().toISOString();

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const fromBase64url = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (char) =>
    char.charCodeAt(0),
  );

/**
 * 24 random bytes as 32 URL-safe characters: the secret part of a link.
 * It begins and ends with a letter or a digit, and a draw that wouldn't is
 * drawn again. A leading "-" reads as a flag on a command line, and a chat
 * or a terminal that turns the address into a link leaves a trailing "-"
 * or "_" out of it, so the link opens some other address.
 */
export function newLinkToken(): string {
  for (;;) {
    const token = base64url(crypto.getRandomValues(new Uint8Array(24)));
    if (/^[A-Za-z0-9].*[A-Za-z0-9]$/.test(token)) return token;
  }
}

/** An embed link's token, like a browser token. */
export const newEmbedToken = newLinkToken;

export const EMBED_TOKEN = /^[A-Za-z0-9_-]{32}$/;

/** A webhook's signing secret, shown once when the target is made. */
const newSecret = () =>
  `whsec_${base64url(crypto.getRandomValues(new Uint8Array(24)))}`;

/** `sha256=<hex>`: the body's HMAC-SHA256 under the target's secret. */
export async function signature(secret: string, body: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(body),
  );
  return `sha256=${[...new Uint8Array(mac)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
}

/** AES-256-GCM under a key derived from the Worker secret. */
async function secretKey(secret: string) {
  const raw = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`kim-multica:${secret}`),
  );
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

/** `v1.<iv>.<ciphertext>`, base64url. */
export async function sealSecret(secret: string, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await secretKey(secret),
    new TextEncoder().encode(text),
  );
  return `v1.${base64url(iv)}.${base64url(new Uint8Array(data))}`;
}

export async function openSecret(secret: string, sealed: string) {
  const [version, iv, data] = sealed.split(".");
  if (version !== "v1" || !iv || !data)
    throw new Error("Unreadable Multica token");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64url(iv) },
    await secretKey(secret),
    fromBase64url(data),
  );
  return new TextDecoder().decode(plain);
}

/** An http(s) URL, or an error saying what was wrong. */
export function httpUrl(value: unknown, what: string): string {
  let url: URL;
  try {
    url = new URL(String(value ?? "").trim());
  } catch {
    throw new Error(`${what} must be a URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error(`${what} must be an http(s) URL`);
  return url.toString().replace(/\/$/, "");
}

/**
 * The hub's tables for embed links, wake targets and the Multica
 * connection. Only hashes of embed tokens are kept; the Multica token is
 * kept sealed under a Worker secret the hub is given.
 */
export function embedStore(sql: Sql) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS embeds (
      session_id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS wake_targets (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, kind TEXT NOT NULL,
      config TEXT NOT NULL, last_fired_at TEXT, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS wake_targets_session ON wake_targets(session_id);
    CREATE TABLE IF NOT EXISTS multica_account (
      id INTEGER PRIMARY KEY CHECK (id = 1), server_url TEXT NOT NULL,
      token TEXT NOT NULL, workspace_id TEXT, updated_at TEXT NOT NULL
    );
  `);

  const target = (row: Record<string, unknown>): WakeTarget => ({
    id: String(row.id),
    sessionId: String(row.session_id),
    kind: row.kind as WakeKind,
    config: JSON.parse(String(row.config)) as WakeTarget["config"],
    lastFiredAt: row.last_fired_at === null ? null : String(row.last_fired_at),
    createdAt: String(row.created_at),
  });

  return {
    /** A new embed link for the interview; any old one stops working. */
    async mint(sessionId: string) {
      const token = newEmbedToken();
      const hash = await sha256(token);
      const old = this.hashOf(sessionId);
      sql.all(
        `INSERT INTO embeds (session_id,hash,created_at) VALUES (?,?,?)
        ON CONFLICT(session_id) DO UPDATE SET hash=excluded.hash, created_at=excluded.created_at`,
        sessionId,
        hash,
        now(),
      );
      return { token, hash, replaced: old };
    },
    hashOf(sessionId: string): string | null {
      const row = first(
        sql,
        "SELECT hash FROM embeds WHERE session_id=?",
        sessionId,
      );
      return row ? String(row.hash) : null;
    },
    status(sessionId: string) {
      const row = first(
        sql,
        "SELECT created_at FROM embeds WHERE session_id=?",
        sessionId,
      );
      return row
        ? { embedded: true, createdAt: String(row.created_at) }
        : { embedded: false, createdAt: null };
    },
    /** Removes the link; returns its hash, for the Worker's directory. */
    revoke(sessionId: string): string | null {
      const hash = this.hashOf(sessionId);
      if (hash) sql.all("DELETE FROM embeds WHERE session_id=?", sessionId);
      return hash;
    },
    /** Whether this embed token opens the interview with this session id. */
    async opens(sessionId: string, token: string) {
      const hash = this.hashOf(sessionId);
      return Boolean(hash) && hash === (await sha256(token));
    },

    addWebhook(sessionId: string, url: string) {
      const config: WebhookConfig = {
        url: httpUrl(url, "The webhook"),
        secret: newSecret(),
      };
      return this.addTarget(sessionId, "webhook", config);
    },
    addTarget(sessionId: string, kind: WakeKind, config: WakeTarget["config"]) {
      const id = crypto.randomUUID();
      if (
        Number(
          first(
            sql,
            "SELECT COUNT(*) n FROM wake_targets WHERE session_id=?",
            sessionId,
          )?.n ?? 0,
        ) >= MAX_TARGETS
      )
        throw new Error(
          `An interview has at most ${MAX_TARGETS} wake targets; remove one first`,
        );
      sql.all(
        "INSERT INTO wake_targets (id,session_id,kind,config,created_at) VALUES (?,?,?,?,?)",
        id,
        sessionId,
        kind,
        JSON.stringify(config),
        now(),
      );
      return target(first(sql, "SELECT * FROM wake_targets WHERE id=?", id)!);
    },
    targets(sessionId: string): WakeTarget[] {
      return sql
        .all(
          "SELECT * FROM wake_targets WHERE session_id=? ORDER BY created_at, rowid",
          sessionId,
        )
        .map(target);
    },
    removeTarget(sessionId: string, id: string): boolean {
      const found = first(
        sql,
        "SELECT 1 FROM wake_targets WHERE id=? AND session_id=?",
        id,
        sessionId,
      );
      if (found)
        sql.all(
          "DELETE FROM wake_targets WHERE id=? AND session_id=?",
          id,
          sessionId,
        );
      return Boolean(found);
    },
    /**
     * The targets due to fire now, marked fired: each at most every
     * WAKE_EVERY_MS, whatever came of the last one.
     */
    takeDue(sessionId: string, at = Date.now()): WakeTarget[] {
      const due = this.targets(sessionId).filter(
        (item) =>
          item.lastFiredAt === null ||
          at - Date.parse(item.lastFiredAt) >= WAKE_EVERY_MS,
      );
      const stamp = new Date(at).toISOString();
      for (const item of due)
        sql.all(
          "UPDATE wake_targets SET last_fired_at=? WHERE id=?",
          stamp,
          item.id,
        );
      return due;
    },
    /** A deleted interview leaves nothing behind. */
    forget(sessionId: string) {
      sql.all("DELETE FROM embeds WHERE session_id=?", sessionId);
      sql.all("DELETE FROM wake_targets WHERE session_id=?", sessionId);
    },

    async setMultica(secret: string, account: MulticaAccount) {
      sql.all(
        `INSERT INTO multica_account (id,server_url,token,workspace_id,updated_at) VALUES (1,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET server_url=excluded.server_url, token=excluded.token,
          workspace_id=excluded.workspace_id, updated_at=excluded.updated_at`,
        account.serverUrl,
        await sealSecret(secret, account.token),
        account.workspaceId,
        now(),
      );
    },
    /** What the settings show: never the token, only its last characters. */
    multicaSummary(): {
      serverUrl: string;
      updatedAt: string;
    } | null {
      const row = first(sql, "SELECT * FROM multica_account WHERE id=1");
      return row
        ? {
            serverUrl: String(row.server_url),
            updatedAt: String(row.updated_at),
          }
        : null;
    },
    async multica(secret: string): Promise<MulticaAccount | null> {
      const row = first(sql, "SELECT * FROM multica_account WHERE id=1");
      if (!row) return null;
      return {
        serverUrl: String(row.server_url),
        token: await openSecret(secret, String(row.token)),
        workspaceId:
          row.workspace_id === null ? null : String(row.workspace_id),
      };
    },
    clearMultica() {
      sql.all("DELETE FROM multica_account");
    },
  };
}

export type EmbedStore = ReturnType<typeof embedStore>;

/** Enough for a webhook and a Multica issue or two per interview. */
const MAX_TARGETS = 5;

/** Multica's REST API, as its CLI calls it: a bearer token and the workspace in a header. */
export function multicaApi(account: MulticaAccount, fetcher: typeof fetch) {
  const call = async (
    workspaceId: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> => {
    const response = await fetcher(`${account.serverUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${account.token}`,
        "x-workspace-id": workspaceId,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(WAKE_TIMEOUT_MS),
    });
    if (!response.ok) {
      const detail = (await response.json().catch(() => ({}))) as {
        error?: unknown;
      };
      throw new Error(
        `Multica said ${response.status}${typeof detail.error === "string" ? `: ${detail.error}` : ""}`,
      );
    }
    return (await response.json()) as Record<string, unknown>;
  };
  return {
    /** The workspace, which says the token and URL work. */
    workspace: (workspaceId: string) =>
      call(
        workspaceId,
        "GET",
        `/api/workspaces/${encodeURIComponent(workspaceId)}`,
      ),
    /** An issue by its key (COS-7) or UUID. */
    issue: (workspaceId: string, issue: string) =>
      call(workspaceId, "GET", `/api/issues/${encodeURIComponent(issue)}`),
    /** A comment as the token's owner; under `parentId` when given. */
    comment: async (
      workspaceId: string,
      issueId: string,
      content: string,
      parentId?: string,
    ) =>
      String(
        (
          await call(
            workspaceId,
            "POST",
            `/api/issues/${encodeURIComponent(issueId)}/comments`,
            { content, ...(parentId ? { parent_id: parentId } : {}) },
          )
        ).id,
      ),
  };
}

/** What a wake says happened. */
export interface Activity {
  sessionId: string;
  url: string;
  kind: "answer" | "message";
  /** Answers the agent hasn't been given yet. */
  answers: number;
}

/** The reply under the embed comment that wakes the issue's agent. */
export const wakeText = (activity: Activity) =>
  activity.kind === "message" && activity.answers === 0
    ? "Message in kim"
    : `Answering in kim (${activity.answers} new answer${activity.answers === 1 ? "" : "s"})`;

/** Fires one target. Failures are swallowed: waking is best effort. */
export async function fireTarget(
  target: WakeTarget,
  activity: Activity,
  options: {
    fetch: typeof fetch;
    multica: () => Promise<MulticaAccount | null>;
  },
): Promise<void> {
  try {
    if (target.kind === "webhook") {
      const config = target.config as WebhookConfig;
      const body = JSON.stringify({
        interviewId: activity.sessionId,
        url: activity.url,
        activity: activity.kind,
        answers: activity.answers,
        at: now(),
      });
      await options.fetch(config.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-kim-signature": await signature(config.secret, body),
        },
        body,
        signal: AbortSignal.timeout(WAKE_TIMEOUT_MS),
      });
      return;
    }
    const config = target.config as MulticaConfig;
    const account = await options.multica();
    if (!account) return;
    await multicaApi(account, options.fetch).comment(
      config.workspaceId,
      config.issueId,
      wakeText(activity),
      config.commentId,
    );
  } catch {
    // The user can wake it again: typing in the chat fires the targets anew.
  }
}

/** Embed comment: a line with the link, then the frame as an `html` block. */
export const embedComment = (title: string, url: string) =>
  [
    `Interview: ${title}. Answer here, or open it: ${url}`,
    "",
    "```html",
    // At least 720px inline, and the whole frame when Multica enlarges the
    // block. No margin and a block frame, so the height Multica measures is
    // exactly the frame's and its 100vh settles instead of growing.
    "<style>html,body{margin:0}</style>",
    `<iframe src="${url}" style="display:block;width:100%;height:max(720px,100vh);border:0;border-radius:8px"></iframe>`,
    "```",
  ].join("\n");
