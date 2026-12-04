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

// How much of a failing check's output the refusal shows: its last lines, as CI's log tail does.
const TAIL = 80;

// The command that runs one check: `sandbox-exec -p <profile> /bin/sh -c <run>`.
export function checkCommand(run, { home }) {
  return {
    command: "sandbox-exec",
    args: ["-p", profile(home), "/bin/sh", "-c", run],
  };
}

// Runs `checks` in order in `cwd`; the first that fails, with its output, or null when all pass.
// `spawn(command, args, options)` is spawnSync's shape (tests pass their own).
export function runChecks(
  checks,
  { cwd, home, env = process.env, spawn = spawnSync },
) {
  for (const check of checks ?? []) {
    const { command, args } = checkCommand(check.run, { home });
    const r = spawn(command, args, {
      cwd,
      encoding: "utf8",
      env: { ...env, PATH: `${dirname(process.execPath)}:${env.PATH ?? ""}` },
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
