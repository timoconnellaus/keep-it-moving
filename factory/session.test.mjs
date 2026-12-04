import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import { isChat, sessionCommand, standIn } from "./session.mjs";

const CHAT = [
  "--output-format",
  "stream-json",
  "--input-format",
  "stream-json",
  "--resume=abc",
];
const real = "/bin/real-claude";
const at = (station, extra = {}) => ({
  ...newItem({
    id: "i694",
    kind: "bug",
    title: "Door scanner",
    source: { issue: 694 },
    ...extra,
  }),
  station,
  worktree: "/w/i694",
});
const state = (item) => ({ kim: { id: "fac" }, items: { [item.id]: item } });

test("an Orca chat in an open item's workspace goes through kim's relay, with its role", () => {
  const r = sessionCommand(state(at("build")), {
    cwd: "/w/i694",
    argv: CHAT,
    real,
  });
  assert.equal(r.command, "kim");
  assert.deepEqual(r.args, [
    "factory",
    "relay",
    "fac",
    "--item",
    "i694",
    "--role",
    "builder",
    "--title",
    "Door scanner",
    "--",
    real,
    ...CHAT,
  ]);
});

test("the contract and the verifier, and any session of a private item, carry no content", () => {
  for (const station of ["contract", "verify"])
    assert.ok(
      sessionCommand(state(at(station)), {
        cwd: "/w/i694",
        argv: CHAT,
        real,
      }).args.includes("none"),
    );
  const priv = at("build", { source: { brief: true } });
  assert.equal(
    sessionCommand(state(priv), { cwd: "/w/i694", argv: CHAT, real }).secret,
    true,
  );
});

test("everything else is the real claude, unchanged", () => {
  const direct = { command: real, args: CHAT, relayed: false };
  // Not a chat (a terminal, or claude -p).
  assert.deepEqual(
    sessionCommand(state(at("build")), {
      cwd: "/w/i694",
      argv: ["-p", "hi"],
      real,
    }),
    {
      command: real,
      args: ["-p", "hi"],
      relayed: false,
    },
  );
  // Not an item's workspace; a finished item; a station with no session; no factory in kim.
  assert.deepEqual(
    sessionCommand(state(at("build")), { cwd: "/elsewhere", argv: CHAT, real }),
    direct,
  );
  assert.deepEqual(
    sessionCommand(state(at("done")), { cwd: "/w/i694", argv: CHAT, real }),
    direct,
  );
  assert.deepEqual(
    sessionCommand(state(at("merge")), { cwd: "/w/i694", argv: CHAT, real }),
    direct,
  );
  assert.deepEqual(
    sessionCommand(
      { items: { i694: at("build") } },
      { cwd: "/w/i694", argv: CHAT, real },
    ),
    direct,
  );
  assert.equal(isChat(["--input-format=stream-json"]), true);
  assert.equal(isChat(["--input-format", "text"]), false);
});

test("the stand-in script hands over to the next claude on the PATH, and only a factory chat to node", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "stand-in-")));
  const shim = join(dir, "shim");
  const realDir = join(dir, "real");
  const work = join(dir, "i694");
  for (const d of [shim, realDir, work]) mkdirSync(d);
  const exe = (file, body) => {
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  };
  exe(join(realDir, "claude"), 'echo "real $*"');
  // A fake node that says what it would run.
  exe(join(realDir, "node"), 'echo "node $*"');
  const stateFile = join(dir, "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({ items: { i694: { worktree: work } } }, null, 2),
  );
  exe(
    join(shim, "claude"),
    standIn({ relay: "/bin/relay.mjs", state: stateFile }).replace(
      /^#!.*\n/,
      "",
    ),
  );
  const run = (cwd, ...args) =>
    execFileSync(join(shim, "claude"), args, {
      cwd,
      encoding: "utf8",
      env: { PATH: `${shim}:${realDir}:/usr/bin:/bin`, HOME: dir },
    }).trim();
  assert.equal(run(work, "-p", "hi"), "real -p hi");
  assert.equal(
    run(dir, "--input-format", "stream-json"),
    "real --input-format stream-json",
  );
  assert.match(
    run(work, "--input-format", "stream-json", "--resume=abc"),
    /^node \/bin\/relay\.mjs .*\/real\/claude --input-format stream-json --resume=abc$/,
  );
});
