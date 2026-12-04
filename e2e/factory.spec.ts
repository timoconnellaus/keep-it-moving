import { expect, test } from "@playwright/test";
import { factoryPath } from "./helpers.js";

// The Factory floor with the example state: an item opens in a sheet (from the side, or from the
// bottom on a phone), expands to its full page, and a station folds to its heading.
test("the factory floor", { tag: "@phone" }, async ({ page }) => {
  await page.goto(factoryPath());
  await expect(
    page.getByRole("heading", { name: "Factory", level: 1 }),
  ).toBeVisible();

  const build = page.getByRole("region", { name: "Build" });
  await build
    .getByRole("link", { name: "Trades product: menu and words", exact: true })
    .click();
  const sheet = page.getByRole("dialog", {
    name: "F-113: Trades product: menu and words",
  });
  await expect(sheet).toBeVisible();
  await expect(page).toHaveURL(/\?item=F-113$/);

  await sheet.getByRole("link", { name: "Full page" }).click();
  await expect(page).toHaveURL(factoryPath("/items/F-113"));
  await expect(
    page.getByRole("heading", { name: "Trades product: menu and words" }),
  ).toBeVisible();

  await page.goto(factoryPath());
  const ciFix = page.getByRole("region", { name: "CI fix" });
  const row = ciFix.getByRole("link", {
    name: "Setup skips an entry whose pack the client lacks",
    exact: true,
  });
  await expect(row).toBeVisible();
  await ciFix.getByRole("button", { name: /CI fix/ }).click();
  await expect(ciFix.getByRole("button", { name: /CI fix/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(row).toBeHidden();

  // The fold is remembered.
  await page.reload();
  await expect(ciFix.getByRole("button", { name: /CI fix/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});
