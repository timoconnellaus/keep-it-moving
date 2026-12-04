import { expect, test } from "@playwright/test";
import { setFixture, TEST_FONT } from "./fixture.js";

// A fixture a test sets itself renders in the committed test font (e2e/fixture.ts), loaded from
// a data URL before setFixture returns, whether it is a whole document or a body fragment.
const loaded = (page: import("@playwright/test").Page) =>
  page.evaluate(
    (family) => ({
      status: document.fonts.status,
      check: document.fonts.check(`16px "${family}"`),
      faces: [...document.fonts]
        .filter((f) => f.family.replace(/"/g, "") === family)
        .map((f) => f.status),
      family: getComputedStyle(document.querySelector("p")!).fontFamily,
    }),
    TEST_FONT,
  );

test(
  "a fixture renders in the committed test font",
  { tag: "@phone" },
  async ({ page }) => {
    const fetched: string[] = [];
    page.on("request", (r) => {
      if (!r.url().startsWith("data:")) fetched.push(r.url());
    });

    await test.step("a whole document keeps its title, head and body", async () => {
      await setFixture(
        page,
        `<!doctype html><html lang="en"><head><title>Scene</title><style>p { color: #111 }</style></head><body><p>Plan the launch</p></body></html>`,
      );
      expect(await page.title()).toBe("Scene");
      await expect(page.locator("p")).toHaveCSS("color", "rgb(17, 17, 17)");
      const l = await loaded(page);
      expect(l).toMatchObject({
        status: "loaded",
        check: true,
        faces: ["loaded"],
      });
      expect(l.family.split(",")[0]!.trim().replace(/"/g, "")).toBe(TEST_FONT);
    });

    await test.step("a body fragment", async () => {
      await setFixture(page, "<p>Waiting for your reply</p>");
      const l = await loaded(page);
      expect(l).toMatchObject({
        status: "loaded",
        check: true,
        faces: ["loaded"],
      });
      expect(l.family.split(",")[0]!.trim().replace(/"/g, "")).toBe(TEST_FONT);
    });

    expect(fetched).toEqual([]);
  },
);
