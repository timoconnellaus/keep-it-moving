import type { Context, Hono } from "hono";
import { sealedBlobKid } from "../shared/crypto.js";
import { BlobIdSchema, BlobTypeSchema } from "../shared/factory.js";
import {
  SESSION_LIMITS,
  SessionIdSchema,
  type ToRelay,
} from "../shared/factorySessions.js";
import { blobKey, type FactoryStore } from "./factories.js";
import { CHAT_LIMITS } from "./factoryChat.js";
import {
  githubEvent,
  GITHUB_EVENTS,
  GITHUB_SETTLE_MS,
  verifySignature,
} from "./github.js";
import type {
  AgentSocket,
  AgentSockets,
  BrowserSockets,
  SessionSockets,
} from "./hub.js";

/** Where a factory's files are kept: an R2 bucket in production. */
export interface BlobStore {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<ReadableStream | Uint8Array | null>;
  delete(keys: string[]): Promise<void>;
}

/** An engine's `kim factory wait` socket is an agent socket on this id. */
export const FACTORY_WATCH = "factory:";
/** The tag of a factory page's browser socket. */
export const factoryPageTag = (id: string) => `factory-page:${id}`;

/** How long `kim factory wait` waits by default, and at most (sockets hibernate). */
const WAIT_DEFAULT_MS = 600_000;
const WAIT_MAX_MS = 7 * 24 * 60 * 60 * 1000;
/** Changes to a factory within this long reach its pages as one. */
export const CHANGE_DEBOUNCE_MS = 300;
/** A webhook delivery bigger than this is refused (GitHub's own cap is 25 MB). */
export const HOOK_MAX_BYTES = 10 * 1024 * 1024;

interface Deps {
  app: Hono;
  factories: FactoryStore;
  baseUrl: string;
  sockets: BrowserSockets;
  agentSockets: AgentSockets | undefined;
  blobs: BlobStore | undefined;
  sessionSockets: SessionSockets | undefined;
  /** Pushes to the owner's devices. */
  notify: () => Promise<void>;
  /** Tells open pages the home list changed. */
  pingOverview: () => void;
  endSocket: (socket: AgentSocket, last: unknown, code?: number) => void;
  wake: () => void;
}

/**
 * A workspace's factories over HTTP: the engine's routes under
 * /api/sessions/factories, the owner's pages' under /api/browser/factories,
 * and GitHub's deliveries, which the Worker hands to /internal. Registered
 * before the interview routes, whose `:id` would take these paths.
 */
export function factoryRoutes(deps: Deps) {
  const { app, factories, baseUrl, sockets, agentSockets, blobs } = deps;
  const sessionSockets = deps.sessionSockets;
  const sessions = factories.sessions;
  const watchTag = (id: string) => `${FACTORY_WATCH}${id}`;
  const watching = (id: string) =>
    Boolean(agentSockets?.list(watchTag(id)).length);
  const relayOpen = (id: string) => (session: string) =>
    Boolean(sessionSockets?.relayOpen(id, session));
  const view = (id: string) =>
    factories.view(
      id,
      baseUrl,
      { watching: watching(id) },
      sessions.list(id, relayOpen(id)),
    );
  /** The whole view, which a page's socket gets when it opens. */
  const message = (id: string) =>
    JSON.stringify({ type: "factory", factory: view(id) });
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * Something changed. Within CHANGE_DEBOUNCE_MS its pages hear once, by a
   * new version, and refetch the view if theirs is older; the home list
   * refetches only if what it shows of the factory changed.
   */
  const changed = (id: string) => {
    if (pending.has(id)) return;
    pending.set(
      id,
      setTimeout(() => {
        pending.delete(id);
        try {
          if (!factories.has(id)) return;
          factories.refresh(id);
          const version = factories.bump(id);
          sockets.send(
            factoryPageTag(id),
            JSON.stringify({ type: "factory", id, version }),
          );
          if (factories.summaryMoved(id)) deps.pingOverview();
        } catch {
          /* deleted meanwhile */
        }
      }, CHANGE_DEBOUNCE_MS),
    );
  };
  const forget = (id: string) => {
    const timer = pending.get(id);
    if (timer !== undefined) clearTimeout(timer);
    pending.delete(id);
  };
  /** An event was queued: a waiting engine may have it now, or soon. */
  const queued = (id: string) => {
    deps.wake();
    changed(id);
  };
  const body = async (c: Context): Promise<Record<string, unknown>> =>
    ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const factory = (c: Context) => {
    const id = c.req.param("id")!;
    factories.kidOf(id);
    return id;
  };
  const grantOf = (c: Context, id: string) => {
    const kid = factories.kidOf(id);
    if (!kid) return { kid: null };
    const grants = factories.grants(id);
    const fp = c.req.query("fp");
    return {
      kid,
      wrapped: grants.find((grant) => grant.fp === fp)?.wrapped ?? null,
      grants: grants.map(({ fp: key, role }) => ({ fp: key, role })),
    };
  };
  const deleteBlobs = (keys: string[]) =>
    keys.length && blobs ? blobs.delete(keys).catch(() => undefined) : null;
  const sessionOf = (c: Context) =>
    SessionIdSchema.parse(c.req.param("session"));
  const toRelay = (id: string, session: string, message: ToRelay) =>
    Boolean(sessionSockets?.sendRelay(id, session, JSON.stringify(message)));
  /** Turns a session's streaming on for its pages (again: a new page catches up too). */
  const watchOn = (id: string, session: string) => {
    if (!sessionSockets?.viewers(id, session)) return;
    if (!sessions.hasContent(id, session)) return;
    toRelay(id, session, {
      type: "watch",
      on: true,
      from: sessions.snapshotLines(id, session),
    });
  };

  const isCoordinator = (id: string, session: string) => {
    try {
      return sessions.get(id, session, () => false).role === "coordinator";
    } catch {
      return false;
    }
  };
  /**
   * Hands the chat's waiting messages on (docs/factory.md, "The chat"). A
   * coordinator stopped with its relay connected gets them as its next
   * turn; one at work gets them when it stops; with none reachable they go
   * to the engine as `chat.message`, which resumes the coordinator's session
   * or starts one with the factory's memory and the chat's recent history.
   * Returns whether something was handed on.
   */
  const deliver = (id: string): boolean => {
    const waiting = factories.chat.undelivered(id);
    if (!waiting.length) return false;
    const coordinator = sessions.coordinator(id);
    const reachable =
      coordinator && !coordinator.disconnected && relayOpen(id)(coordinator.id);
    if (reachable && coordinator.state === "live") return false;
    if (reachable) {
      // Its next turn: the session is working again, with each message in.
      sessions.reply(id, coordinator.id, { text: waiting[0]!.text }, true);
      for (const entry of waiting)
        toRelay(id, coordinator.id, { type: "reply", text: entry.text });
      factories.chat.markDelivered(
        id,
        waiting.map((entry) => entry.id),
        "session",
      );
      return true;
    }
    // The engine was handed messages a moment ago and its coordinator hasn't
    // come up yet: these wait for that one's first stop.
    const handed = factories.chat.lastToEngine(id);
    const started = sessions.coordinatorStarted(id);
    if (
      handed &&
      Date.now() - Date.parse(handed) < CHAT_LIMITS.startingMs &&
      (!started || started < handed)
    )
      return false;
    factories.queue(id, "chat.message", {
      entries: waiting.map(({ id: entry, from, type, text, item, at }) => ({
        id: entry,
        from,
        type,
        text,
        item,
        at,
      })),
      recent: factories
        .recentChat(id)
        .filter((entry) => !waiting.some((one) => one.id === entry.id))
        .map(({ from, type, text, at }) => ({ from, type, text, at })),
      session: coordinator?.id ?? null,
    });
    factories.chat.markDelivered(
      id,
      waiting.map((entry) => entry.id),
      "engine",
    );
    deps.wake();
    return true;
  };

  /** What a session's relay said: a key event, or live lines for its pages. */
  const relayMessage = (id: string, session: string, data: string) => {
    let message: { type?: unknown; event?: unknown; from?: unknown };
    try {
      message = JSON.parse(data) as typeof message;
    } catch {
      return;
    }
    if (message.type === "lines") {
      const { from, lines } = message as { from?: unknown; lines?: unknown };
      if (
        !Number.isInteger(from) ||
        !Array.isArray(lines) ||
        !lines.every((line) => typeof line === "string") ||
        data.length > SESSION_LIMITS.relayMessage ||
        !sessions.hasContent(id, session)
      )
        return;
      sessionSockets?.sendViewers(
        id,
        session,
        JSON.stringify({ type: "lines", from, lines }),
      );
      return;
    }
    if (message.type === "partial") {
      // What the agent is typing, for the pages watching: never kept.
      const { text } = message as { text?: unknown };
      if (
        typeof text !== "string" ||
        data.length > SESSION_LIMITS.relayMessage ||
        !sessions.hasContent(id, session)
      )
        return;
      sessionSockets?.sendViewers(
        id,
        session,
        JSON.stringify({ type: "partial", text }),
      );
      return;
    }
    if (message.type !== "event") return;
    try {
      const applied = sessions.event(id, session, message.event);
      void deleteBlobs(applied.dropped);
      const event = message.event as { type?: unknown; lastMessage?: unknown };
      if (isCoordinator(id, session)) {
        // The coordinator's turn ended: its last words are its chat reply,
        // and what waited for it goes in now (or to the engine, if it ended).
        if (
          event.type === "session.stopped" &&
          typeof event.lastMessage === "string" &&
          event.lastMessage
        )
          factories.replied(id, session, event.lastMessage);
        if (event.type === "session.stopped" || event.type === "session.ended")
          deliver(id);
      }
      const news = factories.news(id);
      if (applied.notify && news) void deps.notify();
      changed(id);
    } catch (error) {
      // The relay carries on regardless; it may log why.
      sessionSockets?.sendRelay(
        id,
        session,
        JSON.stringify({
          type: "error",
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };
  const relayClosed = (id: string, session: string) => {
    if (!factories.has(id) || sessionSockets?.relayOpen(id, session)) return;
    sessions.disconnected(id, session);
    // A coordinator gone: what waits for it goes to the engine instead.
    if (isCoordinator(id, session)) deliver(id);
    factories.refresh(id);
    changed(id);
  };
  const viewerOpened = (id: string, session: string) => watchOn(id, session);
  const viewerClosed = (id: string, session: string) => {
    if (sessionSockets?.viewers(id, session)) return;
    toRelay(id, session, { type: "watch", on: false });
  };

  /** The engine's batch: events it hasn't acknowledged, and its cursor. */
  const batch = (id: string, at = Date.now()) => {
    const events = factories.pending(id, new Date(at).toISOString());
    return {
      type: "events",
      cursor: events.at(-1)?.id ?? factories.cursor(id),
      events,
    };
  };
  /** Settles a waiting engine's socket; returns when it next needs a look. */
  const review = (socket: AgentSocket, now: number): number | null => {
    const id = socket.watch.sessionId.slice(FACTORY_WATCH.length);
    if (!factories.has(id)) {
      deps.endSocket(
        socket,
        { type: "deleted", message: "Factory not found" },
        4404,
      );
      return null;
    }
    const ready = batch(id, now);
    if (ready.events.length || socket.watch.deadline <= now) {
      deps.endSocket(socket, ready);
      return null;
    }
    const next = factories.nextAvailable(id, new Date(now).toISOString());
    return next === null
      ? socket.watch.deadline
      : Math.min(next, socket.watch.deadline);
  };
  const ackFrom = (id: string, raw: string | undefined) => {
    if (raw === undefined || raw === "") return;
    factories.ack(id, Number(raw));
  };

  // ------------------------------------------------------------ the engine

  app.get("/api/sessions/factories", (c) =>
    c.json({ factories: factories.summaries(baseUrl) }),
  );
  app.post("/api/sessions/factories", async (c) => {
    const { id, created } = factories.create(await body(c));
    if (created) changed(id);
    return c.json({ ...view(id), created });
  });
  app.get("/api/sessions/factories/:id", (c) => c.json(view(factory(c))));
  app.delete("/api/sessions/factories/:id", async (c) => {
    const id = factory(c);
    const { hookId, blobs: keys } = factories.delete(id);
    forget(id);
    await deleteBlobs(keys);
    for (const socket of agentSockets?.list(watchTag(id)) ?? [])
      deps.endSocket(
        socket,
        { type: "deleted", message: "Factory not found" },
        4404,
      );
    sockets.closeSession?.(factoryPageTag(id));
    sessionSockets?.closeFactory(id);
    deps.pingOverview();
    // The Worker forgets the webhook's address.
    return c.json({ ok: true, id, hookId });
  });
  app.get("/api/sessions/factories/:id/grant", (c) =>
    c.json(grantOf(c, factory(c))),
  );
  app.put("/api/sessions/factories/:id/state", async (c) => {
    const id = factory(c);
    const { pushedAt, notify, waiting } = factories.push(
      id,
      await c.req.json(),
    );
    if (notify) void deps.notify();
    void deleteBlobs(factories.unusedBlobs(id));
    changed(id);
    return c.json({ ok: true, pushedAt, waiting, notified: notify });
  });
  app.put("/api/sessions/factories/:id/gates/:gate", async (c) => {
    const id = factory(c);
    const input = await body(c);
    if (input.id !== undefined && input.id !== c.req.param("gate"))
      throw new Error("The gate's id doesn't match its URL");
    const { notify } = factories.upsertGate(id, {
      ...input,
      id: c.req.param("gate"),
    });
    if (notify) void deps.notify();
    changed(id);
    return c.json({ ok: true, notified: notify });
  });
  app.post("/api/sessions/factories/:id/blobs/missing", async (c) => {
    const id = factory(c);
    const input = await body(c);
    const ids = Array.isArray(input.ids) ? input.ids.map(String) : [];
    return c.json({ missing: factories.missingBlobs(id, ids.slice(0, 1_000)) });
  });
  // In production the Worker answers this route itself and streams the
  // file to the bucket (src/worker/factoryBlobs.ts), asking the hub only
  // through the /internal routes below; this one serves a hub without a
  // Worker in front, as the tests' does.
  app.put("/api/sessions/factories/:id/blobs/:blob", async (c) => {
    const id = factory(c);
    if (!blobs)
      return c.json(
        { error: "This deployment has no file storage (the BLOBS bucket)" },
        501,
      );
    const blobId = BlobIdSchema.parse(c.req.param("blob"));
    const contentType = BlobTypeSchema.parse(
      (c.req.header("content-type") ?? "").split(";")[0]!.trim(),
    );
    const declared = Number(c.req.header("content-length") ?? NaN);
    if (Number.isFinite(declared)) factories.checkBlob(id, declared);
    if (factories.blob(id, blobId)) return c.json({ ok: true, id: blobId });
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    factories.checkBlob(id, bytes.length);
    const kid = factories.kidOf(id);
    const sealedWith = sealedBlobKid(bytes);
    if (kid && sealedWith !== kid)
      throw new Error(
        "This factory is encrypted: a file must be sealed with its key",
      );
    if (!kid && sealedWith)
      throw new Error("This factory isn't encrypted; send the file as it is");
    await blobs.put(blobKey(id, blobId), bytes, contentType);
    factories.addBlob(id, blobId, contentType, bytes.length);
    return c.json({ ok: true, id: blobId, size: bytes.length });
  });
  app.get("/api/sessions/factories/:id/ranking", (c) => {
    const id = factory(c);
    const v = view(id);
    return c.json({ stages: v.order, owner: v.owner.ranking });
  });
  app.post("/api/sessions/factories/:id/line", async (c) => {
    const id = factory(c);
    const line = factories.setLine(id, await body(c));
    queued(id);
    return c.json(line);
  });
  app.get("/api/sessions/factories/:id/events", (c) => {
    const id = factory(c);
    ackFrom(id, c.req.query("ack"));
    factories.seen(id);
    return c.json(batch(id));
  });
  app.post("/api/sessions/factories/:id/ack", async (c) => {
    const id = factory(c);
    factories.ack(id, Number((await body(c)).cursor));
    return c.json({ ok: true, cursor: factories.cursor(id) });
  });
  // `kim factory wait`: a socket the Durable Object hibernates until an
  // event comes or the wait times out; the newest engine's wait wins.
  app.get("/api/sessions/factories/:id/socket", (c) => {
    if (!agentSockets)
      return c.json({ error: "Sockets are not available here" }, 501);
    const id = factory(c);
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket")
      return c.json({ error: "Expected a WebSocket" }, 426);
    ackFrom(id, c.req.query("ack"));
    factories.seen(id);
    for (const socket of agentSockets.list(watchTag(id)))
      deps.endSocket(
        socket,
        {
          type: "replaced",
          message: "Replaced by a newer wait on this factory",
        },
        4409,
      );
    const raw = Number(c.req.query("timeout") ?? WAIT_DEFAULT_MS);
    const timeout = Number.isFinite(raw)
      ? Math.min(Math.max(raw, 0), WAIT_MAX_MS)
      : WAIT_DEFAULT_MS;
    const { response } = agentSockets.accept({
      sessionId: watchTag(id),
      mode: "factory",
      idle: 0,
      deadline: Date.now() + timeout,
    });
    deps.wake();
    return response;
  });
  // `kim factory relay`: the session's one socket, idle (and hibernating)
  // unless the owner has it open; the newest relay of a session wins.
  app.get("/api/sessions/factories/:id/sessions/:session/relay", (c) => {
    if (!sessionSockets)
      return c.json({ error: "Sockets are not available here" }, 501);
    const id = factory(c);
    const session = sessionOf(c);
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket")
      return c.json({ error: "Expected a WebSocket" }, 426);
    sessionSockets.closeRelays(
      id,
      session,
      JSON.stringify({
        type: "replaced",
        message: "Replaced by a newer relay of this session",
      } satisfies ToRelay),
      4409,
    );
    const response = sessionSockets.acceptRelay(id, session);
    sessions.connected(id, session);
    factories.refresh(id);
    watchOn(id, session);
    changed(id);
    return response;
  });
  // The engine wakes the coordinator: no owner's message, something to look at.
  app.post("/api/sessions/factories/:id/chat", async (c) => {
    const id = factory(c);
    const entry = factories.wake(id, await body(c));
    deliver(id);
    changed(id);
    return c.json({ ok: true, id: entry.id });
  });
  app.post("/api/sessions/factories/:id/webhook", (c) => {
    const id = factory(c);
    const { hookId, secret, previous } = factories.setHook(id);
    changed(id);
    return c.json({
      hookId,
      previous,
      url: `${baseUrl}/hooks/github/${hookId}`,
      secret,
      contentType: "json",
      events: GITHUB_EVENTS,
    });
  });
  app.delete("/api/sessions/factories/:id/webhook", (c) => {
    const id = factory(c);
    const hookId = factories.clearHook(id);
    changed(id);
    return c.json({ ok: true, hookId });
  });

  // ------------------------------------------------------------ the owner

  app.get("/api/browser/factories", (c) =>
    c.json({ factories: factories.summaries(baseUrl) }),
  );
  app.get("/api/browser/factories/:id", (c) => c.json(view(factory(c))));
  app.get("/api/browser/factories/:id/grant", (c) =>
    c.json(grantOf(c, factory(c))),
  );
  app.post("/api/browser/factories/:id/ranking", async (c) => {
    const id = factory(c);
    const ranking = factories.setRanking(id, await body(c));
    queued(id);
    return c.json(ranking);
  });
  app.post("/api/browser/factories/:id/line", async (c) => {
    const id = factory(c);
    const line = factories.setLine(id, await body(c));
    queued(id);
    return c.json(line);
  });
  app.post("/api/browser/factories/:id/parallel", async (c) => {
    const id = factory(c);
    const parallel = factories.setParallel(id, await body(c));
    queued(id);
    return c.json(parallel);
  });
  app.post("/api/browser/factories/:id/deploy", async (c) => {
    const id = factory(c);
    await body(c); // nothing in it; read so the request ends cleanly
    const deploy = factories.requestDeploy(id);
    queued(id);
    return c.json(deploy);
  });
  app.post("/api/browser/factories/:id/fixes", async (c) => {
    const id = factory(c);
    const fix = factories.requestFix(id, await body(c));
    queued(id);
    return c.json(fix);
  });
  app.post("/api/browser/factories/:id/gates/:gate/comments", async (c) => {
    const id = factory(c);
    const comment = factories.addComment(
      id,
      c.req.param("gate"),
      await body(c),
    );
    changed(id);
    return c.json(comment);
  });
  app.delete(
    "/api/browser/factories/:id/gates/:gate/comments/:comment",
    (c) => {
      const id = factory(c);
      factories.deleteComment(id, c.req.param("gate"), c.req.param("comment"));
      changed(id);
      return c.json({ ok: true });
    },
  );
  app.post("/api/browser/factories/:id/gates/:gate/decision", async (c) => {
    const id = factory(c);
    const decision = factories.decide(id, c.req.param("gate"), await body(c));
    queued(id);
    return c.json(decision);
  });
  app.delete("/api/browser/factories/:id/gates/:gate/decision", (c) => {
    const id = factory(c);
    factories.undo(id, c.req.param("gate"));
    queued(id);
    return c.json({ ok: true });
  });
  // The factory chat: the owner's message, and their confirms of the
  // coordinator's drafts and proposals, which only the engine carries out.
  app.post("/api/browser/factories/:id/chat", async (c) => {
    const id = factory(c);
    const entry = factories.say(id, await body(c));
    deliver(id);
    changed(id);
    return c.json(factories.chat.get(id, entry.id) ?? entry);
  });
  app.post("/api/browser/factories/:id/drafts/:draft/confirm", async (c) => {
    const id = factory(c);
    await body(c);
    const confirmed = factories.confirmDraft(id, c.req.param("draft"));
    queued(id);
    return c.json(confirmed);
  });
  app.post(
    "/api/browser/factories/:id/proposals/:proposal/confirm",
    async (c) => {
      const id = factory(c);
      await body(c);
      const confirmed = factories.confirmProposal(id, c.req.param("proposal"));
      queued(id);
      return c.json(confirmed);
    },
  );
  // The owner answers a session: a permission request, or a stopped turn.
  app.post(
    "/api/browser/factories/:id/sessions/:session/approval",
    async (c) => {
      const id = factory(c);
      const session = sessionOf(c);
      const answer = sessions.approve(
        id,
        session,
        await body(c),
        relayOpen(id)(session),
      );
      toRelay(id, session, answer);
      factories.refresh(id);
      changed(id);
      return c.json({ ok: true, requestId: answer.requestId });
    },
  );
  app.post("/api/browser/factories/:id/sessions/:session/reply", async (c) => {
    const id = factory(c);
    const session = sessionOf(c);
    toRelay(
      id,
      session,
      sessions.reply(id, session, await body(c), relayOpen(id)(session)),
    );
    changed(id);
    return c.json({ ok: true });
  });
  // A file as stored: sealed bytes the page opens, never a page on this site.
  // In production the Worker serves it from the bucket (src/worker/factoryBlobs.ts).
  app.get("/api/browser/factories/:id/blobs/:blob", async (c) => {
    const id = factory(c);
    const blobId = c.req.param("blob");
    const known = factories.blob(id, blobId);
    const stored = known && blobs ? await blobs.get(blobKey(id, blobId)) : null;
    if (!known || !stored) throw new Error("File not found");
    return new Response(stored, {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": "attachment",
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox",
        "x-kim-content-type": known.contentType,
        "x-kim-sealed": factories.kidOf(id) ? "1" : "0",
        // Ids are hashes of the files: one never changes.
        "cache-control": "private, max-age=31536000, immutable",
      },
    });
  });

  // ------------------------------------------------- the Worker, for files

  // A file's bytes go between the Worker and the bucket, never through the
  // Durable Object: it asks here first (no body), then records the file.
  const sizeOf = (c: Context) => {
    const size = Number(c.req.query("size"));
    if (!Number.isSafeInteger(size) || size < 0)
      throw new Error("Give the file's size in bytes");
    return size;
  };
  app.get("/internal/factories/:id/blobs/:blob/check", (c) => {
    const id = factory(c);
    const blobId = BlobIdSchema.parse(c.req.param("blob"));
    const size = sizeOf(c);
    const kid = factories.kidOf(id);
    if (factories.blob(id, blobId)) return c.json({ stored: true, kid });
    factories.checkBlob(id, size);
    return c.json({ stored: false, kid });
  });
  app.post("/internal/factories/:id/blobs/:blob", (c) => {
    const id = factory(c);
    const blobId = BlobIdSchema.parse(c.req.param("blob"));
    const contentType = BlobTypeSchema.parse(c.req.query("type"));
    const size = sizeOf(c);
    if (!factories.blob(id, blobId)) {
      factories.checkBlob(id, size);
      factories.addBlob(id, blobId, contentType, size);
    }
    return c.json({ ok: true, id: blobId, size });
  });
  app.get("/internal/factories/:id/blobs/:blob", (c) => {
    const id = factory(c);
    const known = factories.blob(id, c.req.param("blob"));
    if (!known) throw new Error("File not found");
    return c.json({ ...known, sealed: Boolean(factories.kidOf(id)) });
  });

  // ---------------------------------------------------------------- GitHub

  // A delivery, handed over by the Worker as GitHub sent it.
  app.post("/internal/factories/hooks/:hook", async (c) => {
    const found = factories.byHook(c.req.param("hook"));
    if (!found) return c.json({ error: "Not found" }, 404);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.length > HOOK_MAX_BYTES)
      return c.json({ error: "Too large" }, 413);
    if (
      !(await verifySignature(
        found.secret,
        bytes,
        c.req.header("x-hub-signature-256"),
      ))
    )
      return c.json({ error: "Bad signature" }, 401);
    const name = c.req.header("x-github-event") ?? "";
    const delivery = c.req.header("x-github-delivery") ?? null;
    if (!factories.delivered(found.id, name, delivery))
      return c.json({ ok: true, duplicate: true });
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return c.json(
        { error: "Expected JSON (content type application/json)" },
        400,
      );
    }
    const event = githubEvent(name, parsed);
    if (!event) return c.json({ ok: true, ignored: name });
    // CI sends bursts: each waits for the burst's first to settle, so a
    // waiting engine wakes once for all of them (the alarm hands it over).
    factories.queue(found.id, event.type, event.payload, {
      delivery,
      availableAt: factories.githubAvailableAt(found.id, GITHUB_SETTLE_MS),
    });
    deps.wake();
    return c.json({ ok: true, queued: event.type });
  });

  return {
    review,
    message,
    has: (id: string) => factories.has(id),
    hasSession: (id: string, session: string) => {
      try {
        sessions.get(id, session, () => false);
        return true;
      } catch {
        return false;
      }
    },
    relayMessage,
    relayClosed,
    viewerOpened,
    viewerClosed,
    isFactoryWatch: (sessionId: string) => sessionId.startsWith(FACTORY_WATCH),
  };
}
