import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// Issue #150: a project that runs from GitHub issues has a Backlog, Stage order's read-only twin:
// the open factory issues not yet items, in the order the feed adds them, grouped as it groups
// them, each row linking to its issue. The floor links it as "Backlog · n". A factory of its own,
// so the example factory the other journeys use stays as it is.
const REPO = "https://github.com/example/shop/issues";
const LONG =
  "The relay tests' fake Claude writes each line of a turn separately, so a test that waits on the wrong line of the turn fails every single time it runs on a slow machine";

type Entry = {
  issue: number;
  title: string;
  kind: "bug" | "factory" | "change";
  screens?: boolean;
  mockupAgreed?: boolean;
  waits?: string | null;
};
const entry = (e: Entry) => ({
  screens: false,
  mockupAgreed: false,
  waits: null,
  ...e,
  url: `${REPO}/${e.issue}`,
});

const MANY: Entry[] = [
  { issue: 61, title: LONG, kind: "bug" },
  {
    issue: 146,
    title: "The session page measures both parts in one read",
    kind: "bug",
  },
  {
    issue: 70,
    title: "An issue that needs another waits for it to merge",
    kind: "factory",
  },
  {
    issue: 71,
    title: "An issue that needs another open issue waits for it to close",
    kind: "factory",
    waits: "waits on #70",
  },
  {
    issue: 65,
    title: "An item's page says how the build differs from its brief",
    kind: "change",
    screens: true,
  },
  {
    issue: 64,
    title: "A decision is answered in its Waiting-for-you box",
    kind: "change",
    screens: true,
    mockupAgreed: true,
  },
];

function factoryOf(page: Page) {
  const factory = kim("factory", "create", "--project", "E2E Backlog");
  const dir = join(STATE, "backlog");
  mkdirSync(dir, { recursive: true });
  const now = new Date().toISOString();
  const push = (backlog: Entry[]) => {
    const file = join(dir, "state.json");
    writeFileSync(
      file,
      JSON.stringify({
        stations: ["queued", "build", "done", "dropped"].map((id) => ({
          id,
          label: id[0]!.toUpperCase() + id.slice(1),
          terminal: id === "done" || id === "dropped",
        })),
        line: { state: "running", since: now, parallel: 2, working: 0 },
        items: [],
        stages: [],
        backlog: backlog.map(entry),
      }),
    );
    kim("factory", "push", factory.id, "--file", file);
  };
  const path = new URL(factory.url as string).pathname;
  const open = async (to: string) => {
    await page.goto(to);
  };
  return {
    push,
    floor: () => open(path),
    backlog: () => open(`${path}/backlog`),
    path,
  };
}

const rows = (page: Page) => page.locator("[data-issue]");

test(
  "the backlog of a project that runs from issues",
  { tag: "@phone" },
  async ({ page }) => {
    const f = factoryOf(page);

    await scene(
      page,
      "The floor links the backlog with its count: Backlog · 6",
      async () => {
        f.push(MANY);
        await f.floor();
        const link = page.getByRole("link", {
          name: "Backlog · 6",
          exact: true,
        });
        await expect(link).toBeVisible();
        await expect(link).toHaveAttribute("href", `${f.path}/backlog`);
      },
    );

    await scene(
      page,
      "The backlog lists the issues in the feed's order, grouped as the feed groups them, each linking to its issue",
      async () => {
        await page
          .getByRole("link", { name: "Backlog · 6", exact: true })
          .click();
        await expect(
          page.getByRole("heading", { level: 1, name: "Backlog" }),
        ).toBeVisible();
        await expect(page.getByRole("heading", { level: 2 })).toHaveText([
          /^Bugs/,
          /^Factory fixes/,
          /^Changes/,
        ]);
        await expect(rows(page)).toHaveCount(MANY.length);
        for (const [at, e] of MANY.entries()) {
          const row = rows(page).nth(at);
          await expect(row).toHaveAttribute("data-issue", String(e.issue));
          const links = row.getByRole("link");
          await expect(links).toHaveCount(1);
          await expect(links).toHaveAttribute("href", `${REPO}/${e.issue}`);
          await expect(links).toContainText(e.title);
        }
        await expect(page.locator(`[data-issue="71"]`)).toContainText(
          /waits on #70/i,
        );
        await expect(page.locator(`[data-issue="65"]`)).toContainText(
          "Needs a mockup",
        );
        await expect(page.locator(`[data-issue="64"]`)).not.toContainText(
          "Needs a mockup",
        );
        await expect(
          page.getByText("No stages are waiting to be worked"),
        ).toHaveCount(0);
        // A long title wraps inside its row, and nothing scrolls sideways.
        const sideways = await page.evaluate(
          () =>
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
        );
        expect(sideways).toBe(false);
        const title = page.locator(`[data-issue="61"] a`);
        const [titleBox, rowBox] = await Promise.all([
          title.boundingBox(),
          page.locator(`[data-issue="61"]`).boundingBox(),
        ]);
        expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(
          rowBox!.x + rowBox!.width + 0.5,
        );
      },
    );

    await scene(page, "One issue: only its group is drawn", async () => {
      f.push([MANY[4]!]);
      await f.backlog();
      await expect(rows(page)).toHaveCount(1);
      await expect(page.getByRole("heading", { level: 2 })).toHaveText([
        /^Changes/,
      ]);
    });

    await scene(
      page,
      "Nothing waits: the backlog says so, and the floor reads Backlog · 0",
      async () => {
        f.push([]);
        await f.backlog();
        await expect(
          page.getByText("Nothing is waiting to be added", { exact: false }),
        ).toBeVisible();
        await expect(
          page.getByText("No stages are waiting to be worked"),
        ).toHaveCount(0);
        await f.floor();
        await expect(
          page.getByRole("link", { name: "Backlog · 0", exact: true }),
        ).toBeVisible();
      },
    );
  },
);
