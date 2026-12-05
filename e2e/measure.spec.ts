import { expect, test } from "@playwright/test";
import { setFixture } from "./fixture.js";
import { below, inside } from "./measure.js";

// The shared layout checks (e2e/measure.ts) read both elements in one frame, so a page that
// never stops scrolling can't pull them apart, and a real overlap or spill still fails.
const block = (id: string, style: string) =>
  `<div id="${id}" style="position:absolute;${style}">${id}</div>`;

const PAGE = `<body style="margin:0;height:4000px">
${block("upper", "top:600px;left:20px;width:200px;height:40px")}
${block("lower", "top:640px;left:20px;width:200px;height:40px")}
${block("overlapping", "top:620px;left:240px;width:100px;height:40px")}
<div id="frame" style="position:absolute;top:700px;left:20px;width:300px;height:100px">
${block("within", "top:10px;left:10px;width:100px;height:40px")}
${block("over-top", "top:-10px;left:120px;width:50px;height:40px")}
${block("over-bottom", "top:80px;left:180px;width:50px;height:40px")}
${block("over-right", "top:10px;left:280px;width:50px;height:40px")}
</div>
<div id="hidden" style="display:none">hidden</div>
</body>`;

test(
  "layout checks hold on a page that never stops scrolling",
  { tag: "@phone" },
  async ({ page }) => {
    await setFixture(page, PAGE);
    // The wrap stays well short of the bottom, at phone width too.
    await page.evaluate(() => {
      let y = 0;
      setInterval(() => window.scrollTo(0, (y = (y + 37) % 500)), 0);
    });
    await page.waitForFunction(() => window.scrollY > 0);
    const at = (id: string) => page.locator(`#${id}`);

    await test.step("what sits right passes, every time", async () => {
      for (let i = 0; i < 20; i++) {
        await below(at("upper"), at("lower"));
        await inside(at("within"), at("frame"));
      }
    });

    await test.step("an overlap and a wrong order fail", async () => {
      await expect(below(at("upper"), at("overlapping"))).rejects.toThrow();
      await expect(below(at("lower"), at("upper"))).rejects.toThrow();
    });

    await test.step("a spill past the top, bottom or right fails", async () => {
      for (const id of ["over-top", "over-bottom", "over-right"])
        await expect(inside(at(id), at("frame"))).rejects.toThrow();
    });

    await test.step("an element that isn't rendered fails", async () => {
      await expect(below(at("upper"), at("hidden"))).rejects.toThrow();
      await expect(inside(at("hidden"), at("frame"))).rejects.toThrow();
    });
  },
);
