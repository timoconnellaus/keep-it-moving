import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// A held card's chip in a narrow column (issue #281): on the board, a "Waiting on …" chip that
// fits beside the card's kind and id stays on their line; one that doesn't takes a line of its own
// under them, wraps its words and stays inside the card, never past it into the next column. On a
// phone (the list) each chip stays inside its row. Two factories of their own per run: one with
// few stations (wide columns), one with many (narrow ones).

const since = "2026-12-03T03:10:00Z";
const STATIONS = [
  "queued",
  "contract",
  "mockup",
  "build",
  "verify",
  "design",
  "walkthrough",
  "ci",
  "merge",
];

function hold(cls: "factory" | "spec") {
  return {
    reason: "the e2e browser can't start in the sandbox",
    since,
    gate: null,
    class: cls,
    repeat: false,
    prevent: null,
    issues: cls === "factory" ? [58] : [],
    behind: [],
  };
}

function item(
  id: string,
  title: string,
  station: string,
  held?: "factory" | "spec",
) {
  return {
    id,
    title,
    kind: "change",
    station,
    activity: held
      ? `${held === "factory" ? "With the coordinator (a factory fix)" : "Waiting on the coordinator"}: the e2e browser can't start`
      : "Working",
    updatedAt: since,
    ...(held ? { waiting: hold(held) } : {}),
  };
}

function push(
  name: string,
  stations: string[],
  items: ReturnType<typeof item>[],
) {
  const run = `${test.info().project.name}-${test.info().retry}-${Date.now()}`;
  const factory = kim("factory", "create", "--project", `E2E ${name} ${run}`);
  const dir = join(STATE, `held-chip-${name}-${run}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "state.json");
  writeFileSync(
    file,
    JSON.stringify({
      stations: stations.map((id) => ({
        id,
        label: id === "ci" ? "CI" : id[0]!.toUpperCase() + id.slice(1),
        terminal: false,
      })),
      line: { state: "running", since: "2026-12-01T09:00:00.000Z" },
      items,
    }),
  );
  kim("factory", "push", factory.id, "--file", file);
  return new URL(factory.url as string).pathname;
}

// Where a card's top row and its parts are drawn, and whether the chip's words are cut.
async function measure(card: Locator) {
  await card.page().evaluate(() => document.fonts.ready);
  return card.evaluate((el) => {
    const box = (sel: string) => {
      const found = el.querySelector(sel);
      if (!found) return null;
      const r = found.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    };
    const r = el.getBoundingClientRect();
    const chip = el.querySelector<HTMLElement>(".item-card-top .state-badge");
    const top = el.querySelector(".item-card-top")!;
    return {
      card: { left: r.left, right: r.right },
      top: top.getBoundingClientRect().height,
      parts: [...top.children]
        .filter((child) => !child.classList.contains("spacer"))
        .map((child) => {
          const c = child.getBoundingClientRect();
          return { left: c.left, right: c.right };
        }),
      kind: box(".item-card-top .tag.kind")!,
      id: box(".item-card-top .item-id")!,
      link: box(".item-card-top .full-link")!,
      chip: box(".item-card-top .state-badge"),
      chipText: chip?.textContent ?? null,
      chipCut: chip
        ? chip.scrollWidth > chip.clientWidth ||
          getComputedStyle(chip).textOverflow === "ellipsis"
        : false,
    };
  });
}

type Measure = Awaited<ReturnType<typeof measure>>;
const middle = (b: { top: number; bottom: number }) => (b.top + b.bottom) / 2;

function expectInside(m: Measure) {
  for (const part of m.parts) {
    expect(part.left).toBeGreaterThanOrEqual(m.card.left - 0.5);
    expect(part.right).toBeLessThanOrEqual(m.card.right + 0.5);
  }
}

function expectOwnLine(m: Measure, text: string) {
  expect(m.chipText).toBe(text);
  expect(m.chip!.top).toBeGreaterThanOrEqual(m.kind.bottom - 0.5);
  expect(m.chipCut).toBe(false);
  expectInside(m);
}

async function chooseBoard(page: Page) {
  await page.evaluate(() => localStorage.setItem("kim:factory:floor", "board"));
}

test(
  "a held card's waiting chip stays inside its card in a narrow column",
  { tag: "@phone" },
  async ({ page }) => {
    const phone = test.info().project.name === "phone";
    // Few stations: each column is as wide as it gets (340 at 1280).
    const wide = push(
      "held-wide",
      ["queued", "build", "mockup", "verify"],
      [
        item("i1", "Quote templates", "queued"),
        item("i280", "Invoice reminders", "build", "factory"),
        item("i281", "Job card photos", "build", "spec"),
        item("i282", "Customer notes", "verify"),
      ],
    );
    // Many stations: each column is at its narrowest, about 196 wide.
    const narrow = push("held-narrow", STATIONS, [
      ...STATIONS.filter((s) => s !== "mockup").map((station, n) =>
        item(`i${n + 10}`, `Working item ${n + 1}`, station),
      ),
      item("i290", "Supplier invoices", "contract", "factory"),
      item("i291", "Staff rosters", "contract", "spec"),
    ]);
    const card = (title: string) =>
      page.locator("article.item-card").filter({ hasText: title });
    const open = async (floor: string, title: string) => {
      await page.goto(floor);
      if (phone) {
        await expect(page.getByText(title)).toBeVisible();
        return;
      }
      await chooseBoard(page);
      await page.goto(floor);
      await expect(card(title)).toBeVisible();
    };

    if (!phone) {
      await scene(
        page,
        "Example 1: a factory-fix chip too long for the kind and id's line goes under them, inside the card",
        async () => {
          await open(wide, "Invoice reminders");
          // At 35 characters (issue #303) the factory chip no longer fits beside the kind and id,
          // even in the widest column: it takes its own line inside the card, words whole.
          expectOwnLine(
            await measure(card("Invoice reminders")),
            "With the coordinator: a factory fix",
          );
        },
      );

      await scene(
        page,
        "Example 2: a coordinator chip goes on its own line under the kind and id, inside the card",
        async () => {
          const m = await measure(card("Job card photos"));
          expectOwnLine(m, "Waiting on the coordinator");
        },
      );

      await scene(
        page,
        "Example 4: in a narrow column, either chip has its own line, its words whole",
        async () => {
          await open(narrow, "Staff rosters");
          expectOwnLine(
            await measure(card("Staff rosters")),
            "Waiting on the coordinator",
          );
          expectOwnLine(
            await measure(card("Supplier invoices")),
            "With the coordinator: a factory fix",
          );
        },
      );

      await scene(
        page,
        "Example 3: at 1280 and 834 wide every card's top row stays inside it, before the folded rail",
        async () => {
          const rail = page.getByRole("region", {
            name: "Mockup: no items",
            exact: true,
          });
          // The rail's button is named from what it shows ("0 Mockup"), then in words.
          const fold = rail.getByRole("button");
          await expect(fold).toHaveText(/^0\s*Mockup$/);
          await expect(fold).toHaveAccessibleName("0 Mockup: no items. Expand");
          for (const width of [1280, 834]) {
            await page.setViewportSize({ width, height: 900 });
            for (const floor of [narrow, wide]) {
              await page.goto(floor);
              await expect(rail).toBeVisible();
              const railLeft = (await rail.boundingBox())!.x;
              const held = page
                .locator("article.item-card")
                .filter({ has: page.locator(".state-badge") });
              await expect(held).toHaveCount(2);
              for (const one of await held.all()) {
                const m = await measure(one);
                expectInside(m);
                expect(m.chipCut).toBe(false);
              }
              // The chips beside the rail end before it.
              const beside =
                floor === narrow ? "Staff rosters" : "Job card photos";
              const m = await measure(card(beside));
              expect(m.chip!.right).toBeLessThan(railLeft);
              expect(m.card.right).toBeLessThan(railLeft);
            }
          }
          await page.setViewportSize({ width: 1280, height: 720 });
          await page.goto(narrow);
          await expect(card("Staff rosters")).toBeVisible();
        },
      );

      await scene(
        page,
        "Example 5: a card with no chip keeps its kind, id and link on one line",
        async () => {
          const m = await measure(card("Working item 2"));
          expect(m.chip).toBeNull();
          expect(m.top).toBeLessThan(30);
          expect(Math.abs(middle(m.link) - middle(m.kind))).toBeLessThan(4);
          expect(Math.abs(middle(m.id) - middle(m.kind))).toBeLessThan(4);
          expectInside(m);
        },
      );
    } else {
      await scene(
        page,
        "Example 3: on a phone each held chip stays inside its row, and nothing scrolls sideways",
        async () => {
          await open(narrow, "Staff rosters");
          const rows = page
            .locator(".floor-row")
            .filter({ has: page.locator(".state-badge") });
          await expect(rows).toHaveCount(2);
          for (const row of await rows.all()) {
            const fit = await row.evaluate((el) => {
              const r = el.getBoundingClientRect();
              const chip = el.querySelector<HTMLElement>(".state-badge")!;
              const c = chip.getBoundingClientRect();
              return {
                inside: c.left >= r.left - 0.5 && c.right <= r.right + 0.5,
                cut: chip.scrollWidth > chip.clientWidth,
              };
            });
            expect(fit).toEqual({ inside: true, cut: false });
          }
          const sideways = await page.evaluate(
            () =>
              document.documentElement.scrollWidth -
              document.documentElement.clientWidth,
          );
          expect(sideways).toBeLessThanOrEqual(0);
        },
      );
    }
  },
);
