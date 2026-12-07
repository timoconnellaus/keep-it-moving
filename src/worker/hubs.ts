import type { Env } from "./env.js";

/** The owner's workspace keeps the name it had when there was only one. */
const OWNER_HUB = "interviews";

export const isOwner = (email: string, env: Env) =>
  !!env.OWNER_EMAIL &&
  email.toLowerCase() === env.OWNER_EMAIL.trim().toLowerCase();

/**
 * The header on every request to a hub naming whose workspace it is, so a
 * hub can find its linked accounts. Only `hubFor` sets it, over whatever a
 * client sent.
 */
export const WORKSPACE_HEADER = "x-kim-workspace";

const hubName = (env: Env, email: string) =>
  isOwner(email, env) ? OWNER_HUB : `user:${email.trim().toLowerCase()}`;

/**
 * A workspace's Durable Object id, as its hub knows itself: the prefix of
 * its keys in the bucket (`r2Blobs` in hub.ts).
 */
export const hubIdFor = (env: Env, email: string) =>
  env.HUB.idFromName(hubName(env, email)).toString();

/**
 * Each user's workspace is its own InterviewHub, and everything they own
 * (interviews, keys, devices) lives in it. This is the one
 * place an email becomes a Durable Object.
 */
export function hubFor(env: Env, email: string) {
  const workspace = email.trim().toLowerCase();
  const stub = env.HUB.get(env.HUB.idFromName(hubName(env, email)));
  return {
    fetch(input: RequestInfo | URL, init?: RequestInit) {
      const request = new Request(input, init);
      request.headers.set(WORKSPACE_HEADER, workspace);
      return stub.fetch(request);
    },
  };
}
