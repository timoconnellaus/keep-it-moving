// GitHub and the Factory bot: factory-fix issues for factory problems, the one-off CI watch for an
// item's PR, and the bot's standing automations.

import { join } from "node:path";
import { gh, P, sh } from "./context.mjs";

// An issue's title is its summary as a sentence; the factory and factory-fix labels say what it is.
const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);

// A factory-fix issue for a factory problem a session hit. The repository is public, so the issue
// carries only the summary and where to read the rest (`factory status`), never the detail, which
// may quote a hidden scenario or a private brief. Null when it couldn't be filed.
export function factoryIssue(item, summary) {
  try {
    const url = gh([
      "issue",
      "create",
      "--label",
      "factory",
      "--label",
      "factory-fix",
      "--title",
      sentence(summary ?? `A session on ${item.id} was blocked`).slice(0, 200),
      "--body",
      [
        `The ${item.station} session on factory item ${item.id} was blocked by the factory itself, not by the item.`,
        "",
        `> ${summary ?? "(no summary)"}`,
        "",
        `The full report is in the item's history: \`factory status ${item.id}\`.`,
      ].join("\n"),
    ]).trim();
    return Number(url.split("/").at(-1)) || null;
  } catch (err) {
    console.error(
      `(couldn't file the factory-fix issue: ${err.message.split("\n")[0]})`,
    );
    return null;
  }
}

// GitHub's ci_finished event follows one PR, so each item waiting on CI gets a one-off automation
// that wakes the bot when its checks finish. Without a bot (FACTORY_BOT), run reconcile instead.
export function watchCi(item) {
  const bot = process.env.FACTORY_BOT;
  if (!bot || !item.pr) return;
  const repo = P.repo;
  sh("orca", [
    "automations",
    "create",
    "--bot",
    bot,
    "--name",
    `CI for ${item.id} (#${item.pr})`,
    "--once",
    "--on",
    `github.ci_finished subject=${repo}#${item.pr}`,
    "--prompt",
    `CI finished on factory item ${item.id}. Run factory reconcile, then act on factory status (${coordinator()}).`,
  ]);
  console.log(`the bot will wake when CI finishes on #${item.pr}`);
}

// The coordinator's role brief, which the bot reads.
export const coordinator = () => join(P.docs.roles, "coordinator.md");

// The bot's standing automations. Run once, with the owner's agreement, after the bot exists.
// Orca starts nothing on the owner's own labels or comments (the bot acts as them), so these wake
// the bot for other people's issues, CI results and merges; the owner asks the bot in its chat.
export const STANDING = (repo) => [
  [
    "Factory: new request",
    `github.labeled in=${repo} label=factory`,
    "An issue was labelled factory. Read it; if its examples are agreed, add it (factory add issue <n>), otherwise interview the owner.",
  ],
  [
    "Factory: bug filed",
    `github.labeled in=${repo} label=bug`,
    `A bug was filed. Trace it and take it through intake as a bug (${coordinator()}).`,
  ],
  [
    "Factory: main went red",
    `github.ci_failed in=${repo}`,
    "CI failed. If it is on main and not flaky, stop the line (factory line stop). If it is a factory item's PR, run factory reconcile.",
  ],
  [
    "Factory: PR merged",
    `github.pr_merged in=${repo}`,
    "A PR merged. Run factory reconcile, then factory next.",
  ],
];
