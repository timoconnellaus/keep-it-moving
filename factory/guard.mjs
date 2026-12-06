#!/usr/bin/env node
// Claude Code PreToolUse hook for factory sessions (README.md, "Guards"). It acts only in an
// item's workspace, and only from what the factory's state says that item is doing:
//
// - No session may reach the factory's home (the hidden scenarios, the state file) except the
//   contract session, which writes the scenarios. The scenario runner is a script, not a session.
// - The CI fixer may not edit tests: assertions, rows-read budgets and scenarios stay as verified.
// - Only a factory item may change the project's screen checks (its config's `screens.checks`).
// - A command that takes one of the machine's slots (its config's `run`, with a `slot`) runs
//   through `factory run`, which waits for a free slot, never directly.
//
// Elsewhere, or when the factory has no state, it allows everything. Exit code 2 refuses the call
// and shows the reason to the session. The hook runs as `node guard.mjs --project <root>`
// (factory.mjs, guardWorkspace), so it reads that project's state, home and rules.

import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { slottedIn } from "./browser.mjs";
import { role } from "./machine.mjs";
import { loadProject, projectRoot, takeProject } from "./project.mjs";
import { home, itemAt, load, real, useProject } from "./store.mjs";

// A shell command that could change a file: redirection, in-place edits, moves, copies, git
// checkouts and scripts.
const BASH_WRITE =
  /(>|\bsed\b|\btee\b|\bmv\b|\bcp\b|\brm\b|\bgit\s+(checkout|restore|apply)|\bnode\b|\bpython|\bperl\b|\bpatch\b)/;
// Code that could change a file: the file tools and Node's writes.
const CODE_WRITE =
  /\b(Edit|Write|MultiEdit|writeFile|appendFile|rename|unlink|rm|copyFile|cp)\w*\s*\(/;
export const TEST_FILE =
  /(\.test\.[cm]?[jt]sx?|\.spec\.[cm]?[jt]sx?|\/e2e\/|\/test\/|\/tests\/|\/__tests__\/|\/acceptance\/)/;
const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
// Code mode's tool (the config's `sessions.codeMode`). Measured 2026-12-04 (Claude Code 2.1.336):
// its JavaScript runs in a sealed context (no require or import), and each tool it calls (Bash,
// Read, Edit...) reaches this hook and the permissions as that tool, so the rules below hold
// call by call; the REPL call itself may not reach the hook at all. Its code is still held to the
// Bash rules here, in case a version sends it.
const CODE_TOOL = "REPL";
const isShell = (input) =>
  input.tool_name === "Bash" || input.tool_name === CODE_TOOL;
const shellText = (input) =>
  input.tool_name === CODE_TOOL
    ? input.tool_input?.code
    : input.tool_input?.command;

// A wildcard path never names the home, so check every wildcard in the call (with ~ and $HOME
// resolved) against the home's own path, one segment at a time: `cat ~/.c*/sc*/*` is caught here,
// not only by the sandbox. It never reads the disk. Expanding the patterns did, and a regular
// expression or a sed script (`s/.*//`) walked the whole disk from / before every tool call.
export function globsInto(text, factoryHome) {
  const tokens =
    text.match(
      /(?:~|\$HOME|\$\{HOME\}|\/)[^\s"'`;|&<>()]*[*?[][^\s"'`;|&<>()]*/g,
    ) ?? [];
  const home = factoryHome.split("/").filter(Boolean);
  return tokens.some((raw) =>
    reaches(raw.replace(/^(~|\$HOME|\$\{HOME\})/, homedir()), home),
  );
}

// The text whose wildcards could be expanded (#116). A file tool's content is never a path, so
// only its path fields count: a doc comment's opener (a slash and two stars) read as a glob
// reached every home. In a shell command, a heredoc's body is data the shell never expands, so
// it is dropped; quoted strings stay, since a script may glob them.
function globText(input) {
  if (WRITE_TOOLS.has(input.tool_name))
    return [input.tool_input?.file_path, input.tool_input?.notebook_path]
      .filter(Boolean)
      .join(" ")
      .replace(/\/{2,}/g, "/");
  const shell = isShell(input) ? (shellText(input) ?? "") : null;
  if (shell === null)
    return JSON.stringify(input.tool_input ?? {}).replace(/\/{2,}/g, "/");
  return withoutHeredocs(shell).replace(/\/{2,}/g, "/");
}

// A shell command without its heredoc bodies: from the line after `<<WORD` (or `<<-`, quoted or
// not) to the line that is that word alone.
export function withoutHeredocs(command) {
  const lines = command.split("\n");
  const out = [];
  const ends = [];
  for (const line of lines) {
    if (ends.length) {
      const word = ends[0];
      if (line.replace(/^\t+/, "") === word) ends.shift();
      continue;
    }
    out.push(line);
    for (const m of line.matchAll(/<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/g))
      ends.push(m[2]);
  }
  return out.join("\n");
}

// Whether an absolute glob could match the home or anything in it. `**` can reach anywhere.
function reaches(pattern, home) {
  if (!pattern.startsWith("/")) return false;
  const parts = pattern.split("/").filter(Boolean);
  for (let i = 0; i < home.length; i++) {
    const part = parts[i];
    if (part === undefined) return false; // It stops above the home.
    if (part.includes("**")) return true;
    if (!segment(part).test(home[i])) return false;
  }
  return true; // It names the home or something inside it.
}

// One path segment's glob as a regular expression: * and ? stay within the segment.
function segment(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "[") {
      const close = glob.indexOf("]", i + 1);
      if (close === -1) re += "\\[";
      else {
        re += `[${glob
          .slice(i + 1, close)
          .replace(/^!/, "^")
          .replace(/\\/g, "\\\\")}]`;
        i = close;
      }
    } else re += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  try {
    return new RegExp(`^${re}$`);
  } catch {
    return /.*/; // A class it can't read: assume it could match.
  }
}

// `factory` and `gh` run outside the sandbox only when called plainly (no cd, pipe, redirect,
// `;`, `&&` or `$(...)`): in a compound call they run sandboxed and fail (EPERM on the state file,
// a TLS error from gh). Refuse those with the reason, so the session retries plainly.
export function compoundCall(command) {
  const bare = String(command ?? "")
    .replace(/'[^']*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""');
  if (!/(^|[;&|(`]\s*|\$\(\s*)(factory|gh)\s/.test(bare)) return null;
  const lead = /^\s*(factory|gh)\s/.test(bare);
  const plain = lead && !/[;&|<>`]|\$\(/.test(bare);
  // A backtick anywhere, raw, quoted or escaped, makes Claude Code's sandbox treat the call as
  // compound and run it sandboxed (i150's verdict failed with EPERM on the state file, #242). The
  // text is usually Markdown naming code, so point at the file flags: the session resends the
  // real text from a file rather than trying the command out (#189).
  if (lead && /`/.test(String(command)) && !/[;&|<>]|\$\(/.test(bare))
    return "Nothing was sent: a backtick anywhere in a `factory` or `gh` call, even quoted or escaped, runs it inside the sandbox, where it fails. Put the Markdown in a file in this workspace and pass it: `factory event ... --detail-file <path>` for factory, `--body-file <path>` for gh (gh pr create, gh pr comment, gh issue comment). Resend the real text that way; nothing in this command ran.";
  if (plain && /\$\(/.test(String(command)))
    return "Write `factory` and `gh` text without $( anywhere, even quoted or escaped: with one, the call runs inside the sandbox and fails. Put the text in a file and pass it with --detail-file <path> (factory) or --body-file <path> (gh). Nothing in this command ran.";
  return plain
    ? null
    : "Run `factory` and `gh` as a plain command, on their own: no cd, pipe, redirect, `;`, `&&` or `$(...)`. Only a plain call runs outside the sandbox; this one would fail inside it. The commands already run in this workspace. Nothing in this command ran, including any file it would have written.";
}

// A shell line that runs a slotted command directly (the config's `run`): the refusal, naming
// the `factory run` form, or null.
export function slottedCall(command, run) {
  const [hit] = slottedIn(command, run);
  if (!hit) return null;
  const quote = (a) =>
    /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`;
  const form = ["factory run", hit.name, ...hit.args.map(quote)].join(" ");
  return `\`${hit.name}\` takes one of the machine's ${hit.slot} slots, shared by every session and project: run it as \`${form}\` (plainly, on its own), which waits for a free slot and runs it in this workspace.`;
}

// The coordinator behind kim's chat (README.md, "The chat and the coordinator") prepares and
// the owner confirms: what is only the owner's is refused here, by the engine, whatever the
// session's prompt says. `factory` refuses its own owner-only commands (chat.mjs,
// coordinatorRefusal); this hook refuses the same through gh, kim and its settings.
const COORDINATOR_SHELL = [
  [
    /\bgh\s+pr\s+merge\b/,
    "The coordinator doesn't merge: the heartbeat merges what is verified and green.",
  ],
  [
    /\bgh\s+pr\s+review\b[^\n]*--approve\b|\bgh\s+pr\s+review\b[^\n]*\s-a\b/,
    "The coordinator doesn't approve a PR: a gate is the owner's, in kim.",
  ],
  [
    /\bgh\s+(repo\s+(edit|delete|rename|archive|unarchive|deploy-key)|secret|variable|ruleset|auth|ssh-key|gpg-key)\b/,
    "The coordinator doesn't change GitHub's settings, secrets or identity: those are the owner's.",
  ],
  [
    /\bgh\s+issue\s+create\b/,
    "A new item is a draft: `factory draft new ...`, which the engine files as an issue on the owner's confirm in kim.",
  ],
  [
    /\bkim\s+(factory|login|logout|key|keys|account|cloud|token)\b/,
    "The coordinator doesn't call kim: it talks to the owner in its replies, and the engine is the factory's link to kim.",
  ],
];
export function coordinatorCall(input, factoryHome) {
  const path =
    input.tool_input?.file_path ?? input.tool_input?.notebook_path ?? "";
  if (WRITE_TOOLS.has(input.tool_name) && /(^|\/)\.claude\//.test(path))
    return "The coordinator may not change its own Claude settings.";
  const text = JSON.stringify(input.tool_input ?? {}).replace(/\/{2,}/g, "/");
  const name = basename(factoryHome);
  const homeRefs = [factoryHome, real(factoryHome), "FACTORY_HOME"];
  if (name.startsWith(".") && name.length > 4) homeRefs.push(name);
  if (
    homeRefs.some((h) => text.includes(h)) ||
    globsInto(globText(input), factoryHome)
  )
    return "The factory's home (hidden scenarios and state) is closed to the coordinator: `factory status` and `factory draft show` read it.";
  if (!isShell(input)) return null;
  const shell = withoutHeredocs(String(shellText(input) ?? ""));
  for (const [re, why] of COORDINATOR_SHELL) if (re.test(shell)) return why;
  if (/\bgh\s+api\b/.test(shell) && ghApiWrites(shell))
    return "The coordinator reads GitHub's API only (GET): what changes GitHub goes through factory, on the owner's confirm.";
  return null;
}

// Whether a `gh api` call writes: a method other than GET, or fields (which make it a POST).
function ghApiWrites(command) {
  const method = /(?:-X|--method)[\s=]+['"]?(\w+)/i.exec(command)?.[1];
  if (method && method.toUpperCase() !== "GET") return true;
  return !method && /\s(-f|-F|--field|--raw-field|--input)[\s=]/.test(command);
}

const insideOf = (dir, cwd) => {
  if (!dir) return false;
  const root = real(dir);
  const at = real(cwd);
  return at === root || at.startsWith(`${root}/`);
};

// `rules` are the project's (its config): `checks` ({ files, note }) are its screen checks, or
// null; `tests` says which files are tests (TEST_FILE unless it names its own); `run` the
// commands `factory run` runs, each with its slot.
export function decide(
  input,
  state,
  factoryHome,
  { checks = null, tests = null, run = null } = {},
) {
  if (input.tool_name === "Bash") {
    const compound = compoundCall(input.tool_input?.command);
    if (compound) return compound;
  }
  if (insideOf(state?.coordinatorWorktree, input.cwd ?? process.cwd()))
    return coordinatorCall(input, factoryHome);
  const item = itemAt(state, input.cwd ?? process.cwd());
  if (!item) return null;
  if (isShell(input) && run) {
    const slotted = slottedCall(shellText(input), run);
    if (slotted) return slotted;
  }
  const r = role(item);
  // Collapse repeated slashes so "a//b" can't slip past a match on "a/b".
  const text = JSON.stringify(input.tool_input ?? {}).replace(/\/{2,}/g, "/");
  // The home by its path, by its real path, by its folder's name (a hidden folder's name is
  // distinctive enough to refuse on sight), and by the variable that names it.
  const name = basename(factoryHome);
  const homeRefs = [factoryHome, real(factoryHome), "FACTORY_HOME"];
  if (name.startsWith(".") && name.length > 4) homeRefs.push(name);
  if (
    r !== "contract" &&
    (homeRefs.some((h) => text.includes(h)) ||
      globsInto(globText(input), factoryHome))
  )
    return `The factory's home (hidden scenarios and state) is closed to the ${r} of ${item.id}.`;
  const path =
    input.tool_input?.file_path ?? input.tool_input?.notebook_path ?? "";
  if (WRITE_TOOLS.has(input.tool_name) && /(^|\/)\.claude\//.test(path))
    return "A factory session may not change its own Claude settings.";
  // The screen checks and their list of known problems are the factory's, changed only by a
  // factory item: a builder can't make a finding pass by listing it or loosening a check.
  if (
    checks?.files &&
    item.kind !== "factory" &&
    r !== "contract" &&
    checks.files.test(
      isShell(input) ? text : WRITE_TOOLS.has(input.tool_name) ? path : "",
    ) &&
    (!isShell(input) || BASH_WRITE.test(text) || CODE_WRITE.test(text))
  )
    return `The screen checks (${checks.note}) change only in a factory item. If a finding is wrong, stop and say so: the item goes back to the owner.`;
  if (r === "ci-fixer" && WRITE_TOOLS.has(input.tool_name)) {
    if ((tests ?? TEST_FILE).test(path))
      return `The CI fixer may not change tests (${path}). If a test is wrong, stop and say so: the item goes back to the owner.`;
  }
  if (
    r === "ci-fixer" &&
    input.tool_name === CODE_TOOL &&
    (tests ?? TEST_FILE).test(text) &&
    (CODE_WRITE.test(text) || BASH_WRITE.test(text))
  )
    return "The CI fixer may not change tests, from code either. If a test is wrong, stop and say so: the item goes back to the owner.";
  return null;
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  let input = {};
  try {
    input = JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    process.exit(0);
  }
  let reason = null;
  try {
    const { project: flag } = takeProject(process.argv.slice(2));
    const p = await loadProject(
      projectRoot({ flag, cwd: input.cwd ?? process.cwd() }),
      { factories: false },
    );
    useProject(p);
    reason = decide(input, load(), home(), {
      checks: p.screens.checks,
      tests: p.guard.tests,
      run: p.run,
    });
  } catch {
    reason = null; // A broken state file must not lock every session in the repo out.
  }
  if (reason) {
    process.stderr.write(`factory guard: ${reason}\n`);
    process.exit(2);
  }
}
