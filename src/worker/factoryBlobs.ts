import { sealedBlobKid } from "../shared/crypto.js";
import { BlobIdSchema, BlobTypeSchema } from "../shared/factory.js";
import { blobKey, FACTORY_LIMITS } from "../server/factories.js";
import type { Env } from "./env.js";
import { hubFor, hubIdFor } from "./hubs.js";

/**
 * A factory's files (walkthrough videos, mockups) go between the Worker and
 * the bucket, never through the workspace's Durable Object, as sessions'
 * snapshots do (snapshots.ts). An upload asks the hub first, with no body
 * (is the factory theirs, is there room, is the file there already), streams
 * the request's body to the bucket, then has the hub record it. A download
 * asks the hub whether the file is the factory's, then serves it from the
 * bucket. The keys are under the workspace's own id, as `r2Blobs` (hub.ts)
 * puts them.
 */
const UPLOAD_PATH = /^\/api\/sessions\/factories\/([^/]+)\/blobs\/([^/]+)$/;
const READ_PATH = /^\/api\/browser\/factories\/([^/]+)\/blobs\/([^/]+)$/;
const FACTORY_ID = /^[0-9A-Za-z-]{36}$/;

/** The most a file may be, sealed: its limit and the seal's few bytes. */
const MAX_BYTES = FACTORY_LIMITS.blobBytes + 64;
/** Enough of a file's start to see whether it's sealed, and with which key. */
const HEAD_BYTES = 64;

const refuse = (status: number, error: string) =>
  Response.json({ error }, { status });

export const isBlobUpload = (method: string, path: string) =>
  method === "PUT" && UPLOAD_PATH.test(path);
export const isBlobRead = (method: string, path: string) =>
  method === "GET" && READ_PATH.test(path);

const internal = (factory: string, blob: string, rest = "") =>
  `https://hub/internal/factories/${factory}/blobs/${blob}${rest}`;

/** The hub's refusal, as it gave it. */
const passOn = async (response: Response) =>
  new Response(response.body, {
    status: response.status,
    headers: { "content-type": "application/json" },
  });

/** `kim factory push` and `upload`: one file, from the owner's CLI to the bucket. */
export async function putBlob(
  request: Request,
  env: Env,
  email: string,
): Promise<Response> {
  if (!env.BLOBS)
    return refuse(
      501,
      "This deployment has no file storage (the BLOBS bucket)",
    );
  const [, factory, raw] = UPLOAD_PATH.exec(new URL(request.url).pathname)!;
  if (!FACTORY_ID.test(factory!)) return refuse(404, "Factory not found");
  const blob = BlobIdSchema.safeParse(decodeURIComponent(raw!));
  if (!blob.success) return refuse(400, "That isn't a file's id");
  const contentType = BlobTypeSchema.safeParse(
    (request.headers.get("content-type") ?? "").split(";")[0]!.trim(),
  );
  if (!contentType.success)
    return refuse(400, "A factory doesn't take files of this type");
  const hub = hubFor(env, email);
  const declared = Number(request.headers.get("content-length") ?? NaN);
  const known = Number.isSafeInteger(declared) && declared >= 0;
  if (known && declared > MAX_BYTES) return refuse(413, tooLarge());

  // A body without a length (sent in chunks) can't stream to the bucket,
  // which needs one: the Worker reads it, up to the limit, never the hub.
  let bytes: Uint8Array | null = null;
  if (!known) {
    try {
      bytes = await readAtMost(request.body, MAX_BYTES);
    } catch {
      return interrupted();
    }
    if (!bytes) return refuse(413, tooLarge());
  }
  const size = known ? declared : bytes!.length;

  const checked = await hub.fetch(
    internal(factory!, blob.data, `/check?size=${size}`),
  );
  if (!checked.ok) return passOn(checked);
  const { stored, kid } = (await checked.json()) as {
    stored: boolean;
    kid: string | null;
  };
  if (stored) return Response.json({ ok: true, id: blob.data });

  const key = `${hubIdFor(env, email)}/${blobKey(factory!, blob.data)}`;
  try {
    await env.BLOBS.put(key, bytes ?? request.body ?? new Uint8Array(0), {
      httpMetadata: { contentType: contentType.data },
    });
  } catch {
    // The connection dropped mid-file: nothing is recorded, so a retry starts over.
    await env.BLOBS.delete(key).catch(() => undefined);
    return interrupted();
  }

  // An encrypted factory's files are sealed with its key, and only its.
  const head = bytes ?? (await headOf(env.BLOBS, key));
  const sealedWith = head ? sealedBlobKid(head) : null;
  const problem =
    kid && sealedWith !== kid
      ? "This factory is encrypted: a file must be sealed with its key"
      : !kid && sealedWith
        ? "This factory isn't encrypted; send the file as it is"
        : null;
  if (problem) {
    await env.BLOBS.delete(key).catch(() => undefined);
    return refuse(400, problem);
  }

  const recorded = await hub.fetch(
    internal(
      factory!,
      blob.data,
      `?size=${size}&type=${encodeURIComponent(contentType.data)}`,
    ),
    { method: "POST" },
  );
  if (!recorded.ok) {
    await env.BLOBS.delete(key).catch(() => undefined);
    return passOn(recorded);
  }
  return Response.json({ ok: true, id: blob.data, size });
}

/**
 * A factory page's file: the workspace's own (the Worker has already sent
 * another account's page away), sealed bytes the page opens, never a page
 * on this site.
 */
export async function getBlob(
  request: Request,
  env: Env,
  workspace: string,
): Promise<Response> {
  const [, factory, raw] = READ_PATH.exec(new URL(request.url).pathname)!;
  if (!FACTORY_ID.test(factory!)) return refuse(404, "Factory not found");
  const blob = BlobIdSchema.safeParse(decodeURIComponent(raw!));
  if (!blob.success) return refuse(404, "File not found");
  const known = await hubFor(env, workspace).fetch(
    internal(factory!, blob.data),
  );
  if (!known.ok) return passOn(known);
  const { contentType, sealed } = (await known.json()) as {
    contentType: string;
    sealed: boolean;
  };
  const found = env.BLOBS
    ? await env.BLOBS.get(
        `${hubIdFor(env, workspace)}/${blobKey(factory!, blob.data)}`,
      )
    : null;
  if (!found) return refuse(404, "File not found");
  return new Response(found.body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "x-kim-content-type": contentType,
      "x-kim-sealed": sealed ? "1" : "0",
      // Ids are hashes of the files: one never changes.
      "cache-control": "private, max-age=31536000, immutable",
    },
  });
}

/** A body's bytes, or null once it passes `max`. */
async function readAtMost(
  body: ReadableStream<Uint8Array> | null,
  max: number,
): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

/** The start of a stored file, read back from the bucket. */
async function headOf(
  bucket: R2Bucket,
  key: string,
): Promise<Uint8Array | null> {
  const found = await bucket
    .get(key, { range: { offset: 0, length: HEAD_BYTES } })
    .catch(() => null);
  const body = (found as { body?: ReadableStream<Uint8Array> } | null)?.body;
  if (!body) return null;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (length < HEAD_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      length += value.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const head = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    head.set(chunk, at);
    at += chunk.length;
  }
  return head.subarray(0, HEAD_BYTES);
}

const tooLarge = () =>
  `A factory's file holds at most ${FACTORY_LIMITS.blobBytes / 1024 / 1024} MB`;
const interrupted = () =>
  refuse(
    503,
    "The upload was interrupted before the whole file arrived; send it again",
  );
