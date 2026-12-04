import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// i145: one committed test font under e2e/, and lint fails an e2e spec that names a system font.

const REPO = fileURLToPath(new URL("..", import.meta.url));
const eslint = new ESLint({ cwd: REPO });

async function restricted(code: string, filePath: string) {
  const [result] = await eslint.lintText(code, {
    filePath: join(REPO, filePath),
  });
  return result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
}

const SPEC = "e2e/probe-factory-i145.spec.ts";

describe(
  "lint fails an e2e spec that names a system font",
  { timeout: 60_000 },
  () => {
    it("Given a spec whose fixture CSS in a string names sans-serif, when it is linted, then it fails with a message naming setFixture", async () => {
      const found = await restricted(
        `export const html = "<style>body { margin: 0; font: 16px/32px sans-serif }</style>";\n`,
        SPEC,
      );
      expect(found.length).toBeGreaterThan(0);
      expect(found[0].severity).toBe(2);
      expect(found[0].message).toContain("setFixture");
    });

    it("Given a spec whose fixture CSS in a template literal names system-ui, when it is linted, then it fails naming setFixture", async () => {
      const found = await restricted(
        "const body = 'x';\nexport const html = `<body style=\"margin:0;font:16px/1.5 system-ui\">${body}</body>`;\n",
        SPEC,
      );
      expect(found.length).toBeGreaterThan(0);
      expect(found[0].severity).toBe(2);
      expect(found[0].message).toContain("setFixture");
    });

    it.each(["serif", "monospace"])(
      "Given a spec whose fixture CSS names %s, when it is linted, then it fails",
      async (family) => {
        const found = await restricted(
          `export const css = "p { font-family: ${family} }";\n`,
          SPEC,
        );
        expect(found.length).toBeGreaterThan(0);
        expect(found[0].severity).toBe(2);
        expect(found[0].message).toContain("setFixture");
      },
    );

    it("Given a spec in a folder under e2e/, when its fixture names sans-serif, then it fails too", async () => {
      const found = await restricted(
        `export const css = "body { font: 14px sans-serif }";\n`,
        "e2e/nested/probe-factory-i145.spec.ts",
      );
      expect(found.length).toBeGreaterThan(0);
    });

    it("Given a spec whose fixture sets only size and line height, when it is linted, then the rule finds nothing", async () => {
      const found = await restricted(
        `export const html = "<style>body { margin: 0; font-size: 16px; line-height: 32px }</style><ul><li>Write the plan</li></ul><p>Waiting for your reply</p>";\n`,
        SPEC,
      );
      expect(found).toEqual([]);
    });

    it("Given a file outside the e2e specs naming sans-serif, when it is linted, then this rule does not fail it", async () => {
      const found = await restricted(
        `export const css = "body { font: 14px sans-serif }";\n`,
        "scripts/probe-factory-i145.mjs",
      );
      expect(found).toEqual([]);
    });

    it("Given the repository's own e2e specs, when they are linted, then none fails the rule", async () => {
      const results = await eslint.lintFiles(["e2e/**/*.spec.ts"]);
      const bad = results.flatMap((r) =>
        r.messages
          .filter((m) => m.ruleId === "no-restricted-syntax")
          .map((m) => `${relative(REPO, r.filePath)}:${m.line} ${m.message}`),
      );
      expect(bad).toEqual([]);
    });
  },
);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name.startsWith(".") || name === "node_modules") return [];
    const full = join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

describe("one committed test font", { timeout: 60_000 }, () => {
  const fonts = files(join(REPO, "e2e")).filter((f) =>
    /\.(woff2?|ttf|otf)$/i.test(f),
  );

  it("Given the e2e folder, then it holds exactly one font file, and a small one", () => {
    expect(fonts.map((f) => relative(REPO, f))).toHaveLength(1);
    expect(statSync(fonts[0]).size).toBeLessThan(200 * 1024);
    expect(statSync(fonts[0]).size).toBeGreaterThan(0);
  });

  it("Given the committed font, then its licence sits beside it", () => {
    expect(fonts).toHaveLength(1);
    const dir = join(fonts[0], "..");
    const licences = readdirSync(dir).filter((f) => /licen[cs]e|ofl/i.test(f));
    expect(licences.length).toBeGreaterThan(0);
    expect(
      readFileSync(join(dir, licences[0]), "utf8").trim().length,
    ).toBeGreaterThan(0);
  });
});

describe("the contract brief names the helper", { timeout: 60_000 }, () => {
  it("Given the contract's role brief, then it names setFixture for scenarios that set their own HTML", () => {
    const brief = join(REPO, ".factory/roles/contract.md");
    expect(existsSync(brief)).toBe(true);
    expect(readFileSync(brief, "utf8").includes("setFixture")).toBe(true);
  });
});
