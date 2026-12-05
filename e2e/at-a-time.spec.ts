import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// The owner sets how many items the factory works at once, in the line row: a field ("At a
// time") with − and +, Enter or Set saves 1 to 10 and asks the engine; until the engine takes it
// the row says "3 → 5, waiting for the factory". Lowered below the items running, nothing stops:
// the row says how many must finish first. A factory of its own, so the example factory the other
// journeys use stays as it is.
test(
  "setting how many items run at once from the floor",
  { tag: "@phone" },
  async ({ page }) => {
    // Thirteen scenes, each pictured and checked.
    test.setTimeout(240_000);
    const factory = kim("factory", "create", "--project", "E2E At a time");
    const dir = join(STATE, "at-a-time");
    mkdirSync(dir, { recursive: true });
    const now = Date.now();
    const ago = (minutes: number) =>
      new Date(now - minutes * 60_000).toISOString();
    const stations = [
      "queued",
      "contract",
      "mockup",
      "build",
      "verify",
      "ci",
      "merge",
      "done",
    ].map((id) => ({
      id,
      label: id === "ci" ? "CI" : id[0]!.toUpperCase() + id.slice(1),
      terminal: id === "done",
    }));
    const titles = [
      "Invoices show the client's address",
      "A quote can be copied",
      "Search finds archived jobs",
      "Jobs can be archived in bulk",
      "The calendar shows bank holidays",
      "Customers get a reminder the day before",
      "Photos attach to a job",
      "A job's notes can be printed",
      "Quotes expire after thirty days",
    ];
    const push = ({
      running,
      backlog = 6,
      parallel,
      parallelSince = new Date().toISOString(),
      state = "running",
      reason = null,
      sessions = { busy: 18, max: 20 },
    }: {
      running: number;
      backlog?: number;
      parallel: number;
      parallelSince?: string | null;
      state?: "running" | "stopped";
      reason?: string | null;
      sessions?: { busy: number; max: number };
    }) => {
      const places = ["contract", "build", "verify", "mockup", "ci", "merge"];
      const items = [
        ...Array.from({ length: running }, (_, n) => places[n % 6]!),
        ...Array.from({ length: backlog }, () => "queued"),
      ].map((station, n) => ({
        id: `i${60 + n}`,
        title: titles[n % titles.length]!,
        kind: "change",
        station,
        activity: station === "queued" ? "In the backlog" : "Working",
        updatedAt: ago(5),
      }));
      const file = join(dir, "state.json");
      writeFileSync(
        file,
        JSON.stringify({
          stations,
          line: {
            state,
            reason,
            since: ago(120),
            parallel,
            parallelSince,
            working: state === "running" ? running : 0,
          },
          machine: {
            pools: [
              { name: "heavy", size: 3, running: 3, waiting: 1 },
              { name: "browser", size: 2, running: 1, waiting: 0 },
            ],
            sessions,
          },
          items,
        }),
      );
      kim("factory", "push", factory.id, "--file", file);
    };
    const events = () => {
      const got = kim("factory", "wait", factory.id, "--timeout", "5000");
      kim("factory", "ack", factory.id, String(got.cursor));
      return got.events.map((event: { type: string; payload: unknown }) => [
        event.type,
        event.payload,
      ]);
    };
    // Events left from an earlier run (the other width) are acknowledged first.
    kim(
      "factory",
      "ack",
      factory.id,
      String(kim("factory", "wait", factory.id, "--timeout", "500").cursor),
    );
    const row = page.getByRole("region", { name: "The line" });
    const field = row.getByRole("textbox", { name: "At a time" });

    await scene(
      page,
      "Resting: 3 at a time, the number in the row beside Stop the line",
      async () => {
        // Set now, so a request left from the other width's run is older.
        push({
          running: 3,
          parallel: 3,
          parallelSince: new Date().toISOString(),
        });
        await page.goto(new URL(factory.url as string).pathname);
        await expect(field).toHaveValue("3");
        await expect(row).toContainText("3 at a time");
        await expect(row).not.toContainText("waiting for the factory");
        await expect(
          row.getByRole("button", { name: "Stop the line" }),
        ).toBeVisible();
      },
    );

    await scene(
      page,
      "Changed, not yet set: 5 in the field says what will happen, with Set and Cancel",
      async () => {
        await row.getByRole("button", { name: "One more" }).click();
        await row.getByRole("button", { name: "One more" }).click();
        await expect(field).toHaveValue("5");
        await expect(row).toContainText(
          "2 more items start right away, from the 6 in the backlog.",
        );
        await expect(row.getByRole("button", { name: "Set" })).toBeVisible();
        await expect(row.getByRole("button", { name: "Cancel" })).toBeVisible();
      },
    );

    await scene(
      page,
      "Raised and saved with Enter: 3 → 5, waiting for the factory, and one event for the engine",
      async () => {
        await field.press("Enter");
        await expect(row).toContainText("3 → 5, waiting for the factory");
        await expect(field).toHaveValue("5");
        expect(events()).toEqual([["parallel.changed", { to: 5 }]]);
      },
    );

    await scene(
      page,
      "Taken: the factory set 5 and filled the line, 5 at a time, nothing pending",
      async () => {
        push({
          running: 5,
          backlog: 4,
          parallel: 5,
          parallelSince: new Date().toISOString(),
          sessions: { busy: 20, max: 20 },
        });
        await expect(row).toContainText("5 at a time");
        await expect(row).not.toContainText("waiting for the factory");
        await expect(field).toHaveValue("5");
      },
    );

    await scene(
      page,
      "Lowered to 3 with five running: 5 → 3, waiting for the factory; nothing is stopped",
      async () => {
        await field.fill("3");
        await expect(row).toContainText(
          "Nothing is stopped. The 5 running carry on; no new items start until 2 finish.",
        );
        await row.getByRole("button", { name: "Set" }).click();
        await expect(row).toContainText("5 → 3, waiting for the factory");
        await expect(row).toContainText("Nothing is stopped.");
        expect(events()).toEqual([["parallel.changed", { to: 3 }]]);
      },
    );

    await scene(
      page,
      "Draining: 5 running, 3 at a time, no new items until 2 finish",
      async () => {
        push({
          running: 5,
          backlog: 4,
          parallel: 3,
          parallelSince: new Date().toISOString(),
        });
        await expect(row).toContainText(
          "5 running, 3 at a time: no new items until 2 finish",
        );
        await expect(row).not.toContainText("waiting for the factory");
        await expect(field).toHaveValue("3");
      },
    );

    await scene(
      page,
      "Refused: 0, 11 and a word say 1 to 10 and send nothing; Cancel puts 3 back",
      async () => {
        push({
          running: 3,
          parallel: 3,
          parallelSince: new Date().toISOString(),
        });
        await expect(row).toContainText("3 at a time");
        for (const typed of ["0", "lots", "11"]) {
          await field.fill(typed);
          await field.press("Enter");
          await expect(row.getByRole("alert")).toHaveText("1 to 10");
        }
        await expect(field).toHaveValue("11");
        const nothing = kim("factory", "wait", factory.id, "--timeout", "500");
        expect(nothing.events).toEqual([]);
        await row.getByRole("button", { name: "Cancel" }).click();
        await expect(field).toHaveValue("3");
        await expect(row.getByRole("alert")).toHaveCount(0);
      },
    );

    await scene(
      page,
      "Couldn't save: kim can't be reached, the field keeps 6 and the row says so",
      async () => {
        push({
          running: 4,
          parallel: 4,
          parallelSince: new Date().toISOString(),
        });
        await expect(field).toHaveValue("4");
        // kim out of reach for this one request (a failed request in the
        // browser would be a console error the screen checks flag).
        await page.evaluate(() => {
          const real = window.fetch;
          window.fetch = (input, init) =>
            String(input).endsWith("/parallel")
              ? Promise.reject(new TypeError("Failed to fetch"))
              : real(input, init);
          (window as unknown as { realFetch: typeof fetch }).realFetch = real;
        });
        await field.fill("6");
        await field.press("Enter");
        await expect(row.getByRole("alert")).toHaveText(
          "kim couldn't be reached, so the number is still 4. Try again.",
        );
        await expect(field).toHaveValue("6");
        await page.evaluate(() => {
          window.fetch = (
            window as unknown as { realFetch: typeof fetch }
          ).realFetch;
        });
      },
    );

    await scene(
      page,
      "Offline factory: 4 then 6 both reach the engine in order; the row waits for 6",
      async () => {
        await field.fill("4");
        await expect(row.getByRole("button", { name: "Set" })).toHaveCount(0);
        await field.fill("5");
        await field.press("Enter");
        await expect(row).toContainText("4 → 5, waiting for the factory");
        await field.fill("6");
        await field.press("Enter");
        await expect(row).toContainText("4 → 6, waiting for the factory");
        expect(events()).toEqual([
          ["parallel.changed", { to: 5 }],
          ["parallel.changed", { to: 6 }],
        ]);
      },
    );

    await scene(
      page,
      "The machine limits it: 6 at a time, but this machine allows 4 sessions at once",
      async () => {
        push({
          running: 4,
          parallel: 6,
          parallelSince: new Date().toISOString(),
          sessions: { busy: 4, max: 4 },
        });
        await expect(row).toContainText("6 at a time");
        await expect(row).toContainText(
          "This machine allows 4 sessions at once, so 4 run at a time, not 6.",
        );
      },
    );

    await scene(
      page,
      "The line is stopped with a long reason: the number still changes, and fills when it runs",
      async () => {
        push({
          running: 0,
          parallel: 3,
          parallelSince: new Date().toISOString(),
          state: "stopped",
          reason:
            "Stopped by the owner: the verifier keeps failing on the e2e slot, looking at it tonight",
        });
        await expect(
          row.getByRole("button", { name: "Run the line" }),
        ).toBeVisible();
        await field.fill("5");
        await field.press("Enter");
        await expect(row).toContainText("3 → 5, waiting for the factory");
        await expect(row).toContainText(
          "Nothing starts while the line is stopped. It fills to 5 when it runs again.",
        );
        expect(events()).toEqual([["parallel.changed", { to: 5 }]]);
      },
    );

    await scene(
      page,
      "At the ends: 1 can't go lower and 10 can't go higher",
      async () => {
        push({
          running: 1,
          parallel: 1,
          parallelSince: new Date().toISOString(),
        });
        await expect(field).toHaveValue("1");
        await expect(
          row.getByRole("button", { name: "One fewer" }),
        ).toBeDisabled();
        push({
          running: 7,
          backlog: 0,
          parallel: 10,
          parallelSince: new Date().toISOString(),
        });
        await expect(field).toHaveValue("10");
        await expect(
          row.getByRole("button", { name: "One more" }),
        ).toBeDisabled();
      },
    );

    await scene(
      page,
      "The Stop form open in the same row, beside the number",
      async () => {
        push({
          running: 3,
          parallel: 3,
          parallelSince: new Date().toISOString(),
        });
        await row.getByRole("button", { name: "Stop the line" }).click();
        await expect(
          row.getByRole("textbox", { name: "Why are you stopping the line?" }),
        ).toBeVisible();
        await expect(field).toHaveValue("3");
      },
    );
  },
);
