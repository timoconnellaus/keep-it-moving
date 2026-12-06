// Verify (README, "Verify"): the engine's own scenario run before any verifier session, in the
// background, and adopting the verified scenarios into the PR as regression tests.

import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { identity, P, ROOT, sh } from "./context.mjs";
import { TransitionError } from "./machine.mjs";
import {
  changedScenarioRefusal,
  changedScenarios,
  failureReport,
  overwriteRefusal,
  overwrites,
  readManifest,
  registerScriptTests,
  runScenarios,
  serverDidNotStart,
  unregisterScriptTests,
} from "./scenarios.mjs";
import { home, paths } from "./store.mjs";

// The engine's scenario run at verify (README.md, "Verify"). Every verifier launch starts it
// instead of a session: the run goes in the background (a scenario run takes minutes, longer than
// the command that moved the item to verify may wait), and launches the session its result calls
// for. FACTORY_VERIFY_INLINE runs it before returning, for tests.
export const verifyMark = (id) => join(home(), "runs", `${id}.verify-run.json`);

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
};

// Whether the engine's scenario run for the item is running now (its mark, with its process alive).
export function verifyRunning(id) {
  try {
    const m = JSON.parse(readFileSync(verifyMark(id), "utf8"));
    return !!m.pid && alive(m.pid);
  } catch {
    return false;
  }
}

// A failure report goes into the judge's prompt whole, up to this many characters.
export const REPORT_MAX = 40_000;

export function startVerifyRun(item) {
  const mark = verifyMark(item.id);
  try {
    const m = JSON.parse(readFileSync(mark, "utf8"));
    if (m.pid && alive(m.pid))
      return { role: "scenario run (already running)", model: "the engine" };
  } catch {
    // No run going.
  }
  mkdirSync(dirname(mark), { recursive: true });
  const args = [
    join(import.meta.dirname, "factory.mjs"),
    "verify-run",
    item.id,
    "--project",
    ROOT,
  ];
  if (process.env.FACTORY_VERIFY_INLINE) {
    const r = spawnSync(process.execPath, args, {
      cwd: ROOT,
      encoding: "utf8",
    });
    process.stdout.write(r.stdout ?? "");
    process.stderr.write(r.stderr ?? "");
    return { role: "scenario run", model: "the engine" };
  }
  const out = openSync(join(home(), "runs", `${item.id}.verify-run.log`), "a");
  try {
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      detached: true,
      stdio: ["ignore", out, out],
    });
    writeFileSync(
      mark,
      JSON.stringify({ pid: child.pid, at: new Date().toISOString() }),
    );
    child.unref();
  } finally {
    closeSync(out);
  }
  return { role: "scenario run", model: "the engine" };
}

// One scenario run at `sha`, for the item: its result, or the error that kept it from running.
// The failing step's report is written beside the run's log.
export function scenarioRun(item, sha) {
  const started = new Date().toISOString();
  try {
    const { failure, ...result } = runScenarios({
      id: item.id,
      sha,
      repoRoot: ROOT,
      setup: P.scenarios.setup,
      ports: P.ports,
      own: item.scenarioFiles ?? [],
      run: P.run,
      typecheck: P.commands.typecheck ?? null,
      env: P.scenarios.env ?? null,
    });
    const run = { ...result, started };
    if (failure) {
      run.failed = failure.command;
      run.report = join(
        home(),
        "runs",
        `${item.id}-${sha.slice(0, 12)}.report.txt`,
      );
      writeFileSync(run.report, failureReport(failure));
    }
    return { run, failure, error: null };
  } catch (err) {
    return { run: null, failure: null, error: err };
  }
}

// Why a run couldn't start (the checkout, its setup, the web server), or null when it ran.
export function notStarted({ run, failure, error }) {
  if (error) return String(error.stderr || error.message).trim();
  if (failure && failure.command === P.scenarios.setup)
    return `the checkout's setup failed: ${failure.command} (exit ${failure.exit})`;
  if (failure && serverDidNotStart(failure.output))
    return `the web server didn't start: ${failure.command} (exit ${failure.exit})`;
  return run ? null : "the run gave no result";
}

export const tail = (text, n = 40) =>
  String(text ?? "")
    .trimEnd()
    .split("\n")
    .slice(-n)
    .join("\n");

// The project's `commands.format` on `files` in `cwd`: null when it passed (or there is none),
// else its output's tail.
export function formatFiles(cwd, files) {
  if (!P.commands.format || !files.length) return null;
  try {
    sh("sh", ["-c", `${P.commands.format} "$@"`, "format", ...files], { cwd });
    return null;
  } catch (err) {
    return (
      tail(`${err.stdout ?? ""}${err.stderr ?? ""}`, 20) ||
      String(err.message).split("\n")[0]
    );
  }
}

// Adopting the scenarios stopped because the format step failed: the item is held for it.
export class FormatError extends Error {
  constructor(output) {
    super(`the format step failed: ${output}`);
    this.output = output;
  }
}

// Adopting the scenarios stopped because the branch changed an adopted scenario file, which the
// adoption would copy over (i186): the item is held at verify with the files named.
export class ChangedScenarioError extends Error {
  constructor(id, files) {
    super(
      `the branch changed ${files.length > 1 ? "agreed scenario files" : "an agreed scenario file"} (${files.join(", ")}), which adopting the scenarios would overwrite`,
    );
    this.files = files;
    this.output = changedScenarioRefusal(id, "resolve", files);
  }
}

// The stored scenarios formatted as the repo formats, when the contract stores them (contract-ok,
// issue #123), so the copy adopted later is already tidy. Each file is formatted at its place in
// the item's workspace, which has the project's config and dependencies, and that place is put
// back as it was. Returns the format's output when it failed, else null.
export function formatStoredScenarios(item) {
  const dir = paths.scenarios(item.id);
  if (
    !P.commands.format ||
    !item.worktree ||
    !existsSync(item.worktree) ||
    !existsSync(join(dir, "manifest.json"))
  )
    return null;
  const placed = readManifest(item.id).files.map((f) => {
    const at = join(item.worktree, f.to);
    return { f, at, was: existsSync(at) ? readFileSync(at) : null };
  });
  try {
    for (const { f, at } of placed) {
      mkdirSync(dirname(at), { recursive: true });
      copyFileSync(join(dir, f.from), at);
    }
    const failed = formatFiles(
      item.worktree,
      placed.map((p) => p.f.to),
    );
    if (failed) return failed;
    for (const { f, at } of placed) copyFileSync(at, join(dir, f.from));
    return null;
  } finally {
    for (const { at, was } of placed)
      if (was === null) rmSync(at, { force: true });
      else writeFileSync(at, was);
  }
}

// After the verdict, the verified scenarios join the PR as regression tests. That commit adds only
// the scenario files, exactly as run, so the verdict moves to it; anything else means verifying again.
// A second adoption (the contract fixed the scenarios after they joined the PR, on scenarios-wrong)
// changes only what the contract changed, and takes out of the PR any file it adopted before that
// the manifest no longer names, so a removed or renamed scenario doesn't stay behind as a stale test.
// The commit is checked before it is made, so a wrong one is never pushed.
export function adoptScenarios(item) {
  const m = readManifest(item.id);
  const git = (...a) => sh("git", a, { cwd: item.worktree }).trim();
  if (
    git("rev-parse", "HEAD") !== item.verdict.sha &&
    !git("rev-parse", "HEAD").startsWith(item.verdict.sha)
  )
    throw new Error(
      `${item.worktree} is not at the verified commit ${item.verdict.sha}`,
    );
  // Tracked changes only: adoption stages the files it names, so an untracked file (the brief
  // the mockup station leaves, #244) can't reach the PR and doesn't refuse the pass.
  if (git("status", "--porcelain", "--untracked-files=no"))
    throw new Error(`${item.worktree} has uncommitted changes`);
  // A scenario never overwrites a file of the builder's (s39-8): refused before anything changes.
  const head = git("rev-parse", "HEAD");
  const over = overwrites({
    manifest: m,
    id: item.id,
    sha: head,
    cwd: item.worktree,
    own: item.scenarioFiles ?? [],
  });
  if (over.length)
    throw new TransitionError(overwriteRefusal(item.id, head, over));
  // Nor does it copy over an adopted scenario the branch changed (i186): the backstop for a
  // change that came without resolve, built or fixed. Nothing is written, committed or pushed.
  const edited = changedScenarios({
    id: item.id,
    scenarioFiles: item.scenarioFiles,
    sha: head,
    cwd: item.worktree,
  });
  if (edited.length) throw new ChangedScenarioError(item.id, edited);
  for (const f of m.files) {
    mkdirSync(dirname(join(item.worktree, f.to)), { recursive: true });
    copyFileSync(
      join(paths.scenarios(item.id), f.from),
      join(item.worktree, f.to),
    );
  }
  const targets = m.files.map((f) => f.to);
  const stale = (item.scenarioFiles ?? []).filter(
    (f) => !targets.includes(f) && existsSync(join(item.worktree, f)),
  );
  for (const f of stale) git("rm", "-q", "--", f);
  // A script test runs in CI only if the project's script names it (its `scenarios.listTests`).
  const pkgFile = join(item.worktree, "package.json");
  let pkg = null;
  if (P.scenarios.listTests && existsSync(pkgFile)) {
    const text = readFileSync(pkgFile, "utf8");
    const dropped =
      unregisterScriptTests(text, stale, P.scenarios.listTests) ?? text;
    pkg =
      registerScriptTests(dropped, targets, P.scenarios.listTests) ??
      (dropped === text ? null : dropped);
  }
  if (pkg) writeFileSync(pkgFile, pkg);
  // Formatted as the repo formats (its `commands.format`), so the copy matches what the builder
  // formatted. A format that fails or can't run (no node_modules, s58-5) stops the adoption with
  // the workspace as it was, rather than committing unformatted files (issue #123).
  const failed = formatFiles(item.worktree, targets);
  if (failed) {
    git("reset", "-q", "--hard", "HEAD");
    git("clean", "-fdq", "--", ...targets);
    throw new FormatError(failed);
  }
  git("add", ...targets, ...(pkg ? ["package.json"] : []));
  const adopted = { ...item, scenarioFiles: targets };
  // Already there, as on a second verify after a CI fix: the verdict stands as it is.
  if (!git("status", "--porcelain", "--untracked-files=no"))
    return {
      ...adopted,
      verdict: { ...item.verdict, scenariosAdded: true },
    };
  const allowed = new Set([
    ...targets,
    ...stale,
    ...(pkg ? ["package.json"] : []),
  ]);
  const changed = git("diff", "--cached", "--name-only")
    .split("\n")
    .filter(Boolean);
  const other = changed.filter((f) => !allowed.has(f));
  if (other.length)
    throw new Error(`the scenario commit would change ${other.join(", ")}`);
  git(
    ...identity(item.worktree),
    "commit",
    "-m",
    `Factory ${item.id}: the agreed scenarios as regression tests`,
    "-m",
    `Factory-Item: ${item.id}`,
  );
  git("push", "origin", "HEAD");
  const sha = git("rev-parse", "HEAD");
  return {
    ...adopted,
    verdict: { ...item.verdict, sha, scenariosAdded: true },
  };
}
