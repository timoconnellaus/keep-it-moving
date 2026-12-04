import { existsSync, readFileSync } from "node:fs";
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

test("kim's home is checked", { tag: "@phone" }, async ({ page: p }) => {
  await scene(p, "The person opens kim", async () => {
    await p.goto("/");
    await expect(p.getByRole("heading").first()).toBeVisible();
  });
});
