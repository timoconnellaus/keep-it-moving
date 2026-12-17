import { execFile } from "node:child_process";
import {
  accessSync,
  constants,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import {
  findBrowser,
  inBrowser,
  PAGE_URL,
  type Send,
  type ServedFile,
} from "./render.js";
import type { Flow, Step } from "./shared/recordings.js";

/**
 * `kim record`: takes a flow's steps in a mockup (or a running app) in a
 * headless browser on this machine, with a pointer drawn on the page so a
 * viewer sees what is clicked, and makes a video of it with ffmpeg.
 */

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** How long to stay after a step, so a viewer can take in what it did. */
const PAUSE_MS = 800;
/** The start and the result each hold, so the loop's seam is clear. */
const LEAD_MS = 1_000;
const TAIL_MS = 2_200;
/** How long to look for what a step names. */
const FIND_MS = 5_000;
/** A whole recording, launch to last frame. */
const RECORD_MS = 180_000;
/** A video past this is encoded again, smaller: a library's file is at most 1.4 MB. */
const MAX_BYTES = 1_350_000;

export function findFfmpeg(env = process.env): string {
  const places = env.KIM_FFMPEG
    ? [env.KIM_FFMPEG]
    : [
        ...(env.PATH ?? "").split(delimiter),
        "/opt/homebrew/bin",
        "/usr/local/bin",
      ]
        .filter(Boolean)
        .map((dir) =>
          join(dir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"),
        );
  for (const place of places)
    try {
      accessSync(place, constants.X_OK);
      return place;
    } catch {
      /* not there */
    }
  throw new Error(
    "Recording needs ffmpeg, and it isn't on this machine (on a Mac: brew install ffmpeg). KIM_FFMPEG names one elsewhere",
  );
}

/**
 * In the page: the pointer, which follows the page's own pointer events,
 * and `find`, which turns a step's words into a spot on the screen. A
 * string because it runs in the page, before the page's own scripts.
 */
const IN_PAGE = (touch: boolean) => `(() => {
  if (window.__kimRecord || window.top !== window) return;
  let el, last = 0;
  const draw = () => {
    if (el?.isConnected) return;
    el = document.createElement("div");
    el.setAttribute("data-kim-layer", "");
    el.popover = "manual";
    el.style.cssText = "all:initial;position:fixed;left:0;top:0;width:0;height:0;margin:0;padding:0;border:0;overflow:visible;background:none;pointer-events:none;z-index:2147483647";
    const root = el.attachShadow({ mode: "open" });
    root.innerHTML = ${JSON.stringify(
      touch
        ? `<style>i{position:absolute;left:-17px;top:-17px;width:34px;height:34px;border-radius:50%;background:rgb(30 40 60/.28);border:2px solid #fff;box-sizing:border-box;box-shadow:0 1px 6px rgb(0 0 0/.35);transition:transform .12s}.down i{transform:scale(.72)}b{position:absolute;left:-28px;top:-28px;width:56px;height:56px;border-radius:50%;box-sizing:border-box;border:3px solid #2f6bff;opacity:0}</style><div><b></b><i></i></div>`
        : `<style>svg{position:absolute;left:-3px;top:-2px;filter:drop-shadow(0 1px 2px rgb(0 0 0/.4));transform-origin:3px 2px;transition:transform .12s}.down svg{transform:scale(.84)}b{position:absolute;left:-24px;top:-24px;width:48px;height:48px;border-radius:50%;box-sizing:border-box;border:3px solid #2f6bff;opacity:0}</style><div><b></b><svg width="26" height="32" viewBox="0 0 26 32"><path d="M3 2v23l6-5.4 4 9.4 4.6-2-4-9.2h8.4z" fill="#111" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg></div>`,
    )};
    document.documentElement.append(el);
  };
  const raise = () => { try { if (el.matches(":popover-open")) el.hidePopover(); el.showPopover(); } catch {} };
  addEventListener("pointermove", (e) => {
    draw();
    // A dialog opened since is above it: go back on top as each move starts.
    if (e.timeStamp - last > 150) raise();
    last = e.timeStamp;
    el.style.transform = "translate(" + e.clientX + "px," + e.clientY + "px)";
  }, true);
  addEventListener("pointerdown", () => {
    draw();
    const box = el.shadowRoot.querySelector("div");
    box.className = "down";
    box.querySelector("b").animate([{ opacity: .95, transform: "scale(.3)" }, { opacity: 0, transform: "scale(1.25)" }], { duration: 520, easing: "ease-out" });
  }, true);
  addEventListener("pointerup", () => { if (el) el.shadowRoot.querySelector("div").className = ""; }, true);

  const CONTROLS = "a[href],button,input:not([type=hidden]),select,textarea,summary,label,[role=button],[role=link],[role=tab],[role=radio],[role=checkbox],[role=switch],[role=option],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=combobox],[role=textbox],[role=treeitem],[role=gridcell],[contenteditable=true],[tabindex],[data-name]";
  const clean = (t) => (t || "").replace(/\\s+/g, " ").trim().toLowerCase();
  const names = (e) => {
    const by = (e.getAttribute("aria-labelledby") || "").split(/\\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent).join(" ");
    return [e.getAttribute("aria-label"), by, ...[...(e.labels || [])].map((l) => l.textContent), e.getAttribute("placeholder"), e.getAttribute("data-name"), e.getAttribute("title"), e.getAttribute("alt"), e.matches("select,textarea") ? "" : e.innerText, e.matches("input[type=submit],input[type=button]") ? e.value : ""].map(clean).filter(Boolean);
  };
  const visible = (e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && [...e.getClientRects()].some((r) => r.width > 1 && r.height > 1);
  const innermost = (list) => list.filter((e) => !list.some((o) => o !== e && e.contains(o)));
  const matches = (words, scope) => {
    if (/^css:/i.test(words)) return [...scope.querySelectorAll(words.slice(4))].filter(visible);
    const want = clean(words);
    const controls = [...scope.querySelectorAll(CONTROLS)].filter(visible).map((e) => [e, names(e)]);
    const texts = () => [...scope.querySelectorAll("*")].filter((e) => e instanceof HTMLElement && !e.matches("html,body,head,head *,script,style,template"));
    const passes = [
      () => controls.filter(([, n]) => n.includes(want)),
      () => texts().filter((e) => clean(e.textContent) === want && visible(e)).map((e) => [e]),
      () => controls.filter(([, n]) => n.some((x) => x.startsWith(want))),
      () => controls.filter(([, n]) => n.some((x) => x.includes(want))),
      () => texts().filter((e) => { const t = clean(e.innerText); return t.length < want.length + 300 && t.includes(want) && visible(e); }).map((e) => [e]),
    ];
    for (const pass of passes) {
      const found = innermost(pass().map(([e]) => e));
      // A label and the field it names are one thing.
      const one = found.filter((e) => !(e.matches("label") && e.control && found.includes(e.control)));
      if (one.length) return one;
    }
    return [];
  };
  const reachable = (e, x, y) => {
    const hit = document.elementFromPoint(x, y);
    return !!hit && (e.contains(hit) || (hit !== document.body && hit !== document.documentElement && hit.contains(e)) || (e.matches("label") && hit === e.control) || [...(e.labels || [])].some((l) => l.contains(hit)));
  };
  const settle = async (e) => {
    let was = "", same = 0;
    for (let i = 0; i < 60 && same < 3; i++) {
      await new Promise((r) => setTimeout(r, 30));
      const r = e.getBoundingClientRect(), now = r.x + "," + r.y;
      same = now === was ? same + 1 : 0;
      was = now;
    }
  };
  const spot = (e) => {
    const r = e.getBoundingClientRect();
    const left = Math.max(r.left, 0), right = Math.min(r.right, innerWidth), top = Math.max(r.top, 0), bottom = Math.min(r.bottom, innerHeight);
    return { x: (left + right) / 2, y: (top + bottom) / 2, off: right - left < 2 || bottom - top < 2 || (r.height < innerHeight && (r.top < 0 || r.bottom > innerHeight)) };
  };
  window.__kimRecord = {
    async find(words, { nth, within, scroll } = {}) {
      let scope = document;
      if (within) {
        const roots = /^css:/i.test(within)
          ? [...document.querySelectorAll(within.slice(4))]
          : innermost([...document.querySelectorAll("[aria-label],[aria-labelledby],[data-name],fieldset,[role=dialog]")].filter((e) => !e.matches("button,input") && names(e).slice(0, 2).concat(clean(e.querySelector("legend,h1,h2,h3")?.textContent)).includes(clean(within))));
        scope = roots.find(visible);
        if (!scope) return { missing: "nothing on screen is called \\"" + within + "\\" to look in" };
      }
      const found = matches(words, scope);
      const usable = [];
      for (const e of found) {
        const s = spot(e);
        // What is off screen can still be scrolled to; what is covered can't be clicked.
        if (s.off || reachable(e, s.x, s.y)) usable.push(e);
      }
      const e = usable[(nth || 1) - 1];
      if (!e) return { missing: found.length ? found.length + " found, " + usable.length + " of them reachable" : "nothing on screen has those words" };
      if (spot(e).off || scroll) {
        e.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
        await settle(e);
      }
      window.__kimRecord.at = e;
      const s = spot(e);
      return { x: s.x, y: s.y };
    },
    /** Sets a select, or a date, time or other field that isn't typed into a letter at a time. */
    set(value) {
      const at = window.__kimRecord.at, e = at.matches("label") ? at.control : at;
      let next = value;
      if (e?.matches("select")) {
        const o = [...e.options].find((o) => clean(o.textContent) === clean(value) || o.value === value);
        if (!o) return "its options are: " + [...e.options].map((o) => o.textContent.trim()).join(" | ");
        next = o.value;
      }
      const proto = e.matches("select") ? HTMLSelectElement : HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(e, next);
      if (e.value !== next) return "it doesn't take \\"" + value + "\\" (a time is 18:00, a date 2027-01-31)";
      e.dispatchEvent(new Event("input", { bubbles: true }));
      e.dispatchEvent(new Event("change", { bubbles: true }));
      return "";
    },
    /** What has focus: "set" for a field with a picker, "type" for one that takes letters; its text is selected. */
    field() {
      const e = document.activeElement;
      if (e?.matches("input[type=date],input[type=time],input[type=month],input[type=week],input[type=datetime-local],input[type=range],input[type=color]")) return (window.__kimRecord.at = e, "set");
      if (e?.matches("input,textarea")) return (e.select(), "type");
      if (e?.isContentEditable) return (getSelection().selectAllChildren(e), "type");
      return "";
    },
    seen() {
      const shown = [...document.querySelectorAll(CONTROLS)].filter((e) => { const s = visible(e) && spot(e); return s && !s.off && reachable(e, s.x, s.y); });
      // What opened over the page is likeliest to be what the step wanted.
      const over = (e) => (e.closest("dialog,[role=dialog],[role=alertdialog],[role=listbox],[role=menu],[popover]") ? 0 : 1);
      const said = shown.sort((a, b) => over(a) - over(b)).map((e) => names(e)[0]).filter(Boolean).map((n) => n.slice(0, 60));
      return [...new Set(said)].slice(0, 60);
    },
  };
})()`;

const KEYS: Record<string, [code: number, text?: string]> = {
  Enter: [13, "\r"],
  Tab: [9],
  Escape: [27],
  Backspace: [8],
  Delete: [46],
  Space: [32, " "],
  ArrowLeft: [37],
  ArrowUp: [38],
  ArrowRight: [39],
  ArrowDown: [40],
  Home: [36],
  End: [35],
  PageUp: [33],
  PageDown: [34],
};
const MODIFIERS: Record<string, number> = {
  Alt: 1,
  Control: 2,
  Meta: 4,
  Shift: 8,
};

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/** Takes steps in a page, at a person's pace, or at once for the ones before the video. */
function player(send: Send, size: { w: number; h: number }) {
  let at = { x: size.w / 2, y: size.h * 0.6 };
  const evaluate = async <T>(expression: string): Promise<T> => {
    const { result, exceptionDetails } = (await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })) as {
      result?: { value?: T };
      exceptionDetails?: { exception?: { description?: string } };
    };
    if (exceptionDetails)
      throw new Error(
        exceptionDetails.exception?.description?.split("\n")[0] ??
          "the page's script failed",
      );
    return result?.value as T;
  };
  const mouse = (type: string, extra: Record<string, unknown> = {}) =>
    send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, ...extra });

  async function move(to: { x: number; y: number }, fast: boolean, held = {}) {
    const from = at;
    const ms = fast
      ? 0
      : Math.min(750, 280 + Math.hypot(to.x - from.x, to.y - from.y) * 0.55);
    const start = Date.now();
    for (;;) {
      const t = ms ? Math.min(1, (Date.now() - start) / ms) : 1;
      const k = ease(t);
      at = {
        x: from.x + (to.x - from.x) * k,
        y: from.y + (to.y - from.y) * k,
      };
      await mouse("mouseMoved", held);
      if (t === 1) return;
      await sleep(12);
    }
  }

  async function find(words: string, step: Step, scroll = false) {
    const until = Date.now() + FIND_MS;
    for (;;) {
      const found = await evaluate<{
        x: number;
        y: number;
        missing?: string;
      }>(
        `window.__kimRecord.find(${JSON.stringify(words)}, ${JSON.stringify({ nth: step.nth, within: step.in, scroll })})`,
      ).catch((error: Error) => ({ x: 0, y: 0, missing: error.message }));
      if (!found.missing) return found;
      if (Date.now() > until)
        throw new Error(`can't find "${words}": ${found.missing}`);
      await sleep(150);
    }
  }

  async function click(words: string, step: Step, fast: boolean) {
    await move(await find(words, step), fast);
    if (!fast) await sleep(140);
    await mouse("mousePressed", { button: "left", buttons: 1, clickCount: 1 });
    await sleep(fast ? 10 : 90);
    await mouse("mouseReleased", { button: "left", clickCount: 1 });
  }

  async function press(combo: string) {
    const parts = combo.split("+");
    const key = parts.pop() || "+";
    let modifiers = 0;
    for (const part of parts) {
      if (!MODIFIERS[part])
        throw new Error(
          `"${part}" isn't one of ${Object.keys(MODIFIERS).join(", ")}`,
        );
      modifiers |= MODIFIERS[part]!;
    }
    const named = KEYS[key];
    if (!named && [...key].length !== 1)
      throw new Error(
        `"${key}" isn't a key: a character, or ${Object.keys(KEYS).join(", ")}`,
      );
    const text = named ? named[1] : key;
    const event = {
      key: key === "Space" ? " " : key,
      ...(named ? { code: key } : {}),
      windowsVirtualKeyCode: named?.[0] ?? key.toUpperCase().charCodeAt(0),
      modifiers,
    };
    await send("Input.dispatchKeyEvent", {
      type: "keyDown",
      ...event,
      // With Control or Meta held it is a shortcut, not a letter.
      ...(text && !(modifiers & 6) ? { text } : {}),
    });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  }

  return {
    evaluate,
    show: () => mouse("mouseMoved"),
    async take(step: Step, fast: boolean) {
      if ("click" in step) await click(step.click, step, fast);
      else if ("hover" in step) await move(await find(step.hover, step), fast);
      else if ("type" in step) {
        if (step.into) await click(step.into, step, fast);
        const kind = await evaluate<string>("window.__kimRecord.field()");
        if (!kind)
          throw new Error(
            `${step.into ? `"${step.into}"` : "what has focus"} doesn't take text`,
          );
        if (!fast) await sleep(200);
        if (kind === "set") {
          const refused = await evaluate<string>(
            `window.__kimRecord.set(${JSON.stringify(step.type)})`,
          );
          if (refused) throw new Error(refused);
        } else if (!step.type) await press("Backspace");
        else
          for (const char of step.type) {
            await send("Input.insertText", { text: char });
            if (!fast) await sleep(55);
          }
      } else if ("select" in step) {
        await move(await find(step.from, step), fast);
        const refused = await evaluate<string>(
          `window.__kimRecord.set(${JSON.stringify(step.select)})`,
        );
        if (refused) throw new Error(refused);
      } else if ("press" in step) await press(step.press);
      else if ("scroll" in step) {
        if (step.scroll === "down" || step.scroll === "up") {
          const by = (step.scroll === "down" ? 1 : -1) * size.h * 0.6;
          for (let i = 0; i < 24; i++) {
            await mouse("mouseWheel", { deltaX: 0, deltaY: by / 24 });
            if (!fast) await sleep(16);
          }
        } else await find(step.scroll, step, true);
      } else if ("drag" in step) {
        if (!step.to === !step.by)
          throw new Error("a drag needs one of to or by");
        await move(await find(step.drag, step), fast);
        await mouse("mousePressed", {
          button: "left",
          buttons: 1,
          clickCount: 1,
        });
        if (!fast) await sleep(200);
        const to = step.to
          ? await find(step.to, { wait: 0 })
          : { x: at.x + step.by![0], y: at.y + step.by![1] };
        await move(to, fast, { button: "left", buttons: 1 });
        if (!fast) await sleep(200);
        await mouse("mouseReleased", { button: "left", clickCount: 1 });
      } else if (typeof step.wait === "number") await sleep(step.wait);
      else await find(step.wait, step);
      const still = "wait" in step ? 0 : PAUSE_MS;
      await sleep(step.pause ?? (fast ? 120 : still));
    },
  };
}

/** The size a recording is laid out at: wide pages at the TV's shape. */
export function recordingSize(
  asked: string | undefined,
  frame: { w: number; h: number },
): { w: number; h: number } {
  const named: Record<string, { w: number; h: number }> = {
    phone: { w: 390, h: 844 },
    tablet: { w: 834, h: 1112 },
    desktop: { w: 1280, h: 720 },
  };
  if (asked) {
    if (named[asked]) return named[asked]!;
    const [w, h] = asked.split("x").map(Number);
    return { w: w!, h: h! };
  }
  return {
    w: frame.w,
    h:
      frame.w > frame.h
        ? Math.min(frame.h, Math.round((frame.w * 9) / 16))
        : frame.h,
  };
}

export interface Recorded {
  seconds: number;
  w: number;
  h: number;
  /** The files under .kim/ the page loaded. */
  files: string[];
  /** A picture of the moment after each step, to check it by. */
  sheet: string;
}

/**
 * Records one flow to `out`. `page` is the mockup's path under .kim/, and
 * `files` serves what is there; a flow with a url opens that instead.
 */
export async function recordFlow(
  flow: Flow,
  {
    page,
    frame,
    files,
    out,
    sheet,
  }: {
    page: string;
    frame: { w: number; h: number };
    files: (path: string) => ServedFile | null;
    out: string;
    sheet: string;
  },
): Promise<Recorded> {
  if (!flow.steps) throw new Error("It has no steps to record");
  const steps = flow.steps;
  const ffmpeg = findFfmpeg();
  const size = recordingSize(flow.size, frame);
  // As many pixels as a 1080p TV has room for.
  const scale = Math.min(1920 / size.w, 1080 / size.h);
  const work = mkdtempSync(join(tmpdir(), "kim-record-"));
  const frames: Array<{ file: string; at: number }> = [];
  const loaded = new Set<string>();
  const marks: number[] = [];
  try {
    const end = await inBrowser(
      null,
      findBrowser(),
      async (send) => {
        const play = player(send, size);
        await play.evaluate(
          "(async () => { if (document.fonts) await document.fonts.ready; await new Promise((r) => setTimeout(r, 400)); })()",
        );
        const take = async (step: Step, label: string, fast: boolean) => {
          try {
            await play.take(step, fast);
          } catch (error) {
            const seen = await play
              .evaluate<string[]>("window.__kimRecord.seen()")
              .catch(() => []);
            const { data } = (await send("Page.captureScreenshot", {
              format: "png",
            })) as { data: string };
            mkdirSync(dirname(sheet), { recursive: true });
            writeFileSync(sheet, Buffer.from(data, "base64"));
            throw new Error(
              `${label} (${JSON.stringify(step)}): ${error instanceof Error ? error.message : String(error)}. On screen: ${seen.join(" | ") || "no controls"}. A picture of it: ${sheet}`,
            );
          }
        };
        for (const [i, step] of (flow.before ?? []).entries())
          await take(step, `Step ${i + 1} of before`, true);
        await play.show();
        await send("Page.startScreencast", {
          format: "jpeg",
          quality: 92,
          maxWidth: 1920,
          maxHeight: 1080,
        });
        await sleep(LEAD_MS);
        marks.push(Date.now());
        for (const [i, step] of steps.entries()) {
          await take(step, `Step ${i + 1}`, false);
          marks.push(Date.now());
        }
        await sleep(TAIL_MS);
        const last = Date.now();
        await send("Page.stopScreencast");
        return last;
      },
      async (cdp) => {
        const { targetId } = (await cdp.send("Target.createTarget", {
          url: "about:blank",
        })) as { targetId: string };
        const { sessionId } = (await cdp.send("Target.attachToTarget", {
          targetId,
          flatten: true,
        })) as { sessionId: string };
        const send: Send = (method, params = {}) =>
          cdp.send(method, params, sessionId);
        let done: () => void;
        const load = new Promise<void>((resolve) => (done = resolve));
        cdp.on((message) => {
          if (message.sessionId !== sessionId) return;
          const params = message.params ?? {};
          if (message.method === "Page.loadEventFired") done();
          if (message.method === "Page.javascriptDialogOpening")
            void send("Page.handleJavaScriptDialog", { accept: true }).catch(
              () => undefined,
            );
          if (message.method === "Page.screencastFrame") {
            const file = join(work, `${frames.length}.jpg`);
            writeFileSync(file, Buffer.from(String(params.data), "base64"));
            frames.push({
              file,
              at:
                Number((params.metadata as { timestamp?: number }).timestamp) *
                1000,
            });
            void send("Page.screencastFrameAck", {
              sessionId: params.sessionId,
            }).catch(() => undefined);
          }
          if (message.method !== "Fetch.requestPaused") return;
          const url = new URL((params.request as { url: string }).url);
          const path = decodeURIComponent(url.pathname.slice(1));
          const file = files(path);
          if (file) loaded.add(path);
          void send("Fetch.fulfillRequest", {
            requestId: params.requestId,
            responseCode: file ? 200 : 404,
            responseHeaders: file
              ? [{ name: "content-type", value: file.type }]
              : [],
            body: file ? file.body.toString("base64") : "",
          }).catch(() => undefined);
        });
        await send("Emulation.setDeviceMetricsOverride", {
          width: size.w,
          height: size.h,
          deviceScaleFactor: scale,
          mobile: false,
        });
        await send("Fetch.enable", {
          patterns: [{ urlPattern: `${PAGE_URL}*` }],
        });
        await send("Page.enable");
        await send("Page.addScriptToEvaluateOnNewDocument", {
          source: IN_PAGE(size.w < 900),
        });
        const opened = (await send("Page.navigate", {
          url:
            flow.url ??
            PAGE_URL + page.split("/").map(encodeURIComponent).join("/"),
        })) as { errorText?: string };
        if (opened.errorText)
          throw new Error(
            `${flow.url ?? page} didn't open: ${opened.errorText}`,
          );
        // A dev server's page may keep loading (HMR); a few seconds will do.
        await Promise.race([load, sleep(10_000)]);
        return send;
      },
      RECORD_MS,
    );
    if (!frames.length) throw new Error("The browser gave no frames");
    const video = await encode(ffmpeg, work, frames, end, size, scale, out);
    const start = frames[0]!.at;
    await contactSheet(
      ffmpeg,
      out,
      marks.map((mark) =>
        Math.min(
          Math.max(0, (mark - start) / 1000 - 0.05),
          video.seconds - 0.1,
        ),
      ),
      sheet,
      work,
    );
    return { ...video, files: [...loaded].sort(), sheet };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const even = (n: number) => 2 * Math.round(n / 2);

/** H.264 that any browser and TV plays, as small as a library file must be. */
async function compress(
  ffmpeg: string,
  input: string[],
  filter: string,
  out: string,
) {
  mkdirSync(dirname(out), { recursive: true });
  for (const crf of [22, 27, 32, 37]) {
    await run(
      ffmpeg,
      [
        "-v",
        "error",
        "-y",
        ...input,
        "-an",
        "-vf",
        filter,
        "-c:v",
        "libx264",
        "-preset",
        "slow",
        "-crf",
        String(crf),
        "-pix_fmt",
        "yuv420p",
        "-profile:v",
        "high",
        "-level",
        "4.1",
        "-movflags",
        "+faststart",
        out,
      ],
      { timeout: 300_000, maxBuffer: 1 << 24 },
    ).catch((error: { stderr?: string; message: string }) => {
      throw new Error(
        `ffmpeg couldn't make the video: ${(error.stderr || error.message).trim().split("\n").pop()}`,
      );
    });
    if (statSync(out).size <= MAX_BYTES) return;
  }
}

async function encode(
  ffmpeg: string,
  work: string,
  frames: Array<{ file: string; at: number }>,
  end: number,
  size: { w: number; h: number },
  scale: number,
  out: string,
) {
  // The browser sends a frame when the page changes, so each lasts until the next.
  const list = frames.map(({ file, at }, i) => {
    const until = frames[i + 1]?.at ?? Math.max(end, at + 100);
    return `file '${file}'\nduration ${(Math.max(1, until - at) / 1000).toFixed(4)}`;
  });
  // The concat reader needs the last one named again for its duration to count.
  list.push(`file '${frames.at(-1)!.file}'`);
  const script = join(work, "frames.txt");
  writeFileSync(script, list.join("\n"));
  const w = even(size.w * scale);
  const h = even(size.h * scale);
  const seconds = (Math.max(end, frames.at(-1)!.at) - frames[0]!.at) / 1000;
  // JPEG frames are in BT.601 and an HD video is read as BT.709, so the
  // filter converts and says so, with a screen's own sRGB curve: a design's
  // colours have to stay its own.
  await compress(
    ffmpeg,
    ["-f", "concat", "-safe", "0", "-i", script],
    `fps=30,scale=${w}:${h}:flags=lanczos:in_color_matrix=bt601:out_color_matrix=bt709:out_range=tv,setparams=colorspace=bt709:color_primaries=bt709:color_trc=iec61966-2-1:range=tv,trim=duration=${seconds.toFixed(3)}`,
    out,
  );
  return { seconds: Math.round(seconds * 10) / 10, w, h };
}

/** A grid of the video at each moment, so an agent can check it in one look. */
async function contactSheet(
  ffmpeg: string,
  video: string,
  at: number[],
  sheet: string,
  work: string,
) {
  mkdirSync(dirname(sheet), { recursive: true });
  for (const [i, seconds] of at.entries())
    await run(ffmpeg, [
      "-v",
      "error",
      "-y",
      "-ss",
      seconds.toFixed(2),
      "-i",
      video,
      "-frames:v",
      "1",
      "-vf",
      "scale=640:640:force_original_aspect_ratio=decrease:force_divisible_by=2",
      join(work, `s${String(i).padStart(3, "0")}.png`),
    ]);
  const columns = Math.min(3, at.length);
  await run(ffmpeg, [
    "-v",
    "error",
    "-y",
    "-i",
    join(work, "s%03d.png"),
    "-frames:v",
    "1",
    "-vf",
    `tile=${columns}x${Math.ceil(at.length / columns)}:padding=8:color=gray`,
    sheet,
  ]);
}

/** A video made elsewhere (Playwright's, a screen recording), made ready to play. */
export async function importVideo(
  source: string,
  out: string,
): Promise<{ seconds: number; w: number; h: number }> {
  const ffmpeg = findFfmpeg();
  await compress(
    ffmpeg,
    ["-i", source],
    "fps=30,scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    out,
  );
  // ffmpeg describes its input on stderr, and then fails for want of an output.
  const said = await run(ffmpeg, ["-hide_banner", "-i", out]).then(
    () => "",
    (error: { stderr?: string }) => error.stderr ?? "",
  );
  const time = /Duration: (\d+):(\d+):([\d.]+)/.exec(said);
  const shape = /Video:.*? (\d{2,5})x(\d{2,5})/.exec(said);
  if (!time || !shape)
    throw new Error(`${source} isn't a video ffmpeg can read`);
  return {
    seconds: Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]),
    w: Number(shape[1]),
    h: Number(shape[2]),
  };
}
