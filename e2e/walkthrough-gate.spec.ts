import { expect, test } from "@playwright/test";
import { scene } from "./factory-scene.js";
import { factoryPath } from "./helpers.js";

// A walkthrough gate's page: its summary is Markdown, rendered (a paragraph, then a list with bold
// lead-ins), beside the recording's player.
test("a walkthrough gate's summary", { tag: "@phone" }, async ({ page }) => {
  await scene(page, "The owner opens a walkthrough gate", async () => {
    await page.goto(factoryPath("/gates/f112-walkthrough-1"));
  });
  const summary = page.locator(".gate-summary");
  await expect(
    summary.getByText("The agreed examples, acted out at both widths."),
  ).toBeVisible();
  const items = summary.getByRole("listitem");
  await expect(items).toHaveCount(3);
  await expect(items.first().locator("strong")).toHaveText(
    "Create a template from a blank",
  );
  await expect(summary).not.toContainText("**");
  await expect(
    page.getByRole("region", { name: "Walkthrough recording" }),
  ).toBeVisible();
});
