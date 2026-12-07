import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { scene } from "./factory-scene.js";
import { factoryPath } from "./helpers.js";

// A walkthrough starts on its first screen, not after the sign-in and loading: each scene's file
// names its start, in seconds from the page's recording (factory/scenarios.mjs, shrinkVideos,
// cuts the video there).
test.use({ video: "on" });

test(
  "a walkthrough's scene file names when the scene starts in the recording",
  { tag: "@phone" },
  async ({ page }) => {
    const before = process.env.FACTORY_VIDEO;
    process.env.FACTORY_VIDEO = "1";
    try {
      // The page is recording from here at the latest.
      const opened = Date.now();
      await page.goto(factoryPath("/gates/f112-walkthrough-1"));
      await page.waitForTimeout(2000);
      const stepAt = Date.now();
      await scene(page, "The owner opens a walkthrough gate", async () => {
        await expect(page.locator(".gate-summary")).toBeVisible();
      });
      const width = page.viewportSize()?.width;
      const file = JSON.parse(
        readFileSync(test.info().outputPath(`scene-01-${width}.json`), "utf8"),
      ) as { example: string; width: number; start: unknown };
      expect(file.example).toBe("The owner opens a walkthrough gate");
      expect(file.width).toBe(width);
      expect(typeof file.start).toBe("number");
      const start = file.start as number;
      // Taken when the scene began (not after its caption's pause and its act), from a recording
      // that began before the test's first line, within a fraction of a second.
      expect(start).toBeGreaterThanOrEqual((stepAt - opened) / 1000 - 0.5);
      expect(start).toBeLessThanOrEqual((stepAt - opened) / 1000 + 1);
    } finally {
      if (before === undefined) delete process.env.FACTORY_VIDEO;
      else process.env.FACTORY_VIDEO = before;
    }
  },
);
