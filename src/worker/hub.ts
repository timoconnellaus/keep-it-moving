import { DurableObject } from "cloudflare:workers";
import {
  createHub,
  RESPONDENT_HEADER,
  sameSite,
  type AgentSocket,
  type AgentWatch,
  type SharedMultica,
} from "../server/hub.js";
import { EMBED_HEADER } from "../server/embeds.js";
import { factoryPageTag, type BlobStore } from "../server/factoryRoutes.js";
import { durableObjectSql } from "../server/sql.js";
import { InterviewStore } from "../server/store.js";
import type { Env } from "./env.js";
import { hubFor, WORKSPACE_HEADER } from "./hubs.js";
import { linkedEmails } from "./links.js";
import { pushLinked, webPush } from "./push.js";

/**
 * One user's workspace, in one SQLite-backed Durable Object: their
 * interviews, agent keys and devices. Browser sockets hibernate, tagged with
 * their session id, or `respondent:<id>` for an assignee's page; an embedded
 * page's carries `embed:<id>` as well as the session id. Agents'
 * sockets, tagged `agent:<id>`, hibernate too, carrying what they wait for;
 * the object's one alarm wakes it when a wait's batch or timeout is due.
 * `kim inbox wait` sockets, tagged `inbox`, wait for word from the hubs of
 * people who sent this user an interview.
 */
export class InterviewHub extends DurableObject<Env> {
  private readonly hub: ReturnType<typeof createHub>;
  /** Whose workspace this is, as the Worker's requests say; kept for pushes. */
  private workspace: string | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = durableObjectSql(ctx.storage);
    // The CLI's keepalive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
    this.hub = createHub({
      store: new InterviewStore(sql),
      sql,
      baseUrl: env.PUBLIC_URL,
      push: webPush(env),
      // Linked logins are one account: one Multica connection between them.
      linkedMultica: {
        find: async () => {
          const workspace = await this.workspaceEmail();
          if (!workspace) return null;
          for (const email of (await linkedEmails(env, workspace)).slice(1)) {
            const response = await hubFor(env, email)
              .fetch("https://hub/internal/multica")
              .catch(() => null);
            if (!response?.ok) continue;
            const { account } = (await response.json()) as {
              account: SharedMultica | null;
            };
            if (account) return account;
          }
          return null;
        },
        clear: async () => {
          const workspace = await this.workspaceEmail();
          if (!workspace) return;
          for (const email of (await linkedEmails(env, workspace)).slice(1))
            await hubFor(env, email)
              .fetch("https://hub/internal/multica", { method: "DELETE" })
              .catch(() => null);
        },
      },
      wake: {
        secretKey: env.MULTICA_SECRET_KEY,
        fetch: (input, init) => fetch(input, init),
        waitUntil: (promise) => ctx.waitUntil(promise),
      },
      blobs: env.BLOBS ? r2Blobs(env.BLOBS, ctx.id.toString()) : undefined,
      inboxSockets: {
        accept: () => {
          const [client, server] = Object.values(new WebSocketPair()) as [
            WebSocket,
            WebSocket,
          ];
          ctx.acceptWebSocket(server, [INBOX]);
          return new Response(null, { status: 101, webSocket: client });
        },
        send: (data) => {
          for (const socket of ctx.getWebSockets(INBOX))
            try {
              socket.send(data);
            } catch {
              /* closing */
            }
        },
      },
      // One person's linked accounts hear each other's news.
      pushLinked: async (skip) => {
        const workspace = await this.workspaceEmail();
        if (workspace) await pushLinked(env, workspace, skip);
      },
      // The assignee's agent may be signed in as any account linked to theirs.
      pingInbox: (assignee, token) =>
        ctx.waitUntil(
          linkedEmails(env, assignee)
            .then((emails) =>
              Promise.all(
                emails.map((email) =>
                  hubFor(env, email).fetch("https://hub/internal/inbox/ping", {
                    method: "POST",
                    body: JSON.stringify({ token }),
                  }),
                ),
              ),
            )
            .catch(() => undefined),
        ),
      sockets: {
        send: (sessionId, data) => {
          for (const socket of ctx.getWebSockets(sessionId))
            try {
              socket.send(data);
            } catch {
              /* closing */
            }
        },
        sendRespondent: (sessionId, data) => {
          for (const socket of ctx.getWebSockets(respondentTag(sessionId)))
            try {
              socket.send(data);
            } catch {
              /* closing */
            }
        },
        closeRespondents: (sessionId) => {
          for (const socket of ctx.getWebSockets(respondentTag(sessionId)))
            try {
              socket.close(1008, "No longer shared with you");
            } catch {
              /* closing */
            }
        },
        // List changes are the owner's business only.
        sendAll: (data) => {
          for (const socket of ctx.getWebSockets())
            if (
              !ctx
                .getTags(socket)
                .some(
                  (tag) =>
                    tag.startsWith("respondent:") ||
                    tag.startsWith(EMBED) ||
                    tag.startsWith(AGENT) ||
                    tag.startsWith(RELAY) ||
                    tag.startsWith(VIEWER) ||
                    tag === INBOX,
                )
            )
              try {
                socket.send(data);
              } catch {
                /* closing */
              }
        },
        closeEmbeds: (sessionId) => {
          for (const socket of ctx.getWebSockets(embedTag(sessionId)))
            try {
              socket.close(1008, "Embed link revoked");
            } catch {
              /* closing */
            }
        },
        closeSession: (sessionId) => {
          for (const tag of [sessionId, respondentTag(sessionId)])
            for (const socket of ctx.getWebSockets(tag))
              try {
                socket.close(4404, "Interview deleted");
              } catch {
                /* closing */
              }
        },
      },
      sessionSockets: {
        acceptRelay: (factory, session) => {
          const [client, server] = Object.values(new WebSocketPair()) as [
            WebSocket,
            WebSocket,
          ];
          ctx.acceptWebSocket(server, [
            relayTag(factory, session),
            `${RELAYS}${factory}`,
          ]);
          return new Response(null, { status: 101, webSocket: client });
        },
        relayOpen: (factory, session) =>
          open(ctx.getWebSockets(relayTag(factory, session))).length > 0,
        sendRelay: (factory, session, data) => {
          let sent = false;
          for (const socket of open(
            ctx.getWebSockets(relayTag(factory, session)),
          ))
            try {
              socket.send(data);
              sent = true;
            } catch {
              /* closing */
            }
          return sent;
        },
        closeRelays: (factory, session, data, code) => {
          for (const socket of ctx.getWebSockets(relayTag(factory, session)))
            try {
              socket.send(data);
              socket.close(code, "Replaced");
            } catch {
              /* closing */
            }
        },
        viewers: (factory, session) =>
          open(ctx.getWebSockets(viewerTag(factory, session))).length,
        sendViewers: (factory, session, data) => {
          for (const socket of open(
            ctx.getWebSockets(viewerTag(factory, session)),
          ))
            try {
              socket.send(data);
            } catch {
              /* closing */
            }
        },
        closeFactory: (factory) => {
          for (const tag of [`${RELAYS}${factory}`, `${VIEWERS}${factory}`])
            for (const socket of ctx.getWebSockets(tag))
              try {
                socket.close(4404, "Factory deleted");
              } catch {
                /* closing */
              }
        },
      },
      agentSockets: {
        accept: (watch) => {
          const [client, server] = Object.values(new WebSocketPair()) as [
            WebSocket,
            WebSocket,
          ];
          ctx.acceptWebSocket(server, [agentTag(watch.sessionId)]);
          server.serializeAttachment(watch);
          return {
            socket: agentSocket(server),
            response: new Response(null, { status: 101, webSocket: client }),
          };
        },
        list: (sessionId) =>
          ctx
            .getWebSockets(
              sessionId === undefined ? undefined : agentTag(sessionId),
            )
            .filter(
              (socket) =>
                socket.readyState === WebSocket.OPEN &&
                ctx.getTags(socket).some((tag) => tag.startsWith(AGENT)),
            )
            .map(agentSocket),
        wakeAt: (time) =>
          void (time === null
            ? ctx.storage.deleteAlarm()
            : ctx.storage.setAlarm(time)),
      },
    });
  }

  /** This workspace's email, remembered from the Worker's requests. */
  private async workspaceEmail(): Promise<string | undefined> {
    this.workspace ??= await this.ctx.storage.get<string>(WORKSPACE_KEY);
    return this.workspace;
  }

  override async fetch(request: Request): Promise<Response> {
    const workspace = request.headers.get(WORKSPACE_HEADER);
    if (workspace && workspace !== this.workspace) {
      this.workspace = workspace;
      await this.ctx.storage.put(WORKSPACE_KEY, workspace);
    }
    const factory = new URL(request.url).pathname.match(
      /^\/ws\/factories\/([^/]+)$/,
    );
    if (factory) return this.factorySocket(request, factory[1]!);
    const viewed = new URL(request.url).pathname.match(
      /^\/ws\/factories\/([^/]+)\/sessions\/([^/]+)$/,
    );
    if (viewed)
      return this.sessionSocket(
        request,
        viewed[1]!,
        decodeURIComponent(viewed[2]!),
      );
    const socket = new URL(request.url).pathname.match(/^\/ws\/([^/]+)$/);
    if (!socket) return this.hub.app.fetch(request);
    // WebSockets skip CORS, so check the page opening one is our own. An
    // embed's page may sit in another site's sandboxed frame; its link is
    // the credential (checked below), and it carries no cookie to forge with.
    if (request.headers.get(EMBED_HEADER) === null && !sameSite(request))
      return new Response("Cross-site socket refused", { status: 403 });
    if (request.headers.get("upgrade") !== "websocket")
      return new Response("Expected a WebSocket", { status: 426 });
    // An assignee listens to their one interview, never the list.
    const respondent = request.headers.get(RESPONDENT_HEADER);
    if (
      respondent !== null &&
      !this.hub.respondentMayUse(socket[1]!, respondent)
    )
      return new Response("Not shared with you", { status: 403 });
    // An embed listens to its one interview, while its link still works.
    const embed = request.headers.get(EMBED_HEADER);
    if (embed !== null && !(await this.hub.embedMayUse(socket[1]!, embed)))
      return new Response("This embed link no longer works", { status: 403 });
    // The home page listens for list changes only; tokens are never this short.
    let sessionId = "overview";
    if (socket[1] !== "overview")
      try {
        sessionId = this.hub.tokenSession(socket[1]!);
      } catch {
        return new Response("Session not found", { status: 404 });
      }
    // Tabs are few; a script opening thousands only costs us.
    const tag = respondent === null ? sessionId : respondentTag(sessionId);
    if (
      this.ctx.getWebSockets(tag).length >= SOCKETS_PER_PAGE ||
      this.ctx.getWebSockets().length >= SOCKETS_PER_HUB
    )
      return new Response("Too many open pages", { status: 429 });
    const [client, server] = Object.values(new WebSocketPair()) as [
      WebSocket,
      WebSocket,
    ];
    this.ctx.acceptWebSocket(
      server,
      embed === null ? [tag] : [tag, embedTag(sessionId)],
    );
    if (sessionId !== "overview")
      server.send(this.hub.stateMessage(sessionId, respondent !== null));
    return new Response(null, { status: 101, webSocket: client });
  }

  /** A factory's page listens for its state; only the owner's pages. */
  private factorySocket(request: Request, id: string): Response {
    if (!sameSite(request))
      return new Response("Cross-site socket refused", { status: 403 });
    if (request.headers.get("upgrade") !== "websocket")
      return new Response("Expected a WebSocket", { status: 426 });
    if (request.headers.get(RESPONDENT_HEADER) !== null)
      return new Response("Not shared with you", { status: 403 });
    if (!this.hub.hasFactory(id))
      return new Response("Factory not found", { status: 404 });
    const tag = factoryPageTag(id);
    if (
      this.ctx.getWebSockets(tag).length >= SOCKETS_PER_PAGE ||
      this.ctx.getWebSockets().length >= SOCKETS_PER_HUB
    )
      return new Response("Too many open pages", { status: 429 });
    const [client, server] = Object.values(new WebSocketPair()) as [
      WebSocket,
      WebSocket,
    ];
    this.ctx.acceptWebSocket(server, [tag]);
    server.send(this.hub.factoryMessage(id));
    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * A session page streams the session live while it is open: the first
   * page turns its relay's streaming on, and the last to close turns it off.
   */
  private sessionSocket(
    request: Request,
    factory: string,
    session: string,
  ): Response {
    if (!sameSite(request))
      return new Response("Cross-site socket refused", { status: 403 });
    if (request.headers.get("upgrade") !== "websocket")
      return new Response("Expected a WebSocket", { status: 426 });
    if (request.headers.get(RESPONDENT_HEADER) !== null)
      return new Response("Not shared with you", { status: 403 });
    if (!this.hub.hasSession(factory, session))
      return new Response("Session not found", { status: 404 });
    const tag = viewerTag(factory, session);
    if (
      this.ctx.getWebSockets(tag).length >= SOCKETS_PER_PAGE ||
      this.ctx.getWebSockets().length >= SOCKETS_PER_HUB
    )
      return new Response("Too many open pages", { status: 429 });
    const [client, server] = Object.values(new WebSocketPair()) as [
      WebSocket,
      WebSocket,
    ];
    this.ctx.acceptWebSocket(server, [tag, `${VIEWERS}${factory}`]);
    this.hub.viewerOpened(factory, session);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** A waiting agent's batch or timeout is due. */
  override async alarm(): Promise<void> {
    this.hub.wake();
  }

  override webSocketMessage(
    socket: WebSocket,
    message: string | ArrayBuffer,
  ): void {
    // Pages and agents only listen; they write through the HTTP API. A
    // session's relay talks: its key events, and live lines while watched.
    const relay = sessionOf(this.ctx.getTags(socket), RELAY);
    if (relay && typeof message === "string")
      this.hub.relayMessage(relay.factory, relay.session, message);
  }

  override webSocketError(socket: WebSocket): void {
    this.webSocketClose(socket, 1011);
  }

  override webSocketClose(socket: WebSocket, code: number): void {
    try {
      // A reserved code only reports how the socket ended; sending one throws.
      socket.close(RESERVED_CLOSE_CODES.has(code) ? 1000 : code);
    } catch {
      /* already closed */
    }
    const tags = this.ctx.getTags(socket);
    const agent = tags.find((tag) => tag.startsWith(AGENT));
    if (agent) this.hub.agentSocketClosed(agent.slice(AGENT.length));
    const relay = sessionOf(tags, RELAY);
    if (relay) this.hub.relayClosed(relay.factory, relay.session);
    const viewer = sessionOf(tags, VIEWER);
    if (viewer) this.hub.viewerClosed(viewer.factory, viewer.session);
  }
}

/**
 * Open sockets on one interview's page (or the list) as one viewer, and on
 * the whole workspace, agents' included.
 */
const SOCKETS_PER_PAGE = 50;
/** Close codes a peer may report but no endpoint may send (RFC 6455, 7.4.1). */
const RESERVED_CLOSE_CODES = new Set([1004, 1005, 1006, 1015]);
const SOCKETS_PER_HUB = 1_000;

const WORKSPACE_KEY = "workspace";
const respondentTag = (sessionId: string) => `respondent:${sessionId}`;
const EMBED = "embed:";
const embedTag = (sessionId: string) => `${EMBED}${sessionId}`;
const INBOX = "inbox";
const AGENT = "agent:";
const agentTag = (sessionId: string) => `${AGENT}${sessionId}`;
/** A factory session's relay, and the pages open on it; by factory too, to end them all. */
const RELAY = "relay:";
const RELAYS = "relays:";
const VIEWER = "session-view:";
const VIEWERS = "session-views:";
const relayTag = (factory: string, session: string) =>
  `${RELAY}${factory}:${session}`;
const viewerTag = (factory: string, session: string) =>
  `${VIEWER}${factory}:${session}`;
/** The factory (a UUID, without colons) and session a tag names. */
function sessionOf(
  tags: string[],
  prefix: string,
): { factory: string; session: string } | null {
  const tag = tags.find((known) => known.startsWith(prefix));
  if (!tag) return null;
  const rest = tag.slice(prefix.length);
  const cut = rest.indexOf(":");
  return cut < 0
    ? null
    : { factory: rest.slice(0, cut), session: rest.slice(cut + 1) };
}
const open = (sockets: WebSocket[]) =>
  sockets.filter((socket) => socket.readyState === WebSocket.OPEN);

/**
 * Factories' files in R2, under this workspace's Durable Object id, so no
 * two workspaces' keys meet.
 */
function r2Blobs(bucket: R2Bucket, workspace: string): BlobStore {
  const key = (name: string) => `${workspace}/${name}`;
  return {
    async put(name, bytes, contentType) {
      await bucket.put(key(name), bytes, { httpMetadata: { contentType } });
    },
    async get(name) {
      const found = await bucket.get(key(name));
      return found ? found.body : null;
    },
    async delete(names) {
      for (let start = 0; start < names.length; start += 1_000)
        await bucket.delete(names.slice(start, start + 1_000).map(key));
    },
  };
}

const agentSocket = (socket: WebSocket): AgentSocket => ({
  watch: socket.deserializeAttachment() as AgentWatch,
  send: (data) => socket.send(data),
  close: (code, reason) => socket.close(code, reason),
});
