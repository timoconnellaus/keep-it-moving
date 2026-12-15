import {
  createHub,
  type AgentSocket,
  type AgentWatch,
  type BrowserSockets,
  type PushSender,
  type LinkedMultica,
  type WakeOptions,
} from "../../src/server/hub.js";
import { InterviewStore } from "../../src/server/store.js";
import { nodeSql } from "./nodeSql.js";

export interface Injected {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  json(): any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** The hub with a node:sqlite store, in the shape the old Fastify tests used. */
export function hubHarness(
  options: {
    path?: string;
    sockets?: BrowserSockets;
    push?: { publicKey: string; send: PushSender };
    wake?: WakeOptions;
    pushLinked?: (skip: string[]) => Promise<void>;
    linkedMultica?: LinkedMultica;
  } = {},
) {
  const sql = nodeSql(options.path);
  const store = new InterviewStore(sql);
  const agents = fakeAgentSockets(() => hub);
  const inbox = fakeInboxSockets();
  /** Who the hub told that an interview sent to them changed. */
  const pings: Array<{ assignee: string; token: string }> = [];
  const hub = createHub({
    store,
    sql,
    baseUrl: "https://interviewer.test",
    push: options.push,
    wake: options.wake,
    pushLinked: options.pushLinked,
    linkedMultica: options.linkedMultica,
    agentSockets: agents,
    inboxSockets: inbox,
    // One hub stands in for the assignee's too: the ping reaches its own sockets.
    pingInbox: (assignee, token) => {
      pings.push({ assignee, token });
      inbox.send(JSON.stringify({ type: "changed", interview: token }));
    },
    sockets: options.sockets ?? {
      send: () => undefined,
      sendAll: () => undefined,
    },
  });
  const inject = async (request: {
    method: string;
    url: string;
    payload?: unknown;
    headers?: Record<string, string>;
  }): Promise<Injected> => {
    const response = await hub.app.request(request.url, {
      method: request.method,
      headers: {
        ...(request.payload !== undefined
          ? { "content-type": "application/json" }
          : {}),
        ...request.headers,
      },
      ...(request.payload !== undefined
        ? { body: JSON.stringify(request.payload) }
        : {}),
    });
    const body = await response.text();
    return {
      statusCode: response.status,
      headers: Object.fromEntries(response.headers),
      body,
      json: () => JSON.parse(body),
    };
  };
  /**
   * Waits as the CLI does, over an agent socket (`mode` wait or next), and
   * answers like the old HTTP wait did: the batch, or next's result, with
   * 200; 409 when a newer watcher took over; the refusal when there was one.
   */
  const agentWait = async (
    sessionId: string,
    query = "",
    mode: "wait" | "next" = "wait",
    headers: Record<string, string> = {},
  ): Promise<Injected> => {
    const response = await hub.app.request(
      `/api/sessions/${sessionId}/socket?mode=${mode}${query ? `&${query}` : ""}`,
      { headers: { upgrade: "websocket", ...headers } },
    );
    const accepted = response.headers.get(ACCEPTED_SOCKET);
    if (!accepted) {
      const body = await response.text();
      return {
        statusCode: response.status,
        headers: Object.fromEntries(response.headers),
        body,
        json: () => JSON.parse(body),
      };
    }
    return socketResult(
      agents.all.find((each) => String(each.id) === accepted)!,
    );
  };
  return {
    app: { inject, fetch: hub.app.fetch, wait: agentWait },
    store,
    sql,
    hub,
    agents,
    inbox,
    pings,
  };
}

// How an agent socket ended, as the old HTTP wait answered: the batch, or
// next's result, with 200; 409 when a newer watcher took over.
export function socketResult(socket: FakeAgentSocket): Promise<Injected> {
  return new Promise((resolve) => {
    let last: { type: string; [key: string]: unknown } = { type: "closed" };
    socket.connect({
      send: (data) => (last = JSON.parse(data)),
      close: () => {
        const [statusCode, value] =
          last.type === "batch"
            ? [200, last.batch]
            : last.type === "next"
              ? [200, last.result]
              : [409, { error: last.message }];
        const body = JSON.stringify(value);
        resolve({
          statusCode,
          headers: {},
          body,
          json: () => JSON.parse(body),
        });
      },
    });
  });
}

/** An agent socket in memory: what the hub sent it, and whether it closed. */
export interface FakeAgentSocket extends AgentSocket {
  id: number;
  sent: string[];
  closed: { code: number; reason: string } | null;
  /** The messages so far, parsed. */
  messages(): any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** The client went away. */
  disconnect(): void;
  /** Hands later sends and the close to a real connection. */
  connect(peer: {
    send(data: string): void;
    close(code: number, reason: string): void;
  }): void;
}

/** `kim inbox wait` sockets in memory, connected over a real socket by serveHarness. */
function fakeInboxSockets() {
  const all: Array<{
    id: number;
    sent: string[];
    closed: boolean;
    peer: { send(data: string): void } | null;
  }> = [];
  return {
    all,
    accept() {
      const socket = {
        id: 1_000 + all.length,
        sent: [] as string[],
        closed: false,
        peer: null,
      };
      all.push(socket);
      return new Response(null, {
        headers: { [ACCEPTED_SOCKET]: String(socket.id) },
      });
    },
    send(data: string) {
      for (const socket of all)
        if (!socket.closed) {
          socket.sent.push(data);
          socket.peer?.send(data);
        }
    },
  };
}

/** Response header naming the socket an upgrade request was accepted as. */
export const ACCEPTED_SOCKET = "x-test-agent-socket";

/**
 * The hub's agent sockets without a network, standing in for hibernating
 * WebSockets; the alarm is a timer, so fake timers drive it.
 */
function fakeAgentSockets(hub: () => ReturnType<typeof createHub>) {
  const all: FakeAgentSocket[] = [];
  let alarm: ReturnType<typeof setTimeout> | null = null;
  const state = { alarmAt: null as number | null };
  return {
    all,
    state,
    accept(watch: AgentWatch) {
      let peer: Parameters<FakeAgentSocket["connect"]>[0] | null = null;
      const socket: FakeAgentSocket = {
        id: all.length + 1,
        watch,
        sent: [],
        closed: null,
        messages: () => socket.sent.map((data) => JSON.parse(data)),
        send(data) {
          if (socket.closed) throw new Error("Socket closed");
          socket.sent.push(data);
          peer?.send(data);
        },
        close(code, reason) {
          if (socket.closed) return;
          socket.closed = { code, reason };
          peer?.close(code, reason);
          // A real close reaches the host a moment later.
          queueMicrotask(() => hub().agentSocketClosed(watch.sessionId));
        },
        disconnect() {
          if (socket.closed) return;
          socket.closed = { code: 1006, reason: "" };
          hub().agentSocketClosed(watch.sessionId);
        },
        connect(next) {
          peer = next;
          for (const data of socket.sent) next.send(data);
          if (socket.closed)
            next.close(socket.closed.code, socket.closed.reason);
        },
      };
      all.push(socket);
      return {
        socket,
        response: new Response(null, {
          headers: { [ACCEPTED_SOCKET]: String(socket.id) },
        }),
      };
    },
    list(sessionId?: string) {
      return all.filter(
        (socket) =>
          !socket.closed &&
          (sessionId === undefined || socket.watch.sessionId === sessionId),
      );
    },
    wakeAt(time: number | null) {
      state.alarmAt = time;
      if (alarm) clearTimeout(alarm);
      alarm =
        time === null
          ? null
          : setTimeout(() => hub().wake(), Math.max(0, time - Date.now()));
    },
  };
}
