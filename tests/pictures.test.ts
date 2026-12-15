import { afterEach, describe, expect, it, vi } from "vitest";
import { proxiedPicture } from "../src/worker/pictures.js";

const ask = (url: string) =>
  proxiedPicture(
    new Request(
      `https://kim.example/api/browser/picture?url=${encodeURIComponent(url)}`,
    ),
  );

describe("a picture fetched for Copy picture", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("refuses what isn't a public https address", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    for (const url of [
      "not a url",
      "http://example.com/a.png",
      "https://localhost/a.png",
      "https://10.0.0.1/a.png",
      "https://[::1]/a.png",
      "https://user:pass@example.com/a.png",
      "https://kim.example/api/browser/me",
    ])
      expect((await ask(url)).status, url).toBe(400);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("gives back a picture, a font or a stylesheet, and never as a page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<svg onload=alert(1)>", {
            headers: { "content-type": "image/svg+xml" },
          }),
      ),
    );
    const response = await ask("https://example.com/a.svg");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain(
      "sandbox",
    );
    expect(response.headers.get("content-disposition")).toBe("attachment");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("refuses anything else", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<html>", { headers: { "content-type": "text/html" } }),
      ),
    );
    expect((await ask("https://example.com/")).status).toBe(415);
  });
});
