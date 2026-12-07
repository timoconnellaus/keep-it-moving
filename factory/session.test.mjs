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
import {
  isChat,
  leanArgs,
  LEAN_UNSET,
  leanEnv,
  sessionCommand,
  sessionIdOf,
  skillOverrides,
  standIn,
} from "./session.mjs";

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
  assert.deepEqual(r.args.slice(0, 11 + CHAT.length), [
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
  // Lean: the lean arguments follow, and the session is recorded for its item and station.
  assert.ok(r.args.includes("--strict-mcp-config"));
  assert.deepEqual(r.lean, r.args.slice(11));
  assert.deepEqual(r.record, {
    item: "i694",
    role: "builder",
    station: "build",
    resumed: null,
  });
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
  // Not an item's workspace; a finished item; a station with no session.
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
  // No factory in kim: the real claude, but still lean and recorded.
  const noKim = sessionCommand(
    { items: { i694: at("build") } },
    { cwd: "/w/i694", argv: CHAT, real },
  );
  assert.equal(noKim.command, real);
  assert.equal(noKim.relayed, false);
  assert.ok(noKim.args.includes("--strict-mcp-config"));
  assert.equal(noKim.record.role, "builder");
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
  // The standing retro workspace's chats go to node too.
  const retro = join(dir, "retro");
  mkdirSync(retro);
  writeFileSync(
    stateFile,
    JSON.stringify({ items: {}, retroWorktree: retro }, null, 2),
  );
  assert.match(
    run(retro, "--input-format", "stream-json"),
    /^node \/bin\/relay\.mjs /,
  );
});

// Orca's chat argv, as it starts every chat (2026-12-04).
const ORCA = [
  "--output-format",
  "stream-json",
  "--input-format",
  "stream-json",
  "--model=claude-opus-5-5",
  "--setting-sources=user,project,local",
  "--permission-mode=auto",
  "--plugin-dir=/Applications/Orca.app/visuals",
  "--session-id=11111111-1111-1111-1111-111111111111",
  "--settings",
  '{"fastMode":false}',
];
const USER = {
  permissions: { deny: ["Bash(sudo:*)"], defaultMode: "auto" },
  hooks: { Notification: [{ hooks: [{ type: "command", command: "x" }] }] },
  env: { DISABLE_ERROR_REPORTING: "1" },
  enabledPlugins: { "blog@market": true },
  extraKnownMarketplaces: { market: {} },
  statusLine: { type: "command", command: "s" },
};
const settingsOf = (args) => JSON.parse(args[args.indexOf("--settings") + 1]);

test("a lean session drops user-level sources, MCP, plugins and Orca's visuals, and keeps the owner's permissions, hooks and env", () => {
  const { args, env } = leanArgs(ORCA, {
    role: "builder",
    user: USER,
    skills: skillOverrides(["write-extension"]),
    home: "/Users/o",
    configDir: "/Users/o/profile",
  });
  // Orca's own sources, settings and plugin folder are replaced, once each.
  assert.equal(args.filter((a) => a.startsWith("--setting-sources")).length, 1);
  assert.equal(args[args.indexOf("--setting-sources") + 1], "project,local");
  assert.equal(args.filter((a) => a.startsWith("--settings")).length, 1);
  assert.ok(!args.some((a) => a.startsWith("--plugin-dir")));
  for (const flag of [
    "--strict-mcp-config",
    "--exclude-dynamic-system-prompt-sections",
  ])
    assert.ok(args.includes(flag), flag);
  assert.equal(args[args.indexOf("--autocompact") + 1], "185k");
  assert.ok(args.includes("--model=claude-opus-5-5"));
  assert.ok(args.includes("--permission-mode=auto"));
  const settings = settingsOf(args);
  assert.deepEqual(settings.permissions, USER.permissions);
  assert.deepEqual(settings.hooks, USER.hooks);
  assert.deepEqual(settings.env, USER.env);
  assert.equal(settings.fastMode, false, "Orca's own settings are kept");
  for (const k of ["enabledPlugins", "extraKnownMarketplaces", "statusLine"])
    assert.equal(settings[k], undefined, k);
  assert.equal(settings.autoMemoryEnabled, false);
  assert.equal(settings.disableBundledSkills, true);
  assert.deepEqual(settings.skillOverrides, { "plugin-authoring": "off" });
  assert.deepEqual(settings.claudeMdExcludes, [
    "/Users/o/.claude/CLAUDE.md",
    "/Users/o/CLAUDE.md",
    "/Users/o/profile/CLAUDE.md",
  ]);
  assert.equal(settings.promptCacheTtl, undefined, "a builder keeps the hour");
  assert.equal(env.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
  assert.equal(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
  assert.equal(env.CLAUDE_CODE_PROMPT_CACHE_TTL, undefined);
  // Orca's chat environment loses what a factory session doesn't want.
  const e = leanEnv(
    { CLAUDE_CODE_ARTIFACT: "1", PATH: "/bin", ORCA_X: "1" },
    env,
  );
  for (const k of LEAN_UNSET) assert.equal(e[k], undefined, k);
  assert.equal(e.PATH, "/bin");
  assert.equal(e.ORCA_X, "1");
});

test("the short stations write the prompt cache for five minutes", () => {
  for (const role of ["verifier", "design", "ci-fixer", "retro"]) {
    const { args, env } = leanArgs(ORCA, { role });
    assert.equal(settingsOf(args).promptCacheTtl, "5m", role);
    assert.equal(env.CLAUDE_CODE_PROMPT_CACHE_TTL, "5m", role);
  }
  for (const role of ["builder", "contract", "designer"])
    assert.equal(
      leanArgs(ORCA, { role }).env.CLAUDE_CODE_PROMPT_CACHE_TTL,
      undefined,
    );
});

test("only the project's own skills are listed, or those the config allows", () => {
  assert.deepEqual(skillOverrides(["a", "b"]), { "plugin-authoring": "off" });
  assert.deepEqual(skillOverrides(["a", "b"], ["a"]), {
    "plugin-authoring": "off",
    b: "off",
  });
});

test("code mode goes in by settings only when the config turns it on", () => {
  assert.equal(
    settingsOf(leanArgs(ORCA, { role: "builder", user: USER }).args).env
      .CLAUDE_CODE_EXPERIMENTAL_CODE_MODE,
    undefined,
  );
  const on = settingsOf(
    leanArgs(ORCA, { role: "builder", user: USER, codeMode: true }).args,
  );
  assert.equal(on.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE, "1");
  assert.equal(on.env.DISABLE_ERROR_REPORTING, "1");
});

test("a builder launched to resume continues its last session under Orca's new id", () => {
  const launched = (extra = {}) => ({
    role: "builder",
    station: "build",
    at: new Date(Date.now() - 60_000).toISOString(),
    resume: "old-session",
    ...extra,
  });
  const run = (l, argv = ORCA, item = at("build")) =>
    sessionCommand(state(item), {
      cwd: "/w/i694",
      argv,
      real,
      launches: () => l,
    });
  const r = run(launched());
  assert.ok(r.lean.includes("--resume=old-session"));
  assert.ok(r.lean.includes("--fork-session"));
  assert.equal(r.record.resumed, "old-session");
  assert.equal(sessionIdOf(r.lean), "11111111-1111-1111-1111-111111111111");
  // Not when the launch is old, or Orca resumes the chat itself.
  const none = (x) =>
    assert.ok(!x.lean.some((a) => a.startsWith("--resume=old")));
  none(run(launched({ at: new Date(Date.now() - 3_600_000).toISOString() })));
  none(run(launched({ resume: null })));
  none(run(launched(), [...CHAT]));
  // A fresh launch for another station than the item's doesn't start at all (#302).
  assert.match(run(launched({ station: "verify" })).refused, /is at build/);
  assert.match(run(launched(), ORCA, at("verify")).refused, /is at verify/);
});

test("the standing retro workspace's chats run lean too, recorded under retro, not relayed", () => {
  const s = { ...state(at("build")), retroWorktree: "/w/retro" };
  const r = sessionCommand(s, { cwd: "/w/retro", argv: ORCA, real });
  assert.equal(r.command, real);
  assert.equal(r.relayed, false);
  assert.deepEqual(r.record, { item: "retro", role: "retro", station: null });
  assert.equal(settingsOf(r.args).promptCacheTtl, "5m");
});

test("the coordinator's chats go through kim's relay as the coordinator, resuming the session its fresh launch names (kim #312)", () => {
  const s = {
    kim: { id: "fac" },
    items: {},
    coordinatorWorktree: "/w/coordinator",
  };
  const launch =
    (extra = {}) =>
    () => ({
      role: "coordinator",
      at: new Date(Date.now() - 60_000).toISOString(),
      resume: "chat-session",
      ...extra,
    });
  const r = sessionCommand(s, {
    cwd: "/w/coordinator",
    argv: ORCA,
    real,
    launches: launch(),
  });
  assert.equal(r.command, "kim");
  assert.deepEqual(r.args.slice(0, 9), [
    "factory",
    "relay",
    "fac",
    "--item",
    "coordinator",
    "--role",
    "coordinator",
    "--title",
    "Coordinator",
  ]);
  assert.equal(r.relayed, true);
  assert.equal(r.record.item, "coordinator");
  assert.ok(r.lean.includes("--resume=chat-session"));
  // A stale launch starts fresh; a factory not on kim runs the chat plainly.
  const stale = sessionCommand(s, {
    cwd: "/w/coordinator",
    argv: ORCA,
    real,
    launches: launch({ at: new Date(Date.now() - 3_600_000).toISOString() }),
  });
  assert.ok(!stale.lean.some((a) => a.startsWith("--resume=chat")));
  const plain = sessionCommand(
    { ...s, kim: null },
    { cwd: "/w/coordinator", argv: ORCA, real, launches: launch() },
  );
  assert.equal(plain.command, real);
  assert.equal(plain.relayed, false);
});

test("the builder's advisor goes in as --advisor, only from the factory's launch: never the owner's own", () => {
  const advisorOf = (args) => {
    const i = args.indexOf("--advisor");
    return i < 0 ? null : args[i + 1];
  };
  const owner = { ...USER, advisorModel: "fable" };
  // The owner's /advisor choice and any --advisor Orca passes are taken out.
  const plain = leanArgs([...ORCA, "--advisor", "fable"], {
    role: "builder",
    user: owner,
  }).args;
  assert.equal(advisorOf(plain), null);
  assert.equal(settingsOf(plain).advisorModel, undefined);
  const advised = leanArgs(ORCA, {
    role: "builder",
    user: owner,
    advisor: "claude-opus-5-5",
  }).args;
  assert.equal(advisorOf(advised), "claude-opus-5-5");
  assert.equal(settingsOf(advised).advisorModel, undefined);
  // From the launch the factory left, for the station's own role only.
  const run = (l, item = at("build")) =>
    sessionCommand(state(item), {
      cwd: "/w/i694",
      argv: ORCA,
      real,
      launches: () => l,
    });
  const l = {
    role: "builder",
    station: "build",
    at: new Date().toISOString(),
    advisor: "claude-opus-5-5",
  };
  assert.equal(advisorOf(run(l).lean), "claude-opus-5-5");
  assert.equal(advisorOf(run({ ...l, role: "contract" }).lean), null);
  assert.match(run(l, at("verify")).refused, /is at verify/);
});

test("a role's tool set from the config goes in as --tools, none of it disallowed, only from the factory's launch for that role", () => {
  const toolsOf = (args) => {
    const i = args.indexOf("--tools");
    return i < 0 ? null : args[i + 1];
  };
  const disallowed = (args) =>
    args
      .find((a) => a.startsWith("--disallowedTools="))
      .slice("--disallowedTools=".length)
      .split(",");
  const narrowed = leanArgs(ORCA, {
    role: "verifier",
    user: USER,
    tools: ["Bash", "Read", "Grep", "Glob", "NotebookEdit"],
  }).args;
  assert.equal(toolsOf(narrowed), "Bash,Read,Grep,Glob,NotebookEdit");
  assert.ok(!disallowed(narrowed).includes("NotebookEdit"));
  // No list: the argv is today's.
  assert.deepEqual(
    leanArgs(ORCA, { role: "builder", user: USER, tools: null }).args,
    leanArgs(ORCA, { role: "builder", user: USER }).args,
  );
  const run = (l, item = at("verify")) =>
    sessionCommand(state(item), {
      cwd: "/w/i694",
      argv: ORCA,
      real,
      launches: () => l,
    });
  const l = {
    role: "verifier",
    station: "verify",
    at: new Date().toISOString(),
    tools: ["Bash", "Read", "Grep", "Glob"],
  };
  const r = run(l);
  assert.equal(toolsOf(r.lean), "Bash,Read,Grep,Glob");
  const after = r.args.slice(r.args.indexOf("--") + 1);
  assert.equal(toolsOf(after), "Bash,Read,Grep,Glob");
  for (const t of l.tools) assert.ok(!disallowed(r.lean).includes(t));
  // Another station's fresh launch doesn't start (#302); none gives no --tools and today's argv.
  assert.match(run(l, at("build")).refused, /is at build/);
  assert.deepEqual(
    run({ ...l, role: "builder", station: "build", tools: null }, at("build"))
      .lean,
    run(null, at("build")).lean,
  );
  // The retro's from its own launch.
  const s = { ...state(at("build")), retroWorktree: "/w/retro" };
  const retro = sessionCommand(s, {
    cwd: "/w/retro",
    argv: ORCA,
    real,
    launches: (id) =>
      id === "retro" ? { role: "retro", tools: ["Read"] } : null,
  });
  assert.equal(toolsOf(retro.args), "Read");
});
