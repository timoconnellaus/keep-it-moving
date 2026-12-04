import { existsSync, readdirSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { checksOn } from "./factory-checks.js";
import { scene } from "./factory-scene.js";

// The factory's screen checks on kim's e2e (e2e/factory-scene.ts, factory-checks.ts): a scene is
// a plain step, and in a walkthrough or a `--checks` run (FACTORY_CHECKS=1) it leaves a picture,
// its words and its findings, and fails on a finding, naming it.
const page = (body: string) =>
  `<!doctype html><html lang="en"><head><title>Scene</title></head><body><main>${body}</main></body></html>`;

test(
  "a scene is pictured and checked",
  { tag: "@phone" },
  async ({ page: p }) => {
    const width = p.viewportSize()!.width;
    const file = (n: number, ext: string) =>
      test.info().outputPath(`scene-0${n}-${width}.${ext}`);

    await scene(p, "A clean screen", async () => {
      await p.setContent(
        page("<h1>Plan the launch</h1><p>Wednesday, 3 December</p>"),
      );
    });
    if (checksOn()) {
      expect(existsSync(file(1, "png"))).toBe(true);
      expect(readFileSync(file(1, "txt"), "utf8")).toContain("Plan the launch");
      const json = JSON.parse(readFileSync(file(1, "json"), "utf8"));
      expect(json).toEqual({
        example: "A clean screen",
        width,
        findings: [],
        known: [],
      });
    } else {
      expect(existsSync(file(1, "json"))).toBe(false);
    }

    const machine = scene(p, "A screen that shows a key", async () => {
      await p.setContent(page("<h1>Plan the launch</h1><p>in_progress</p>"));
    });
    if (checksOn()) {
      await expect(machine).rejects.toThrow(
        'machinery text: a key in snake_case: "in_progress"',
      );
      const json = JSON.parse(readFileSync(file(2, "json"), "utf8"));
      expect(json.findings).toEqual([
        'machinery text: a key in snake_case: "in_progress"',
      ]);
    } else {
      await machine;
    }
  },
);

// A scene that should fail the checks with exactly these findings (and pass when they're off).
async function fails(
  p: import("@playwright/test").Page,
  example: string,
  body: string,
  findings: string[],
) {
  const run = scene(p, example, async () => {
    await p.setContent(page(body));
  });
  if (!checksOn()) return run;
  await expect(run).rejects.toThrow(findings[0]);
  const width = p.viewportSize()!.width;
  const files = readdirSync(test.info().outputPath()).filter(
    (f) => f.endsWith(`-${width}.json`) && f.startsWith("scene-"),
  );
  const json = JSON.parse(
    readFileSync(test.info().outputPath(files.sort().at(-1)!), "utf8"),
  );
  expect(json.findings).toEqual(findings);
}

const crumbs = (current: string) =>
  `<h1>Plan</h1><nav aria-label="Where you are" style="display:flex;width:200px"><a href="/" style="color:#333;flex:none;padding:6px 0">Home</a><span aria-current="page" style="overflow:hidden;white-space:nowrap">${current}</span></nav>`;

test(
  "links, crumbs and counts are checked",
  { tag: "@phone" },
  async ({ page: p }) => {
    await fails(
      p,
      "A link in the browser's blue",
      '<h1>Plan</h1><p><a href="/next">See the plan</a></p>',
      ['layout: a link in the browser\'s default colour: "See the plan"'],
    );
    await fails(
      p,
      "A visited link in the browser's purple",
      '<h1>Plan</h1><p><a href="/next" style="color:#551a8b">Seen before</a></p>',
      ['layout: a link in the browser\'s default colour: "Seen before"'],
    );
    await scene(p, "A styled link", async () => {
      await p.setContent(
        page(
          '<h1>Plan</h1><p style="color:#222"><a href="/next" style="color:inherit">See the plan</a></p>',
        ),
      );
    });
    const long = "Keep it moving's factory floor and every stage on it";
    await fails(p, "A cut-off current crumb", crumbs(long), [
      `layout: the current page's breadcrumb is cut off: "${long}"`,
    ]);
    await fails(
      p,
      "A cut-off current crumb behind an ellipsis",
      crumbs(
        `<span style="display:block;overflow:hidden;text-overflow:ellipsis">${long}</span>`,
      ),
      [`layout: the current page's breadcrumb is cut off: "${long}"`],
    );
    await scene(p, "A current crumb that fits", async () => {
      await p.setContent(page(crumbs("Floor")));
    });
    await fails(
      p,
      "A count of 1 with a plural",
      // React draws {built} of {total} steps built as four text nodes side by side.
      '<h1>Plan</h1><p id="count"></p><script>document.getElementById("count").append("0", " of ", "1", " steps built")</script>',
      ['machinery text: a plural after 1: "1 steps"'],
    );
    await scene(p, "A count of 1 in the singular", async () => {
      await p.setContent(page("<h1>Plan</h1><p>0 of 1 step built</p>"));
    });
  },
);

test("kim's home is checked", { tag: "@phone" }, async ({ page: p }) => {
  await scene(p, "The person opens kim", async () => {
    await p.goto("/");
    await expect(p.getByRole("heading").first()).toBeVisible();
  });
});
