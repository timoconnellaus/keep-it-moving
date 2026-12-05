import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// What an item's sessions used (issue #211): on the floor, a station's rows and cards show its
// input, output and cache hit % ("600k in · 69k out · 93% cached"), and the item's page has In,
// Out and Cached rows with the full numbers on hover. An engine from before kinds sends only the
// total, and both fall back to it. A factory of its own per run, so the example factory stays as
// it is.
test(
  "seeing what an item's sessions used: in, out and the share cached",
  { tag: "@phone" },
  async ({ page }) => {
    const run = `${test.info().project.name}-${test.info().retry}-${Date.now()}`;
    const factory = kim("factory", "create", "--project", `E2E tokens ${run}`);
    const dir = join(STATE, `tokens-${run}`);
    mkdirSync(dir, { recursive: true });
    const stations = ["queued", "build", "verify"].map((id) => ({
      id,
      label: id[0]!.toUpperCase() + id.slice(1),
      terminal: false,
    }));
    // Every station has an item, so none is folded on the board.
    const others = ["queued", "build"].map((station, n) => ({
      id: `i${n + 4}`,
      title: `Waiting item ${n + 1}`,
      kind: "change",
      station,
      activity: "Working",
      updatedAt: "2026-12-03T03:10:00Z",
    }));
    const finished = {
      kind: "change",
      activity: "Waiting for the verifier",
      station: "verify",
      updatedAt: "2026-12-03T03:10:00Z",
      startedAt: "2026-12-03T00:00:00Z",
      finishedAt: "2026-12-03T03:10:00Z",
    };
    const file = join(dir, "state.json");
    writeFileSync(
      file,
      JSON.stringify({
        stations,
        line: { state: "running", since: "2026-12-01T09:00:00.000Z" },
        items: [
          {
            ...finished,
            id: "i1",
            title: "Quote templates",
            tokens: 9_169_388,
            kinds: {
              input: 388,
              cacheWrite: 600_000,
              cacheRead: 8_500_000,
              output: 69_000,
            },
          },
          {
            ...finished,
            id: "i2",
            title: "Invoice reminders",
            tokens: 25_900,
            kinds: {
              input: 5_000,
              cacheWrite: 20_000,
              cacheRead: 0,
              output: 900,
            },
          },
          {
            ...finished,
            id: "i3",
            title: "Job card photos",
            tokens: 14_000_000,
          },
          ...others,
        ],
      }),
    );
    kim("factory", "push", factory.id, "--file", file);
    const floor = new URL(factory.url as string).pathname;
    // Each item has a finish, so its time is the same at every run: 3h 10m.
    const verify = page.getByRole("region", { name: "Verify", exact: true });
    const row = (title: string) =>
      verify.locator(".floor-row, article").filter({ hasText: title });
    const summary = page.getByRole("region", { name: "Summary" });
    const fact = (term: string) =>
      summary
        .locator("dt", { hasText: new RegExp(`^${term}$`) })
        .locator("+ dd");
    const openFloor = async () => {
      await page.goto(floor);
      await expect(verify).toBeVisible();
    };

    await scene(
      page,
      "Example 1: a finished item shows its time, then in, out and the share cached on the floor",
      async () => {
        await openFloor();
        await expect(row("Quote templates")).toContainText(
          "3h 10m · 600k in · 69k out · 93% cached",
        );
      },
    );

    await scene(
      page,
      "Example 2: an item with no cache reads shows 0% cached",
      async () => {
        await expect(row("Invoice reminders")).toContainText(
          "3h 10m · 25k in · 900 out · 0% cached",
        );
      },
    );

    await scene(
      page,
      "Example 3: an item from an engine before kinds shows its single total",
      async () => {
        await expect(row("Job card photos")).toContainText(
          "3h 10m · 14M tokens",
        );
        await expect(row("Job card photos")).not.toContainText("cached");
      },
    );

    if (test.info().project.name === "desktop")
      await scene(
        page,
        "Example 4: the board's cards show the same line",
        async () => {
          await page
            .getByRole("group", { name: "View" })
            .getByRole("button", { name: "Board" })
            .click();
          await openFloor();
          await expect(row("Quote templates")).toContainText(
            "3h 10m · 600k in · 69k out · 93% cached",
          );
          await expect(row("Job card photos")).toContainText(
            "3h 10m · 14M tokens",
          );
        },
      );

    await scene(
      page,
      "Example 5: the item's summary has In, Out and Cached, with the full numbers on hover",
      async () => {
        await page.goto(`${floor}/items/i1`);
        await expect(summary).toBeVisible();
        await expect(fact("In")).toHaveText("600k");
        await expect(fact("In")).toHaveAttribute("title", "600,388");
        await expect(fact("Out")).toHaveText("69k");
        await expect(fact("Out")).toHaveAttribute("title", "69,000");
        await expect(fact("Cached")).toHaveText("93%");
        await expect(fact("Cached")).toHaveAttribute(
          "title",
          "8,500,000 of 9,100,388 input tokens from the cache",
        );
        await expect(summary).not.toContainText("Tokens");
      },
    );

    await scene(
      page,
      "Example 6: an item from an engine before kinds has its Tokens row, and no Cached row",
      async () => {
        await page.goto(`${floor}/items/i3`);
        await expect(fact("Tokens")).toHaveText("14M");
        await expect(fact("Tokens")).toHaveAttribute("title", "14,000,000");
        await expect(summary).not.toContainText("Cached");
      },
    );
    await expectNoSidewaysScroll(page);
  },
);

async function expectNoSidewaysScroll(page: Page) {
  const sideways = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(sideways).toBeLessThanOrEqual(0);
}
