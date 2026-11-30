import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ZodError } from "zod";
import { REVIEW_PATH } from "./review.js";
import { REVIEW_PAGE } from "./reviewPage.js";
import type { ReviewStore } from "./reviewStore.js";

/**
 * The review's page and its API, served under /__kim/ on the app's own
 * local origin. The page acts for the user; the agent's routes, under
 * /__kim/api/agent/, need the token kim keeps in the review's state file.
 */

/** What the page shows about the app being reviewed. */
export interface ReviewInfo {
  /** Where the page starts in the app. */
  start: string;
  /** Routes the agent asked the user to look at. */
  routes: string[];
  /** The dev server's URL, and the command that started it, if kim did. */
  target: string;
  command: string | null;
  /** How a dev server kim started ended, if it has. */
  serverExited: string | null;
  /** The interview the review came from. */
  interview: { title: string; url: string } | null;
  /** What to call the agent: "Claude", "Codex", or null when kim can't tell. */
  agent: string | null;
}

export interface ReviewHandlerOptions {
  store: ReviewStore;
  /** The agent's token. */
  token: string;
  info: () => ReviewInfo;
}

const API = "/__kim/api/";
/** The longest an agent's wait is held before it asks again. */
const WAIT_MAX_MS = 60_000;

const json = (outgoing: ServerResponse, status: number, value: unknown) => {
  outgoing.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  outgoing.end(JSON.stringify(value));
};

function readBody(incoming: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 65_536) {
        reject(new Error("Too much to send at once."));
        incoming.destroy();
      } else chunks.push(chunk);
    });
    incoming.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      try {
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("The request's body isn't JSON."));
      }
    });
    incoming.on("error", reject);
  });
}

const sameToken = (given: string, token: string) => {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * Handles a request under /__kim/, or returns false for one that isn't
 * the review's. Made for `startReviewProxy`'s `local`.
 */
export function createReviewHandler(options: ReviewHandlerOptions) {
  const { store } = options;

  const state = () => ({ ...store.snapshot(), app: options.info() });

  // The page follows the review as it changes.
  const events = (incoming: IncomingMessage, outgoing: ServerResponse) => {
    outgoing.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    });
    const send = () => outgoing.write(`data: ${JSON.stringify(state())}\n\n`);
    send();
    const off = store.onChange(send);
    const beat = setInterval(() => outgoing.write(": still here\n\n"), 25_000);
    incoming.on("close", () => {
      off();
      clearInterval(beat);
    });
  };

  const user = async (
    method: string,
    path: string,
    incoming: IncomingMessage,
  ): Promise<unknown> => {
    if (method === "GET" && path === "state") return state();
    if (method !== "POST") return undefined;
    const body = await readBody(incoming);
    if (path === "pins") {
      store.addPin(body);
      return state();
    }
    const pin = /^pins\/(\d+)\/state$/.exec(path);
    if (pin) {
      store.setPinState(pin[1]!, "user", body);
      return state();
    }
    if (path === "messages") {
      store.addMessage("user", body);
      return state();
    }
    if (path === "finish") {
      store.finish();
      return state();
    }
    return undefined;
  };

  const agent = async (
    method: string,
    path: string,
    incoming: IncomingMessage,
    url: URL,
  ): Promise<unknown> => {
    if (method === "GET" && path === "pins")
      return { ...state(), pins: store.agentPins() };
    if (method === "GET" && path === "wait") {
      const asked = Number(url.searchParams.get("timeout") ?? WAIT_MAX_MS);
      const gone = new AbortController();
      incoming.on("close", () => gone.abort());
      // A wait whose asker left takes nothing, and has no one to answer.
      return (
        (await store.wait(
          Math.min(
            WAIT_MAX_MS,
            Math.max(0, Number.isFinite(asked) ? asked : 0),
          ),
          gone.signal,
        )) ?? {}
      );
    }
    if (method !== "POST") return undefined;
    const body = await readBody(incoming);
    store.touch();
    if (path === "take") return store.take();
    const pin = /^pins\/(\d+)\/state$/.exec(path);
    if (pin) return store.setPinState(pin[1]!, "agent", body);
    if (path === "messages") return store.addMessage("agent", body);
    return undefined;
  };

  return (
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    origin: string,
  ): boolean => {
    const url = new URL(incoming.url ?? "/", origin);
    const method = incoming.method ?? "GET";
    const port = new URL(origin).port;
    // Only as this machine's own address: a page elsewhere that points a
    // name at 127.0.0.1 gets nothing.
    const host = incoming.headers.host ?? "";
    if (
      ![`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`].includes(
        host,
      )
    ) {
      incoming.resume();
      outgoing.writeHead(403).end();
      return true;
    }
    if (url.pathname === REVIEW_PATH) {
      if (method !== "GET" && method !== "HEAD") return false;
      outgoing.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy":
          "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'",
        "referrer-policy": "no-referrer",
      });
      outgoing.end(method === "HEAD" ? undefined : REVIEW_PAGE);
      return true;
    }
    if (!url.pathname.startsWith(API)) return false;
    const path = url.pathname.slice(API.length);
    const forAgent = path.startsWith("agent/");

    if (forAgent) {
      const given = /^Bearer (.+)$/.exec(incoming.headers.authorization ?? "");
      if (!given || !sameToken(given[1]!, options.token)) {
        incoming.resume();
        json(outgoing, 401, { error: "This is the agent's, through kim." });
        return true;
      }
    } else if (method !== "GET") {
      // Only the review's own page: another site can't send this header,
      // or JSON, without a preflight, which nothing here answers.
      const fromPage =
        incoming.headers["x-kim"] === "1" &&
        (incoming.headers.origin === undefined ||
          incoming.headers.origin === origin) &&
        /^application\/json\b/i.test(incoming.headers["content-type"] ?? "");
      if (!fromPage) {
        incoming.resume();
        json(outgoing, 403, { error: "Only the review's page may do that." });
        return true;
      }
    } else if (
      incoming.headers.origin !== undefined &&
      incoming.headers.origin !== origin
    ) {
      incoming.resume();
      json(outgoing, 403, { error: "Only the review's page may read that." });
      return true;
    }

    if (!forAgent && method === "GET" && path === "events") {
      events(incoming, outgoing);
      return true;
    }
    (forAgent
      ? agent(method, path.slice("agent/".length), incoming, url)
      : user(method, path, incoming)
    ).then(
      (result) => {
        if (outgoing.destroyed) return;
        if (result === undefined) {
          incoming.resume();
          json(outgoing, 404, { error: "Nothing here." });
        } else json(outgoing, 200, result);
      },
      (error: unknown) => {
        if (outgoing.destroyed) return;
        const message =
          error instanceof ZodError
            ? error.issues
                .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
                .join("; ")
            : error instanceof Error
              ? error.message
              : String(error);
        json(outgoing, 400, { error: message });
      },
    );
    return true;
  };
}
