import { expect, test, type Page } from "@playwright/test";
import { setFixture } from "./fixture.js";
import { below, inside } from "./measure.js";

// i146: the layout helpers read both elements' boxes in one read, so a page that scrolls while
// they measure (as the session page follows new lines) can't fail them, and a real overlap still
// does.

// A long page that never stops scrolling: every timer tick jumps the window 37px down, wrapping
// well short of the bottom (a phone without a viewport meta lays out 980px wide and scrolls less).
// Under two separate reads the second box is read after a jump, too high by the distance moved.
const scrolling = (blocks: string) =>
  `<style>html{scroll-behavior:auto}body{margin:0}#pad{height:4000px}</style>
<div style="height:300px"></div>${blocks}<div id="pad"></div>
<script>setInterval(() => window.scrollTo(0, (window.scrollY + 37) % 1200), 0);</script>`;

// The page is moving: its scroll position changes while the test watches.
async function isScrolling(p: Page) {
  const first = await p.evaluate(() => window.scrollY);
  await expect
    .poll(() => p.evaluate(() => window.scrollY), { timeout: 3_000 })
    .not.toBe(first);
  return true;
}

test(
  "the layout helpers measure both elements in one read",
  { tag: "@phone" },
  async ({ page: p }) => {
    test.setTimeout(120_000);

    await test.step("Given two blocks stacked with no gap on a still page, when below is checked, then it passes", async () => {
      await setFixture(
        p,
        `<div style="height:200px"></div><div id="a" style="height:40px">Write the plan</div><div id="b" style="height:40px">Run the tests</div><div style="height:2000px"></div>`,
      );
      await below(p.locator("#a"), p.locator("#b"));
    });

    await test.step("Given two blocks stacked with no gap on a page that scrolls the whole time, when below is checked again and again, then it passes every time", async () => {
      await setFixture(
        p,
        scrolling(
          `<div id="a" style="height:40px">Write the plan</div><div id="b" style="height:40px">Run the tests</div>`,
        ),
      );
      expect(await isScrolling(p)).toBe(true);
      for (let i = 0; i < 30; i++)
        await below(p.locator("#a"), p.locator("#b"));
    });

    await test.step("Given the lower block really overlaps the upper one by 20px on the scrolling page, when below is checked, then it fails", async () => {
      await setFixture(
        p,
        scrolling(
          `<div id="a" style="height:40px">Write the plan</div><div id="b" style="height:40px;margin-top:-20px">Run the tests</div>`,
        ),
      );
      expect(await isScrolling(p)).toBe(true);
      await expect(below(p.locator("#a"), p.locator("#b"))).rejects.toThrow();
    });

    await test.step("Given the lower block is really above the upper one, when below is checked, then it fails", async () => {
      await setFixture(
        p,
        `<div style="height:200px"></div><div id="b" style="height:40px">Run the tests</div><div id="a" style="height:40px">Write the plan</div>`,
      );
      await expect(below(p.locator("#a"), p.locator("#b"))).rejects.toThrow();
    });

    await test.step("Given an item inside its step's box on a page that scrolls the whole time, when inside is checked again and again, then it passes every time", async () => {
      await setFixture(
        p,
        scrolling(
          `<div id="outer" style="display:flow-root;height:120px;width:300px;padding:10px"><div id="inner" style="height:40px;width:200px;margin-top:70px">Make them fast</div></div>`,
        ),
      );
      expect(await isScrolling(p)).toBe(true);
      for (let i = 0; i < 30; i++)
        await inside(p.locator("#inner"), p.locator("#outer"));
    });

    await test.step("Given an item that runs out of the bottom of its step's box on the scrolling page, when inside is checked, then it fails", async () => {
      await setFixture(
        p,
        scrolling(
          `<div id="outer" style="display:flow-root;height:60px;width:300px;overflow:visible"><div id="inner" style="height:40px;width:200px;margin-top:40px">Make them fast</div></div>`,
        ),
      );
      expect(await isScrolling(p)).toBe(true);
      await expect(
        inside(p.locator("#inner"), p.locator("#outer")),
      ).rejects.toThrow();
    });

    await test.step("Given an item wider than its step's box, spilling out of its right edge, when inside is checked, then it fails", async () => {
      await setFixture(
        p,
        `<div style="height:200px"></div><div id="outer" style="display:flow-root;height:120px;width:200px"><div id="inner" style="height:40px;width:320px">Make them fast</div></div>`,
      );
      await expect(
        inside(p.locator("#inner"), p.locator("#outer")),
      ).rejects.toThrow();
    });

    await test.step("Given an item that starts above its step's box, when inside is checked, then it fails", async () => {
      await setFixture(
        p,
        `<div style="height:200px"></div><div id="outer" style="display:flow-root;height:120px;width:300px"><div id="inner" style="height:40px;width:200px;position:relative;top:-30px">Make them fast</div></div>`,
      );
      await expect(
        inside(p.locator("#inner"), p.locator("#outer")),
      ).rejects.toThrow();
    });
  },
);
