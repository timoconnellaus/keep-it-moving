import { readFileSync, writeFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { test } from "@playwright/test";
import { machineryText } from "./machinery-text.js";

// The factory's screen checks (.factory/roles/design.md), run after every scene of a walkthrough
// (factory-scene.ts) and on `factory browser e2e … --checks` (FACTORY_CHECKS=1). Each scene leaves
// a screenshot, its visible text and the findings in the test's output folder
// (test-results/<test>-<project>/scene-<n>-<width>.png, .txt and .json), which the walkthrough
// copies for the design check. A finding fails the scene, naming it, so the builder sees exactly
// what to fix. Only a factory item changes these files (.factory/config.mjs, screens.checks).

export const checksOn = () =>
  process.env.FACTORY_VIDEO === "1" || process.env.FACTORY_CHECKS === "1";

const consoleErrors = new WeakMap<Page, string[]>();

// Start collecting console errors for a page (once).
export function watchConsole(page: Page) {
  if (consoleErrors.has(page)) return;
  const errors: string[] = [];
  consoleErrors.set(page, errors);
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
}

type Layout = {
  sidewaysScroll: number;
  clipped: string[];
  smallTargets: { name: string; part: string; w: number; h: number }[];
};

// Runs in the page: what doesn't fit at this width.
function probeLayout(): Layout {
  const name = (el: Element) =>
    (
      el.getAttribute("aria-label") ||
      (el as HTMLElement).innerText ||
      el.getAttribute("title") ||
      el.tagName.toLowerCase()
    )
      .trim()
      .slice(0, 60);
  // Seen by a sighted user: not hidden, and not clipped away for screen readers only.
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false;
    for (
      let e: Element | null = el;
      e && e !== document.body;
      e = e.parentElement
    ) {
      const s = getComputedStyle(e);
      if (
        s.visibility === "hidden" ||
        s.display === "none" ||
        s.opacity === "0"
      )
        return false;
      if (s.clip.startsWith("rect(") || s.clipPath.startsWith("inset(50%"))
        return false;
    }
    return true;
  };
  const doc = document.scrollingElement ?? document.documentElement;
  const clipped: string[] = [];
  for (const el of document.querySelectorAll<HTMLElement>("body *")) {
    if (el.id === "factory-caption" || !visible(el)) continue;
    const s = getComputedStyle(el);
    const hasText = [...el.childNodes].some(
      (n) => n.nodeType === 3 && n.textContent?.trim(),
    );
    if (
      hasText &&
      s.overflowX !== "visible" &&
      s.overflowX !== "auto" &&
      s.overflowX !== "scroll" &&
      s.textOverflow !== "ellipsis" &&
      el.scrollWidth > el.clientWidth + 1
    )
      clipped.push(name(el));
  }
  const smallTargets: Layout["smallTargets"] = [];
  const targets = [
    ...document.querySelectorAll(
      "a[href], button, input, select, textarea, [role=button], [role=link], [role=tab], [role=checkbox], [role=switch]",
    ),
  ].filter(visible);
  const rects = targets.map((el) => el.getBoundingClientRect());
  // WCAG 2.5.8's spacing exception: an undersized target passes when a 24px circle on its centre
  // touches no other target (and no other undersized target's circle).
  const small = (r: DOMRect) => r.width < 24 || r.height < 24;
  const centre = (r: DOMRect) =>
    [r.left + r.width / 2, r.top + r.height / 2] as const;
  const distance = (x: number, y: number, r: DOMRect) =>
    Math.hypot(
      Math.max(r.left - x, 0, x - r.right),
      Math.max(r.top - y, 0, y - r.bottom),
    );
  const spaced = (i: number) => {
    const [x, y] = centre(rects[i]!);
    return rects.every((r, j) => {
      const a = targets[i]!;
      const b = targets[j]!;
      if (j === i || b.contains(a) || a.contains(b)) return true;
      if (small(r)) {
        const [x2, y2] = centre(r);
        return Math.hypot(x - x2, y - y2) >= 24;
      }
      return distance(x, y, r) >= 12;
    });
  };
  for (const [i, el] of targets.entries()) {
    // Links inside a sentence are exempt (WCAG 2.5.8).
    if (el.tagName === "A" && getComputedStyle(el).display === "inline")
      continue;
    const r = rects[i]!;
    if (small(r) && !spaced(i))
      smallTargets.push({
        name: name(el),
        part:
          el.getAttribute("type") === "checkbox"
            ? "checkbox"
            : el.tagName.toLowerCase(),
        w: Math.round(r.width),
        h: Math.round(r.height),
      });
  }
  return {
    sidewaysScroll: Math.max(0, doc.scrollWidth - window.innerWidth),
    clipped,
    smallTargets,
  };
}

// A screen may scroll inside its own panel, so a full-page screenshot can stop at the first
// screen. Take the first screen, then page down the largest scrolling panel (at most 4 pictures).
async function picture(page: Page, path: (part: string) => string) {
  await page.screenshot({ path: path("") });
  const pages = await page.evaluate(() => {
    // The document itself, or the largest scrolling panel that isn't navigation.
    let best: HTMLElement | null = null;
    const doc = document.scrollingElement as HTMLElement | null;
    if (doc && doc.scrollHeight > window.innerHeight + 4) best = doc;
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      const s = getComputedStyle(el);
      if (
        !/(auto|scroll)/.test(s.overflowY) ||
        el.scrollHeight <= el.clientHeight + 4
      )
        continue;
      if (el.closest("nav, aside, [role=listbox], [role=menu]")) continue;
      if (
        !best ||
        el.clientHeight * el.clientWidth > best.clientHeight * best.clientWidth
      )
        best = el;
    }
    if (!best) return 0;
    best.setAttribute("data-factory-scroller", "");
    return Math.min(3, Math.ceil(best.scrollHeight / best.clientHeight) - 1);
  });
  for (let n = 1; n <= pages; n++) {
    await page.evaluate((n) => {
      const el = document.querySelector<HTMLElement>("[data-factory-scroller]");
      if (el) el.scrollTop = n * el.clientHeight * 0.9;
    }, n);
    await page.waitForTimeout(150);
    await page.screenshot({ path: path(`-${String.fromCharCode(97 + n)}`) });
  }
  if (pages)
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("[data-factory-scroller]");
      if (el) {
        el.scrollTop = 0;
        el.removeAttribute("data-factory-scroller");
      }
    });
}

// kim says it is loading in words ("Loading…", "Loading interview…") or marks a part busy.
const BUSY = '[aria-busy="true"]';
const LOADING_WORDS = /^Loading\b[^\n]*…$/m;

// Problems already on main (factory-known.json), listed so they don't fail every item's
// walkthrough; each is a factory item to fix, and comes off the list when fixed. A finding is
// known when it contains every string in an entry's `match`.
const KNOWN: string[][] = (
  JSON.parse(
    readFileSync(new URL("./factory-known.json", import.meta.url), "utf8"),
  ) as { match: string[] }[]
).map((k) => k.match);

export async function checkScene(page: Page, example: string, n: number) {
  const info = test.info();
  // Check the screen as the person ends up seeing it, not while it loads.
  await page.waitForLoadState("networkidle").catch(() => {});
  const settled = await page
    .waitForFunction(
      ({ busy, words }) =>
        !document.querySelector(busy) &&
        !new RegExp(words, "m").test(document.body.innerText),
      { busy: BUSY, words: LOADING_WORDS.source },
      { timeout: 10_000 },
    )
    .then(() => true)
    .catch(() => false);
  // Let menus, dialogs and transitions finish opening or closing.
  await page
    .waitForFunction(
      () =>
        document
          .getAnimations()
          .every(
            (a) =>
              a.playState !== "running" ||
              a.effect?.getComputedTiming().iterations === Infinity,
          ),
      undefined,
      { timeout: 3_000 },
    )
    .catch(() => {});
  const width = page.viewportSize()?.width ?? 0;
  const base = `scene-${String(n).padStart(2, "0")}-${width}`;
  // Hide the caption so it isn't read or pictured as part of the screen.
  await page.evaluate(() => {
    const el = document.getElementById("factory-caption");
    if (el) el.style.display = "none";
  });
  const text = await page.locator("body").innerText();
  // The rules read each piece of text on its own, so words from neighbouring elements aren't
  // run together ("1 week" + "Open" is not "weekOpen").
  const pieces = await page.evaluate(() => {
    const out: string[] = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n.parentElement;
      const words = n.textContent?.trim();
      if (!el || !words || el.closest("script, style, #factory-caption"))
        continue;
      if (
        !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      )
        continue;
      out.push(words);
    }
    return out.join("\n");
  });
  await picture(page, (part) => info.outputPath(`${base}${part}.png`));

  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .exclude("#factory-caption")
    .analyze();
  const layout = await page.evaluate(probeLayout);
  const errors = consoleErrors.get(page)?.splice(0) ?? [];

  const all = [
    ...(settled
      ? []
      : ["loading: the screen was still loading after 10 seconds"]),
    ...machineryText(pieces).map(
      (f) => `machinery text: ${f.rule}: "${f.text}"`,
    ),
    ...axe.violations.flatMap((v) =>
      v.nodes.map(
        (x) =>
          `accessibility: ${v.id}: ${v.help}: ${x.html.replace(/\s+/g, " ").slice(0, 160)}`,
      ),
    ),
    ...(layout.sidewaysScroll
      ? [`layout: the page scrolls sideways by ${layout.sidewaysScroll}px`]
      : []),
    ...layout.clipped.map((c) => `layout: text is cut off: "${c}"`),
    ...layout.smallTargets.map(
      (t) =>
        `layout: too small to tap (${t.w}×${t.h}px, under 24px): ${t.part} "${t.name}"`,
    ),
    ...errors.map((e) => `console error: ${e.slice(0, 200)}`),
  ];
  const known = all.filter((f) =>
    KNOWN.some((m) => m.every((s) => f.includes(s))),
  );
  const findings = all.filter((f) => !known.includes(f));

  writeFileSync(info.outputPath(`${base}.txt`), `${example}\n\n${text}`);
  writeFileSync(
    info.outputPath(`${base}.json`),
    JSON.stringify({ example, width, findings, known }, null, 2),
  );
  await page.evaluate(() => {
    const el = document.getElementById("factory-caption");
    if (el) el.style.display = "";
  });
  if (findings.length)
    throw new Error(
      `Screen checks, "${example}" at ${width}px:\n- ${findings.join("\n- ")}`,
    );
}
