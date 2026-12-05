// What the factory could work on: the stages read from the main branch, their ready steps, the open
// factory issues and the steps they need, and the plan that orders them (plan.mjs).

import { join } from "node:path";
import { gh, P, ROOT } from "./context.mjs";
import { newItem } from "./machine.mjs";
import { effectiveRanking, parseNeeds, planOf } from "./plan.mjs";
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
export function issueNeeds(issue) {
  try {
    const { body } = JSON.parse(
      gh(["issue", "view", String(issue), "--json", "body"]),
    );
    return parseNeeds(body);
  } catch {
    return null;
  }
}

// Queued issue items added before issues had needs get theirs, once, from GitHub (not when `useGh`
// is false: `--no-gh`); `issues` (the open factory issues, just read) brings every queued issue's
// needs up to date with its body, and is kept in the state (`issueNeeds`: the open issues not yet
// items that need a step; `openIssues`: every open one, for kim's Backlog), so next, status and kim's floor plan as feed does without asking GitHub.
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
    const kept = issues
      .filter((x) => x.needs?.length && !s.items[`i${x.issue}`])
      .map((x) => ({ issue: x.issue, title: x.title, needs: x.needs }));
    if (JSON.stringify(kept) !== JSON.stringify(s.issueNeeds ?? [])) {
      s.issueNeeds = kept;
      changed = true;
    }
    // Every open factory issue, in the order GitHub lists them (`openIssues`): kim's Backlog is
    // the ones not yet items, so a push shows what feed would take without asking GitHub.
    const open = issues.map((x) => ({
      issue: x.issue,
      title: x.title,
      kind: x.kind,
      screens: Boolean(x.screens),
      mockupAgreed: Boolean(x.mockupAgreed),
    }));
    if (JSON.stringify(open) !== JSON.stringify(s.openIssues ?? [])) {
      s.openIssues = open;
      changed = true;
    }
  }
  if (changed) save(s);
  return s;
}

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
      "number,title,labels,body",
      "--limit",
      "100",
    ]);
    return JSON.parse(raw).map((i) => ({
      issue: i.number,
      title: i.title,
      // The steps it needs built first (`Needs: stage 89 step 5`, plan.mjs).
      needs: parseNeeds(i.body),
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
