// Issue #94: a failing scenario run shows the test runner's failures first, without the web
// server's lines.
import assert from "node:assert/strict";
import { test } from "node:test";
import { failureReport, serverDidNotStart } from "./scenarios.mjs";

const server = (n, from = 0) =>
  Array.from(
    { length: n },
    (_, k) =>
      `[WebServer] ${from + k} Better Auth Base URL is not set (line ${from + k})`,
  );

// Playwright's list reporter: progress lines, then each failure, then the summary.
function playwright({ failures = 3, noise = 2000 }) {
  const lines = [
    "Running 5 tests using 1 worker",
    ...server(noise / 2),
    "  ✓  1 [desktop] › e2e/factory-s9-1.spec.ts:4:3 › signs in (2.1s)",
  ];
  for (let n = 1; n <= failures; n++)
    lines.push(
      `  ✘  ${n + 1} [desktop] › e2e/factory-s9-1.spec.ts:${n * 10}:3 › example ${n} (5.0s)`,
    );
  lines.push(...server(noise / 2, noise / 2), "");
  for (let n = 1; n <= failures; n++)
    lines.push(
      `  ${n}) [desktop] › e2e/factory-s9-1.spec.ts:${n * 10}:3 › example ${n} ───────────────────────`,
      "",
      `    Error: expect(locator).toHaveText(expected) failed for example ${n}`,
      "",
      `    Expected: "Ada ${n}"`,
      `    Received: "raw-id-${n}"`,
      "[WebServer] a line in the middle of a failure",
      "",
      `      at /repo/e2e/factory-s9-1.spec.ts:${n * 10 + 2}:20`,
      "",
    );
  lines.push(
    `  ${failures} failed`,
    ...Array.from(
      { length: failures },
      (_, k) =>
        `    [desktop] › e2e/factory-s9-1.spec.ts:${(k + 1) * 10}:3 › example ${k + 1}`,
    ),
    "  1 passed (30.0s)",
  );
  return {
    command: "pnpm exec playwright test e2e/factory-s9-1.spec.ts",
    exit: 1,
    output: lines.join("\n"),
  };
}

test("1. Given a playwright step that failed with 3 tests and 2,000 web server lines, then the report starts with the 3 failures (title, error, location) and leaves out every web server line, saying how many", () => {
  const report = failureReport(playwright({ failures: 3, noise: 2000 }));
  assert.doesNotMatch(report, /\[WebServer\]/);
  assert.match(report, /2003 web server lines left out/);
  const lines = report.split("\n");
  assert.match(lines[0], /^The step that failed: pnpm exec playwright/);
  assert.match(lines[1], /The test runner's failures \(3\)/);
  // The failures come before anything else the step printed.
  const firstFailure = report.indexOf("1) [desktop]");
  assert.ok(
    firstFailure > 0 && firstFailure < report.indexOf("Running 5 tests"),
  );
  for (let n = 1; n <= 3; n++) {
    assert.match(
      report,
      new RegExp(
        `${n}\\) \\[desktop\\] › e2e/factory-s9-1\\.spec\\.ts:${n * 10}:3 › example ${n}$`,
        "m",
      ),
    );
    assert.match(report, new RegExp(`failed for example ${n}`));
    assert.match(
      report,
      new RegExp(`at /repo/e2e/factory-s9-1\\.spec\\.ts:${n * 10 + 2}:20`),
    );
  }
  assert.ok(report.length < 3000, `the report is ${report.length} characters`);
});

test("2. Given the web server itself failed to start, then its last 40 lines are shown", () => {
  const output = [
    ...server(500),
    "Error: Timed out waiting 120000ms from config.webServer.",
    "",
    "  1 error was not a part of any test, see above for details",
  ].join("\n");
  const failure = { command: "pnpm exec playwright test", exit: 1, output };
  assert.ok(serverDidNotStart(output));
  const report = failureReport(failure);
  assert.match(report, /The web server didn't start/);
  const shown = report.split("\n").filter((l) => l.startsWith("[WebServer]"));
  assert.equal(shown.length, 40);
  assert.match(shown[0], /line 460\)/);
  assert.match(shown[39], /line 499\)/);
  assert.match(report, /Timed out waiting 120000ms from config\.webServer/);
  assert.match(report, /Its last 40 lines \(460 before them left out\)/);
});

test("2b. A web server whose process couldn't start counts too; a step that only mentions the config does not", () => {
  assert.ok(
    serverDidNotStart(
      "Error: Process from config.webServer was not able to start. Exit code: 1",
    ),
  );
  assert.ok(
    serverDidNotStart("Error: Process from config.webServer exited early."),
  );
  assert.ok(!serverDidNotStart("see config.webServer in playwright.config.ts"));
});

test("3. Given a node or vitest step, then the report is unchanged: its whole output after the step", () => {
  const output = [
    " FAIL  test/factory-s9-2.test.ts > adds a client",
    "AssertionError: expected 'raw' to be 'Ada'",
    " ❯ test/factory-s9-2.test.ts:12:5",
    " Test Files  1 failed (1)",
  ].join("\n");
  const report = failureReport({ command: "npx vitest run", exit: 1, output });
  assert.equal(
    report,
    [
      "The step that failed: npx vitest run (exit 1)",
      "Its whole output:",
      "",
      output,
    ].join("\n"),
  );
});
