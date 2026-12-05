// The "more questions below" tests hold on a slow machine, where the scroll watcher is set up
// after the question cards are already on screen (GitHub issue #159).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

type Result = {
  title: string;
  ancestorTitles: string[];
  status: string;
  failureMessages: string[];
};

const POINTS =
  "points to open questions below the fold and scrolls to the next one";

function runNavigation(config: string | null): Result[] {
  const out = join(mkdtempSync(join(tmpdir(), "factory-i159-")), "report.json");
  const args = ["vitest", "run"];
  if (config) args.push("--config", config);
  else args.push("tests/ui.test.tsx");
  args.push(
    "-t",
    "question navigation",
    "--reporter=json",
    `--outputFile=${out}`,
  );
  const run = spawnSync("npx", args, {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env, CI: "" },
  });
  const report = JSON.parse(readFileSync(out, "utf8")) as {
    testResults: { assertionResults: Result[] }[];
  };
  const results = report.testResults
    .flatMap((file) => file.assertionResults)
    .filter((r) => r.ancestorTitles.includes("question navigation"));
  if (!results.length)
    throw new Error(
      `no question navigation tests ran:\n${run.stdout}\n${run.stderr}`,
    );
  return results;
}

const failures = (results: Result[]) =>
  results
    .filter((r) => r.status !== "passed")
    .map((r) => `${r.title}: ${r.status}\n${r.failureMessages.join("\n")}`);

describe("factory-i159: question navigation on a slow machine", () => {
  it("given the scroll watcher is set up after the cards show, the 'more questions below' test still passes", () => {
    const results = runNavigation("tests/factory-i159.vitest.config.ts");
    const points = results.find((r) => r.title === POINTS);
    expect(points, "the test is still there under its name").toBeDefined();
    expect(points!.failureMessages.join("\n")).not.toMatch(
      /Cannot read properties of undefined/,
    );
    expect(points!.status).toBe("passed");
  }, 180_000);

  it("given the scroll watcher is set up late, every question navigation test passes", () => {
    const results = runNavigation("tests/factory-i159.vitest.config.ts");
    expect(results.length).toBeGreaterThanOrEqual(4);
    expect(failures(results)).toEqual([]);
  }, 180_000);

  it("given the watcher is set up at once, as today, every question navigation test still passes", () => {
    const results = runNavigation(null);
    expect(results.some((r) => r.title === POINTS)).toBe(true);
    expect(failures(results)).toEqual([]);
  }, 180_000);
});
