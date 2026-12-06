// The factory's sessions in kim. Orca runs each factory session as a chat: it starts `claude` in
// stream-json mode and draws the stream. The factory puts a stand-in `claude` ahead of the real one
// on the PATH (`factory install` writes it; README, "Sessions in kim"). The stand-in hands every
// other use of `claude` straight to the real one. A factory session's chat goes through
// `kim factory relay` instead, which passes the stream through untouched both ways. It also sends
// kim the session's key events (started, approval needed, stopped, ended), a snapshot of the
// conversation at each stop, and the live stream only while the owner has the session open, and
// it takes the owner's approvals and replies back to Claude. Pure, so it is tested directly.

import { role } from "./machine.mjs";
import { isInside, itemAt } from "./store.mjs";

// Roles whose sessions read what the owner's kim must not hold: the contract writes the hidden
// scenarios, and the verifier runs them. Their sessions send kim events with no content (the
// tool's name and description, not its input), and no snapshot or live stream.
export const SECRET_ROLES = new Set(["contract", "verifier"]);

// Orca's chats run Claude in stream-json; a terminal or a one-off `claude -p` doesn't.
export const isChat = (argv) =>
  argv.some(
    (a, i) =>
      a === "--input-format=stream-json" ||
      (a === "--input-format" && argv[i + 1] === "stream-json"),
  );

// A factory session starts lean (measured 2026-12-04: 54k tokens before its first word, half of
// it the owner's own setup). Orca starts every chat with the owner's settings; a factory chat
// keeps only what a session needs from them (permissions, hooks, env, effort) and drops the rest:
//   - user-level settings sources: the owner's CLAUDE.md, auto-memory index, user skills and
//     plugins (the user settings it keeps go in by --settings instead);
//   - every MCP server and claude.ai connector (--strict-mcp-config, ENABLE_CLAUDEAI_MCP_SERVERS);
//   - Claude Code's bundled skills, the Artifact and Workflow tools, and tools no role uses;
// and keeps the project's CLAUDE.md, AGENTS.md and skills. It compacts at about 150k tokens
// (COMPACT_WINDOW less Claude Code's 33k buffer) instead of growing toward the 1M window, and the
// short stations write the prompt cache for 5 minutes, not an hour (SHORT_ROLES).
export const COMPACT_WINDOW = "185k";
export const SHORT_ROLES = new Set([
  "verifier",
  "design",
  "ci-fixer",
  "retro",
  "repair",
]);
export const LEAN_ENV = {
  ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: "1",
  CLAUDE_CODE_DISABLE_ARTIFACT: "1",
  CLAUDE_CODE_DISABLE_WORKFLOWS: "1",
};
// What Orca's chat environment carries that a factory session doesn't want: the Artifact tool,
// the LSP tool, and the notes and messaging of a Claude session that started another.
export const LEAN_UNSET = [
  "CLAUDE_CODE_ARTIFACT",
  "ENABLE_LSP_TOOL",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDECODE",
];
// The session's environment: the one it was started with, less LEAN_UNSET, plus `env`.
export function leanEnv(base, env = {}) {
  const out = { ...base };
  for (const k of LEAN_UNSET) delete out[k];
  return { ...out, ...env };
}
export const UNUSED_TOOLS = [
  "NotebookEdit",
  "CronCreate",
  "CronDelete",
  "CronList",
  "ScheduleWakeup",
  "RemoteTrigger",
  "PushNotification",
  "DesignSync",
];
// The owner's user settings a factory session doesn't take: plugins and their marketplaces, the
// status line, and memory and skill choices (the lean launch sets its own).
const DROPPED = [
  "enabledPlugins",
  "extraKnownMarketplaces",
  "statusLine",
  "skillOverrides",
  "autoMemoryEnabled",
  "autoMemoryDirectory",
  "claudeMdExcludes",
  "advisorModel",
];
// Flags the lean launch sets itself, so Orca's are taken out first (with their value, when the
// value is the next argument rather than after `=`).
const REPLACED = [
  "--setting-sources",
  "--settings",
  "--strict-mcp-config",
  "--autocompact",
  "--plugin-dir",
  "--advisor",
];
const TAKES_VALUE = new Set([
  "--setting-sources",
  "--settings",
  "--autocompact",
  "--plugin-dir",
  "--advisor",
]);
// Skills Claude Code lists even with its bundled skills off, which no station uses.
export const BUILT_IN_SKILLS = ["plugin-authoring"];

// The skills a session may see: the project's own (its .claude/skills), all of them, or only
// those `allow` names (the config's `sessions.skills`). Everything else is off.
export function skillOverrides(projectSkills = [], allow = null) {
  const off = [
    ...BUILT_IN_SKILLS,
    ...(allow ? projectSkills.filter((n) => !allow.includes(n)) : []),
  ];
  return Object.fromEntries(off.map((n) => [n, "off"]));
}

const flagName = (a) => a.split("=")[0];
const hasFlag = (argv, ...names) =>
  argv.some((a) => names.includes(flagName(a)));

// The session id a chat runs under: Orca names it (`--session-id`), or resumes one.
export function sessionIdOf(argv) {
  for (let i = 0; i < argv.length; i++) {
    const [name, value] = argv[i].split(/=(.*)/s);
    if (["--session-id", "--resume", "-r"].includes(name))
      return value ?? argv[i + 1] ?? null;
  }
  return null;
}

// The argv and environment for a lean factory session of `role`. `user` is the owner's user
// settings (the settings.json in $CLAUDE_CONFIG_DIR); `read` reads a --settings file Orca names.
// `skills` is skillOverrides' answer. `resume`, a builder's earlier session id, continues that conversation under Orca's new id
// (--resume with --fork-session), so Orca still knows the chat by the id it gave it. `advisor`
// is the model id of the builder's advisor (Claude Code's advisor tool, `--advisor`; models.mjs),
// or null: only the factory chooses it, never the owner's own `advisorModel`. `tools`, the role's
// list from the config's `sessions.tools` (issue #166), or null: the session is offered only
// those (`--tools`), and none of them is disallowed.
export function leanArgs(
  argv,
  {
    role: r,
    user = {},
    resume = null,
    read = null,
    skills = {},
    home = null,
    configDir = null,
    codeMode = false,
    advisor = null,
    tools = null,
  } = {},
) {
  let orca = {};
  const args = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const name = flagName(a);
    if (!REPLACED.includes(name)) {
      args.push(a);
      continue;
    }
    const inline = a.includes("=") ? a.slice(a.indexOf("=") + 1) : null;
    const value = inline ?? (TAKES_VALUE.has(name) ? argv[++i] : null);
    if (name === "--settings" && value != null) {
      try {
        orca = JSON.parse(value);
      } catch {
        try {
          orca = read ? JSON.parse(read(value)) : {};
        } catch {
          orca = {};
        }
      }
    }
  }
  const kept = Object.fromEntries(
    Object.entries(user ?? {}).filter(([k]) => !DROPPED.includes(k)),
  );
  const short = SHORT_ROLES.has(r);
  const fromOrca = { ...orca };
  delete fromOrca.advisorModel;
  const settings = {
    ...kept,
    ...fromOrca,
    autoMemoryEnabled: false,
    disableBundledSkills: true,
    skillOverrides: skills,
    // The owner's own CLAUDE.md files: Claude Code reads ~/.claude/CLAUDE.md as a project file
    // too, from any checkout under the home folder.
    ...(home
      ? {
          claudeMdExcludes: [
            `${home}/.claude/CLAUDE.md`,
            `${home}/CLAUDE.md`,
            ...(configDir ? [`${configDir}/CLAUDE.md`] : []),
          ],
        }
      : {}),
    ...(short ? { promptCacheTtl: "5m" } : {}),
    // Claude Code's experimental code mode (the config's `sessions.codeMode`): only through
    // settings, since `claude -p` refuses it as a plain variable.
    ...(codeMode
      ? {
          env: {
            ...(kept.env ?? {}),
            ...(orca.env ?? {}),
            CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "1",
          },
        }
      : {}),
  };
  const toolSet = Array.isArray(tools) ? tools : [];
  const resuming =
    resume &&
    hasFlag(argv, "--session-id") &&
    !hasFlag(argv, "--resume", "-r", "--continue", "-c");
  return {
    args: [
      ...args,
      "--setting-sources",
      "project,local",
      "--strict-mcp-config",
      "--exclude-dynamic-system-prompt-sections",
      "--autocompact",
      COMPACT_WINDOW,
      `--disallowedTools=${UNUSED_TOOLS.filter((t) => !toolSet.includes(t)).join(",")}`,
      ...(toolSet.length ? ["--tools", toolSet.join(",")] : []),
      ...(resuming ? [`--resume=${resume}`, "--fork-session"] : []),
      ...(advisor ? ["--advisor", advisor] : []),
      "--settings",
      JSON.stringify(settings),
    ],
    env: {
      ...LEAN_ENV,
      ...(short ? { CLAUDE_CODE_PROMPT_CACHE_TTL: "5m" } : {}),
    },
    resumed: resuming ? resume : null,
  };
}

// How long after a launch its resume still applies: the chat starts within seconds of
// `orca agent launch`, and Orca restarting it later passes its own --resume anyway.
const RESUME_FRESH_MS = 10 * 60_000;

// What the stand-in runs for `claude <argv>` in `cwd`. A chat in an open item's workspace, or in
// the standing retro workspace, is a factory session: it runs lean (leanArgs) and has a `record`
// (relay.mjs writes it, with its pid, for the session's item and station). An item's chat goes
// through the relay while the factory is on kim; `kim` is the project's kim factory when its
// config names one, else the state's. `launches(id)` is what `launch` left for the item
// (sessions.mjs, readLaunch): a builder session to resume, and the skills allowed. Everything
// else is the real Claude, unchanged.
export function sessionCommand(
  state,
  {
    cwd,
    argv,
    real,
    kim = null,
    user = {},
    read = null,
    projectSkills = [],
    launches = () => null,
    home = null,
    configDir = null,
    now = Date.now(),
  },
) {
  const direct = { command: real, args: argv, relayed: false };
  if (!isChat(argv) || !state) return direct;
  const item = itemAt({ items: state.items ?? {} }, cwd);
  if (!item && state.retroWorktree && isInside(cwd, state.retroWorktree)) {
    // A Retro station's session launched here (launch.mjs, launchRetroStation) is the item's.
    const of = launches("retro")?.item;
    const forItem =
      of && state.items?.[of]?.station === "retro" ? String(of) : null;
    const lean = leanArgs(argv, {
      role: "retro",
      user,
      read,
      home,
      configDir,
      skills: skillOverrides(projectSkills, launches("retro")?.skills ?? null),
      codeMode: launches("retro")?.codeMode === true,
      tools: launches("retro")?.tools ?? null,
    });
    return {
      command: real,
      args: lean.args,
      env: lean.env,
      relayed: false,
      record: forItem
        ? { item: forItem, role: "retro", station: "retro" }
        : { item: "retro", role: "retro", station: null },
    };
  }
  // The coordinator behind kim's chat (README, "The chat and the coordinator"): lean, and
  // through the relay while the factory is on kim, which is how its replies reach the chat and
  // the owner's messages reach it. It resumes the session its launch names, when fresh.
  if (
    !item &&
    state.coordinatorWorktree &&
    isInside(cwd, state.coordinatorWorktree)
  ) {
    const l = launches("coordinator");
    const fresh = l?.at && now - Date.parse(l.at) < RESUME_FRESH_MS;
    const lean = leanArgs(argv, {
      role: "coordinator",
      user,
      read,
      home,
      configDir,
      resume: fresh ? (l?.resume ?? null) : null,
      skills: skillOverrides(projectSkills, l?.skills ?? null),
      codeMode: l?.codeMode === true,
      tools: l?.tools ?? null,
    });
    const record = {
      item: "coordinator",
      role: "coordinator",
      station: null,
      resumed: lean.resumed,
    };
    const factory = kim ?? state?.kim?.id;
    if (!factory)
      return {
        command: real,
        args: lean.args,
        env: lean.env,
        relayed: false,
        record,
      };
    return {
      command: "kim",
      args: [
        "factory",
        "relay",
        factory,
        "--item",
        "coordinator",
        "--role",
        "coordinator",
        "--title",
        "Coordinator",
        "--",
        real,
        ...lean.args,
      ],
      env: lean.env,
      lean: lean.args,
      relayed: true,
      secret: false,
      record,
    };
  }
  if (!item || ["done", "dropped"].includes(item.station)) return direct;
  const l = launches(item.id);
  // A session launched for one station whose item has left it before the chat started (a
  // verifier launched for verify, the item now at build) is refused before it does any work,
  // naming where the item is (#302). An old launch record (a chat Orca restarts later, or one
  // the owner opens) doesn't refuse.
  const fresh = l?.at && now - Date.parse(l.at) < RESUME_FRESH_MS;
  if (fresh && l.station && l.role && l.station !== item.station)
    return {
      refused: `factory: this ${l.role} session was launched for ${item.id} at ${l.station}, but ${item.id} is at ${item.station} now, so it doesn't start`,
      record: null,
    };
  const r = role(item);
  if (!r || r === "idle") return direct;
  const resume =
    l?.resume &&
    l.role === r &&
    l.station === item.station &&
    now - Date.parse(l.at) < RESUME_FRESH_MS
      ? l.resume
      : null;
  const lean = leanArgs(argv, {
    role: r,
    user,
    resume,
    read,
    home,
    configDir,
    skills: skillOverrides(projectSkills, l?.skills ?? null),
    codeMode: l?.codeMode === true,
    advisor: l?.role === r ? (l?.advisor ?? null) : null,
    tools: l?.role === r ? (l?.tools ?? null) : null,
  });
  const record = {
    item: item.id,
    role: r,
    station: item.station,
    resumed: lean.resumed,
  };
  const factory = kim ?? state?.kim?.id;
  if (!factory)
    return {
      command: real,
      args: lean.args,
      env: lean.env,
      relayed: false,
      record,
    };
  // A private item's brief is in its sessions' prompts, so none of its sessions carry content.
  const secret = SECRET_ROLES.has(r) || Boolean(item.source?.brief);
  return {
    command: "kim",
    args: [
      "factory",
      "relay",
      factory,
      "--item",
      item.id,
      "--role",
      r,
      "--title",
      `${item.title}`.slice(0, 200),
      ...(secret ? ["--content", "none"] : []),
      "--",
      real,
      ...lean.args,
    ],
    env: lean.env,
    lean: lean.args,
    relayed: true,
    secret,
    record,
  };
}

// The stand-in's shell script. Fast for everything that isn't a factory chat: it finds the real
// `claude` (the next one on the PATH), and hands over unless the call is a stream-json chat whose
// folder is exactly an item's workspace (or the standing retro or coordinator workspace) in an installed project's state (Orca starts chats at
// its root). Only then does Node start, to run `relay.mjs`. `states` are the state files of
// every installed project (`factory install` writes the script again for each new one).
export function standIn({
  relay,
  state = null,
  states = state ? [state] : [],
}) {
  const files = states.map((f) => JSON.stringify(f)).join(" ");
  return `#!/bin/sh
# The factory's stand-in for claude (the engine's session.mjs). Written by factory install.
here=$(cd "$(dirname "$0")" && pwd -P)
real=
old_ifs=$IFS
IFS=:
for d in $PATH; do
  [ -n "$d" ] || continue
  [ "$(cd "$d" 2>/dev/null && pwd -P)" = "$here" ] && continue
  if [ -x "$d/claude" ]; then real="$d/claude"; break; fi
done
IFS=$old_ifs
[ -n "$real" ] || real="$HOME/.local/bin/claude"
case " $* " in
  *" --input-format stream-json "*|*" --input-format=stream-json "*) ;;
  *) exec "$real" "$@" ;;
esac
found=
for s in ${files}; do
  grep -qF -e "\\"worktree\\": \\"$(pwd -P)\\"" -e "\\"retroWorktree\\": \\"$(pwd -P)\\"" -e "\\"coordinatorWorktree\\": \\"$(pwd -P)\\"" "$s" 2>/dev/null && { found=1; break; }
done
[ -n "$found" ] || exec "$real" "$@"
command -v node >/dev/null 2>&1 || exec "$real" "$@"
exec node ${JSON.stringify(relay)} "$real" "$@"
`;
}
