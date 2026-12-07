// One fake gh and one fake orca for every engine test (issue #238), so a call the engine starts
// making is answered in one place, not in each test's own copy:
//
//   const fakes = fakeTools(dir, { gh: { "issue view": { number: 7, title: "Mine" } } });
//   spawnSync(node, [factory, "feed"], { env: { ...env, PATH: `${fakes.bin}:${PATH}` } });
//   fakes.calls(); // [{ tool: "gh", args: ["api", "graphql", ...] }, ...]
//
// With no overrides, every call the engine makes (feed, start, launch, event, reconcile, merge)
// gets a valid empty or default answer and exits 0; a call the fakes don't know exits 1 with
// `fake gh: no answer for <args>`, so a new engine call shows up where it is made. An override's
// key is words (`"issue view"`) the call's arguments begin with, once any `--repo <owner/name>`
// pair is taken out; the longest matching key wins. Its answer is printed: a string as it is,
// anything else as JSON. A function answer (not a closure: it is written out as its source) is
// called as `fn(args, { dir, require })` with the call's own arguments and the fakes' folder, and
// its return value is printed the same way; one that throws exits 1 with its message.
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
} from "node:fs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIVE_EXAMPLES } from "./test-helpers.mjs";

// The existing engine tests that still write their own gh or orca program
// (test-fakes.test.mjs checks it). It may only shrink: a test that is moved onto fakeTools
// leaves it, and no name joins it.
export const STUB_ALLOW_LIST = [
  "build-up-to-main.test.mjs",
  "changes.test.mjs",
  "closed-issue.test.mjs",
  "examples-cli.test.mjs",
  "factory-data-cli.test.mjs",
  "factory-needs-cli.test.mjs",
  "feed-overlap.test.mjs",
  "first-turn-measures.test.mjs",
  "issue-close.test.mjs",
  "kim-backlog.test.mjs",
  "launch-tools.test.mjs",
  "merge-queue.test.mjs",
  "no-session-hold.test.mjs",
  "off-feed.test.mjs",
  "open-prs.test.mjs",
  "rebuild-trial.test.mjs",
  "retro-station.test.mjs",
  "routing.test.mjs",
  "self-repair-relaunch.test.mjs",
  "small-fixes.test.mjs",
  "stage-waits-cli.test.mjs",
  "times-cli.test.mjs",
  "tokens-by-session.test.mjs",
  "verify-run.test.mjs",
];

// The program both fakes run, with its tool's name. It reads its overrides from answers.json
// and logs each call to calls.jsonl, in the fakes' folder, before it answers.
const program = (tool, root) => `#!${process.execPath}
const { appendFileSync, existsSync, mkdirSync, readFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { join } = require("node:path");
const TOOL = ${JSON.stringify(tool)};
const ROOT = ${JSON.stringify(root)};
const FIVE_EXAMPLES = ${JSON.stringify(FIVE_EXAMPLES)};
const args = process.argv.slice(2);
appendFileSync(join(ROOT, "calls.jsonl"), JSON.stringify({ tool: TOOL, args }) + "\\n");

// The words matched: the arguments with any --repo pair taken out.
const words = [];
for (let k = 0; k < args.length; k++) {
  if (args[k] === "--repo") k++;
  else if (!args[k].startsWith("--repo=")) words.push(args[k]);
}
const flag = (name) => {
  const k = args.indexOf(name);
  return k >= 0 ? args[k + 1] : undefined;
};
const field = (prefix) => args.find((a) => a.startsWith(prefix))?.slice(prefix.length);
const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
// The PR's workspace: FAKES_WORKSPACE when the test names one (itemAt does), else the folder
// the call is made from.
const tryGit = (...a) => {
  try {
    return git(process.env.FAKES_WORKSPACE || process.cwd(), ...a);
  } catch {
    return null;
  }
};

const issue = (n) => ({
  number: n,
  state: "OPEN",
  title: "Issue " + n,
  body: FIVE_EXAMPLES + "\\n\\n",
  labels: [{ name: "factory" }],
});

// A new git workspace under the fakes' folder, on the branch asked for.
function workspace() {
  const name = flag("--name") || "workspace";
  let path = join(ROOT, "workspaces", name);
  for (let k = 2; existsSync(path); k++) path = join(ROOT, "workspaces", name + "-" + k);
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", flag("--branch") || "main");
  git(path, "-c", "user.email=fake@example.com", "-c", "user.name=fake", "commit", "-q", "--allow-empty", "-m", "start");
  return { path };
}

// The default answers: undefined when there is none.
function byDefault() {
  const [a, b, c] = words;
  if (TOOL === "orca") {
    if (a === "worktree" && b === "create") return workspace();
    if (a === "worktree" && (b === "rm" || b === "remove")) return {};
    if (a === "worktree" && b === "list") return [];
    if (a === "agent" && b === "launch") return { launched: true, agent: flag("--agent") || "claude" };
    if (a === "agent" && b === "list") return [];
    if (a === "automations" && b === "create") return {};
    if (a === "automations" && b === "list") return [];
    return undefined;
  }
  if (a === "api" && b === "graphql") {
    const n = Number(field("number=") ?? 1);
    return { data: { repository: { issues: { nodes: [] }, issue: { number: n, title: "Issue " + n, blockedBy: { nodes: [] } } } } };
  }
  if (a === "api") {
    const path = words.slice(1).find((w) => w.startsWith("repos/")) ?? "";
    if (args.includes("POST") || /dependencies\\/blocked_by$/.test(path)) return {};
    let m = /^repos\\/[^/]+\\/[^/]+\\/issues\\/(\\d+)$/.exec(path);
    if (m) return flag("--jq") ? (1000 + Number(m[1])) + " open" : { id: 1000 + Number(m[1]), number: Number(m[1]), state: "open" };
    if (/\\/check-runs$/.test(path)) return { total_count: 0, check_runs: [] };
    if (/\\/pulls\\/\\d+\\/files$/.test(path)) return [];
    return undefined;
  }
  if (a === "issue") {
    if (b === "view" && /^\\d+$/.test(c ?? "")) return issue(Number(c));
    if (b === "list") return [];
    if (b === "create") return "https://github.com/" + (flag("--repo") || "me/repo") + "/issues/1000";
    if (["close", "comment", "edit", "reopen"].includes(b)) return "";
    return undefined;
  }
  if (a === "pr") {
    if (b === "view" && /^\\d+$/.test(c ?? "")) {
      // The PR of the workspace: its head, and the item's trailer from its branch.
      const head = tryGit("rev-parse", "HEAD") ?? "0".repeat(40);
      const id = /^factory\\/(.+)$/.exec(tryGit("branch", "--show-current") ?? "")?.[1];
      return {
        number: Number(c),
        state: "OPEN",
        headRefOid: head,
        headRefName: id ? "factory/" + id : "",
        body: id ? "The build.\\n\\n" + (/^i\\d+$/.test(id) ? "Closes #" + id.slice(1) + "\\n\\n" : "") + "Factory-Item: " + id : "",
        statusCheckRollup: [],
        mergeCommit: null,
        mergeable: "MERGEABLE",
      };
    }
    if (b === "list") return [];
    if (b === "create") return "https://github.com/" + (flag("--repo") || "me/repo") + "/pull/1";
    if (["merge", "comment", "edit", "close", "ready"].includes(b)) return "";
    return undefined;
  }
  if (a === "run" && b === "list") return [];
  if (a === "label") return "";
  return undefined;
}

function override() {
  const file = join(ROOT, "answers.json");
  if (!existsSync(file)) return undefined;
  const mine = JSON.parse(readFileSync(file, "utf8"))[TOOL] ?? {};
  let best;
  for (const key of Object.keys(mine)) {
    const want = key.split(/\\s+/).filter(Boolean);
    if (want.every((w, k) => words[k] === w) && (!best || want.length > best.length))
      best = { length: want.length, answer: mine[key] };
  }
  if (!best) return undefined;
  const ans = best.answer;
  if (ans && typeof ans === "object" && typeof ans.$fn === "string") {
    const fn = (0, eval)("(" + ans.$fn + ")");
    return { answer: fn(args, { dir: ROOT, require }) };
  }
  return { answer: ans };
}

try {
  const found = override();
  const answer = found ? found.answer : byDefault();
  if (!found && answer === undefined) {
    process.stderr.write("fake " + TOOL + ": no answer for " + args.join(" ") + "\\n");
    process.exit(1);
  }
  const text = typeof answer === "string" ? answer : JSON.stringify(answer ?? null);
  process.stdout.write(text.endsWith("\\n") || text === "" ? text : text + "\\n");
} catch (err) {
  process.stderr.write(String(err?.message ?? err) + "\\n");
  process.exit(1);
}
`;

// Functions are written out as their source; everything else as it is.
const serial = (answers) =>
  JSON.stringify(answers ?? {}, (_k, v) =>
    typeof v === "function" ? { $fn: v.toString() } : v,
  );

// The fakes, in a new folder under `dir`: { bin, calls, dir, answer }. `bin` goes first on the
// PATH of what a test runs; `calls()` is every call so far, oldest first; `answer(answers)`
// replaces the overrides for the calls after it.
export function fakeTools(dir, answers = {}) {
  mkdirSync(dir, { recursive: true });
  const root = mkdtempSync(join(dir, "fakes-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const log = join(root, "calls.jsonl");
  appendFileSync(log, "");
  const answer = (a) => writeFileSync(join(root, "answers.json"), serial(a));
  answer(answers);
  for (const tool of ["gh", "orca"]) {
    writeFileSync(join(bin, tool), program(tool, root));
    chmodSync(join(bin, tool), 0o755);
  }
  const calls = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  return { bin, calls, dir: root, answer };
}
