import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { setFixture } from "./fixture.js";
import { scene } from "./factory-scene.js";

// Item i129: the screen checks (e2e/factory-checks.ts) find a link drawn in the browser's default
// link colour, a current-page breadcrumb that is cut off (ellipsis or not), and "1 steps" in the
// words a person reads, including words React renders as separate text nodes.

const checking =
  process.env.FACTORY_CHECKS === "1" || process.env.FACTORY_VIDEO === "1";

const WIDTHS: Record<string, number> = { desktop: 1280, phone: 390 };
const width = () => WIDTHS[test.info().project.name] ?? 0;

interface SceneRecord {
  example: string;
  width: number;
  findings: string[];
}
const record = (n: number): SceneRecord =>
  JSON.parse(
    readFileSync(
      join(
        test.info().outputDir,
        `scene-${String(n).padStart(2, "0")}-${width()}.json`,
      ),
      "utf8",
    ),
  ) as SceneRecord;

// A page of our own, so a scene's findings are only what the example puts there.
async function show(page: Page, body: string) {
  await setFixture(
    page,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>A plain page</title></head><body style="margin:0;font-size:16px;line-height:1.5;color:#111;background:#fff"><main style="padding:16px">${body}</main></body></html>`,
  );
}

// What a scene that finds something throws, or null when it didn't.
async function failure(act: () => Promise<void>): Promise<string | null> {
  try {
    await act();
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const linkFinding = (f: string, words: string) =>
  /link/i.test(f) && /default/i.test(f) && f.includes(words);
const crumbFinding = (f: string, words: string) =>
  /crumb/i.test(f) && f.includes(words);

// A breadcrumb trail as kim draws one: earlier crumbs are links, the current page is marked
// aria-current="page", and the trail is too narrow for a long current crumb.
const trail = (current: string, inner: string) =>
  `<nav aria-label="Where you are" style="display:flex;align-items:center;gap:8px;width:220px;white-space:nowrap">` +
  `<a href="/" style="flex:none;padding:12px 0;color:#111;text-decoration:none">Home</a>` +
  `<span aria-current="page" style="display:inline-flex;min-width:0;overflow:hidden;color:#111">` +
  `<span style="${inner}">${current}</span></span></nav>`;
const ELLIPSIS =
  "display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
const PLAIN = "display:block;overflow:hidden;white-space:nowrap";
const LONG = "Stage 2: the interviewer asks one question at a time";

test.describe("i129 screen checks", () => {
  test.skip(
    !checking,
    "the checks run with FACTORY_CHECKS=1 or FACTORY_VIDEO=1",
  );

  test(
    "a link in the browser's default colour",
    { tag: "@phone" },
    async ({ page }) => {
      await test.step("Given the checks are on, when a scene shows a link with no colour of its own (the browser's default blue), then the scene fails and its record names the link", async () => {
        const error = await failure(() =>
          scene(page, "The item shows its source", async () => {
            await show(
              page,
              `<h1>Plan the launch</h1><p>Built from <a href="/stages/2">the launch stage</a>.</p>`,
            );
          }),
        );
        expect(error, "the scene fails").not.toBeNull();
        expect(error).toContain("the launch stage");
        const r = record(1);
        expect(r.width).toBe(width());
        expect(
          r.findings.some((f) => linkFinding(f, "the launch stage")),
          r.findings.join("\n"),
        ).toBe(true);
      });

      await test.step("Given the checks are on, when a scene shows a link drawn in the browser's default visited purple, then the scene fails and its record names the link", async () => {
        const error = await failure(() =>
          scene(page, "The item shows a visited link", async () => {
            await show(
              page,
              `<h1>Plan the launch</h1><p>See <a href="/history" style="color:#551a8b">its history</a>.</p>`,
            );
          }),
        );
        expect(error, "the scene fails").not.toBeNull();
        expect(
          record(2).findings.some((f) => linkFinding(f, "its history")),
          record(2).findings.join("\n"),
        ).toBe(true);
      });

      await test.step("Given the checks are on, when a scene's links have colours of their own and a default-blue link is hidden, then the scene passes with no findings", async () => {
        await scene(page, "The item's links are styled", async () => {
          await show(
            page,
            `<h1>Plan the launch</h1>` +
              `<p>Built from <a href="/stages/2" style="color:#1d4ed8">the launch stage</a>, ` +
              `see <a href="/history" style="color:inherit;text-decoration:underline">its history</a>.</p>` +
              `<a href="/hidden" style="display:none">a hidden link</a>`,
          );
        });
        expect(record(3).findings).toEqual([]);
      });
    },
  );

  test("the current page's breadcrumb", { tag: "@phone" }, async ({ page }) => {
    await test.step("Given the checks are on, when the current page's crumb is cut off behind an ellipsis, then the scene fails and its record names the crumb", async () => {
      const error = await failure(() =>
        scene(
          page,
          "The stage page's crumbs, cut with an ellipsis",
          async () => {
            await show(page, `<h1>Stage 2</h1>${trail(LONG, ELLIPSIS)}`);
          },
        ),
      );
      expect(error, "the scene fails").not.toBeNull();
      expect(error).toContain("Stage 2: the interviewer");
      expect(
        record(1).findings.some((f) =>
          crumbFinding(f, "Stage 2: the interviewer"),
        ),
        record(1).findings.join("\n"),
      ).toBe(true);
    });

    await test.step("Given the checks are on, when the current page's crumb is cut off with no ellipsis, then the scene fails and its record names the crumb", async () => {
      const error = await failure(() =>
        scene(page, "The stage page's crumbs, cut plainly", async () => {
          await show(page, `<h1>Stage 2</h1>${trail(LONG, PLAIN)}`);
        }),
      );
      expect(error, "the scene fails").not.toBeNull();
      expect(
        record(2).findings.some((f) =>
          crumbFinding(f, "Stage 2: the interviewer"),
        ),
        record(2).findings.join("\n"),
      ).toBe(true);
    });

    await test.step("Given the checks are on, when the current crumb fits and only an earlier crumb is cut behind an ellipsis, then the scene passes with no findings", async () => {
      await scene(page, "The stage page's crumbs fit", async () => {
        await show(
          page,
          `<h1>Stage 2</h1>` +
            `<nav aria-label="Where you are" style="display:flex;align-items:center;gap:8px;width:220px;white-space:nowrap">` +
            `<a href="/floor" style="flex:0 1 auto;min-width:0;max-width:90px;padding:12px 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#111;text-decoration:none">The interviewer factory floor</a>` +
            `<span aria-current="page" style="flex:none;color:#111">Stage 2</span></nav>`,
        );
      });
      expect(record(3).findings).toEqual([]);
    });
  });

  test("a count that reads '1 steps'", { tag: "@phone" }, async ({ page }) => {
    await test.step("Given the checks are on, when a scene says '0 of 1 steps built', then the scene fails naming '1 steps' as machinery text", async () => {
      const error = await failure(() =>
        scene(page, "The stage shows its steps", async () => {
          await show(page, `<h1>Stage 2</h1><p>0 of 1 steps built</p>`);
        }),
      );
      expect(error, "the scene fails").not.toBeNull();
      expect(error).toContain("1 steps");
      expect(
        record(1).findings.some(
          (f) => /machinery text/i.test(f) && f.includes('"1 steps"'),
        ),
        record(1).findings.join("\n"),
      ).toBe(true);
    });

    await test.step("Given the checks are on, when the count is rendered as React renders '{built} of {total} steps built' (separate text nodes in one element), then the scene still fails naming '1 steps'", async () => {
      const error = await failure(() =>
        scene(
          page,
          "The stage shows its steps, as React draws them",
          async () => {
            await show(page, `<h1>Stage 2</h1><p id="count"></p>`);
            await page.evaluate(() =>
              document
                .getElementById("count")!
                .append("0", " of ", "1", " steps built"),
            );
          },
        ),
      );
      expect(error, "the scene fails").not.toBeNull();
      expect(
        record(2).findings.some(
          (f) => /machinery text/i.test(f) && f.includes('"1 steps"'),
        ),
        record(2).findings.join("\n"),
      ).toBe(true);
    });

    await test.step("Given the checks are on, when the counts agree with their nouns ('1 step built', '0 of 2 steps built'), then the scene passes with no findings", async () => {
      await scene(page, "The stage's counts read right", async () => {
        await show(
          page,
          `<h1>Stage 2</h1><p id="count"></p><p>1 step built</p>`,
        );
        await page.evaluate(() =>
          document
            .getElementById("count")!
            .append("0", " of ", "2", " steps built"),
        );
      });
      expect(record(3).findings).toEqual([]);
    });
  });
});
