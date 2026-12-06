import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// Factory item i211 (issue #211): an item shows its input, output and cache hit %, not one token
// total: on its card's meta line, after the time, and on its page, each with its full number in a
// tooltip. An engine that sends no kinds keeps today's single total. A factory of its own for each
// run, so the example factory the other journeys use stays as it is.
test(
  "an item's input, output and cache hit %",
  { tag: "@phone" },
  async ({ page }) => {
    const run = `${test.info().project.name}-${test.info().retry}-${Date.now()}`;
    const factory = kim("factory", "create", "--project", `E2E i211 ${run}`);
    const dir = join(STATE, `i211-${run}`);
    mkdirSync(dir, { recursive: true });
    const stations = ["queued", "build", "verify", "ci", "done"].map((id) => ({
      id,
      label: id === "ci" ? "CI" : id[0]!.toUpperCase() + id.slice(1),
      terminal: id === "done",
    }));
    const started = new Date(Date.now() - (3 * 60 + 10) * 60_000).toISOString();
    const updated = new Date().toISOString();
    const file = join(dir, "state.json");
    writeFileSync(
      file,
      JSON.stringify({
        stations,
        line: { state: "running", since: started },
        items: [
          {
            id: "i1",
            title: "Cards show what an item really cost",
            kind: "issue",
            station: "build",
            activity: "Building",
            updatedAt: updated,
            startedAt: started,
            tokens: 388 + 600_000 + 8_500_000 + 69_000,
            kinds: {
              input: 388,
              cacheWrite: 600_000,
              cacheRead: 8_500_000,
              output: 69_000,
            },
          },
          {
            id: "i2",
            title: "An item from an older engine",
            kind: "issue",
            station: "verify",
            activity: "Verifying",
            updatedAt: updated,
            startedAt: started,
            tokens: 14_000_000,
          },
          {
            id: "i3",
            title: "An item that read nothing from the cache",
            kind: "issue",
            station: "ci",
            activity: "Waiting for CI",
            updatedAt: updated,
            startedAt: started,
            tokens: 25_900,
            kinds: {
              input: 5_000,
              cacheWrite: 20_000,
              cacheRead: 0,
              output: 900,
            },
          },
        ],
      }),
    );
    kim("factory", "push", factory.id, "--file", file);
    const floor = new URL(factory.url as string).pathname;
    const summary = page.getByRole("region", { name: "Summary" });

    await scene(
      page,
      "Example 1: an item that read 8.5M from the cache, wrote 600k, took 388 fresh and gave 69k: its card reads 600k in · 69k out · 93% cached, after the time",
      async () => {
        await page.goto(floor);
        const build = page.getByRole("region", { name: "Build" });
        await expect(build).toContainText(
          "3h 10m · 600k in · 69k out · 93% cached",
        );
      },
    );

    await scene(
      page,
      "Example 3: an item that read nothing from the cache says 0% cached",
      async () => {
        const ci = page.getByRole("region", { name: "CI", exact: true });
        await expect(ci).toContainText("25k in · 900 out · 0% cached");
      },
    );

    await scene(
      page,
      "Example 6: an item from an engine that sends no kinds keeps its single total",
      async () => {
        const verify = page.getByRole("region", { name: "Verify" });
        await expect(verify).toContainText("3h 10m · 14M tokens");
        await expect(verify).not.toContainText("cached");
      },
    );

    await scene(
      page,
      "Example 4: the item's page shows the same in, out and cache hit %, with the full numbers in a tooltip on each",
      async () => {
        await page.goto(`${floor}/items/i1`);
        await expect(
          page.getByRole("heading", {
            name: "Cards show what an item really cost",
          }),
        ).toBeVisible();
        await expect(summary).toBeVisible();
        await expect(summary.getByTitle("600,388", { exact: true })).toHaveText(
          "600k",
        );
        await expect(summary.getByTitle("69,000", { exact: true })).toHaveText(
          "69k",
        );
        await expect(summary.getByTitle(/8,500,000\D+9,100,388/)).toHaveText(
          "93%",
        );
      },
    );

    await scene(
      page,
      "Example 6: the page of an item from an older engine shows its single total, with the full number in a tooltip",
      async () => {
        await page.goto(`${floor}/items/i2`);
        await expect(summary).toBeVisible();
        await expect(summary).toContainText("Tokens");
        await expect(
          summary.getByTitle("14,000,000", { exact: true }),
        ).toHaveText("14M");
        await expect(summary).not.toContainText("cached");
      },
    );
  },
);
