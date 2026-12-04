// The scenario runner (README.md, "Verify"). It runs an item's hidden scenarios as
// tests from a clean checkout of one commit, so a pass means "this commit does what the owner's
// examples say", not "it worked in the builder's worktree".
//
// The contract session writes <home>/scenarios/<item>/ with the scenario files and a
// manifest.json, in the project's own terms (its role brief, roles/contract.md, shows its
// commands):
//
//   {
//     "files": [{ "from": "setup.test.ts", "to": "test/factory-s91-2.test.ts" }],
//     "commands": ["npx vitest run test/factory-s91-2.test.ts"],
//     "walkthrough": {                     // screens only
//       "command": "npx playwright test e2e/factory-s29-6.spec.ts --project=desktop --project=phone",
//       "videos": "test-results"           // copied to <state>/walkthroughs/<item>/<sha>/
//     }
//   }
//
// `files[].to` is where each scenario goes in the checkout, and where it is committed as a
// regression test when the item merges. Before the commands, the run sets the checkout up with
// the project's `scenarios.setup` (or its `commands.install`).

import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { WIDTHS } from "./gates.mjs";
import { takeSlot } from "./slots.mjs";
import { browserSlots, home, paths } from "./store.mjs";

export function readManifest(id) {
  const file = join(paths.scenarios(id), "manifest.json");
  if (!existsSync(file))
    throw new Error(
      `${id} has no scenarios (${file}): the contract writes them`,
    );
  const m = JSON.parse(readFileSync(file, "utf8"));
  if (
    !Array.isArray(m.files) ||
    !m.files.length ||
    !Array.isArray(m.commands) ||
    !m.commands.length
  )
    throw new Error(`${file} needs files and commands`);
  for (const f of m.files)
    if (f.to.startsWith("/") || f.to.includes(".."))
      throw new Error(`bad target ${f.to}`);
  return m;
}

// `ports` is the project's (its config): the variable its e2e reads its port from, and where
// the scenario runs' ports start. A run takes one at random, clear of the browser slots' ports.
// Returns the command's whole output, and its exit (a signal's name when one stopped it).
function run(cmd, cwd, logFile, ports = null) {
  const port = ports
    ? { [ports.env]: String(ports.scenarios + Math.floor(Math.random() * 600)) }
    : {};
  // The command writes to a file, not a pipe: a command that exits right after printing a lot
  // loses the end of a pipe's output on Linux (CI), and a file keeps all of it, in order.
  const tmpDir = mkdtempSync(join(tmpdir(), "factory-run-"));
  const outFile = join(tmpDir, "out");
  const fd = openSync(outFile, "w");
  let r;
  try {
    r = spawnSync("sh", ["-c", cmd], {
      cwd,
      stdio: ["ignore", fd, fd],
      env: { ...process.env, CI: "1", ...port },
    });
  } finally {
    closeSync(fd);
  }
  const output = `${readFileSync(outFile, "utf8")}${r.error ? `${r.error.message}\n` : ""}`;
  rmSync(tmpDir, { recursive: true, force: true });
  writeFileSync(logFile, `$ ${cmd}\n${output}\n[exit ${r.status}]\n`, {
    flag: "a",
  });
  return {
    ok: r.status === 0,
    command: cmd,
    exit: r.status ?? r.signal ?? "none",
    output,
  };
}

// Runs the item's scenarios at `sha` in a fresh worktree under the factory's home. `setup` sets
// the checkout up first; `browsers` is how many browser runs may run at once.
export function runScenarios({
  id,
  sha,
  repoRoot,
  walkthrough = false,
  keep = false,
  setup = null,
  ports = null,
  browsers = 2,
}) {
  const manifest = readManifest(id);
  const dir = join(home(), "runs", `${id}-${sha.slice(0, 12)}`);
  const log = join(home(), "runs", `${id}-${sha.slice(0, 12)}.log`);
  mkdirSync(dirname(dir), { recursive: true });
  rmSync(log, { force: true });
  if (existsSync(dir))
    execFileSync("git", ["worktree", "remove", "--force", dir], {
      cwd: repoRoot,
      stdio: "ignore",
    });
  execFileSync("git", ["fetch", "origin", sha], {
    cwd: repoRoot,
    stdio: "ignore",
  });
  execFileSync("git", ["worktree", "add", "--detach", dir, sha], {
    cwd: repoRoot,
    stdio: "ignore",
  });
  let passed = false;
  let videos = null;
  // The step that failed, with its whole output: every failing test's name and message is in it,
  // however many there are (s89-5's verifier saw only the last 40 lines of the log).
  let failure = null;
  const step = (cmd) => {
    const r = run(cmd, dir, log, ports);
    if (!r.ok) failure = { command: r.command, exit: r.exit, output: r.output };
    return r.ok;
  };
  // The run's e2e takes a browser slot (slots.mjs) for as long as it runs.
  const slot = takeSlot(browserSlots(), browsers, { label: `${id} scenarios` });
  try {
    // A clean checkout: set it up the way a contributor would.
    passed = setup ? step(setup) : true;
    for (const f of manifest.files) {
      const to = join(dir, f.to);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(join(paths.scenarios(id), f.from), to);
    }
    for (const cmd of manifest.commands) if (passed) passed = step(cmd);
    if (passed && walkthrough && manifest.walkthrough) {
      passed = step(`FACTORY_VIDEO=1 ${manifest.walkthrough.command}`);
      videos = join(paths.walkthroughs(id), sha.slice(0, 12));
      const from = join(dir, manifest.walkthrough.videos);
      if (existsSync(from)) cpSync(from, videos, { recursive: true });
      shrinkVideos(videos, log);
    }
  } finally {
    slot.release();
    if (!keep)
      execFileSync("git", ["worktree", "remove", "--force", dir], {
        cwd: repoRoot,
        stdio: "ignore",
      });
  }
  return { sha, passed, at: new Date().toISOString(), log, videos, failure };
}

// What `factory scenarios` prints for a failing run, for the verifier: the step that failed and
// its whole output, so every failing test's name and message is there, however many failed (the
// run's log is in the factory's home, closed to the verifier). Stack frames inside Node itself
// (`node:internal/...`) say nothing about the item and are left out.
export function failureReport(failure) {
  if (!failure) return "";
  const output = String(failure.output ?? "")
    .split("\n")
    // The last frame before an error's own fields ends with their opening brace: keep that.
    .flatMap((l) => {
      const m = NODE_FRAME.exec(l);
      return !m ? [l] : m[2] ? [`${m[1]}{`] : [];
    })
    .join("\n")
    .trimEnd();
  return [
    `The step that failed: ${failure.command} (exit ${failure.exit})`,
    "Its whole output:",
    "",
    output || "(it printed nothing)",
  ].join("\n");
}
// A frame inside Node ends in its location, `node:PATH:LINE` with an optional `:COL`. Some Node
// versions print a frame without its `at`: then it is `Name (LOCATION)`, or the bare location
// indented. A line that only mentions a module, as `Error: Cannot find module (node:fs)`, or a
// bare location at the start of a line (an uncaught error's header) is not a frame, and stays.
const NODE_LOCATION = String.raw`node:[\w/.-]+:\d+(?::\d+)?`;
const NODE_FRAME = new RegExp(
  String.raw`^(\s*)(?:` +
    String.raw`at (?:async )?(?:[^()]*\()?${NODE_LOCATION}\)?` +
    String.raw`|(?:async )?[^\s()][^()]* \(${NODE_LOCATION}\)` +
    String.raw`|(?<=\s)${NODE_LOCATION}` +
    String.raw`)( \{)?\s*$`,
);

// Walkthroughs are uploaded for the owner to watch, so each is made small first: H.264 at most
// 960 wide, 10 frames a second, no sound, and clips under 2 seconds dropped. App screens are
// mostly still, so a minute is about 200 KB. Without ffmpeg the recordings stay as they are.
export function shrinkVideos(dir, log) {
  if (!existsSync(dir)) return;
  const webms = readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".webm"));
  for (const f of webms) {
    const from = join(dir, f);
    const to = from.replace(/\.webm$/, ".mp4");
    const r = spawnSync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-i",
        from,
        "-vf",
        "scale='min(960,iw)':-2,fps=10",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "30",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-an",
        to,
      ],
      { encoding: "utf8" },
    );
    if (r.status === 0) {
      rmSync(from);
      // A page that opened and closed (a sign-in, a second tab) leaves a blank second or so.
      const d = spawnSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-show_entries",
          "format=duration",
          "-of",
          "csv=p=0",
          to,
        ],
        { encoding: "utf8" },
      );
      if (Number(d.stdout) < 2) rmSync(to);
    } else if (log)
      writeFileSync(
        log,
        `\nffmpeg left ${f} as it was: ${r.stderr ?? r.error}\n`,
        { flag: "a" },
      );
  }
}

// For a project whose script tests (`node --test`) run only when a package.json script names
// them (its config's `scenarios.listTests`: { script, pattern }), unlike test files its runner
// finds on its own. Adds each scenario file the pattern matches to that script's `node --test`
// list; returns the new package.json text, or null when nothing changed.
export const SCRIPT_TESTS = /(^|\/)scripts\/.*\.test\.(mjs|ts)$/;
export function registerScriptTests(
  pkgText,
  files,
  { script = "lint", pattern = SCRIPT_TESTS } = {},
) {
  const pkg = JSON.parse(pkgText);
  const lint = pkg.scripts?.[script];
  if (!lint) return null;
  const parts = lint.split(" && ");
  const at = parts.findIndex((p) => p.startsWith("node --test "));
  if (at < 0) return null;
  const listed = new Set(parts[at].split(" ").slice(2));
  const add = files.filter((f) => pattern.test(f) && !listed.has(f));
  if (!add.length) return null;
  parts[at] = `${parts[at]} ${add.join(" ")}`;
  return pkgText.replace(
    JSON.stringify(lint),
    JSON.stringify(parts.join(" && ")),
  );
}

// The other way: a scenario file the contract removed or renamed after it joined the PR leaves
// the script's `node --test` list. Returns the new package.json text, or null when nothing changed.
export function unregisterScriptTests(
  pkgText,
  files,
  { script = "lint" } = {},
) {
  const pkg = JSON.parse(pkgText);
  const lint = pkg.scripts?.[script];
  if (!lint) return null;
  const parts = lint.split(" && ");
  const at = parts.findIndex((p) => p.startsWith("node --test "));
  if (at < 0) return null;
  const words = parts[at].split(" ");
  const kept = words.filter((w, n) => n < 2 || !files.includes(w));
  if (kept.length === words.length) return null;
  parts[at] = kept.join(" ");
  return pkgText.replace(
    JSON.stringify(lint),
    JSON.stringify(parts.join(" && ")),
  );
}

// What a screen item's walkthrough must record (roles/contract.md): the owner watches it at
// every width (the project's `screens.widths`), so its command runs each width's e2e project.
// Null when fine.
export function walkthroughProblem(manifest, widths = WIDTHS) {
  const cmd = manifest?.walkthrough?.command;
  if (!cmd || !manifest.walkthrough.videos)
    return "a screen item's manifest needs a walkthrough block: { command, videos }";
  const missing = Object.keys(widths).filter(
    (p) => !cmd.includes(`--project=${p}`),
  );
  return missing.length
    ? `the walkthrough must record every width: add ${missing.map((p) => `--project=${p}`).join(" ")} to its command`
    : null;
}
