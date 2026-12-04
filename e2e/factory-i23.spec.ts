import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { scene } from "./factory-scene.js";
import { kim } from "./helpers.js";

// Item i23: a page per stage (/f/<factory>/stages/<stage>): its summary, its steps with their
// states and items, and its spec, rendered. A factory of its own, pushed through the real CLI
// with the specs as files, as the engine sends them.

const REPO_URL = "https://github.com/me/my-app/blob/main";
const SPEC_91_URL = `${REPO_URL}/docs/stages/91-product.md`;

const SPEC_91 = `# Stage 91 spec

## Goal

A business sees its whole product in one place.

## Prices

| Part | Price |
| --- | --- |
| Frame | 120 |

\`\`\`ts
const total = parts.reduce((sum, part) => sum + part.price, 0);
\`\`\`

The rule is in [1160](../adr/1160-a-product-holds-its-whole-composition.md).
`;

let factory = "";
const path = (rest: string) => `/f/${factory}${rest}`;

function stage(
  id: string,
  name: string,
  rest: Record<string, unknown>,
): Record<string, unknown> {
  return {
    id,
    title: `Stage ${id}: ${name}`,
    state: "in-progress",
    finishedAt: null,
    summary: null,
    spec: null,
    url: `${REPO_URL}/docs/stages/${id}.md`,
    steps: [],
    notes: [],
    ...rest,
  };
}

const step = (
  id: string,
  title: string,
  state: string,
  item: string | null = null,
  note: string | null = null,
) => ({ id, title, state, note, item });

test.beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), "kim-e2e-i23-"));
  const md = (name: string, text: string) => {
    const file = join(dir, name);
    writeFileSync(file, text);
    return { file, contentType: "text/markdown" };
  };
  const now = new Date().toISOString();
  const item = (id: string, title: string, station: string, n: string) => ({
    id,
    title,
    kind: "step",
    station,
    updatedAt: now,
    source: `Stage 91, step ${n}`,
    stage: "91",
  });
  const snapshot = {
    stations: [
      { id: "build", label: "Build", terminal: false },
      { id: "done", label: "Done", terminal: true },
    ],
    line: { state: "running" },
    items: [
      item("i40", "Its parts", "build", "3"),
      item("i31", "The product page", "done", "2"),
    ],
    stages: [
      stage("91", "The product as a whole composition", {
        summary: "A business sees its **whole product** in one place.",
        spec: md("91-product.md", SPEC_91),
        url: SPEC_91_URL,
        steps: [
          step("1", "Setup at install", "built"),
          step("2", "The product page", "built", "i31"),
          step("3", "Its parts", "building", "i40"),
          step(
            "4",
            "Its prices",
            "pulled",
            null,
            "Pulled forward for Stage 89",
          ),
          step("5", "Its words", "not-built"),
        ],
      }),
      stage("9", "Early days", {
        state: "not-started",
        spec: md("9-early.md", "# Early days spec\n\nThe first words.\n"),
        steps: [step("1", "The first step", "not-built")],
      }),
      stage("44", "A long spec", {
        summary: "Prices for every trade.",
        steps: [step("1", "The price list", "not-built")],
      }),
      stage("93", "Nothing listed yet", {
        state: "not-started",
        summary: "A stage still being written.",
        spec: md(
          "93-empty.md",
          "# Nothing listed yet spec\n\nWords to come.\n",
        ),
      }),
      stage("85", "Quotes", {
        state: "finished",
        summary: "Trades send quotes.",
        spec: md("85-quotes.md", "# Quotes spec\n\nA quote is sent.\n"),
        steps: [
          step("1", "Quote list", "built"),
          step("2", "Quote editor", "built"),
        ],
      }),
    ],
    gates: [],
  };
  const file = join(dir, "state.json");
  writeFileSync(file, JSON.stringify(snapshot));
  factory = kim("factory", "create", "--project", "E2E stage pages").id;
  kim("factory", "push", factory, "--file", file);
});

const region = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });
const row = (page: Page, id: string) => page.locator(`#step-${id}`);
const badge = (r: Locator, word: string) => r.getByText(word, { exact: true });

// What makes a row stand out: its colours, outline and shadow.
const look = (r: Locator) =>
  r.evaluate((el) => {
    const s = getComputedStyle(el);
    return [
      s.backgroundColor,
      s.outlineStyle,
      s.outlineColor,
      s.boxShadow,
      s.borderColor,
    ].join("|");
  });

test("a stage's page", { tag: "@phone" }, async ({ page }) => {
  await scene(
    page,
    "Given stage 91 has a summary, when the owner opens its page, then the summary shows, rendered, under its title with its state",
    async () => {
      await page.goto(path("/stages/91"));
      await expect(
        page.getByRole("heading", {
          name: "Stage 91: The product as a whole composition",
          level: 1,
        }),
      ).toBeVisible();
      await expect(page.getByText(/In progress/).first()).toBeVisible();
      await expect(page.getByText(/2 of 5 steps built/).first()).toBeVisible();
      const summary = region(page, "Summary");
      await expect(summary).toContainText(
        "A business sees its whole product in one place.",
      );
      await expect(summary.locator("strong")).toHaveText("whole product");
      await expect(summary).not.toContainText("**");
    },
  );

  await scene(
    page,
    "Given stage 91's steps, when its page opens, then each row says its state and links to its item where it has one",
    async () => {
      const steps = region(page, "Steps");
      await expect(steps).toBeVisible();

      await expect(badge(row(page, "1"), "Built")).toBeVisible();
      await expect(row(page, "1").getByRole("link")).toHaveCount(0);

      await expect(badge(row(page, "2"), "Built")).toBeVisible();
      await expect(
        row(page, "2")
          .locator(`a[href="${path("/items/i31")}"]`)
          .first(),
      ).toBeVisible();

      await expect(badge(row(page, "3"), "Building")).toBeVisible();
      await expect(
        row(page, "3")
          .locator(`a[href="${path("/items/i40")}"]`)
          .first(),
      ).toBeVisible();

      await expect(badge(row(page, "4"), "Pulled")).toBeVisible();
      await expect(row(page, "4")).toContainText("Pulled forward for Stage 89");
      await expect(row(page, "4").getByRole("link")).toHaveCount(0);

      await expect(badge(row(page, "5"), "Not built")).toBeVisible();
      await expect(row(page, "5").getByRole("link")).toHaveCount(0);
    },
  );

  await scene(
    page,
    "Given the spec has a table, a code block and a relative link, when the page renders it, then they render, and the link opens the file on GitHub",
    async () => {
      const spec = region(page, "The spec");
      await expect(
        spec.getByRole("link", { name: "Open on GitHub" }),
      ).toHaveAttribute("href", SPEC_91_URL);
      const table = spec.getByRole("table");
      await expect(table).toBeVisible();
      await expect(
        table.getByRole("cell", { name: "Frame", exact: true }),
      ).toBeVisible();
      await expect(spec.locator("pre code")).toContainText(
        "const total = parts.reduce",
      );
      await expect(spec).not.toContainText("| Part |");
      await expect(
        spec.getByRole("link", { name: "1160", exact: true }),
      ).toHaveAttribute(
        "href",
        `${REPO_URL}/docs/adr/1160-a-product-holds-its-whole-composition.md`,
      );
    },
  );

  await scene(
    page,
    "Given stage 9's spec has no Goal, when its page opens, then it shows the heading, steps and spec with no summary",
    async () => {
      await page.goto(path("/stages/9"));
      await expect(
        page.getByRole("heading", { name: "Stage 9: Early days", level: 1 }),
      ).toBeVisible();
      await expect(region(page, "Summary")).toHaveCount(0);
      await expect(badge(row(page, "1"), "Not built")).toBeVisible();
      await expect(region(page, "The spec")).toContainText("The first words.");
    },
  );

  await scene(
    page,
    "Given a spec too long to send, when its page opens, then it says so and links to GitHub",
    async () => {
      await page.goto(path("/stages/44"));
      await expect(
        page.getByText("This spec is too long to show here"),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Open on GitHub" }).first(),
      ).toHaveAttribute("href", `${REPO_URL}/docs/stages/44.md`);
    },
  );

  await scene(
    page,
    "Given a spec that lists no steps, when its page opens, then Steps says so, and the summary and spec still show",
    async () => {
      await page.goto(path("/stages/93"));
      await expect(region(page, "Steps")).toContainText(
        "This spec lists no steps",
      );
      await expect(region(page, "Summary")).toContainText(
        "A stage still being written.",
      );
      await expect(region(page, "The spec")).toContainText("Words to come.");
    },
  );

  await scene(
    page,
    "Given stage 85 is finished, when the owner opens Stage order, then it is listed under the finished ones and its title opens its page, which says Finished with every step Built",
    async () => {
      await page.goto(path("/stages"));
      await expect(
        page.getByRole("link", {
          name: "Stage 91: The product as a whole composition",
          exact: true,
        }),
      ).toHaveAttribute("href", path("/stages/91"));
      const finished = region(page, "Finished stages");
      await finished
        .getByRole("link", { name: "Stage 85: Quotes", exact: true })
        .click();
      await expect(page).toHaveURL(path("/stages/85"));
      await expect(
        page.getByRole("heading", { name: "Stage 85: Quotes", level: 1 }),
      ).toBeVisible();
      await expect(page.getByText(/Finished/).first()).toBeVisible();
      await expect(badge(row(page, "1"), "Built")).toBeVisible();
      await expect(badge(row(page, "2"), "Built")).toBeVisible();
    },
  );

  await scene(
    page,
    "Given item i40 comes from Stage 91, step 3, when the owner taps its source, then the stage page opens at step 3, highlighted, and Back returns to the item",
    async () => {
      await page.goto(path("/items/i40"));
      await page
        .getByRole("link", { name: "Stage 91, step 3", exact: true })
        .click();
      await expect(page).toHaveURL(path("/stages/91#step-3"));
      await expect(row(page, "3")).toBeInViewport();
      expect(await look(row(page, "3"))).not.toBe(await look(row(page, "2")));
      await page.goBack();
      await expect(page).toHaveURL(path("/items/i40"));
      await expect(
        page.getByRole("heading", { name: "Its parts" }),
      ).toBeVisible();
    },
  );

  await scene(
    page,
    "Given no stage 999, when its address opens, then the page says so with a link back to Stage order, and nothing else",
    async () => {
      await page.goto(path("/stages/999"));
      await expect(
        page.getByText(/There.s no stage 999 in this factory/),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: /Stage order/ }).first(),
      ).toHaveAttribute("href", path("/stages"));
      await expect(region(page, "Steps")).toHaveCount(0);
      await expect(region(page, "The spec")).toHaveCount(0);
    },
  );
});
