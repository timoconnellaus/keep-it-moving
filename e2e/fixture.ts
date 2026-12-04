// A journey's own HTML (a fixture), set on the page in one committed test font, so a layout
// measured on a Mac is the layout measured on CI's Linux. A generic family is a different font on
// each platform, with different glyph widths, so a spec never names one (eslint.config.js fails
// it): it calls setFixture instead of setContent.
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";

// The committed font's family name (Inter, openly licensed: OFL.txt beside it).
export const TEST_FONT = "Inter";

const FONT_FILE = new URL(
  "./fonts/inter-latin-400-normal.woff2",
  import.meta.url,
);
const FONT_URL = `data:font/woff2;base64,${readFileSync(FONT_FILE).toString("base64")}`;

const STYLE = `<style>@font-face{font-family:"${TEST_FONT}";src:url(${FONT_URL}) format("woff2");font-weight:400;font-style:normal}html,body{font-family:"${TEST_FONT}"}</style>`;

// `html` with the test font's style first in its head: a whole document keeps its title, head
// and body; a body fragment is put in a document of its own.
export function withTestFont(html: string): string {
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) {
    const at = head.index + head[0].length;
    return html.slice(0, at) + STYLE + html.slice(at);
  }
  const root = /<html(\s[^>]*)?>/i.exec(html);
  if (root) {
    const at = root.index + root[0].length;
    return `${html.slice(0, at)}<head>${STYLE}</head>${html.slice(at)}`;
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>${html}</body></html>`;
}

// Sets `html` (a whole document or a body fragment) as the page's content, as page.setContent
// does, in the test font, and resolves once the font has loaded (document.fonts.ready).
export async function setFixture(page: Page, html: string): Promise<void> {
  await page.setContent(withTestFont(html));
  await page.evaluate(async (family) => {
    await document.fonts.load(`16px "${family}"`);
    await document.fonts.ready;
  }, TEST_FONT);
}
