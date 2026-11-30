/**
 * A live frame shows a running app from this machine's dev server, through
 * `kim review serve`. Its URL must be on the loopback interface: the frame
 * runs the page with its own origin (so it can sign in and keep state),
 * which is only safe for the user's own local app, never another site.
 */
export const LIVE_URL_HINT =
  "A live frame's content is its URL on this machine, such as http://localhost:4417/, from `kim review serve`";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLiveUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      LOOPBACK.has(url.hostname) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

/** A live frame's sandbox: its own origin and what an app needs, nothing of the page around it. */
export const LIVE_SANDBOX =
  "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

/**
 * Chrome asks before a public site's frame may load a page on this
 * machine; the frame needs the permission delegated to ask at all.
 */
export const LIVE_ALLOW =
  "local-network-access; local-network; loopback-network";
