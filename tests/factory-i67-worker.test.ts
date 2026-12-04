import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { vi } from "vitest";
import { stubGoogle, workerSetup } from "./helpers/factory-i67-worker.js";

/**
 * Item i67 (#67): a factory's files go between the Worker and the bucket,
 * not through the workspace's Durable Object. The DO only checks (whose
 * factory, its quota, the file's id) and records the file; its requests
 * carry no file's bytes either way.
 */

beforeAll(stubGoogle);
afterAll(() => vi.unstubAllGlobals());
const open: Array<() => void> = [];
afterEach(() => {
  while (open.length) open.pop()?.();
});

/** No request to a DO carries a file: at most this many body bytes each way. */
const SMALL = 64 * 1024;
const MB = 1024 * 1024;
let people = 0;
const person = (name: string) => `${name}.i67-${++people}@example.com`;
const blobId = () => randomBytes(24).toString("base64url");

async function ann() {
  const s = workerSetup();
  open.push(s.close);
  const email = person("ann");
  const cookie = await s.signIn(email);
  const auth = { authorization: `Bearer ${await s.cliToken(cookie)}` };
  const created = await s.call("/api/sessions/factories", {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ title: "Ann's app" }),
  });
  expect(created.status).toBe(200);
  const { id } = (await created.json()) as { id: string };
  const upload = (
    blob: string,
    bytes: Uint8Array,
    headers: Record<string, string> = auth,
    factory = id,
  ) =>
    s.call(`/api/sessions/factories/${factory}/blobs/${blob}`, {
      method: "PUT",
      headers: {
        ...headers,
        "content-type": "video/mp4",
        "content-length": String(bytes.length),
      },
      body: bytes as Uint8Array<ArrayBuffer>,
    });
  const missing = async (blobs: string[]) =>
    (
      (await (
        await s.call(`/api/sessions/factories/${id}/blobs/missing`, {
          method: "POST",
          headers: { ...auth, "content-type": "application/json" },
          body: JSON.stringify({ ids: blobs }),
        })
      ).json()) as { missing: string[] }
    ).missing;
  const download = (blob: string, who: string | null = cookie, factory = id) =>
    s.call(`/api/browser/factories/${factory}/blobs/${blob}`, {
      ...(who ? { cookie: who } : {}),
    });
  return { ...s, email, cookie, auth, id, upload, missing, download };
}

describe("i67: a factory's files stream between the Worker and the bucket", () => {
  it("given Ann's factory, when her CLI uploads a 20 MB walkthrough, then it is in the bucket under her workspace, streamed there, and her Durable Object never reads its body", async () => {
    const a = await ann();
    const video = randomBytes(20 * MB);
    const blob = blobId();
    const before = a.hubCalls.length;
    const response = await a.upload(blob, video);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, id: blob });
    // One write, of the request's own stream, where the DO keeps its files.
    expect(a.puts).toEqual([
      {
        key: a.bucketKey(a.email, a.id, blob),
        streamed: true,
        size: video.length,
        contentType: "video/mp4",
      },
    ]);
    // The DO was asked and told, but never handed the file.
    const upload = a.hubCalls.slice(before);
    expect(upload.length).toBeGreaterThan(0);
    for (const call of upload) expect(call.requestBytes).toBeLessThan(SMALL);
  }, 60_000);

  it("given a file the Worker put in the bucket, when the CLI checks what's missing, then the DO has recorded it", async () => {
    const a = await ann();
    const stored = blobId();
    const other = blobId();
    expect(await a.missing([stored, other])).toEqual([stored, other]);
    expect((await a.upload(stored, randomBytes(1000))).status).toBe(200);
    expect(await a.missing([stored, other])).toEqual([other]);
  }, 30_000);

  it("given a file already uploaded, when it is uploaded a second time, then it succeeds and the bucket isn't written again", async () => {
    const a = await ann();
    const video = randomBytes(2 * MB);
    const blob = blobId();
    expect((await a.upload(blob, video)).status).toBe(200);
    expect(a.puts).toHaveLength(1);
    const again = await a.upload(blob, video);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ ok: true, id: blob });
    expect(a.puts).toHaveLength(1);
  }, 30_000);

  it("given Ann's uploaded walkthrough, when her page downloads it, then the Worker serves it from the bucket, as before, and no DO response carries it", async () => {
    const a = await ann();
    const video = randomBytes(5 * MB);
    const blob = blobId();
    expect((await a.upload(blob, video)).status).toBe(200);
    const before = a.hubCalls.length;
    const response = await a.download(blob);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).equals(video)).toBe(true);
    expect(response.headers.get("content-type")).toBe(
      "application/octet-stream",
    );
    expect(response.headers.get("content-disposition")).toBe("attachment");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe("sandbox");
    expect(response.headers.get("x-kim-content-type")).toBe("video/mp4");
    expect(response.headers.get("x-kim-sealed")).toBe("0");
    expect(a.gets).toContain(a.bucketKey(a.email, a.id, blob));
    for (const call of a.hubCalls.slice(before))
      expect(call.responseBytes).toBeLessThan(SMALL);
  }, 30_000);

  it("given a file Ann never uploaded, when her page asks for it, then it is not found", async () => {
    const a = await ann();
    const response = await a.download(blobId());
    expect(response.status).toBe(404);
  }, 30_000);

  it("given Ann's walkthrough, when Bob, signed in to his own account, downloads it, then he is refused and the bucket isn't read for it", async () => {
    const a = await ann();
    const video = randomBytes(1 * MB);
    const blob = blobId();
    expect((await a.upload(blob, video)).status).toBe(200);
    const bob = await a.signIn(person("bob"));
    const reads = a.gets.length;
    const response = await a.download(blob, bob);
    expect([403, 404]).toContain(response.status);
    expect((await response.arrayBuffer()).byteLength).toBeLessThan(SMALL);
    expect(a.gets.slice(reads)).not.toContain(a.bucketKey(a.email, a.id, blob));
  }, 30_000);

  it("given Ann's walkthrough, when Bob asks for its id under his own factory, then it is not found there", async () => {
    const a = await ann();
    const video = randomBytes(1 * MB);
    const blob = blobId();
    expect((await a.upload(blob, video)).status).toBe(200);
    const bobEmail = person("bob");
    const bob = await a.signIn(bobEmail);
    const bobAuth = { authorization: `Bearer ${await a.cliToken(bob)}` };
    const { id: his } = (await (
      await a.call("/api/sessions/factories", {
        method: "POST",
        headers: { ...bobAuth, "content-type": "application/json" },
        body: JSON.stringify({ title: "Bob's app" }),
      })
    ).json()) as { id: string };
    const reads = a.gets.length;
    const response = await a.download(blob, bob, his);
    expect(response.status).toBe(404);
    expect((await response.arrayBuffer()).byteLength).toBeLessThan(SMALL);
    expect(a.gets.slice(reads)).not.toContain(a.bucketKey(a.email, a.id, blob));
  }, 30_000);

  it("given Ann's factory, when Bob's CLI uploads a file into it, then he is refused and nothing is written", async () => {
    const a = await ann();
    const bob = await a.signIn(person("bob"));
    const bobAuth = { authorization: `Bearer ${await a.cliToken(bob)}` };
    const blob = blobId();
    const response = await a.upload(blob, randomBytes(2 * MB), bobAuth);
    expect(response.status).toBe(404);
    expect(a.puts).toEqual([]);
    expect(await a.missing([blob])).toEqual([blob]);
  }, 30_000);

  it("given no sign-in, when someone uploads or downloads a factory's file, then they get a 401 and nothing is written or served", async () => {
    const a = await ann();
    const blob = blobId();
    const upload = await a.upload(blob, randomBytes(1 * MB), {});
    expect(upload.status).toBe(401);
    expect(a.puts).toEqual([]);
    expect(await a.missing([blob])).toEqual([blob]);
    const stored = blobId();
    expect((await a.upload(stored, randomBytes(1 * MB))).status).toBe(200);
    const download = await a.download(stored, null);
    expect(download.status).toBe(401);
    expect((await download.arrayBuffer()).byteLength).toBeLessThan(SMALL);
  }, 30_000);

  it("given a file over the 25 MB limit, when the CLI uploads it, then it is refused, nothing is written, and the DO never gets its body", async () => {
    const a = await ann();
    const blob = blobId();
    const before = a.hubCalls.length;
    const response = await a.upload(blob, randomBytes(26 * MB));
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(a.puts).toEqual([]);
    for (const call of a.hubCalls.slice(before))
      expect(call.requestBytes).toBeLessThan(SMALL);
    expect(await a.missing([blob])).toEqual([blob]);
  }, 60_000);
});
