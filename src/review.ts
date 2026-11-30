import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import type { Duplex } from "node:stream";

/**
 * Reviewing a running app: a proxy in front of its dev server that adds the
 * comment picker to every page and serves the review's own page beside it,
 * under /__kim/ on the same origin. It stays on this machine (loopback
 * only), and nothing it serves passes through the service.
 */

/** Everything under here is kim's, not the app's. */
export const KIM_PREFIX = "/__kim/";
/** The review's page: the app in a frame, with its pins beside it. */
export const REVIEW_PATH = "/__kim/review";

/** Where the proxy serves the picker, on the app's own origin. */
export const PICKER_PATH = "/__kim/picker.js";

// eslint-disable-next-line no-control-regex -- terminal colour codes
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const LOCAL_URL =
  /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?(?:\/[^\s'"`<>)\]]*)?/i;

/**
 * The first local URL a dev server printed, as a browser on this machine
 * reaches it: Vite, Next, wrangler and most others print one when they're
 * up. 0.0.0.0 and [::] (listening everywhere) become localhost.
 */
export function serverUrlIn(text: string): string | null {
  const match = LOCAL_URL.exec(text.replace(ANSI, ""));
  if (!match) return null;
  const url = new URL(match[0].replace(/[.,;:]+$/, ""));
  if (url.hostname === "0.0.0.0" || url.hostname === "[::]")
    url.hostname = "localhost";
  return url.href;
}

/**
 * A page with the picker's script tag added at the top of its head (after
 * a doctype, which anything before would push into quirks mode). The tag
 * loads from the app's own origin, so a CSP allowing 'self' scripts allows
 * it.
 */
export function injectPicker(html: string): string {
  const tag = `<script src="${PICKER_PATH}"></script>`;
  const anchor =
    /<head\b[^>]*>/i.exec(html) ??
    /<html\b[^>]*>/i.exec(html) ??
    /^\s*<!doctype[^>]*>/i.exec(html);
  const at = anchor ? anchor.index + anchor[0].length : 0;
  return html.slice(0, at) + tag + html.slice(at);
}

/**
 * A response's CSP with its frame-ancestors replaced by ours, so only the
 * review's page may frame the app, whatever the app allowed.
 */
export function withFrameAncestors(
  csp: string | undefined,
  ancestors: string[],
): string {
  const kept = (csp ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part && !/^frame-ancestors\b/i.test(part));
  return [...kept, `frame-ancestors ${ancestors.join(" ")}`].join("; ");
}

/** A header's values as one string, as Node gives them. */
const one = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value.join(", ") : value;

/** Headers that belong to one hop, not to the request or response. */
const HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
]);

export interface ReviewProxyOptions {
  /** The dev server's URL. */
  target: URL;
  /** The port to listen on; a free one when left out. */
  port?: number | undefined;
  /** What may frame the app: the review's page, on the same origin, unless given. */
  ancestors?: string[];
  /**
   * Answers a request under /__kim/ other than the picker and a
   * screenshot: the review's page and its API. `origin` is the proxy's.
   * False leaves it to a 404.
   */
  local?: (
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    origin: string,
  ) => boolean;
  /** The picker's source, served at PICKER_PATH. */
  script: string;
  /**
   * The picker asks for a screenshot when a pin is placed: `request` is
   * where the user was, `cookie` the frame's cookies to render it with.
   */
  onShot?: (request: ShotRequest, cookie: string | null) => void;
}

/** Where the user was when they placed a pin, as the picker reports it. */
export interface ShotRequest {
  id: string;
  route: string;
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  x: number;
  y: number;
  /** Where the element is written, as a compiled module's path:line:column (React 19). */
  source: string | null;
}

/** Where a screenshot is asked for, on the app's own origin. */
export const SHOT_PATH = "/__kim/shot";

/**
 * A screenshot request, checked: an id kim can name a file by, a route on
 * this app, and a sensible viewport. Null when it isn't one.
 */
export function shotRequest(value: unknown): ShotRequest | null {
  const body = value as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return null;
  const number = (key: string, min: number, max: number) => {
    const n = Number(body[key]);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
  };
  const id = body.id;
  const route = body.route;
  if (typeof id !== "string" || !/^[a-z0-9]{16,40}$/.test(id)) return null;
  if (
    typeof route !== "string" ||
    !route.startsWith("/") ||
    route.length > 2_000
  )
    return null;
  const values = {
    width: number("width", 200, 4_000),
    height: number("height", 200, 4_000),
    scrollX: number("scrollX", 0, 1_000_000),
    scrollY: number("scrollY", 0, 1_000_000),
    x: number("x", 0, 4_000),
    y: number("y", 0, 4_000),
  };
  if (Object.values(values).some((value) => value === null)) return null;
  const source =
    typeof body.source === "string" &&
    body.source.length <= 1_000 &&
    COMPILED_AT.test(body.source)
      ? body.source
      : null;
  return {
    id,
    route,
    ...(values as Record<keyof typeof values, number>),
    source,
  };
}

/** A path on the dev server, a line and a column: `/src/Pay.tsx:14:7`. */
const COMPILED_AT = /^(\/[^\s?#]+):(\d+):(\d+)$/;

const BASE64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** One line of a source map's mappings: each segment's numbers, as written (relative). */
function decodeLine(line: string): number[][] {
  const segments: number[][] = [];
  for (const segment of line.split(",")) {
    if (!segment) continue;
    const values: number[] = [];
    let value = 0;
    let shift = 0;
    for (const char of segment) {
      const digit = BASE64.indexOf(char);
      if (digit < 0) return segments;
      value += (digit & 31) << shift;
      if (digit & 32) shift += 5;
      else {
        values.push(value & 1 ? -(value >>> 1) : value >>> 1);
        value = 0;
        shift = 0;
      }
    }
    segments.push(values);
  }
  return segments;
}

interface SourceMap {
  sources: string[];
  sourceRoot?: string;
  mappings: string;
}

/**
 * Where a compiled line and column (1-based) came from in a source map:
 * the source file and its line, or null when the map doesn't say.
 */
export function originalPosition(
  map: SourceMap,
  line: number,
  column: number,
): { source: string; line: number } | null {
  const lines = map.mappings.split(";");
  // Source, line and column carry on from segment to segment, across lines.
  let source = 0;
  let sourceLine = 0;
  let found: { source: number; line: number } | null = null;
  for (let index = 0; index < lines.length && index < line; index++) {
    let generated = 0;
    for (const segment of decodeLine(lines[index]!)) {
      generated += segment[0] ?? 0;
      if (segment.length < 4) continue;
      source += segment[1]!;
      sourceLine += segment[2]!;
      if (index === line - 1 && generated <= column - 1)
        found = { source, line: sourceLine };
    }
  }
  const name = found ? map.sources[found.source] : undefined;
  if (!found || name === undefined) return null;
  return { source: (map.sourceRoot ?? "") + name, line: found.line + 1 };
}

/**
 * A compiled module's path:line:column, as the source file and line it was
 * written at, read from the module's source map (inline, as Vite serves
 * it, or linked). `fetchText` gets a path from the dev server. A source
 * under `root` is named from there, else as the map names it. Null when
 * the module has no map that says.
 */
export async function mapSource(
  at: string,
  fetchText: (path: string) => Promise<string | null>,
  root: string,
): Promise<string | null> {
  const parts = COMPILED_AT.exec(at);
  if (!parts) return null;
  const [, path, line, column] = parts;
  const code = await fetchText(path!);
  const link = code && /\/\/[#@] sourceMappingURL=(\S+)\s*$/.exec(code);
  if (!link) return null;
  let map: SourceMap;
  try {
    const inline = /^data:application\/json[^,]*;base64,(.*)$/.exec(link[1]!);
    const text = inline
      ? Buffer.from(inline[1]!, "base64").toString("utf8")
      : await fetchText(new URL(link[1]!, `http://app${path}`).pathname);
    if (!text) return null;
    map = JSON.parse(text) as SourceMap;
  } catch {
    return null;
  }
  const found = originalPosition(map, Number(line), Number(column));
  if (!found) return null;
  // Vite names a module's source by its absolute path, or relative to it.
  let source = found.source;
  if (!source.startsWith("/") && !/^[a-z]+:/i.test(source))
    source = new URL(source, `http://app${path}`).pathname;
  const base = root.endsWith("/") ? root : `${root}/`;
  if (source.startsWith(base)) source = `/${source.slice(base.length)}`;
  return `${source}:${found.line}`;
}

/**
 * A source as the dev server names it (`/Home.tsx:94`, from the server's
 * own root) as its file from the folder the agent works in
 * (`/src/web/Home.tsx:94`): unchanged when that file is there, else the one
 * tracked file whose path ends with it. Left alone when none or several do.
 */
export function locateSource(
  source: string,
  exists: (path: string) => boolean,
  tracked: () => string[],
): string {
  const parts = /^(\/[^:]+)((?::\d+)*)$/.exec(source);
  if (!parts) return source;
  const [, path, at] = parts;
  if (exists(path!.slice(1))) return source;
  const found = tracked().filter(
    (file) => file === path!.slice(1) || file.endsWith(path!),
  );
  return found.length === 1 ? `/${found[0]}${at}` : source;
}

export interface ReviewProxy {
  /** The proxy's origin, as a browser on this machine opens it. */
  origin: string;
  /** The dev server's URL, through the proxy. */
  url: string;
  close(): Promise<void>;
}

/**
 * Starts the proxy on localhost. Requests go to the target as if made to
 * it directly (its Host, Origin and Referer), so dev servers' host and
 * CSRF checks pass, and websockets pass through for HMR. HTML pages get
 * the picker; every response may be framed by the review's page, which is
 * on the same origin, and by nothing else. The frame is the app's own
 * site, so its cookies and sign-in work as they do in a tab.
 */
export async function startReviewProxy(
  options: ReviewProxyOptions,
): Promise<ReviewProxy> {
  const { target } = options;
  const ancestors = options.ancestors ?? ["'self'"];
  let origin = "";
  const toTarget = (value: string) =>
    value.startsWith(origin)
      ? target.origin + value.slice(origin.length)
      : value;
  const fromTarget = (value: string) =>
    value.startsWith(target.origin)
      ? origin + value.slice(target.origin.length)
      : value;

  const requestHeaders = (
    headers: IncomingHttpHeaders,
  ): OutgoingHttpHeaders => {
    const out: OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(headers))
      if (value !== undefined && !HOP.has(name)) out[name] = value;
    out.host = target.host;
    if (typeof headers.origin === "string")
      out.origin = toTarget(headers.origin);
    if (typeof headers.referer === "string")
      out.referer = toTarget(headers.referer);
    // Pages are rewritten, so ask for them uncompressed.
    out["accept-encoding"] = "identity";
    return out;
  };

  const responseHeaders = (
    headers: IncomingHttpHeaders,
  ): OutgoingHttpHeaders => {
    const out: OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(headers))
      if (value !== undefined && !HOP.has(name)) out[name] = value;
    delete out["x-frame-options"];
    out["content-security-policy"] = withFrameAncestors(
      one(headers["content-security-policy"]),
      ancestors,
    );
    if (typeof headers.location === "string")
      out.location = fromTarget(headers.location);
    return out;
  };

  // Only the picker on this origin may ask: a custom header and a JSON body
  // can't be sent from another page without a preflight, which no route answers.
  const shot = (incoming: IncomingMessage, outgoing: ServerResponse) => {
    const fromPicker =
      incoming.method === "POST" &&
      incoming.headers["x-kim-shot"] === "1" &&
      (incoming.headers.origin === undefined ||
        incoming.headers.origin === origin) &&
      /^application\/json\b/i.test(incoming.headers["content-type"] ?? "");
    if (!fromPicker || !options.onShot) {
      incoming.resume();
      outgoing.writeHead(fromPicker ? 404 : 403).end();
      return;
    }
    let size = 0;
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 8_192) incoming.destroy();
      else chunks.push(chunk);
    });
    incoming.on("end", () => {
      let request: ShotRequest | null = null;
      try {
        request = shotRequest(
          JSON.parse(Buffer.concat(chunks).toString("utf8")),
        );
      } catch {
        request = null;
      }
      if (!request) return void outgoing.writeHead(400).end();
      options.onShot!(request, one(incoming.headers.cookie) ?? null);
      outgoing.writeHead(202, { "cache-control": "no-store" }).end();
    });
  };

  const handle = (incoming: IncomingMessage, outgoing: ServerResponse) => {
    if (incoming.url?.split("?")[0] === SHOT_PATH)
      return shot(incoming, outgoing);
    if (incoming.url?.split("?")[0] === PICKER_PATH) {
      outgoing.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-store",
      });
      outgoing.end(options.script);
      return;
    }
    if (incoming.url?.startsWith(KIM_PREFIX)) {
      if (options.local?.(incoming, outgoing, origin)) return;
      incoming.resume();
      outgoing.writeHead(404, { "cache-control": "no-store" }).end();
      return;
    }
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const upstream = send(
      {
        protocol: target.protocol,
        hostname: target.hostname.replace(/^\[|\]$/g, ""),
        port: target.port || (target.protocol === "https:" ? 443 : 80),
        method: incoming.method,
        path: incoming.url,
        headers: requestHeaders(incoming.headers),
        // A local dev server's certificate is usually self-signed.
        rejectUnauthorized: false,
      },
      (response) => {
        const headers = responseHeaders(response.headers);
        const html = /^text\/html\b/i.test(
          one(response.headers["content-type"]) ?? "",
        );
        const encoded =
          (one(response.headers["content-encoding"]) ?? "identity") !==
          "identity";
        if (!html || encoded || incoming.method === "HEAD") {
          outgoing.writeHead(response.statusCode ?? 502, headers);
          response.pipe(outgoing);
          return;
        }
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const body = Buffer.from(
            injectPicker(Buffer.concat(chunks).toString("utf8")),
            "utf8",
          );
          headers["content-length"] = String(body.length);
          outgoing.writeHead(response.statusCode ?? 200, headers);
          outgoing.end(body);
        });
        response.on("error", () => outgoing.destroy());
      },
    );
    upstream.on("error", () => {
      if (outgoing.headersSent) return void outgoing.destroy();
      outgoing.writeHead(502, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": withFrameAncestors(undefined, ancestors),
        "cache-control": "no-store",
      });
      outgoing.end(offlinePage(target.href));
    });
    incoming.pipe(upstream);
  };

  // Websockets (HMR among them) go straight through, headers rewritten.
  const upgrade = (incoming: IncomingMessage, socket: Duplex, head: Buffer) => {
    const port = Number(
      target.port || (target.protocol === "https:" ? 443 : 80),
    );
    const host = target.hostname.replace(/^\[|\]$/g, "");
    const upstream: Socket =
      target.protocol === "https:"
        ? tlsConnect({
            host,
            port,
            servername: host,
            rejectUnauthorized: false,
          })
        : netConnect({ host, port });
    upstream.once(
      target.protocol === "https:" ? "secureConnect" : "connect",
      () => {
        const headers = requestHeaders(incoming.headers);
        delete headers["accept-encoding"];
        headers.connection = "Upgrade";
        headers.upgrade = one(incoming.headers.upgrade) ?? "websocket";
        const lines = [`${incoming.method} ${incoming.url} HTTP/1.1`];
        for (const [name, value] of Object.entries(headers))
          for (const each of Array.isArray(value) ? value : [value])
            lines.push(`${name}: ${String(each)}`);
        upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
        if (head.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      },
    );
    const close = () => {
      upstream.destroy();
      socket.destroy();
    };
    upstream.on("error", close);
    socket.on("error", close);
  };

  const serve = () => {
    const server = createServer(handle);
    server.on("upgrade", upgrade);
    return server;
  };
  const listen = (server: Server, port: number, host: string) =>
    new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        const address = server.address();
        resolve(typeof address === "object" && address ? address.port : port);
      });
    });

  // Browsers reach localhost on either loopback address, so listen on both:
  // the same port on each, or a browser could land on another server.
  const servers: Server[] = [];
  let port = 0;
  for (let attempt = 0; !servers.length; attempt++) {
    const v4 = serve();
    port = await listen(v4, options.port ?? 0, "127.0.0.1");
    const v6 = serve();
    try {
      await listen(v6, port, "::1");
      servers.push(v4, v6);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // No IPv6 loopback here: IPv4 alone will do.
      if (code === "EADDRNOTAVAIL" || code === "EAFNOSUPPORT") servers.push(v4);
      else {
        v4.close();
        if (options.port !== undefined || attempt >= 5) throw error;
      }
    }
  }
  origin = `http://localhost:${port}`;
  return {
    origin,
    url: origin + target.pathname + target.search,
    close: () =>
      Promise.all(
        servers.map(
          (server) =>
            new Promise<void>((resolve) => {
              server.close(() => resolve());
              server.closeAllConnections();
            }),
        ),
      ).then(() => undefined),
  };
}

/** What the frame shows while the dev server isn't answering. */
function offlinePage(target: string): string {
  const escaped = target.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><title>Dev server offline</title>
<style>body{font:15px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;color:#3a3d42;background:#f6f6f4}main{max-width:34rem;padding:24px}code{background:#e9e9e5;padding:2px 6px;border-radius:4px}</style>
<main><h1 style="font-size:18px">The dev server isn't answering</h1><p>Nothing answered at <code>${escaped}</code>. Start it again and reload.</p></main>`;
}
