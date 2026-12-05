// What the factory could work on: the stages read from the main branch, their ready steps, the open
// factory issues and the steps they need, and the plan that orders them (plan.mjs).

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { gh, P, ROOT } from "./context.mjs";
import { closeGate } from "./gates.mjs";
import { apply, newItem } from "./machine.mjs";
import {
  dataProblem,
  effectiveRanking,
  issueNeedsOf,
  openIssuesOf,
  planOf,
  stepNeeds,
  stepOf,
  waitsOn,
} from "./plan.mjs";
import { readMainStages } from "./stages.mjs";
import { save, shared } from "./store.mjs";

// The project's stages (its config's `stages.read`), or none, read from the main branch as GitHub
// has it (stages.mjs): fetched, in a detached worktree the engine keeps in the state folder,
// never the installed checkout's working tree. Read once per command. When the fetch fails there
// are none, so no stage step starts on a stale read; the next command tries again.
let mainStages = null;

export const MAIN_CHECKOUT = () => join(shared(), "main");

export function stagesFromMain() {
  if (!P.stages) return { stages: [], sha: null, error: null };
  if (!mainStages) {
    mainStages = readMainStages({
      root: ROOT,
      mainBranch: P.mainBranch,
      dir: MAIN_CHECKOUT(),
      read: P.stages.read,
    });
    if (mainStages.error)
      console.error(
        `(the stages weren't read at ${new Date().toISOString()}: ${mainStages.error}. No stage step starts until origin/${P.mainBranch} can be read.)`,
      );
  }
  return mainStages;
}

export const readStages = () => stagesFromMain().stages;

// The stages to check an issue's needs against: null when they weren't read, so a need is never
// called one no spec has because the fetch failed (unmetNeeds: it waits, unchecked).
export const needsStages = () => {
  const { stages, error } = stagesFromMain();
  return error ? null : stages;
};

export function stepId(stage, step) {
  return `s${stage}-${step}`;
}

export function readySteps(stages = readStages()) {
  return stages.flatMap((s) =>
    s.next
      .filter((st) => /^\d+$/.test(String(st.id)))
      .map((st) => ({
        stage: s.stage,
        step: Number(st.id),
        title: `${s.name}: ${st.text.split(/(?<=[.:;])\s/)[0].replace(/[.:;]$/, "")}`,
        text: st.text,
        file: s.file,
      })),
  );
}

// The order the factory works in (plan.mjs): the owner's ranking with started stages first, and
// the steps a ranked stage waits on pulled forward. A stage is started when some of its steps
// are built or are items. An issue that needs a step not yet built (its `Needs:` line, issue #48)
// waits: `waits` says on what, by item id, for the queued items and the open issues (`issues`
// given, else the ones feed or queue last read, kept in the state), and the steps it waits on
// are pulled forward for it.
export function stagePlan(s, issues) {
  const stages = readStages();
  const ranked = new Set(s.ranking);
  const started = new Set(
    [
      ...stages
        .filter((x) => x.built > 0 || x.inProgress > 0)
        .map((x) => x.stage),
      ...Object.values(s.items).map((i) => i.source?.stage),
    ].filter((x) => ranked.has(x)),
  );
  const finished = new Set(
    stages.filter((x) => x.built >= x.total).map((x) => x.stage),
  );
  const ranking = effectiveRanking(
    s.ranking.filter((x) => !finished.has(x)),
    started,
  );
  return {
    ...planOf(s, needsStages(), ranking, issues),
    ready: readySteps(stages),
  };
}

// The steps an issue needs (its body's `Needs:` line, plan.mjs), read from GitHub; null when it
// can't be read.
// Why a screens issue can't be added or started for its `## Data` section (issue #136), or null.
// Each `on main:` path is looked up on origin/<main> as GitHub has it now (fetched once, as the
// stages are read since #73), never in the installed checkout's working tree; each `Needs: #<n>`
// must be an issue (`gh issue view`), and not this one. The needs are only checked, not waited on.
export function screensDataProblem(issue, body) {
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  let fetched = null;
  const onMain = (path) => {
    if (fetched === null) {
      try {
        git("fetch", "-q", "origin", P.mainBranch);
        fetched = true;
      } catch (err) {
        const why =
          String(err.stderr ?? err.message)
            .trim()
            .split("\n")
            .at(-1) || "unknown error";
        throw new Error(`git fetch origin ${P.mainBranch} failed: ${why}`);
      }
    }
    try {
      return (
        git(
          "cat-file",
          "-t",
          `refs/remotes/origin/${P.mainBranch}:${path}`,
        ).trim() === "blob"
      );
    } catch {
      return false;
    }
  };
  const issueExists = (n) => {
    try {
      const x = JSON.parse(
        gh(["issue", "view", String(n), "--json", "number"]),
      );
      return (
        !!x &&
        typeof x === "object" &&
        (x.number === undefined || Number(x.number) === n)
      );
    } catch {
      return false;
    }
  };
  return dataProblem(issue, body, {
    onMain,
    issueExists,
    mainBranch: P.mainBranch,
  });
}

// One issue as GitHub has it: { number, title, labels, body, state, comments }. Throws when gh
// fails (an issue that doesn't exist: "Could not resolve to an issue").
export function issueView(issue) {
  const x = JSON.parse(
    gh([
      "issue",
      "view",
      String(issue),
      "--json",
      "number,title,labels,body,state,comments",
    ]),
  );
  if (!x || typeof x !== "object")
    throw new Error(`issue ${issue} wasn't read`);
  return x;
}

// An issue's needs, from its body and comments (the latest needs line wins, issue #70); null
// when GitHub can't be read.
export function issueNeeds(issue) {
  try {
    const { body, comments } = issueView(issue);
    return issueNeedsOf(body, comments);
  } catch {
    return null;
  }
}

// The issues the needs name (issue #70), as numbers.
export const neededIssues = (needs) =>
  (needs ?? []).filter((n) => n.issue !== undefined).map((n) => n.issue);

// Reads whether each issue in `numbers` is open or closed into the state's `issueStates`, so
// next, status and kim's floor say what waits without asking GitHub. `openFactory` (a Set of
// the open factory issues' numbers, just read) saves asking for those; one that can't be read
// keeps what was known (and an issue never read counts as open: plan.mjs, openIssuesOf).
export function readIssueStates(s, numbers, openFactory = new Set()) {
  let changed = false;
  for (const n of new Set(numbers)) {
    let state;
    if (openFactory.has(n)) state = "open";
    else
      try {
        state =
          String(issueView(n).state ?? "").toUpperCase() === "CLOSED"
            ? "closed"
            : "open";
      } catch {
        continue;
      }
    if (s.issueStates?.[n] !== state) {
      s.issueStates = { ...s.issueStates, [n]: state };
      changed = true;
    }
  }
  return changed;
}

// What a held issue item waits on before it is resumed (`resolve`, or the owner's retry on its
// decision gate; issue #70): its needs read again from the issue (body and comments) and whether
// each issue it needs is open, or null when none is open (or GitHub can't be read). The needs are
// kept on the item it gives back, as { item, waits }.
export function resumeWaits(s, item) {
  if (item.source?.issue === undefined) return { item, waits: null };
  const needs = issueNeeds(item.source.issue);
  if (!needs) return { item, waits: null };
  readIssueStates(s, neededIssues(needs));
  const waits = waitsOn(
    needs.filter((n) => n.issue !== undefined),
    [],
    openIssuesOf(s),
  );
  return { item: { ...item, needs }, waits };
}

// A held item that waits on an open issue goes back to queued with no hold (issue #70), as a
// stage step whose spec gains a need does (#43): its decision gate (if open) closed, and feed
// starts it at its contract once the issues it needs are closed. Only before anything is built
// for it (queued, or at the contract with no PR); else null, and it stays held.
export function waitForIssues(s, item, waits) {
  if (!["queued", "contract"].includes(item.station) || item.pr) return null;
  let next = apply(item, { type: "issue-waits", detail: waits });
  const gate = s.gates?.[item.gate];
  if (gate?.status === "open") {
    s.gates[gate.id] = closeGate(gate, new Date().toISOString());
    next = { ...next, gate: null };
  }
  s.items[item.id] = next;
  return next;
}

// Queued issue items added before issues had needs get theirs, once, from GitHub (not when `useGh`
// is false: `--no-gh`); `issues` (the open factory issues, just read) brings every queued issue's
// needs up to date with its body, and is kept in the state (`issueNeeds`: the open issues not yet
// items that need a step), so next, status and kim's floor plan as feed does without asking GitHub.
export function refreshNeeds(s, issues = null, useGh = true) {
  const fresh = new Map((issues ?? []).map((x) => [`i${x.issue}`, x.needs]));
  let changed = false;
  for (const i of Object.values(s.items)) {
    if (i.station !== "queued" || i.source?.issue === undefined) continue;
    const needs = fresh.has(i.id)
      ? fresh.get(i.id)
      : i.needs === undefined && useGh
        ? issueNeeds(i.source.issue)
        : undefined;
    if (needs && JSON.stringify(needs) !== JSON.stringify(i.needs)) {
      i.needs = needs;
      changed = true;
    }
  }
  if (issues) {
    // Whether each issue a queued item or an open issue needs is still open (issue #70).
    if (
      useGh &&
      readIssueStates(
        s,
        [
          ...Object.values(s.items)
            .filter((i) => i.station === "queued")
            .flatMap((i) => neededIssues(i.needs)),
          ...issues.flatMap((x) => neededIssues(x.needs)),
        ],
        new Set(issues.map((x) => x.issue)),
      )
    )
      changed = true;
    const kept = issues
      .filter((x) => x.needs?.length && !s.items[`i${x.issue}`])
      .map((x) => ({ issue: x.issue, title: x.title, needs: x.needs }));
    if (JSON.stringify(kept) !== JSON.stringify(s.issueNeeds ?? [])) {
      s.issueNeeds = kept;
      changed = true;
    }
  }
  if (changed) save(s);
  return s;
}

// An issue's state on GitHub: "open", "closed", or null with the reason when GitHub can't be read.
export function issueState(issue) {
  try {
    const { state } = JSON.parse(
      gh(["issue", "view", String(issue), "--json", "state"]),
    );
    // Only a call that fails means GitHub can't be read: an issue not said to be closed is open.
    return {
      state: String(state ?? "").toUpperCase() === "CLOSED" ? "closed" : "open",
      error: null,
    };
  } catch (err) {
    return {
      state: null,
      error: String(err?.message ?? err).split("\n")[0],
    };
  }
}

// A queued item from an issue that is closed on GitHub has nothing left to build (issue #115):
// it is dropped before it starts, with no workspace and (machine.mjs, troubles) no retro.
// Gives { item } (dropped, or unchanged when the issue is open), or { error } when GitHub can't
// be read, so the item stays queued and the caller says why. Other items are left alone.
export function dropIfClosed(item) {
  if (item.station !== "queued" || item.source?.issue === undefined)
    return { item };
  const n = item.source.issue;
  const { state, error } = issueState(n);
  if (!state)
    return {
      item,
      error: `${item.id} stays queued: issue #${n} couldn't be read on GitHub, so whether it is closed isn't known (${error})`,
    };
  if (state === "open") return { item };
  return {
    item: apply(item, { type: "drop", detail: `#${n} is already closed` }),
  };
}

// What a stage-step item waits on by its spec as the stages say now (issue #43), in the owner's
// words ("waits on 39.4"), or null: when it isn't a stage step, its spec needs nothing unbuilt, or
// the stages weren't read (nothing is moved on a failed fetch).
export function specWaits(item, stages = needsStages()) {
  if (item.source?.stage === undefined || stages === null) return null;
  return waitsOn(
    stepNeeds(stages, item.source.stage, item.source.step),
    stages,
  );
}

// A stage step's spec as an item keeps it (issue #43): its words and needs when it was added, so
// feed can tell when a dropped step's spec has changed since.
export function stepSpec(stages, stage, step) {
  const st = stepOf(stages, stage, step);
  return {
    text: st?.text ?? null,
    needs: stepNeeds(stages, stage, step).map((n) => n.raw),
  };
}

export const sameSpec = (a, b) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function factoryIssues() {
  try {
    const raw = gh([
      "issue",
      "list",
      "--state",
      "open",
      "--label",
      "factory",
      "--json",
      "number,title,labels,body,comments",
      "--limit",
      "100",
    ]);
    return JSON.parse(raw).map((i) => ({
      issue: i.number,
      title: i.title,
      // What it needs first (`Needs: stage 89 step 5`, `Needs: #17`, plan.mjs), from its body
      // and comments.
      needs: issueNeedsOf(i.body, i.comments),
      kind: i.labels.some((l) => l.name === "bug")
        ? "bug"
        : i.labels.some((l) => l.name === "factory-fix")
          ? "factory"
          : "change",
      // `screens`: the item changes a screen, so it gets the design check and a walkthrough.
      // `mockup-agreed`: a small screen fix that needs no mockup round.
      screens: i.labels.some((l) => l.name === "screens"),
      mockupAgreed: i.labels.some((l) => l.name === "mockup-agreed"),
    }));
  } catch {
    return [];
  }
}

// An open factory issue as a new item, with the steps it needs.
export function issueItem(x) {
  return {
    ...newItem({
      id: `i${x.issue}`,
      kind: x.kind,
      title: x.title,
      source: { issue: x.issue },
      screens: x.screens,
      mockupAgreed: x.mockupAgreed,
      builderModel: P.models.roles.builder,
    }),
    needs: x.needs ?? [],
  };
}
