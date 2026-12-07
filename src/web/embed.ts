/**
 * An embedded interview: the page at `/e/<embed token>`, framed in another
 * app such as a Multica issue. It has no sign-in (the frame can't keep our
 * cookie), so the link itself carries it: its API and socket are under
 * the same path, and it shows only this interview.
 */
export const embedToken =
  /^\/e\/([A-Za-z0-9_-]{32})\/?$/.exec(window.location.pathname)?.[1] ?? null;

/** Where an interview's browser routes are: under the embed link when framed. */
export const browserApi = (token: string) =>
  embedToken ? `/e/${embedToken}/api` : `/api/browser/${token}`;

/** The interview's live socket, by path. */
export const socketPath = (token: string) =>
  embedToken ? `/e/${embedToken}/ws` : `/ws/${token}`;
