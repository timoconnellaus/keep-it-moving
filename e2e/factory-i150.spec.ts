import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { scene } from "./factory-scene.js";
import { factoryPath, kim, STATE } from "./helpers.js";

// Item i150 (issue #150): an issue project's backlog in kim. kim's factory runs from GitHub
// issues, not stages: its floor links to a Backlog page ("Backlog · 32") that lists every open
// factory issue the feed could add, in feed order, grouped as the feed groups them, each row
// linking to its issue and saying what it waits on. A factory of its own, pushed through the
// real CLI as the engine sends it; the example factory (a stages project) keeps Stage order.

const REPO = "me/kim-backlog";
const issueUrl = (n: number) => `https://github.com/${REPO}/issues/${n}`;

interface Entry {
  issue: number;
  title: string;
  kind: "bug" | "factory" | "change";
  screens: boolean;
  mockupAgreed: boolean;
  waits: string | null;
  url: string;
}

const entry = (
  issue: number,
  title: string,
  kind: Entry["kind"],
  rest: Partial<Entry> = {},
): Entry => ({
  issue,
  title,
  kind,
  screens: false,
  mockupAgreed: false,
  waits: null,
  url: issueUrl(issue),
  ...rest,
});

const LONG_TITLE =
  "Factory: a retro's fix that names a slot pool the machine no longer has is refused with the pools it does have, so the owner never applies a fix that changes nothing";
const NEEDS_MOCKUP =
  "Invoices list the client's past payments on a page of their own";
const WAITS = "waits on 89.5";

// kim's backlog as the engine sends it: 20 factory fixes, then 12 changes (feed order).
const FIXES = Array.from({ length: 20 }, (_, k) =>
  entry(
    200 - k,
    k === 3 ? LONG_TITLE : `Factory fix number ${200 - k}`,
    "factory",
  ),
);
const CHANGES = Array.from({ length: 12 }, (_, k) =>
  entry(
    120 - k,
    k === 0 ? NEEDS_MOCKUP : `Change number ${120 - k}`,
    "change",
    k === 0
      ? { screens: true, mockupAgreed: false }
      : k === 5
        ? { waits: WAITS }
        : {},
  ),
);
const BACKLOG = [...FIXES, ...CHANGES];

const STATIONS = ["queued", "contract", "build", "verify", "done"].map(
  (id) => ({
    id,
    label: id[0]!.toUpperCase() + id.slice(1),
    terminal: id === "done",
  }),
);

/** A factory of its own with no stages and this backlog, pushed as the engine pushes. */
function issueFactory(name: string, backlog: Entry[]) {
  const factory = kim("factory", "create", "--project", name);
  const dir = join(STATE, `i150-${factory.id}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "state.json");
  writeFileSync(
    file,
    JSON.stringify({
      stations: STATIONS,
      line: {
        state: "running",
        since: new Date(Date.now() - 3_600_000).toISOString(),
        parallel: 2,
        working: 0,
      },
      items: [],
      stages: [],
      backlog,
    }),
  );
  kim("factory", "push", factory.id, "--file", file);
  return new URL(factory.url as string).pathname;
}

/** The backlog's rows, in the page's order: each a link to its GitHub issue. */
const rows = (page: Page) =>
  page.locator(`a[href^="https://github.com/${REPO}/issues/"]`);

test("an issue project's backlog", { tag: "@phone" }, async ({ page }) => {
  const floor = issueFactory("E2E Backlog", BACKLOG);

  await scene(
    page,
    "kim's floor, with 32 in the backlog and none queued, links to its Backlog",
    async () => {
      await page.goto(floor);
      await expect(
        page.getByRole("heading", { name: "Factory", level: 1 }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Backlog · 32", exact: true }),
      ).toBeVisible();
    },
  );

  await scene(
    page,
    "The Backlog lists the 32 in the feed's order, grouped as the feed groups them, each linking to its issue",
    async () => {
      await page
        .getByRole("link", { name: "Backlog · 32", exact: true })
        .click();
      await expect(page).toHaveURL(`${floor}/backlog`);
      await expect(
        page.getByRole("heading", { name: "Backlog", level: 1 }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: /^Factory fixes/ }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: /^Changes/ }),
      ).toBeVisible();
      await expect(rows(page)).toHaveCount(32);
      const hrefs = await rows(page).evaluateAll((links) =>
        links.map((a) => a.getAttribute("href")),
      );
      expect(hrefs).toEqual(BACKLOG.map((x) => issueUrl(x.issue)));
      await expect(rows(page).first()).toContainText("Factory fix number 200");
      // Every factory fix comes before every change.
      const fixes = page.getByRole("heading", { name: /^Factory fixes/ });
      const changes = page.getByRole("heading", { name: /^Changes/ });
      const [fy, cy] = await Promise.all([
        fixes.evaluate((el) => el.getBoundingClientRect().top),
        changes.evaluate((el) => el.getBoundingClientRect().top),
      ]);
      expect(fy).toBeLessThan(cy);
      await expect(
        page.getByText("No stages are waiting to be worked"),
      ).toHaveCount(0);
    },
  );

  await scene(
    page,
    "A row says what it waits on, and a screen issue without an agreed mockup says it needs one",
    async () => {
      // Each row carries its issue's number (data-issue) and links to the issue.
      const waiting = page.locator('[data-issue="115"]');
      await expect(waiting.locator(`a[href="${issueUrl(115)}"]`)).toBeVisible();
      await expect(waiting).toContainText(/waits on 89\.5/i);
      const mockup = page.locator('[data-issue="120"]');
      await expect(mockup).toContainText(NEEDS_MOCKUP);
      await expect(mockup).toContainText(/needs a mockup/i);
    },
  );

  await scene(
    page,
    "On a 390-wide screen the Backlog doesn't scroll sideways and a long title wraps within its row",
    async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${floor}/backlog`);
      await expect(rows(page)).toHaveCount(32);
      const sideways = await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
      );
      expect(sideways).toBe(false);
      const long = page.locator(`a[href="${issueUrl(197)}"]`);
      await long.scrollIntoViewIfNeeded();
      await expect(long).toContainText(LONG_TITLE);
      const fits = await long.evaluate((el) => {
        const width = document.documentElement.clientWidth;
        const range = document.createRange();
        range.selectNodeContents(el);
        const rects = [...range.getClientRects()];
        const cut = [el, ...el.querySelectorAll("*")].some(
          (x) =>
            x.scrollWidth > x.clientWidth + 1 &&
            getComputedStyle(x).overflowX !== "visible",
        );
        return {
          right: Math.max(
            el.getBoundingClientRect().right,
            ...rects.map((r) => r.right),
          ),
          width,
          cut,
          lines: new Set(rects.map((r) => Math.round(r.top))).size,
        };
      });
      expect(fits.right).toBeLessThanOrEqual(fits.width);
      // Not cut short (no ellipsis, nothing hidden), and it wraps: more than one line.
      expect(fits.cut).toBe(false);
      expect(fits.lines).toBeGreaterThan(1);
    },
  );

  await scene(
    page,
    "With an empty backlog the floor's link reads Backlog · 0 and the page says nothing is waiting",
    async () => {
      const empty = issueFactory("E2E Empty backlog", []);
      await page.goto(empty);
      const link = page.getByRole("link", { name: "Backlog · 0", exact: true });
      await expect(link).toBeVisible();
      await link.click();
      await expect(page).toHaveURL(`${empty}/backlog`);
      await expect(
        page.getByText("Nothing is waiting to be added"),
      ).toBeVisible();
      await expect(rows(page)).toHaveCount(0);
      await expect(
        page.getByText("No stages are waiting to be worked"),
      ).toHaveCount(0);
    },
  );

  await scene(
    page,
    "A stages project's floor still opens Stage order as it does today",
    async () => {
      await page.goto(factoryPath(""));
      await page
        .getByRole("region", { name: "Stage order" })
        .getByRole("link", { name: "Change the order" })
        .click();
      await expect(page).toHaveURL(factoryPath("/stages"));
      await expect(
        page.getByRole("heading", { name: "Stage order", level: 1 }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Stage 91: Trades setup", exact: true }),
      ).toBeVisible();
    },
  );
});
