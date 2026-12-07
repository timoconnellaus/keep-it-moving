import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { setFixture } from "./fixture.js";
import { scene } from "./factory-scene.js";

// Item i280: each scene's file (scene-<n>-<width>.json) holds when that scene started, in
// seconds since its page's recording began, so the walkthrough's video can start at the first
// scene. The page is recorded here even outside a walkthrough.
test.use(process.env.FACTORY_VIDEO === "1" ? {} : { video: "on" });

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Scene times</title></head>
<body><main><h1 id="heading">Signing in</h1><p>The screens before the first scene.</p></main></body></html>`;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("Given a walkthrough run, when its scene files are written, then each holds the seconds from the start of its page's recording to the start of that scene", async ({
  page,
}) => {
  // The page (and its recording) is opened before the test body starts.
  const opened = Date.now();
  const before = process.env.FACTORY_VIDEO;
  process.env.FACTORY_VIDEO = "1";
  try {
    await setFixture(page, PAGE);
    // The sign-in and loading before the first scene.
    await pause(3000);
    const first = (Date.now() - opened) / 1000;
    await scene(page, "The first screen", async () => {
      await page.evaluate(() => {
        document.getElementById("heading")!.textContent = "The first screen";
      });
      await pause(4000);
    });
    const second = (Date.now() - opened) / 1000;
    await scene(page, "The second screen", async () => {
      await page.evaluate(() => {
        document.getElementById("heading")!.textContent = "The second screen";
      });
    });

    const width = page.viewportSize()!.width;
    const read = (n: number) =>
      JSON.parse(
        readFileSync(
          test.info().outputPath(`scene-0${n}-${width}.json`),
          "utf8",
        ),
      ) as { example: string; start: unknown };
    const one = read(1);
    const two = read(2);
    expect(one.example).toBe("The first screen");
    expect(typeof one.start).toBe("number");
    expect(typeof two.start).toBe("number");
    const s1 = one.start as number;
    const s2 = two.start as number;
    // Seconds, counted from the recording's start (a moment before the test body), taken when
    // the scene starts, not after its act (which takes 4 seconds).
    expect(s1).toBeGreaterThanOrEqual(first - 0.5);
    expect(s1).toBeLessThanOrEqual(first + 2.5);
    expect(s2).toBeGreaterThanOrEqual(s1 + 4);
    expect(s2).toBeGreaterThanOrEqual(second - 0.5);
    expect(s2).toBeLessThanOrEqual(second + 2.5);
  } finally {
    if (before === undefined) delete process.env.FACTORY_VIDEO;
    else process.env.FACTORY_VIDEO = before;
  }
});
