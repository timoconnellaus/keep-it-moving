import assert from "node:assert/strict";
import { test } from "node:test";
import { compoundCall, decide } from "./guard.mjs";

const HOME = "/Users/x/.composable-os-factory";
const state = (station) => ({
  items: { "s91-2": { id: "s91-2", station, worktree: "/w/factory-s91-2" } },
});
const call = (
  tool_name,
  tool_input,
  cwd = "/w/factory-s91-2/packages/core",
) => ({
  tool_name,
  tool_input,
  cwd,
});

test("a builder cannot read the hidden scenarios, by any tool", () => {
  for (const c of [
    call("Read", { file_path: `${HOME}/scenarios/s91-2/a.test.ts` }),
    call("Bash", { command: "cat ~/.composable-os-factory/scenarios/s91-2/*" }),
    call("Grep", { pattern: "x", path: HOME }),
    call("Read", { file_path: "/Users/x//.composable-os-factory//state.json" }),
  ])
    assert.match(decide(c, state("build"), HOME), /closed to the builder/);
});

test("the contract session writes the scenarios", () => {
  assert.equal(
    decide(
      call("Write", { file_path: `${HOME}/scenarios/s91-2/a.test.ts` }),
      state("contract"),
      HOME,
    ),
    null,
  );
});

test("the CI fixer cannot edit tests, but can edit code", () => {
  assert.match(
    decide(
      call("Edit", {
        file_path: "/w/factory-s91-2/packages/core/src/x.test.ts",
      }),
      state("ci-fix"),
      HOME,
    ),
    /may not change tests/,
  );
  assert.match(
    decide(
      call("Write", {
        file_path: "/w/factory-s91-2/apps/app/e2e/flow.spec.ts",
      }),
      state("ci-fix"),
      HOME,
    ),
    /may not change tests/,
  );
  assert.equal(
    decide(
      call("Edit", { file_path: "/w/factory-s91-2/packages/core/src/x.ts" }),
      state("ci-fix"),
      HOME,
    ),
    null,
  );
});

test("outside an item's workspace the guard does nothing", () => {
  assert.equal(
    decide(
      call("Read", { file_path: `${HOME}/state.json` }, "/Users/x/repo"),
      state("build"),
      HOME,
    ),
    null,
  );
});

test("no factory session may change its own Claude settings", () => {
  assert.match(
    decide(
      call("Write", {
        file_path: "/w/factory-s91-2/.claude/settings.local.json",
      }),
      state("build"),
      HOME,
    ),
    /own Claude settings/,
  );
});

test("a wildcard that reaches the home is refused, though it never names it", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const base = mkdtempSync(`${tmpdir()}/fh-`);
  const home = `${base}/.composable-os-factory`;
  mkdirSync(`${home}/scenarios/s91-2`, { recursive: true });
  writeFileSync(`${home}/scenarios/s91-2/a.test.ts`, "x");
  const wild = call("Bash", { command: `cat ${base}/.c*/sc*/s91-2/*` });
  assert.match(decide(wild, state("build"), home), /closed to the builder/);
  assert.equal(
    decide(
      call("Bash", { command: `ls ${base}/nothing*` }),
      state("build"),
      home,
    ),
    null,
  );
  assert.equal(
    decide(
      call("Bash", { command: "ls packages/*/src" }),
      state("build"),
      home,
    ),
    null,
  );
});

test("only a factory item may change the screen checks", () => {
  const state = (kind) => ({
    items: { x: { id: "x", kind, station: "build", worktree: "/w/x" } },
  });
  const edit = {
    tool_name: "Edit",
    cwd: "/w/x",
    tool_input: { file_path: "/w/x/apps/app/e2e/factory-known.json" },
  };
  const sh = (command) => ({
    tool_name: "Bash",
    cwd: "/w/x",
    tool_input: { command },
  });
  // The project's screen checks (its config's `screens.checks`), as Composable OS names them.
  const rules = {
    checks: {
      files:
        /apps\/app\/e2e\/(factory-checks\.ts|factory-scene\.ts|factory-known\.json|machinery-text\.ts)/,
      note: "apps/app/e2e/factory-*.ts, machinery-text.ts, factory-known.json",
    },
  };
  assert.match(decide(edit, state("step"), "/nowhere", rules), /factory item/);
  assert.match(
    decide(
      sh("echo '[]' > apps/app/e2e/factory-known.json"),
      state("step"),
      "/nowhere",
      rules,
    ),
    /factory item/,
  );
  assert.equal(
    decide(
      sh("cat apps/app/e2e/factory-known.json"),
      state("step"),
      "/nowhere",
      rules,
    ),
    null,
  );
  assert.equal(decide(edit, state("factory"), "/nowhere", rules), null);
  // A project with no screen checks guards none.
  assert.equal(decide(edit, state("step"), "/nowhere"), null);
});

test("the home is refused by its folder's name, whatever the project calls it", () => {
  const s = {
    items: { x: { id: "x", kind: "step", station: "build", worktree: "/w/x" } },
  };
  const bash = (command) => ({
    tool_name: "Bash",
    cwd: "/w/x",
    tool_input: { command },
  });
  assert.match(
    decide(bash("ls ../../.kim-factory/scenarios"), s, "/Users/x/.kim-factory"),
    /closed to the builder/,
  );
  assert.equal(
    decide(bash("ls ../../.composable-os-factory"), s, "/Users/x/.kim-factory"),
    null,
  );
});

test("factory and gh must be called plainly, so they run outside the sandbox", () => {
  assert.equal(compoundCall("factory retro x --cause y"), null);
  assert.equal(
    compoundCall('factory event x blocked --detail "a; b && c | d"'),
    null,
  );
  assert.equal(compoundCall("gh pr view 685 --json state"), null);
  assert.equal(compoundCall("git status && ls"), null);
  assert.match(
    compoundCall("cd /w; factory retro x --cause y"),
    /plain command/,
  );
  assert.match(compoundCall("gh pr checks 5 | grep fail"), /plain command/);
  assert.match(compoundCall("echo $(factory status)"), /plain command/);
  // #242: a backtick or $( even inside quotes runs the call sandboxed.
  assert.match(
    compoundCall('factory event x verify-fail --detail "the \\`kind\\` enum"'),
    /nothing was sent/i,
  );
  assert.match(
    compoundCall('factory event x blocked --detail "see $(date)"'),
    /without \$\(/,
  );
  assert.equal(
    compoundCall(
      "factory event x blocked --detail \"the 'kind' enum (line 467)\"",
    ),
    null,
  );
  assert.match(compoundCall("factory status > out.txt"), /plain command/);
});

test("a factory or gh call with a backtick is refused, naming --detail-file and --body-file (#189)", () => {
  const calls = [
    "factory event x verify-fail --summary s --detail `kind`",
    "factory event x verify-fail --summary s --detail 'the `kind` enum'",
    'factory event x verify-fail --summary s --detail "the \\`kind\\` enum"',
    "gh pr comment 5 --body 'see `npm test`'",
    'gh pr create --title t --body "run `npm test`"',
  ];
  for (const c of calls) {
    const r = compoundCall(c);
    assert.match(r, /nothing was sent/i, c);
    assert.match(r, /--detail-file/, c);
    assert.match(r, /--body-file/, c);
  }
  // A plain call with no backtick passes, the file flags included.
  assert.equal(
    compoundCall(
      "factory event x verify-fail --summary s --detail-file notes.md",
    ),
    null,
  );
  assert.equal(
    compoundCall("gh pr create --title t --body-file body.md"),
    null,
  );
  // A compound call is still refused as one.
  assert.match(compoundCall("cd /w && factory status x"), /plain command/);
  assert.match(compoundCall("factory status x | grep `y`"), /plain command/);
});

test("a wildcard is matched against the home's path, never expanded on the disk", () => {
  const ask = (command) =>
    decide(call("Bash", { command }), state("build"), HOME);
  // A sed script or a regular expression is not a path: before, each walked the disk from /.
  assert.equal(ask(`sed -i 's/.*foo//' src/a.ts`), null);
  assert.equal(ask(`grep -rE "/[a-z]+.*x" src`), null);
  assert.equal(ask(`ls /Users/x/orca/**/*.ts`), null);
  assert.equal(ask(`ls /Users/x/.c?nfig*`), null);
  // Patterns that could reach the home are refused.
  assert.match(ask(`cat /Users/*/.comp*/sc*/s91-2/*`), /closed to the builder/);
  assert.match(ask(`ls /Users/x/.[a-c]*`), /closed to the builder/);
  assert.match(ask(`find /Users/**/scenarios`), /closed to the builder/);
});

test("a doc comment in a file's content or a heredoc is not a wildcard into the home (#116)", () => {
  const doc = "  /**\n   * The local date.\n   */\n  export const x = 1;";
  const builder = state("build");
  // An Edit and a Write whose content holds a doc comment, on an ordinary file.
  assert.equal(
    decide(
      call("Edit", {
        file_path: "/w/src/a.ts",
        old_string: doc,
        new_string: doc,
      }),
      builder,
      HOME,
    ),
    null,
  );
  assert.equal(
    decide(
      call("Write", {
        file_path: "/w/scripts/check.mjs",
        content: `/* a */\n${doc}`,
      }),
      builder,
      HOME,
    ),
    null,
  );
  // A heredoc writing a file with block comments (i779).
  assert.equal(
    decide(
      call("Bash", {
        command: `cat > scripts/check.mjs <<'EOF'\n/** x */\nconst re = /\\/\\*/;\nEOF\nnode scripts/check.mjs`,
      }),
      builder,
      HOME,
    ),
    null,
  );
  // Still refused: a file tool whose path is a wildcard into the home, a glob after a heredoc,
  // and the home named in the content.
  assert.match(
    decide(
      call("Write", { file_path: "/Users/*/.comp*/state.json", content: "x" }),
      builder,
      HOME,
    ),
    /closed to the builder/,
  );
  assert.match(
    decide(
      call("Bash", { command: `cat <<EOF\nhi\nEOF\nls /Users/**/scenarios` }),
      builder,
      HOME,
    ),
    /closed to the builder/,
  );
  assert.match(
    decide(
      call("Write", { file_path: "/w/a.md", content: HOME }),
      builder,
      HOME,
    ),
    /closed to the builder/,
  );
});

test("code mode's REPL is held to the Bash rules: the home, slotted commands, the CI fixer's tests", () => {
  assert.match(
    decide(
      call("REPL", {
        code: 'await Read({ file_path: "/Users/x/.composable-os-factory/state.json" })',
      }),
      state("build"),
      HOME,
    ),
    /closed to the builder/,
  );
  assert.match(
    decide(
      call("REPL", {
        code: 'await writeFile("/w/factory-s91-2/packages/core/src/x.test.ts", "")',
      }),
      state("ci-fix"),
      HOME,
    ),
    /may not change tests/,
  );
  assert.equal(
    decide(
      call("REPL", { code: 'await Read({ file_path: "src/x.test.ts" })' }),
      state("ci-fix"),
      HOME,
    ),
    null,
  );
});
