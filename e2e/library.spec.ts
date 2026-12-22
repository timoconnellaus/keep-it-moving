import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chromium, expect, test } from "@playwright/test";
import { CLI, kimEnv } from "./helpers.js";

// A project's library: the agent sends a repo's mockups with `kim library`, and the person finds
// every one on a canvas, a row per folder, drawn as a picture; opens one as the live page, with the
// stylesheet the mockups share; and sees a change arrive when the agent sends again.
test("a project's library", async ({ page }) => {
  const repo = mkdtempSync(join(tmpdir(), "kim-library-e2e-"));
  const write = (path: string, content: string) => {
    const file = join(repo, ".kim", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const mockup = (title: string, words: string, head = "") =>
    `<!doctype html><html><head><title>${title}</title>${head}<link rel="stylesheet" href="../shared/app.css"></head><body><h1>${words}</h1></body></html>`;
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  write("mockups/shared/app.css", "h1 { color: rgb(200, 0, 0); margin: 40px }");
  write(
    "mockups/gym/book-a-class.html",
    mockup(
      "Book a class",
      "Pick a time",
      '<meta name="kim-frame" content="phone">',
    ),
  );
  write("mockups/gym/timetable.html", mockup("Timetable", "This week"));
  // The CLI draws each page's picture in a browser on this machine: the one the tests run in.
  // A CI runner doesn't let Chrome set up its own sandbox, so there it starts without one.
  const browser = join(repo, "browser.sh");
  writeFileSync(
    browser,
    `#!/bin/sh\nexec "${chromium.executablePath()}"${process.env.CI ? " --no-sandbox" : ""} "$@"\n`,
    { mode: 0o755 },
  );
  const library = (...args: string[]) =>
    JSON.parse(
      execFileSync("node", [CLI, "library", "--project", "E2E", ...args], {
        env: { ...kimEnv(), KIM_BROWSER: browser },
        cwd: repo,
        encoding: "utf8",
      }),
    );

  const sent = library();
  expect(sent).toMatchObject({ files: 3, pages: 2, sent: 3, drawn: 2 });
  expect(sent.undrawn).toEqual([]);
  expect(sent.missing).toEqual([]);

  await test.step("every mockup is on the canvas, in its folder's row", async () => {
    await page.goto(new URL(sent.url).pathname + new URL(sent.url).search);
    await expect(page.locator(".row-label b")).toHaveText(["Gym"]);
    await expect(page.locator(".frame-name")).toHaveText([
      "Book a class",
      "Timetable",
    ]);
    const pictures = page.locator(".library-frame img");
    await expect(pictures).toHaveCount(2);
    for (const picture of await pictures.all())
      await expect
        .poll(() =>
          picture.evaluate((image: HTMLImageElement) => image.naturalWidth),
        )
        .toBeGreaterThan(0);
    // The phone page is drawn at a phone's width.
    expect(
      await pictures
        .first()
        .evaluate((image: HTMLImageElement) => image.naturalWidth),
    ).toBe(390);
  });
  await test.step("zoomed out a frame is its picture, zoomed in the live page", async () => {
    for (let step = 0; step < 4; step += 1)
      await page.getByRole("button", { name: "Zoom Out" }).click();
    await expect(page.locator(".library-frame iframe")).toHaveCount(0);
    await page.getByRole("button", { name: "Fit all" }).click();
    await expect(
      page
        .frameLocator(".library-frame iframe.loaded")
        .first()
        .getByRole("heading"),
    ).toBeVisible();
    // The picture is still under it, so nothing is blank in between.
    await expect(page.locator(".library-frame img")).toHaveCount(2);
  });

  await test.step("searching narrows it", async () => {
    await page.getByPlaceholder("Search mockups").fill("timetable");
    await expect(page.locator(".frame-name")).toHaveText(["Timetable"]);
    await page.getByPlaceholder("Search mockups").fill("");
    await expect(page.locator(".frame-name")).toHaveCount(2);
  });

  await test.step("a mockup opens as the live page, with the shared stylesheet", async () => {
    await page.getByRole("button", { name: "Open Book a class" }).click();
    const heading = page
      .frameLocator('.library-opened iframe[title="Book a class"]')
      .getByRole("heading");
    await expect(heading).toHaveText("Pick a time");
    await expect(heading).toHaveCSS("color", "rgb(200, 0, 0)");
    await page.keyboard.press("ArrowRight");
    await expect(
      page
        .frameLocator('.library-opened iframe[title="Timetable"]')
        .getByRole("heading"),
    ).toHaveText("This week");
    // Copy picture: the whole page as a PNG on the clipboard, at twice its width.
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copy picture" }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible({
      timeout: 30_000,
    });
    const copied = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const bitmap = await createImageBitmap(await item!.getType("image/png"));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d")!;
      context.drawImage(bitmap, 0, 0);
      // How many different colours it holds: a blank picture has one.
      const all = context.getImageData(0, 0, bitmap.width, bitmap.height);
      const colours = new Set<number>();
      for (let at = 0; at < all.data.length; at += 4)
        colours.add(
          (all.data[at]! << 16) | (all.data[at + 1]! << 8) | all.data[at + 2]!,
        );
      const png = await canvas.convertToBlob({ type: "image/png" });
      const bytes = new Uint8Array(await png.arrayBuffer());
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return {
        width: bitmap.width,
        height: bitmap.height,
        colours: colours.size,
        png: btoa(binary),
      };
    });
    // Kept with the run's results, to look at.
    writeFileSync(
      test.info().outputPath("copied.png"),
      Buffer.from(copied.png, "base64"),
    );
    expect(copied.width).toBeGreaterThanOrEqual(780);
    expect(copied.height).toBeGreaterThan(200);
    expect(copied.colours).toBeGreaterThan(2);
    await page.keyboard.press("Escape");
    await expect(page.locator(".library-opened")).toHaveCount(0);
  });

  await test.step("a change arrives when the agent sends again", async () => {
    write("mockups/gym/timetable.html", mockup("Timetable by day", "Monday"));
    write("mockups/gym/waitlist.html", mockup("Waitlist", "You're third"));
    const again = library();
    // Only the changed page and the new one go up and are drawn.
    expect(again).toMatchObject({ files: 4, pages: 3, sent: 2, drawn: 2 });
    await expect(page.locator(".library-meta")).toContainText("3 mockups");
    // The new page lands past the edge of the view; frames out of view aren't drawn.
    await page.getByRole("button", { name: "Fit all" }).click();
    await expect(page.locator(".frame-name")).toHaveText([
      "Book a class",
      "Timetable by day",
      "Waitlist",
    ]);
  });

  await test.step("a change is sent by itself when the agent's turn ends", async () => {
    write("mockups/gym/timetable.html", mockup("Timetable by week", "Week 12"));
    // The Stop hook, as the agent runs it: it leaves the sending to a kim of its own.
    execFileSync("node", [CLI, "hook", "stop"], {
      env: { ...kimEnv(), KIM_BROWSER: browser },
      cwd: repo,
      input: "{}",
    });
    await expect(page.locator(".frame-name")).toHaveText(
      ["Book a class", "Timetable by week", "Waitlist"],
      { timeout: 30_000 },
    );
  });

  await test.step("a mockup's recordings play on a loop", async () => {
    // Its words are checked first, and written down: record refuses it otherwise.
    execFileSync(
      "node",
      [
        CLI,
        "words",
        ".kim/mockups/gym/waitlist.html",
        "--note",
        "Read every word; nothing to change",
      ],
      { env: kimEnv(), cwd: repo, encoding: "utf8" },
    );
    const recorded = JSON.parse(
      execFileSync(
        "node",
        [CLI, "record", ".kim/mockups/gym/waitlist.html", "--json", "-"],
        {
          env: { ...kimEnv(), KIM_BROWSER: browser },
          cwd: repo,
          encoding: "utf8",
          input: JSON.stringify({
            name: "Join the waitlist",
            description: "Sees their place in the queue.",
            steps: [{ hover: "You're third" }],
          }),
        },
      ),
    );
    expect(recorded.recorded).toEqual([
      expect.objectContaining({ id: "join-the-waitlist" }),
    ]);
    expect(library()).toMatchObject({ sent: 0, drawn: 0, recordings: 1 });
    await page
      .getByRole("button", { name: "Play the recordings of Waitlist" })
      .click();
    const video = page.getByLabel("Join the waitlist");
    await expect(page.locator(".library-recordings p")).toHaveText(
      "Sees their place in the queue.",
    );
    // Playing, and back at the start after the end.
    await expect
      .poll(() =>
        video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0),
      )
      .toBe(true);
    await video.evaluate((v: HTMLVideoElement) => {
      v.currentTime = v.duration - 0.2;
    });
    await expect
      .poll(() =>
        video.evaluate(
          (v: HTMLVideoElement) => !v.paused && v.currentTime < v.duration / 2,
        ),
      )
      .toBe(true);
    await page.screenshot({ path: test.info().outputPath("recording.png") });
    await page.getByRole("button", { name: "Live page" }).click();
    await expect(
      page
        .frameLocator('.library-opened iframe[title="Waitlist"]')
        .getByRole("heading"),
    ).toHaveText("You're third");
    await page.keyboard.press("Escape");
  });

  await test.step("a link opens the library on one folder", async () => {
    write(
      "mockups/trade/jobs/board.html",
      mockup("Jobs board", "Today's jobs"),
    );
    const again = library();
    // The send names the folder that changed, with a link to it.
    expect(again.folders).toEqual([
      expect.objectContaining({ folder: "trade/jobs", title: "Trade / Jobs" }),
    ]);
    const link = new URL(again.folders[0].url);
    await page.goto(link.pathname + link.search);
    // The view is fitted to that folder: its frame sits in the middle of the canvas.
    const frame = page.locator(".library-frame", { hasText: "Jobs board" });
    await expect(frame).toBeVisible();
    await expect
      .poll(async () => {
        const box = (await frame.boundingBox())!;
        const stage = (await page.locator(".library-stage").boundingBox())!;
        return Math.abs(box.x + box.width / 2 - (stage.x + stage.width / 2));
      })
      .toBeLessThan(40);
    // Going to another folder puts it in the address.
    await page.getByLabel("Go to a folder").selectOption({ label: "Gym (3)" });
    await expect(page).toHaveURL(/[?&]folder=gym(&|$)/);
    await expect(page.locator(".frame-name")).toContainText(["Book a class"]);
  });
});
