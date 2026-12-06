import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// Factory item i174: the project's floor shows each of its factories (the snapshot's
// `factories[]`) as its own region, named by the factory's name, with its stations, the items at
// them, its number at a time (a control of its own) and how many are working. What waits for the
// owner comes first, across factories, naming the item's factory. A project with one factory
// looks as it does today. One factory of kim's for the whole file, kept across runs and retries
// (the hub hands back a project's existing factory), so the suite's shared workspace stays within
// its cap; each run first puts back what an earlier run left (the owner's number for fast, the
// engine's unread events). The example factory stays as it is.

const LABELS: Record<string, string> = {
  queued: "Queued",
  contract: "Contract",
  mockup: "Mockup",
  build: "Build",
  verify: "Verify",
  design: "Design",
  walkthrough: "Walkthrough",
  ci: "CI",
  merge: "Merge",
  deployable: "Deployable",
  done: "Done",
};
const STATIONS = Object.keys(LABELS).map((id) => ({
  id,
  label: LABELS[id]!,
  terminal: id === "deployable" || id === "done",
}));
const MAIN_STATIONS = [
  "contract",
  "mockup",
  "build",
  "verify",
  "design",
  "walkthrough",
  "ci",
  "merge",
  "deployable",
];
const FAST_STATIONS = ["contract", "build", "verify", "ci", "merge"];

// Made-up names and titles, so a check that one is absent from a region looks only for a marker.
const MAIN = "Mainline Qx";
const FAST = "Fasttrack Qz";
const LONE = "Loneline Qy";
const MAIN_ITEM = "Mainitem marker at verify";
const FAST_ITEM = "Fastitem marker at build";
const FAST_WAITING = "Fastwait marker needs the owner";
const LONE_ITEM = "Loneitem marker at build";

interface Factory {
  id: string;
  name: string;
  stations: string[];
  parallel: number;
  working: number;
}
interface Item {
  id: string;
  title: string;
  station: string;
  factory: string;
  waiting?: object;
}

function project() {
  const factory = kim("factory", "create", "--project", "E2E i174");
  const dir = join(
    STATE,
    `i174-${test.info().project.name}-${test.info().retry}-${Date.now()}`,
  );
  mkdirSync(dir, { recursive: true });
  let n = 0;
  // Pushes the engine's snapshot: the project's factories and its items.
  const push = (
    factories: Factory[],
    items: Item[],
    since = new Date(Date.now() - 3_600_000).toISOString(),
  ) => {
    const file = join(dir, `state-${++n}.json`);
    const main = factories.find((f) => f.id === "main") ?? factories[0]!;
    writeFileSync(
      file,
      JSON.stringify({
        stations: STATIONS,
        factories,
        line: {
          state: "running",
          since: "2026-12-01T09:00:00.000Z",
          parallel: main.parallel,
          parallelSince: since,
          working: factories.reduce((sum, f) => sum + f.working, 0),
        },
        items: items.map((item) => ({
          kind: "change",
          activity: "Working",
          updatedAt: since,
          ...item,
        })),
      }),
    );
    kim("factory", "push", factory.id, "--file", file);
  };
  // The events the engine would get; each look acknowledges what it saw.
  let cursor: number | null = null;
  const sent = (): unknown[] => {
    const batch = kim(
      "factory",
      "wait",
      factory.id,
      "--timeout",
      "1500",
      ...(cursor != null ? ["--ack", String(cursor)] : []),
    );
    cursor = batch.cursor ?? cursor;
    return (batch.events as Array<{ type: string; payload: unknown }>)
      .filter((e) => e.type === "parallel.changed")
      .map((e) => e.payload);
  };
  const path = new URL(factory.url as string).pathname;
  // What an earlier run left: the owner's number for fast (back to the snapshot's 2, so nothing is
  // pending) and the events the engine hasn't read (read and acknowledged here).
  const reset = async (page: Page) => {
    const res = await page.request.post(
      `/api/browser/factories/${factory.id}/parallel`,
      { data: { to: 2, factory: "fast" } },
    );
    expect(res.ok()).toBe(true);
    sent();
    sent();
  };
  return { push, sent, reset, path };
}

const region = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });
const stationsIn = (scope: Locator) =>
  scope.getByRole("navigation", { name: "Items at each station" });

// The station links of a factory's line, as their labels.
async function stationLabels(scope: Locator): Promise<string[]> {
  const texts = await stationsIn(scope).getByRole("link").allTextContents();
  const labels = Object.values(LABELS);
  return texts.map(
    (text) =>
      labels
        .filter((label) => text.includes(label))
        .sort((a, b) => b.length - a.length)[0] ?? text,
  );
}

async function expectNoSideways(page: Page, scope: Locator) {
  const width = page.viewportSize()!.width;
  const box = (await scope.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
  const sideways = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(sideways).toBeLessThanOrEqual(0);
}

test(
  "the floor shows each of the project's factories",
  { tag: "@phone" },
  async ({ page }) => {
    const p = project();
    const factories = (fastParallel = 2, mainParallel = 4): Factory[] => [
      {
        id: "main",
        name: MAIN,
        stations: MAIN_STATIONS,
        parallel: mainParallel,
        working: 1,
      },
      {
        id: "fast",
        name: FAST,
        stations: FAST_STATIONS,
        parallel: fastParallel,
        working: 2,
      },
    ];
    const items: Item[] = [
      { id: "i1", title: MAIN_ITEM, station: "verify", factory: "main" },
      { id: "i2", title: FAST_ITEM, station: "build", factory: "fast" },
      {
        id: "i3",
        title: FAST_WAITING,
        station: "verify",
        factory: "fast",
        waiting: {
          reason: "Choose how the button reads",
          since: new Date(Date.now() - 600_000).toISOString(),
          gate: null,
          class: "product",
        },
      },
    ];
    const main = region(page, MAIN);
    const fast = region(page, FAST);

    await scene(
      page,
      "Example 1: a project with factories main and fast: the floor shows both, each with its own stations, the items at them, its number at a time and how many are working",
      async () => {
        p.push(factories(), items);
        await p.reset(page);
        await page.goto(p.path);
        await expect(main).toBeVisible();
        await expect(fast).toBeVisible();
        await expect(
          main.getByRole("heading", { name: MAIN, exact: true }),
        ).toBeVisible();
        await expect(
          fast.getByRole("heading", { name: FAST, exact: true }),
        ).toBeVisible();
        await expect(main).toContainText("4 at a time");
        await expect(main).toContainText("1 working");
        await expect(fast).toContainText("2 at a time");
        await expect(fast).toContainText("2 working");
        await expect(main.getByLabel("At a time")).toHaveValue("4");
        await expect(fast.getByLabel("At a time")).toHaveValue("2");
        // Each factory's items are in its own region, not the other's.
        await expect(main).toContainText(MAIN_ITEM);
        await expect(fast).toContainText(FAST_ITEM);
        await expect(main).not.toContainText(FAST_ITEM);
        await expect(fast).not.toContainText(MAIN_ITEM);
      },
    );

    await scene(
      page,
      "Example 5: fast has no design or walkthrough station: its line has no column for them, while main's has",
      async () => {
        const fastLine = await stationLabels(fast);
        for (const id of FAST_STATIONS) expect(fastLine).toContain(LABELS[id]);
        expect(fastLine).not.toContain("Design");
        expect(fastLine).not.toContain("Walkthrough");
        expect(fastLine).not.toContain("Mockup");
        const mainLine = await stationLabels(main);
        expect(mainLine).toContain("Design");
        expect(mainLine).toContain("Walkthrough");
        expect(mainLine).toContain("Verify");
      },
    );

    await scene(
      page,
      "Example 3: an item in fast waits for the owner: it is in the waiting-for-you area at the top, naming fast",
      async () => {
        const waiting = page.getByRole("region", { name: "Waiting for you" });
        await expect(waiting).toBeVisible();
        await expect(waiting).toContainText(FAST_WAITING);
        await expect(waiting).toContainText(FAST);
        const top = (await waiting.boundingBox())!.y;
        expect(top).toBeLessThan((await main.boundingBox())!.y);
        expect(top).toBeLessThan((await fast.boundingBox())!.y);
      },
    );

    await scene(
      page,
      "Example 6: on a 390px phone each factory is readable without scrolling sideways",
      async () => {
        if (test.info().project.name !== "phone") return;
        await expectNoSideways(page, main);
        await expectNoSideways(page, fast);
        // Its own number field is within the screen's width (scrolling down to it is fine).
        const width = page.viewportSize()!.width;
        const field = (await fast.getByLabel("At a time").boundingBox())!;
        expect(field.x).toBeGreaterThanOrEqual(0);
        expect(field.x + field.width).toBeLessThanOrEqual(width + 0.5);
      },
    );

    await scene(
      page,
      "Example 4: fast runs 2 at a time; the owner changes it to 3: only fast's number changes, and the engine is sent { to: 3, factory: fast }",
      async () => {
        const field = fast.getByLabel("At a time");
        await field.fill("3");
        await field.press("Enter");
        await expect(fast).toContainText("2 → 3, waiting for the factory");
        expect(p.sent()).toEqual([{ to: 3, factory: "fast" }]);
        await expect(main.getByLabel("At a time")).toHaveValue("4");
        await expect(main).toContainText("4 at a time");
        await expect(main).not.toContainText("waiting for the factory");
        // What kim keeps is fast's: after a reload main still shows its own number, not pending.
        await page.reload();
        await expect(fast).toContainText("2 → 3, waiting for the factory");
        await expect(main).toContainText("4 at a time");
        await expect(main).not.toContainText("waiting for the factory");
        await expect(main.getByLabel("At a time")).toHaveValue("4");
      },
    );

    await scene(
      page,
      "Example 4: the engine's next snapshot carries fast at 3: fast shows 3 at a time, no longer pending, and main is as it was",
      async () => {
        p.push(factories(3, 4), items, new Date().toISOString());
        await expect(fast).toContainText("3 at a time");
        await expect(fast).not.toContainText("waiting for the factory");
        await expect(fast.getByLabel("At a time")).toHaveValue("3");
        await expect(main).toContainText("4 at a time");
        await expect(main.getByLabel("At a time")).toHaveValue("4");
      },
    );

    await scene(
      page,
      "Example 2: a project with one factory: the floor looks as it does today, with no factory heading",
      async () => {
        // The same factory of kim's, its engine now sending one factory.
        p.push(
          [
            {
              id: "main",
              name: LONE,
              stations: MAIN_STATIONS,
              parallel: 3,
              working: 1,
            },
          ],
          [{ id: "i9", title: LONE_ITEM, station: "build", factory: "main" }],
        );
        await page.goto(p.path);
        const line = page.getByRole("region", { name: "The line" });
        await expect(line).toContainText("3 at a time");
        await expect(line.getByLabel("At a time")).toHaveValue("3");
        await expect(
          page.getByRole("navigation", { name: "Items at each station" }),
        ).toHaveCount(1);
        await expect(page.getByText(LONE_ITEM)).toBeVisible();
        // No heading or region for the one factory: its made-up name is nowhere on the floor.
        await expect(
          page.getByRole("heading", { name: LONE, exact: true }),
        ).toHaveCount(0);
        await expect(region(page, LONE)).toHaveCount(0);
        await expect(page.getByText(LONE)).toHaveCount(0);
        if (test.info().project.name === "phone")
          await expectNoSideways(page, line);
      },
    );
  },
);
