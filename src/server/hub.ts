import { Hono, type Context } from "hono";
import { composeParts } from "../shared/answers.js";
import { artifactValues, isBound } from "../shared/bindings.js";
import { fingerprint } from "../shared/crypto.js";
import { answerExtras } from "../shared/questions.js";
import type {
  ArtifactView,
  ChatMessageView,
  DraftView,
  InterviewEvent,
  PinView,
  QuestionView,
  SessionView,
} from "../shared/schema.js";
import {
  AccountKeyInputSchema,
  agentConnected,
  literalLineBreaks,
} from "../shared/schema.js";
import { frameSize } from "../shared/workspace.js";
import {
  ARTIFACT_VIEW_HEADERS,
  opensAsPage,
  renderArtifact,
} from "./artifactView.js";
import {
  EMBED_HEADER,
  embedComment,
  embedStore,
  fireTarget,
  httpUrl,
  multicaApi,
  type Activity,
  type WakeTarget,
} from "./embeds.js";
import { FactoryStore } from "./factories.js";
import {
  factoryRoutes,
  FACTORY_WATCH,
  type BlobStore,
} from "./factoryRoutes.js";
import { agentKeys, VIA_KEY_HEADER } from "./keys.js";
import {
  ASSIGN_ROUTE,
  assignRefusal,
  FREE_LIVE_LIMIT,
  liveRefusal,
  PLAN_HEADER,
  TAKE_ROUTE,
  WATCH_ROUTE,
  type LiveInterview,
} from "./plans.js";
import type { Sql } from "./sql.js";
import {
  hasInboxNews,
  LIMIT_REACHED,
  type InboxChanges,
  type InterviewStore,
} from "./store.js";

/**
 * The header the Worker sets, to the signed-in email, on a request from an
 * interview's assignee rather than the workspace's owner. Like the agent key
 * header, it is stripped from what clients send.
 */
export const RESPONDENT_HEADER = "x-kim-respondent";
/** Who is assigning an interview, by name, as the assignee will see it. */
export const ASSIGNED_BY_HEADER = "x-kim-assigned-by";
/**
 * The signed-in email whose agent made an inbox request (`kim inbox`,
 * `kim draft`) for the assignee: them, or an account linked to theirs.
 * The Worker sets it with the respondent header; inbox routes need both.
 */
export const DRAFTER_HEADER = "x-kim-drafter";

/** Where browser state updates go: hibernating WebSockets in production. */
export interface BrowserSockets {
  send(sessionId: string, data: string): void;
  /** The assignee's pages, which see less of the workspace than the owner's. */
  sendRespondent?(sessionId: string, data: string): void;
  /** Unassigning shuts the old assignee's pages out at once. */
  closeRespondents?(sessionId: string): void;
  /** Every open page, whichever interview it shows. */
  sendAll(data: string): void;
  /** A deleted interview ends its pages' sockets, the assignee's too. */
  closeSession?(sessionId: string): void;
  /** A revoked or replaced embed link ends the frames open on it. */
  closeEmbeds?(sessionId: string): void;
}

/**
 * What an agent's socket is waiting for. It is kept with the socket, not in
 * memory, so a hibernated Durable Object picks up where it left off.
 */
export interface AgentWatch {
  sessionId: string;
  /**
   * wait: one batch; attach: every event; next: the next event; factory:
   * an engine's `kim factory wait` (sessionId is `factory:<id>`).
   */
  mode: "wait" | "attach" | "next" | "factory";
  /** wait: how long the user pauses before the batch goes. */
  idle: number;
  /** When a wait or next gives up, in ms since the epoch. */
  deadline: number;
}

export interface AgentSocket {
  readonly watch: AgentWatch;
  send(data: string): void;
  close(code: number, reason: string): void;
}

/** Agents' WebSockets: hibernating in production, woken by an alarm. */
export interface AgentSockets {
  /** Accepts the upgrade; the response completes it. */
  accept(watch: AgentWatch): { socket: AgentSocket; response: Response };
  /** Open sockets, for one interview or every one. */
  list(sessionId?: string): AgentSocket[];
  /** Calls `wake` at this time, or never; the hub has one alarm. */
  wakeAt(time: number | null): void;
}

/** Close codes an agent socket ends with, beyond 1000 for done. */
export const AGENT_CLOSE = {
  replaced: 4409,
  deleted: 4404,
} as const;

/** Sends a data-less Web Push; resolves to the push service's HTTP status. */
export type PushSender = (endpoint: string) => Promise<number>;

export interface HubOptions {
  store: InterviewStore;
  /** The store's database, for the agent keys table. */
  sql: Sql;
  /** The public origin, used in session URLs. */
  baseUrl: string;
  sockets: BrowserSockets;
  /** Agents waiting over WebSockets; without it no agent can wait. */
  agentSockets?: AgentSockets | undefined;
  /** Web Push to the user's devices; absent when no VAPID key is configured. */
  push?: { publicKey: string; send: PushSender } | undefined;
  /**
   * Pushes the devices of the accounts linked to this one, past those in
   * `skip` (this hub's own): one person's phone hears about their linked
   * accounts' interviews and factories too. Links are read at send time.
   */
  pushLinked?: ((skip: string[]) => Promise<void>) | undefined;
  /** This user's agents waiting in `kim inbox wait`, on interviews sent to them. */
  inboxSockets?: InboxSockets | undefined;
  /**
   * Tells the assignee's agents (their hub and their linked accounts') that
   * an interview sent to them changed; they come and take the changes.
   */
  pingInbox?: ((assignee: string, token: string) => void) | undefined;
  /** Wake targets: what they send with, and the Multica connection's key. */
  wake?: WakeOptions | undefined;
  /**
   * The Multica connection of the logins linked to this one. Linked logins
   * are one account, so they share one connection, whichever saved it.
   */
  linkedMultica?: LinkedMultica | undefined;
  /** Where factories' files go: an R2 bucket; without it they can't be uploaded. */
  blobs?: BlobStore | undefined;
  /** Factory sessions' relays and pages; without them sessions only report over HTTP. */
  sessionSockets?: SessionSockets | undefined;
}

/**
 * A factory's session sockets: each relay's (`kim factory relay`), and the
 * session pages open on it. Hibernating in production, so an idle relay
 * costs nothing; tagged by factory and session.
 */
export interface SessionSockets {
  /** Accepts a relay's upgrade; the response completes it. */
  acceptRelay(factory: string, session: string): Response;
  relayOpen(factory: string, session: string): boolean;
  /** Sends to the session's relay; false when none is connected. */
  sendRelay(factory: string, session: string, data: string): boolean;
  /** Ends the session's relays (a newer one took over), after `data`. */
  closeRelays(
    factory: string,
    session: string,
    data: string,
    code: number,
  ): void;
  /** Session pages open now. */
  viewers(factory: string, session: string): number;
  sendViewers(factory: string, session: string, data: string): void;
  /** A deleted factory ends its relays' and pages' sockets. */
  closeFactory(factory: string): void;
}

export interface LinkedMultica {
  /** The first linked login's connection, opened; null when none has one. */
  find(): Promise<SharedMultica | null>;
  /** Forgets the connection in every linked login. */
  clear(): Promise<void>;
}

/** A Multica connection as one login's hub hands it to a linked one. */
export interface SharedMultica {
  serverUrl: string;
  token: string;
  updatedAt: string;
}

export interface WakeOptions {
  /**
   * The Worker secret the Multica token is sealed under; without it the
   * Multica connection is unavailable.
   */
  secretKey?: string | undefined;
  /** Outgoing requests: webhooks and Multica's API. */
  fetch?: typeof fetch | undefined;
  /** Keeps the object running until a wake has gone out. */
  waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
}

/** Hibernating sockets for `kim inbox wait`; each hears which interview changed. */
export interface InboxSockets {
  accept(): Response;
  send(data: string): void;
}

/**
 * The newest watcher wins. A client that died without the server noticing
 * (a killed CLI whose disconnect never reached the Durable Object) would
 * otherwise hold the lease until its request timed out.
 */
const REPLACED = "Replaced by a newer watcher on this interview";
/** The long-poll routes older CLIs waited on, before sockets. */
const RETIRED_ROUTE = /^\/api\/sessions\/[^/]+\/(attach|wait|events\/next)$/;
/** What any of them answers, with 410 Gone. */
export const RETIRED_MESSAGE =
  "This version of kim is too old for Keep it moving: run `kim update`, then try again";
/** An agent socket's last message when its interview is gone. */
const DELETED = { type: "deleted", message: "Session not found" };

/** The interview API: agent routes under /api/sessions, browser routes under /api/browser/:token. */
export function createHub(options: HubOptions) {
  const { store, baseUrl, sockets, agentSockets } = options;
  const embeds = embedStore(options.sql);
  const secretKey = options.wake?.secretKey || null;
  const outgoing: typeof fetch = (input, init) =>
    (options.wake?.fetch ?? fetch)(input, init);
  /** This login's own Multica connection, opened with the Worker secret. */
  const ownMultica = () =>
    secretKey ? embeds.multica(secretKey) : Promise.resolve(null);
  /** The account's connection: this login's, else a linked login's. */
  const multicaAccount = async () =>
    (await ownMultica()) ??
    (await options.linkedMultica
      ?.find()
      .then((found) => (found ? { ...found, workspaceId: null } : null))
      .catch(() => null)) ??
    null;
  const factories = new FactoryStore(options.sql, store);
  // `kim wait` runs once per batch, so an agent counts as watching for a
  // moment after its wait ends; the chat says whether anyone will read.
  const watchedUntil = new Map<string, number>();
  // When each interview's last wait ended: an agent between waits is busy
  // with the last batch, not gone, so a wake holds off for a while.
  const lastWatched = new Map<string, number>();
  const watching = (id: string) =>
    Boolean(agentSockets?.list(id).length) ||
    (watchedUntil.get(id) ?? 0) > Date.now();
  /**
   * The other active interviews an agent is waiting on, counting the grace
   * between chained waits and a hook that asked lately while questions are
   * open; none when this interview is already live, since a new watcher
   * there only takes its place.
   */
  const liveBesides = (id: string): LiveInterview[] => {
    const now = Date.now();
    const live = new Set([
      ...(agentSockets?.list() ?? [])
        .filter((socket) => socket.watch.mode !== "factory")
        .map((socket) => socket.watch.sessionId),
      ...[...watchedUntil]
        .filter(([, until]) => until > now)
        .map(([sessionId]) => sessionId),
      ...store.hookedSessions(new Date(now - HOOK_LIVE_MS).toISOString()),
    ]);
    if (live.has(id)) return [];
    return [...live].flatMap((sessionId) => {
      try {
        const { title, url, status } = store.getSession(sessionId, baseUrl);
        return status === "active" ? [{ id: sessionId, title, url }] : [];
      } catch {
        return [];
      }
    });
  };
  /**
   * The user did something and no agent is waiting on the interview: tell
   * its wake targets, each at most every two minutes, so the agent comes
   * back. Nothing goes out while an agent is connected.
   */
  const wakeTargets = (event: InterviewEvent) => {
    const id = event.sessionId;
    if (watching(id) || !store.hasSession(id)) return;
    const session = store.getSession(id, baseUrl);
    if (session.status !== "active") return;
    // Just after a wait the agent is usually working on that batch and will
    // wait again. Look again once that has had time, and wake only if
    // nobody came back for what's still undelivered.
    const since = Date.now() - (lastWatched.get(id) ?? 0);
    if (since < AGENT_BUSY_MS) {
      const recheck = new Promise<void>((resolve) =>
        setTimeout(
          () => {
            try {
              if (
                !watching(id) &&
                store.hasSession(id) &&
                store.undeliveredEvents(id).some((e) => USER_EVENTS.has(e.type))
              )
                wakeTargets(event);
            } finally {
              resolve();
            }
          },
          AGENT_BUSY_MS - since + 100,
        ),
      );
      options.wake?.waitUntil?.(recheck);
      return;
    }
    const due = embeds.takeDue(id);
    if (!due.length) return;
    const activity: Activity = {
      sessionId: id,
      url: session.url,
      kind: event.type === "chat.message" ? "message" : "answer",
      answers: store
        .undeliveredEvents(id)
        .filter((item) => item.type.startsWith("answer.")).length,
    };
    const sending = Promise.all(
      due.map((target) =>
        fireTarget(target, activity, {
          fetch: outgoing,
          multica: multicaAccount,
        }),
      ),
    );
    options.wake?.waitUntil?.(sending);
  };
  /** A newer watcher takes over: whatever held the interview ends. */
  const replaceWatchers = (id: string) => {
    for (const socket of agentSockets?.list(id) ?? [])
      endSocket(
        socket,
        { type: "replaced", message: REPLACED },
        AGENT_CLOSE.replaced,
      );
  };
  /** Watching ends after a grace period, unless another watcher starts. */
  const unwatched = (id: string) => {
    lastWatched.set(id, Date.now());
    watchedUntil.set(id, Date.now() + WATCH_GRACE_MS);
    setTimeout(() => {
      if (!watching(id)) broadcast(id);
    }, WATCH_GRACE_MS + 50);
  };

  const endSocket = (socket: AgentSocket, last: unknown, code = 1000) => {
    try {
      socket.send(JSON.stringify(last));
      socket.close(code, code === 1000 ? "Done" : String(code));
    } catch {
      /* already closing */
    }
  };
  /** Sends a waiting socket its batch, marking it delivered, and ends it. */
  const sendBatch = (socket: AgentSocket) => {
    const id = socket.watch.sessionId;
    const events = store.undeliveredEvents(id);
    if (events.length) store.markDelivered(id, events.at(-1)!.id);
    endSocket(socket, {
      type: "batch",
      batch: batchSummary(store.getSession(id, ""), events),
    });
    later(() => broadcast(id));
  };
  const sendNext = (socket: AgentSocket, events: InterviewEvent[]) => {
    const id = socket.watch.sessionId;
    if (events.length) store.markDelivered(id, events.at(-1)!.id);
    endSocket(socket, {
      type: "next",
      result: { session: forAgent(store.getSession(id, baseUrl)), events },
    });
    later(() => broadcast(id));
  };
  /**
   * Settles a socket against the store and the clock: a due batch or
   * timeout goes now. Returns when it next needs a look, or null.
   */
  const review = (socket: AgentSocket, now: number): number | null => {
    const { sessionId: id, mode, idle, deadline } = socket.watch;
    if (mode === "factory") return factoryHub.review(socket, now);
    // Its interview went while it waited, and a timer found it first.
    if (!store.hasSession(id)) {
      endSocket(socket, DELETED, AGENT_CLOSE.deleted);
      return null;
    }
    if (mode === "attach") return null;
    if (mode === "next") {
      if (now < deadline) return deadline;
      sendNext(socket, []);
      return null;
    }
    const events = store.undeliveredEvents(id);
    const due = batchDue(events, unanswered(store, id), idle);
    // Stopped while it waited: nothing more is coming, so it ends now.
    const stopped = events.some((event) => event.type === "session.stopped");
    if ((due !== null && due <= now) || deadline <= now || stopped) {
      sendBatch(socket);
      return null;
    }
    return due === null ? deadline : Math.min(due, deadline);
  };
  /** Looks at every agent socket and sets the alarm for the next look. */
  const wake = () => {
    if (!agentSockets) return;
    const now = Date.now();
    let next: number | null = null;
    for (const socket of agentSockets.list()) {
      const at = review(socket, now);
      if (at !== null && (next === null || at < next)) next = at;
    }
    agentSockets.wakeAt(next);
  };
  const deliverToSockets = (event: InterviewEvent) => {
    if (!agentSockets) return;
    const open = agentSockets.list(event.sessionId);
    if (!open.length) return;
    // A socket opened since the event began has it already.
    const pending = store
      .undeliveredEvents(event.sessionId)
      .some((known) => known.id === event.id);
    if (pending)
      for (const socket of open)
        if (socket.watch.mode === "attach") {
          socket.send(JSON.stringify({ type: "event", event }));
          store.markDelivered(event.sessionId, event.id);
        } else if (socket.watch.mode === "next") sendNext(socket, [event]);
    // A wait's batch may be due sooner now.
    wake();
  };
  /** An agent's socket, already checked by the Worker and the key rules. */
  const openAgentSocket = (watch: AgentWatch): Response => {
    const id = watch.sessionId;
    replaceWatchers(id);
    const { socket, response } = agentSockets!.accept(watch);
    if (watch.mode === "attach") {
      const pending = store.undeliveredEvents(id);
      socket.send(
        JSON.stringify({
          type: "snapshot",
          session: forAgent(store.getSession(id, baseUrl)),
          events: pending,
        }),
      );
      if (pending.length) store.markDelivered(id, pending.at(-1)!.id);
    }
    if (watch.mode === "next") {
      const pending = store.undeliveredEvents(id);
      if (pending.length) sendNext(socket, pending);
    }
    wake();
    later(() => broadcast(id));
    return response;
  };
  /** The host saw an agent socket close. */
  const agentSocketClosed = (sessionId: string) => {
    if (!sessionId.startsWith(FACTORY_WATCH)) unwatched(sessionId);
    wake();
  };
  const app = new Hono();

  app.onError((error, c) => {
    const message = error instanceof Error ? error.message : String(error);
    const status = /not found/i.test(message)
      ? 404
      : /can't manage keys/i.test(message) || message.startsWith(LIMIT_REACHED)
        ? 403
        : /stopped|replaced by a newer watcher|no longer waiting|not connected/i.test(
              message,
            )
          ? 409
          : 400;
    return c.json({ error: message }, status);
  });

  const browserView = (sessionId: string): SessionView => ({
    ...forBrowser(store.getSession(sessionId, baseUrl)),
    agentWatching: watching(sessionId),
    agentSeenAt: store.hookSeenAt(sessionId),
  });
  /** The assignee's page: the interview, and their agent's drafts. */
  const respondentView = (sessionId: string): SessionView => ({
    ...forRespondent(browserView(sessionId)),
    drafts: store.drafts(sessionId),
  });
  const stateMessage = (sessionId: string, respondent = false) =>
    JSON.stringify({
      type: "state",
      session: respondent ? respondentView(sessionId) : browserView(sessionId),
    });
  /** A draft changed: only the assignee's pages show drafts. */
  const draftsChanged = (sessionId: string) =>
    later(() =>
      sockets.sendRespondent?.(sessionId, stateMessage(sessionId, true)),
    );
  const broadcast = (sessionId: string) => {
    let body;
    try {
      body = stateMessage(sessionId);
    } catch {
      return;
    }
    sockets.send(sessionId, body);
    if (sockets.sendRespondent && store.getSession(sessionId, "").assignee)
      sockets.sendRespondent(sessionId, stateMessage(sessionId, true));
  };
  /** Whether this email may use the interview with this token as its assignee. */
  const respondentMayUse = (token: string, email: string) =>
    Boolean(email) && store.assigneeForToken(token) === email.toLowerCase();
  const later = (fn: () => void) => setTimeout(fn, 0);
  // Pages refetch the interview list when told, so the home page and the
  // switcher's "waiting on you" dot stay current; a burst sends one ping.
  let overviewPing: ReturnType<typeof setTimeout> | null = null;
  const pingOverview = () => {
    overviewPing ??= setTimeout(() => {
      overviewPing = null;
      sockets.sendAll(JSON.stringify({ type: "overview" }));
    }, OVERVIEW_PING_MS);
  };
  // An interview that had nothing open and gains questions now waits on the
  // user: notify their devices once per burst of added questions.
  const added = new Map<string, number>();
  /** Pushes this workspace's devices but those in `skip`; returns those pushed. */
  const pushOwn = async (skip: ReadonlySet<string> = new Set()) => {
    if (!options.push) return [];
    const endpoints = store
      .pushSubscriptions()
      .filter((endpoint) => !skip.has(endpoint));
    await Promise.all(
      endpoints.map(async (endpoint) => {
        const status = await options.push!.send(endpoint).catch(() => 0);
        // Gone: the device unsubscribed or the app was uninstalled.
        if (status === 404 || status === 410)
          store.removePushSubscription(endpoint);
      }),
    );
    return endpoints;
  };
  // This workspace's devices, then its linked accounts' (each device once).
  const notify = async () => {
    if (!options.push) return;
    const pushed = await pushOwn();
    await options.pushLinked?.(pushed).catch(() => undefined);
  };
  // The agent's chat replies notify too, once per burst.
  const replied = new Set<string>();
  const answeredBy = new Set<string>();
  const checkWaiting = (sessionId: string) => {
    const count = added.get(sessionId) ?? 0;
    added.delete(sessionId);
    const open = store.openQuestions(sessionId);
    if (open > 0 && open - count <= 0) void notify();
  };
  store.subscribe((event) => {
    if (event.type === "question.added") {
      if (!added.has(event.sessionId))
        setTimeout(() => checkWaiting(event.sessionId), PUSH_SETTLE_MS);
      added.set(event.sessionId, (added.get(event.sessionId) ?? 0) + 1);
    }
    // An assignee's answers come back to the owner: one push per burst.
    if (
      event.type.startsWith("answer.") &&
      event.payload.by &&
      !answeredBy.has(event.sessionId)
    ) {
      answeredBy.add(event.sessionId);
      setTimeout(() => {
        answeredBy.delete(event.sessionId);
        void notify();
      }, PUSH_SETTLE_MS);
    }
    if (event.type === "chat.reply" && !replied.has(event.sessionId)) {
      replied.add(event.sessionId);
      setTimeout(() => {
        replied.delete(event.sessionId);
        void notify();
      }, PUSH_SETTLE_MS);
    }
    // Something for the assignee's agent: tell it to come and look.
    if (
      options.pingInbox &&
      INBOX_EVENTS.has(event.type) &&
      (event.type !== "stage.changed" || event.payload.source === "agent")
    ) {
      const assigned = store.assignment(event.sessionId);
      if (assigned) options.pingInbox(assigned.assignee, assigned.token);
    }
    later(() => {
      if (USER_EVENTS.has(event.type)) wakeTargets(event);
      deliverToSockets(event);
      broadcast(event.sessionId);
      if (OVERVIEW_EVENTS.test(event.type)) pingOverview();
    });
  });

  const body = async (c: Context): Promise<Record<string, unknown>> =>
    ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const tokenSession = (token: string) => {
    const id = store.sessionIdForToken(token);
    if (!id) throw new Error("Session not found");
    return id;
  };
  /** Assigns or clears; the Worker updates its share directory from the reply. */
  const assign = (c: Context, id: string, input: Record<string, unknown>) => {
    const by = c.req.header(ASSIGNED_BY_HEADER);
    const { assignee, previous } = store.assignSession(
      id,
      input.email ? String(input.email) : null,
      by ? decodeURIComponent(by) : null,
    );
    // The assignee's keys, wrapped by the owner's client, which can.
    if (assignee && Array.isArray(input.grants) && input.grants.length)
      store.addGrants(
        id,
        input.grants.map((grant: unknown) => ({
          ...(grant as object),
          role: "assignee",
        })),
      );
    if (previous && previous !== assignee) sockets.closeRespondents?.(id);
    const session = store.getSession(id, baseUrl);
    return {
      id,
      token: session.token,
      title: session.title,
      url: session.url,
      assignee,
      previous,
      assignedBy: session.assignedBy,
    };
  };
  /** The assignee's email when an assignee made this request. */
  const respondentOf = (c: Context) => c.req.header(RESPONDENT_HEADER) ?? null;

  app.get("/health", (c) => c.json({ ok: true }));

  // An older CLI's long-polls held a request open, which kept the Durable
  // Object awake. They're gone, whoever asks: the CLI must update.
  app.use("*", async (c, next) => {
    if (RETIRED_ROUTE.test(c.req.path))
      return c.json({ error: RETIRED_MESSAGE, code: "cli_outdated" }, 410);
    await next();
  });

  // An assignee reaches one interview, by its token, and nothing else in
  // the workspace: not the list, keys or devices.
  app.use("*", async (c, next) => {
    const respondent = c.req.header(RESPONDENT_HEADER);
    if (respondent === undefined) return next();
    const token = respondentToken(c.req.method, c.req.path);
    if (!token || !respondentMayUse(token, respondent))
      return c.json({ error: "Not shared with you" }, 403);
    await next();
  });

  // An embed link reaches one interview's page routes, by the token the
  // Worker found it under, and only while the link is still the one the
  // interview has: revoking it locks the frame out at once.
  app.use("*", async (c, next) => {
    const embed = c.req.header(EMBED_HEADER);
    if (embed === undefined) return next();
    const token = embedRouteToken(c.req.method, c.req.path);
    const id = token ? store.sessionIdForToken(token) : null;
    if (!id || !(await embeds.opens(id, embed)))
      return c.json({ error: "This embed link no longer works" }, 403);
    await next();
  });

  // Browser routes ride on the session cookie, so refuse writes another site
  // could forge with it. Agent routes use bearer tokens and need no check.
  // An embed's link is its credential, checked above, with no cookie to
  // forge with, and its page may be another site's sandboxed frame.
  app.use("/api/browser/*", async (c, next) => {
    if (
      c.req.method !== "GET" &&
      c.req.header(EMBED_HEADER) === undefined &&
      !sameSite(c.req.raw)
    )
      return c.json({ error: "Cross-site request refused" }, 403);
    await next();
  });

  // The assignee's agent, through the Worker, which names both the
  // assignee and whose agent it is. Nothing else reaches these routes.
  app.use("/api/inbox/*", async (c, next) => {
    if (
      c.req.header(RESPONDENT_HEADER) === undefined ||
      !c.req.header(DRAFTER_HEADER)
    )
      return c.json({ error: "Not shared with you" }, 403);
    await next();
  });

  // An agent key lives in a cloud environment others may read, so it can
  // work on interviews but not answer, delete, or manage keys.
  app.use("/api/sessions/*", async (c, next) => {
    if (c.req.header(VIA_KEY_HEADER) && !keyMayCall(c.req.method, c.req.path))
      return c.json(
        { error: "Agent keys can't do this; use a signed-in CLI" },
        403,
      );
    await next();
  });

  // The Free plan: a few interviews with an agent waiting at once, and no
  // assigning. A watcher already waiting is never ended, and taking an
  // assignment back is always allowed.
  app.use("*", async (c, next) => {
    if (c.req.header(PLAN_HEADER) !== "free") return next();
    const watch =
      (c.req.method === "GET" && WATCH_ROUTE.exec(c.req.path)) ||
      (c.req.method === "POST" && TAKE_ROUTE.exec(c.req.path));
    if (watch) {
      const live = liveBesides(watch[1]!);
      if (live.length >= FREE_LIVE_LIMIT)
        return c.json(liveRefusal(baseUrl, live), 402);
    }
    if (c.req.method === "POST" && ASSIGN_ROUTE.test(c.req.path)) {
      const input = (await c.req.raw
        .clone()
        .json()
        .catch(() => ({}))) as { email?: unknown } | null;
      if (input?.email) return c.json(assignRefusal(baseUrl), 402);
    }
    await next();
  });

  // Agent keys, mounted before the :id routes.
  const keys = agentKeys(options.sql);
  app.route("/internal", keys.internalRoutes);
  /** This account's public key, as the key directory would list it. */
  const ownPublicKeys = () => {
    const key = store.accountKey();
    return {
      keys: key ? [{ fp: key.fingerprint, publicKey: key.publicKey }] : [],
    };
  };
  /** The grants to one key for these key ids (`?kid=…&fp=…`): interviews' and factories'. */
  const grantsByKid = (c: Context) => {
    const fp = c.req.query("fp") ?? "";
    const kids = c.req.queries("kid") ?? [];
    const wanted = kids.length ? kids.slice(0, 200) : null;
    return {
      grants: [
        ...store
          .grantsTo(fp, wanted)
          .map(({ kid, wrapped }) => ({ kid, wrapped })),
        ...factories.grantsTo(fp, wanted),
      ],
    };
  };
  /** An interview's key id, its grant to `?fp=`, and who holds one. */
  const grantOf = (c: Context, sessionId: string) => {
    const kid = store.kidOf(sessionId);
    if (!kid) return { kid: null };
    const grants = store.grants(sessionId);
    const fp = c.req.query("fp");
    return {
      kid,
      wrapped: grants.find((grant) => grant.fp === fp)?.wrapped ?? null,
      grants: grants.map(({ fp, role }) => ({ fp, role })),
    };
  };

  // Encryption, for the CLI: whether this account has a key, its own
  // public key (the Worker answers for other people's), and grants.
  app.get("/api/sessions/kim/account", (c) => {
    const key = store.accountKey();
    return c.json(
      key
        ? { publicKey: key.publicKey, fingerprint: key.fingerprint }
        : { publicKey: null },
    );
  });
  app.get("/api/sessions/kim/pubkeys", (c) => c.json(ownPublicKeys()));
  app.get("/api/sessions/kim/grants", (c) => c.json(grantsByKid(c)));
  app.route("/api/sessions/kim", keys.agentRoutes);

  // Factories, before /api/sessions/:id would take their paths.
  const factoryHub = factoryRoutes({
    app,
    factories,
    baseUrl,
    sockets,
    agentSockets,
    blobs: options.blobs,
    sessionSockets: options.sessionSockets,
    notify,
    pingOverview,
    endSocket,
    wake,
  });

  // Agent routes. Fixed paths go before /api/sessions/:id.
  app.get("/api/sessions/projects", (c) => c.json(store.listProjects()));
  app.post("/api/sessions", async (c) =>
    c.json(forAgent(store.createSession(baseUrl, await body(c)))),
  );
  app.get("/api/sessions", (c) =>
    c.json(
      store.listSessions(baseUrl, c.req.query("all") === "true").map(forAgent),
    ),
  );
  app.get("/api/sessions/:id", (c) =>
    c.json(forAgent(store.getSession(c.req.param("id"), baseUrl))),
  );
  app.get("/api/sessions/:id/grant", (c) =>
    c.json(grantOf(c, c.req.param("id"))),
  );
  app.post("/api/sessions/:id/grants", async (c) => {
    const input = await body(c);
    const grants = store.addGrants(
      c.req.param("id"),
      Array.isArray(input.grants) ? input.grants : [],
    );
    return c.json({ grants: grants.map(({ fp, role }) => ({ fp, role })) });
  });
  // The artifact as stored, for the CLI's own checks in an encrypted interview.
  app.get("/api/sessions/:id/artifacts/:artifactId/content", (c) =>
    c.json(store.artifactContent(c.req.param("id"), c.req.param("artifactId"))),
  );
  app.post("/api/sessions/:id/stop", (c) => {
    store.setSessionStatus(c.req.param("id"), "stopped");
    return c.json({ ok: true });
  });
  // The agent's session ended (its SessionEnd hook): show it away at once.
  app.post("/api/sessions/:id/away", (c) => {
    const id = c.req.param("id");
    store.getSession(id, baseUrl);
    store.clearHook(id);
    watchedUntil.delete(id);
    later(() => broadcast(id));
    return c.json({ ok: true });
  });
  app.post("/api/sessions/:id/resume", (c) => {
    store.setSessionStatus(c.req.param("id"), "active");
    return c.json({ ok: true });
  });
  app.delete("/api/sessions/:id", (c) => {
    const { id, title, token, assignee } = store.getSession(
      c.req.param("id"),
      baseUrl,
    );
    const embedHash = embeds.hashOf(id);
    store.deleteSession(id);
    embeds.forget(id);
    sockets.closeSession?.(id);
    for (const socket of agentSockets?.list(id) ?? [])
      endSocket(socket, DELETED, AGENT_CLOSE.deleted);
    // The Worker forgets the share when there was one.
    return c.json({ ok: true, id, title, token, assignee, embedHash });
  });
  app.post("/api/sessions/:id/assign", async (c) =>
    c.json(assign(c, c.req.param("id"), await body(c))),
  );

  // Embed links: a new one (any old one stops working), whether there is
  // one and what it wakes, and revoking it. The Worker keeps its directory
  // of embed tokens in step with these replies.
  app.post("/api/sessions/:id/embed", async (c) => {
    const id = c.req.param("id");
    const session = store.getSession(id, baseUrl);
    if (session.kid)
      return c.json(
        {
          error:
            "An end-to-end encrypted interview can't be embedded: the embed page has no key to open it",
          code: "encrypted",
        },
        400,
      );
    if (session.status !== "active") throw new Error("Session is stopped");
    const minted = await embeds.mint(id);
    if (minted.replaced) sockets.closeEmbeds?.(id);
    return c.json({
      id,
      token: session.token,
      embedToken: minted.token,
      embedUrl: `${baseUrl}/e/${minted.token}`,
      // The comment kim would post, for an agent to post as itself: its own
      // comment doesn't wake it, as one posted in the user's name does.
      comment: embedComment(session.title, `${baseUrl}/e/${minted.token}`),
      replacedHash: minted.replaced,
    });
  });
  app.get("/api/sessions/:id/embed", (c) => {
    const id = c.req.param("id");
    store.getSession(id, baseUrl);
    return c.json({
      id,
      ...embeds.status(id),
      targets: embeds.targets(id).map(targetView),
    });
  });
  app.delete("/api/sessions/:id/embed", (c) => {
    const id = c.req.param("id");
    store.getSession(id, baseUrl);
    const hash = embeds.revoke(id);
    if (hash) sockets.closeEmbeds?.(id);
    return c.json({ id, revoked: Boolean(hash), hash });
  });
  // Wake targets: a signed webhook, or a Multica issue, where a reply goes
  // under the embed comment (posted here, as the user, unless named).
  app.post("/api/sessions/:id/wake", async (c) => {
    const id = c.req.param("id");
    const session = store.getSession(id, baseUrl);
    const input = await body(c);
    if (input.kind === "webhook") {
      const target = embeds.addWebhook(id, String(input.url ?? ""));
      // The secret is shown once, to check the signature with.
      return c.json({
        target: targetView(target),
        secret: (target.config as { secret: string }).secret,
      });
    }
    if (input.kind !== "multica")
      throw new Error('A wake target is "webhook" or "multica"');
    if (!secretKey)
      return c.json(
        { error: "Multica isn't available on this deployment" },
        503,
      );
    const account = await multicaAccount();
    if (!account)
      return c.json(
        {
          error: `Connect Multica first: open ${baseUrl}, then your account menu, then Multica`,
          code: "multica_not_connected",
        },
        400,
      );
    const issue = String(input.issue ?? "").trim();
    if (!issue) throw new Error("Name the Multica issue (COS-7, or its id)");
    const workspaceId = String(input.workspaceId || "").trim();
    if (!workspaceId)
      throw new Error(
        "Name the Multica workspace (--multica-workspace, or MULTICA_WORKSPACE_ID)",
      );
    const api = multicaApi(account, outgoing);
    const issueId = String((await api.issue(workspaceId, issue)).id ?? "");
    if (!issueId) throw new Error(`Multica has no issue ${issue}`);
    let commentId =
      typeof input.commentId === "string" ? input.commentId.trim() : "";
    if (!commentId) {
      const embedToken =
        typeof input.embedToken === "string" ? input.embedToken : "";
      const framed = embedToken && (await embeds.opens(id, embedToken));
      commentId = await api.comment(
        workspaceId,
        issueId,
        framed
          ? embedComment(session.title, `${baseUrl}/e/${embedToken}`)
          : `Interview: ${session.title}. Open it: ${session.url}`,
      );
    }
    const target = embeds.addTarget(id, "multica", {
      issue,
      issueId,
      workspaceId,
      commentId,
    });
    return c.json({ target: targetView(target), issueId, commentId });
  });
  app.delete("/api/sessions/:id/wake/:targetId", (c) => {
    const id = c.req.param("id");
    store.getSession(id, baseUrl);
    if (!embeds.removeTarget(id, c.req.param("targetId")))
      throw new Error("Wake target not found");
    return c.json({ ok: true });
  });

  app.post("/api/sessions/:id/questions", async (c) => {
    const input = (await c.req.json()) as { questions?: unknown[] } | unknown[];
    const inputs = Array.isArray(input)
      ? input
      : Array.isArray(input?.questions)
        ? input.questions
        : [input];
    return c.json({
      questions: store.addQuestions(c.req.param("id"), inputs),
    });
  });
  app.patch("/api/sessions/:id/questions/:questionId", async (c) =>
    c.json(
      store.updateQuestion(
        c.req.param("id"),
        c.req.param("questionId"),
        await c.req.json(),
      ),
    ),
  );
  app.delete("/api/sessions/:id/questions/:questionId", (c) => {
    store.deleteQuestion(c.req.param("id"), c.req.param("questionId"));
    return c.json({ ok: true });
  });
  app.post("/api/sessions/:id/focus", async (c) => {
    store.focusQuestions(c.req.param("id"), focusIds(await body(c)));
    return c.json({ ok: true });
  });
  app.post("/api/sessions/:id/questions/:questionId/answer", async (c) =>
    c.json(
      store.answerQuestion(
        c.req.param("id"),
        c.req.param("questionId"),
        await c.req.json(),
      ),
    ),
  );
  app.post("/api/sessions/:id/artifacts", async (c) =>
    c.json(
      withoutContent(store.addArtifact(c.req.param("id"), await c.req.json())),
    ),
  );
  app.patch("/api/sessions/:id/artifacts/:artifactId", async (c) =>
    c.json(
      withoutContent(
        store.updateArtifact(
          c.req.param("id"),
          c.req.param("artifactId"),
          await c.req.json(),
        ),
      ),
    ),
  );
  // A design as its frame serves it, for its SVG preview.
  app.get("/api/sessions/:id/artifacts/:artifactId/page", (c) => {
    const id = c.req.param("id");
    const artifact = store
      .getSession(id, "")
      .artifacts.find((item) => item.id === c.req.param("artifactId"));
    if (!artifact) throw new Error("Artifact not found");
    // Sealed, the CLI builds the page from its parts once it has opened them.
    return c.json({
      id: artifact.id,
      kind: artifact.kind,
      revision: artifact.revision,
      ...(store.kidOf(id)
        ? { parts: store.artifactParts(id, artifact.id) }
        : { content: store.artifactContent(id, artifact.id).content }),
    });
  });
  // What `kim design write` writes, also once the interview has stopped.
  app.get("/api/sessions/:id/kept", (c) => {
    const session = store.getSession(c.req.param("id"), baseUrl);
    return c.json({
      session: {
        id: session.id,
        title: session.title,
        status: session.status,
        createdAt: session.createdAt,
        project: session.project,
      },
      artifacts: store.keptArtifacts(session.id),
    });
  });
  app.delete("/api/sessions/:id/artifacts/:artifactId", (c) => {
    store.deleteArtifact(c.req.param("id"), c.req.param("artifactId"));
    return c.json({ ok: true });
  });
  app.post("/api/sessions/:id/stage", async (c) => {
    const input = await body(c);
    store.showArtifact(
      c.req.param("id"),
      (input.artifactId as string | null | undefined) ?? null,
      "agent",
    );
    return c.json({ ok: true });
  });
  app.post("/api/sessions/:id/stage/visibility", async (c) => {
    const input = await body(c);
    store.setStageVisible(c.req.param("id"), Boolean(input.visible), "agent");
    return c.json({ ok: true, stageVisible: Boolean(input.visible) });
  });
  app.get("/api/sessions/:id/chat", (c) =>
    c.json({ messages: store.getSession(c.req.param("id"), baseUrl).chat }),
  );
  app.post("/api/sessions/:id/chat", async (c) =>
    c.json(store.addChatMessage(c.req.param("id"), "agent", await body(c))),
  );
  // The agent marks a pinned comment seen, or fixed.
  app.post("/api/sessions/:id/pins/:pin/state", async (c) =>
    c.json(
      store.setPinState(
        c.req.param("id"),
        c.req.param("pin"),
        "agent",
        await body(c),
      ),
    ),
  );
  // The CLI waits over a WebSocket, which the Durable Object can hibernate
  // while nothing happens. The old HTTP waits are gone (RETIRED_ROUTE).
  app.get("/api/sessions/:id/socket", (c) => {
    if (!agentSockets)
      return c.json({ error: "Sockets are not available here" }, 501);
    // Not found first: the CLI asks here why an upgrade was refused.
    const id = c.req.param("id");
    store.getSession(id, baseUrl);
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket")
      return c.json({ error: "Expected a WebSocket" }, 426);
    const mode = c.req.query("mode") ?? "wait";
    if (mode !== "wait" && mode !== "attach" && mode !== "next")
      return c.json({ error: `Unknown mode ${mode}` }, 400);
    const timeout =
      mode === "next"
        ? bounded(c.req.query("timeout"), 25_000, 0, 30_000)
        : bounded(c.req.query("timeout"), 600_000, 0, SOCKET_WAIT_MAX_MS);
    return openAgentSocket({
      sessionId: id,
      mode,
      idle: bounded(c.req.query("idle"), 15_000, 0, 600_000),
      deadline: Date.now() + timeout,
    });
  });

  // An agent's hook asks between its steps, without waiting: the batch when
  // the user has done something, else an empty one. An agent waiting on the
  // interview gets the batch instead, so nothing arrives twice.
  app.post("/api/sessions/:id/take", (c) => {
    const id = c.req.param("id");
    store.getSession(id, baseUrl);
    // The page's connected dot turns on when a hook first asks.
    const wasPresent = agentConnected({
      agentWatching: watching(id),
      agentSeenAt: store.hookSeenAt(id),
    });
    store.touchHook(id);
    if (!wasPresent) later(() => broadcast(id));
    const waiting = Boolean(agentSockets?.list(id).length);
    const events = store.undeliveredEvents(id);
    const due = batchDue(
      events,
      unanswered(store, id),
      bounded(c.req.query("idle"), 0, 0, 600_000),
    );
    const ready = !waiting && due !== null && due <= Date.now();
    if (ready) {
      store.markDelivered(id, events.at(-1)!.id);
      later(() => broadcast(id));
    }
    return c.json({
      type: "batch",
      batch: batchSummary(store.getSession(id, ""), ready ? events : []),
      ...(waiting ? { watched: true } : {}),
    });
  });

  // Browser routes. The Worker sends only this workspace's signed-in user
  // here, so the interview list needs no session token.
  app.get("/api/browser/overview", (c) =>
    c.json({
      sessions: store.summaries(),
      factories: factories.summaries(baseUrl),
    }),
  );
  app.get("/api/browser/push/key", (c) =>
    c.json({ publicKey: options.push?.publicKey ?? null }),
  );
  app.post("/api/browser/push/subscribe", async (c) => {
    store.addPushSubscription(String((await body(c)).endpoint ?? ""));
    return c.json({ ok: true });
  });
  app.post("/api/browser/push/unsubscribe", async (c) => {
    store.removePushSubscription(String((await body(c)).endpoint ?? ""));
    return c.json({ ok: true });
  });
  // A test reaches only this workspace's devices.
  app.post("/api/browser/push/test", async (c) => {
    if (!options.push) return c.json({ error: "Push is not configured" }, 503);
    await pushOwn();
    return c.json({ ok: true, devices: store.pushSubscriptions().length });
  });
  // Encryption in the browser: setting up, the ways to unlock, grants.
  app.get("/api/browser/account/key", (c) =>
    c.json(store.accountKey() ?? { publicKey: null }),
  );
  app.post("/api/browser/account/key", async (c) => {
    const { publicKey, unlocks } = AccountKeyInputSchema.parse(await body(c));
    const fp = await fingerprint(publicKey);
    store.setAccountKey(publicKey, fp, unlocks);
    // The Worker lists the public key in the directory from this reply.
    return c.json({ ok: true, publicKey, fingerprint: fp });
  });
  app.post("/api/browser/account/unlocks", async (c) => {
    store.addUnlock((await body(c)).unlock);
    return c.json(store.accountKey());
  });
  app.delete("/api/browser/account/unlocks/:id", (c) => {
    store.removeUnlock(c.req.param("id"));
    return c.json(store.accountKey());
  });
  app.post("/api/browser/account/reset", (c) => {
    const old = store.accountKey()?.fingerprint;
    store.resetAccountKey();
    if (old) factories.dropGrants(old);
    return c.json({ ok: true });
  });
  // The Multica connection wake targets reply with: a server and a
  // personal access token, kept sealed; the page never gets the token back.
  const multicaSettings = async () => {
    const own = embeds.multicaSummary();
    const linked = own
      ? null
      : await options.linkedMultica?.find().catch(() => null);
    return {
      available: Boolean(secretKey),
      account:
        own ??
        (linked
          ? { serverUrl: linked.serverUrl, updatedAt: linked.updatedAt }
          : null),
    };
  };
  app.get("/api/browser/account/multica", async (c) =>
    c.json(await multicaSettings()),
  );
  app.put("/api/browser/account/multica", async (c) => {
    if (!secretKey)
      return c.json(
        { error: "Multica isn't available on this deployment" },
        503,
      );
    const input = await body(c);
    const serverUrl = httpUrl(input.serverUrl, "The server URL");
    const token =
      String(input.token ?? "").trim() || (await multicaAccount())?.token || "";
    if (!token) throw new Error("Paste a Multica personal access token");
    await embeds.setMultica(secretKey, { serverUrl, token, workspaceId: null });
    // One account, one connection: the linked logins' older ones go.
    await options.linkedMultica?.clear().catch(() => undefined);
    return c.json(await multicaSettings());
  });
  app.delete("/api/browser/account/multica", async (c) => {
    embeds.clearMultica();
    await options.linkedMultica?.clear().catch(() => undefined);
    return c.json(await multicaSettings());
  });
  // The token works in every workspace its owner is in; the test reads the
  // one the user names, so the connection itself holds none.
  app.post("/api/browser/account/multica/test", async (c) => {
    const account = await multicaAccount();
    if (!account) throw new Error("Save the Multica connection first");
    const workspaceId = String((await body(c)).workspaceId ?? "").trim();
    if (!workspaceId) throw new Error("Name a workspace to test with");
    const workspace = await multicaApi(account, outgoing).workspace(
      workspaceId,
    );
    return c.json({ ok: true, workspace: String(workspace.name ?? "") });
  });
  app.get("/api/browser/pubkeys", (c) => c.json(ownPublicKeys()));
  app.get("/api/browser/grants", (c) => c.json(grantsByKid(c)));
  // The rest are addressed by the session's secret token.
  app.get("/api/browser/:token/grant", (c) =>
    c.json(grantOf(c, tokenSession(c.req.param("token")))),
  );
  app.post("/api/browser/:token/grants", async (c) => {
    const input = await body(c);
    const grants = store.addGrants(
      tokenSession(c.req.param("token")),
      Array.isArray(input.grants) ? input.grants : [],
    );
    return c.json({ grants: grants.map(({ fp, role }) => ({ fp, role })) });
  });
  // A sealed html artifact's parts: the page opens them and builds its frame.
  app.get("/api/browser/:token/artifacts/:artifactId/content", (c) =>
    c.json({
      parts: store.artifactParts(
        tokenSession(c.req.param("token")),
        c.req.param("artifactId"),
      ),
    }),
  );
  app.get("/api/browser/:token/session", (c) => {
    const id = tokenSession(c.req.param("token"));
    return c.json(respondentOf(c) ? respondentView(id) : browserView(id));
  });
  // "Send N drafts": the assignee sends their agent's drafts as their own answers.
  app.post("/api/browser/:token/drafts/send", async (c) => {
    const by = respondentOf(c);
    if (!by) return c.json({ error: "Only the assignee has drafts" }, 403);
    const id = tokenSession(c.req.param("token"));
    const input = await body(c);
    const ids = Array.isArray(input.questionIds)
      ? input.questionIds.map(String)
      : [];
    const drafts = store.drafts(id);
    let sent = 0;
    for (const questionId of ids) {
      const draft = drafts[questionId];
      if (!draft) continue;
      store.answerQuestion(
        id,
        questionId,
        { answer: draft.text, skipped: draft.skipped },
        by,
      );
      sent++;
    }
    return c.json({ sent });
  });
  app.post("/api/browser/:token/assign", async (c) =>
    c.json(assign(c, tokenSession(c.req.param("token")), await body(c))),
  );
  app.get("/api/browser/:token/artifacts/:artifactId/view", (c) => {
    if (opensAsPage(c.req.raw))
      return c.text("Open this from its interview's page.", 403);
    const sessionId = tokenSession(c.req.param("token"));
    const artifactId = c.req.param("artifactId");
    if (store.kidOf(sessionId))
      throw new Error("An encrypted artifact is opened by its page");
    const { format, content } = store.artifactContent(sessionId, artifactId);
    if (format !== "html") throw new Error("Only html artifacts have a view");
    const values = artifactValues(
      store.getSession(sessionId, "").questions,
      artifactId,
    );
    return new Response(renderArtifact(content, values), {
      headers: ARTIFACT_VIEW_HEADERS,
    });
  });
  app.post("/api/browser/:token/questions/:questionId/answer", async (c) =>
    c.json(
      store.answerQuestion(
        tokenSession(c.req.param("token")),
        c.req.param("questionId"),
        await c.req.json(),
        respondentOf(c),
      ),
    ),
  );
  app.post("/api/browser/:token/chat", async (c) =>
    c.json(
      store.addChatMessage(
        tokenSession(c.req.param("token")),
        "user",
        await body(c),
        respondentOf(c),
      ),
    ),
  );
  // The user closes a fixed pin, or reopens one.
  app.post("/api/browser/:token/pins/:pin/state", async (c) =>
    c.json(
      store.setPinState(
        tokenSession(c.req.param("token")),
        c.req.param("pin"),
        "user",
        await body(c),
      ),
    ),
  );
  app.post("/api/browser/:token/stage", async (c) => {
    const input = await body(c);
    store.showArtifact(
      tokenSession(c.req.param("token")),
      (input.artifactId as string | null | undefined) ?? null,
      "user",
    );
    return c.json({ ok: true });
  });
  app.post("/api/browser/:token/stage/visibility", async (c) => {
    const input = await body(c);
    store.setStageVisible(
      tokenSession(c.req.param("token")),
      Boolean(input.visible),
      "user",
    );
    return c.json({ ok: true });
  });
  // The assignee's agent: `kim inbox`, `kim draft`. It reads the
  // interview and drafts answers; it changes nothing of the owner's.
  const inboxTarget = (c: Context) => {
    const token = c.req.param("token")!;
    return { token, id: tokenSession(token) };
  };
  /** A question by its id or its number in the interview. */
  const questionRef = (sessionId: string, ref: string) => {
    const questions = store.getSession(sessionId, "").questions;
    const question = /^\d+$/.test(ref)
      ? questions[Number(ref) - 1]
      : questions.find((item) => item.id === ref);
    if (!question) throw new Error("Question not found");
    return { question, number: questions.indexOf(question) + 1 };
  };
  app.get("/api/inbox/:token/summary", (c) => {
    const { id } = inboxTarget(c);
    const session = store.getSession(id, baseUrl);
    return c.json({
      ...inboxHeader(session),
      openQuestions: session.questions.filter((question) => !question.answer)
        .length,
      drafted: Object.keys(store.drafts(id)).length,
    });
  });
  // Reading it whole delivers everything so far: the next wait brings only news.
  app.get("/api/inbox/:token", (c) => {
    const { id } = inboxTarget(c);
    const view = inboxView(store.getSession(id, baseUrl), store.drafts(id));
    store.markInboxDelivered(id, store.inboxChanges(id).through);
    return c.json(view);
  });
  app.post("/api/inbox/:token/take", (c) => {
    const { id } = inboxTarget(c);
    const changes = store.inboxChanges(id);
    store.markInboxDelivered(id, changes.through);
    return c.json(inboxNews(store.getSession(id, baseUrl), changes));
  });
  // As its frame serves it: an html artifact with saved answers' values applied.
  app.get("/api/inbox/:token/artifacts/:artifactId", (c) => {
    const { id } = inboxTarget(c);
    const session = store.getSession(id, "");
    const artifact = session.artifacts.find(
      (item) => item.id === c.req.param("artifactId"),
    );
    if (!artifact) throw new Error("Artifact not found");
    const { content } = store.artifactContent(id, artifact.id);
    // Sealed, the agent's CLI builds the page and applies the answers: it
    // gets the parts and the questions.
    const sealed = Boolean(store.kidOf(id));
    return c.json({
      ...artifactSummary(artifact),
      content:
        artifact.format === "html" && !sealed
          ? renderArtifact(
              content,
              artifactValues(session.questions, artifact.id),
            )
          : content,
      ...(artifact.source ? { source: artifact.source } : {}),
      ...(sealed && artifact.format === "html"
        ? {
            parts: store.artifactParts(id, artifact.id),
            questions: session.questions.filter(
              (question) => question.artifactId === artifact.id,
            ),
          }
        : {}),
    });
  });
  app.get("/api/inbox/:token/grant", (c) =>
    c.json(grantOf(c, inboxTarget(c).id)),
  );
  // One question, without delivering anything: the CLI composes a sealed answer from it.
  app.get("/api/inbox/:token/questions/:question", (c) => {
    const { id } = inboxTarget(c);
    return c.json(questionRef(id, c.req.param("question")));
  });
  /** The answer an agent gave: composed here, or sealed by its CLI already. */
  const composed = async (
    c: Context,
    sessionId: string,
    question: QuestionView,
  ) => {
    const input = await body(c);
    if (!store.kidOf(sessionId)) return composeParts(question, input);
    return {
      answer: typeof input.answer === "string" ? input.answer : "",
      skipped: input.skipped === true,
    };
  };
  app.put("/api/inbox/:token/questions/:question/draft", async (c) => {
    const { token, id } = inboxTarget(c);
    const { question, number } = questionRef(id, c.req.param("question"));
    const draft = store.saveDraft(
      id,
      question.id,
      await composed(c, id, question),
      c.req.header(DRAFTER_HEADER)!,
    );
    draftsChanged(id);
    return c.json({
      interview: token,
      url: store.getSession(id, baseUrl).url,
      question: { id: question.id, number, prompt: question.prompt },
      draft,
    });
  });
  app.delete("/api/inbox/:token/questions/:question/draft", (c) => {
    const { id } = inboxTarget(c);
    const { question, number } = questionRef(id, c.req.param("question"));
    const cleared = store.clearDraft(id, question.id);
    if (cleared) draftsChanged(id);
    return c.json({
      question: { id: question.id, number, prompt: question.prompt },
      cleared,
    });
  });
  // --send: the user said to answer directly, as the assignee.
  app.post("/api/inbox/:token/questions/:question/answer", async (c) => {
    const { token, id } = inboxTarget(c);
    const { question, number } = questionRef(id, c.req.param("question"));
    const answer = await composed(c, id, question);
    const { revision } = store.answerQuestion(
      id,
      question.id,
      answer,
      respondentOf(c),
    );
    return c.json({
      interview: token,
      url: store.getSession(id, baseUrl).url,
      question: { id: question.id, number, prompt: question.prompt },
      answer: { text: answer.answer, skipped: answer.skipped, revision },
      sent: true,
    });
  });
  // As if the assignee typed it in the chat, about one question or not.
  app.post("/api/inbox/:token/chat", async (c) => {
    const { token, id } = inboxTarget(c);
    const input = await body(c);
    const about =
      input.question === undefined || input.question === null
        ? null
        : questionRef(id, String(input.question));
    const message = store.addChatMessage(
      id,
      "user",
      {
        // Their agent wrote it, often through a shell.
        text:
          typeof input.text === "string"
            ? literalLineBreaks(input.text)
            : input.text,
        questionId: about?.question.id ?? null,
      },
      respondentOf(c),
    );
    return c.json({
      interview: token,
      message: {
        id: message.id,
        text: message.text,
        question: about
          ? { id: about.question.id, number: about.number }
          : null,
      },
    });
  });

  // `kim inbox wait`: a socket in the waiting user's own hub, which hears
  // from the owners' hubs that something sent to them changed.
  app.get("/internal/inbox/socket", (c) => {
    if (!options.inboxSockets)
      return c.json({ error: "Sockets are not available here" }, 501);
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket")
      return c.json({ error: "Expected a WebSocket" }, 426);
    return options.inboxSockets.accept();
  });
  // A linked account's hub pushing: this workspace's devices it hasn't
  // reached yet. Never passed on, so links can't make it loop.
  app.post("/internal/push", async (c) => {
    const { skip } = await body(c);
    const pushed = await pushOwn(
      new Set(Array.isArray(skip) ? skip.map(String) : []),
    );
    return c.json({ pushed });
  });
  // A linked login's hub asking for the account's Multica connection, or
  // forgetting it. Only this login's own: never passed on, so no loops.
  app.get("/internal/multica", async (c) => {
    const own = secretKey ? await embeds.multica(secretKey) : null;
    const summary = embeds.multicaSummary();
    return c.json({
      account:
        own && summary
          ? {
              serverUrl: own.serverUrl,
              token: own.token,
              updatedAt: summary.updatedAt,
            }
          : null,
    });
  });
  app.delete("/internal/multica", (c) => {
    embeds.clearMultica();
    return c.json({ ok: true });
  });
  app.post("/internal/inbox/ping", async (c) => {
    const { token } = await body(c);
    options.inboxSockets?.send(
      JSON.stringify({ type: "changed", interview: String(token ?? "") }),
    );
    return c.json({ ok: true });
  });

  // Arranging the canvas reaches the other viewers, but isn't news for the agent.
  app.post("/api/browser/:token/frames/:artifactId/position", async (c) => {
    const id = tokenSession(c.req.param("token"));
    store.moveFrame(id, c.req.param("artifactId"), await body(c));
    later(() => broadcast(id));
    return c.json({ ok: true });
  });
  return {
    app,
    broadcast,
    stateMessage,
    tokenSession,
    respondentMayUse,
    /** Whether an embed token opens the interview with this browser token. */
    embedMayUse: async (token: string, embed: string) => {
      const id = store.sessionIdForToken(token);
      return Boolean(id) && (await embeds.opens(id!, embed));
    },
    /** A factory page's state message, and whether the factory exists. */
    factoryMessage: factoryHub.message,
    hasFactory: factoryHub.has,
    /** A factory session's relay and pages: what they said, and their comings and goings. */
    relayMessage: factoryHub.relayMessage,
    relayClosed: factoryHub.relayClosed,
    viewerOpened: factoryHub.viewerOpened,
    viewerClosed: factoryHub.viewerClosed,
    hasSession: factoryHub.hasSession,
    /** The alarm went off: settle agent sockets whose time has come. */
    wake,
    agentSocketClosed,
  };
}

/** A socket costs nothing while it waits, so it may wait a week. */
const SOCKET_WAIT_MAX_MS = 7 * 24 * 60 * 60 * 1000;
const OVERVIEW_PING_MS = 300;
/** Agents add a batch of questions in a burst; notify once it has landed. */
const PUSH_SETTLE_MS = 1_500;
/** How long an interview with open questions stays live after its hook asked. */
export const HOOK_LIVE_MS = 15 * 60 * 1000;
/** How long an agent between chained `wait` requests still counts as watching. */
const WATCH_GRACE_MS = 5_000;
/** How long after a wait ends an agent counts as busy rather than gone. */
const AGENT_BUSY_MS = 2 * 60_000;
/** Events the assignee's agent hears about (the stage only when the agent moved it). */
const INBOX_EVENTS = new Set([
  "session.assigned",
  "question.added",
  "chat.reply",
  "artifact.added",
  "artifact.updated",
  "artifact.deleted",
  "stage.changed",
]);
/** Events that change an interview's row in the list or the switcher. */
const OVERVIEW_EVENTS = /^(session|question\.(added|deleted)|answer|chat)\./;

/**
 * Whether a request came from this site's own pages. Browsers send
 * Sec-Fetch-Site, or at least Origin, on cross-site writes; a request with
 * neither (the CLI, a test) is not from a browser page.
 */
export function sameSite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none";
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

function withoutContent(artifact: ArtifactView): ArtifactView {
  const copy = { ...artifact };
  delete copy.content;
  delete copy.source;
  return copy;
}

/** Agents wrote the artifacts, so their copies of a session omit the content. */
export function forAgent(session: SessionView): SessionView {
  return {
    ...session,
    artifacts: session.artifacts.map(withoutContent),
  };
}

/**
 * What an assignee sees: the interview, but not where it runs in the
 * owner's workspace.
 */
export function forRespondent(session: SessionView): SessionView {
  return {
    ...session,
    project: null,
    origin: {
      branch: null,
      worktree: null,
      agent: null,
      agentSession: null,
      location: null,
    },
    respondent: true,
  };
}

/** The routes an assignee's interview page uses, each scoped to its token. */
const RESPONDENT_ALLOWED: Array<[method: string, path: RegExp]> = [
  [
    "GET",
    /^\/api\/browser\/([^/]+)\/(session|grant|artifacts\/[^/]+\/(view|content))$/,
  ],
  [
    "POST",
    /^\/api\/browser\/([^/]+)\/(questions\/[^/]+\/answer|chat|pins\/[^/]+\/state|stage|stage\/visibility|frames\/[^/]+\/position|drafts\/send)$/,
  ],
  // The assignee's agent, through the Worker's inbox routes.
  [
    "GET",
    /^\/api\/inbox\/([^/]+)(?:\/(?:summary|grant|artifacts\/[^/]+|questions\/[^/]+))?$/,
  ],
  ["POST", /^\/api\/inbox\/([^/]+)\/(take|chat|questions\/[^/]+\/answer)$/],
  ["PUT", /^\/api\/inbox\/([^/]+)\/questions\/[^/]+\/draft$/],
  ["DELETE", /^\/api\/inbox\/([^/]+)\/questions\/[^/]+\/draft$/],
];

/**
 * The routes an embedded interview page uses: the owner's page, less what
 * needs a sign-in (assigning, encryption, drafts, which are the assignee's).
 */
const EMBED_ALLOWED: Array<[method: string, path: RegExp]> = [
  ["GET", /^\/api\/browser\/([^/]+)\/(session|artifacts\/[^/]+\/view)$/],
  [
    "POST",
    /^\/api\/browser\/([^/]+)\/(questions\/[^/]+\/answer|chat|stage|stage\/visibility|frames\/[^/]+\/position)$/,
  ],
];

function embedRouteToken(method: string, path: string): string | null {
  for (const [allowed, pattern] of EMBED_ALLOWED) {
    const match = method.toUpperCase() === allowed && pattern.exec(path);
    if (match) return match[1]!;
  }
  return null;
}

/** A wake target as the CLI shows it: never a webhook's secret. */
function targetView(target: WakeTarget) {
  const config = { ...target.config } as Record<string, unknown>;
  delete config.secret;
  return {
    id: target.id,
    kind: target.kind,
    config,
    lastFiredAt: target.lastFiredAt,
    createdAt: target.createdAt,
  };
}

/** The token a respondent's request is for, or null when it may not make it. */
function respondentToken(method: string, path: string): string | null {
  for (const [allowed, pattern] of RESPONDENT_ALLOWED) {
    const match = method.toUpperCase() === allowed && pattern.exec(path);
    if (match) return match[1]!;
  }
  return null;
}

/**
 * The page loads html artifacts by URL, so state updates don't carry them;
 * a mockup can be large.
 */
export function forBrowser(session: SessionView): SessionView {
  return {
    ...session,
    artifacts: session.artifacts.map((artifact) => {
      if (artifact.format !== "html") return artifact;
      const copy = { ...artifact };
      delete copy.content;
      return copy;
    }),
  };
}

function focusIds(body: Record<string, unknown>): string[] {
  if (Array.isArray(body.questionIds)) return body.questionIds.map(String);
  return body.questionId ? [String(body.questionId)] : [];
}

function bounded(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = raw === undefined ? fallback : Number(raw);
  return Number.isFinite(value)
    ? Math.min(Math.max(value, min), max)
    : fallback;
}

/** Events the user caused; the agent's own edits never wake a batch wait. */
const USER_EVENTS = new Set([
  "answer.submitted",
  "answer.revised",
  "chat.message",
  // The user closed a fixed pin, or reopened one that isn't right yet.
  "pin.reopened",
  "pin.closed",
]);
/** Questions still without an answer, whoever they wait on. */
const unanswered = (store: InterviewStore, id: string) =>
  store.getSession(id, "").questions.filter((question) => !question.answer)
    .length;

/** Gathers a trailing burst, such as "Accept all defaults", into one batch. */
const SETTLE_MS = 750;

/**
 * When a batch of these events is due: once the user has paused for `idle`
 * ms, or settled briefly when nothing is left open or they asked something
 * in the chat. Null while nothing the user did is waiting.
 */
function batchDue(
  events: InterviewEvent[],
  open: number,
  idle: number,
): number | null {
  const latest = events.filter((event) => USER_EVENTS.has(event.type)).at(-1);
  if (!latest) return null;
  // Someone who asked something is waiting on the reply.
  const quiet =
    open && latest.type !== "chat.message" && latest.type !== "pin.reopened"
      ? idle
      : SETTLE_MS;
  return Date.parse(latest.createdAt) + quiet;
}

/**
 * The batch an agent needs: what happened, the latest answer to each touched
 * question, and the user's new chat messages with the question each is about.
 */
function batchSummary(session: SessionView, events: InterviewEvent[]) {
  const touched = new Set(
    events
      .filter((event) => event.type.startsWith("answer."))
      .map((event) => String(event.payload.questionId)),
  );
  const asked = new Set(
    events
      .filter((event) => event.type === "chat.message")
      .map((event) => String(event.payload.messageId)),
  );
  const numbered = new Map(
    session.questions.map((question, index) => [
      question.id,
      { question, number: index + 1 },
    ]),
  );
  const titles = new Map(
    session.artifacts.map((artifact) => [artifact.id, artifact.title]),
  );
  return {
    events,
    messages: session.chat
      .filter((message) => asked.has(message.id))
      .map((message) => {
        const about = message.questionId
          ? numbered.get(message.questionId)
          : undefined;
        return {
          messageId: message.id,
          text: message.text,
          ...(message.authorEmail ? { from: message.authorEmail } : {}),
          about: about
            ? {
                questionId: about.question.id,
                number: about.number,
                prompt: about.question.prompt,
              }
            : null,
          // A comment on a spot in an artifact: the element, and where it is.
          ...(message.pin
            ? {
                pin: {
                  n: message.pin.n,
                  artifactId: message.pin.artifactId,
                  artifact: titles.get(message.pin.artifactId) ?? null,
                  element: message.pin.element,
                  ...(message.pin.selector
                    ? { selector: message.pin.selector }
                    : {}),
                  x: Math.round(message.pin.x),
                  y: Math.round(message.pin.y),
                  width: Math.round(message.pin.width),
                  ...pinProgress(message.pin),
                },
              }
            : {}),
        };
      }),
    // Pins the user closed or reopened: reopened ones still need work.
    pins: events
      .filter(
        (event) => event.type === "pin.reopened" || event.type === "pin.closed",
      )
      .flatMap((event) => {
        const message = session.chat.find(
          (item) => item.id === event.payload.messageId,
        );
        if (!message?.pin) return [];
        return [
          {
            n: message.pin.n,
            messageId: message.id,
            state: event.type === "pin.reopened" ? "open" : "closed",
            artifactId: message.pin.artifactId,
            artifact: titles.get(message.pin.artifactId) ?? null,
            element: message.pin.element,
            comment: message.text,
            ...pinProgress(message.pin),
          },
        ];
      }),
    answers: session.questions
      .map((question, index) => ({ question, number: index + 1 }))
      .filter(({ question }) => touched.has(question.id) && question.answer)
      .map(({ question, number }) => ({
        questionId: question.id,
        number,
        prompt: question.prompt,
        answer: question.answer!.skipped ? null : question.answer!.text,
        skipped: question.answer!.skipped,
        ...(question.answer!.answeredBy
          ? { answeredBy: question.answer!.answeredBy }
          : {}),
        // Whether it took the default, and what it set in its artifact, to
        // carry into its next revision. Sealed, the CLI works these out
        // from the question (see completeBatch).
        ...(session.kid ? { question } : answerExtras(question)),
      })),
    openQuestions: session.questions.filter((question) => !question.answer)
      .length,
    stageVisible: session.stageVisible,
    status: session.status,
  };
}

/** Where a pin is in the loop, once it has moved on from open. */
function pinProgress(pin: PinView) {
  return pin.state && pin.state !== "open" ? { state: pin.state } : {};
}

/** Which interview sent to them this is, as the assignee's agent sees it. */
function inboxHeader(session: SessionView) {
  return {
    id: session.token,
    url: session.url,
    title: session.title,
    from: session.assignedBy,
    sentTo: session.assignee,
    status: session.status,
  };
}

/** An artifact as the assignee's agent lists it: enough to know what to fetch. */
function artifactSummary(artifact: ArtifactView) {
  const frame = frameSize(artifact);
  return {
    id: artifact.id,
    kind: artifact.kind,
    title: artifact.title,
    description: artifact.description,
    format: artifact.format,
    size: artifact.size,
    revision: artifact.revision,
    frame: { width: frame.w, height: frame.h },
  };
}

/** A chat message for the assignee's agent: who wrote it, and what. */
function inboxMessage(message: ChatMessageView) {
  return {
    id: message.id,
    from:
      message.author === "agent" ? "agent" : (message.authorEmail ?? "sender"),
    text: message.text,
    at: message.createdAt,
    ...(message.replyTo ? { replyTo: message.replyTo } : {}),
  };
}

/**
 * Everything the assignee's agent needs to answer: the questions with
 * their answers, drafts and chat threads, the rest of the chat, and the
 * workspace. Plans and documents come whole; the rest by `kim inbox artifact`.
 */
function inboxView(session: SessionView, drafts: Record<string, DraftView>) {
  // A message belongs to a question's thread when it, or what it replies to, does.
  const byId = new Map(session.chat.map((message) => [message.id, message]));
  const threadOf = (message: ChatMessageView, depth = 0): string | null =>
    message.questionId ??
    (message.replyTo && depth < 50 && byId.get(message.replyTo)
      ? threadOf(byId.get(message.replyTo)!, depth + 1)
      : null);
  const artifacts = new Map(
    session.artifacts.map((artifact) => [artifact.id, artifact]),
  );
  return {
    ...inboxHeader(session),
    questions: session.questions.map((question, index) => {
      const artifact = question.artifactId
        ? artifacts.get(question.artifactId)
        : undefined;
      const draft = drafts[question.id];
      return {
        id: question.id,
        number: index + 1,
        type: question.type,
        prompt: question.prompt,
        ...(question.options.length ? { options: question.options } : {}),
        default: question.default,
        recommendation: question.recommendation,
        ...(question.type === "number"
          ? {
              min: question.min,
              max: question.max,
              step: question.step,
              unit: question.unit,
            }
          : {}),
        artifact: artifact
          ? {
              id: artifact.id,
              title: artifact.title,
              revision: artifact.revision,
            }
          : null,
        ...(Object.keys(question.optionArtifacts).length
          ? { optionArtifacts: question.optionArtifacts }
          : {}),
        ...(isBound(question)
          ? {
              optionValues: question.optionValues,
              control: question.control,
            }
          : {}),
        answer: question.answer
          ? {
              text: question.answer.text,
              skipped: question.answer.skipped,
              answeredBy: question.answer.answeredBy,
            }
          : null,
        draft: draft
          ? {
              ...draft,
              // Written against an artifact that has changed since.
              stale:
                draft.artifactRevision !== null &&
                (!artifact || artifact.revision > draft.artifactRevision),
            }
          : null,
        thread: session.chat
          .filter((message) => threadOf(message) === question.id)
          .map(inboxMessage),
      };
    }),
    messages: session.chat
      .filter((message) => threadOf(message) === null)
      .map(inboxMessage),
    artifacts: session.artifacts.map((artifact) => ({
      ...artifactSummary(artifact),
      // The rest are fetched: html with `kim inbox artifact`.
      ...(artifact.format === "markdown" || artifact.format === "text"
        ? { content: artifact.content }
        : {}),
    })),
    openQuestions: session.questions.filter((question) => !question.answer)
      .length,
    drafted: Object.keys(drafts).length,
  };
}

/** What `kim inbox wait` prints for one interview: what is new since last time. */
function inboxNews(session: SessionView, changes: InboxChanges) {
  const { assigned, questions, messages, artifacts, notes } = changes;
  return {
    ...inboxHeader(session),
    news: hasInboxNews(changes),
    assigned,
    questions,
    messages,
    artifacts,
    notes,
  };
}

/** One path segment: an interview, question or artifact id. */
const ID = "[^/]+";

/**
 * The routes an agent key may call; anything else, including routes added
 * later, is refused. A key creates and edits interviews, waits on them,
 * replies in their chat and assigns them to someone. Answering, deleting
 * interviews and managing keys stay with a signed-in CLI.
 */
const KEY_ALLOWED: Array<[method: string, path: RegExp]> = [
  ["GET", /^\/api\/sessions(\/projects)?$/],
  // A factory's engine: everything but deleting it and its webhook's secret.
  [
    "GET",
    new RegExp(
      `^/api/sessions/factories(/${ID}(/(grant|ranking|events|socket|sessions/${ID}/relay))?)?$`,
    ),
  ],
  ["POST", /^\/api\/sessions\/factories$/],
  [
    "POST",
    new RegExp(`^/api/sessions/factories/${ID}/(blobs/missing|line|ack|chat)$`),
  ],
  [
    "PUT",
    new RegExp(
      `^/api/sessions/factories/${ID}/(state|gates/${ID}|blobs/${ID})$`,
    ),
  ],
  // Encryption: a cloud environment holds the content key, so it reads grants.
  ["GET", /^\/api\/sessions\/kim\/(account|pubkeys|grants)$/],
  [
    "GET",
    new RegExp(
      `^/api/sessions/${ID}(/(socket|chat|grant|artifacts/${ID}/content))?$`,
    ),
  ],
  ["POST", /^\/api\/sessions$/],
  [
    "POST",
    new RegExp(
      `^/api/sessions/${ID}/(stop|resume|questions|focus|artifacts|stage|stage/visibility|chat|assign|take|away)$`,
    ),
  ],
  ["PATCH", new RegExp(`^/api/sessions/${ID}/(questions|artifacts)/${ID}$`)],
  ["DELETE", new RegExp(`^/api/sessions/${ID}/(questions|artifacts)/${ID}$`)],
];

/** Whether a request authenticated by an agent key may go through. */
export function keyMayCall(method: string, path: string): boolean {
  const upper = method.toUpperCase();
  // The kim routes are fixed paths a key may not use, but for encryption's
  // reads: never let them fall through to /:id.
  if (
    /^\/api\/sessions\/kim(\/|$)/.test(path) &&
    !(
      upper === "GET" &&
      /^\/api\/sessions\/kim\/(account|pubkeys|grants)$/.test(path)
    )
  )
    return false;
  return KEY_ALLOWED.some(
    ([allowed, pattern]) => allowed === upper && pattern.test(path),
  );
}
