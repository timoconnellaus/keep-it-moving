import { ttlCache } from "./cache.js";
import type { Env } from "./env.js";
import { sha256 } from "../server/keys.js";

/**
 * The embed directory: whose workspace holds the interview an embed link
 * opens, and its browser token, by the embed token's hash, so the Worker
 * can route the frame's requests there without a sign-in. The owner's hub
 * checks the embed token again on every request, so a revoked link stops
 * at once even while an isolate still has its entry cached.
 */
export interface Embed {
  owner: string;
  token: string;
}

const embedKey = (hash: string) => `embed:${hash}`;

/** An embed page, `/e/<embed token>`, and its API and socket under it. */
export const EMBED_PATH = /^\/e\/([A-Za-z0-9_-]{32})(\/.*)?$/;

const embeds = ttlCache<Embed | null>(30_000);

export async function embedFor(
  env: Env,
  embedToken: string,
): Promise<Embed | null> {
  const hash = await sha256(embedToken);
  return embeds.get(hash, () =>
    env.OAUTH_KV.get<Embed>(embedKey(hash), "json"),
  );
}

export async function recordEmbed(env: Env, embedToken: string, embed: Embed) {
  const hash = await sha256(embedToken);
  const entry = { owner: embed.owner.toLowerCase(), token: embed.token };
  embeds.set(hash, entry);
  await env.OAUTH_KV.put(embedKey(hash), JSON.stringify(entry));
}

export async function forgetEmbed(env: Env, hash: string) {
  embeds.set(hash, null);
  await env.OAUTH_KV.delete(embedKey(hash));
}

/**
 * Who may frame an embed: EMBED_FRAME_ANCESTORS, or anyone. Anyone means no
 * frame-ancestors at all: "*" matches only http(s) ancestors, and Multica
 * frames comments' html inside a sandboxed srcdoc frame (an opaque origin),
 * in a desktop app on its own scheme, which "*" refuses.
 */
export const frameAncestors = (env: Env) =>
  env.EMBED_FRAME_ANCESTORS?.trim() || null;

/**
 * Headers that let another site frame a response. An artifact's view keeps
 * its sandbox; frame-ancestors checks every ancestor, Multica's page as well
 * as the embed, so it gets the same list (and this site).
 */
export function framable(response: Response, env: Env, sandbox = false) {
  const headers = new Headers(response.headers);
  const ancestors = frameAncestors(env);
  headers.delete("x-frame-options");
  const policy = [
    ...(sandbox ? ["sandbox allow-scripts"] : []),
    ...(ancestors
      ? [`frame-ancestors ${sandbox ? `'self' ${ancestors}` : ancestors}`]
      : []),
  ].join("; ");
  if (policy) headers.set("content-security-policy", policy);
  else headers.delete("content-security-policy");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
