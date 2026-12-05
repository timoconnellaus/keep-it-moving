import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// Factory item i156: on the floor, beside the line's Stop/Run control, "At a time" is a control the
// owner can change (1 to 10). The new number shows as pending ("3 → 5, waiting for the factory")
// until the engine's snapshot carries it; lowering it below the items running says the line
// drains. A factory of its own for each run, so the example factory the other journeys use stays as it is.
test(
  "setting how many items run at once",
  { tag: "@phone" },
  async ({ page }) => {
    // Seven scenes: a walkthrough slows each step and pauses on each caption, past the 60s default.
    test.setTimeout(240_000);
    // Its own factory per run (desktop, phone, each retry): the hub hands back a project's existing
    // factory, and an earlier run's request would still be waiting on it.
    const run = `${test.info().project.name}-${test.info().retry}-${Date.now()}`;
    const factory = kim("factory", "create", "--project", `E2E i156 ${run}`);
    const dir = join(STATE, `i156-${run}`);
    mkdirSync(dir, { recursive: true });
    const stations = [
      "queued",
      "contract",
      "mockup",
      "build",
      "verify",
      "design",
      "walkthrough",
      "ci",
      "merge",
      "done",
    ].map((id) => ({
      id,
      label: id[0]!.toUpperCase() + id.slice(1),
      terminal: id === "done",
    }));
    const places = ["contract", "build", "verify", "ci", "merge"];
    // Pushes the engine's snapshot: `running` items at work, the line at `parallel`, set at `since`.
    const push = (parallel: number, running: number, since: string) => {
      const file = join(dir, "state.json");
      writeFileSync(
        file,
        JSON.stringify({
          stations,
          line: {
            state: "running",
            since: "2026-12-01T09:00:00.000Z",
            parallel,
            parallelSince: since,
            working: running,
          },
          items: Array.from({ length: running }, (_, n) => ({
            id: `i${n + 1}`,
            title: `Item number ${n + 1}`,
            kind: "change",
            station: places[n % places.length],
            activity: "Working",
            updatedAt: since,
          })),
        }),
      );
      kim("factory", "push", factory.id, "--file", file);
    };
    // The events the engine would get; each look acknowledges what it saw.
    let cursor: number | null = null;
    const sent = (): Array<{ to: unknown }> => {
      const batch = kim(
        "factory",
        "wait",
        factory.id,
        "--timeout",
        "1500",
        ...(cursor != null ? ["--ack", String(cursor)] : []),
      );
      cursor = batch.cursor ?? cursor;
      return (batch.events as Array<{ type: string; payload: { to: unknown } }>)
        .filter((e) => e.type === "parallel.changed")
        .map((e) => e.payload);
    };
    const line = page.getByRole("region", { name: "The line" });
    const field = line.getByLabel("At a time");
    const save = async (value: string) => {
      await field.fill(value);
      await field.press("Enter");
    };
    const earlier = new Date(Date.now() - 3_600_000).toISOString();

    await scene(
      page,
      "The line runs at 3: the floor shows 3 at a time, and the owner can change it beside the line's control",
      async () => {
        push(3, 3, earlier);
        sent();
        await page.goto(new URL(factory.url as string).pathname);
        await expect(line).toContainText("3 at a time");
        await expect(field).toBeVisible();
        await expect(field).toHaveValue("3");
        await expect(
          line.getByRole("button", { name: "Stop the line" }),
        ).toBeVisible();
      },
    );

    await scene(
      page,
      "Example 1: the owner changes it to 5; it shows as pending and the engine is sent { to: 5 }",
      async () => {
        await save("5");
        await expect(line).toContainText("3 → 5, waiting for the factory");
        expect(sent()).toEqual([{ to: 5 }]);
      },
    );

    await scene(
      page,
      "Example 2: the engine's next snapshot carries 5: the floor shows 5 at a time, no longer pending",
      async () => {
        push(5, 5, new Date().toISOString());
        await expect(line).toContainText("5 at a time");
        await expect(line).not.toContainText("waiting for the factory");
        await expect(field).toHaveValue("5");
      },
    );

    await scene(
      page,
      "Example 6: the owner enters 0, then 11: kim refuses each with 1 to 10 and sends nothing",
      async () => {
        await save("0");
        await expect(line.getByRole("alert")).toContainText("1 to 10");
        await save("11");
        await expect(line.getByRole("alert")).toContainText("1 to 10");
        await expect(line).not.toContainText("waiting for the factory");
        expect(sent()).toEqual([]);
      },
    );

    await scene(
      page,
      "Example 3: with 5 running, the engine at 3: the floor says no new items until 2 finish",
      async () => {
        push(3, 5, new Date().toISOString());
        await page.reload();
        await expect(line).toContainText(
          "5 running, 3 at a time: no new items until 2 finish",
        );
      },
    );

    await scene(
      page,
      "Example 9: a pending 4 from kim, then `factory parallel 2` on the machine: the floor shows 2 and the pending 4 is gone",
      async () => {
        push(3, 2, earlier);
        await page.reload();
        await save("4");
        await expect(line).toContainText("3 → 4, waiting for the factory");
        expect(sent()).toEqual([{ to: 4 }]);
        await page.waitForTimeout(50);
        push(2, 2, new Date(Date.now() + 1000).toISOString());
        await expect(line).toContainText("2 at a time");
        await expect(line).not.toContainText("waiting for the factory");
        await expect(field).toHaveValue("2");
      },
    );

    await scene(
      page,
      "Example 8: the control fits in the line row without the page scrolling sideways",
      async () => {
        await expectFits(page);
      },
    );
  },
);

async function expectFits(page: Page) {
  const line = page.getByRole("region", { name: "The line" });
  const field = line.getByLabel("At a time");
  await expect(field).toBeVisible();
  const width = page.viewportSize()!.width;
  const box = (await field.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  const sideways = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(sideways).toBeLessThanOrEqual(0);
}
