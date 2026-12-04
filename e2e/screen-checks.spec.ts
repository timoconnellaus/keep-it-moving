import { existsSync, readdirSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { setFixture } from "./fixture.js";
import { checkScene, checksOn } from "./factory-checks.js";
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
      await setFixture(
        p,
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
      await setFixture(p, page("<h1>Plan the launch</h1><p>in_progress</p>"));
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
    await setFixture(p, page(body));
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
      await setFixture(
        p,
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
      await setFixture(p, page(crumbs("Floor")));
    });
    await fails(
      p,
      "A count of 1 with a plural",
      // React draws {built} of {total} steps built as four text nodes side by side.
      '<h1>Plan</h1><p id="count"></p><script>document.getElementById("count").append("0", " of ", "1", " steps built")</script>',
      ['machinery text: a plural after 1: "1 steps"'],
    );
    await scene(p, "A count of 1 in the singular", async () => {
      await setFixture(p, page("<h1>Plan</h1><p>0 of 1 step built</p>"));
    });
  },
);

test("kim's home is checked", { tag: "@phone" }, async ({ page: p }) => {
  await scene(p, "The person opens kim", async () => {
    await p.goto("/");
    await expect(p.getByRole("heading").first()).toBeVisible();
  });
});

// Text over other text, and text out of its box (checkScene is called directly, so these run
// without FACTORY_CHECKS). The faults are what the session page's open step showed: a 32px row
// holding a three-line checklist, spilling over the row below. Every line is 32px, the row's height,
// so the paragraph sits on the checklist's second line whatever the platform's fonts.
const checklist = `
  <style>body { margin: 0; font-size: 16px; line-height: 32px }</style>
  <div style="display: inline-flex; height: 32px; align-items: flex-start">
    <ul style="margin: 0"><li>Read the brief</li><li>Write the plan</li><li>Ask the owner</li></ul>
  </div>
  <div><p style="margin: 0">Waiting for your reply</p></div>`;

async function findings(p: import("@playwright/test").Page, n: number) {
  const width = p.viewportSize()!.width;
  const file = test
    .info()
    .outputPath(`scene-${String(n).padStart(2, "0")}-${width}.json`);
  return (JSON.parse(readFileSync(file, "utf8")) as { findings: string[] })
    .findings;
}

test(
  "text over other text, or out of its box, fails the scene",
  { tag: "@phone" },
  async ({ page: p }) => {
    await setFixture(p, page(checklist));
    await expect(checkScene(p, "A checklist spills", 1)).rejects.toThrow(
      "layout: text overlaps other text:",
    );
    const one = await findings(p, 1);
    expect(one).toContainEqual(
      expect.stringMatching(
        /^layout: text overlaps other text: "(Read the brief|Write the plan|Ask the owner)" and "Waiting for your reply"$|^layout: text overlaps other text: "Waiting for your reply" and "(Read the brief|Write the plan|Ask the owner)"$/,
      ),
    );
    expect(one).toContainEqual(
      expect.stringMatching(
        /^layout: text spills out of its box: ".*Read the brief/,
      ),
    );

    await setFixture(
      p,
      page(
        `<div style="height: 20px">First line<br>Second line<br>Third line</div>`,
      ),
    );
    await expect(
      checkScene(p, "A box spills, nothing below", 2),
    ).rejects.toThrow('layout: text spills out of its box: "First line');
    expect(
      (await findings(p, 2)).filter((f) => f.includes("overlaps")),
    ).toEqual([]);

    await setFixture(
      p,
      page(
        `<div style="position: relative; height: 40px">
           <label style="position: absolute; top: 0">Your name</label>
           <label style="position: absolute; top: 4px">Your email</label>
         </div>`,
      ),
    );
    await expect(checkScene(p, "Stacked labels", 3)).rejects.toThrow(
      /layout: text overlaps other text: "Your (name|email)" and "Your (name|email)"/,
    );
  },
);

test(
  "layers, scrolling panels and nested text pass",
  { tag: "@phone" },
  async ({ page: p }) => {
    const lines = Array.from(
      { length: 40 },
      (_, i) => `<p>Answer number ${i + 1}</p>`,
    ).join("");
    const scenes: [string, string, (() => Promise<void>)?][] = [
      [
        "A sticky dock over a scrolled list",
        `${lines}<div style="position: sticky; bottom: 0; background: #fff"><p>Reply to the agent</p></div>`,
        async () => {
          await p.evaluate(() => window.scrollTo(0, 300));
        },
      ],
      [
        "A fixed header",
        `<header style="position: fixed; top: 0; left: 0; right: 0; background: #fff"><p>Keep it moving</p></header>${lines}`,
        async () => {
          await p.evaluate(() => window.scrollTo(0, 200));
        },
      ],
      [
        "An open menu",
        `<div style="position: relative"><button>Actions</button>
           <ul role="menu" style="position: absolute; top: 10px; margin: 0; background: #fff">
             <li role="menuitem">Rename</li><li role="menuitem">Delete</li></ul></div>
         <p>Under the menu</p><p>More under the menu</p>`,
      ],
      [
        "An open dialog",
        `<p>Behind the dialog</p><dialog open style="top: 0; margin: 0"><p>Are you sure?</p></dialog>`,
      ],
      [
        "An empty overflow and nested text",
        `<div style="height: 20px"><div style="height: 80px"></div></div>
         <p>Saved <strong>2 answers</strong></p>`,
      ],
      [
        "A scrolling panel",
        `<div tabindex="0" style="height: 120px; overflow: auto">${lines}</div><p>After the panel</p>`,
        async () => {
          await p.evaluate(() => {
            document.querySelector("div")!.scrollTop = 200;
          });
        },
      ],
    ];
    for (const [i, [example, body, act]] of scenes.entries()) {
      await setFixture(p, page(body));
      await act?.();
      await checkScene(p, example, i + 1);
      expect(await findings(p, i + 1)).toEqual([]);
    }
  },
);
