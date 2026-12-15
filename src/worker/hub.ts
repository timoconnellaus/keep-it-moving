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

  /** A waiting agent's batch or timeout is due. */
  override async alarm(): Promise<void> {
    this.hub.wake();
  }

  override webSocketMessage(): void {
    // Pages and agents only listen; they write through the HTTP API.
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

const agentSocket = (socket: WebSocket): AgentSocket => ({
  watch: socket.deserializeAttachment() as AgentWatch,
  send: (data) => socket.send(data),
  close: (code, reason) => socket.close(code, reason),
});
