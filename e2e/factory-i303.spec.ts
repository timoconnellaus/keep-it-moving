import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// Issue #303: a factory-fault hold is the coordinator's, never the owner's. Only a product choice
// waits for the owner; a factory fault or a spec defect is shown as the coordinator's, on the
// floor, on the item's page and in the home page's count. A factory of its own, so the example
// factory the other journeys use stays as it is.
test(
  "a factory-fault hold is the coordinator's, not the owner's",
  { tag: "@phone" },
  async ({ page }) => {
    const NAME = "E2E Coordinator Holds";
    const factory = kim("factory", "create", "--project", NAME);
    const floor = new URL(factory.url as string).pathname;
    const dir = join(STATE, "coordinator-holds");
    mkdirSync(dir, { recursive: true });
    const now = Date.now();
    const ago = (minutes: number) =>
      new Date(now - minutes * 60_000).toISOString();
    const stations = [
      "queued",
      "contract",
      "build",
      "verify",
      "ci",
      "merge",
      "done",
      "dropped",
    ].map((id) => ({
      id,
      label: id === "ci" ? "CI" : id[0]!.toUpperCase() + id.slice(1),
      terminal: id === "done" || id === "dropped",
    }));
    const TITLE = "Receipts show the shop's address";
    const REASON = "the guard refuses every edit to the screen-check files";
    // i70 is held with the class given; i71 is always building.
    const push = (cls: "factory" | "spec" | "product") => {
      const file = join(dir, "state.json");
      writeFileSync(
        file,
        JSON.stringify({
          stations,
          line: { state: "running", since: ago(60), parallel: 2, working: 1 },
          items: [
            {
              id: "i70",
              title: TITLE,
              kind: "change",
              station: "build",
              updatedAt: ago(3),
              activity:
                cls === "product"
                  ? `Blocked: ${REASON}`
                  : cls === "spec"
                    ? `Spec defect: ${REASON}`
                    : `Factory problem: ${REASON}`,
              waiting: {
                reason: REASON,
                since: ago(3),
                gate: null,
                class: cls,
                repeat: false,
                prevent: "A guard rule that lets a factory item change them",
                issues: cls === "factory" ? [283] : [],
                behind: [],
              },
            },
            {
              id: "i71",
              title: "A receipt can be printed",
              kind: "change",
              station: "build",
              activity: "Building",
              updatedAt: ago(1),
            },
          ],
        }),
      );
      kim("factory", "push", factory.id, "--file", file);
    };
    const row = () => page.locator(".floor-row").filter({ hasText: TITLE });

    await scene(
      page,
      "Held with class product: the item waits for you",
      async () => {
        push("product");
        await page.goto(floor);
        await expect(
          page.getByRole("heading", { name: "Factory", level: 1 }),
        ).toBeVisible();
        await expect(
          page.getByRole("region", { name: "Waiting for you" }),
        ).toContainText(TITLE);
        await expect(row().locator(".state-held")).toHaveCount(0);
      },
    );

    await scene(
      page,
      "Held with class spec: the item is the coordinator's, not yours",
      async () => {
        push("spec");
        await page.goto(floor);
        await expect(row().locator(".state-held")).toContainText(
          /coordinator/i,
        );
        await expect(
          page.getByText("1 in progress · 1 held · 0 queued · 0 done"),
        ).toBeVisible();
        await expect(
          page.getByRole("region", { name: "Waiting for you" }),
        ).toHaveCount(0);
      },
    );

    await scene(
      page,
      "Held with class factory: the item is not waiting for you, and its hold says it is with the coordinator",
      async () => {
        push("factory");
        await page.goto(floor);
        await expect(row().locator(".state-held")).toContainText(
          /coordinator/i,
        );
        await expect(row().locator(".state-you")).toHaveCount(0);
        await expect(
          page.getByText("1 in progress · 1 held · 0 queued · 0 done"),
        ).toBeVisible();
        await expect(
          page.getByRole("region", { name: "Waiting for you" }),
        ).toHaveCount(0);
      },
    );

    await scene(
      page,
      "The factory-held item's own page says it is with the coordinator, not waiting for you",
      async () => {
        await page.goto(`${floor}/items/i70`);
        await expect(page.locator(".state-held").first()).toContainText(
          /coordinator/i,
        );
        await expect(page.locator(".item-waiting")).toHaveCount(0);
        await expect(page.locator(".state-you")).toHaveCount(0);
      },
    );

    await scene(
      page,
      "Only factory-class holds: the home page counts nothing waiting for you",
      async () => {
        await page.goto("/");
        const home = page.locator(".factory-row").filter({ hasText: NAME });
        await expect(home).toBeVisible();
        await expect(home.locator(".state-done")).toHaveText("Nothing for you");
        await expect(home.locator(".state-you")).toHaveCount(0);
      },
    );
  },
);
