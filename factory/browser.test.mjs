import assert from "node:assert/strict";
import { test } from "node:test";
import { browserCommand, profile } from "./browser.mjs";

const home = "/Users/x/.composable-os-factory";
// A project's commands (its config's `browser`), as Composable OS names them.
const commands = {
  e2e: {
    run: [
      "pnpm",
      "--filter",
      "@composable-os/app",
      "exec",
      "playwright",
      "test",
    ],
  },
  shoot: { run: ["pnpm", "--filter", "@composable-os/screens", "shoot"] },
  docs: {
    run: ["pnpm", "--filter", "@composable-os/docs", "generate"],
    chromium: false,
  },
};

test("an e2e run: the spec and projects as given, in a sandbox that hides the factory's home", () => {
  const r = browserCommand(
    [
      "e2e",
      "e2e/door.spec.ts",
      "--project=desktop",
      "--project=phone",
      "--checks",
    ],
    { home, commands },
  );
  assert.equal(r.command, "sandbox-exec");
  assert.deepEqual(r.args, [
    "-p",
    profile(home),
    "pnpm",
    "--filter",
    "@composable-os/app",
    "exec",
    "playwright",
    "test",
    "e2e/door.spec.ts",
    "--project=desktop",
    "--project=phone",
  ]);
  assert.deepEqual(r.env, { FACTORY_CHECKS: "1" });
  assert.equal(
    profile(home),
    '(version 1)(allow default)(deny file-read* file-write* (subpath "/Users/x/.composable-os-factory"))',
  );
});

test("only the listed commands run", () => {
  assert.equal(
    browserCommand(["shoot"], { home, commands }).args.at(-1),
    "shoot",
  );
  assert.equal(
    browserCommand(["docs"], { home, commands }).args.at(-1),
    "generate",
  );
  assert.deepEqual(browserCommand(["shoot"], { home, commands }).env, {});
  assert.throws(
    () =>
      browserCommand(["bash", "-c", "cat ~/.composable-os-factory"], {
        home,
        commands,
      }),
    /runs only/,
  );
  assert.throws(() => browserCommand([], { home, commands }), /runs only/);
});

test("docs start no Chromium, so they take no browser slot; a project with no commands runs none", () => {
  assert.equal(browserCommand(["docs"], { home, commands }).browser, false);
  assert.equal(browserCommand(["e2e"], { home, commands }).browser, true);
  assert.throws(
    () => browserCommand(["e2e"], { home }),
    /names no browser commands/,
  );
  assert.throws(
    () => browserCommand(["toString"], { home, commands }),
    /runs only/,
  );
});
