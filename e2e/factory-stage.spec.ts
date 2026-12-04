import { expect, test } from "@playwright/test";
import { scene } from "./factory-scene.js";
import { factoryPath } from "./helpers.js";

// A stage's page (item i23): from Stage order to a stage, its summary, its steps with their state
// and items, and its spec as agreed; from an item, back to its step.
test("a stage's page", { tag: "@phone" }, async ({ page }) => {
  await scene(page, "The owner opens a stage from Stage order", async () => {
    await page.goto(factoryPath("/stages"));
    await page
      .getByRole("link", { name: "Stage 91: Trades setup", exact: true })
      .click();
    await expect(page).toHaveURL(factoryPath("/stages/91"));
    await expect(
      page.getByRole("heading", { level: 1, name: "Stage 91: Trades setup" }),
    ).toBeVisible();
    await expect(page.locator(".gate-head .state-badge")).toHaveText(
      "In progress",
    );
    await expect(page.getByText("4 of 7 steps built")).toBeVisible();
    // On a phone too, the top bar names this stage whole: not cut short with an ellipsis.
    const here = page
      .getByRole("navigation", { name: "Where you are" })
      .locator('[aria-current="page"] .crumb-text');
    await expect(here).toHaveText("Stage 91");
    expect(await here.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await expect(page.getByRole("region", { name: "Summary" })).toContainText(
      "It never starts from an empty screen.",
    );
  });

  const steps = page.getByRole("region", { name: "Steps" });
  await scene(
    page,
    "Each step shows its state and links to its item",
    async () => {
      await expect(steps.locator("#step-1")).toContainText("Built");
      await expect(steps.locator("#step-1").getByRole("link")).toHaveCount(0);
      await expect(steps.locator("#step-5")).toContainText("Building");
      await expect(steps.locator("#step-5").getByRole("link")).toHaveAttribute(
        "href",
        factoryPath("/items/F-112"),
      );
      await expect(steps.locator("#step-7")).toContainText("Not built");
    },
  );

  const spec = page.getByRole("region", { name: "The spec" });
  await scene(
    page,
    "The spec reads as agreed, with a way to GitHub",
    async () => {
      await expect(spec.getByRole("table")).toContainText("Your hourly rate");
      await expect(spec.locator("pre code")).toContainText("setup.answers");
      await expect(
        spec.getByRole("link", { name: "Open on GitHub" }),
      ).toHaveAttribute(
        "href",
        "https://github.com/example/app/blob/main/docs/stages/91-trades-setup.md",
      );
    },
  );

  await scene(
    page,
    "From an item, its step is in view and marked",
    async () => {
      await page.goto(factoryPath("/items/F-112"));
      await page
        .getByRole("link", { name: "Stage 91, step 5", exact: true })
        .click();
      await expect(page).toHaveURL(factoryPath("/stages/91#step-5"));
      const row = steps.locator("#step-5");
      await expect(row).toBeInViewport();
      await expect(row).toHaveClass(/target/);
    },
  );

  await scene(page, "A spec too long to show says so", async () => {
    await page.goto(factoryPath("/stages/89"));
    await expect(spec).toContainText("This spec is too long to show here");
    await expect(
      spec.getByRole("link", { name: "Open on GitHub" }),
    ).toBeVisible();
  });

  await scene(page, "A stage that isn't there says so", async () => {
    await page.goto(factoryPath("/stages/999"));
    await expect(
      page.getByText("There's no stage 999 in this factory"),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Back to Stage order" }),
    ).toHaveAttribute("href", factoryPath("/stages"));
  });
});
