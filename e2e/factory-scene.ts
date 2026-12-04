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

export async function scene(
  page: Page,
  example: string,
  act: () => Promise<void>,
) {
  await test.step(example, async () => {
    const checking = checksOn();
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
      await checkScene(page, example, n);
    }
  });
}
