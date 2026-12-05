// i100: kim's config runs npm test (with typecheck and lint) as a check before `built`, under the
// factory's checks sandbox, where the whole suite, the CLI tests and the engine's own tests
// included, passes on a clean checkout; a real failing assertion is refused with its own words.
//
// The runs under the sandbox take FACTORY_I100_SANDBOX=1 (the scenario run sets it). Without it
// they skip: inside `npm test` they would run the suite inside itself.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkRefusal, runChecks } from "./checks.mjs";
import { loadProject } from "./project.mjs";

const ROOT = join(import.meta.dirname, "..");
const sandboxed = {
  skip:
    (process.platform !== "darwin" && "needs macOS sandbox-exec") ||
    (process.env.FACTORY_I100_SANDBOX !== "1" &&
      "runs only in the item's scenario run (FACTORY_I100_SANDBOX=1)"),
};

// The factory's home as the checks hide it. The scenario run's checkout is itself under the real
// home, so a stand-in outside it takes its place, as an item's workspace is outside the real one.
const standInHome = () =>
  realpathSync(mkdtempSync(join(tmpdir(), "i100-home-")));

// The environment the checks get: this run's, without the switch, so the suite they run skips
// these tests instead of running itself again.
function checkEnv() {
  const env = { ...process.env };
  delete env.FACTORY_I100_SANDBOX;
  return env;
}

const runs = async () =>
  (await loadProject(ROOT)).checks.built.map((c) => c.run);

test("kim's config runs npm test's two halves, typecheck and lint before built", async () => {
  const P = await loadProject(ROOT);
  const all = await runs();
  assert.ok(all.length > 0, "kim's config has checks.built");
  for (const want of [
    "npm run test:factory",
    "vitest run",
    "npm run typecheck",
    "npm run lint",
  ])
    assert.ok(
      all.some((r) => r.includes(want)),
      `a check runs ${want} (checks: ${JSON.stringify(all)})`,
    );
  assert.equal(P.name, "keep-it-moving");
});

test("the builder's brief says the check before built is the authority over sandbox failures", () => {
  const brief = readFileSync(join(ROOT, ".factory/roles/builder.md"), "utf8");
  const flat = brief.replace(/\s+/g, " ");
  assert.match(
    flat,
    /CLI[^.]*sandbox|sandbox[^.]*CLI/i,
    "it says CLI tests fail in the session's sandbox",
  );
  assert.match(flat, /\bauthority\b/i, "it calls the check the authority");
  assert.match(flat, /real failure/i, "it says a refusal is a real failure");
});

test(
  "a deliberately broken assertion is refused by kim's vitest check, with its own words",
  sandboxed,
  async () => {
    const P = await loadProject(ROOT);
    const testChecks = P.checks.built
      .filter((c) => c.run.includes("vitest run"))
      .map((c) => ({ ...c, paths: null }));
    assert.equal(testChecks.length, 1, "one check runs vitest");
    const planted = join(ROOT, "tests", "factory-i100-planted.test.ts");
    writeFileSync(
      planted,
      `import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";

const tsx = new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url).pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;

test("a planted CLI test with a broken assertion", () => {
  const r = spawnSync(process.execPath, [tsx, cli, "--help"], { encoding: "utf8" });
  const pipe = /EPERM/.test(String(r.stderr)) ? "refused" : "ok";
  expect("cli started, pipe " + pipe).toBe("factory-i100-planted-marker");
});
`,
    );
    let failed;
    try {
      failed = runChecks(testChecks, {
        cwd: ROOT,
        home: standInHome(),
        env: checkEnv(),
      });
    } finally {
      rmSync(planted, { force: true });
    }
    assert.ok(failed, "the npm test check fails on the broken assertion");
    const words = checkRefusal("built", failed);
    assert.match(words, /built needs the project's checks to pass/);
    assert.match(words, /run: .*vitest run/);
    assert.match(
      words,
      /factory-i100-planted-marker/,
      "the assertion's words are shown",
    );
    assert.match(
      words,
      /cli started, pipe ok/,
      "the CLI started under the check's sandbox (tsx made its pipe)",
    );
  },
);

test("the factory's home stays hidden from a check", sandboxed, async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "i100-home-")));
  writeFileSync(join(home, "secret"), "factory-i100-hidden-marker\n");
  try {
    const failed = runChecks(
      [{ run: `cat ${JSON.stringify(join(home, "secret"))}` }],
      {
        cwd: ROOT,
        home,
        env: checkEnv(),
      },
    );
    assert.ok(failed, "reading the home fails under the check's sandbox");
    assert.doesNotMatch(failed.output, /factory-i100-hidden-marker/);
    assert.match(failed.output, /not permitted|denied/i);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test(
  "on a clean checkout, every one of kim's checks before built passes under the check's sandbox",
  sandboxed,
  async () => {
    const P = await loadProject(ROOT);
    assert.ok(P.checks.built.length > 0, "kim's config has checks.built");
    assert.ok(
      !existsSync(join(ROOT, "tests", "factory-i100-planted.test.ts")),
      "nothing planted is left",
    );
    const failed = runChecks(P.checks.built, {
      cwd: ROOT,
      home: standInHome(),
      env: checkEnv(),
    });
    assert.equal(
      failed,
      null,
      failed ? checkRefusal("built", failed) : "all pass",
    );
  },
);
