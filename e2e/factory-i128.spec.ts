import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { setFixture } from "./fixture.js";
import { checkScene } from "./factory-checks.js";

// Issue #128: the screen checks fail a scene where text is drawn over other text, or spills out
// of a box too small for it, and leave alone the layers that cover content on purpose.
const html = (body: string, css = "") =>
  `<!doctype html><html lang="en"><head><title>Scene</title><style>
  body { margin: 0; font-size: 16px; line-height: 20px; color: #111; background: #fff; }
  main { padding: 16px; max-width: 340px; }
  ul { margin: 0; padding: 0; list-style: none; }
  ${css}</style></head><body><main>${body}</main></body></html>`;

type Result = { findings: string[]; thrown: string };

// Check the screen as a scene would, and read back what it found.
async function check(page: Page, example: string, n: number): Promise<Result> {
  const width = page.viewportSize()!.width;
  const thrown = await checkScene(page, example, n).then(
    () => "",
    (e: Error) => e.message,
  );
  const json = JSON.parse(
    readFileSync(
      test
        .info()
        .outputPath(`scene-${String(n).padStart(2, "0")}-${width}.json`),
      "utf8",
    ),
  ) as { findings: string[] };
  return { findings: json.findings, thrown };
}

const OVERLAP = "layout: text overlaps other text";
const SPILL = "layout: text spills out of its box";

// The session page at 862bcd6: a step's row was a 32px inline-flex box, and the plan's
// three-line checklist inside it ran down over the subagent row below.
const CHECKLIST = `
  <div class="step">
    <div class="row" style="display:inline-flex;height:32px;white-space:nowrap">
      <ul class="plan"><li>Read the spec</li><li>Write the store method</li><li>Add the route</li></ul>
    </div>
    <div class="subagent" style="height:32px;line-height:32px">Subagent explores the hub</div>
  </div>`;

test(
  "text drawn over text, or spilling out of its box, fails the scene",
  { tag: "@phone" },
  async ({ page }) => {
    await test.step("Given a three-line checklist in a 32px row above another row, when the scene is checked, then it fails naming text that overlaps other text", async () => {
      await setFixture(page, html(CHECKLIST));
      const r = await check(page, "A checklist runs over the next row", 1);
      const overlap = r.findings.filter((f) => f.startsWith(OVERLAP));
      expect(overlap.length, r.findings.join("\n")).toBeGreaterThan(0);
      expect(overlap.some((f) => f.includes("Subagent explores the hub"))).toBe(
        true,
      );
      expect(r.thrown).toContain(OVERLAP);
    });

    await test.step("Given the same checklist, when the scene is checked, then it also fails naming the box its text spills out of", async () => {
      await setFixture(page, html(CHECKLIST));
      const r = await check(page, "A checklist spills out of its row", 2);
      const spill = r.findings.filter((f) => f.startsWith(SPILL));
      expect(spill.length, r.findings.join("\n")).toBeGreaterThan(0);
      expect(spill.some((f) => f.includes("Read the spec"))).toBe(true);
      expect(r.thrown).toContain(SPILL);
    });

    await test.step("Given a 32px box with three lines of text and nothing below it, when the scene is checked, then it fails for text spilling out of its box but not for overlapping text", async () => {
      await setFixture(
        page,
        html(`<p>Today's plan</p>
        <div class="box" style="height:32px">Read the spec<br>Write the store method<br>Add the route</div>`),
      );
      const r = await check(page, "A box too short for its words", 3);
      expect(
        r.findings.filter((f) => f.startsWith(SPILL)).length,
        r.findings.join("\n"),
      ).toBeGreaterThan(0);
      expect(r.findings.filter((f) => f.startsWith(OVERLAP))).toEqual([]);
    });

    await test.step("Given two absolutely placed labels drawn on top of each other, when the scene is checked, then it fails for overlapping text", async () => {
      await setFixture(
        page,
        html(`<div style="position:relative;height:60px">
          <span style="position:absolute;left:0;top:10px">Waiting for review</span>
          <span style="position:absolute;left:30px;top:14px">Merged yesterday</span>
        </div>`),
      );
      const r = await check(page, "Two labels on top of each other", 4);
      expect(
        r.findings.filter((f) => f.startsWith(OVERLAP)).length,
        r.findings.join("\n"),
      ).toBeGreaterThan(0);
    });
  },
);

test(
  "layers that cover text on purpose, and text that fits, pass the scene",
  { tag: "@phone" },
  async ({ page }) => {
    const items = Array.from(
      { length: 30 },
      (_, i) => `<li style="height:40px">Answer number ${i + 1}</li>`,
    ).join("");

    await test.step("Given a sticky dock over a scrolled list, with items scrolled out of the list above it, when the scene is checked, then it passes", async () => {
      await setFixture(
        page,
        html(`<h1>Answers</h1>
        <div id="list" tabindex="0" role="region" aria-label="Answers" style="height:300px;overflow:auto">
          <ul>${items}</ul>
          <div class="dock" style="position:sticky;bottom:0;background:#fff;padding:10px 0">Reply to the interviewer</div>
        </div>`),
      );
      await page.evaluate(() => {
        document.getElementById("list")!.scrollTop = 330;
      });
      const r = await check(page, "A dock over a scrolled list", 1);
      expect(r.findings).toEqual([]);
      expect(r.thrown).toBe("");
    });

    await test.step("Given a fixed header over a page scrolled under it, when the scene is checked, then it passes", async () => {
      await setFixture(
        page,
        html(
          `<header style="position:fixed;top:0;left:0;right:0;height:40px;line-height:40px;background:#fff">Keep it moving</header>
          <ul style="padding-top:40px">${items}</ul>`,
        ),
      );
      await page.evaluate(() => window.scrollTo(0, 205));
      const r = await check(page, "A header over a scrolled page", 2);
      expect(r.findings).toEqual([]);
    });

    await test.step("Given an open menu drawn over the text below its button, when the scene is checked, then it passes", async () => {
      await setFixture(
        page,
        html(
          `<div style="position:relative">
            <button style="min-height:32px">Actions</button>
            <div role="menu" style="position:absolute;top:36px;left:0;background:#fff;border:1px solid #888;z-index:5">
              <button role="menuitem" style="display:block;min-height:32px">Rename</button>
              <button role="menuitem" style="display:block;min-height:32px">Archive</button>
            </div>
          </div>
          <p>The interview has seven questions left to answer.</p>
          <p>The owner reads the answers at the end of the week.</p>`,
        ),
      );
      const r = await check(page, "An open menu", 3);
      expect(r.findings).toEqual([]);
    });

    await test.step("Given an open dialog over the page's text, when the scene is checked, then it passes", async () => {
      await setFixture(
        page,
        html(`<p>The interview has seven questions left to answer.</p>
          <p>The owner reads the answers at the end of the week.</p>
          <dialog id="d" aria-label="Archive" style="position:fixed;top:16px;left:16px;margin:0"><p>Archive this interview?</p><button style="min-height:32px">Archive</button></dialog>`),
      );
      await page.evaluate(() =>
        (document.getElementById("d") as HTMLDialogElement).showModal(),
      );
      const r = await check(page, "An open dialog", 4);
      expect(r.findings).toEqual([]);
    });

    await test.step("Given a short box whose overflow holds no text, and text nested in text, when the scene is checked, then it passes", async () => {
      await setFixture(
        page,
        html(`<div style="height:24px">Saved <strong>2 answers</strong> <em>just now</em><div style="height:60px"></div></div>
          <p style="margin-top:60px">Plain text that fits its box.</p>`),
      );
      const r = await check(page, "Text that fits", 5);
      expect(r.findings).toEqual([]);
    });

    await test.step("Given a list scrolled inside its own panel, when the scene is checked, then the panel's hidden overflow is not a spill", async () => {
      await setFixture(
        page,
        html(
          `<div tabindex="0" role="region" aria-label="Answers" style="height:120px;overflow:auto"><ul>${items}</ul></div>`,
        ),
      );
      const r = await check(page, "A panel that scrolls", 6);
      expect(r.findings).toEqual([]);
    });
  },
);
