import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import {
  injectPicker,
  PICKER_PATH,
  serverUrlIn,
  startReviewProxy,
  withFrameAncestors,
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

async function proxied(target: URL) {
  const proxy = await startReviewProxy({
    target,
    ancestors: ["https://kim.test"],
    script: "window.kimPicker = true;",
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
