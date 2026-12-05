// A session's liveness where `ps` can't run (#272, #273): the checks' sandbox on macOS denies it,
// and every session then read as stopped, so the heartbeat's stop of a session was never made.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { isLive } from "./sessions.mjs";

const cantSay = () => undefined;

test("Given ps can't run, when a session's pid is alive, then it reads as live", () => {
  assert.equal(isLive({ pid: process.pid }, { command: cantSay }), true);
});

test("Given ps can't run, when a session's pid has exited, then it reads as stopped", () => {
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  assert.equal(isLive({ pid: gone }, { command: cantSay }), false);
});

test("Given ps runs, when the pid runs something other than the relay, then it reads as stopped", () => {
  assert.equal(
    isLive({ pid: process.pid }, { command: () => "node something.mjs" }),
    false,
  );
  assert.equal(
    isLive({ pid: process.pid }, { command: () => "node relay.mjs" }),
    true,
  );
  assert.equal(isLive({ pid: process.pid }, { command: () => null }), false);
});

test("Given ps runs, when the session's pid has no process, then it reads as stopped", () => {
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  assert.equal(isLive({ pid: gone }), false);
});
