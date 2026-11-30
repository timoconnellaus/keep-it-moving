import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { findBrowser, renderLiveShot } from "../src/render.js";
import {
  injectPicker,
  locateSource,
  mapSource,
  PICKER_PATH,
  serverUrlIn,
  SHOT_PATH,
  shotRequest,
  startReviewProxy,
  withFrameAncestors,
  type ShotRequest,
} from "../src/review.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

describe("serverUrlIn", () => {
  it("finds the URL a dev server prints, colour codes and all", () => {
    expect(
      serverUrlIn(
        "\u001b[32m  ➜  \u001b[39mLocal:   \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m\n",
      ),
    ).toBe("http://localhost:5173/");
    expect(serverUrlIn("- Local: http://localhost:3000\n")).toBe(
      "http://localhost:3000/",
    );
    expect(serverUrlIn("Ready on http://127.0.0.1:8787.")).toBe(
      "http://127.0.0.1:8787/",
    );
  });

  it("turns listening-everywhere addresses into localhost", () => {
    expect(serverUrlIn("Listening on http://0.0.0.0:4000/app")).toBe(
      "http://localhost:4000/app",
    );
  });

  it("ignores URLs that aren't on this machine", () => {
    expect(serverUrlIn("Docs at https://vite.dev/guide")).toBeNull();
  });
});

describe("injectPicker", () => {
  const tag = `<script src="${PICKER_PATH}"></script>`;
  it("goes first in the head", () => {
    expect(injectPicker('<!doctype html><html><head lang="en"><title>x')).toBe(
      `<!doctype html><html><head lang="en">${tag}<title>x`,
    );
  });
  it("goes after a doctype when there's no head or html tag", () => {
    expect(injectPicker("<!DOCTYPE html><p>hi")).toBe(
      `<!DOCTYPE html>${tag}<p>hi`,
    );
  });
});

describe("withFrameAncestors", () => {
  it("replaces the app's frame-ancestors and keeps the rest", () => {
    expect(
      withFrameAncestors("default-src 'self'; frame-ancestors 'none'", [
        "https://kim.test",
      ]),
    ).toBe("default-src 'self'; frame-ancestors https://kim.test");
    expect(withFrameAncestors(undefined, ["https://kim.test"])).toBe(
      "frame-ancestors https://kim.test",
    );
  });
});

/** A stand-in dev server: a page, a redirect, an asset, and an HMR socket. */
async function devServer() {
  const seen: Array<{ url: string; host?: string; origin?: string }> = [];
  const server: Server = createServer((request, response) => {
    seen.push({
      url: request.url ?? "",
      host: request.headers.host,
      origin: request.headers.origin,
    });
    if (request.url === "/old")
      return void response
        .writeHead(302, { location: `http://${request.headers.host}/new` })
        .end();
    if (request.url === "/login")
      return void response
        .writeHead(200, {
          "content-type": "text/plain",
          "set-cookie": ["sid=abc; Path=/; HttpOnly; SameSite=Lax"],
        })
        .end("ok");
    if (request.url === "/app.js")
      return void response
        .writeHead(200, { "content-type": "text/javascript" })
        .end("console.log(1)");
    response
      .writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "x-frame-options": "DENY",
        "content-security-policy": "script-src 'self'; frame-ancestors 'none'",
      })
      .end(
        "<!doctype html><html><head><title>App</title></head><body>Hi</body></html>",
      );
  });
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket, request) => {
    socket.send(`hello ${request.headers.host}`);
    socket.on("message", (data) => socket.send(`echo ${String(data)}`));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  cleanups.push(
    () =>
      new Promise<void>((done) => {
        sockets.close();
        server.closeAllConnections();
        server.close(() => done());
      }),
  );
  return { url: new URL(`http://127.0.0.1:${port}/`), seen };
}

async function proxied(
  target: URL,
  onShot?: (request: ShotRequest, cookie: string | null) => void,
) {
  const proxy = await startReviewProxy({
    target,
    ancestors: ["https://kim.test"],
    script: "window.kimPicker = true;",
    ...(onShot ? { onShot } : {}),
  });
  cleanups.push(() => proxy.close());
  return proxy;
}

describe("startReviewProxy", () => {
  it("adds the picker to pages, and only the interviewer may frame them", async () => {
    const app = await devServer();
    const proxy = await proxied(app.url);
    expect(proxy.url).toMatch(/^http:\/\/localhost:\d+\/$/);

    const page = await fetch(proxy.url, {
      headers: { origin: proxy.origin },
    });
    expect(page.headers.get("x-frame-options")).toBeNull();
    expect(page.headers.get("content-security-policy")).toBe(
      "script-src 'self'; frame-ancestors https://kim.test",
    );
    const html = await page.text();
    expect(html).toContain(
      `<head><script src="${PICKER_PATH}"></script><title>App</title>`,
    );
    // The dev server sees itself asked directly.
    expect(app.seen[0]).toMatchObject({
      host: app.url.host,
      origin: app.url.origin,
    });

    const picker = await fetch(new URL(PICKER_PATH, proxy.origin));
    expect(await picker.text()).toBe("window.kimPicker = true;");
    const asset = await fetch(new URL("/app.js", proxy.origin));
    expect(await asset.text()).toBe("console.log(1)");
  });

  it("keeps redirects on the proxy", async () => {
    const app = await devServer();
    const proxy = await proxied(app.url);
    const moved = await fetch(new URL("/old", proxy.origin), {
      redirect: "manual",
    });
    expect(moved.headers.get("location")).toBe(`${proxy.origin}/new`);
  });

  it("passes websockets through, for HMR", async () => {
    const app = await devServer();
    const proxy = await proxied(app.url);
    const socket = new WebSocket(proxy.origin.replace("http", "ws") + "/hmr");
    const messages: string[] = [];
    await new Promise<void>((done, fail) => {
      socket.on("error", fail);
      socket.on("message", (data) => {
        messages.push(String(data));
        if (messages.length === 1) socket.send("ping");
        else done();
      });
    });
    socket.close();
    expect(messages).toEqual([`hello ${app.url.host}`, "echo ping"]);
  });

  it("says the dev server isn't answering, in a page the interviewer may frame", async () => {
    const proxy = await proxied(new URL("http://127.0.0.1:9/"));
    const page = await fetch(proxy.url);
    expect(page.status).toBe(502);
    expect(page.headers.get("content-security-policy")).toBe(
      "frame-ancestors https://kim.test",
    );
    expect(await page.text()).toContain("The dev server isn't answering");
  });
});

describe("locateSource", () => {
  const tracked = () => [
    "src/web/Home.tsx",
    "src/web/Chat.tsx",
    "docs/Home.tsx.md",
    "apps/a/src/Page.tsx",
    "apps/b/src/Page.tsx",
  ];
  it("names a source from the folder the agent works in, not the dev server's root", () => {
    expect(locateSource("/Home.tsx:94", () => false, tracked)).toBe(
      "/src/web/Home.tsx:94",
    );
    expect(locateSource("/web/Chat.tsx:7:3", () => false, tracked)).toBe(
      "/src/web/Chat.tsx:7:3",
    );
  });
  it("leaves one that is already right, or that none or several files match", () => {
    expect(
      locateSource(
        "/src/web/Home.tsx:94",
        (path) => path === "src/web/Home.tsx",
        () => {
          throw new Error("not asked");
        },
      ),
    ).toBe("/src/web/Home.tsx:94");
    expect(locateSource("/Gone.tsx:1", () => false, tracked)).toBe(
      "/Gone.tsx:1",
    );
    expect(locateSource("/src/Page.tsx:5", () => false, tracked)).toBe(
      "/src/Page.tsx:5",
    );
  });
});

describe("shotRequest", () => {
  const good = {
    id: "abcdefghij0123456789wxyz",
    route: "/cart",
    width: 1280,
    height: 800,
    scrollX: 0,
    scrollY: 300,
    x: 40,
    y: 50,
  };
  it("takes a well-formed request", () => {
    expect(shotRequest(good)).toEqual({ ...good, source: null });
    expect(shotRequest({ ...good, source: "/src/Pay.tsx:14:7" })?.source).toBe(
      "/src/Pay.tsx:14:7",
    );
    expect(shotRequest({ ...good, source: "../x:1:1" })?.source).toBeNull();
  });
  it("refuses an id that isn't one, or a route off the app", () => {
    expect(shotRequest({ ...good, id: "../../etc/passwd" })).toBeNull();
    expect(shotRequest({ ...good, route: "https://evil.test/" })).toBeNull();
    expect(shotRequest({ ...good, width: "wide" })).toBeNull();
  });
});

describe("the proxy's screenshots and cookies", () => {
  it("leaves the app's cookies as they are: the review frames it on its own origin", async () => {
    const app = await devServer();
    const proxy = await proxied(app.url);
    const response = await fetch(new URL("/login", proxy.origin));
    expect(response.headers.getSetCookie()).toEqual([
      "sid=abc; Path=/; HttpOnly; SameSite=Lax",
    ]);
  });

  it("lets only its own origin frame the app, unless told who may", async () => {
    const app = await devServer();
    const proxy = await startReviewProxy({ target: app.url, script: "" });
    cleanups.push(() => proxy.close());
    const page = await fetch(proxy.url);
    expect(page.headers.get("content-security-policy")).toBe(
      "script-src 'self'; frame-ancestors 'self'",
    );
  });

  it("keeps /__kim/ for kim: the review's handler answers, and nothing there reaches the app", async () => {
    const app = await devServer();
    const proxy = await startReviewProxy({
      target: app.url,
      script: "",
      local: (incoming, outgoing, origin) => {
        if (incoming.url !== "/__kim/review") return false;
        outgoing.writeHead(200, { "content-type": "text/plain" }).end(origin);
        return true;
      },
    });
    cleanups.push(() => proxy.close());
    const before = app.seen.length;
    const review = await fetch(new URL("/__kim/review", proxy.origin));
    expect(await review.text()).toBe(proxy.origin);
    expect((await fetch(new URL("/__kim/else", proxy.origin))).status).toBe(
      404,
    );
    expect(app.seen).toHaveLength(before);
  });

  it("takes a screenshot request from the picker, with the frame's cookies", async () => {
    const app = await devServer();
    const asked: Array<[ShotRequest, string | null]> = [];
    const proxy = await proxied(app.url, (request, cookie) =>
      asked.push([request, cookie]),
    );
    const body = JSON.stringify({
      id: "abcdefghij0123456789wxyz",
      route: "/",
      width: 390,
      height: 844,
      scrollX: 0,
      scrollY: 0,
      x: 10,
      y: 10,
    });
    const shot = (headers: Record<string, string>) =>
      fetch(new URL(SHOT_PATH, proxy.origin), {
        method: "POST",
        headers,
        body,
      });
    // Another page can't ask: no custom header, or the wrong origin.
    expect((await shot({ "content-type": "application/json" })).status).toBe(
      403,
    );
    expect(
      (
        await shot({
          "content-type": "application/json",
          "x-kim-shot": "1",
          origin: "https://evil.test",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await shot({
          "content-type": "application/json",
          "x-kim-shot": "1",
          origin: proxy.origin,
          cookie: "sid=abc",
        })
      ).status,
    ).toBe(202);
    expect(asked).toEqual([
      [expect.objectContaining({ route: "/", width: 390 }), "sid=abc"],
    ]);
    // The dev server never sees these.
    expect(app.seen.some((request) => request.url.startsWith("/__kim"))).toBe(
      false,
    );
  });
});

const browser = (() => {
  try {
    return findBrowser();
  } catch {
    return null;
  }
})();

describe.skipIf(!browser)("renderLiveShot", () => {
  it("renders the page through the proxy, signed in with the frame's cookies", async () => {
    const cookies: Array<string | undefined> = [];
    const server = createServer((request, response) => {
      cookies.push(request.headers.cookie);
      response
        .writeHead(200, { "content-type": "text/html" })
        .end(
          "<!doctype html><html><head></head><body><h1>Cart</h1></body></html>",
        );
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    cleanups.push(
      () => new Promise<void>((done) => server.close(() => done())),
    );
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const proxy = await proxied(new URL(`http://127.0.0.1:${port}/`));
    const png = await renderLiveShot(
      {
        url: `${proxy.origin}/cart`,
        cookie: "sid=abc",
        width: 390,
        height: 600,
        scrollX: 0,
        scrollY: 0,
        x: 30,
        y: 30,
      },
      browser!,
    );
    expect([...png.subarray(0, 4)]).toEqual([137, 80, 78, 71]);
    // 390 px wide, as the frame was.
    expect(png.readUInt32BE(16)).toBe(390);
    expect(cookies[0]).toBe("sid=abc");
  }, 40_000);
});

describe("mapSource", () => {
  // Line 1 -> source line 1, line 2 -> 2, line 3 unmapped, line 4 -> 4.
  const map = {
    version: 3,
    sources: ["/repo/app/src/Pay.tsx"],
    mappings: "AAAA;AACA;;AAEA",
  };
  const module = (sourceMap: object) =>
    `line1\nline2\nline3\nline4\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(sourceMap)).toString("base64")}\n`;

  it("maps a compiled line back to the source, named from the app's root", async () => {
    const text = async () => module(map);
    expect(await mapSource("/src/Pay.tsx:4:3", text, "/repo/app")).toBe(
      "/src/Pay.tsx:4",
    );
    expect(await mapSource("/src/Pay.tsx:2:1", text, "/repo/app")).toBe(
      "/src/Pay.tsx:2",
    );
  });

  it("resolves a source named relative to the module", async () => {
    const text = async () => module({ ...map, sources: ["Pay.tsx"] });
    expect(await mapSource("/src/Pay.tsx:4:1", text, "/elsewhere")).toBe(
      "/src/Pay.tsx:4",
    );
  });

  it("says nothing without a map, or for a line it doesn't cover", async () => {
    expect(await mapSource("/src/a.ts:1:1", async () => "x", "/")).toBeNull();
    expect(
      await mapSource("/src/Pay.tsx:3:1", async () => module(map), "/"),
    ).toBeNull();
    expect(await mapSource("not a position", async () => "", "/")).toBeNull();
  });
});
