import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { setFixture } from "./fixture.js";
import { scene } from "./factory-scene.js";
import { interview } from "./helpers.js";

// Item i33: kim's e2e gets screen checks. A journey acts out each agreed example as a scene
// (e2e/factory-scene.ts); with the checks on (`factory browser e2e --checks`, FACTORY_CHECKS=1,
// or a walkthrough, FACTORY_VIDEO=1) each scene leaves a picture, its words and its findings
// in the test's output folder, where the engine reads them (factory/gates.mjs, readWalkthrough).

const checking =
  process.env.FACTORY_CHECKS === "1" || process.env.FACTORY_VIDEO === "1";

// The scene files the engine reads: scene-<n>-<width>.json.
const SCENE = /scene-\d+-\d+\.json$/;

interface SceneRecord {
  example: string;
  width: number;
  findings: string[];
}

const WIDTHS: Record<string, number> = { desktop: 1280, phone: 390 };
const width = () => WIDTHS[test.info().project.name] ?? 0;

const out = () => test.info().outputDir;
const sceneFiles = () =>
  existsSync(out())
    ? readdirSync(out(), { recursive: true })
        .map(String)
        .filter((f) => SCENE.test(f))
        .sort()
    : [];
const record = (n: number): SceneRecord =>
  JSON.parse(
    readFileSync(
      join(out(), `scene-${String(n).padStart(2, "0")}-${width()}.json`),
      "utf8",
    ),
  ) as SceneRecord;
const picture = (n: number) =>
  join(out(), `scene-${String(n).padStart(2, "0")}-${width()}.png`);
const words = (n: number) =>
  readFileSync(
    join(out(), `scene-${String(n).padStart(2, "0")}-${width()}.txt`),
    "utf8",
  );

// A page of our own, so a scene's findings are only what the example puts there.
async function show(page: Page, body: string) {
  await setFixture(
    page,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>A plain page</title></head><body style="margin:0;font-size:16px;line-height:1.5;color:#111;background:#fff"><main style="padding:16px">${body}</main></body></html>`,
  );
}

const CLEAN = `<h1>Plan the launch</h1><p>Two of three questions answered.</p><button style="min-width:48px;min-height:48px">Save</button>`;

// What a scene that finds something throws, or null when it didn't.
async function failure(act: () => Promise<void>): Promise<string | null> {
  try {
    await act();
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

test.describe("screen checks on a scene", () => {
  test.skip(
    !checking,
    "the checks run with FACTORY_CHECKS=1 or FACTORY_VIDEO=1",
  );

  test("a clean screen's scenes", { tag: "@phone" }, async ({ page }) => {
    await test.step("Given the checks are on, when a scene on a clean screen is acted out, then it leaves its picture, its words and no findings", async () => {
      await scene(page, "A plain page shows the plan", async () => {
        await show(page, CLEAN);
        await expect(
          page.getByRole("heading", { name: "Plan the launch" }),
        ).toBeVisible();
      });
      expect(statSync(picture(1)).size).toBeGreaterThan(0);
      const text = words(1);
      expect(text).toContain("A plain page shows the plan");
      expect(text).toContain("Two of three questions answered.");
      const r = record(1);
      expect(r.example).toBe("A plain page shows the plan");
      expect(r.width).toBe(width());
      expect(r.findings).toEqual([]);
    });

    await test.step("Given a scene was acted out, when a second scene follows on the same page, then it is recorded as the second scene", async () => {
      await scene(page, "Saving the plan", async () => {
        await page.getByRole("button", { name: "Save" }).click();
      });
      expect(record(2).example).toBe("Saving the plan");
      expect(existsSync(picture(2))).toBe(true);
      expect(sceneFiles()).toEqual([
        `scene-01-${width()}.json`,
        `scene-02-${width()}.json`,
      ]);
    });
  });

  test("machine text on screen", { tag: "@phone" }, async ({ page }) => {
    await test.step("Given the checks are on, when a scene shows a raw id and a key, then the scene fails naming them, and its record lists them as machinery text", async () => {
      const id = "3f2b8c1e-9a4d-4c2b-8e1f-0a1b2c3d4e5f";
      const error = await failure(() =>
        scene(page, "The item shows what it saved", async () => {
          await show(
            page,
            `<h1>Saved</h1><p>Item ${id} was saved as created_at.</p>`,
          );
        }),
      );
      expect(error, "the scene fails").not.toBeNull();
      expect(error).toContain(id);
      const r = record(1);
      expect(r.example).toBe("The item shows what it saved");
      expect(
        r.findings.some((f) => /machinery text/i.test(f) && f.includes(id)),
      ).toBe(true);
      expect(
        r.findings.some(
          (f) => /machinery text/i.test(f) && f.includes("created_at"),
        ),
      ).toBe(true);
      expect(existsSync(picture(1))).toBe(true);
    });
  });

  test("an inaccessible screen", { tag: "@phone" }, async ({ page }) => {
    await test.step("Given the checks are on, when a scene shows a button with no name, then the scene fails and its record has an accessibility finding", async () => {
      const error = await failure(() =>
        scene(page, "The toolbar has a bare button", async () => {
          await show(
            page,
            `<h1>Toolbar</h1><button style="width:48px;height:48px"></button>`,
          );
        }),
      );
      expect(error, "the scene fails").not.toBeNull();
      const r = record(1);
      expect(r.findings.some((f) => /accessibility/i.test(f))).toBe(true);
      expect(r.findings.some((f) => /machinery text|layout/i.test(f))).toBe(
        false,
      );
    });
  });

  test(
    "a screen too wide for its width",
    { tag: "@phone" },
    async ({ page }) => {
      await test.step("Given the checks are on, when a scene shows something wider than the screen, then the scene fails and its record has a layout finding, at 1280 and at 390", async () => {
        const error = await failure(() =>
          scene(page, "A wide table", async () => {
            await show(
              page,
              `<h1>Wide</h1><div style="width:2000px;height:24px;background:#eee"></div>`,
            );
          }),
        );
        expect(error, "the scene fails").not.toBeNull();
        const r = record(1);
        expect(r.width).toBe(width());
        expect(r.findings.some((f) => /layout/i.test(f))).toBe(true);
      });
    },
  );

  test("a scene on kim's own screen", { tag: "@phone" }, async ({ page }) => {
    await test.step("Given the checks are on, when a scene is acted out on a kim interview, then it leaves a picture, the screen's words and a findings record, whatever it finds", async () => {
      const asked = interview("Plan the launch", [
        {
          type: "single-choice",
          prompt: "Which day do we launch?",
          options: ["Monday", "Wednesday", "Friday"],
          default: "Wednesday",
        },
      ]);
      await failure(() =>
        scene(page, "The person opens the interview", async () => {
          await page.goto(asked.path);
          await expect(
            page.getByRole("heading", { name: "Which day do we launch?" }),
          ).toBeVisible();
        }),
      );
      expect(statSync(picture(1)).size).toBeGreaterThan(0);
      expect(words(1)).toContain("Which day do we launch?");
      const r = record(1);
      expect(r.example).toBe("The person opens the interview");
      expect(r.width).toBe(width());
      expect(Array.isArray(r.findings)).toBe(true);
    });
  });
});

test("a scene without the checks", { tag: "@phone" }, async ({ page }) => {
  test.skip(checking, "only when the checks are off");
  await test.step("Given the checks are off, when a scene is acted out, then it runs as a plain step: it acts, records nothing and doesn't fail on what's on screen", async () => {
    let acted = false;
    await scene(page, "A page with a raw id", async () => {
      await show(
        page,
        `<h1>Saved</h1><p>Item 3f2b8c1e-9a4d-4c2b-8e1f-0a1b2c3d4e5f</p>`,
      );
      acted = true;
    });
    expect(acted).toBe(true);
    expect(sceneFiles()).toEqual([]);
  });
});
