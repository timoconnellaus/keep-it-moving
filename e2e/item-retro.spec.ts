import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// Retro is a station after Merge (issue #282): the board has a Retro column between Merge and
// Done, and an item with a retro has a Retro tab on its page: what went wrong, and once recorded
// the cause, the fix, the issue it filed (a link) and how that issue is getting on. A factory of
// its own for each run, so the example factory the other journeys use stays as it is.
test("an item's retro, on the board and its page", async ({ page }) => {
  const run = `${test.info().project.name}-${test.info().retry}-${Date.now()}`;
  const factory = kim("factory", "create", "--project", `E2E retro ${run}`);
  const dir = join(STATE, `retro-${run}`);
  mkdirSync(dir, { recursive: true });
  const labels: Record<string, string> = {
    queued: "Queued",
    build: "Build",
    verify: "Verify",
    ci: "CI",
    merge: "Merge",
    retro: "Retro",
    done: "Done",
  };
  const stations = Object.entries(labels).map(([id, label]) => ({
    id,
    label,
    terminal: id === "done",
  }));
  const started = new Date(Date.now() - 5 * 60 * 60_000).toISOString();
  const updated = new Date().toISOString();
  const repo = "https://github.com/me/app";
  const item = (id: string, title: string, station: string, retro: object) => ({
    id,
    title,
    kind: "issue",
    station,
    updatedAt: updated,
    startedAt: started,
    retro,
  });
  const file = join(dir, "state.json");
  writeFileSync(
    file,
    JSON.stringify({
      stations,
      line: { state: "running", since: started },
      items: [
        item("i1", "Search the plans", "retro", {
          troubles: ["1 CI fix"],
          cause: null,
        }),
        item("i2", "Rename a plan", "done", {
          troubles: ["1 CI fix", "2 verify returns"],
          cause: "stale-branch",
          issue: 301,
          fix: "Merge main into the branch before CI runs",
          action: { kind: "issue", number: 301 },
          url: `${repo}/issues/301`,
          followed: { state: "line", station: "build", reason: null },
        }),
        item("i3", "Undo a deleted comment", "done", {
          troubles: ["1 design return"],
          cause: "flaky-check",
          fix: "Nothing to change: the check passed on its second run",
        }),
        item("i4", "Export a plan", "retro", {
          troubles: ["2 CI fixes"],
          cause: "vague-spec",
          issue: 302,
          fix: "Say which fields the export has",
          action: { kind: "issue", number: 302 },
          url: `${repo}/issues/302`,
          followed: {
            state: "off",
            station: null,
            reason: "issue 302 has 0 examples",
          },
        }),
        {
          id: "i5",
          title: "Merge main first",
          kind: "issue",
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
  const panel = page.getByRole("tabpanel", { name: "Retro" });

  await scene(
    page,
    "Example 6: an item at Retro is in a Retro column between Merge and Done",
    async () => {
      await page.goto(floor);
      const column = page.getByRole("region", { name: "Retro", exact: true });
      await expect(column).toContainText("Search the plans");
    },
  );

  await scene(
    page,
    "Example 5: an item at Retro shows what went wrong in its Retro tab, before the retro is recorded",
    async () => {
      await page.goto(`${floor}/items/i1`);
      await retroTab.click();
      await expect(retroTab).toHaveAttribute("aria-selected", "true");
      await expect(panel).toContainText("1 CI fix");
      await expect(panel).toContainText("The retro is looking");
    },
  );

  await scene(
    page,
    "Examples 5 and 7: once recorded, the Retro tab shows the cause, the fix, a link to #301, and #301 at Build",
    async () => {
      await page.goto(`${floor}/items/i2`);
      await retroTab.click();
      await expect(panel).toContainText("2 verify returns");
      await expect(panel).toContainText("stale-branch");
      await expect(panel).toContainText(
        "Merge main into the branch before CI runs",
      );
      const link = panel.getByRole("link", { name: /#301/ });
      await expect(link).toHaveAttribute("href", `${repo}/issues/301`);
      await expect(panel).toContainText("#301 at Build");
    },
  );

  await scene(
    page,
    "Example 11: a retro recorded with no fix says no fix filed",
    async () => {
      await page.goto(`${floor}/items/i3`);
      await retroTab.click();
      await expect(panel).toContainText("flaky-check");
      await expect(panel).toContainText("no fix filed");
    },
  );

  await scene(
    page,
    "Example 8: a fix the line refused says why it isn't on the line",
    async () => {
      await page.goto(`${floor}/items/i4`);
      await retroTab.click();
      await expect(panel).toContainText(
        "#302 not on the line: issue 302 has 0 examples",
      );
    },
  );
});
