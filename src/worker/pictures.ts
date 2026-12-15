/**
 * A picture, font or stylesheet from another site, for Copy picture. A
 * mockup's frame is sandboxed with an opaque origin, so it can only read
 * what its host sends with a CORS header; anything else the mockup shows
 * would be missing from the copied picture. The signed-in page asks for
 * those here.
 *
 * It fetches only what anyone could: https, no cookies or credentials, and
 * only pictures, fonts and stylesheets come back. The answer can't run as a
 * page of this site, whatever it holds (an SVG may carry script).
 */
const MAX_BYTES = 8 * 1024 * 1024;
/** Pictures, fonts (under the names servers give them) and the stylesheets that name fonts. */
const CARRIED =
  /^(image\/|font\/|text\/css|application\/(x-)?font-|application\/vnd\.ms-fontobject)/i;

const refuse = (status: number, message: string) =>
  new Response(message, { status });

export async function proxiedPicture(request: Request): Promise<Response> {
  const here = new URL(request.url);
  let target: URL;
  try {
    target = new URL(here.searchParams.get("url") ?? "");
  } catch {
    return refuse(400, "Not an address");
  }
  const host = target.hostname;
  if (
    target.protocol !== "https:" ||
    target.username ||
    target.password ||
    host === here.hostname ||
    !host.includes(".") ||
    /^[\d.]+$/.test(host) ||
    host.startsWith("[")
  )
    return refuse(400, "Not an address this fetches");
  let response: Response;
  try {
    response = await fetch(target, {
      headers: { accept: "image/*,font/*,text/css" },
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    return refuse(502, "Unreachable");
  }
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || !CARRIED.test(type))
    return refuse(415, "Not a picture, a font or a stylesheet");
  if (Number(response.headers.get("content-length") ?? 0) > MAX_BYTES)
    return refuse(413, "Too large");
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > MAX_BYTES) return refuse(413, "Too large");
  return new Response(bytes, {
    headers: {
      "content-type": type,
      "content-disposition": "attachment",
      "content-security-policy": "sandbox; default-src 'none'",
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=300",
    },
  });
}
