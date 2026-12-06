// The contract proves its scenarios before the builder starts (issue #301; README.md, "Verify").
// 22 scenarios-wrong returns on 20 items came from scenarios that didn't lint or typecheck, passed
// on main already, failed in set-up or ran no test, each found only after a build and a verify. So
// `contract-ok` runs them first, on a clean checkout of origin/<main> in the factory's home (the
// scenarios stay hidden), set up as a scenario run is (`scenarios.setup`, CI's Node,
// `scenarios.env`, CI=1), and is refused, with every problem, when:
//
// - the project's lint (`commands.lint`) fails naming a scenario file, or its typecheck
//   (`commands.typecheck`) fails on an error in one. An error that only says a name the
//   interface adds doesn't exist yet (`interface.md`) is the build's to make, and passes;
// - a scenario passes on main: it proves nothing about the build, unless its manifest entry is
//   marked `"guards-existing": true` (it guards behaviour main already has);
// - a scenario fails on main before reaching its tests (a set-up error, a missing fixture, an
//   import error): "fails in set-up, not on the behaviour: <test name>". An import of a module or
//   export the interface names is the build's to make, and passes;
// - no test ran in a scenario file: "0 tests ran in <file>".
//
// A manifest command that names several scenario files runs once per file, with the others left
// out, so each file is judged on its own. Every step takes a slot in the pool its command names
// (the project's `run`), else in the heavy pool.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { projectNode } from "./node.mjs";
import {
  isScenarioPath,
  readManifest,
  run as runStep,
  scenarioErrors,
  stepPool,
} from "./scenarios.mjs";
import { home, paths } from "./store.mjs";

// The manifest mark on a file whose scenario guards behaviour main already has.
export const GUARDS_EXISTING = "guards-existing";

// How much of a failing lint or typecheck the refusal prints: its last lines.
const TAIL = 80;
const tail = (text, n = TAIL) =>
  String(text ?? "")
    .trimEnd()
    .split("\n")
    .slice(-n)
    .join("\n");

// The scenario files (`to`) a command's words name: a word that is a `to` or the end of one (a
// workspace's runner is given paths relative to its package).
const words = (cmd) => String(cmd).split(/\s+/).filter(Boolean);
const names = (word, to) =>
  word.includes("factory-") && isScenarioPath(word, [to]);
export function namedFiles(cmd, tos) {
  return tos.filter((to) => words(cmd).some((w) => names(w, to)));
}

// The runs that prove the manifest: each command once, or once per scenario file it names when it
// names several, the other files' words left out.
export function proofRuns(manifest) {
  const tos = manifest.files.map((f) => f.to);
  const out = [];
  for (const command of manifest.commands) {
    const named = namedFiles(command, tos);
    if (named.length <= 1) {
      out.push({ command, files: named });
      continue;
    }
    for (const to of named) {
      const others = named.filter((t) => t !== to);
      const kept = words(command).filter(
        (w) => !others.some((t) => names(w, t)),
      );
      out.push({ command: kept.join(" "), files: [to] });
    }
  }
  return out;
}

// What a test runner's output says (node:test's TAP and spec reporters, vitest's, Playwright's):
// how many tests ran (passed or failed; null when it doesn't say), whether no test file was found,
// the tests or files that failed before reaching a test (a hook, a file that didn't load), and the
// modules or exports it couldn't import.
const FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
export function readRun(output) {
  const text = String(output ?? "");
  const lines = text.split("\n");
  let ran = null;
  // vitest: "      Tests  1 failed | 1 passed (2)" or "      Tests  no tests".
  const vitest = lines.find((l) => /^\s*Tests\s{2,}\S/.test(l));
  if (vitest) {
    ran = /no tests/.test(vitest)
      ? 0
      : [...vitest.matchAll(/(\d+) (?:failed|passed)/g)].reduce(
          (n, m) => n + Number(m[1]),
          0,
        );
  } else {
    // node:test: "# pass 1" / "ℹ pass 1", and the same for fail.
    const count = (k) =>
      lines
        .map((l) => new RegExp(`^(?:# |ℹ )${k} (\\d+)\\s*$`).exec(l))
        .filter(Boolean)
        .reduce((n, m) => n + Number(m[1]), 0);
    if (lines.some((l) => /^(?:# |ℹ )tests \d+\s*$/.test(l)))
      ran = count("pass") + count("fail");
    else {
      // Playwright: "  3 passed (2.1s)", "  1 failed", "  1 flaky".
      const pw = lines
        .map((l) => /^\s*(\d+) (?:passed|failed|flaky)\b/.exec(l))
        .filter(Boolean);
      if (pw.length) ran = pw.reduce((n, m) => n + Number(m[1]), 0);
    }
  }
  const noFiles = /No test files found|No tests found/.test(text);
  const setUp = [];
  // vitest: a suite that failed as a whole ("Failed Suites"), as `FAIL  file [ file ]`.
  if (/Failed Suites \d+/.test(text))
    for (const l of lines) {
      const m = /^\s*FAIL\s+(.+?)\s+\[ .* \]\s*$/.exec(l);
      if (m) setUp.push(m[1]);
    }
  // node:test (TAP): a failed hook, named by the test or suite whose hook it was, and a file that
  // failed as a whole, named by its path.
  lines.forEach((l, n) => {
    if (/failureType: 'hookFailed'/.test(l)) {
      for (let k = n; k >= 0; k--) {
        const m = /^\s*not ok \d+ - (.*)$/.exec(lines[k]);
        if (m) {
          setUp.push(m[1].trim());
          break;
        }
      }
    }
    const file =
      /^\s*(?:not ok \d+ - |✖ )(\S+?)(?: \(\d+(?:\.\d+)?m?s\))?\s*$/.exec(l);
    if (file && FILE.test(file[1])) setUp.push(file[1]);
  });
  // Playwright: a failed beforeAll or beforeEach hook.
  for (const l of lines)
    if (/"before(?:All|Each)" hook/.test(l)) setUp.push(l.trim());
  const missing = [];
  for (const re of [
    /Cannot find (?:module|package) '([^']+)'/g,
    /Failed to load url (\S+)/g,
    /does not provide an export named '([^']+)'/g,
  ])
    for (const m of text.matchAll(re)) missing.push(m[1]);
  return {
    ran,
    noFiles,
    setUp: [...new Set(setUp)],
    missing: [...new Set(missing)],
  };
}

// Whether `name` (a module path, an export or a property) is one the interface names: its last
// path segment, without its extension, is in the interface's text.
export function inInterface(name, iface) {
  if (!iface) return false;
  const key = String(name)
    .replace(/^["']|["']$/g, "")
    .split(/[\\/]/)
    .at(-1)
    .replace(/\.[cm]?[jt]sx?$/, "");
  return key.length > 1 && iface.includes(key);
}

// A typecheck error that only says a name doesn't exist yet, with that name.
const MISSING_NAME =
  /error TS(?:2304|2305|2307|2339|2353|2551|2552|2614|2724):.*?(?:(?:Cannot find name|has no exported member(?: named)?|Cannot find module|Property) '([^']+)'|'([^']+)' does not exist in type)/;
export function buildsYet(error, iface) {
  const m = MISSING_NAME.exec(error);
  return !!m && inInterface(m[1] ?? m[2], iface);
}

// The verdict on one proof run of `files` on main: a problem (a sentence), or null.
export function judgeRun({ command, files, exit, output, guards, iface }) {
  const label = files.length ? files.join(", ") : command;
  const r = readRun(output);
  if (r.noFiles)
    return `0 tests ran in ${label}: the runner found no test (${command})`;
  if (exit !== 0) {
    const setUp = r.setUp.length || r.ran === 0;
    if (!setUp) return null;
    // An import of what the interface says the build adds fails until it is built.
    if (r.missing.length && r.missing.every((m) => inInterface(m, iface)))
      return null;
    const which = r.setUp.length ? r.setUp.join("; ") : label;
    return `fails in set-up, not on the behaviour: ${which} (${command}, exit ${exit})\n${tail(output, 30)}`;
  }
  if (r.ran === 0) return `0 tests ran in ${label} (${command})`;
  if (files.length && files.every((f) => guards.has(f))) return null;
  return `passes on main already: ${label} (${command}), so it proves nothing about the build. A scenario fails on main until the build meets its example; one that guards behaviour main already has is marked "${GUARDS_EXISTING}": true on its file in the manifest`;
}

// Proves the item's stored scenarios on main's commit `sha`, in a fresh worktree of `repoRoot`
// under the factory's home. `take(pool, label)` takes a slot and returns it with `release()`.
// Returns `{ sha, problems, log }`: no problems when the scenarios may go to the builder.
export function proveScenarios({
  id,
  sha,
  repoRoot,
  setup = null,
  lint = null,
  typecheck = null,
  ports = null,
  run = {},
  env = null,
  iface = "",
  take = null,
}) {
  const manifest = readManifest(id);
  const tos = manifest.files.map((f) => f.to);
  const guards = new Set(
    manifest.files.filter((f) => f[GUARDS_EXISTING] === true).map((f) => f.to),
  );
  const dir = join(home(), "runs", `${id}-proof`);
  const log = join(home(), "runs", `${id}-proof.log`);
  mkdirSync(dirname(dir), { recursive: true });
  rmSync(log, { force: true });
  const remove = () => {
    if (!existsSync(dir)) return;
    try {
      execFileSync("git", ["worktree", "remove", "--force", dir], {
        cwd: repoRoot,
        stdio: "ignore",
      });
    } catch {
      rmSync(dir, { recursive: true, force: true });
      execFileSync("git", ["worktree", "prune"], {
        cwd: repoRoot,
        stdio: "ignore",
      });
    }
  };
  remove();
  execFileSync("git", ["worktree", "add", "--detach", dir, sha], {
    cwd: repoRoot,
    stdio: "ignore",
  });
  const problems = [];
  try {
    const node = projectNode(dir);
    if (node?.missing) {
      writeFileSync(log, `${node.missing}\n`);
      return {
        sha,
        log,
        problems: [`main's checkout can't run: ${node.missing.split("\n")[0]}`],
      };
    }
    const step = (cmd) => {
      const pool = stepPool(cmd, run) ?? "heavy";
      const slot = take ? take(pool, cmd) : null;
      try {
        return runStep(cmd, dir, log, ports, node?.bin ?? null, env);
      } finally {
        slot?.release();
      }
    };
    if (setup) {
      const r = step(setup);
      if (!r.ok)
        return {
          sha,
          log,
          problems: [
            `main's checkout didn't set up (${setup}, exit ${r.exit}), so nothing could be proved: send contract-ok again, or blocked --class factory if it keeps failing\n${tail(r.output, 30)}`,
          ],
        };
    }
    for (const f of manifest.files) {
      const to = join(dir, f.to);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(join(paths.scenarios(id), f.from), to);
    }
    // The lint, on the checkout with the scenarios in place: a failure that names no scenario
    // file is main's own, not the contract's.
    if (lint) {
      const r = step(lint);
      const own = String(r.output)
        .split("\n")
        .filter((l) => tos.some((to) => l.includes(to.split("/").at(-1))));
      if (!r.ok && own.length)
        problems.push(
          `the lint fails on the scenarios (${lint}, exit ${r.exit}):\n${own.slice(0, 40).join("\n")}\n\nIts output:\n${tail(r.output)}`,
        );
    }
    // The typecheck: an error in a scenario file, less one naming what the interface adds.
    if (typecheck) {
      const r = step(typecheck);
      const errors = r.ok
        ? []
        : scenarioErrors(r.output, tos).filter((e) => !buildsYet(e, iface));
      if (errors.length)
        problems.push(
          `the typecheck fails on the scenarios (${typecheck}, exit ${r.exit}):\n${errors.join("\n")}\n\nIts output:\n${tail(r.output)}`,
        );
    }
    for (const { command, files } of proofRuns(manifest)) {
      const r = step(command);
      const problem = judgeRun({
        command,
        files,
        exit: r.ok ? 0 : r.exit,
        output: r.output,
        guards,
        iface,
      });
      if (problem) problems.push(problem);
    }
    return { sha, log, problems };
  } finally {
    remove();
  }
}

// The refusal for a proof with problems.
export function proofRefusal(sha, problems) {
  return `not yet: the scenarios aren't proven on main (${sha.slice(0, 12)}). Fix them and send contract-ok again:\n\n${problems.map((p) => `- ${p.replace(/\n/g, "\n  ")}`).join("\n\n")}`;
}
