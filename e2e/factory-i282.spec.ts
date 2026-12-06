import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// Factory item i282 (issue #282): retro is a station after Merge, shown in kim. The board has a
// Retro column between Merge and Done; an item's page has a Retro tab with its troubles, and once
// the retro is recorded its cause, its fix in words, a link to the issue it filed and how that
// issue is getting on ("#301 at Build"), or "no fix filed". A factory of its own for each run, so
// the example factory the other journeys use stays as it is.
test("an item's retro on the board and its page", async ({ page }) => {
  const run = `${test.info().project.name}-${test.info().retry}-${Date.now()}`;
  const factory = kim("factory", "create", "--project", `E2E i282 ${run}`);
  const dir = join(STATE, `i282-${run}`);
  mkdirSync(dir, { recursive: true });
  const label: Record<string, string> = {
    ci: "CI",
    retro: "Retro",
  };
  const stations = ["queued", "build", "ci", "merge", "retro", "done"].map(
    (id) => ({
      id,
      label: label[id] ?? id[0]!.toUpperCase() + id.slice(1),
      terminal: id === "done",
    }),
  );
  const started = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
  const updated = new Date().toISOString();
  const file = join(dir, "state.json");
  writeFileSync(
    file,
    JSON.stringify({
      stations,
      line: { state: "running", since: started },
      items: [
        {
          id: "i7",
          title: "Invoices total their lines",
          kind: "issue",
          station: "retro",
          activity: "Looking back",
          updatedAt: updated,
          startedAt: started,
          retro: {
            troubles: ["1 CI fix", "2 verifier bounces"],
            cause: null,
            issue: null,
            fix: null,
            action: null,
            applied: null,
            url: null,
            followed: null,
          },
        },
        {
          id: "i8",
          title: "Quotes copy their client",
          kind: "issue",
          station: "done",
          activity: "Done",
          updatedAt: updated,
          startedAt: started,
          finishedAt: updated,
          retro: {
            troubles: ["1 CI fix"],
            cause: "stale-branch",
            issue: 301,
            fix: "Bring the branch up to main before CI",
            action: { kind: "issue", number: 301 },
            applied: null,
            url: "https://github.com/me/kim/issues/301",
            followed: { state: "line", station: "build", reason: null },
          },
        },
        {
          id: "i9",
          title: "Jobs keep their notes",
          kind: "issue",
          station: "done",
          activity: "Done",
          updatedAt: updated,
          startedAt: started,
          finishedAt: updated,
          retro: {
            troubles: ["the design check sent it back 1 time(s)"],
            cause: "flaky-ci",
            issue: null,
            fix: "Nothing to change: CI flaked once",
            action: null,
            applied: null,
            url: null,
            followed: null,
          },
        },
        {
          id: "i301",
          title: "Factory: CI starts on a branch up to main",
          kind: "factory",
          station: "build",
          activity: "Building",
          updatedAt: updated,
          startedAt: started,
        },
      ],
    }),
  );
  kim("factory", "push", factory.id, "--file", file);
  const floor = new URL(factory.url as string).pathname;
  const retroTab = page.getByRole("tab", { name: "Retro" });
  const retroPanel = page.getByRole("tabpanel", { name: "Retro" });

  await scene(
    page,
    "Example 6: an item at Retro is in a Retro column, between Merge and Done",
    async () => {
      await page.goto(floor);
      const column = page.getByRole("region", { name: "Retro", exact: true });
      await expect(column).toContainText("Invoices total their lines");
      // The floor draws the stations in the engine's order: Retro after Merge and before Done
      // is the engine's to check.
    },
  );

  await scene(
    page,
    "Example 5: the item at Retro has a Retro tab showing its troubles",
    async () => {
      await page.goto(`${floor}/items/i7`);
      await expect(
        page.getByRole("heading", { name: "Invoices total their lines" }),
      ).toBeVisible();
      await retroTab.click();
      await expect(retroPanel).toContainText("1 CI fix");
      await expect(retroPanel).toContainText("2 verifier bounces");
    },
  );

  await scene(
    page,
    "Example 5 and 7: once recorded, the Retro tab shows the cause, the fix, a link to the issue, and #301 at Build",
    async () => {
      await page.goto(`${floor}/items/i8`);
      await expect(
        page.getByRole("heading", { name: "Quotes copy their client" }),
      ).toBeVisible();
      await retroTab.click();
      await expect(retroPanel).toContainText("1 CI fix");
      await expect(retroPanel).toContainText("stale-branch");
      await expect(retroPanel).toContainText(
        "Bring the branch up to main before CI",
      );
      const link = retroPanel.getByRole("link", { name: /#301/ }).first();
      await expect(link).toHaveAttribute(
        "href",
        "https://github.com/me/kim/issues/301",
      );
      await expect(retroPanel).toContainText("#301 at Build");
    },
  );

  await scene(
    page,
    "Example 11: a retro recorded with no action says no fix filed",
    async () => {
      await page.goto(`${floor}/items/i9`);
      await expect(
        page.getByRole("heading", { name: "Jobs keep their notes" }),
      ).toBeVisible();
      await retroTab.click();
      await expect(retroPanel).toContainText("flaky-ci");
      await expect(retroPanel).toContainText("no fix filed");
    },
  );
});
