import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// The owner's Deploy on the factory floor: a banner at the top while merged items wait to deploy,
// listing them, with one Deploy button that asks the engine to deploy them all; Deploying while it
// runs; after a failure, when it failed and Retry; gone once they are deployed. A factory of its
// own (one per project), so the example factory the other journeys use stays as it is.
test(
  "deploying merged items from the floor",
  { tag: "@phone" },
  async ({ page }) => {
    const factory = kim("factory", "create", "--project", "E2E Deploy");
    const dir = join(STATE, "deploy");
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
      "design",
      "walkthrough",
      "ci",
      "ci-fix",
      "merge",
      "deployable",
      "done",
      "dropped",
    ].map((id) => ({
      id,
      label: id === "ci-fix" ? "CI fix" : id[0]!.toUpperCase() + id.slice(1),
      terminal: id === "done" || id === "dropped",
    }));
    const item = (id: string, title: string, station: string) => ({
      id,
      title,
      kind: "change",
      station,
      activity:
        station === "deployable" ? "Merged · waiting to deploy" : "Built",
      updatedAt: ago(5),
      pr: { number: Number(id.slice(1)), url: null, state: "merged" },
    });
    const push = (
      places: { i40: string; i41: string },
      deploy: Record<string, unknown>,
    ) => {
      const file = join(dir, "state.json");
      writeFileSync(
        file,
        JSON.stringify({
          stations,
          line: { state: "running", since: ago(60), parallel: 2, working: 0 },
          items: [
            item("i40", "Invoices show the client's address", places.i40),
            item("i41", "A quote can be copied", places.i41),
            item("i42", "Search finds archived jobs", "build"),
          ],
          deploy,
        }),
      );
      kim("factory", "push", factory.id, "--file", file);
    };
    const waiting = { i40: "deployable", i41: "deployable" };
    const banner = page.getByRole("region", { name: "Waiting to deploy" });

    await scene(
      page,
      "With nothing merged, the floor has no deploy banner",
      async () => {
        push({ i40: "build", i41: "verify" }, { waiting: [] });
        await page.goto(new URL(factory.url as string).pathname);
        await expect(
          page.getByRole("heading", { name: "Factory", level: 1 }),
        ).toBeVisible();
        await expect(banner).toHaveCount(0);
      },
    );

    await scene(
      page,
      "Two items merged: a banner lists them, with one Deploy button",
      async () => {
        push(waiting, { waiting: ["i40", "i41"] });
        await expect(
          banner.getByRole("heading", { name: "2 merged, waiting to deploy" }),
        ).toBeVisible();
        await expect(
          banner.getByRole("link", {
            name: "Invoices show the client's address",
          }),
        ).toBeVisible();
        await expect(
          banner.getByRole("link", { name: "A quote can be copied" }),
        ).toBeVisible();
        await expect(
          banner.getByRole("button", { name: "Deploy", exact: true }),
        ).toBeVisible();
      },
    );

    await scene(
      page,
      "The owner presses Deploy: one request goes to the engine, and the button says Deploying",
      async () => {
        await banner
          .getByRole("button", { name: "Deploy", exact: true })
          .click();
        await expect(
          banner.getByRole("button", { name: "Deploying" }),
        ).toBeDisabled();
        const asked = kim("factory", "wait", factory.id, "--timeout", "5000");
        expect(
          asked.events.map((event: { type: string }) => event.type),
        ).toEqual(["deploy.requested"]);
        expect(asked.events[0].payload.waiting).toEqual(["i40", "i41"]);
        kim("factory", "ack", factory.id, String(asked.cursor));
      },
    );

    await scene(
      page,
      "While the engine runs the deploy, the button still says Deploying",
      async () => {
        push(waiting, { waiting: ["i40", "i41"], running: true });
        await expect(
          banner.getByRole("button", { name: "Deploying" }),
        ).toBeDisabled();
      },
    );

    await scene(
      page,
      "The deploy failed: the items still wait, the banner says when, and offers Retry",
      async () => {
        push(waiting, {
          waiting: ["i40", "i41"],
          running: false,
          last: { at: new Date().toISOString(), ok: false, sha: "abc1234" },
        });
        await expect(banner).toContainText("The deploy failed just now");
        await expect(
          banner.getByRole("heading", { name: "2 merged, waiting to deploy" }),
        ).toBeVisible();
        await expect(
          banner.getByRole("button", { name: "Retry" }),
        ).toBeVisible();
      },
    );

    await scene(
      page,
      "The owner presses Retry: another request goes to the engine",
      async () => {
        await banner.getByRole("button", { name: "Retry" }).click();
        await expect(
          banner.getByRole("button", { name: "Deploying" }),
        ).toBeDisabled();
        const retried = kim("factory", "wait", factory.id, "--timeout", "5000");
        expect(
          retried.events.map((event: { type: string }) => event.type),
        ).toEqual(["deploy.requested"]);
        kim("factory", "ack", factory.id, String(retried.cursor));
      },
    );

    await scene(
      page,
      "Deployed: both items are done and the banner is gone",
      async () => {
        push(
          { i40: "done", i41: "done" },
          {
            waiting: [],
            running: false,
            last: { at: new Date().toISOString(), ok: true, sha: "abc1234" },
          },
        );
        await expect(banner).toHaveCount(0);
      },
    );
  },
);
