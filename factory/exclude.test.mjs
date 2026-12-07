// guard-workspace writes the ignore lines into the workspace's own repository's exclude file,
// whatever folder the factory runs from (#95).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const FACTORY = join(dirname(fileURLToPath(import.meta.url)), "factory.mjs");
const LINES = ["/notes.md", ".claude/settings.local.json", ".factory/mockup/"];

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });

function setup() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "exclude-")));
  const root = join(base, "project");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "exclude",
  repo: "me/exclude",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
};
`,
  );
  git(root, "init", "-q", "-b", "main");
  const engine = join(base, "engine");
  mkdirSync(join(engine, "bin"), { recursive: true });
  writeFileSync(join(engine, "bin", "guard.mjs"), "// stand-in guard\n");
  const elsewhere = join(base, "elsewhere");
  mkdirSync(elsewhere);
  git(elsewhere, "init", "-q", "-b", "main");
  const ws = join(base, "ws");
  mkdirSync(ws);
  git(ws, "init", "-q", "-b", "main");
  return { base, root, engine, elsewhere, ws };
}

function guard({ root, engine }, dir, cwd) {
  return spawnSync(
    process.execPath,
    [FACTORY, "guard-workspace", dir, "--project", root],
    {
      cwd,
      encoding: "utf8",
      env: { ...process.env, FACTORY_ENGINE_HOME: engine },
    },
  );
}

const count = (text, line) => text.split("\n").filter((l) => l === line).length;

test("a plain repo guarded from another repo's folder: its own exclude, nothing elsewhere", () => {
  const t = setup();
  try {
    const r = guard(t, t.ws, t.elsewhere);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), `guarded ${t.ws}`);
    assert.ok(existsSync(join(t.ws, ".claude", "settings.local.json")));
    const text = readFileSync(join(t.ws, ".git", "info", "exclude"), "utf8");
    for (const l of LINES) assert.equal(count(text, l), 1, l);
    const other = join(t.elsewhere, ".git", "info", "exclude");
    const otherText = existsSync(other) ? readFileSync(other, "utf8") : "";
    for (const l of LINES) assert.equal(count(otherText, l), 0, l);
    assert.ok(!existsSync(join(t.elsewhere, ".git", ".git")));
  } finally {
    rmSync(t.base, { recursive: true, force: true });
  }
});

test("a relative dir, a missing info/, and existing lines kept; a rerun adds nothing", () => {
  const t = setup();
  try {
    rmSync(join(t.ws, ".git", "info"), { recursive: true, force: true });
    const plain = join(t.base, "plain");
    mkdirSync(plain);
    const rel = relative(plain, t.ws);
    let r = guard(t, rel, plain);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), `guarded ${t.ws}`);
    const exclude = join(t.ws, ".git", "info", "exclude");
    writeFileSync(
      exclude,
      `*.log\n.factory/\n${readFileSync(exclude, "utf8")}`.replace(
        ".factory/mockup/\n",
        "",
      ),
    );
    r = guard(t, rel, plain);
    assert.equal(r.status, 0, r.stderr);
    const text = readFileSync(exclude, "utf8");
    assert.equal(count(text, "*.log"), 1);
    assert.equal(count(text, ".factory/"), 0);
    for (const l of LINES) assert.equal(count(text, l), 1, l);
    assert.ok(!existsSync(join(plain, ".git")));
    r = guard(t, t.ws, plain);
    assert.equal(readFileSync(exclude, "utf8"), text);
  } finally {
    rmSync(t.base, { recursive: true, force: true });
  }
});

test("a linked worktree writes the main repo's exclude", () => {
  const t = setup();
  try {
    git(
      t.root,
      "-c",
      "user.email=f@x",
      "-c",
      "user.name=f",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "start",
    );
    const wt = join(t.base, "wt");
    git(t.root, "worktree", "add", "-q", "-b", "factory/x", wt);
    const r = guard(t, wt, t.elsewhere);
    assert.equal(r.status, 0, r.stderr);
    const text = readFileSync(join(t.root, ".git", "info", "exclude"), "utf8");
    for (const l of LINES) assert.equal(count(text, l), 1, l);
  } finally {
    rmSync(t.base, { recursive: true, force: true });
  }
});
