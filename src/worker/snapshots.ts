import { sealedBlobKid } from "../shared/crypto.js";
import {
  SESSION_LIMITS,
  SessionIdSchema,
  snapshotKey,
} from "../shared/factorySessions.js";
import type { Env } from "./env.js";
import { hubFor, hubIdFor } from "./hubs.js";
import { factoryOwnerOf, recordFactoryOwner } from "./shares.js";

/**
 * A factory session's transcript snapshot: the relay PUTs it at every stop
 * and the session page reads it back. Both go straight to the bucket from
 * the Worker, never through the workspace's Durable Object; the key is
 * under the workspace's own id, as its other files are.
 */
const ENGINE_PATH =
  /^\/api\/sessions\/factories\/([0-9A-Za-z-]{36})\/sessions\/([^/]+)\/snapshot$/;
const PAGE_PATH =
  /^\/api\/browser\/factories\/([0-9A-Za-z-]{36})\/sessions\/([^/]+)\/snapshot$/;

const refuse = (status: number, error: string) =>
  Response.json({ error }, { status });

function parse(pattern: RegExp, path: string) {
  const match = pattern.exec(path);
  if (!match) return null;
  let session: string;
  try {
    session = SessionIdSchema.parse(decodeURIComponent(match[2]!));
  } catch {
    return { factory: match[1]!, session: null };
  }
  return { factory: match[1]!, session };
}

export const isSnapshotUpload = (path: string) => ENGINE_PATH.test(path);
export const isSnapshotRead = (path: string) => PAGE_PATH.test(path);

/** Is this factory the signed-in CLI's own? An older one is looked up once. */
async function ownsFactory(env: Env, email: string, factory: string) {
  const me = email.toLowerCase();
  const owner = await factoryOwnerOf(env, factory);
  if (owner) return owner === me;
  const found = await hubFor(env, me)
    .fetch(`https://hub/api/sessions/factories/${factory}/grant`)
    .catch(() => null);
  if (!found?.ok) return false;
  await recordFactoryOwner(env, factory, me);
  return true;
}

/** `kim factory relay`'s upload: the owner's CLI only, gzipped (or sealed), 20 MB at most. */
export async function putSnapshot(
  request: Request,
  env: Env,
  email: string,
): Promise<Response> {
  if (request.method !== "PUT") return refuse(405, "Use PUT");
  if (!env.BLOBS)
    return refuse(
      501,
      "This deployment has no file storage (the BLOBS bucket)",
    );
  const named = parse(ENGINE_PATH, new URL(request.url).pathname)!;
  if (!named.session) return refuse(400, "That isn't a session id");
  const declared = Number(request.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > SESSION_LIMITS.snapshotBytes)
    return refuse(413, tooLarge());
  if (!(await ownsFactory(env, email, named.factory)))
    return refuse(404, "Factory not found");
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length > SESSION_LIMITS.snapshotBytes)
    return refuse(413, tooLarge());
  const sealed = sealedBlobKid(bytes) !== null;
  if (!sealed && !(bytes[0] === 0x1f && bytes[1] === 0x8b))
    return refuse(400, "A snapshot is the session's transcript, gzipped");
  await env.BLOBS.put(
    `${hubIdFor(env, email)}/${snapshotKey(named.factory, named.session)}`,
    bytes,
    {
      httpMetadata: { contentType: "application/octet-stream" },
      customMetadata: { sealed: sealed ? "1" : "0" },
    },
  );
  return Response.json({ ok: true, bytes: bytes.length });
}

/** The session page's read: the workspace's snapshot, never rendered as a page. */
export async function getSnapshot(
  request: Request,
  env: Env,
  workspace: string,
): Promise<Response> {
  if (request.method !== "GET") return refuse(405, "Use GET");
  const named = parse(PAGE_PATH, new URL(request.url).pathname)!;
  if (!named.session) return refuse(400, "That isn't a session id");
  const found = env.BLOBS
    ? await env.BLOBS.get(
        `${hubIdFor(env, workspace)}/${snapshotKey(named.factory, named.session)}`,
      )
    : null;
  if (!found) return refuse(404, "No snapshot of this session yet");
  return new Response(found.body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "x-kim-sealed": found.customMetadata?.sealed === "1" ? "1" : "0",
      // A new one replaces it at every stop.
      "cache-control": "private, no-store",
    },
  });
}

const tooLarge = () =>
  `A snapshot holds at most ${SESSION_LIMITS.snapshotBytes / 1024 / 1024} MB`;
