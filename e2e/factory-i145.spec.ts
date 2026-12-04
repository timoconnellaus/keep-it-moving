import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { setFixture, TEST_FONT } from "./fixture.js";

// i145: layout fixtures measure with one committed test font, the same on macOS and on CI.

const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, "");

async function usedFont(p: Page, selector: string) {
  return p.evaluate((sel) => {
    const el = document.querySelector(sel)!;
    return getComputedStyle(el).fontFamily.split(",")[0] ?? "";
  }, selector);
}

async function fontState(p: Page, family: string) {
  return p.evaluate((fam) => {
    const faces = [...document.fonts].filter(
      (f) => f.family.replace(/^["']|["']$/g, "") === fam,
    );
    const srcs: string[] = [];
    for (const sheet of [...document.styleSheets]) {
      for (const rule of [...sheet.cssRules]) {
        if (rule instanceof CSSFontFaceRule)
          srcs.push(rule.style.getPropertyValue("src"));
      }
    }
    return {
      status: document.fonts.status,
      loaded: faces.some((f) => f.status === "loaded"),
      check: document.fonts.check(`16px "${fam}"`),
      srcs,
    };
  }, family);
}

test("a fixture page measures with the committed test font", async ({
  page: p,
}) => {
  await test.step("Given a fixture as a whole document with its own title, when it is set with setFixture, then its title and words are kept and its text is in the test font, already loaded", async () => {
    expect(typeof TEST_FONT).toBe("string");
    expect(TEST_FONT.length).toBeGreaterThan(0);
    await setFixture(
      p,
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>A plain page</title></head><body style="margin:0;font-size:16px;line-height:20px"><main><p id="line">Write the plan</p></main></body></html>`,
    );
    await expect(p).toHaveTitle("A plain page");
    await expect(p.locator("#line")).toHaveText("Write the plan");
    expect(unquote(await usedFont(p, "#line"))).toBe(TEST_FONT);
    const state = await fontState(p, TEST_FONT);
    expect(state.status).toBe("loaded");
    expect(state.loaded).toBe(true);
    expect(state.check).toBe(true);
  });

  await test.step("Given the font is set by setFixture, then it is embedded with @font-face as a data URL, not fetched", async () => {
    const state = await fontState(p, TEST_FONT);
    expect(state.srcs.some((s) => /url\(["']?data:/.test(s))).toBe(true);
  });

  await test.step("Given a fixture as a body fragment, when it is set with setFixture, then its text is in the test font too", async () => {
    await setFixture(
      p,
      `<div style="font-size:16px"><span id="frag">Waiting for your reply</span></div>`,
    );
    await expect(p.locator("#frag")).toHaveText("Waiting for your reply");
    expect(unquote(await usedFont(p, "#frag"))).toBe(TEST_FONT);
    expect((await fontState(p, TEST_FONT)).loaded).toBe(true);
  });

  await test.step("Given text in a fixture, then its laid-out width is the test font's own width for it, not a system font's", async () => {
    const { laidOut, measured } = await p.evaluate((fam) => {
      const span = document.querySelector("#frag") as HTMLElement;
      span.style.fontSize = "16px";
      span.style.whiteSpace = "nowrap";
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.font = `16px "${fam}"`;
      return {
        laidOut: span.getBoundingClientRect().width,
        measured: ctx.measureText(span.textContent!).width,
      };
    }, TEST_FONT);
    expect(Math.abs(laidOut - measured)).toBeLessThan(1);
  });
});

test("the moved specs set their fixtures through setFixture", async () => {
  await test.step("Given the e2e specs, then none sets fixture HTML with setContent itself", async () => {
    const dir = join(fileURLToPath(new URL(".", import.meta.url)));
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith(".spec.ts") && !f.startsWith("factory-i145"))
      .filter((f) => /\.setContent\(/.test(readFileSync(join(dir, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});
