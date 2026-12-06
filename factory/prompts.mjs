// The sessions' prompts: each role's digest and brief, what a session reads first, the verifier's
// brief after the engine's scenario run, and the prompt for a builder that resumes.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { P, ROOT } from "./context.mjs";
import { mockupDir, mockupRoundOf } from "./floor.mjs";
import { projectNode } from "./node.mjs";
import { overlapLines } from "./open-prs.mjs";
import { interfaceText, mapText } from "./scenarios.mjs";
import { paths } from "./store.mjs";
import { REPORT_MAX } from "./verify.mjs";

// The engine's own README (how the factory works), beside this file when installed.
const ENGINE_README = join(import.meta.dirname, "README.md");

// How the factory works, for one role: the engine's digest (digests/common.md and the role's
// own), in the prompt in place of the whole engine README (about 13k tokens, written for the
// coordinator). The README is named for anything the digest doesn't cover.
const DIGESTS = join(import.meta.dirname, "digests");

export function digest(r) {
  const read = (f) =>
    existsSync(join(DIGESTS, f))
      ? readFileSync(join(DIGESTS, f), "utf8").trim()
      : "";
  return [read("common.md"), read(`${r}.md`)].filter(Boolean).join("\n\n");
}

// What a session reads before anything else: the project's own rules (its config's
// `docs.readme`, short), and the engine's README only for what the digest leaves out.
export const readFirst = () =>
  [
    P.docs.readme
      ? `Read this project's factory rules (${P.docs.readme}) and your role below before anything else; the digest below stands in for the engine's README they point to.`
      : "Read your role below before anything else.",
    `The engine's README (${ENGINE_README}) has the rest of how the factory works: read only the section you need, when the digest doesn't cover it.`,
  ].join(" ");

// The project's commands (its config's `commands`), for the sessions.
const commandLines = () =>
  Object.entries(P.commands).map(([name, line]) => `${name} \`${line}\``);

// The Node CI uses (the project's `.nvmrc`, node.mjs), for the sessions that run its tests: its
// nvm install's `bin` and how to put it first on the PATH, or how to install it. None without one.
const NODE_ROLES = ["builder", "verifier", "ci-fixer"];
export function nodeLine(root = ROOT ?? P?.root) {
  const node = root ? projectNode(root) : null;
  if (!node) return null;
  if (node.missing)
    return `Node ${node.major} is the version CI uses (this project's .nvmrc). ${node.missing}`;
  const npmTest = P?.commands?.test ?? "npm test";
  return `Node ${node.major} is the version CI uses (this project's .nvmrc): its install is ${node.version}, in \`${node.bin}\`. Put it first on the PATH for every test you run, for example \`PATH=${node.bin}:$PATH ${npmTest}\`, since your own Node may be another version.`;
}

export function rolePrompt(item, r, mode = null, { conflicts = [] } = {}) {
  const file = join(P.docs.roles, `${r}.md`);
  const brief = existsSync(file) ? readFileSync(file, "utf8") : "";
  const src = item.source?.stage
    ? `Stage ${item.source.stage} step ${item.source.step} (${P.stages?.where ?? "the stage spec"}).`
    : item.source?.issue
      ? `GitHub issue #${item.source.issue}.`
      : "";
  // A private item's brief is kept in the factory's home, never on GitHub; it goes in the prompt.
  const own = item.source?.brief && existsSync(paths.brief(item.id));
  const request = own
    ? [
        "",
        "The item's brief (private: describe the change plainly in the PR, but don't paste the brief into a PR, an issue or a commit message):",
        "",
        readFileSync(paths.brief(item.id), "utf8").trim(),
        "",
      ]
    : [];
  const last = item.history.at(-1);
  // Where the designer leaves this round's options, and the mockup the owner agreed.
  const design =
    r === "designer"
      ? [
          "",
          `Leave this round's options (round ${mockupRoundOf(item)}) and their mockup.json in ${mockupDir(item, mockupRoundOf(item))}/ (step 4 of your role).`,
        ]
      : item.mockup?.file && ["builder", "verifier", "design"].includes(r)
        ? [
            "",
            `The mockup the owner agreed: option ${item.mockup.label} (${item.mockup.title}), round ${item.mockup.round}: ${item.mockup.file}`,
          ]
        : [];
  // The interface the examples assume (the contract's interface.md): its text, never the
  // scenarios, for the builder to build to and the verifier to check against.
  const iface = ["builder", "verifier"].includes(r) && interfaceText(item.id);
  const assumed = iface
    ? [
        "",
        "The interface the examples assume (the contract wrote it from the agreed examples; the hidden scenarios call these, so build to these names, inputs and outputs, or say why they can't be):",
        "",
        iface,
      ]
    : [];
  // The contract's map of the work (map.md): a hint for the builder, not a rule.
  const map = r === "builder" && mapText(item.id);
  const mapped = map
    ? [
        "",
        "The contract's map of the work (a hint, not a rule: the contract read the code before you; check what you rely on, and go your own way where it is wrong):",
        "Everything in the interface and the item is required, whether or not a hidden scenario checks it; nothing in the map makes any of it optional.",
        "",
        map,
      ]
    : [];
  return [
    `You are the ${r} for factory item ${item.id}: ${item.title}. ${src}`,
    readFirst(),
    ...kindLines(item),
    `When you finish, run the event your role names (factory event ${item.id} <type> ...) and stop. If you`,
    `can't finish your station, don't just stop: run factory event ${item.id} blocked --class factory|spec|product --summary "<one plain sentence>" --prevent "<what would have prevented this>" --detail "<why, and what you need>" (factory: the factory's own tools broke, add --issue <n> for a fix already filed; spec: the spec contradicts the code or itself; product: a real choice for the owner).`,
    `\`factory\` is a command on your PATH; this workspace's branch may not have the factory's files. Run it as a plain command (no cd, pipe, redirect or $(...)): only a plain call runs outside the sandbox. It takes your commit from HEAD, and \`--sha main\` for ${P.mainBranch}. A backtick anywhere in the call is refused too: put Markdown with backticks in a file and pass --detail-file <path> instead of --detail (gh: --body-file <path>).`,
    ...(commandLines().length
      ? [`This project's commands: ${commandLines().join("; ")}.`]
      : []),
    ...(NODE_ROLES.includes(r) && nodeLine() ? [nodeLine()] : []),
    ...request,
    ...design,
    ...assumed,
    ...mapped,
    ...(last?.detail
      ? ["", `Why you were called: ${last.event}: ${last.detail}`]
      : []),
    ...(r === "verifier" ? verifyBrief(item, mode ?? "review") : []),
    // Other open PRs that also change the item's files (open-prs.mjs, kept on the item when
    // `built` or `fixed` brought it here): the verifier checks the change still fits them.
    ...(r === "verifier" && item.openOverlaps?.length
      ? ["", ...overlapLines(item.openOverlaps)]
      : []),
    ...(r === "contract" && last?.event === "scenarios-wrong"
      ? [
          "",
          `The item is already built${item.pr ? ` (PR #${item.pr})` : ""}, and ${last.by === "ci-fixer" ? "the CI fixer" : last.by === "engine" ? "the engine's scenario run (the project's typecheck)" : "the verifier"} found your hidden scenarios wrong, not the build${last.detail ? "" : " (its finding is in the item's history: factory status)"}.`,
          "Fix the scenarios and their manifest where the finding is right, keeping to the agreed examples, and don't change the build: they should pass on the PR's commit wherever the build meets the examples. Then send contract-ok, which sends the item straight back to verify. If the finding is wrong, or fixing it needs examples the owner never agreed, send contract-drift instead.",
        ]
      : []),
    ...(r === "builder" ? conflictLines(conflicts) : []),
    ...(r === "builder" && item.advisorModel ? ["", advisorLine(item)] : []),
    // A builder after another one (a bounce, CI comments) starts from its notes.
    ...(r === "builder" &&
    item.worktree &&
    existsSync(join(item.worktree, NOTES))
      ? [
          "",
          `A builder worked on this item before you: read its ${NOTES} in the workspace first (its plan, the files it touched, what was left and how to run the checks), then the reason you were called, and keep ${NOTES} current as you go.`,
        ]
      : []),
    "",
    digest(r),
    "",
    brief,
  ].join("\n");
}

// The repair's prompt (README.md, "Holds"): a factory hold the engine couldn't clear, its report
// (the reason, the hold's detail and prevent, its fix issues), the reports of the repairs that
// failed on it before, then the repair's digest and the project's brief (roles/repair.md).
export function repairPrompt(item, { failed = [], tries = 1 } = {}) {
  const file = join(P.docs.roles, "repair.md");
  const brief = existsSync(file) ? readFileSync(file, "utf8") : "";
  const held = (item.history ?? []).findLast((h) => h.hold) ?? {};
  const w = item.waiting ?? {};
  const issues = w.issues ?? held.issues ?? [];
  const prevent = w.prevent ?? held.prevent;
  return [
    `You are the repair for factory item ${item.id}: ${item.title}. It is held at ${item.station} as a factory problem the engine couldn't clear by itself; this is repair ${tries} of 2.`,
    readFirst(),
    `\`factory\` is a command on your PATH; run it as a plain command (no cd, pipe, redirect or $(...)). A backtick anywhere in the call is refused: put Markdown with backticks in a file and pass --detail-file <path> instead of --detail.`,
    `When you finish, send one of: factory event ${item.id} resolve --detail "<what you did>" (the hold clears and the station's session runs again), factory event ${item.id} repair-failed --detail "<what you tried and why it didn't clear>", or factory event ${item.id} escalate --detail "<the question for the owner>". Then stop.`,
    "",
    "The hold's report:",
    `- Reason: ${held.summary ?? w.reason ?? "(none given)"}`,
    `- Detail: ${held.detail ?? "(none given)"}`,
    `- Prevent: ${prevent ?? "(none given)"}`,
    `- Fix issues: ${issues.length ? issues.map((n) => `#${n}`).join(", ") : "none"}`,
    ...(failed.length
      ? [
          "",
          "The repairs that failed on this hold before you:",
          ...failed.map((r, k) => `${k + 1}. ${r}`),
        ]
      : []),
    "",
    digest("repair"),
    "",
    brief,
  ].join("\n");
}

// The engine has run the hidden scenarios before the verifier's session (verify-run), so the
// session starts from the result: what it is there to do in each mode (machine.mjs, verifyMode).
// This goes before the role's brief and replaces its step that runs the scenarios.
function verifyBrief(item, mode) {
  const run = item.scenarioRun ?? null;
  const sha = run?.sha ?? item.head ?? "<the PR's head>";
  const when = run?.at ? ` (${run.at})` : "";
  const took =
    run?.started && run?.at
      ? `, in ${Math.round((Date.parse(run.at) - Date.parse(run.started)) / 1000)}s`
      : "";
  const noRerun = `The engine already ran the hidden scenarios from a clean checkout: don't run \`factory scenarios ${item.id}\` yourself (it is this brief's answer to your role's step that runs them) unless you have a reason to run them again, such as a run you think was flaky.`;
  if (mode === "judge") {
    const report =
      run?.report && existsSync(run.report)
        ? readFileSync(run.report, "utf8").slice(0, REPORT_MAX)
        : "(the failure report is missing: run factory scenarios to see it)";
    return [
      "",
      `## The hidden scenarios failed at ${sha}${when}`,
      "",
      noRerun,
      "",
      "You are a short judge, not the full review: decide what the failure means and stop. Don't review the rest of the diff for quality; that happens once the scenarios pass.",
      `- The build is wrong (it doesn't do what the examples say, or doesn't have the interface they assume): \`factory event ${item.id} verify-fail --summary ... --detail ...\` (or --detail-file <path>), naming every failing example and what the builder must change.`,
      `- A scenario is wrong (it asserts what the agreed examples never said, calls what the interface doesn't name, or doesn't typecheck): \`factory event ${item.id} scenarios-wrong --summary ... --detail ...\` (or --detail-file <path>).`,
      `- The run itself broke (the machine, a port, a tool, not the item): \`factory event ${item.id} blocked --class factory ...\`.`,
      "",
      "The failure report (the step that failed, its test runner's failures first):",
      "",
      "```",
      report,
      "```",
    ];
  }
  if (mode === "reverify") {
    const from = item.verified ?? "<the verified commit>";
    return [
      "",
      `## A CI fix after a reviewed build: the hidden scenarios passed at ${sha}${when}${took}`,
      "",
      noRerun,
      "",
      `A verifier already reviewed the build at ${from}. Read only what changed since: \`git log --oneline ${from}..${sha}\` and \`git diff ${from}..${sha}\` (a merge of ${P.mainBranch} brings ${P.mainBranch}'s changes too: judge the fix and how it resolved any conflict, \`git show --remerge-diff <merge>\`). Don't review the rest of the PR again.`,
      `- The fix is sound, and no test was weakened, skipped or deleted to pass (the CI fixer may not edit tests): \`factory event ${item.id} verify-pass --sha ${sha}\`.`,
      `- Otherwise: \`factory event ${item.id} verify-fail --summary ... --detail ...\` (or --detail-file <path>).`,
    ];
  }
  return [
    "",
    `## The hidden scenarios passed at ${sha}${when}${took}`,
    "",
    noRerun,
    "",
    `Your job is the review: the diff against the item, its spec and its examples; tests missing for the new behaviour or unable to tell its cases apart; and quality, by your role's checklist. Then \`factory event ${item.id} verify-pass --sha ${sha}\` or verify-fail.`,
  ];
}

// A builder with an advisor (Claude Code's advisor tool, a stronger model that reads the whole
// conversation) is told when to consult it: the builder digest has the rest.
const advisorLine = (item) =>
  `You have an advisor (${item.advisorModel}, Claude Code's advisor tool): consult it at each decision point (choosing an approach, a design or data-model choice, when stuck after a failed attempt) and once before you send built.`;

// The builder's launch merges the main branch in (pr-check.mjs, mergeMain); when that conflicts
// the merge is aborted and the builder is told to do it first, naming the files.
const conflictLines = (conflicts) =>
  conflicts.length
    ? [
        "",
        `Your branch conflicts with origin/${P.mainBranch}: the factory tried to merge it in when your session started and aborted the merge. Before anything else, run \`git merge origin/${P.mainBranch}\`, resolve the conflicts in ${conflicts.map((f) => `\`${f}\``).join(", ")}, run the tests and commit the merge. \`built\` is refused while your branch is behind ${P.mainBranch}.`,
      ]
    : [];

// The item's kind, when the coordinator corrected it (`factory kind`, issue #283): a session that
// started before, or read the item's history, knows which kind it is now.
function kindLines(item) {
  const changed = (item.history ?? []).findLast((h) => h.event === "kind");
  return changed
    ? [
        "",
        `This item's kind is ${item.kind}: the coordinator changed it from ${changed.from}.${item.kind === "factory" ? " As a factory item it may change the screen checks." : ""}`,
      ]
    : [];
}

// The builder's working notes, in its workspace root, never committed (guardWorkspace).
export const NOTES = "notes.md";

// The prompt for a builder session that resumes its last one: the conversation already holds
// its role, the item and the rules, so it gets only why it was called again.
export function resumePrompt(item, r, { conflicts = [] } = {}) {
  const last = item.history.at(-1);
  return [
    `You are the ${r} for factory item ${item.id} again, in the same conversation: it came back to your station (${last?.event ?? "again"}).`,
    ...(last?.summary ? [`In short: ${last.summary}`] : []),
    ...(last?.detail
      ? ["", `Why you were called: ${last.event}: ${last.detail}`]
      : []),
    ...kindLines(item),
    ...(r === "builder" ? conflictLines(conflicts) : []),
    ...(r === "builder" && item.advisorModel ? ["", advisorLine(item)] : []),
    "",
    `The item's history is in \`factory status ${item.id}\`. Fix it, keep ${NOTES} current, and finish as your role says (factory event ${item.id} <type> ...).`,
  ].join("\n");
}
