import { sha256 } from "../server/keys.js";
import { ttlCache } from "./cache.js";
import type { Env } from "./env.js";

/**
 * The library directory: whose workspace holds the library a file address
 * (`/lf/<token>/…`) belongs to, by the token's hash, so the Worker can route
 * a mockup's frame and what it loads there without a sign-in. The hub
 * checks the token again on every request.
 */
const libraryKey = (hash: string) => `library:${hash}`;

const owners = ttlCache<string | null>(30_000);

export async function libraryOwner(
  env: Env,
  token: string,
): Promise<string | null> {
  const hash = await sha256(token);
  return owners.get(hash, () => env.OAUTH_KV.get(libraryKey(hash)));
}

export async function recordLibrary(env: Env, token: string, owner: string) {
  const hash = await sha256(token);
  const email = owner.toLowerCase();
  owners.set(hash, email);
  await env.OAUTH_KV.put(libraryKey(hash), email);
}
