import { spawn, spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";

/**
 * `kim inbox screenshot`, on this machine: an html or svg artifact, as its
 * frame serves it, rendered in a Chrome, Edge or Chromium already
 * installed here, driven headless over the DevTools protocol on a pipe (no
 * port, no dependency). The page is served to the browser from memory with
 * the same sandbox headers the site's frame uses, so its scripts run in an
 * opaque origin that can't reach this machine's other pages or files.
 */

/** A file the page loads, which kim serves to the browser itself. */
export interface ServedFile {
  type: string;
  body: Buffer;
}

export interface RenderInput {
  /**
   * Files under the page's own address that kim serves (the design
   * viewer's scripts), so they load as the site serves them, with no
   * request from the page to the network.
   */
  files?: (path: string) => Promise<ServedFile | null>;
  format: "html" | "svg";
  content: string;
  width: number;
  /** The frame's height, which the viewport starts at. */
  height: number;
  fullPage: boolean;
}

/** A full page is cut off here: a screenshot past this is no use to read. */
const MAX_HEIGHT = 16_384;
/** How long a render may take, launch to capture. */
const RENDER_MS = 30_000;
/**
 * The site's frame serves artifacts with these (ARTIFACT_VIEW_HEADERS in
 * server/artifactView.ts, not imported so the CLI package stays small): an
 * opaque origin for scripts, and no referrer on what the page loads.
 */
const SANDBOX_HEADERS = {
  "content-security-policy": "sandbox allow-scripts",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};
/** Where the page appears to come from. It never reaches the network. */
export const PAGE_URL = "http://artifact.localhost/";

/** Waits for the page's fonts, then measures how tall it is. */
const SETTLE_AND_MEASURE = `(async () => {
  // A design draws itself once its viewer loads; wait for it to finish.
  const until = Date.now() + 25000;
  while (document.getElementById("kim-design-root") && !document.documentElement.dataset.kimRendered && Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 100));
  if (document.fonts) await document.fonts.ready;
  await new Promise((resolve) => setTimeout(resolve, 300));
  return Math.ceil(Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0));
})()`;

let sandboxed: boolean | undefined;

/**
 * Whether this process already runs inside a macOS sandbox (sandbox-exec):
 * there a sandbox can't be applied again, so Chrome's own fails to start its
 * GPU and renderer processes. The outer sandbox stands in for it.
 */
export function inMacSandbox(): boolean {
  if (process.platform !== "darwin") return false;
  sandboxed ??=
    spawnSync(
      "/usr/bin/sandbox-exec",
      ["-p", "(version 1)(allow default)", "/usr/bin/true"],
      { stdio: "ignore" },
    ).status !== 0;
  return sandboxed;
}

/** No browser to render with: the caller says what to do instead. */
export class NoBrowser extends Error {}

/** Chromium-family browsers kim can drive, most likely first. */
function candidates(): string[] {
  const home = homedir();
  if (process.platform === "darwin")
    return [
      "Google Chrome.app/Contents/MacOS/Google Chrome",
      "Chromium.app/Contents/MacOS/Chromium",
      "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "Brave Browser.app/Contents/MacOS/Brave Browser",
      "Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    ].flatMap((app) => [
      join("/Applications", app),
      join(home, "Applications", app),
    ]);
  if (process.platform === "win32") {
    const roots = [
      process.env.PROGRAMFILES,
      process.env["PROGRAMFILES(X86)"],
      process.env.LOCALAPPDATA,
    ].filter((root): root is string => Boolean(root));
    return [
      "Google\\Chrome\\Application\\chrome.exe",
      "Microsoft\\Edge\\Application\\msedge.exe",
      "Chromium\\Application\\chrome.exe",
      "BraveSoftware\\Brave-Browser\\Application\\brave.exe",
    ].flatMap((exe) => roots.map((root) => join(root, exe)));
  }
  const onPath = [
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "microsoft-edge",
    "brave-browser",
    "chrome",
    "chrome-headless-shell",
  ].flatMap((name) => {
    const found = spawnSync("which", [name], { encoding: "utf8" });
    return found.status === 0 ? [found.stdout.trim()] : [];
  });
  // Browsers Playwright and Puppeteer downloaded, common in cloud sessions.
  const cached = (dir: string, inner: string[]) => {
    try {
      return readdirSync(dir)
        .sort()
        .reverse()
        .flatMap((version) => inner.map((path) => join(dir, version, path)));
    } catch {
      return [];
    }
  };
  return [
    ...onPath,
    ...cached(join(home, ".cache", "ms-playwright"), [
      "chrome-linux/chrome",
      "chrome-linux64/chrome",
      "chrome-headless-shell-linux64/chrome-headless-shell",
    ]),
    ...cached(join(home, ".cache", "puppeteer", "chrome"), [
      "chrome-linux64/chrome",
    ]),
    ...cached(join(home, ".cache", "puppeteer", "chrome-headless-shell"), [
      "chrome-headless-shell-linux64/chrome-headless-shell",
    ]),
  ];
}

const runnable = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The browser to render with: KIM_BROWSER if set, else the first found. */
export function findBrowser(env = process.env): string {
  const chosen = env.KIM_BROWSER;
  if (chosen) {
    if (runnable(chosen)) return chosen;
    throw new NoBrowser(`KIM_BROWSER (${chosen}) isn't a browser kim can run`);
  }
  const found = candidates().find(runnable);
  if (!found)
    throw new NoBrowser(
      "No Chrome, Edge or Chromium found on this machine (set KIM_BROWSER to one)",
    );
  return found;
}

interface Message {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message: string };
  sessionId?: string;
}

/** The DevTools protocol over --remote-debugging-pipe: JSON, NUL-separated. */
export function devtools(input: Writable, output: Readable) {
  let next = 1;
  let buffer = "";
  const waiting = new Map<
    number,
    {
      resolve: (result: Record<string, unknown>) => void;
      reject: (error: Error) => void;
    }
  >();
  const listeners = new Set<(message: Message) => void>();
  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf("\0")) >= 0) {
      const message = JSON.parse(buffer.slice(0, end)) as Message;
      buffer = buffer.slice(end + 1);
      if (message.id !== undefined) {
        const pending = waiting.get(message.id);
        waiting.delete(message.id);
        if (message.error) pending?.reject(new Error(message.error.message));
        else pending?.resolve(message.result ?? {});
      } else for (const listen of listeners) listen(message);
    }
  });
  return {
    send(
      method: string,
      params: Record<string, unknown> = {},
      sessionId?: string,
    ): Promise<Record<string, unknown>> {
      const id = next++;
      input.write(
        `${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`,
      );
      return new Promise((resolve, reject) =>
        waiting.set(id, { resolve, reject }),
      );
    },
    on(listen: (message: Message) => void) {
      listeners.add(listen);
    },
    fail(error: Error) {
      for (const pending of waiting.values()) pending.reject(error);
      waiting.clear();
    },
  };
}

/**
 * One render in a fresh headless browser, laid out at exactly `width` (as
 * the canvas frames it), after its fonts load, and with `fullPage` as tall
 * as the page. The browser and its profile go however it ends.
 */
export function renderScreenshot(
  input: RenderInput,
  browser = findBrowser(),
): Promise<{ png: Buffer; height: number }> {
  return inBrowser(input, browser, (send) => capture(send, input));
}

/** Sets the page's controls as its frame does, then lets it settle. */
const applyState = (values: Record<string, string>) => `(async () => {
  window.postMessage({ type: "kim-set", values: ${JSON.stringify(values).replace(/</g, "\\u003c")} }, "*");
  await new Promise((resolve) => setTimeout(resolve, 50));
  if (document.fonts) await document.fonts.ready;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await new Promise((resolve) => setTimeout(resolve, 250));
  return Math.ceil(Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0));
})()`;

/**
 * One picture of the page for each state of its controls, in one browser:
 * the page as its frame serves it (so it carries the script that applies
 * `kim-set`), each state the whole set of values, as tall as the page so a
 * change below the fold shows.
 */
export function renderStates(
  input: Omit<RenderInput, "fullPage">,
  states: Array<Record<string, string>>,
  browser = findBrowser(),
): Promise<Array<{ png: Buffer; height: number }>> {
  return inBrowser({ ...input, fullPage: true }, browser, async (send) => {
    await send("Runtime.evaluate", {
      expression: SETTLE_AND_MEASURE,
      awaitPromise: true,
      returnByValue: true,
    });
    // Still pictures: a running animation would make two states that are
    // the same look different, by the moment each was taken.
    await send("Runtime.evaluate", {
      expression: `(() => {
        const still = document.createElement("style");
        still.textContent = "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";
        (document.head || document.documentElement).appendChild(still);
      })()`,
    });
    const shots: Array<{ png: Buffer; height: number }> = [];
    for (const values of states) {
      const measured = (await send("Runtime.evaluate", {
        expression: applyState(values),
        awaitPromise: true,
        returnByValue: true,
      })) as { result?: { value?: unknown } };
      const full = Number(measured.result?.value);
      const height = Number.isFinite(full)
        ? Math.min(Math.max(input.height, full), MAX_HEIGHT)
        : input.height;
      await send("Emulation.setDeviceMetricsOverride", {
        width: input.width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const { data } = (await send("Page.captureScreenshot", {
        format: "png",
      })) as { data: string };
      shots.push({ png: Buffer.from(data, "base64"), height });
    }
    return shots;
  });
}

/** The DevTools protocol, for one page. */
export type Send = (
  method: string,
  params?: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

/**
 * Loads the page in a fresh headless browser, as its frame serves it, and
 * runs `work` on it. The browser and its profile go however it ends.
 */
export async function inBrowser<T>(
  input: RenderInput | null,
  browser: string,
  work: (send: Send) => Promise<T>,
  opener: (cdp: ReturnType<typeof devtools>) => Promise<Send> = (cdp) =>
    open(cdp, input!),
  ms = RENDER_MS,
): Promise<T> {
  const profile = mkdtempSync(join(tmpdir(), "kim-browser-"));
  const child = spawn(
    browser,
    [
      "--headless",
      "--remote-debugging-pipe",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--hide-scrollbars",
      "--mute-audio",
      // Never the system keychain: a fresh HOME (a sandbox, a test) makes it wait.
      "--use-mock-keychain",
      "--password-store=basic",
      // Chrome refuses its sandbox as root, as in most containers, and
      // can't set it up inside another macOS sandbox.
      ...(process.getuid?.() === 0 || inMacSandbox() ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr!.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-2_000);
  });
  const pipeIn = child.stdio[3] as Writable;
  const pipeOut = child.stdio[4] as Readable;
  // A browser that died closes the pipe; the exit says why.
  pipeIn.on("error", () => undefined);
  pipeOut.on("error", () => undefined);
  const cdp = devtools(pipeIn, pipeOut);
  const exited = new Promise<never>((_, reject) => {
    child.once("error", (error) =>
      reject(new Error(`${browser} didn't start: ${error.message}`)),
    );
    child.once("exit", (code) =>
      reject(
        new Error(
          `${browser} exited (${code ?? "signal"}) before it was done${stderr.trim() ? `: ${stderr.trim().split("\n").pop()}` : ""}`,
        ),
      ),
    );
  });
  exited.catch((error: Error) => cdp.fail(error));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      opener(cdp).then(work),
      exited,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("The page took too long to render")),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    child.removeAllListeners("exit");
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((resolve) => child.once("exit", resolve));
      void cdp.send("Browser.close").catch(() => undefined);
      const kill = setTimeout(() => child.kill("SIGKILL"), 2_000);
      await gone;
      clearTimeout(kill);
    }
    rmSync(profile, { recursive: true, force: true });
  }
}

/** A page with the artifact loaded, at the frame's size. */
async function open(
  cdp: ReturnType<typeof devtools>,
  input: RenderInput,
): Promise<Send> {
  const { targetId } = (await cdp.send("Target.createTarget", {
    url: "about:blank",
  })) as { targetId: string };
  const { sessionId } = (await cdp.send("Target.attachToTarget", {
    targetId,
    flatten: true,
  })) as { sessionId: string };
  const send = (method: string, params: Record<string, unknown> = {}) =>
    cdp.send(method, params, sessionId);
  const headers = {
    ...SANDBOX_HEADERS,
    "content-type":
      input.format === "svg"
        ? "image/svg+xml; charset=utf-8"
        : "text/html; charset=utf-8",
  };
  const body = Buffer.from(input.content, "utf8").toString("base64");
  let loaded: () => void;
  const load = new Promise<void>((resolve) => (loaded = resolve));
  const respond = (
    requestId: string,
    status: number,
    responseHeaders: Record<string, string>,
    content: string,
  ) =>
    send("Fetch.fulfillRequest", {
      requestId,
      responseCode: status,
      responseHeaders: Object.entries(responseHeaders).map(([name, value]) => ({
        name,
        value,
      })),
      body: content,
    });
  const fulfill = async (requestId: string, url: string) => {
    const path = url.slice(PAGE_URL.length - 1).split(/[?#]/)[0]!;
    if (path === "/" || !input.files)
      return respond(requestId, 200, headers, body);
    const file = await input.files(path).catch(() => null);
    if (!file) return respond(requestId, 404, {}, "");
    // The page's scripts run in an opaque origin, so modules need CORS.
    return respond(
      requestId,
      200,
      { "content-type": file.type, "access-control-allow-origin": "*" },
      file.body.toString("base64"),
    );
  };
  cdp.on((message) => {
    if (message.sessionId !== sessionId) return;
    if (message.method === "Fetch.requestPaused")
      void fulfill(
        String(message.params!.requestId),
        String((message.params!.request as { url: string }).url),
      ).catch(() => undefined);
    if (message.method === "Page.loadEventFired") loaded();
  });
  await send("Emulation.setDeviceMetricsOverride", {
    width: input.width,
    height: input.height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Fetch.enable", {
    patterns: [{ urlPattern: input.files ? `${PAGE_URL}*` : PAGE_URL }],
  });
  await send("Page.enable");
  await send("Page.navigate", { url: PAGE_URL });
  await load;
  return send;
}

async function capture(
  send: Send,
  input: RenderInput,
): Promise<{ png: Buffer; height: number }> {
  let height = input.height;
  const viewport = () =>
    send("Emulation.setDeviceMetricsOverride", {
      width: input.width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  const measured = (await send("Runtime.evaluate", {
    expression: SETTLE_AND_MEASURE,
    awaitPromise: true,
    returnByValue: true,
  })) as { result?: { value?: unknown } };
  const full = Number(measured.result?.value);
  if (input.fullPage && Number.isFinite(full)) {
    const tall = Math.min(Math.max(height, full), MAX_HEIGHT);
    if (tall !== height) {
      height = tall;
      await viewport();
    }
  }
  const { data } = (await send("Page.captureScreenshot", {
    format: "png",
  })) as { data: string };
  return { png: Buffer.from(data, "base64"), height };
}

/** A running app's page, as a review (`kim review start`) sees it when a pin is placed. */
export interface LiveShot {
  /** The page through the review proxy. */
  url: string;
  /** The frame's cookies, so the page is signed in as the user sees it. */
  cookie: string | null;
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  /** The pin, in the viewport's pixels, marked on the screenshot. */
  x: number;
  y: number;
}

/** Scrolls to where the user was, and rings the pin's spot. */
const PLACE_AND_MARK = (shot: LiveShot) => `(async () => {
  if (document.fonts) await document.fonts.ready;
  await new Promise((resolve) => setTimeout(resolve, 400));
  window.scrollTo(${Number(shot.scrollX)}, ${Number(shot.scrollY)});
  await new Promise((resolve) => setTimeout(resolve, 150));
  const ring = document.createElement("div");
  ring.style.cssText = "position:fixed;left:${Math.round(shot.x) - 18}px;top:${Math.round(shot.y) - 18}px;width:36px;height:36px;border:3px solid #f2357b;border-radius:50%;box-shadow:0 0 0 2px #fff;z-index:2147483647;pointer-events:none";
  document.documentElement.appendChild(ring);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return true;
})()`;

/**
 * A screenshot of a running app's page at the size and scroll the user
 * had, the pin's spot ringed. The page loads from the review proxy, with
 * the frame's cookies added to its own requests only.
 */
export function renderLiveShot(
  shot: LiveShot,
  browser = findBrowser(),
): Promise<Buffer> {
  const origin = new URL(shot.url).origin;
  return inBrowser(
    null,
    browser,
    async (send) => {
      await send("Runtime.evaluate", {
        expression: PLACE_AND_MARK(shot),
        awaitPromise: true,
        returnByValue: true,
      });
      const { data } = (await send("Page.captureScreenshot", {
        format: "png",
      })) as { data: string };
      return Buffer.from(data, "base64");
    },
    async (cdp) => {
      const { targetId } = (await cdp.send("Target.createTarget", {
        url: "about:blank",
      })) as { targetId: string };
      const { sessionId } = (await cdp.send("Target.attachToTarget", {
        targetId,
        flatten: true,
      })) as { sessionId: string };
      const send = (method: string, params: Record<string, unknown> = {}) =>
        cdp.send(method, params, sessionId);
      let loaded: () => void;
      const load = new Promise<void>((resolve) => (loaded = resolve));
      cdp.on((message) => {
        if (message.sessionId !== sessionId) return;
        if (message.method === "Page.loadEventFired") loaded();
        if (message.method !== "Fetch.requestPaused") return;
        const request = message.params!.request as {
          headers: Record<string, string>;
        };
        const headers = Object.entries(request.headers)
          .filter(([name]) => name.toLowerCase() !== "cookie")
          .map(([name, value]) => ({ name, value }));
        if (shot.cookie) headers.push({ name: "Cookie", value: shot.cookie });
        void send("Fetch.continueRequest", {
          requestId: String(message.params!.requestId),
          headers,
        }).catch(() => undefined);
      });
      await send("Emulation.setDeviceMetricsOverride", {
        width: shot.width,
        height: shot.height,
        deviceScaleFactor: 1,
        mobile: shot.width < 600,
      });
      if (shot.cookie)
        await send("Fetch.enable", {
          patterns: [{ urlPattern: `${origin}/*` }],
        });
      await send("Page.enable");
      await send("Page.navigate", { url: shot.url });
      // A dev server's page may keep loading (HMR); a few seconds will do.
      await Promise.race([
        load,
        new Promise((resolve) => setTimeout(resolve, 8_000)),
      ]);
      return send;
    },
  );
}

/** Waits for the design viewer to draw, then asks it for the design as SVG. */
const EXPORT_SVG = `(async () => {
  const until = Date.now() + 25000;
  while (!document.documentElement.dataset.kimRendered && Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 100));
  const state = document.documentElement.dataset.kimRendered;
  if (state !== "ok") return { error: state === "error" ? "the design has an error; fix it in the interview" : "the viewer didn't finish drawing" };
  if (document.fonts) await document.fonts.ready;
  return { svg: await window.kimDesignSvg() };
})()`;

/**
 * The design viewer's scripts and styles, fetched from `site` for a page
 * kim serves to a local browser, so a design draws as its frame would.
 */
export function viewerFiles(
  site: string,
): (path: string) => Promise<ServedFile | null> {
  return async (path) => {
    if (!path.startsWith("/design-viewer/")) return null;
    const response = await fetch(`${site}${path}`);
    if (!response.ok) return null;
    return {
      type: response.headers.get("content-type") ?? "text/javascript",
      body: Buffer.from(await response.arrayBuffer()),
    };
  };
}

/**
 * A system design's preview, for the repo: its page, as its frame serves
 * it, drawn by the design viewer in a local headless browser, which
 * exports it as SVG. kim fetches the viewer's scripts from `site` and
 * serves them to the browser, as it serves the page.
 */
export function renderDesignSvg(
  page: string,
  site: string,
  browser = findBrowser(),
): Promise<string> {
  const files = viewerFiles(site);
  return inBrowser(
    {
      format: "html",
      content: page,
      width: 1280,
      height: 800,
      fullPage: false,
      files,
    },
    browser,
    async (send) => {
      const evaluated = (await send("Runtime.evaluate", {
        expression: EXPORT_SVG,
        awaitPromise: true,
        returnByValue: true,
      })) as { result?: { value?: { svg?: string; error?: string } } };
      const value = evaluated.result?.value;
      if (!value?.svg) throw new Error(value?.error ?? "no SVG came back");
      return value.svg;
    },
  );
}

/** A library page to draw: its path under .kim/, and the frame it is shown at. */
export interface PictureJob {
  path: string;
  width: number;
  height: number;
}
/** A library page's picture, and what it asked for that kim doesn't have. */
export interface Picture {
  jpeg: Buffer;
  w: number;
  h: number;
  missing: string[];
}

/** A picture is at most this wide; a wider frame is scaled down to it. */
const PICTURE_WIDTH = 800;
/** A long page's picture stops here, in the page's own pixels. */
const PICTURE_MAX_HEIGHT = 6_000;
/** One page may take this long, load to capture. */
const PICTURE_MS = 25_000;

const STILL = `(() => {
  const still = document.createElement("style");
  still.textContent = "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";
  (document.head || document.documentElement).appendChild(still);
})()`;

/**
 * Pictures of many pages in one browser, a few at a time: each page is
 * served from `files` at its own path, so what it links beside it loads
 * as it will from the library, and is drawn at its frame's width, as tall
 * as the page. `done` gets each picture, or why it couldn't be drawn, as
 * it finishes.
 */
export function renderPictures(
  jobs: PictureJob[],
  files: (path: string) => Promise<ServedFile | null>,
  done: (job: PictureJob, result: Picture | Error) => void | Promise<void>,
  options: { browser?: string; concurrency?: number } = {},
): Promise<void> {
  if (!jobs.length) return Promise.resolve();
  const browser = options.browser ?? findBrowser();
  let pipe: ReturnType<typeof devtools>;
  const draw = async (job: PictureJob): Promise<Picture> => {
    const cdp = pipe;
    const { targetId } = (await cdp.send("Target.createTarget", {
      url: "about:blank",
    })) as { targetId: string };
    try {
      const { sessionId } = (await cdp.send("Target.attachToTarget", {
        targetId,
        flatten: true,
      })) as { sessionId: string };
      const send = (method: string, params: Record<string, unknown> = {}) =>
        cdp.send(method, params, sessionId);
      const missing: string[] = [];
      let loaded: () => void;
      const load = new Promise<void>((resolve) => (loaded = resolve));
      const fulfill = async (requestId: string, url: string) => {
        let path = "";
        try {
          path = decodeURIComponent(new URL(url).pathname.slice(1));
        } catch {
          /* answered as missing */
        }
        const file = path ? await files(path).catch(() => null) : null;
        // The browser asks for a favicon by itself; the page didn't.
        if (!file && path !== "favicon.ico") missing.push(path || url);
        const headers = file
          ? {
              "content-type": file.type,
              "access-control-allow-origin": "*",
              ...(/^text\/html/.test(file.type) ? SANDBOX_HEADERS : {}),
            }
          : {};
        await send("Fetch.fulfillRequest", {
          requestId,
          responseCode: file ? 200 : 404,
          responseHeaders: Object.entries(headers).map(([name, value]) => ({
            name,
            value,
          })),
          body: file ? file.body.toString("base64") : "",
        });
      };
      cdp.on((message) => {
        if (message.sessionId !== sessionId) return;
        if (message.method === "Fetch.requestPaused")
          void fulfill(
            String(message.params!.requestId),
            String((message.params!.request as { url: string }).url),
          ).catch(() => undefined);
        if (message.method === "Page.loadEventFired") loaded();
      });
      const viewport = (height: number) =>
        send("Emulation.setDeviceMetricsOverride", {
          width: job.width,
          height,
          deviceScaleFactor: 1,
          mobile: false,
        });
      await viewport(job.height);
      await send("Fetch.enable", {
        patterns: [{ urlPattern: `${PAGE_URL}*` }],
      });
      await send("Page.enable");
      await send("Page.navigate", {
        url: PAGE_URL + job.path.split("/").map(encodeURIComponent).join("/"),
      });
      await load;
      const measured = (await send("Runtime.evaluate", {
        expression: SETTLE_AND_MEASURE,
        awaitPromise: true,
        returnByValue: true,
      })) as { result?: { value?: unknown } };
      await send("Runtime.evaluate", { expression: STILL });
      const full = Number(measured.result?.value);
      const height = Number.isFinite(full)
        ? Math.min(Math.max(job.height, full), PICTURE_MAX_HEIGHT)
        : job.height;
      if (height !== job.height) await viewport(height);
      const scale = Math.min(1, PICTURE_WIDTH / job.width);
      const { data } = (await send("Page.captureScreenshot", {
        format: "jpeg",
        quality: 82,
        clip: { x: 0, y: 0, width: job.width, height, scale },
      })) as { data: string };
      return {
        jpeg: Buffer.from(data, "base64"),
        w: Math.round(job.width * scale),
        h: Math.round(height * scale),
        missing: [...new Set(missing)],
      };
    } finally {
      await cdp.send("Target.closeTarget", { targetId }).catch(() => undefined);
    }
  };
  const one = async (job: PictureJob) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      draw(job),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("The page took too long to draw")),
          PICTURE_MS,
        );
      }),
    ]).catch((error: unknown) =>
      error instanceof Error ? error : new Error(String(error)),
    );
    clearTimeout(timer);
    await done(job, result);
  };
  const workers = Math.max(1, Math.min(options.concurrency ?? 4, jobs.length));
  return inBrowser(
    null,
    browser,
    async () => {
      const queue = [...jobs];
      await Promise.all(
        Array.from({ length: workers }, async () => {
          for (let job = queue.shift(); job; job = queue.shift())
            await one(job);
        }),
      );
    },
    async (cdp) => {
      pipe = cdp;
      return (method, params = {}) => cdp.send(method, params);
    },
    // Every page has its own limit; this one only ends a browser that hangs.
    Math.ceil(jobs.length / workers) * PICTURE_MS + 30_000,
  );
}
