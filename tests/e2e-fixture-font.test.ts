import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import { TEST_FONT, withTestFont } from "../e2e/fixture.js";

// e2e fixtures render in one committed test font (e2e/fixture.ts), and lint fails an e2e spec
// whose own HTML names a system font, which is a different font on macOS and on CI's Linux.
const REPO = fileURLToPath(new URL("..", import.meta.url));
const eslint = new ESLint({ cwd: REPO });
const lint = async (code: string, file: string) => {
  const [r] = await eslint.lintText(code, { filePath: join(REPO, file) });
  return r!.messages.filter((m) => m.ruleId === "no-restricted-syntax");
};

describe("lint on e2e specs", () => {
  for (const font of ["sans-serif", "serif", "monospace", "system-ui"]) {
    it(`fails ${font} in a spec's string or template literal, naming setFixture`, async () => {
      const string = await lint(
        `export const css = "body { font: 16px/20px ${font} }";\n`,
        "e2e/x.spec.ts",
      );
      expect(string).toHaveLength(1);
      expect(string[0]!.severity).toBe(2);
      expect(string[0]!.message).toContain("setFixture");
      const template = await lint(
        "const n = 16;\nexport const css = `body { font: ${n}px " +
          font +
          " }`;\n",
        "e2e/nested/y.spec.ts",
      );
      expect(template).toHaveLength(1);
      expect(template[0]!.message).toContain("setFixture");
    });
  }

  it("leaves files that aren't e2e specs alone, and a spec without a system font", async () => {
    const code = 'export const css = "font: 16px system-ui, sans-serif";\n';
    expect(await lint(code, "e2e/factory-scene.ts")).toEqual([]);
    expect(await lint(code, "tests/x.test.ts")).toEqual([]);
    expect(
      await lint('export const css = "font-size: 16px";\n', "e2e/x.spec.ts"),
    ).toEqual([]);
  });
});

describe("the committed test font", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      if (name.startsWith(".")) return [];
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : [path];
    });

  it("is one small font file under e2e/, with its licence beside it", () => {
    const fonts = files(join(REPO, "e2e")).filter((f) =>
      /\.(woff2?|ttf|otf)$/i.test(f),
    );
    expect(fonts.map((f) => relative(REPO, f))).toHaveLength(1);
    expect(statSync(fonts[0]!).size).toBeLessThan(200 * 1024);
    const dir = join(fonts[0]!, "..");
    const licence = readdirSync(dir).find((n) => /LICENSE|LICENCE|OFL/.test(n));
    expect(licence).toBeDefined();
    expect(readFileSync(join(dir, licence!), "utf8")).toContain(
      "SIL Open Font License",
    );
  });

  it("is embedded as a data URL in a whole document's head, or around a fragment", () => {
    const doc = withTestFont(
      '<!doctype html><html lang="en"><head><title>Scene</title></head><body><p>Hi</p></body></html>',
    );
    expect(doc).toMatch(
      /^<!doctype html><html lang="en"><head><style>@font-face\{font-family:"Inter";src:url\(data:font\/woff2;base64,/,
    );
    expect(doc).toContain("<title>Scene</title></head><body><p>Hi</p></body>");
    const fragment = withTestFont("<p>Hi</p>");
    expect(fragment).toContain(`font-family:"${TEST_FONT}"`);
    expect(fragment).toMatch(/<body><p>Hi<\/p><\/body><\/html>$/);
    expect(fragment).not.toMatch(/url\((?!data:)/);
  });
});

describe("e2e specs", () => {
  it("set their own HTML only through setFixture", () => {
    const dir = join(REPO, "e2e");
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".spec.ts")))
      expect(readFileSync(join(dir, name), "utf8"), name).not.toContain(
        ".setContent(",
      );
  });
});
