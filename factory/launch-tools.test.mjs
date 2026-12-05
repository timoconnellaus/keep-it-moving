// A role's tool set (issue #166): `factory launch` records the launching role's list from the
// config's `sessions.tools` for the stand-in, and the stand-in passes it as --tools.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";
import { sessionCommand } from "./session.mjs";
import { readLaunch } from "./sessions.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function project(tools) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "tools-")));
  const root = join(base, "repo");
  const stateDir = join(base, "state");
  const hidden = join(base, "hidden");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "tools",
  repo: "me/tools",
  paths: { state: ${JSON.stringify(stateDir)}, home: ${JSON.stringify(hidden)} },${tools ? `\n  sessions: { tools: ${JSON.stringify(tools)} },` : ""}
};
`,
  );
  git(root, "init", "-q", "-b", "main");
  git(
    root,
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
  const engine = join(base, "engine");
  mkdirSync(join(engine, "bin"), { recursive: true });
  writeFileSync(join(engine, "bin", "guard.mjs"), "// stand-in guard\n");
  const bin = join(base, "bin");
  mkdirSync(bin);
  for (const [name, body] of [
    ["orca", `process.stdout.write(JSON.stringify({ ok: true }) + "\\n");`],
    ["gh", `process.stdout.write("[]\\n");`],
    ["kim", `process.stdout.write("{}\\n");`],
  ]) {
    writeFileSync(join(bin, name), `#!${process.execPath}\n${body}`);
    chmodSync(join(bin, name), 0o755);
  }
  const state = {
    version: 1,
    items: {},
    ranking: [],
    line: "running",
    parallel: 5,
  };
  for (const [id, station] of [
    ["i1", "verify"],
    ["i2", "build"],
  ]) {
    const worktree = join(base, "ws", id);
    mkdirSync(join(base, "ws"), { recursive: true });
    git(root, "worktree", "add", "-q", "-b", `factory/${id}`, worktree);
    state.items[id] = {
      ...newItem({
        id,
        kind: "change",
        title: `Item ${id}`,
        source: { issue: 1 },
      }),
      station,
      branch: `factory/${id}`,
      worktree,
    };
  }
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "state.json"), JSON.stringify(state, null, 2));
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: engine,
    FACTORY_NO_RETRO: "1",
  };
  for (const k of Object.keys(env))
    if (
      k.startsWith("FACTORY_") &&
      !["FACTORY_ENGINE_HOME", "FACTORY_NO_RETRO"].includes(k)
    )
      delete env[k];
  const run = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  // The lean argv the stand-in runs (no kim factory here, so not relayed).
  const chat = (id) =>
    sessionCommand(state, {
      cwd: state.items[id].worktree,
      argv: [
        "--session-id",
        "11111111-1111-1111-1111-111111111111",
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
      ],
      real: "/bin/real-claude",
      launches: (x) => readLaunch(stateDir, x),
    }).args;
  return { stateDir, run, chat };
}

test("factory launch records the role's tool set, and the verifier's chat gets only those tools", () => {
  const p = project({ verifier: ["Bash", "Read", "Grep", "Glob"] });
  let r = p.run("launch", "i1", "--mode", "review");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readLaunch(p.stateDir, "i1").tools, [
    "Bash",
    "Read",
    "Grep",
    "Glob",
  ]);
  const lean = p.chat("i1");
  const i = lean.indexOf("--tools");
  assert.equal(lean[i + 1], "Bash,Read,Grep,Glob");
  const offered = lean[i + 1].split(",");
  for (const t of ["Edit", "Write", "NotebookEdit", "Agent"])
    assert.ok(!offered.includes(t));
  // The builder has no entry: no list, and the same argv as a project without sessions.tools.
  r = p.run("launch", "i2");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readLaunch(p.stateDir, "i2").tools, null);
  const bare = project(null);
  assert.equal(bare.run("launch", "i2").status, 0);
  assert.ok(!p.chat("i2").includes("--tools"));
  assert.deepEqual(p.chat("i2"), bare.chat("i2"));
});
