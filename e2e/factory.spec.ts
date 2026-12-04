import { expect, test } from "@playwright/test";
import { scene } from "./factory-scene.js";
import { factoryPath } from "./helpers.js";

// The Factory floor with the example state: an item opens in a sheet (from the side, or from the
// bottom on a phone), expands to its full page, and a station folds to its heading.
test("the factory floor", { tag: "@phone" }, async ({ page }) => {
  await scene(page, "The owner opens the factory floor", async () => {
    await page.goto(factoryPath());
    await expect(
      page.getByRole("heading", { name: "Factory", level: 1 }),
    ).toBeVisible();
  });

  await scene(
    page,
    "The line shows the machine every project shares: its sessions and slot pools",
    async () => {
      const line = page.getByRole("region", { name: "The line" });
      await expect(line).toContainText("Sessions 18 of 20 on this machine");
      await expect(line).toContainText("heavy: 3 running, 1 waiting");
      await expect(line).toContainText("browser: 1 running");
    },
  );

  const build = page.getByRole("region", { name: "Build" });
  const sheet = page.getByRole("dialog", {
    name: "F-113: Trades product: menu and words",
  });
  await scene(page, "An item opens in a sheet", async () => {
    await build
      .getByRole("link", {
        name: "Trades product: menu and words",
        exact: true,
      })
      .click();
    await expect(sheet).toBeVisible();
    await expect(page).toHaveURL(/\?item=F-113$/);
  });

  await scene(page, "The sheet expands to the item's full page", async () => {
    await sheet.getByRole("link", { name: "Full page" }).click();
    await expect(page).toHaveURL(factoryPath("/items/F-113"));
    await expect(
      page.getByRole("heading", { name: "Trades product: menu and words" }),
    ).toBeVisible();
  });

  const ciFix = page.getByRole("region", { name: "CI fix" });
  const row = ciFix.getByRole("link", {
    name: "Setup skips an entry whose pack the client lacks",
    exact: true,
  });
  await scene(page, "A station folds to its heading", async () => {
    await page.goto(factoryPath());
    await expect(row).toBeVisible();
    await ciFix.getByRole("button", { name: /CI fix/ }).click();
    await expect(ciFix.getByRole("button", { name: /CI fix/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(row).toBeHidden();
  });

  await scene(page, "The fold is remembered", async () => {
    await page.reload();
    await expect(ciFix.getByRole("button", { name: /CI fix/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });
});
