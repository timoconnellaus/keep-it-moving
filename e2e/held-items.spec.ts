import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// Issue #17: every hold is classed. A factory fault waits on its fix and a spec defect on the
// coordinator: neither is the owner's, and no agent has the item, so the floor shows it held, on
// whom, not as an agent's work nor as waiting for you. A product choice is still the owner's. A
// factory of its own, so the example factory the other journeys use stays as it is.
test(
  "an item held on a factory fix or the coordinator",
  { tag: "@phone" },
  async ({ page }) => {
    const factory = kim("factory", "create", "--project", "E2E Holds");
    const dir = join(STATE, "holds");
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
    const REASON = "the browser can't start in the session's sandbox";
    const ON = {
      factory: "With the coordinator: a factory fix",
      spec: "Waiting on the coordinator",
    } as const;
    // i60 is held with the class given (null: not held, an agent has it); i61 is always building.
    const push = (cls: "factory" | "spec" | "product" | null) => {
      const file = join(dir, "state.json");
      const held = cls
        ? {
            activity:
              cls === "product"
                ? `Blocked: ${REASON}`
                : `${ON[cls]}: ${REASON}`,
            waiting: {
              reason: REASON,
              since: ago(3),
              gate: null,
              class: cls,
              repeat: false,
              prevent: "Run the browser outside the session's sandbox",
              issues: cls === "factory" ? [58] : [],
              behind: [],
            },
          }
        : { activity: "Building", waiting: null };
      writeFileSync(
        file,
        JSON.stringify({
          stations,
          line: { state: "running", since: ago(60), parallel: 2, working: 1 },
          items: [
            {
              id: "i60",
              title: "Invoices show the client's address",
              kind: "change",
              station: "verify",
              updatedAt: ago(3),
              ...held,
            },
            {
              id: "i61",
              title: "A quote can be copied",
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
    const row = () =>
      page
        .locator(".floor-row")
        .filter({ hasText: "Invoices show the client's address" });

    await scene(
      page,
      "Before the hold, both items are an agent's: 2 in progress",
      async () => {
        push(null);
        await page.goto(new URL(factory.url as string).pathname);
        await expect(
          page.getByRole("heading", { name: "Factory", level: 1 }),
        ).toBeVisible();
        await expect(
          page.getByText("2 in progress · 0 queued · 0 done"),
        ).toBeVisible();
        await expect(row().locator(".state-held")).toHaveCount(0);
      },
    );

    await scene(
      page,
      "Held for a factory fix: the item says it waits on a factory fix, and is neither in progress nor waiting for you",
      async () => {
        push("factory");
        await expect(
          row().getByText(ON.factory, { exact: true }),
        ).toBeVisible();
        await expect(row()).toContainText(`${ON.factory}: ${REASON}`);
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
      "Held as a spec defect: the item says it waits on the coordinator",
      async () => {
        push("spec");
        await expect(row().getByText(ON.spec, { exact: true })).toBeVisible();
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
      "Its page wears the same badge, not Agent working",
      async () => {
        await page.goto(`${new URL(factory.url as string).pathname}/items/i60`);
        await expect(
          page.getByText(ON.spec, { exact: true }).first(),
        ).toBeVisible();
        await expect(page.getByText("Agent working")).toHaveCount(0);
      },
    );

    await scene(
      page,
      "A product choice is the owner's: it waits for you",
      async () => {
        push("product");
        await page.goto(new URL(factory.url as string).pathname);
        await expect(
          page.getByRole("region", { name: "Waiting for you" }),
        ).toContainText("Invoices show the client's address");
        await expect(page.locator(".state-held")).toHaveCount(0);
      },
    );
  },
);
