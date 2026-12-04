import { createHash, randomBytes } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { vi } from "vitest";
import { GOOGLE_JWKS, GOOGLE_TOKEN } from "../../src/worker/auth.js";
import type { Env } from "../../src/worker/env.js";
import { hubIdFor } from "../../src/worker/hubs.js";
import worker from "../../src/worker/index.js";
import { plans } from "../../src/worker/plans.js";
import { hubHarness } from "./harness.js";

/**
 * Item i67's scenarios: the Worker with its bindings faked, and a record of
 * what reached each Durable Object and the bucket. The bucket is backed by
 * each hub's own store under the hub's id, as production's is (the hub's
 * files are `<hub id>/<name>` in R2), so the DO and the Worker see the same
 * files.
 */
export const ORIGIN = "https://kim.test";
const CLIENT_ID = "google-client";

let googleKey: CryptoKey | null = null;
let jwk: Record<string, unknown> | null = null;
let nextClaims: JWTPayload = {};

/** Google's token endpoint and keys, faked; any other URL goes to the network as usual. */
export async function stubGoogle() {
  if (!googleKey) {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    googleKey = privateKey;
    jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
  }
  const real = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === GOOGLE_JWKS) return Response.json({ keys: [jwk] });
      if (url === GOOGLE_TOKEN) {
        const form = new URLSearchParams(String(init?.body));
        if (form.get("code") !== "good-code")
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        return Response.json({
          id_token: await new SignJWT(nextClaims)
            .setProtectedHeader({ alg: "RS256", kid: "k1" })
            .setIssuer("https://accounts.google.com")
            .setAudience(CLIENT_ID)
            .setIssuedAt()
            .setExpirationTime("5m")
            .sign(googleKey!),
        });
      }
      return real(input, init);
    }),
  );
}

function memoryKv() {
  const data = new Map<string, string>();
  const metadata = new Map<string, unknown>();
  return {
    data,
    async get(key: string, type?: string | { type?: string }) {
      const value = data.get(key) ?? null;
      const kind = typeof type === "string" ? type : type?.type;
      return value !== null && kind === "json" ? JSON.parse(value) : value;
    },
    async getWithMetadata(key: string) {
      return {
        value: data.get(key) ?? null,
        metadata: metadata.get(key) ?? null,
      };
    },
    async put(key: string, value: string, options?: { metadata?: unknown }) {
      data.set(key, value);
      metadata.set(key, options?.metadata);
    },
    async delete(key: string) {
      data.delete(key);
      metadata.delete(key);
    },
    async list({ prefix = "" }: { prefix?: string } = {}) {
      return {
        keys: [...data.keys()]
          .filter((name) => name.startsWith(prefix))
          .map((name) => ({ name, metadata: metadata.get(name) })),
        list_complete: true,
      };
    },
  };
}

/** One request a Durable Object served: how many body bytes went each way. */
export interface HubCall {
  hub: string;
  method: string;
  path: string;
  requestBytes: number;
  responseBytes: number;
}

/** One write to the bucket, as the Worker or a DO made it. */
export interface BucketPut {
  key: string;
  /** Whether the value was a stream (the request's body), not bytes in memory. */
  streamed: boolean;
  size: number;
  contentType: string | undefined;
}

const bytesOf = async (body: ReadableStream | null) =>
  body ? (await new Response(body).arrayBuffer()).byteLength : 0;

async function readValue(value: unknown): Promise<Uint8Array> {
  if (value instanceof ReadableStream)
    return new Uint8Array(await new Response(value).arrayBuffer());
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value))
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof Blob) return new Uint8Array(await value.arrayBuffer());
  if (value === null) return new Uint8Array();
  throw new Error(`The fake bucket can't store ${typeof value}`);
}

/** The Worker with every binding faked: each hub name gets its own node:sqlite hub. */
export function workerSetup() {
  plans.clear();
  const closers: Array<() => void> = [];
  const hubs = new Map<string, ReturnType<typeof hubHarness>>();
  const hubCalls: HubCall[] = [];
  const puts: BucketPut[] = [];
  const gets: string[] = [];
  const idFromName = (name: string) => ({
    name,
    equals: (other: { name?: string }) => other.name === name,
    toString: () => name,
  });
  const hubNamed = (name: string) => {
    let hub = hubs.get(name);
    if (!hub) {
      hub = hubHarness();
      hubs.set(name, hub);
      const made = hub;
      closers.push(() => {
        for (const socket of made.agents.list()) socket.disconnect();
        setTimeout(() => made.sql.close(), 3_000).unref();
      });
    }
    return hub;
  };
  /** `<hub id>/<name>`: the hub's own store holds `<name>`. */
  const split = (key: string) => {
    const at = key.indexOf("/");
    return { hub: hubNamed(key.slice(0, at)), name: key.slice(at + 1) };
  };
  const object = (bytes: Uint8Array, contentType?: string) => ({
    size: bytes.length,
    httpMetadata: contentType ? { contentType } : {},
    customMetadata: {},
    writeHttpMetadata(headers: Headers) {
      if (contentType) headers.set("content-type", contentType);
    },
  });
  const BLOBS = {
    async put(
      key: string,
      value: unknown,
      options?: {
        httpMetadata?: { contentType?: string } | Headers;
        customMetadata?: Record<string, string>;
      },
    ) {
      const streamed = value instanceof ReadableStream;
      const bytes = await readValue(value);
      const meta = options?.httpMetadata;
      const contentType =
        meta instanceof Headers
          ? (meta.get("content-type") ?? undefined)
          : meta?.contentType;
      puts.push({ key, streamed, size: bytes.length, contentType });
      const { hub, name } = split(key);
      hub.blobs.set(name, { bytes, contentType: contentType ?? "" });
      return { key, ...object(bytes, contentType) };
    },
    async get(key: string) {
      gets.push(key);
      const { hub, name } = split(key);
      const found = hub.blobs.get(name);
      if (!found) return null;
      const bytes = found.bytes;
      return {
        key,
        ...object(bytes, found.contentType),
        body: new Response(bytes as Uint8Array<ArrayBuffer>).body!,
        arrayBuffer: async () => bytes.slice().buffer,
      };
    },
    async head(key: string) {
      const { hub, name } = split(key);
      const found = hub.blobs.get(name);
      return found ? { key, ...object(found.bytes, found.contentType) } : null;
    },
    async delete(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        const { hub, name } = split(key);
        hub.blobs.delete(name);
      }
    },
  };
  const kv = memoryKv();
  const env = {
    PUBLIC_URL: ORIGIN,
    OWNER_EMAIL: "owner@example.com",
    GOOGLE_CLIENT_ID: CLIENT_ID,
    GOOGLE_CLIENT_SECRET: "secret",
    OAUTH_KV: kv,
    BLOBS,
    ASSETS: {
      fetch: async (request: Request) =>
        new Response(`asset ${new URL(request.url).pathname}`),
    },
    HUB: {
      idFromName,
      get: ({ name }: { name: string }) => {
        const harness = hubNamed(name);
        return {
          fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
            const request = new Request(
              input,
              init?.body ? { duplex: "half", ...init } : init,
            );
            const requestBytes = await bytesOf(request.clone().body);
            const response = await harness.app.fetch(request);
            const responseBytes =
              response.status === 101
                ? 0
                : await bytesOf(response.clone().body);
            const url = new URL(request.url);
            hubCalls.push({
              hub: name,
              method: request.method,
              path: url.pathname,
              requestBytes,
              responseBytes,
            });
            return response;
          },
        };
      },
    },
  } as unknown as Env;

  const call = (
    path: string,
    init: RequestInit & { cookie?: string } = {},
  ): Promise<Response> => {
    const headers = new Headers(init.headers);
    if (init.cookie) headers.set("cookie", init.cookie);
    return worker.fetch(
      new Request(new URL(path, ORIGIN), {
        ...init,
        headers,
        ...(init.body ? { duplex: "half" } : {}),
      } as RequestInit),
      env,
      {
        waitUntil: () => undefined,
        passThroughOnException: () => undefined,
        props: {},
      } as unknown as ExecutionContext,
    ) as Promise<Response>;
  };

  const cookiesOf = (response: Response) =>
    response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0]!)
      .filter((pair) => !pair.endsWith("="))
      .join("; ");

  /** A browser signed in as `email`: its cookie. */
  const signIn = async (email: string) => {
    const start = await call(
      `/auth/google/start?next=${encodeURIComponent("/")}`,
    );
    const google = new URL(start.headers.get("location")!);
    const flow = cookiesOf(start);
    nextClaims = {
      nonce: google.searchParams.get("nonce")!,
      email,
      email_verified: true,
    };
    const back = await call(
      `/auth/google/callback?code=good-code&state=${google.searchParams.get("state")}`,
      { cookie: flow },
    );
    if (back.status !== 302) throw new Error(`Sign-in failed: ${back.status}`);
    return cookiesOf(back);
  };

  /** `kim login` for that browser: an access token the CLI sends as a bearer. */
  const cliToken = async (cookie: string) => {
    const redirectUri = "http://127.0.0.1:4567/callback";
    const { client_id: clientId } = (await (
      await call("/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "kim",
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
      })
    ).json()) as { client_id: string };
    const verifier = randomBytes(32).toString("base64url");
    const authorize = await call(
      `/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: "interviews",
        state: "s",
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        code_challenge_method: "S256",
      })}`,
      { cookie },
    );
    const code = new URL(authorize.headers.get("location")!).searchParams.get(
      "code",
    )!;
    const token = (await (
      await call("/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: verifier,
        }),
      })
    ).json()) as { access_token: string };
    return token.access_token;
  };

  /** Where a factory's file lives in the bucket: its workspace's hub id first. */
  const bucketKey = (email: string, factory: string, blob: string) =>
    `${hubIdFor(env, email.toLowerCase())}/factories/${factory}/${blob}`;

  return {
    env,
    kv,
    hubs,
    hubCalls,
    puts,
    gets,
    call,
    signIn,
    cliToken,
    bucketKey,
    close: () => {
      while (closers.length) closers.pop()?.();
    },
  };
}
