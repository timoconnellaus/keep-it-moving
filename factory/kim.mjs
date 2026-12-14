// The factory as kim sees it (README.md, "Where the owner sees it"). The engine
// pushes its whole state to kim's Factories after every change (`kim factory push`); this turns
// the state file into kim's snapshot (this repo's docs/factory.md and
// src/shared/factory.ts). Pure: the caller gathers the stage plan and the measures. Nothing hidden
// (scenarios, private briefs) goes in it.

import { factoryId, mainFactory, parallelOf, workingIn } from "./factories.mjs";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  behindLine,
  FINISHED,
  order,
  role,
  STATIONS,
  troubles,
  waitingBehind,
  mergeQueue,
  ordinal,
} from "./machine.mjs";
import { machineBusy } from "./project.mjs";
import { poolStatus } from "./slots.mjs";
import { sessionsCap } from "./store.mjs";
import { workLine } from "./models.mjs";
import { workspaceKinds, workspaceTokens } from "./tokens.mjs";

export const LABELS = {
  queued: "Queued",
  contract: "Contract",
  mockup: "Mockup",
  build: "Build",
  verify: "Verify",
  design: "Design check",
  walkthrough: "Walkthrough",
  ci: "CI",
  "ci-fix": "CI fix",
  merge: "Merge",
  retro: "Retro",
  deployable: "Deployable",
  done: "Done",
  dropped: "Dropped",
};
const TERMINAL = new Set(["done", "dropped"]);

// An item's tokens, or null when they can't be read (no transcripts, or a test's made-up path).
function tokens(worktree) {
  try {
    return workspaceTokens(worktree);
  } catch {
    return null;
  }
}

// Its tokens by kind (input, cache writes, cache reads, output), or null as `tokens`.
function kinds(worktree) {
  try {
    return workspaceKinds(worktree);
  } catch {
    return null;
  }
}

// What an item's sessions used: the total and its kinds, read once so the total is their sum.
function usage(worktree) {
  const k = kinds(worktree);
  if (!k) return { tokens: tokens(worktree), kinds: null };
  return {
    tokens: k.input + k.cacheWrite + k.cacheRead + k.output,
    kinds: k,
  };
}

// Each machine event as a line of history: its title, who did it, and whether it went wrong.
const EVENTS = {
  queued: ["Queued", "engine"],
  start: ["Started", "engine"],
  "contract-ok": ["Contract agreed", "agent", "ok"],
  "contract-drift": ["Spec drift", "agent", "fail"],
  "mockup-ready": ["Mockups ready", "agent"],
  "mockup-approve": ["Mockup picked", "owner", "ok"],
  "mockup-change": ["Another round of mockups asked", "owner"],
  built: ["Built", "agent", "ok"],
  "verify-pass": ["Verified", "agent", "ok"],
  "verify-fail": ["Verify failed", "agent", "fail"],
  "scenarios-wrong": ["Scenarios found wrong", "agent", "fail"],
  "design-pass": ["Design check passed", "agent", "ok"],
  "design-fail": ["Design check failed", "agent", "fail"],
  "walkthrough-ready": ["Walkthrough recorded", "engine"],
  "walkthrough-approve": ["Walkthrough approved", "owner", "ok"],
  "walkthrough-comment": ["Changes asked on the walkthrough", "owner", "fail"],
  "ci-passed": ["CI passed", "github", "ok"],
  "ci-passed-unverified": ["CI passed on a commit not verified", "github"],
  "ci-failed": ["CI failed", "github", "fail"],
  conflict: ["Conflicts with main", "github", "fail"],
  "ci-silent": ["No CI ran on the PR", "github", "fail"],
  "brought-up": ["Brought up to main for its CI run", "engine"],
  "up-to-main": ["Brought up to main", "engine"],
  "up-to-main-conflict": ["Conflicts with main: held", "engine", "fail"],
  "main-red": ["Waiting for main's CI: main is red", "agent"],
  "main-green": ["Main's CI is green again", "engine", "ok"],
  fixed: ["CI fix pushed", "agent"],
  "head-moved": ["New commit after the verdict", "github"],
  merged: ["Merged", "github", "ok"],
  deployed: ["Deployed", "owner", "ok"],
  "retro-recorded": ["Retro recorded", "agent", "ok"],
  blocked: ["Blocked", "agent", "fail"],
  reclass: ["Hold reclassed", "agent"],
  repair: ["A repair session started", "engine"],
  "repair-failed": ["The repair couldn't clear it", "agent", "fail"],
  escalate: ["Handed to the owner", "agent"],
  resolve: ["Dealt with", "owner"],
  drop: ["Dropped", "owner"],
  "spec-waits": ["Waits for a step its spec needs", "engine"],
  "needs-issue": ["Waits for an issue it needs", "agent"],
  reroute: ["Sent back to be routed", "agent"],
  move: ["Moved to another factory", "owner"],
  kind: ["Kind changed", "owner"],
  "off-feed": ["Taken off the feed", "owner"],
  "on-feed": ["Put back on the feed", "owner"],
  "feed-refused": [
    "Feed refuses it: waits on the coordinator",
    "engine",
    "fail",
  ],
  doctor: ["Repaired by the doctor", "engine"],
};

const MAX_HISTORY = 200;
const MAX_FINISHED = 100;

const cap = (s) => (s ? `${s[0].toUpperCase()}${s.slice(1)}` : s);
const cut = (s, n) => (s == null ? null : String(s).slice(0, n));
const isSha = (s) => /^[0-9a-f]{7,40}$/.test(String(s ?? ""));

function source(item) {
  const src = item.source ?? {};
  if (src.stage !== undefined) return `Stage ${src.stage}, step ${src.step}`;
  if (src.issue !== undefined) return `Issue #${src.issue}`;
  if (src.brief) return "Private brief";
  return null;
}

// The open gate an item waits at, if the engine keeps one for it.
const gateOf = (item, gates) =>
  typeof item.gate === "string" && gates[item.gate] ? gates[item.gate] : null;

function history(item, gates, repo) {
  // Each check's returns are counted on their own, as the machine counts them.
  const sent = { "verify-fail": 0, "design-fail": 0 };
  let ciFixes = 0;
  const all = (item.history ?? []).map((h) => {
    let [title, actor, outcome] = EVENTS[h.event] ?? [cap(h.event), "engine"];
    if (h.event === "blocked" && (h.factory || h.class === "factory"))
      title = "Factory problem";
    if (h.event === "blocked" && h.class === "spec") title = "Spec defect";
    // A resolve the coordinator sent (from outside every item's workspace) is theirs, not the
    // owner's; one from the owner's gate (answered) or the heartbeat's fix check (fix) is as before.
    if (
      h.event === "resolve" &&
      h.by === "coordinator" &&
      !h.answered &&
      !h.fix
    ) {
      title = "Dealt with by the coordinator";
      actor = "engine";
    }
    // A repair session's resolve of a factory hold (README.md, "Holds").
    if (h.event === "resolve" && h.by === "repair") {
      title = "Dealt with by a repair";
      actor = "engine";
    }
    // The coordinator let it through without the project's checks (--skip-checks).
    if (h.skipChecks) title = `${title}, checks skipped`;
    let tag = null;
    if (h.event in sent) tag = `Sent back ${++sent[h.event]}`;
    if (h.event === "ci-failed") tag = `CI fix ${++ciFixes}`;
    const links = [];
    if (repo)
      for (const n of [...new Set([h.issue, ...(h.issues ?? [])])].filter(
        Boolean,
      ))
        links.push({
          label: `Issue #${n}`,
          url: `https://github.com/${repo}/issues/${n}`,
          gate: null,
        });
    const kind =
      { "mockup-ready": "mockup", "walkthrough-ready": "walkthrough" }[
        h.event
      ] ?? null;
    if (kind && gates[`${item.id}-${kind}`])
      links.push({
        label: kind === "mockup" ? "See the options" : "Open the recording",
        url: null,
        gate: `${item.id}-${kind}`,
      });
    if (h.event === "built" && item.pr && repo)
      links.push({
        label: `PR #${item.pr}`,
        url: `https://github.com/${repo}/pull/${item.pr}`,
        gate: null,
      });
    return {
      at: h.at,
      type: h.event,
      title,
      station: h.station ?? null,
      summary: h.summary ? cut(h.summary, 500) : null,
      detail: h.detail
        ? cut(
            isSha(h.detail) ? `Commit ${h.detail.slice(0, 12)}` : h.detail,
            10_000,
          )
        : null,
      actor,
      outcome: outcome ?? null,
      tag,
      sessions: [],
      links,
    };
  });
  return all.slice(-MAX_HISTORY);
}

// Who a hold waits on, by its class: a factory fault and a spec defect are the coordinator's (a
// factory fault's fix issue is theirs to feed). A product choice is the owner's, with its gate.
const WAITS_ON = {
  factory: "With the coordinator (a factory fix)",
  spec: "Waiting on the coordinator",
};

// The fix issues of a factory hold that no item builds: none in the state comes from it, or only
// a dropped one. The coordinator must feed them (issue #303).
function unfed(item, items) {
  if (item.waiting?.class !== "factory") return [];
  const nums = [...new Set(item.waiting.issues ?? [])].filter(
    (n) => n != null && n !== "",
  );
  return nums.filter(
    (n) =>
      !items.some(
        (i) =>
          i.source?.issue != null &&
          Number(i.source.issue) === Number(n) &&
          i.station !== "dropped",
      ),
  );
}

// When its work ended: when it merged (a deploy after is no part of how long it took), or when it
// was dropped. Null while it is on the line.
function finishedAt(item) {
  if (!FINISHED.includes(item.station)) return null;
  return (
    item.history?.findLast((h) => h.event === "merged")?.at ??
    item.history?.at(-1)?.at ??
    null
  );
}

// The line under the item's title: what happens to it now. `waits` is what a queued issue waits
// on (a step not yet built, issue #48).
// `queue` is its place in the merge queue ({ position, paused }), if it is in it.
// `items` is the state's items, to tell which of a factory hold's fix issues nothing builds.
function activity(item, waits = null, queue = null, items = []) {
  if (queue && !item.waiting) return queueLine(queue);
  if (item.mainRed && !item.waiting && item.station === "ci-fix")
    return "Waiting for main's CI: main is red";
  if (item.waiting) {
    const on = WAITS_ON[item.waiting.class];
    // The must-feed phrase goes before the reason, so the cut never drops it.
    const feed = unfed(item, items)
      .map((n) => `the coordinator must feed #${n} · `)
      .join("");
    return cut(
      on ? `${on}: ${feed}${item.waiting.reason}` : cap(item.waiting.reason),
      500,
    );
  }
  if (item.station === "deployable") return "Merged · waiting to deploy";
  if (waits && item.station === "queued") return cut(cap(waits), 500);
  const last = item.history?.at(-1);
  const title = EVENTS[last?.event]?.[0] ?? cap(last?.event ?? "");
  const r = role(item);
  const working =
    r &&
    r !== "idle" &&
    !TERMINAL.has(item.station) &&
    item.station !== "queued";
  return cut(working ? `${title} · the ${r} is working` : title, 500);
}

const PAUSED = "paused: main is red";
const queueLine = ({ position, paused }) =>
  `${ordinal(position)} to merge${paused ? ` · ${PAUSED}` : ""}`;

function prOf(item, repo) {
  if (!item.pr) return null;
  return {
    number: Number(item.pr),
    url: repo ? `https://github.com/${repo}/pull/${item.pr}` : null,
    state: ["retro", "deployable", "done"].includes(item.station)
      ? "merged"
      : item.station === "dropped"
        ? "closed"
        : "open",
  };
}

// Who a step is pulled forward for: a stage, or an issue that waits on it ("#720").
const pulledForText = (v) =>
  typeof v === "number" ? `Stage ${v}` : `issue ${v}`;

function toItem(
  item,
  { gates, repo, pulls, waits = {}, items = [], stages = [], queue = null },
) {
  const pulledFor =
    item.source?.stage === undefined
      ? undefined
      : pulls[`${item.source.stage}.${item.source.step}`];
  const waitsFor = item.station === "queued" ? (waits[item.id] ?? null) : null;
  const tags = [
    pulledFor === undefined
      ? null
      : `Pulled forward for ${pulledForText(pulledFor)}`,
    waitsFor ? cut(cap(waitsFor), 100) : null,
    item.screens ? "Screens" : null,
    item.urgent ? "Urgent" : null,
  ].filter(Boolean);
  const links = [
    item.pr && repo
      ? {
          label: `PR #${item.pr}`,
          url: `https://github.com/${repo}/pull/${item.pr}`,
          gate: null,
        }
      : null,
    item.source?.issue && repo
      ? {
          label: `Issue #${item.source.issue}`,
          url: `https://github.com/${repo}/issues/${item.source.issue}`,
          gate: null,
        }
      : null,
  ].filter(Boolean);
  const summary = [
    queue && !item.waiting
      ? {
          label: "Merge queue",
          value: `${ordinal(queue.position)} to merge`,
          detail: queue.paused ? PAUSED : null,
        }
      : null,
    workLine(item)
      ? { label: "Models", value: workLine(item), detail: null }
      : { label: "Builder", value: item.builderModel ?? "opus", detail: null },
    item.verdict?.sha
      ? {
          label: "Verified",
          value: item.verdict.sha.slice(0, 12),
          detail: `by ${item.verdict.model}`,
        }
      : null,
    item.mockup?.option
      ? {
          label: "Agreed mockup",
          value:
            `${item.mockup.label ?? item.mockup.option}: ${item.mockup.title ?? ""}`.slice(
              0,
              200,
            ),
          detail: `round ${item.mockup.round}`,
        }
      : null,
  ].filter(Boolean);
  const gate = gateOf(item, gates);
  return {
    id: item.id,
    title: cut(item.title, 300),
    kind: cut(item.kind, 50),
    // The factory it runs in (factories.mjs); an item from before factories is main's.
    factory: factoryId(item),
    station: item.station,
    activity: activity(item, waitsFor, queue, items),
    updatedAt: item.history?.at(-1)?.at ?? new Date(0).toISOString(),
    // How long it has run and what its sessions used, for its card.
    startedAt: item.history?.[0]?.at ?? null,
    finishedAt: finishedAt(item),
    ...usage(item.worktree),
    retro: toRetro(item.retro, { item, items, repo }),
    waiting: item.waiting
      ? {
          reason: cut(cap(item.waiting.reason), 1000),
          since: item.waiting.since,
          gate: gate && gate.status === "open" ? gate.id : null,
          // What kind of hold it is (null for one from before holds were classed), whether it
          // repeats the one before it, what would have prevented it, and what waits behind it.
          class: item.waiting.class ?? null,
          repeat: !!item.waiting.repeat,
          prevent: cut(item.waiting.prevent, 1000),
          issues: (item.waiting.issues ?? []).slice(0, 10),
          behind: waitingBehind(item, items, stages)
            .slice(0, 50)
            .map((b) => cut(behindLine(b), 300)),
        }
      : null,
    source: source(item),
    stage: item.source?.stage !== undefined ? String(item.source.stage) : null,
    pr: prOf(item, repo),
    counts: {
      bounces: (item.bounces ?? 0) + (item.designBounces ?? 0),
      ciFixes: item.ciFixes ?? 0,
      changesAsked:
        (item.ownerRework ?? 0) +
        (item.designRework ?? 0) +
        (item.ownerSendBacks ?? 0),
    },
    tags,
    history: history(item, gates, repo),
    links,
    summary,
  };
}

// A step's title: its first sentence.
const stepTitle = (text) => {
  const first = String(text ?? "")
    .split(/(?<=[.:;])\s/)[0]
    .replace(/[.:;]$/, "");
  return first.length > 300 ? `${first.slice(0, 299)}…` : first;
};

// A stage's summary, and its spec as a file to upload, are cut to what kim takes.
const MAX_SUMMARY = 2_000;
const MAX_SPEC = 1024 * 1024;

// Over MAX_SUMMARY characters, a summary is cut at the last paragraph break before it, with "…".
export function cutSummary(text) {
  const s = String(text ?? "").trim();
  if (!s) return null;
  if (s.length <= MAX_SUMMARY) return s;
  const at = s.lastIndexOf("\n\n", MAX_SUMMARY - 2);
  const kept = (
    at > 0 ? s.slice(0, at) : s.slice(0, MAX_SUMMARY - 1)
  ).trimEnd();
  return `${kept}…`;
}

// The text under a spec's first `## Goal` heading, up to the next `## ` heading.
export function goalOf(markdown) {
  const lines = String(markdown ?? "").split(/\r?\n/);
  const start = lines.findIndex((l) => /^## +Goal\s*$/.test(l));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^## /.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n").trim() || null;
}

// The stage's spec on disk (`file` relative to `root`): its summary, the file to upload (none over
// MAX_SPEC), and its address on GitHub.
function specOf(s, { root, repo, mainBranch }) {
  const file = typeof s.file === "string" && s.file ? s.file : null;
  const path = file && root ? join(root, file) : null;
  let size = null;
  try {
    if (path) size = statSync(path).size;
  } catch {
    size = null;
  }
  let summary = typeof s.summary === "string" ? s.summary : null;
  if (summary === null && size !== null) {
    try {
      summary = goalOf(readFileSync(path, "utf8"));
    } catch {
      summary = null;
    }
  }
  return {
    summary: cutSummary(summary),
    spec:
      size !== null && size <= MAX_SPEC
        ? { file: path, contentType: "text/markdown" }
        : null,
    url:
      file && repo
        ? `https://github.com/${repo}/blob/${mainBranch}/${file
            .split("\\")
            .join("/")
            .replace(/^\.?\//, "")}`
        : null,
  };
}

// The item a step links to: its open item; else its done item that finished most recently.
function stepItems(state) {
  const open = new Map();
  const done = new Map();
  for (const i of Object.values(state.items ?? {})) {
    if (i.source?.stage === undefined) continue;
    const k = `${i.source.stage}.${i.source.step}`;
    if (!FINISHED.includes(i.station)) {
      if (!open.has(k)) open.set(k, i.id);
    } else if (i.station === "done") {
      const at = finishedAt(i) ?? "";
      if (!done.has(k) || at.localeCompare(done.get(k).at) > 0)
        done.set(k, { id: i.id, at });
    }
  }
  return (k) => open.get(k) ?? done.get(k)?.id ?? null;
}

// Every unfinished stage, in the order the factory works them: a stage with a step pulled for
// an issue, the ranking (started stages first, plan.mjs), then the rest by number; then the
// finished ones, highest first. Each step is built, building (an open item), pulled (forward, for
// a better-ranked stage) or not built.
function toStages(state, { stages, ranking, pulls, root, repo, mainBranch }) {
  const open = new Set(
    Object.values(state.items ?? {})
      .filter(
        (i) => !FINISHED.includes(i.station) && i.source?.stage !== undefined,
      )
      .map((i) => `${i.source.stage}.${i.source.step}`),
  );
  const unfinished = stages.filter((s) => s.built < s.total);
  // A stage with a step pulled for an issue (issue #48: "#720") goes first, as feed works it.
  const forIssue = new Set(
    Object.entries(pulls)
      .filter(([, v]) => typeof v === "string")
      .map(([k]) => Number(k.split(".")[0])),
  );
  const pos = (s) =>
    forIssue.has(s.stage)
      ? -1
      : ranking.includes(s.stage)
        ? ranking.indexOf(s.stage)
        : 1000 + s.stage;
  const finished = stages
    .filter((s) => s.built >= s.total)
    .sort((a, b) => b.stage - a.stage);
  const sorted = [
    ...[...unfinished].sort((a, b) => pos(a) - pos(b)),
    ...finished,
  ];
  const itemOf = stepItems(state);
  const byStage = new Map(stages.map((s) => [s.stage, s]));
  const title = (stage, step) =>
    stepTitle(
      byStage.get(stage)?.steps.find((x) => String(x.id) === String(step))
        ?.text,
    );
  return sorted.slice(0, 200).map((s) => {
    const steps = s.steps
      .filter((st) => st.state !== "superseded")
      .map((st) => {
        const k = `${s.stage}.${st.id}`;
        const state =
          st.state === "built"
            ? "built"
            : open.has(k) || st.state === "in progress"
              ? "building"
              : pulls[k] !== undefined
                ? "pulled"
                : "not-built";
        const note =
          pulls[k] !== undefined && state !== "built"
            ? `Pulled forward for ${pulledForText(pulls[k])}`
            : st.state === "unclear"
              ? "Its state in the spec is unclear"
              : null;
        return {
          id: String(st.id),
          title: stepTitle(st.text) || `Step ${st.id}`,
          state,
          note,
          item: itemOf(k),
        };
      })
      .slice(0, 100);
    // A note for each step pulled from this stage, and each step this stage waits on elsewhere.
    const notes = [
      ...Object.entries(pulls)
        .filter(([k]) => Number(k.split(".")[0]) === s.stage)
        .map(([k, forStage]) => {
          const step = k.split(".").slice(1).join(".");
          return {
            label: `Step ${step} pulled forward`,
            title: cut(title(s.stage, step), 300),
            detail: `built now, for ${pulledForText(forStage)}`,
          };
        }),
      ...Object.entries(pulls)
        .filter(([, forStage]) => forStage === s.stage)
        .map(([k]) => {
          const [stage, ...rest] = k.split(".");
          const step = rest.join(".");
          return {
            label: `Needs Stage ${stage}, step ${step}`,
            title: cut(title(Number(stage), step), 300),
            detail: null,
          };
        }),
    ].slice(0, 20);
    const started = s.built > 0 || steps.some((st) => st.state === "building");
    return {
      id: String(s.stage),
      title: cut(`Stage ${s.stage}: ${s.name}`, 200),
      state:
        s.built >= s.total
          ? "finished"
          : started
            ? "in-progress"
            : "not-started",
      finishedAt: null,
      ...specOf(s, { root, repo, mainBranch }),
      steps,
      notes,
    };
  });
}

// "Verify: 2 factory, 1 product · Contract: 1 spec", from measures.mjs's holds by station.
const byStationLine = (byStation) =>
  Object.entries(byStation ?? {})
    .map(
      ([station, classes]) =>
        `${LABELS[station] ?? cap(station)}: ${Object.entries(classes)
          .map(([c, n]) => `${n} ${c}`)
          .join(", ")}`,
    )
    .join(" · ");

function toMeasures(m) {
  if (!m) return { window: null, list: [] };
  const holds = m.holds
    ? [
        {
          id: "holds",
          label: "Holds",
          value: String(m.holds.total),
          detail: cut(
            m.holds.total
              ? `${["factory", "spec", "product"].map((c) => `${m.holds.byClass[c] ?? 0} ${c}`).join(" · ")}. ${byStationLine(m.holds.byStation)}`
              : "No item was held",
            500,
          ),
        },
      ]
    : [];
  const returns = m.returns
    ? [
        {
          id: "returns",
          label: "Returns",
          value: String(m.returns.total),
          detail: cut(
            m.returns.total
              ? Object.entries(m.returns.byStation)
                  .map(([st, n]) => `${LABELS[st] ?? cap(st)}: ${n}`)
                  .join(" · ")
              : "No item was sent back",
            500,
          ),
        },
      ]
    : [];
  return {
    window: `last ${m.window} merged item${m.window === 1 ? "" : "s"}`,
    list: [
      {
        id: "escape",
        label: "Escape rate",
        value: m.escapeRate,
        detail: m.escaped.length
          ? `Needed a fix after: ${m.escaped.join(", ")}`.slice(0, 500)
          : "None needed a fix after",
      },
      {
        id: "first-pass",
        label: "First-pass yield",
        value: m.firstPassYield,
        detail: `${m.bounces} bounces · ${m.ciFixes} CI fixes · ${m.contractStops} drift stops`,
      },
      {
        id: "repeat",
        label: "Repeat causes",
        value: m.repeatCauseRate,
        detail: "Rework whose cause a retro had already fixed",
      },
      {
        id: "main",
        label: "Main",
        value: m.mainGreen,
        detail: "of the last finished CI runs on main green",
      },
      ...holds,
      ...returns,
    ],
  };
}

// The line as kim shows it. The state file keeps "running" or "stopped: <reason>".
function toLine(state, factories = [mainFactory()]) {
  const running = state.line === "running";
  const working = Object.values(state.items ?? {}).filter((i) => {
    const r = role(i);
    return (
      !TERMINAL.has(i.station) &&
      i.station !== "queued" &&
      !i.waiting &&
      r &&
      r !== "idle"
    );
  }).length;
  return {
    state: running ? "running" : "stopped",
    reason: running
      ? null
      : cut(String(state.line).replace(/^stopped:?\s*/, "") || "Stopped", 2000),
    since: state.lineSince ?? null,
    // main's number (the state's `parallel`, or its definition's until the owner sets one).
    parallel: parallelOf(
      state,
      factories.find((f) => f.id === "main") ?? mainFactory(),
    ),
    parallelSince: state.parallelSince ?? null,
    working,
  };
}

// The owner's Deploy as the floor shows it: the items merged and waiting for it, whether one is
// running, and how the last one went. Its log stays in the hidden home.
function toDeploy(state, items) {
  const last = state.deploy?.last;
  return {
    waiting: items.filter((i) => i.station === "deployable").map((i) => i.id),
    running: Boolean(state.deploy?.running),
    last: last?.at
      ? {
          at: last.at,
          ok: Boolean(last.ok),
          sha: isSha(last.sha) ? last.sha : null,
        }
      : null,
  };
}

// The machine every project shares (README.md, "Slots"): each slot pool (its size, how many run
// and wait now) and the sessions every project works, against the machine's cap. Read from the
// engine's home when the caller doesn't give it; null when it can't be read.
export function machineNow(state) {
  try {
    return {
      pools: poolStatus(state),
      sessions: {
        busy: machineBusy({ kim: state.kim?.id ?? null, state }).busy,
        max: sessionsCap(),
      },
    };
  } catch {
    return null;
  }
}

function toMachine(m) {
  if (!m) return null;
  return {
    pools: (m.pools ?? []).slice(0, 20).map((p) => ({
      name: cut(p.name, 30),
      size: p.size,
      running: p.running,
      waiting: p.waiting,
    })),
    sessions: m.sessions
      ? { busy: m.sessions.busy, max: m.sessions.max }
      : null,
  };
}

// The whole snapshot. `plan` is { stages (stage-status's summarise), ranking, pulls } from the
// factory's stagePlan (`waits`: what each queued issue waits on, by item id); `measures` is
// measures.mjs's result, or null when it couldn't be read; `machine` is machineNow's (read now
// when not given). `root` is the checkout the stages were read from (their `file`s are relative
// to it).
export function toSnapshot(
  state,
  {
    plan,
    measures = null,
    repo = null,
    mainBranch = "main",
    root = null,
    machine = machineNow(state),
    changes = [],
    factories = [mainFactory()],
  },
) {
  const gates = state.gates ?? {};
  const pulls = plan.pulls ?? {};
  const items = Object.values(state.items ?? {});
  const live = order(
    items.filter((i) => !TERMINAL.has(i.station)),
    plan.ranking,
    pulls,
    plan.unblocks ?? {},
  );
  const last = (i) => i.history?.at(-1)?.at ?? "";
  const finished = items
    .filter((i) => TERMINAL.has(i.station))
    .sort((a, b) => last(b).localeCompare(last(a)))
    .slice(0, MAX_FINISHED);
  const kept = [...live, ...finished].slice(0, 500);
  // Each item's place in the merge queue, and whether it is paused while main is red.
  const paused = !!state.mergeQueue?.paused;
  const places = new Map(
    mergeQueue(state.items).map((i, n) => [i.id, { position: n + 1, paused }]),
  );
  const ids = new Set(kept.map((i) => i.id));
  return {
    stations: STATIONS.map((id) => ({
      id,
      label: LABELS[id] ?? cap(id),
      terminal: TERMINAL.has(id),
    })),
    line: toLine(state, factories),
    // The project's factories in their definition's order (factories.mjs), each with its number
    // at a time and how many of its items are working (neither queued nor finished).
    factories: factories.map((f) => ({
      id: f.id,
      name: f.name,
      stations: [...f.stations],
      parallel: parallelOf(state, f),
      working: workingIn(state, { factories }, f).length,
    })),
    machine: toMachine(machine),
    measures: toMeasures(measures),
    changes: toChanges(changes),
    items: kept.map((i) =>
      toItem(i, {
        gates,
        repo,
        pulls,
        waits: plan.waits ?? {},
        items,
        stages: plan.stages ?? [],
        queue: places.get(i.id) ?? null,
      }),
    ),
    stages: toStages(state, {
      stages: plan.stages ?? [],
      ranking: plan.ranking ?? [],
      pulls,
      root,
      repo,
      mainBranch,
    }),
    waiting: toWaiting(state, plan, items),
    gates: Object.values(gates)
      .filter((g) => ids.has(g.item))
      .sort((a, b) => a.openedAt.localeCompare(b.openedAt))
      .slice(-200),
    deploy: toDeploy(state, kept),
    backlog: toBacklog(state, { repo, waits: plan.waits ?? {} }),
    chat: toChat(state.chat),
  };
}

// The chat's records for kim (chat.mjs): the coordinator's drafts, its proposals and its
// updates, the newest of each as kim keeps them. What the heartbeat woke it for stays here.
const isId = (v) =>
  typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(v);
const positive = (v) => Number.isInteger(v) && v > 0;
export function toChat(chat) {
  const drafts = (chat?.drafts ?? [])
    .filter((d) => isId(d.id) && d.title)
    .slice(-100)
    .map((d) => ({
      id: d.id,
      title: cut(String(d.title), 300),
      kind: ["bug", "factory"].includes(d.kind) ? d.kind : "change",
      size: ["small", "normal", "large"].includes(d.size) ? d.size : null,
      screens: Boolean(d.screens),
      waits: (d.waits ?? []).filter(positive).slice(0, 50),
      examples: (d.examples ?? [])
        .slice(0, 15)
        .map((e) => cut(String(e), 2000)),
      mockups: (d.mockups ?? []).slice(0, 20).map((m) => ({
        name: cut(String(m.name), 300),
        agreed: Boolean(m.agreed),
      })),
      state: ["filed", "dropped"].includes(d.state) ? d.state : "drafting",
      issue: positive(d.issue) ? d.issue : null,
      at: d.at,
      updatedAt: d.updatedAt ?? d.at,
    }));
  const proposals = (chat?.proposals ?? [])
    .filter(
      (p) => isId(p.id) && isId(p.item) && ["kind", "title"].includes(p.field),
    )
    .slice(-100)
    .map((p) => ({
      id: p.id,
      item: p.item,
      field: p.field,
      to: cut(String(p.to), 300),
      detail: p.detail ? cut(String(p.detail), 2000) : null,
      state: ["applied", "failed"].includes(p.state) ? p.state : "proposed",
      at: p.at,
    }));
  const updates = (chat?.updates ?? [])
    .filter((u) => isId(u.id) && u.text)
    .slice(-200)
    .map((u) => ({
      id: u.id,
      at: u.at,
      text: cut(String(u.text), 2000),
      item: isId(u.item) ? u.item : null,
      needsOwner: Boolean(u.needsOwner),
      settled: Boolean(u.settled),
    }));
  return { drafts, proposals, updates };
}

// The Backlog: the open factory issues the engine last read (`openIssues`, queue.mjs) that are not
// yet items (an item at any station keeps its issue out), in the order feed takes them: bugs, then
// factory fixes, then the rest, each group in GitHub's order (order() is a stable sort).
export function toBacklog(state, { repo = null, waits = {} } = {}) {
  const open = (state.openIssues ?? []).filter(
    (x) => Number.isInteger(x.issue) && !state.items?.[`i${x.issue}`],
  );
  return order(open)
    .slice(0, 500)
    .map((x) => ({
      issue: x.issue,
      title: cut(x.title ?? "", 300),
      kind: ["bug", "factory"].includes(x.kind) ? x.kind : "change",
      screens: Boolean(x.screens),
      mockupAgreed: Boolean(x.mockupAgreed),
      waits: waits[`i${x.issue}`] ? cut(waits[`i${x.issue}`], 300) : null,
      url: repo ? `https://github.com/${repo}/issues/${x.issue}` : null,
    }));
}

// The open issues waiting on others by their blocked-by links (blockers.mjs), lowest first: each
// with its item (an unfinished one from the issue) if it has one, and its blockers.
function toWaiting(state, plan, items) {
  const inCycle = new Set((plan.cycles ?? []).flat());
  const issues = state.issueBlocks?.issues ?? {};
  return Object.entries(plan.blockedBy ?? {})
    .map(([k, blockedBy]) => {
      const n = Number(k);
      const item = items.find(
        (i) => i.source?.issue === n && !TERMINAL.has(i.station),
      );
      return {
        issue: n,
        item: item?.id ?? null,
        title: cut(String(issues[n]?.title || item?.title || `#${n}`), 300),
        blockedBy: blockedBy
          .filter((b) => Number.isInteger(b) && b > 0)
          .slice(0, 50),
        cycle: inCycle.has(n),
      };
    })
    .filter((w) => Number.isInteger(w.issue) && w.issue > 0)
    .sort((a, b) => a.issue - b.issue)
    .slice(0, 200);
}

// The machine's change log and this project's (changes.mjs), oldest first, as kim keeps it.
function toChanges(changes) {
  return (changes ?? [])
    .filter((c) => Number.isInteger(c.n) && c.n >= 1)
    .sort((a, b) => a.n - b.n)
    .slice(-500)
    .map((c) => ({
      n: c.n,
      at: c.at,
      kind: c.kind,
      text: cut(c.text, 300),
      verdict: c.verdict ? cut(c.verdict, 1000) : null,
    }));
}

// How a retro's fix issue is getting on: its own item (`source.issue`), on the line at its
// station, merged, or not on the line and why (dropped, its add refused, or not added yet).
function followed(n, retroItem, items) {
  const own = items
    .filter((i) => Number(i.source?.issue) === n)
    .sort(
      (a, b) =>
        (a.station === "dropped") - (b.station === "dropped") ||
        String(b.history?.[0]?.at ?? "").localeCompare(
          String(a.history?.[0]?.at ?? ""),
        ),
    )[0];
  if (own && ["done", "deployable"].includes(own.station))
    return { state: "merged", station: own.station, reason: null };
  if (own && own.station !== "dropped")
    return { state: "line", station: own.station, reason: null };
  if (own)
    return {
      state: "off",
      station: null,
      reason: cut(
        `it was dropped${own.history?.at(-1)?.detail ? `: ${own.history.at(-1).detail}` : ""}`,
        500,
      ),
    };
  const said = `fix #${n} wasn't added to the line: `;
  const refused = [
    retroItem?.waiting?.reason,
    ...(retroItem?.history ?? []).map((h) => h.summary).reverse(),
  ]
    .map((t) => String(t ?? ""))
    .find((t) => t.includes(said));
  return {
    state: "off",
    station: null,
    reason: refused
      ? cut(refused.slice(refused.indexOf(said) + said.length), 500)
      : "not added yet",
  };
}

// An item's retro (README.md, "Retros"): what went wrong (`troubles`), and once recorded, its
// cause, the issue it filed (with its page and how it is getting on), its fix in words, the action
// the owner can apply from kim, and when it was applied. Null for an item with no retro and not at
// the Retro station. `item` is the retro's item, `items` every item, `repo` the project's.
export function toRetro(retro, { item = null, items = [], repo = null } = {}) {
  const atRetro = item?.station === "retro";
  if (!retro?.cause && !atRetro) return null;
  const list = Array.isArray(retro?.troubles)
    ? retro.troubles
    : item
      ? troubles(item)
      : [];
  const issue =
    retro?.cause && Number.isInteger(retro.issue) && retro.issue > 0
      ? retro.issue
      : null;
  const shared = {
    troubles: list.map((t) => cut(String(t), 200)),
    url: issue && repo ? `https://github.com/${repo}/issues/${issue}` : null,
    followed: issue ? followed(issue, item, items) : null,
  };
  if (!retro?.cause)
    return {
      ...shared,
      cause: null,
      issue: null,
      fix: null,
      action: null,
      applied: null,
    };
  const a = retro.action;
  const action =
    a?.kind === "slots" && Number.isInteger(a.to) && a.to >= 1 && a.pool
      ? { kind: "slots", pool: String(a.pool), to: a.to }
      : a?.kind === "issue" && Number.isInteger(a.number) && a.number > 0
        ? { kind: "issue", number: a.number }
        : null;
  return {
    ...shared,
    cause: cut(String(retro.cause), 200),
    issue,
    fix: retro.fix ? cut(String(retro.fix), 1000) : null,
    action,
    applied: retro.applied?.at
      ? {
          at: retro.applied.at,
          change: Number.isInteger(retro.applied.change)
            ? retro.applied.change
            : null,
        }
      : null,
  };
}

// The files a snapshot names (videos, mockups), so the engine can leave out a gate whose files
// are gone rather than fail the whole push.
export function gateFiles(gate) {
  const files = [];
  for (const p of gate.video?.parts ?? [])
    for (const v of p.videos) if (v.file) files.push(v.file);
  for (const r of gate.mockup?.rounds ?? [])
    for (const o of r.options) if (o.file) files.push(o.file);
  return files;
}

// The owner's number at a time from kim, or null when it isn't a whole number, 1 or more.
export const parallelTo = (to) => (Number.isInteger(to) && to >= 1 ? to : null);

// The factory a `parallel.changed` sets the number of: its `factory`, or main.
export const parallelFactory = (payload) =>
  typeof payload?.factory === "string" && payload.factory.trim()
    ? payload.factory.trim()
    : "main";

// The owner's changes in kim, as changes to the state: the ranking, the line and the number at a time. Gate decisions
// need the machine and a session launched, so factory.mjs applies those (gates.mjs, gateEvent).
export function ownerEvent(state, event, now = new Date().toISOString()) {
  const p = event.payload ?? {};
  if (event.type === "ranking.changed") {
    const ranking = (p.ranked ?? [])
      .map((x) => Number(x))
      .filter((x) => Number.isInteger(x));
    return { ...state, ranking };
  }
  if (event.type === "line.stopped")
    return {
      ...state,
      line: `stopped: ${p.reason || "stopped in kim"}`,
      lineSince: event.at ?? now,
    };
  if (event.type === "line.running")
    return { ...state, line: "running", lineSince: event.at ?? now };
  // The owner's number at a time: set when it is a whole number, 1 or more.
  // `factory` names whose number it is (factories.mjs); main's when it doesn't.
  if (event.type === "parallel.changed" && parallelTo(p.to) !== null) {
    const factory = parallelFactory(p);
    const main = factory === "main";
    return {
      ...state,
      ...(main ? { parallel: p.to, parallelSince: now } : {}),
      parallels: { ...state.parallels, [factory]: p.to },
      parallelsSince: { ...state.parallelsSince, [factory]: now },
    };
  }
  return state;
}
