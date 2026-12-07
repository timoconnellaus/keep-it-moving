// kim's checks before built (.factory/config.mjs, `checks.built`; issue #100): typecheck, lint and
// `npm test`'s two halves (the engine's tests and vitest, each in a heavy slot and only when the
// branch changes what it covers: #215, #218), run by the engine under its checks sandbox, where the CLI tests can run
// (unlike a session's own sandbox, where tsx can't make its IPC pipe). Its refusal is the
// authority, and the builder's brief says so.
//
// The parts that start the checks' sandbox skip where it can't start (off macOS, or inside another
// sandbox: a session's, or the checks' own while they run this file). The part that runs the whole
// suite on a clean checkout takes about ten minutes, and would run itself from `npm test`: it runs
// only with KIM_CHECKS_SUITE=1 (`KIM_CHECKS_SUITE=1 node --test factory/kim-built-checks.test.mjs`).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canSandbox, checkRefusal, runChecks } from "./checks.mjs";
import { loadProject } from "./project.mjs";

const ROOT = join(import.meta.dirname, "..");
const sandbox = canSandbox()
  ? false
  : "the checks' sandbox can't start here (off macOS, or inside another sandbox)";
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

// A vitest test that starts kim's CLI (as the integration tests do) and then asserts something it
// never prints: the failure a check must catch.
const PLANTED = (
  tsx,
  cli,
) => `import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("starts the CLI and checks its help", () => {
  const out = execFileSync(process.execPath, [${JSON.stringify(tsx)}, ${JSON.stringify(cli)}, "help"], {
    encoding: "utf8",
    env: { ...process.env, KEEP_IT_MOVING_NO_AUTO_UPDATE: "1" },
  });
  expect(out).toContain("design pull");
  expect(out).toContain("a line kim never prints");
});
`;

test("kim's checks before built are typecheck and lint every time, and npm test's two halves in heavy slots", async () => {
  const { checks } = await loadProject(ROOT);
  const find = (words) => {
    const found = checks.built.filter((check) => check.run.includes(words));
    assert.equal(found.length, 1, words);
    return found[0];
  };
  for (const always of ["npm run typecheck", "npm run lint"]) {
    const check = find(always);
    assert.equal(check.paths, null, `${always} always runs`);
    assert.equal(check.slot, null, `${always} takes no slot`);
  }
  const engine = find("npm run test:factory");
  const vitest = find("vitest run");
  assert.equal(engine.slot, "heavy");
  assert.equal(vitest.slot, "heavy");
  // A change to the engine alone runs its tests, never vitest (and its Chrome).
  for (const file of ["factory/checks.mjs", ".factory/roles/builder.md"]) {
    assert.ok(engine.paths.test(file), `the engine's tests cover ${file}`);
    assert.ok(!vitest.paths.test(file), `vitest doesn't cover ${file}`);
  }
  // Anything else but prose runs vitest; package.json runs both.
  for (const file of [
    "src/cli.ts",
    "tests/hub.test.ts",
    "e2e/factory-scene.ts",
    "scripts/pack-cli.mjs",
    "vite.config.ts",
    "tsconfig.web.json",
    "package-lock.json",
    "skills/interviewer/SKILL.md",
  ])
    assert.ok(vitest.paths.test(file), `vitest covers ${file}`);
  assert.ok(engine.paths.test("package.json"));
  assert.ok(vitest.paths.test("package.json"));
  for (const file of ["README.md", "docs/factory.md"]) {
    assert.ok(!vitest.paths.test(file), `vitest doesn't cover ${file}`);
    assert.ok(
      !engine.paths.test(file),
      `the engine's tests don't cover ${file}`,
    );
  }
});

test("the builder's brief says the check before built is the authority, and its refusal a real failure", () => {
  const brief = readFileSync(join(ROOT, ".factory/roles/builder.md"), "utf8")
    .replace(/\s+/g, " ")
    .replace(/\*\*/g, "");
  assert.match(
    brief,
    /CLI tests failing in your session's own sandbox are expected/,
  );
  assert.match(brief, /authority/);
  assert.match(brief, /real failure/);
});

test(
  "under the checks' sandbox, a test that starts the CLI runs, and its broken assertion refuses the check with vitest's words",
  { skip: sandbox },
  () => {
    const dir = tmp("kim-planted");
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
    writeFileSync(
      join(dir, "planted.test.ts"),
      PLANTED(
        join(ROOT, "node_modules/tsx/dist/cli.mjs"),
        join(ROOT, "src/cli.ts"),
      ),
    );
    const check = { run: "npx vitest run --reporter=dot" };
    const failed = runChecks([check], { cwd: dir, home: tmp("kim-home") });
    assert.ok(failed, "the check fails");
    assert.equal(failed.check, check);
    // The CLI started: the first assertion passed, the second failed.
    assert.match(failed.output, /a line kim never prints/);
    assert.match(failed.output, /AssertionError|expected/);
    assert.doesNotMatch(failed.output, /EPERM|Operation not permitted/);
    const refusal = checkRefusal("built", failed);
    assert.match(refusal, /^built needs the project's checks to pass/);
    assert.match(refusal, /run: npx vitest run/);
  },
);

test("the factory's home stays hidden from a check", { skip: sandbox }, () => {
  const home = tmp("kim-home");
  writeFileSync(join(home, "secret"), "hidden\n");
  const read = runChecks(
    [{ run: `cat ${JSON.stringify(join(home, "secret"))}` }],
    {
      cwd: tmp("kim-ws"),
      home,
    },
  );
  assert.match(read?.output ?? "", /Operation not permitted/);
  const write = runChecks(
    [{ run: `echo x > ${JSON.stringify(join(home, "new"))}` }],
    {
      cwd: tmp("kim-ws"),
      home,
    },
  );
  assert.match(write?.output ?? "", /Operation not permitted/);
});

test(
  "on a clean checkout, every one of kim's checks passes, and a broken CLI assertion refuses vitest",
  {
    skip:
      sandbox ||
      (process.env.KIM_CHECKS_SUITE !== "1" &&
        "runs the whole suite twice (about twenty minutes): set KIM_CHECKS_SUITE=1"),
    timeout: 60 * 60_000,
  },
  async () => {
    const { checks } = await loadProject(ROOT);
    const dir = tmp("kim-clean");
    const archive = join(tmp("kim-archive"), "head.tar");
    execFileSync("git", ["archive", "-o", archive, "HEAD"], { cwd: ROOT });
    execFileSync("tar", ["-xf", archive, "-C", dir]);
    execFileSync("npm", ["ci", "--no-audit", "--no-fund"], {
      cwd: dir,
      stdio: "ignore",
    });
    const home = tmp("kim-home");
    const failed = runChecks(checks.built, { cwd: dir, home });
    assert.equal(failed, null, failed ? checkRefusal("built", failed) : "");

    mkdirSync(join(dir, "tests"), { recursive: true });
    writeFileSync(
      join(dir, "tests/planted.test.ts"),
      PLANTED(
        join(dir, "node_modules/tsx/dist/cli.mjs"),
        join(dir, "src/cli.ts"),
      ),
    );
    const vitest = checks.built.find((check) =>
      check.run.includes("vitest run"),
    );
    const refused = runChecks([vitest], { cwd: dir, home });
    assert.ok(refused, "vitest is refused");
    assert.match(refused.output, /a line kim never prints/);
    assert.match(checkRefusal("built", refused), /run: .*vitest run/);
  },
);
