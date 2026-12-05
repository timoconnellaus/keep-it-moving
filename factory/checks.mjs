// A project's checks (its config's `checks.built`): shell commands the engine runs in the item's
// workspace before it accepts `built` or `fixed` (issue #34). Some checks only a wider test covers
// (Composable OS's API contract guard, on generated files) are easy for a builder to miss, and a
// miss costs a verify bounce; so the factory runs them itself rather than trusting a prompt.
//
// They run in order and stop at the first failure. Each runs under the same macOS sandbox as
// `factory browser` (browser.mjs): the check is the builder's code, and the factory's home stays
// hidden from it.

import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { profile } from "./browser.mjs";
import { projectNode } from "./node.mjs";

// How much of a failing check's output the refusal shows: its last lines, as CI's log tail does.
const TAIL = 80;

// The command that runs one check: `sandbox-exec -p <profile> /bin/sh -c <run>`.
export function checkCommand(run, { home }) {
  return {
    command: "sandbox-exec",
    args: ["-p", profile(home), "/bin/sh", "-c", run],
  };
}

// Whether the checks' sandbox can start here: macOS's sandbox-exec, outside any other sandbox.
// Inside one (a session's, or the checks' own while they run the engine's tests) a sandbox can't
// be applied again ("sandbox_apply: Operation not permitted"), so tests that start it skip there.
export const canSandbox = (spawn = spawnSync) =>
  process.platform === "darwin" &&
  spawn("sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], {
    stdio: "ignore",
  }).status === 0;

// Runs `checks` in order in `cwd`; the first that fails, with its output, or null when all pass.
// `spawn(command, args, options)` is spawnSync's shape (tests pass their own).
//
// The checks run on CI's Node (node.mjs): with an `.nvmrc` in `cwd`, that install's `bin` comes
// first on the PATH (NVM_DIR read from `env`); when it isn't installed, no check runs and the
// failure says how to install it. Without one, the engine's own Node's folder comes first.
export function runChecks(
  checks,
  { cwd, home, env = process.env, spawn = spawnSync },
) {
  const node = cwd ? projectNode(cwd, { env }) : null;
  if (node?.missing && checks?.length)
    return {
      check: { run: `Node ${node.major} (the project's .nvmrc)`, fix: null },
      status: null,
      output: node.missing,
    };
  const bin = node?.bin ?? dirname(process.execPath);
  for (const check of checks ?? []) {
    const { command, args } = checkCommand(check.run, { home });
    const r = spawn(command, args, {
      cwd,
      encoding: "utf8",
      env: { ...env, PATH: `${bin}:${env.PATH ?? ""}` },
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.status !== 0) {
      const output = [r.stdout, r.stderr, r.error?.message]
        .filter((x) => typeof x === "string" && x.trim())
        .join("\n");
      return { check, status: r.status ?? null, output };
    }
  }
  return null;
}

// The refusal a failing check gives the session: what failed, what fixes it, and its output.
export function checkRefusal(type, { check, status, output }) {
  const lines = String(output ?? "")
    .trimEnd()
    .split("\n");
  const tail = lines.slice(-TAIL).join("\n");
  return [
    `${type} needs the project's checks to pass, and this one failed${status == null ? " (it couldn't start)" : ` (exit ${status})`}:`,
    `  run: ${check.run}`,
    check.fix
      ? `  fix: ${check.fix}, commit what it changes, then send ${type} again`
      : `  fix: mend what it reports, commit, then send ${type} again`,
    "",
    lines.length > TAIL
      ? `(its last ${TAIL} lines)\n${tail}`
      : tail || "(no output)",
  ].join("\n");
}
