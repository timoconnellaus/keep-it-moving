import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { serve } from "@hono/node-server";
import { WebSocketServer } from "ws";
import { ACCEPTED_SOCKET, type hubHarness } from "./harness.js";

/**
 * The hub over real HTTP and WebSockets, without auth, as the CLI sees a
 * local Worker. `fetch` may wrap the hub's, to record or refuse requests.
 */
export async function serveHarness(
  harness: ReturnType<typeof hubHarness>,
  fetch: (request: Request) => Response | Promise<Response> = (request) =>
    harness.app.fetch(request),
) {
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const started = serve({ fetch, hostname: "127.0.0.1", port: 0 }, () =>
      resolve(started),
    );
  });
  // Node closes an idle connection after 5 s, and the CLI's fetch keeps its
  // socket for the next request. A CLI step that blocks longer than that
  // between requests (git, slow to start on a loaded Mac or in the factory's
  // checks sandbox) then sends on a socket the server is closing, and gets
  // ECONNRESET ("fetch failed"). A deployed Worker keeps it far longer.
  server.keepAliveTimeout = 60_000;
  const sockets = new WebSocketServer({ noServer: true });
  server.on(
    "upgrade",
    (request: IncomingMessage, raw: Duplex, head: Buffer) => {
      void (async () => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(request.headers))
          if (typeof value === "string") headers.set(name, value);
        const response = await fetch(
          new Request(`http://${request.headers.host}${request.url}`, {
            headers,
          }),
        );
        const id = Number(response.headers.get(ACCEPTED_SOCKET));
        const fake = harness.agents.all.find((socket) => socket.id === id);
        const inbox = harness.inbox.all.find((socket) => socket.id === id);
        const relay = harness.factorySessions.relays.find(
          (socket) => socket.id === id,
        );
        if (relay) {
          sockets.handleUpgrade(request, raw, head, (ws) => {
            ws.on("message", (data) => {
              const text = String(data);
              if (text === "ping") ws.send("pong");
              else harness.hub.relayMessage(relay.factory, relay.session, text);
            });
            ws.on("close", () => harness.factorySessions.dropRelay(relay));
            for (const data of relay.sent) ws.send(data);
            relay.peer = {
              send: (data) => ws.send(data),
              close: (code) => ws.close(code),
            };
          });
          return;
        }
        if (inbox) {
          sockets.handleUpgrade(request, raw, head, (ws) => {
            ws.on("message", (data) => {
              if (String(data) === "ping") ws.send("pong");
            });
            ws.on("close", () => {
              inbox.closed = true;
            });
            inbox.peer = { send: (data) => ws.send(data) };
          });
          return;
        }
        if (!fake) {
          raw.end(
            `HTTP/1.1 ${response.status} ${response.statusText || "Refused"}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`,
          );
          return;
        }
        sockets.handleUpgrade(request, raw, head, (ws) => {
          ws.on("message", (data) => {
            if (String(data) === "ping") ws.send("pong");
          });
          ws.on("close", () => fake.disconnect());
          fake.connect({
            send: (data) => ws.send(data),
            close: (code, reason) => ws.close(code, reason),
          });
        });
      })();
    },
  );
  const { port } = server.address() as AddressInfo;
  return {
    address: `http://127.0.0.1:${port}`,
    async close() {
      for (const client of sockets.clients) client.terminate();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
