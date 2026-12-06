import { stat } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { test } from "@playwright/test";
import { checkScene, checksOn, watchConsole } from "./factory-checks.js";

// One scene of a factory walkthrough (factory/README.md, "Design"): an agreed example, captioned
// on screen while it is acted out, so the owner can follow the recording, then checked
// (factory-checks.ts). Write a journey's agreed examples as scenes:
//
//   await scene(page, "The owner opens the floor", async () => { … });
//
// Outside a walkthrough (FACTORY_VIDEO=1) or a screen-check run (FACTORY_CHECKS=1) it is a plain
// `test.step`: no caption, no checks, no files.
const scenes = new WeakMap<Page, number>();

// When each page's recording began, in milliseconds since the epoch. Playwright doesn't say, but
// its recorder's ffmpeg creates the page's .webm as the first frame arrives, and the video's time
// starts at that frame: the file's creation time is the recording's start, to a fraction of a
// second. Without one (no video, or a file system that keeps no creation time) a scene names no
// start, and its walkthrough is kept whole (factory/scenarios.mjs, shrinkVideos).
const recordingStarts = new WeakMap<Page, number>();

async function recordingStart(page: Page): Promise<number | undefined> {
  const known = recordingStarts.get(page);
  if (known !== undefined) return known;
  const video = page.video();
  if (!video) return undefined;
  const path = await video.path().catch(() => undefined);
  if (!path) return undefined;
  // The file may not be on disk for a moment after the page opens.
  for (let i = 0; i < 20; i++) {
    const born = await stat(path)
      .then((s) => s.birthtimeMs)
      .catch(() => 0);
    if (born > 0) {
      recordingStarts.set(page, born);
      return born;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return undefined;
}

export async function scene(
  page: Page,
  example: string,
  act: () => Promise<void>,
) {
  await test.step(example, async () => {
    // The scene starts now, before its caption and its act: its walkthrough is cut to here.
    const at = Date.now();
    const checking = checksOn();
    let start: number | undefined;
    if (process.env.FACTORY_VIDEO === "1") {
      const born = await recordingStart(page);
      if (born !== undefined) start = Math.max(0, (at - born) / 1000);
    }
    if (checking) watchConsole(page);
    if (process.env.FACTORY_VIDEO === "1") {
      // The caption sits in a closed shadow root, marked aria-hidden: Playwright's locators and
      // `body.innerText` don't see it, so a scene that says some text is nowhere on the screen
      // isn't failed by its own caption. Only the video shows it.
      await page.evaluate((text) => {
        // The host keeps the id the checks hide it by (factory-checks.ts).
        type Host = HTMLElement & { label?: HTMLElement };
        let host = document.getElementById("factory-caption") as Host | null;
        if (!host?.label) {
          host = document.createElement("div") as Host;
          host.id = "factory-caption";
          host.setAttribute("aria-hidden", "true");
          host.setAttribute(
            "style",
            "position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483647;pointer-events:none",
          );
          const root = host.attachShadow({ mode: "closed" });
          const el = document.createElement("div");
          el.setAttribute(
            "style",
            "padding:10px 14px;border-radius:8px;background:rgba(17,17,17,.88);color:#fff;font:600 15px/1.35 system-ui,sans-serif",
          );
          root.appendChild(el);
          host.label = el;
          document.body.appendChild(host);
        }
        if (host.label) host.label.textContent = text;
      }, example);
      await page.waitForTimeout(1200);
    }
    await act();
    if (checking) {
      const n = (scenes.get(page) ?? 0) + 1;
      scenes.set(page, n);
      await checkScene(page, example, n, start);
    }
  });
}
