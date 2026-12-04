import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { scene } from "./factory-scene.js";
import { KIM_HOME, kim } from "./helpers.js";

// Item i32 (issue #32): a merged item waits for the owner's Deploy. While items wait to deploy, the
// factory floor has a banner at its top, "N merged, waiting to deploy", listing them, with one
// Deploy button. Pressing it sends `deploy.requested` to the engine (`kim factory wait`). While the
// deploy runs the button is disabled and says Deploying; a failed deploy shows that it failed and
// when, with a Retry button. The engine's snapshot carries
// `deploy: { waiting: [ids], running, last: { at, ok, sha } }`.

const NOW = new Date();
const minutesAgo = (n: number) =>
  new Date(NOW.getTime() - n * 60_000).toISOString();
// The failure's time is set when the scene runs, five minutes back, so the banner can say when.
const FAILED_MINUTES = 5;

const TITLES = {
  i41: "Search the plans by their words",
  i42: "Undo a deleted comment",
} as const;
type Id = keyof typeof TITLES;

function state(
  station: (id: Id) => string,
  deploy: {
    waiting: string[];
    running: boolean;
    last: { at: string; ok: boolean; sha: string } | null;
  } | null,
) {
  return {
    stations: [
      { id: "queued", label: "Queued" },
      { id: "build", label: "Build" },
      { id: "verify", label: "Verify" },
      { id: "ci", label: "CI" },
      { id: "merge", label: "Merge" },
      { id: "deployable", label: "Deployable" },
      { id: "done", label: "Done", terminal: true },
      { id: "dropped", label: "Dropped", terminal: true },
    ],
    line: { state: "running", since: minutesAgo(60), parallel: 2 },
    items: (Object.keys(TITLES) as Id[]).map((id, n) => ({
      id,
      title: TITLES[id],
      kind: "change",
      station: station(id),
      updatedAt: minutesAgo(10 - n),
      startedAt: minutesAgo(120),
      pr: { number: 41 + n, url: null, state: "merged" },
      history: [
        {
          at: minutesAgo(10 - n),
          type: "merged",
          title: "Merged",
          station: station(id),
        },
      ],
    })),
    ...(deploy ? { deploy } : {}),
  };
}

const SHA = "a41a41a41a41a41a41a41a41a41a41a41a41a41a";
let factory = "";
let push = 0;

function pushState(value: object) {
  const file = join(KIM_HOME, "work", `i32-state-${++push}.json`);
  writeFileSync(file, JSON.stringify(value, null, 2));
  kim("factory", "push", factory, "--file", file);
}

// The events the engine would get, not acknowledged, so each look sees them all.
const deployRequests = (): number =>
  (
    kim("factory", "wait", factory, "--timeout", "2000").events as Array<{
      type: string;
    }>
  ).filter((e) => e.type === "deploy.requested").length;

// The banner: the innermost part of the page that says what waits and holds its button.
const banner = (page: Page) =>
  page
    .locator("section, aside, header, div, [role=region], [role=status]")
    .filter({ hasText: /waiting to deploy/i })
    .filter({
      has: page.getByRole("button", { name: /^(Deploy|Deploying|Retry)/ }),
    })
    .last();

test.beforeAll(() => {
  factory = kim("factory", "create", "--project", "E2E deploys").id as string;
});

test("the owner deploys what merged", { tag: "@phone" }, async ({ page }) => {
  const floor = `/f/${factory}`;

  await scene(
    page,
    "Given nothing waits to deploy, when the owner opens the floor, then there is no deploy banner",
    async () => {
      pushState(
        state(() => "done", { waiting: [], running: false, last: null }),
      );
      await page.goto(floor);
      await expect(
        page.getByRole("heading", { name: "Factory", level: 1 }),
      ).toBeVisible();
      await expect(page.getByText(/waiting to deploy/i)).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Deploy", exact: true }),
      ).toHaveCount(0);
    },
  );

  await scene(
    page,
    "Given two merged items wait, when the owner opens the floor, then the banner says 2 merged, waiting to deploy, lists them, and has one Deploy button",
    async () => {
      pushState(
        state(() => "deployable", {
          waiting: ["i41", "i42"],
          running: false,
          last: null,
        }),
      );
      await page.goto(floor);
      const top = banner(page);
      await expect(top).toBeVisible();
      await expect(top).toContainText(/2 merged, waiting to deploy/i);
      await expect(top).toContainText(TITLES.i41);
      await expect(top).toContainText(TITLES.i42);
      await expect(
        page.getByRole("button", { name: "Deploy", exact: true }),
      ).toHaveCount(1);
      // At the top of the floor: above the stations.
      const bannerBox = await top.boundingBox();
      const station = await page
        .getByRole("region", { name: "Deployable" })
        .boundingBox();
      if (bannerBox && station) expect(bannerBox.y).toBeLessThan(station.y);
    },
  );

  await scene(
    page,
    "When the owner presses Deploy, then the engine is asked to deploy",
    async () => {
      // The factory is the project's, made once: count from what is already queued.
      const before = deployRequests();
      await banner(page)
        .getByRole("button", { name: "Deploy", exact: true })
        .click();
      await expect.poll(deployRequests, { timeout: 20_000 }).toBe(before + 1);
    },
  );

  await scene(
    page,
    "Given the deploy is running, when the owner looks, then the button says Deploying and can't be pressed",
    async () => {
      pushState(
        state(() => "deployable", {
          waiting: ["i41", "i42"],
          running: true,
          last: null,
        }),
      );
      await page.reload();
      const button = banner(page).getByRole("button", { name: /Deploying/ });
      await expect(button).toBeVisible();
      await expect(button).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Deploy", exact: true }),
      ).toHaveCount(0);
    },
  );

  await scene(
    page,
    "Given the deploy failed, when the owner looks, then the banner says it failed and when, with a Retry button that asks again",
    async () => {
      const failedAt = new Date(
        Date.now() - FAILED_MINUTES * 60_000,
      ).toISOString();
      pushState(
        state(() => "deployable", {
          waiting: ["i41", "i42"],
          running: false,
          last: { at: failedAt, ok: false, sha: SHA },
        }),
      );
      await page.reload();
      const top = banner(page);
      await expect(top).toContainText(/failed/i);
      // "And when": the agreed examples say only that the banner shows when it failed, not in what
      // markup. Either the time as the owner reads it (5 or 6 min ago, allowing the minute to turn
      // during the scene) or a <time> carrying the failure's time will do.
      await expect
        .poll(async () => {
          if ((await top.locator(`time[datetime="${failedAt}"]`).count()) > 0)
            return true;
          const text = (await top.textContent()) ?? "";
          return /\b[56] min(ute)?s? ago\b/i.test(text);
        })
        .toBe(true);
      await expect(top).toContainText(TITLES.i41);
      const before = deployRequests();
      const retry = top.getByRole("button", { name: /^Retry/ });
      await expect(retry).toBeEnabled();
      await retry.click();
      await expect.poll(deployRequests, { timeout: 20_000 }).toBe(before + 1);
    },
  );

  await scene(
    page,
    "Given the deploy worked and nothing waits, when the owner looks, then the banner is gone",
    async () => {
      pushState(
        state(() => "done", {
          waiting: [],
          running: false,
          last: { at: minutesAgo(0), ok: true, sha: SHA },
        }),
      );
      await page.reload();
      await expect(
        page.getByRole("heading", { name: "Factory", level: 1 }),
      ).toBeVisible();
      await expect(page.getByText(/waiting to deploy/i)).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: /^(Deploy|Deploying|Retry)/ }),
      ).toHaveCount(0);
    },
  );
});
