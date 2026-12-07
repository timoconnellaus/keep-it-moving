import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// The floor of a project with several factories (issue #174): each factory a lane of its own
// stations, with its name, its own number at a time and how many it works; what waits for the
// owner stays one list above them, each row naming its factory. One factory is the floor as before.
// A factory of its own for each run, so the example factory the other journeys use stays as it is.
test(
  "the floor shows each of the project's factories",
  { tag: "@phone" },
  async ({ page }) => {
    const run = `${test.info().project.name}-${test.info().retry}-${Date.now()}`;
    const factory = kim("factory", "create", "--project", `E2E floors ${run}`);
    const dir = join(STATE, `factories-floor-${run}`);
    mkdirSync(dir, { recursive: true });
    const labels: Record<string, string> = {
      queued: "Queued",
      contract: "Contract",
      mockup: "Mockup",
      build: "Build",
      verify: "Verify",
      design: "Design check",
      walkthrough: "Walkthrough",
      ci: "CI",
      merge: "Merge",
      done: "Done",
    };
    const stations = Object.entries(labels).map(([id, label]) => ({
      id,
      label,
      terminal: id === "done",
    }));
    const FAST = [
      "queued",
      "contract",
      "build",
      "verify",
      "ci",
      "merge",
      "done",
    ];
    const now = new Date(Date.now() - 600_000).toISOString();
    const item = (
      id: string,
      title: string,
      station: string,
      factoryId: string,
      waiting?: string,
    ) => ({
      id,
      title,
      kind: "change",
      station,
      factory: factoryId,
      activity: station === "done" ? "Merged, main green" : "Working",
      updatedAt: now,
      ...(waiting ? { waiting: { reason: waiting, since: now } } : {}),
    });
    const items = [
      item("i221", "Home lists what each factory waits on", "queued", "main"),
      item(
        "i174",
        "The project page shows all its factories",
        "mockup",
        "main",
      ),
      item("i185", "An event is never lost", "build", "main"),
      item("i208", "Copied messages count once", "verify", "main"),
      item("i156", "The owner sets how many run at once", "done", "main"),
      item("i249", "kim login says which account", "queued", "fast"),
      item("i242", "The guard refuses a backtick", "build", "fast"),
      item(
        "i247",
        "The reply box keeps its text",
        "verify",
        "fast",
        "Stuck after 3 returns at Verify",
      ),
      item("i244", "An untracked file doesn't refuse", "done", "fast"),
    ];
    const push = (fastParallel: number, several = true) => {
      const file = join(dir, "state.json");
      writeFileSync(
        file,
        JSON.stringify({
          stations,
          factories: several
            ? [
                {
                  id: "main",
                  name: "Main",
                  stations: Object.keys(labels),
                  parallel: 4,
                  working: 3,
                },
                {
                  id: "fast",
                  name: "Fast",
                  stations: FAST,
                  parallel: fastParallel,
                  working: 2,
                },
              ]
            : [
                {
                  id: "main",
                  name: "Main",
                  stations: Object.keys(labels),
                  parallel: 4,
                  working: 3,
                },
              ],
          line: {
            state: "running",
            since: "2026-12-01T09:00:00.000Z",
            parallel: 4,
            working: 5,
          },
          items: several
            ? items
            : items.map((known) => ({ ...known, factory: "main" })),
        }),
      );
      kim("factory", "push", factory.id, "--file", file);
    };
    let cursor: number | null = null;
    const sent = (): unknown[] => {
      const batch = kim(
        "factory",
        "wait",
        factory.id,
        "--timeout",
        "1500",
        ...(cursor != null ? ["--ack", String(cursor)] : []),
      );
      cursor = batch.cursor ?? cursor;
      return (batch.events as Array<{ type: string; payload: unknown }>)
        .filter((e) => e.type === "parallel.changed")
        .map((e) => e.payload);
    };
    const main = page.getByRole("region", { name: "Main" });
    const fast = page.getByRole("region", { name: "Fast" });
    const links = (region: Locator) =>
      region
        .getByRole("navigation", { name: "Items at each station" })
        .getByRole("link");

    await scene(
      page,
      "Example 1: a project with Main and Fast: both are shown, each with its own stations and the items at them",
      async () => {
        push(2);
        sent();
        await page.goto(new URL(factory.url as string).pathname);
        await expect(main.getByRole("heading", { name: "Main" })).toBeVisible();
        await expect(fast.getByRole("heading", { name: "Fast" })).toBeVisible();
        await expect(main).toContainText("4 at a time");
        await expect(main).toContainText("3 working");
        await expect(fast).toContainText("2 at a time");
        await expect(fast).toContainText("2 working");
        await expect(links(main)).toHaveCount(10);
        await expect(
          fast.getByText("The guard refuses a backtick"),
        ).toBeVisible();
        await expect(fast.getByText("An event is never lost")).toHaveCount(0);
        await expect(main.getByText("An event is never lost")).toBeVisible();
        await expect(
          main.getByText("The guard refuses a backtick"),
        ).toHaveCount(0);
      },
    );

    await scene(
      page,
      "Example 5: Fast has no Mockup, Design check or Walkthrough, so its line has no column for them",
      async () => {
        await expect(links(fast)).toHaveCount(FAST.length);
        for (const id of FAST)
          await expect(
            links(fast).filter({ hasText: labels[id]! }).first(),
          ).toBeAttached();
        for (const label of ["Mockup", "Design check", "Walkthrough"])
          await expect(links(fast).filter({ hasText: label })).toHaveCount(0);
      },
    );

    await scene(
      page,
      "Example 3: an item in Fast waits for the owner: it is in Waiting for you, above the factories, naming Fast",
      async () => {
        const waiting = page.getByRole("region", { name: "Waiting for you" });
        await expect(waiting).toContainText("The reply box keeps its text");
        await expect(waiting).toContainText("Fast");
        const above = await page.evaluate(() => {
          const w = document.querySelector('[aria-label="Waiting for you"]')!;
          const m = document.querySelector('section[aria-label="Main"]')!;
          return !!(
            w.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING
          );
        });
        expect(above).toBe(true);
      },
    );

    await scene(
      page,
      "Example 4: the owner changes Fast's number to 3: only Fast's changes, sent as { to: 3, factory: fast }",
      async () => {
        const field = fast.getByLabel("At a time");
        await field.fill("3");
        await field.press("Enter");
        await expect(fast).toContainText("2 → 3, waiting for the factory");
        await expect(main).not.toContainText("waiting for the factory");
        await expect(main.getByLabel("At a time")).toHaveValue("4");
        expect(sent()).toEqual([{ to: 3, factory: "fast" }]);
        await page.reload();
        await expect(fast).toContainText("2 → 3, waiting for the factory");
        await expect(main).not.toContainText("waiting for the factory");
        push(3);
        await expect(fast).not.toContainText("waiting for the factory");
        await expect(fast).toContainText("3 at a time");
        await expect(fast.getByLabel("At a time")).toHaveValue("3");
      },
    );

    await scene(
      page,
      "Example 6: each factory is readable on a phone without scrolling sideways",
      async () => {
        await expectFits(page, fast);
        await expectFits(page, main);
      },
    );

    await scene(
      page,
      "Example 2: a project with one factory looks as it does today, with no factory heading",
      async () => {
        push(3, false);
        await page.reload();
        const line = page.getByRole("region", { name: "The line" });
        await expect(line).toContainText("4 at a time");
        await expect(line.getByLabel("At a time")).toBeVisible();
        await expect(
          page.getByRole("navigation", { name: "Items at each station" }),
        ).toHaveCount(1);
        await expect(main).toHaveCount(0);
        await expect(page.getByRole("heading", { name: "Main" })).toHaveCount(
          0,
        );
      },
    );
  },
);

async function expectFits(page: Page, region: Locator) {
  const field = region.getByLabel("At a time");
  await field.scrollIntoViewIfNeeded();
  await expect(field).toBeVisible();
  const width = page.viewportSize()!.width;
  const box = (await field.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  const area = (await region.boundingBox())!;
  expect(area.x + area.width).toBeLessThanOrEqual(width);
  const sideways = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(sideways).toBeLessThanOrEqual(0);
}
