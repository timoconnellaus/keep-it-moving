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

/**
 * Each user's workspace is its own InterviewHub, and everything they own
 * (interviews, keys, devices) lives in it. This is the one
 * place an email becomes a Durable Object.
 */
export function hubFor(env: Env, email: string) {
  const workspace = email.trim().toLowerCase();
  const name = isOwner(email, env) ? OWNER_HUB : `user:${workspace}`;
  const stub = env.HUB.get(env.HUB.idFromName(name));
  return {
    fetch(input: RequestInfo | URL, init?: RequestInit) {
      const request = new Request(input, init);
      request.headers.set(WORKSPACE_HEADER, workspace);
      return stub.fetch(request);
    },
  };
}
