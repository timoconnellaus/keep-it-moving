#!/usr/bin/env node
// Runs one check with a time limit (issue #298): `node check-timer.mjs <ms> <command> [args...]`.
// The command runs in its own process group with this process's output; when it outlasts <ms>,
// the test files its processes were still running are read from `ps`, a line saying so goes to
// stderr (TIMED_OUT, then JSON), the whole group is killed and this exits 124. Otherwise it exits
// as the command did. A plain spawnSync timeout would kill only the sandbox's shell, leaving the
// runner and its test processes holding the output open, so the check would never end.

import { spawn, spawnSync } from "node:child_process";
import { isAbsolute, relative } from "node:path";
import { pathToFileURL } from "node:url";

export const TIMED_OUT = "factory check timed out:";
// A test file in a process's command line: *.test.* or *.spec.*.
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

// The test files the processes under `root` (by pid) name in their command lines, relative to
// `cwd`, once each (a glob, as the runner was given it, is no file). `table` is
// `ps -A -o pid=,ppid=,command=`'s output.
export function runningTestFiles(root, table, cwd = process.cwd()) {
  const rows = String(table ?? "")
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter(Boolean)
    .map(([, pid, ppid, command]) => ({
      pid: Number(pid),
      ppid: Number(ppid),
      command,
    }));
  const under = new Set([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const r of rows)
      if (!under.has(r.pid) && under.has(r.ppid)) {
        under.add(r.pid);
        grew = true;
      }
  }
  const files = rows
    .filter((r) => under.has(r.pid))
    .flatMap((r) => r.command.split(/\s+/))
    .map((t) => t.replace(/^file:\/\//, "").replace(/^["']|["']$/g, ""))
    .filter((t) => TEST_FILE.test(t) && !t.includes("*"))
    .map((t) => (isAbsolute(t) ? relative(cwd, t) : t));
  return [...new Set(files)];
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [ms, command, ...args] = process.argv.slice(2);
  const child = spawn(command, args, { stdio: "inherit", detached: true });
  const timer = setTimeout(() => {
    const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,command="], {
      encoding: "utf8",
    });
    const unfinished = runningTestFiles(child.pid, ps.stdout);
    process.stderr.write(
      `\n${TIMED_OUT} ${JSON.stringify({ ms: Number(ms), unfinished })}\n`,
    );
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
    process.exit(124);
  }, Number(ms));
  child.on("error", (err) => {
    clearTimeout(timer);
    process.stderr.write(`${err.message}\n`);
    process.exit(127);
  });
  child.on("exit", (code, signal) => {
    clearTimeout(timer);
    process.exit(code ?? (signal ? 128 : 1));
  });
}
