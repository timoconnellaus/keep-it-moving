import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// i146: the session page journey measures with the shared helper, which reads both boxes at once.

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("the session page journey measures both elements in one read", () => {
  it("imports below and inside from the shared helper e2e/measure.ts", () => {
    const spec = read("e2e/session-page.spec.ts");
    const imports = [
      ...spec.matchAll(
        /import\s*\{([^}]*)\}\s*from\s*["']\.\/measure(\.js)?["']/g,
      ),
    ]
      .map((m) => m[1])
      .join(",");
    expect(imports).toMatch(/\bbelow\b/);
    expect(imports).toMatch(/\binside\b/);
  });

  it("keeps no two-read below or inside of its own", () => {
    const spec = read("e2e/session-page.spec.ts");
    expect(spec).not.toMatch(/function\s+(below|inside)\s*\(/);
    expect(spec).not.toMatch(/const\s+(below|inside)\s*=/);
  });

  it("the shared helper reads the boxes in the page, not with a boundingBox call per element", () => {
    const helper = read("e2e/measure.ts");
    expect(helper).toMatch(
      /export\s+(async\s+)?function\s+below\b|export\s+const\s+below\b/,
    );
    expect(helper).toMatch(
      /export\s+(async\s+)?function\s+inside\b|export\s+const\s+inside\b/,
    );
    expect(helper).toMatch(/\.evaluate\(/);
    expect(helper).not.toMatch(/\.boundingBox\(/);
  });
});
