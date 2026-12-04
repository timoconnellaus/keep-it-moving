#!/usr/bin/env node
// The factory's control (README.md). Run `factory <command>` (on the PATH after `factory install`),
// in a project's checkout or with `--project <dir>`.
//
//   queue                 ready stage steps and factory issues not yet items, in order
//   add <stage>.<step> | issue <n> | brief <id> --title <t> --file <md>   [--kind bug|change|factory] [--screens] [--mockup-agreed] [--builder opus|fable] [--urgent]
//   next                  the item to start next (respects the stopped line and parallelism)
//   start <id>            create the item's Orca workspace and launch its contract session
//   launch <id> [--mode review|judge|reverify]   launch the session for the item's current
//                         station; at verify, the engine's scenario run first (verify-run)
//   event <id> <type>     [--sha <sha>] [--pr <n>] [--detail <text>]   (machine.mjs lists the types);
//                         contract-ok tags the work: --kind screens|risky|routine|docs
//                         --size small|normal|large (models.mjs picks each station's model)
//                         built and fixed run the project's checks first ([--skip-checks], not
//                         from an item's workspace)
//   scenarios <id> [--sha <sha>] [--walkthrough]   run the hidden scenarios from a clean checkout
//   verify-run <id> [--sha <sha>]   the engine's own scenario run at verify, before any verifier
//                         session (launch starts it in the background; README, "Verify")
//   reconcile             check every open item against GitHub
//   watch [--merge] [--feed] [--poll [--every <s>]]   the heartbeat: waits on kim's events (the
//                         owner's decisions, ranking and line, GitHub's CI and merges) and
//                         reconciles after each batch and every 30 minutes; --merge merges what is
//                         ready, --feed starts the next; --poll reconciles every <s> (120) instead
//   feed [--dry-run]      start the next item when the line has room (ranked stages, pulled steps)
//   parallel <n>          how many items this project works at once
//   sessions [<n>]        how many items every project on the machine works at once (20)
//   slots [<pool> <n>]    the machine's slot pools: alone, each pool now; with a pool and a
//                         number, how many of its runs go at once, every project (browser 2, heavy 3)
//   browsers <n>          slots browser <n>
//   screens proved|wait   whether feed may take screen steps
//   merge <id>            merge, if the verdict and green CI are both for the PR's latest commit
//   deploy                deploy main (the config's `deploy.run`, from a clean checkout) for every
//                         merged item waiting at deployable, as kim's Deploy button asks
//   rework <id> --by <#> --cause <class>   record rework on a merged item (a bug, a follow-up, a revert)
//   action <class> --fix <text>             record a retro's fix for a cause
//   retro <id> --cause <class> [--issue <n>]   the quick retro's verdict on an item
//   measures [--json]     escape rate, repeat-cause rate, first-pass yield, main health
//   rank <stage> ...      set the owner's stage ranking
//   line stop|run         stop or restart the whole line (a red main stops it)
//   kim [--init | push [--dry-run] | events --file <batch.json>]   the factory in Keep it moving:
//                         its link; --init makes it and its GitHub webhook (once); push sends the
//                         state now (--dry-run prints the snapshot instead);
//                         events applies a batch from `kim factory wait` (watch does this)
//   run <name> [args] [--checks]  from an item's workspace: a command the project's config names
//                         (`run`: e2e tests, heavy tests, pictures...), run under the factory's own
//                         sandbox, after waiting for a free slot in its pool; browser is its old name
//   status [<id>] [--json] the items on the line; with an id, its history; --json the state file
//   install [--project <dir>] [--no-agent]   install the engine for the machine, and the
//                         project: its place in projects.json and its launchd agent
//   automations [--dry-run]  the Factory bot's standing GitHub automations (FACTORY_BOT names it)
//   where <path>          the item and role for a path
//   config                the project's config, checked, as the engine reads it

import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { flags } from "./args.mjs";
import { overBudget } from "./budget.mjs";
import { browserCommand } from "./browser.mjs";
import { checkRefusal, runChecks } from "./checks.mjs";
import {
  closeGate,
  decisionGate,
  gateEvent,
  gateId,
  mockupGate,
  mockupRound,
  readWalkthrough,
  walkthroughGate,
  walkthroughParts,
} from "./gates.mjs";
import { gateFiles, ownerEvent, toSnapshot } from "./kim.mjs";
import {
  apply,
  FINISHED,
  NEEDS_SUMMARY,
  newItem,
  noteLast,
  order,
  role,
  TransitionError,
  troubles,
  verifierModel,
  verifyMode,
  HOLD_CLASSES,
  waitingBehind,
  behindLine,
  decisionOptions,
} from "./machine.mjs";
import { builderFor, pick, workLine, workProblem } from "./models.mjs";
import { measures, reworkLinks } from "./measures.mjs";
import {
  effectiveRanking,
  looksLikeScreens,
  parseNeeds,
  planOf,
  pulledForLabel,
  unmetNeeds,
  waitsOn,
} from "./plan.mjs";
import {
  failureReport,
  interfaceProblem,
  interfaceText,
  mapText,
  overwriteRefusal,
  overwrites,
  readManifest,
  registerScriptTests,
  runScenarios,
  serverDidNotStart,
  targetProblem,
  unregisterScriptTests,
  walkthroughProblem,
} from "./scenarios.mjs";
import {
  CONFIG,
  ConfigError,
  gitCommonDir,
  launchAgent,
  loadProject,
  machineBusy,
  projectRoot,
  readRegistry,
  register,
  takeProject,
} from "./project.mjs";
import { standIn } from "./session.mjs";
import {
  ancestors,
  forget,
  isLive,
  writeLaunch,
  lastContext,
  readRecords,
  recordedItems,
  resumable,
  sessionLine,
  stopSession,
  transcriptOf,
} from "./sessions.mjs";
import { readMainStages } from "./stages.mjs";
import { workspaceCost } from "./tokens.mjs";
import { poolStatus, takePoolSlot } from "./slots.mjs";
import {
  engineHome,
  POOL_NAME,
  poolNames,
  poolSize,
  sessionsCap,
  setPoolSize,
  home,
  itemAt,
  load,
  paths,
  save,
  saveSettings,
  shared,
  useProject,
} from "./store.mjs";

// The project this command runs for (project.mjs, set before any command runs): `P` is its
// config, and `ROOT` the checkout it is read from, with its stages, role briefs and docs. The
// installed project's checkout is found from any of its worktrees, so item workspaces branched
// from an older main still get today's rules.
let P = null;
let ROOT = null;
// The engine's own README (how the factory works), beside this file when installed.
const ENGINE_README = join(import.meta.dirname, "README.md");
const modelFor = (r) => P.models.ids[P.models.roles[r]] ?? P.models.ids[r] ?? r;
function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  });
}

// gh, on the project's repository whatever folder it runs in: `gh issue list ...` and the like.
const gh = (args, opts) =>
  sh("gh", [...args.slice(0, 2), "--repo", P.repo, ...args.slice(2)], opts);

// The project's stages (its config's `stages.read`), or none, read from the main branch as GitHub
// has it (stages.mjs): fetched, in a detached worktree the engine keeps in the state folder,
// never the installed checkout's working tree. Read once per command. When the fetch fails there
// are none, so no stage step starts on a stale read; the next command tries again.
let mainStages = null;
const MAIN_CHECKOUT = () => join(shared(), "main");
function stagesFromMain() {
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
const readStages = () => stagesFromMain().stages;
// The stages to check an issue's needs against: null when they weren't read, so a need is never
// called one no spec has because the fetch failed (unmetNeeds: it waits, unchecked).
const needsStages = () => {
  const { stages, error } = stagesFromMain();
  return error ? null : stages;
};

// The first absolute "path" in Orca's JSON reply, wherever its shape puts it.
function findPath(v) {
  if (!v || typeof v !== "object") return null;
  if (typeof v.path === "string" && v.path.startsWith("/")) return v.path;
  for (const x of Object.values(v)) {
    const p = findPath(x);
    if (p) return p;
  }
  return null;
}

function stepId(stage, step) {
  return `s${stage}-${step}`;
}

function readySteps(stages = readStages()) {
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
function stagePlan(s, issues) {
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
function issueNeeds(issue) {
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
// items that need a step), so next, status and kim's floor plan as feed does without asking GitHub.
function refreshNeeds(s, issues = null, useGh = true) {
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
  }
  if (changed) save(s);
  return s;
}

function factoryIssues() {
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
function issueItem(x) {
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

// The measures for kim's floor, read from GitHub at most every 15 minutes (a push follows every
// change). Best effort: without gh, the last measures read, or none.
function floorMeasures(s) {
  const file = join(shared(), "kim", "measures.json");
  const cached = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : null;
  if (cached && Date.now() - new Date(cached.at) < 15 * 60_000)
    return cached.measures;
  try {
    const m = gatherMeasures(s);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({ at: new Date().toISOString(), measures: m }),
    );
    return m;
  } catch {
    return cached?.measures ?? null;
  }
}

// kim holds the floor (README, "Where the owner sees it"): after every change the whole state goes
// to the factory in kim, with the open gates' videos and mockups as files (`kim factory push`
// uploads each once). Best effort: a push that fails never stops the line, but says so.
function pushKim(s) {
  if (!s.kim?.id) return;
  try {
    if (syncDecisions(s)) save(s);
    const file = join(shared(), "kim", "state.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(kimSnapshot(s), null, 2)}\n`);
    sh("kim", ["factory", "push", s.kim.id, "--file", file]);
  } catch (err) {
    console.error(
      `(the floor in kim wasn't updated at ${new Date().toISOString()}: ${(err.stderr || err.message).trim().split("\n")[0]})`,
    );
  }
}

// The snapshot a push sends (kim.mjs), with the gates whose files are gone left out.
function kimSnapshot(s) {
  const snapshot = toSnapshot(s, {
    plan: stagePlan(s),
    measures: floorMeasures(s),
    repo: s.kim.repo ?? P.repo,
    machine: {
      pools: poolStatus(s),
      sessions: { busy: machineNow(s).busy, max: sessionsCap() },
    },
  });
  // A gate whose files are gone (its item's workspace cleaned up) is left out, not the push.
  snapshot.gates = snapshot.gates.filter((g) =>
    gateFiles(g).every((f) => existsSync(f)),
  );
  const live = new Set(snapshot.gates.map((g) => g.id));
  for (const i of snapshot.items)
    if (i.waiting?.gate && !live.has(i.waiting.gate)) i.waiting.gate = null;
  for (const i of snapshot.items)
    for (const h of i.history)
      h.links = h.links.filter((l) => !l.gate || live.has(l.gate));
  return snapshot;
}

// A walkthrough video is cut into parts of about 1.25 MB (about six minutes at its normal quality),
// so the owner's page loads one part at a time rather than one long file.
const VIDEO_BUDGET = 1_250_000;
const duration = (file) =>
  Number(
    sh("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "csv=p=0",
      file,
    ]),
  );
function splitVideo(file, dir) {
  const size = statSync(file).size;
  if (size <= VIDEO_BUDGET) return [file];
  mkdirSync(dir, { recursive: true });
  const seconds = duration(file);
  const per = Math.floor((seconds * VIDEO_BUDGET * 0.85) / size);
  const stem = join(dir, basename(file, ".mp4"));
  // Re-encoded so each part starts on a keyframe; the parts stay at the walkthrough's quality.
  sh("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-i",
    file,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "30",
    "-pix_fmt",
    "yuv420p",
    "-force_key_frames",
    `expr:gte(t,n_forced*${per})`,
    "-f",
    "segment",
    "-segment_time",
    String(per),
    "-reset_timestamps",
    "1",
    "-movflags",
    "+faststart",
    "-an",
    `${stem}-part%02d.mp4`,
  ]);
  return readdirSync(dir)
    .filter((f) => f.startsWith(`${basename(stem)}-part`))
    .sort()
    .map((f) => join(dir, f));
}

// A gate for the owner in kim (gates.mjs): the walkthrough's recording, or the designer's options.
// Kept in the engine's state (`s.gates`), since every push replaces kim's copy; the item points at
// it while it waits there. The files are copied to the factory's shared folder, so what the owner
// decides on can't change under them and outlives the item's workspace until it is cleaned up.
function openWalkthroughGate(s, item) {
  const run = readWalkthrough(item.scenarioRun?.videos ?? "", P.screens.widths);
  const previous = s.gates?.[gateId(item, "walkthrough")] ?? null;
  const round = previous ? previous.round + 1 : 1;
  const dir = join(shared(), "gates", item.id, `walkthrough-${round}`);
  const videos = run.videos.flatMap((v, n) => {
    const files = splitVideo(v.file, join(dir, String(n + 1)));
    return files.map((file, k) => ({
      file,
      source: v.source,
      width: v.width,
      seconds: duration(file),
      part: k + 1,
      of: files.length,
    }));
  });
  const gate = walkthroughGate(item, {
    parts: walkthroughParts(videos, P.screens.widths),
    scenes: run.scenes,
    previous,
    now: new Date().toISOString(),
  });
  s.gates = { ...s.gates, [gate.id]: gate };
  console.log(
    `walkthrough gate for ${item.id}: round ${gate.round}, ${gate.video.parts.length} part(s)`,
  );
  return gate.id;
}

// The folder the designer leaves a round's options in, inside the item's workspace (git ignores
// it): the mockups and `mockup.json` beside them (roles/designer.md).
const mockupDir = (item, round) =>
  join(item.worktree, ".factory", "mockup", `round-${round}`);
const mockupRoundOf = (item) =>
  item.history.filter((h) => h.event === "mockup-ready").length + 1;

function openMockupGate(s, item, round) {
  const from = mockupDir(item, round);
  const manifest = join(from, "mockup.json");
  if (!existsSync(manifest))
    throw new TransitionError(
      `no ${manifest}: leave the options and mockup.json there first`,
    );
  const dir = join(shared(), "gates", item.id, `mockup-${round}`);
  rmSync(dir, { recursive: true, force: true });
  cpSync(from, dir, { recursive: true });
  const json = JSON.parse(readFileSync(join(dir, "mockup.json"), "utf8"));
  const previous = s.gates?.[gateId(item, "mockup")] ?? null;
  let r;
  try {
    r = mockupRound(json, { round, request: item.mockupRequest ?? null, dir });
  } catch (err) {
    throw new TransitionError(`mockup.json: ${err.message}`);
  }
  for (const o of r.options)
    if (!existsSync(o.file))
      throw new TransitionError(`option ${o.id}'s file ${o.file} is missing`);
  const gate = mockupGate(item, {
    round: r,
    why: json.why,
    previous,
    now: new Date().toISOString(),
  });
  s.gates = { ...s.gates, [gate.id]: gate };
  console.log(
    `mockup gate for ${item.id}: round ${round}, ${r.options.length} option(s)`,
  );
  return gate.id;
}

// An item held for the owner with no open gate gets a decision gate (gates.mjs, decisionGate: send
// it back, try again, drop it); an item that no longer waits, or whose hold is no longer the
// owner's to decide (a factory fault or a spec defect, decisionOptions), has its decision gate
// closed. Says whether anything changed.
function syncDecisions(s) {
  const now = new Date().toISOString();
  let changed = false;
  for (const item of open(s)) {
    const gate = s.gates?.[item.gate] ?? null;
    if (
      gate?.type === "decision" &&
      gate.status === "open" &&
      (!item.waiting || decisionOptions(item).length < 2)
    ) {
      s.gates[gate.id] = closeGate(gate, now);
      s.items[item.id] = { ...item, gate: null };
      changed = true;
    } else if (item.waiting && gate?.status !== "open") {
      const previous = s.gates?.[gateId(item, "decision")] ?? null;
      const next = decisionGate(item, { previous, now });
      if (!next) continue;
      s.gates = { ...s.gates, [next.id]: next };
      s.items[item.id] = { ...item, gate: next.id };
      changed = true;
    }
  }
  return changed;
}

// A factory-fix issue for a factory problem a session hit. The repository is public, so the issue
// carries only the summary and where to read the rest (`factory status`), never the detail, which
// may quote a hidden scenario or a private brief. Null when it couldn't be filed.
function factoryIssue(item, summary) {
  try {
    const url = gh([
      "issue",
      "create",
      "--label",
      "factory-fix",
      "--title",
      `Factory: ${summary ?? `a session on ${item.id} was blocked`}`.slice(
        0,
        200,
      ),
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

// The owner's decision on a gate, from kim (`gate.decided`): the item's next event, the gate
// closed, and the session for the item's next station launched, as reconcile does.
function decideGate(s, payload) {
  const gate = s.gates?.[payload.gate];
  const item = s.items[payload.item ?? gate?.item];
  const e = gateEvent(gate, payload);
  if (!e || !item || item.gate !== gate.id) {
    console.log(
      `(a decision on ${payload.gate}, round ${payload.round}, no longer applies)`,
    );
    return null;
  }
  const now = new Date().toISOString();
  // A retry brings something new only with the owner's own note (`answered`), not the context.
  let next = {
    ...apply(item, {
      type: e.type,
      detail: e.detail,
      answered: e.answered,
      class: e.class,
    }),
    gate: null,
  };
  if (e.option)
    next = {
      ...next,
      mockup: {
        round: gate.round,
        option: e.option.id,
        label: e.option.label,
        title: e.option.title,
        file: e.option.file,
      },
      mockupRequest: null,
    };
  if (e.request !== undefined) next = { ...next, mockupRequest: e.request };
  s.gates[gate.id] = closeGate(gate, now);
  // Passing the design check over its finding goes to the walkthrough the check recorded.
  if (next.waiting?.reason === "watch the walkthrough")
    next = { ...next, gate: openWalkthroughGate(s, next) };
  s.items[item.id] = next;
  console.log(print(next));
  return { before: item, after: next };
}

// A finished item (merged or dropped) gives back its Orca workspace and branch, and its hidden
// scenarios (once merged, they are regression tests in the repo) and scenario runs. Its brief and
// its walkthroughs stay for the retro, and so do the sessions' transcripts (Claude keeps them).
function cleanUp(item) {
  try {
    sh("orca", [
      "worktree",
      "rm",
      "--worktree",
      `path:${item.worktree}`,
      "--force",
      "--delete-branch",
      "--json",
    ]);
  } catch (err) {
    if (existsSync(item.worktree)) {
      console.error(
        `(couldn't remove ${item.id}'s workspace: ${err.message.split("\n")[0]})`,
      );
      return item;
    }
  }
  for (const rec of readRecords(shared(), item.id).filter((r) => isLive(r)))
    stopSession(rec);
  forget(shared(), item.id);
  rmSync(paths.scenarios(item.id), { recursive: true, force: true });
  rmSync(join(shared(), "gates", item.id), { recursive: true, force: true });
  rmSync(join(shared(), "gates", `${item.id}.html`), { force: true });
  const runs = join(home(), "runs");
  if (existsSync(runs))
    for (const f of readdirSync(runs).filter((f) =>
      f.startsWith(`${item.id}-`),
    ))
      rmSync(join(runs, f), { recursive: true, force: true });
  console.log(`cleaned up ${item.id}: its workspace, branch and scenarios`);
  return {
    ...item,
    worktree: null,
    workspaceWas: item.worktree,
    cleanedAt: new Date().toISOString(),
  };
}

// The quick retro after an item that had trouble (the project's roles/retro.md, "After an item").
// It runs in one standing workspace on main, kept for retros, since the item's own is removed.
function retroWorkspace(s) {
  if (s.retroWorktree && existsSync(s.retroWorktree)) {
    try {
      sh("git", ["fetch", "--quiet", "origin", P.mainBranch], {
        cwd: s.retroWorktree,
      });
      sh("git", ["checkout", "--quiet", "--detach", `origin/${P.mainBranch}`], {
        cwd: s.retroWorktree,
      });
    } catch {
      // A stale checkout still holds the docs the retro reads.
    }
    return s.retroWorktree;
  }
  const out = JSON.parse(
    sh("orca", [
      "worktree",
      "create",
      "--repo",
      `path:${repoRoot()}`,
      "--name",
      "factory-retro",
      "--branch",
      "factory/retro",
      "--base-branch",
      `origin/${P.mainBranch}`,
      "--no-parent",
      "--json",
    ]),
  );
  const path = findPath(out);
  if (!path)
    throw new Error(
      "orca worktree create returned no path for the retro workspace",
    );
  return path;
}

function launchRetro(s, item) {
  const worktree = retroWorkspace(s);
  s.retroWorktree = worktree;
  guardWorkspace(worktree, { role: "retro", id: "retro" });
  const file = join(P.docs.roles, "retro.md");
  const record = { ...item, troubles: troubles(item) };
  const prompt = [
    `You are the retro for factory item ${item.id}: ${item.title}. Do the quick retro ("After an item") in your role below.`,
    `${readFirst()} \`factory\` is a command on your PATH; run it as a plain command.`,
    `Its workspace was ${item.worktree ?? item.workspaceWas}; its sessions' transcripts are under $CLAUDE_CONFIG_DIR/projects/ (or ~/.claude/projects/), in the folder named from that path with every / and . turned into -.`,
    `When you finish, run \`factory retro ${item.id} --cause <class> [--issue <n>]\` and stop.`,
    "",
    "The item's record:",
    "```json",
    JSON.stringify(record, null, 2),
    "```",
    "",
    digest("retro"),
    "",
    existsSync(file) ? readFileSync(file, "utf8") : "",
  ].join("\n");
  writeLaunch(shared(), "retro", {
    role: "retro",
    at: new Date().toISOString(),
    skills: P.sessions?.skills ?? null,
    codeMode: P.sessions?.codeMode === true,
  });
  sh("orca", [
    "agent",
    "launch",
    "--agent",
    "claude",
    "--worktree",
    `path:${worktree}`,
    "--model",
    modelFor("retro"),
    ...effortArgs("retro"),
    "--prompt",
    prompt,
    "--json",
  ]);
  console.log(
    `launched the retro for ${item.id}: ${record.troubles.join("; ")}`,
  );
  return {
    ...item,
    retro: { launchedAt: new Date().toISOString(), troubles: record.troubles },
  };
}

// Orca knows the repository by its main checkout, not by any worktree of it.
const repoRoot = () =>
  dirname(
    sh("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: ROOT,
    }).trim(),
  );

// The items on the line: not yet merged or dropped. One merged and waiting to deploy is off it.
const open = (s) =>
  Object.values(s.items).filter((i) => !FINISHED.includes(i.station));

// The items merged and waiting for the owner's Deploy.
const deployable = (s) =>
  Object.values(s.items).filter((i) => i.station === "deployable");

// Every project on the machine together works at most `sessions` items at once (`factory
// sessions`, the engine's settings), and this one at most its `parallel` under that.
const machineNow = (s) =>
  machineBusy({
    name: P.name,
    stateDir: shared(),
    kim: P.kim.factory,
    state: s,
  });

// Why the line has no room for another item, or null when it has.
function noRoom(s) {
  const busy = open(s).filter((i) => i.station !== "queued");
  if (busy.length >= s.parallel)
    return `At capacity (${busy.length}/${s.parallel}): ${busy.map((i) => i.id).join(", ")}`;
  const cap = sessionsCap();
  const m = machineNow(s);
  if (m.busy >= cap)
    return `The machine is at capacity (${m.busy} of ${cap} sessions, every project: ${Object.entries(
      m.byProject,
    )
      .filter(([, n]) => n)
      .map(([name, n]) => `${name} ${n}`)
      .join(", ")}). factory sessions <n> changes it.`;
  return null;
}

// A pool as the status line and `factory slots` print it: "heavy: 3 running, 1 waiting (3 at a time)".
const poolLine = (p) =>
  `${p.name}: ${p.running} running, ${p.waiting} waiting (${p.size} at a time)`;

// The measures (measures.mjs), with what they need from GitHub.
function gatherMeasures(s) {
  const prs = JSON.parse(
    gh([
      "pr",
      "list",
      "--state",
      "all",
      "--search",
      "Reworks in:body",
      "--json",
      "number,body,createdAt",
      "--limit",
      "200",
    ]),
  );
  const mainRuns = JSON.parse(
    gh([
      "run",
      "list",
      "--branch",
      P.mainBranch,
      ...(P.ci.workflow ? ["--workflow", P.ci.workflow] : []),
      "--limit",
      "20",
      "--json",
      "conclusion",
    ]),
  );
  return measures({
    items: Object.values(s.items),
    rework: s.rework,
    actions: s.actions,
    reworkPrs: reworkLinks(prs),
    mainRuns,
  });
}

// A batch of kim's events (`kim factory wait`): the owner's decisions on gates, their ranking and
// line, and GitHub's (which need only the reconcile the heartbeat runs after the batch). Each event
// on its own, so one that fails is logged and the rest still apply; then the cursor, so the next
// wait acknowledges the batch.
function applyEvents(s, batch) {
  const before = Object.fromEntries(open(s).map((i) => [i.id, i]));
  const again = new Set();
  let github = 0;
  // The owner's Deploy (or Retry): one deploy a batch, however often it was pressed.
  let deployAsked = null;
  for (const e of batch.events ?? []) {
    try {
      if (e.type === "deploy.requested") deployAsked ??= e;
      else if (e.type === "gate.decided") {
        const d = decideGate(s, e.payload ?? {});
        if (d && d.after.station === d.before.station) again.add(d.after.id);
      } else if (
        ["ranking.changed", "line.stopped", "line.running"].includes(e.type)
      ) {
        Object.assign(s, ownerEvent(s, e));
        console.log(
          e.type === "ranking.changed"
            ? `ranking: ${s.ranking.join(", ") || "(none)"}`
            : `line ${s.line}`,
        );
      } else if (e.type.startsWith("github.")) github++;
      else console.log(`(an event factory doesn't know: ${e.type})`);
    } catch (err) {
      console.error(
        `(event ${e.id} ${e.type} failed: ${err.message.split("\n")[0]})`,
      );
    }
  }
  if (github) console.log(`${github} GitHub event(s): reconciling`);
  if (batch.cursor != null) s.kim = { ...s.kim, cursor: batch.cursor };
  save(s);
  launchMoved(s, before, again);
  // A walkthrough approved goes to CI, which the bot (when there is one) watches.
  for (const item of open(s))
    if (
      item.station === "ci" &&
      before[item.id] &&
      before[item.id].station !== "ci"
    )
      try {
        watchCi(item);
      } catch (err) {
        console.error(
          `(couldn't watch ${item.id}'s CI: ${err.message.split("\n")[0]})`,
        );
      }
  // After the cursor is saved, so a deploy is asked for once even if this process stops in it.
  if (deployAsked) deploy(s, { askedAt: deployAsked.at });
}

// Whether a deploy another process started is still running. One whose process is gone (it
// stopped half way) is not, so the next Deploy runs.
function deployRunning(s) {
  const d = s.deploy;
  if (!d?.running) return false;
  if (!d.pid) return true;
  try {
    process.kill(d.pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

// The owner's Deploy (factory/README.md, "Deploys"): the config's `deploy.run`, in the engine's own
// clean checkout of the main branch fetched to origin's head, so it ships whatever main is
// (commits that aren't items too). Every item waiting at deployable when it starts goes to done
// when it succeeds; when it fails they stay, the line runs on, and the floor says so, with Retry.
// The log is kept in the hidden home only, since a deploy's output may hold secrets. With nothing
// waiting, or a deploy running, or a request made before the last deploy finished, it does nothing.
function deploy(s, { askedAt = null } = {}) {
  if (!P.deploy) {
    console.log(`(${P.name} has no deploy in its config: nothing to do)`);
    return null;
  }
  if (deployRunning(s)) {
    console.log("a deploy is running already: this request is left");
    return null;
  }
  // A press made before the last deploy finished was made while it ran (or before it began), and
  // is left: a second request while one runs is ignored, even when that deploy then fails. A
  // Retry pressed after it finished runs.
  const lastEnd = s.deploy?.last?.at;
  if (askedAt && lastEnd && askedAt < lastEnd) {
    console.log("asked for before the last deploy finished: left");
    return null;
  }
  const waiting = deployable(s).map((i) => i.id);
  if (!waiting.length) {
    console.log("nothing waits to deploy");
    return null;
  }
  const startedAt = new Date().toISOString();
  s.deploy = { ...s.deploy, running: true, pid: process.pid, startedAt };
  save(s);
  pushKim(s);

  const dir = join(home(), "deploy");
  const checkout = join(dir, "checkout");
  const log = join(dir, "logs", `${startedAt.replace(/[:.]/g, "-")}.log`);
  mkdirSync(dirname(log), { recursive: true });
  const write = (text) => writeFileSync(log, text, { flag: "a" });
  write(
    `deploy for ${P.name} at ${startedAt}\nwaiting: ${waiting.join(", ")}\n$ ${P.deploy.run}\n\n`,
  );
  let sha = null;
  let ok = false;
  try {
    sh("git", ["fetch", "--quiet", "origin", P.mainBranch]);
    sha = sh("git", ["rev-parse", `origin/${P.mainBranch}`]).trim();
    // A fresh checkout every time: nothing left from the last deploy.
    if (existsSync(checkout)) {
      try {
        sh("git", ["worktree", "remove", "--force", checkout]);
      } catch {
        rmSync(checkout, { recursive: true, force: true });
      }
    }
    sh("git", ["worktree", "prune"]);
    sh("git", ["worktree", "add", "--quiet", "--detach", checkout, sha]);
    write(`main is at ${sha}\n\n`);
    console.log(
      `deploying ${P.mainBranch} at ${sha.slice(0, 12)} (${waiting.join(", ")})`,
    );
    const out = openSync(log, "a");
    try {
      const r = spawnSync("/bin/sh", ["-c", P.deploy.run], {
        cwd: checkout,
        stdio: ["ignore", out, out],
        env: { ...process.env, FACTORY_DEPLOY_SHA: sha },
      });
      ok = r.status === 0;
      if (!ok)
        write(
          `\nthe deploy ${r.error ? `couldn't run: ${r.error.message}` : `exited with ${r.status ?? r.signal}`}\n`,
        );
    } finally {
      closeSync(out);
    }
  } catch (err) {
    write(`\n${err.stderr || err.message}\n`);
  }
  const at = new Date().toISOString();
  write(`\n${ok ? "deployed" : "failed"} at ${at}\n`);
  // The state as it is now: other processes may have changed it while this ran.
  const fresh = load();
  if (ok)
    for (const id of waiting) {
      const item = fresh.items[id];
      if (item?.station === "deployable")
        fresh.items[id] = apply(item, { type: "deployed", sha });
    }
  fresh.deploy = {
    running: false,
    last: { at, ok, sha, startedAt, log, items: waiting },
  };
  save(fresh);
  Object.assign(s, fresh);
  console.log(
    ok
      ? `deployed ${sha.slice(0, 12)}: ${waiting.join(", ")} done`
      : `the deploy failed: ${waiting.join(", ")} still wait (the log: ${log})`,
  );
  return { ok, sha, log, items: waiting };
}

// How long the heartbeat waits on kim before it reconciles anyway (the owner's choice, 2026-12-03).
const WAIT_MS = 30 * 60_000;

// The per-item budget (README.md, "Budget"; budget.mjs), checked when an item moves to a station
// with a session: an item whose sessions have cost more than its limit is held for the
// coordinator as a factory problem; its retro follows (below, after the command). Returns the held item, or null.
function budgetHold(s, item) {
  let cost = null;
  try {
    cost = workspaceCost(item.worktree);
  } catch {
    // Transcripts that can't be read: no cost, no hold.
  }
  const e = overBudget(item, cost, P.budget.item);
  if (!e) return null;
  console.log(`${item.id} ${e.reason}: held for the coordinator`);
  return apply(item, e);
}

// Each open item that moved to a station with a session (a CI fix, a build after the owner's
// comments, another round of mockups) gets its session, as `event` does. `before` maps ids to the
// items as they were; `again` names items to launch even at the same station.
function launchMoved(s, before, again = new Set()) {
  for (const item of open(s)) {
    const was = before[item.id];
    if (!was || item.waiting) continue;
    if (was.station === item.station && !again.has(item.id)) continue;
    if (["idle", null].includes(role(item))) continue;
    const held = budgetHold(s, item);
    if (held) {
      s.items[item.id] = held;
      save(s);
      continue;
    }
    try {
      const l = launch(item);
      console.log(`launched ${l.role} for ${item.id} on ${l.model}`);
    } catch (err) {
      console.error(
        `(couldn't launch ${item.id}'s session: ${err.message.split("\n")[0]})`,
      );
    }
  }
}

// A hold in `factory status`: its class, what would have prevented it, the fix it waits on, and
// its blast radius (the items and stage steps waiting behind it).
function holdLines(s, item) {
  const w = item.waiting;
  let stages = [];
  try {
    stages = readStages();
  } catch {
    // No stages to read: only the items behind it.
  }
  const behind = waitingBehind(item, Object.values(s.items), stages);
  return [
    `         class ${w.class ?? "product (not classed)"}${w.repeat ? " · repeats the hold before it: retry only with something new" : ""}`,
    ...(w.issues?.length
      ? [
          `         waits on ${w.issues.map((n) => `#${n}`).join(", ")} (retries by itself when they close)`,
        ]
      : []),
    ...(w.prevent ? [`         would have prevented it: ${w.prevent}`] : []),
    behind.length
      ? `         waiting behind it: ${behind.map(behindLine).join("; ")}`
      : "         nothing waits behind it",
  ];
}

// An item's line. `waits` (stagePlan's) is what a queued issue waits on, shown in place of
// "queued": "waits on 89.5".
function print(item, waits = null) {
  const wait = item.waiting ? `  ⏸ ${item.waiting.reason}` : "";
  const pr = item.pr ? ` #${item.pr}` : "";
  const station = (item.station === "queued" && waits) || item.station;
  const work = workLine(item);
  return `${item.id.padEnd(8)} ${station.padEnd(11)} ${item.title}${pr}${wait}${work && !FINISHED.includes(item.station) ? `\n         ${work}` : ""}`;
}

// How the factory works, for one role: the engine's digest (digests/common.md and the role's
// own), in the prompt in place of the whole engine README (about 13k tokens, written for the
// coordinator). The README is named for anything the digest doesn't cover.
const DIGESTS = join(import.meta.dirname, "digests");
function digest(r) {
  const read = (f) =>
    existsSync(join(DIGESTS, f))
      ? readFileSync(join(DIGESTS, f), "utf8").trim()
      : "";
  return [read("common.md"), read(`${r}.md`)].filter(Boolean).join("\n\n");
}

// What a session reads before anything else: the project's own rules (its config's
// `docs.readme`, short), and the engine's README only for what the digest leaves out.
const readFirst = () =>
  [
    P.docs.readme
      ? `Read this project's factory rules (${P.docs.readme}) and your role below before anything else; the digest below stands in for the engine's README they point to.`
      : "Read your role below before anything else.",
    `The engine's README (${ENGINE_README}) has the rest of how the factory works: read only the section you need, when the digest doesn't cover it.`,
  ].join(" ");

// The project's commands (its config's `commands`), for the sessions.
const commandLines = () =>
  Object.entries(P.commands).map(([name, line]) => `${name} \`${line}\``);

function rolePrompt(item, r, mode = null) {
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
        "",
        map,
      ]
    : [];
  return [
    `You are the ${r} for factory item ${item.id}: ${item.title}. ${src}`,
    readFirst(),
    `When you finish, run the event your role names (factory event ${item.id} <type> ...) and stop. If you`,
    `can't finish your station, don't just stop: run factory event ${item.id} blocked --class factory|spec|product --summary "<one plain sentence>" --prevent "<what would have prevented this>" --detail "<why, and what you need>" (factory: the factory's own tools broke, add --issue <n> for a fix already filed; spec: the spec contradicts the code or itself; product: a real choice for the owner).`,
    `\`factory\` is a command on your PATH; this workspace's branch may not have the factory's files. Run it as a plain command (no cd, pipe, redirect or $(...)): only a plain call runs outside the sandbox. It takes your commit from HEAD, and \`--sha main\` for ${P.mainBranch}.`,
    ...(commandLines().length
      ? [`This project's commands: ${commandLines().join("; ")}.`]
      : []),
    ...request,
    ...design,
    ...assumed,
    ...mapped,
    ...(last?.detail
      ? ["", `Why you were called: ${last.event}: ${last.detail}`]
      : []),
    ...(r === "verifier" ? verifyBrief(item, mode ?? "review") : []),
    ...(r === "contract" && last?.event === "scenarios-wrong"
      ? [
          "",
          `The item is already built${item.pr ? ` (PR #${item.pr})` : ""}, and ${last.by === "ci-fixer" ? "the CI fixer" : "the verifier"} found your hidden scenarios wrong, not the build${last.detail ? "" : " (its finding is in the item's history: factory status)"}.`,
          "Fix the scenarios and their manifest where the finding is right, keeping to the agreed examples, and don't change the build: they should pass on the PR's commit wherever the build meets the examples. Then send contract-ok, which sends the item straight back to verify. If the finding is wrong, or fixing it needs examples the owner never agreed, send contract-drift instead.",
        ]
      : []),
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
      `- The build is wrong (it doesn't do what the examples say, or doesn't have the interface they assume): \`factory event ${item.id} verify-fail --summary ... --detail ...\`, naming every failing example and what the builder must change.`,
      `- A scenario is wrong (it asserts what the agreed examples never said, calls what the interface doesn't name, or doesn't typecheck): \`factory event ${item.id} scenarios-wrong --summary ... --detail ...\`.`,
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
      `- Otherwise: \`factory event ${item.id} verify-fail --summary ... --detail ...\`.`,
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

// The builder's working notes, in its workspace root, never committed (guardWorkspace).
const NOTES = "notes.md";

// The prompt for a builder session that resumes its last one: the conversation already holds
// its role, the item and the rules, so it gets only why it was called again.
function resumePrompt(item, r) {
  const last = item.history.at(-1);
  return [
    `You are the ${r} for factory item ${item.id} again, in the same conversation: it came back to your station (${last?.event ?? "again"}).`,
    ...(last?.summary ? [`In short: ${last.summary}`] : []),
    ...(last?.detail
      ? ["", `Why you were called: ${last.event}: ${last.detail}`]
      : []),
    ...(r === "builder" && item.advisorModel ? ["", advisorLine(item)] : []),
    "",
    `The item's history is in \`factory status ${item.id}\`. Fix it, keep ${NOTES} current, and finish as your role says (factory event ${item.id} <type> ...).`,
  ].join("\n");
}

const ROLE_EVENTS = {
  contract: ["contract-ok", "contract-drift", "blocked"],
  designer: ["mockup-ready", "blocked"],
  builder: ["built", "blocked"],
  verifier: ["verify-pass", "verify-fail", "scenarios-wrong", "blocked"],
  design: ["design-pass", "design-fail", "blocked"],
  "ci-fixer": ["fixed", "scenarios-wrong", "blocked"],
};

// A role's model: the project's (its config's `models.roles`), by the item's work when the
// contract has tagged it (`models.byWork`, `models.bySize`; models.mjs). The builder's is the
// item's own, set from the table at contract-ok unless the item named one (--builder). The
// verifier's is the table's, the config's, or else the other model from the builder's. The
// verifier's judge and re-verify sessions have their own (`judge`, `reverify`).
const ROLE_MODEL = (item, r, mode = null) =>
  r === "builder"
    ? (item.builderModel ?? P.models.roles.builder)
    : r === "verifier" && ["judge", "reverify"].includes(mode)
      ? pick(P.models, item.work, mode, P.models.roles[mode])
      : r === "verifier"
        ? pick(
            P.models,
            item.work,
            "verifier",
            P.models.roles.verifier ?? verifierModel(item),
          )
        : pick(P.models, item.work, r, P.models.roles[r]);

// The builder's advisor (Claude Code's advisor tool), when its work has one (models.mjs).
const advisorOf = (item, r) =>
  r === "builder" && item.advisorModel
    ? (P.models.ids[item.advisorModel] ?? null)
    : null;

// A role's reasoning effort: the config's `models.effort`, else Orca's default.
const effortArgs = (r) =>
  P.models.effort?.[r] ? ["--effort", P.models.effort[r]] : [];

// One session per item and station (issue #93): every live session of the item (any role) is
// stopped before the next starts. One that is this process's own ancestor (it sent the event that
// launches the next) is stopped a little later, so its command can finish.
function stopItemSessions(id, { why = "a new session starts" } = {}) {
  const live = readRecords(shared(), id).filter((r) => isLive(r));
  const mine = live.length ? ancestors() : new Set();
  const stopped = [];
  for (const rec of live) {
    const how = stopSession(rec, { later: mine.has(rec.pid) });
    stopped.push({ ...rec, how });
    console.log(
      `stopped ${id}'s ${rec.role} session (pid ${rec.pid})${how === "later" ? " in 90s, once its command finishes" : ""}: ${why}`,
    );
  }
  return stopped;
}

// The builder's last session, and whether it may be resumed (sessions.mjs, resumable).
function lastBuilder(item) {
  const prev = readRecords(shared(), item.id)
    .filter((r) => r.role === "builder" && r.sessionId)
    .at(-1);
  if (!prev) return null;
  let context = null;
  try {
    context = lastContext(transcriptOf(prev));
  } catch {
    // No transcript to read: start fresh.
  }
  return { record: prev, context, resume: resumable(context) };
}

// The station's session. At verify the engine runs the scenarios first (verify-run, in the
// background), and that run launches the verifier in the mode its result calls for; `mode` is
// that launch. A dry run shows the session's launch (the review, unless `mode` says otherwise).
function launch(item, { dryRun, mode = null } = {}) {
  const r = role(item);
  if (!r || r === "idle")
    throw new Error(`${item.id} at ${item.station} has no session to launch`);
  if (!item.worktree)
    throw new Error(`${item.id} has no workspace yet: run start`);
  if (mode && !["review", "judge", "reverify"].includes(mode))
    throw new Error(`--mode is review, judge or reverify, not ${mode}`);
  // Its scenario run comes first; any session still live for the item stops now, not when the
  // run's verifier starts.
  if (r === "verifier" && !mode && !dryRun) {
    stopItemSessions(item.id, { why: `${item.id} is at verify` });
    return startVerifyRun(item);
  }
  if (r === "verifier") mode ??= "review";
  const model = P.models.ids[ROLE_MODEL(item, r, mode)];
  const prev = r === "builder" ? lastBuilder(item) : null;
  const resume = prev?.resume ? prev.record.sessionId : null;
  const args = [
    "agent",
    "launch",
    "--agent",
    "claude",
    "--worktree",
    `path:${item.worktree}`,
    "--model",
    model,
    ...effortArgs(mode && mode !== "review" ? mode : r),
    "--prompt",
    resume ? resumePrompt(item, r) : rolePrompt(item, r, mode),
    "--json",
  ];
  const advisor = advisorOf(item, r);
  if (dryRun)
    return {
      role: r,
      model,
      args,
      resume,
      ...(advisor ? { advisor } : {}),
      ...(mode ? { mode } : {}),
    };
  guardWorkspace(item.worktree, { role: r, id: item.id });
  const stopped = stopItemSessions(item.id, {
    why: `${item.id} launches its ${r}`,
  });
  // What the stand-in reads when the chat starts (session.mjs): which session to resume and the
  // skills sessions may see, beside the item's session records (not in state.json: the
  // command that launches holds its own copy of the state, and saves it after).
  writeLaunch(shared(), item.id, {
    role: r,
    station: item.station,
    at: new Date().toISOString(),
    resume,
    skills: P.sessions?.skills ?? null,
    codeMode: P.sessions?.codeMode === true,
    advisor: advisorOf(item, r),
    previous: prev
      ? {
          id: prev.record.sessionId,
          station: prev.record.station,
          context: prev.context?.tokens ?? null,
        }
      : null,
  });
  sh("orca", args);
  if (prev)
    console.log(
      resume
        ? `${item.id}'s builder resumes its last session (${prev.record.sessionId}, ${Math.round(prev.context.tokens / 1000)}k context)`
        : `${item.id}'s builder starts fresh from ${NOTES}${prev.context ? ` (its last session was ${Math.round(prev.context.tokens / 1000)}k, last spoke ${prev.context.at})` : ""}`,
    );
  return {
    role: r,
    model: advisor ? `${model} (advisor ${advisor})` : model,
    resume,
    stopped: stopped.length,
  };
}

// The heartbeat's sweep: a live session whose item has finished, or has left the station the
// session was started for, is stopped; so is any but the newest live one of the item's current
// role. The retro's sessions are left alone.
function sweepSessions(s) {
  for (const id of recordedItems(shared())) {
    if (id === "retro") continue;
    const item = s.items[id];
    const live = readRecords(shared(), id).filter((r) => isLive(r));
    if (!live.length) continue;
    const current =
      item && !FINISHED.includes(item.station) ? role(item) : null;
    const keep = live.filter((r) => r.role === current).at(-1);
    for (const rec of live) {
      if (rec === keep) continue;
      stopSession(rec);
      console.log(
        `stopped ${id}'s ${rec.role} session (pid ${rec.pid}): ${!item ? "no such item" : rec.role === current ? "a newer one runs" : `the item is at ${item.station}`}`,
      );
    }
  }
}

// The engine's scenario run at verify (README.md, "Verify"). Every verifier launch starts it
// instead of a session: the run goes in the background (a scenario run takes minutes, longer than
// the command that moved the item to verify may wait), and launches the session its result calls
// for. FACTORY_VERIFY_INLINE runs it before returning, for tests.
const verifyMark = (id) => join(home(), "runs", `${id}.verify-run.json`);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
};
// A failure report goes into the judge's prompt whole, up to this many characters.
const REPORT_MAX = 40_000;

function startVerifyRun(item) {
  const mark = verifyMark(item.id);
  try {
    const m = JSON.parse(readFileSync(mark, "utf8"));
    if (m.pid && alive(m.pid))
      return { role: "scenario run (already running)", model: "the engine" };
  } catch {
    // No run going.
  }
  mkdirSync(dirname(mark), { recursive: true });
  const args = [import.meta.filename, "verify-run", item.id, "--project", ROOT];
  if (process.env.FACTORY_VERIFY_INLINE) {
    const r = spawnSync(process.execPath, args, {
      cwd: ROOT,
      encoding: "utf8",
    });
    process.stdout.write(r.stdout ?? "");
    process.stderr.write(r.stderr ?? "");
    return { role: "scenario run", model: "the engine" };
  }
  const out = openSync(join(home(), "runs", `${item.id}.verify-run.log`), "a");
  try {
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      detached: true,
      stdio: ["ignore", out, out],
    });
    writeFileSync(
      mark,
      JSON.stringify({ pid: child.pid, at: new Date().toISOString() }),
    );
    child.unref();
  } finally {
    closeSync(out);
  }
  return { role: "scenario run", model: "the engine" };
}

// One scenario run at `sha`, for the item: its result, or the error that kept it from running.
// The failing step's report is written beside the run's log.
function scenarioRun(item, sha) {
  const started = new Date().toISOString();
  try {
    const { failure, ...result } = runScenarios({
      id: item.id,
      sha,
      repoRoot: ROOT,
      setup: P.scenarios.setup,
      ports: P.ports,
      own: item.scenarioFiles ?? [],
      run: P.run,
    });
    const run = { ...result, started };
    if (failure) {
      run.failed = failure.command;
      run.report = join(
        home(),
        "runs",
        `${item.id}-${sha.slice(0, 12)}.report.txt`,
      );
      writeFileSync(run.report, failureReport(failure));
    }
    return { run, failure, error: null };
  } catch (err) {
    return { run: null, failure: null, error: err };
  }
}

// Why a run couldn't start (the checkout, its setup, the web server), or null when it ran.
function notStarted({ run, failure, error }) {
  if (error) return String(error.stderr || error.message).trim();
  if (failure && failure.command === P.scenarios.setup)
    return `the checkout's setup failed: ${failure.command} (exit ${failure.exit})`;
  if (failure && serverDidNotStart(failure.output))
    return `the web server didn't start: ${failure.command} (exit ${failure.exit})`;
  return run ? null : "the run gave no result";
}

const tail = (text, n = 40) =>
  String(text ?? "")
    .trimEnd()
    .split("\n")
    .slice(-n)
    .join("\n");

// After the verdict, the verified scenarios join the PR as regression tests. That commit adds only
// the scenario files, exactly as run, so the verdict moves to it; anything else means verifying again.
// A second adoption (the contract fixed the scenarios after they joined the PR, on scenarios-wrong)
// changes only what the contract changed, and takes out of the PR any file it adopted before that
// the manifest no longer names, so a removed or renamed scenario doesn't stay behind as a stale test.
// The commit is checked before it is made, so a wrong one is never pushed.
function adoptScenarios(item) {
  const m = readManifest(item.id);
  const git = (...a) => sh("git", a, { cwd: item.worktree }).trim();
  if (
    git("rev-parse", "HEAD") !== item.verdict.sha &&
    !git("rev-parse", "HEAD").startsWith(item.verdict.sha)
  )
    throw new Error(
      `${item.worktree} is not at the verified commit ${item.verdict.sha}`,
    );
  if (git("status", "--porcelain"))
    throw new Error(`${item.worktree} has uncommitted changes`);
  // A scenario never overwrites a file of the builder's (s39-8): refused before anything changes.
  const head = git("rev-parse", "HEAD");
  const over = overwrites({
    manifest: m,
    id: item.id,
    sha: head,
    cwd: item.worktree,
    own: item.scenarioFiles ?? [],
  });
  if (over.length)
    throw new TransitionError(overwriteRefusal(item.id, head, over));
  for (const f of m.files) {
    mkdirSync(dirname(join(item.worktree, f.to)), { recursive: true });
    copyFileSync(
      join(paths.scenarios(item.id), f.from),
      join(item.worktree, f.to),
    );
  }
  const targets = m.files.map((f) => f.to);
  const stale = (item.scenarioFiles ?? []).filter(
    (f) => !targets.includes(f) && existsSync(join(item.worktree, f)),
  );
  for (const f of stale) git("rm", "-q", "--", f);
  // A script test runs in CI only if the project's script names it (its `scenarios.listTests`).
  const pkgFile = join(item.worktree, "package.json");
  let pkg = null;
  if (P.scenarios.listTests && existsSync(pkgFile)) {
    const text = readFileSync(pkgFile, "utf8");
    const dropped =
      unregisterScriptTests(text, stale, P.scenarios.listTests) ?? text;
    pkg =
      registerScriptTests(dropped, targets, P.scenarios.listTests) ??
      (dropped === text ? null : dropped);
  }
  if (pkg) writeFileSync(pkgFile, pkg);
  // Formatted as the repo formats (its `commands.format`), so the copy matches what the builder
  // formatted.
  if (P.commands.format)
    try {
      sh("sh", ["-c", `${P.commands.format} "$@"`, "format", ...targets], {
        cwd: item.worktree,
      });
    } catch {
      // A file the formatter doesn't format stays as it is.
    }
  git("add", ...targets, ...(pkg ? ["package.json"] : []));
  const adopted = { ...item, scenarioFiles: targets };
  // Already there, as on a second verify after a CI fix: the verdict stands as it is.
  if (!git("status", "--porcelain"))
    return {
      ...adopted,
      verdict: { ...item.verdict, scenariosAdded: true },
    };
  const allowed = new Set([
    ...targets,
    ...stale,
    ...(pkg ? ["package.json"] : []),
  ]);
  const changed = git("diff", "--cached", "--name-only")
    .split("\n")
    .filter(Boolean);
  const other = changed.filter((f) => !allowed.has(f));
  if (other.length)
    throw new Error(`the scenario commit would change ${other.join(", ")}`);
  git(
    "commit",
    "-m",
    `Factory ${item.id}: the agreed scenarios as regression tests`,
    "-m",
    `Factory-Item: ${item.id}`,
  );
  git("push", "origin", "HEAD");
  const sha = git("rev-parse", "HEAD");
  return {
    ...adopted,
    verdict: { ...item.verdict, sha, scenariosAdded: true },
  };
}

// GitHub's ci_finished event follows one PR, so each item waiting on CI gets a one-off automation
// that wakes the bot when its checks finish. Without a bot (FACTORY_BOT), run reconcile instead.
function watchCi(item) {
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
const coordinator = () => join(P.docs.roles, "coordinator.md");

// The bot's standing automations. Run once, with the owner's agreement, after the bot exists.
// Orca starts nothing on the owner's own labels or comments (the bot acts as them), so these wake
// the bot for other people's issues, CI results and merges; the owner asks the bot in its chat.
const STANDING = (repo) => [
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

// Every session in an item's workspace runs the guard (guard.mjs) before each tool call. It goes in the workspace's local Claude settings, which git ignores, so it needs nothing on
// the branch and no change to the repo's shared settings.
// The builder's notes.md is never committed: git ignores it in every workspace of the repository
// (its info/exclude), whatever the project's own .gitignore says.
// The exclude file of the workspace's own repository, absolute: a plain `--git-common-dir` answers
// `.git` in a plain repo, which would resolve against the factory's own working folder.
function excludeFile(worktree) {
  const common = sh(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: worktree },
  ).trim();
  return join(resolve(worktree, common), "info", "exclude");
}

function ignoreNotes(worktree) {
  try {
    const exclude = excludeFile(worktree);
    const text = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (!text.split("\n").includes(`/${NOTES}`)) {
      mkdirSync(dirname(exclude), { recursive: true });
      writeFileSync(
        exclude,
        `${text}${text && !text.endsWith("\n") ? "\n" : ""}# a factory builder's working notes\n/${NOTES}\n`,
      );
    }
  } catch {
    // Not a checkout (a test's folder): nothing to ignore.
  }
}

function guardWorkspace(worktree, { role: r, id } = {}) {
  const guard = join(engineHome(), "bin", "guard.mjs");
  if (!existsSync(guard))
    throw new Error("the guard isn't installed: run factory install");
  const file = join(worktree, ".claude", "settings.local.json");
  ignoreNotes(worktree);
  const current = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : {};
  const tilde = (p) =>
    p.startsWith(homedir()) ? `~${p.slice(homedir().length)}` : p;
  const homeRel = tilde(home());
  // Written again before each session, for its role: only the contract session may write its own
  // item's scenarios (the narrower allow wins over the home's deny).
  const own = r === "contract" && id ? tilde(paths.scenarios(id)) : null;
  // Three layers: the OS sandbox denies every Bash process the factory's home (globs, python and
  // node included); permission rules cover the Read, Grep and Glob tools and this file; the guard
  // hook checks every tool call against the item's role. Only the `factory` command runs outside
  // the sandbox, and it checks the caller's role itself.
  current.sandbox = {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: true,
    excludedCommands: ["factory *", "gh *"],
    // Tests need local servers: workerd, the dev server for e2e and the screen checks.
    network: { allowLocalBinding: true },
    filesystem: {
      denyRead: [homeRel],
      ...(own ? { allowRead: [own], allowWrite: [own] } : {}),
    },
  };
  const hidden = own ? [`${homeRel}/briefs`, `${homeRel}/runs`] : [homeRel];
  const deny = [
    ...hidden.flatMap((h) => [`Read(${h}/**)`, `Edit(${h}/**)`]),
    "Edit(.claude/**)",
  ];
  // Permission rules are rewritten whole each time (the previous role's are not kept), and
  // `factory` runs without a prompt, so a session can't stall waiting for one.
  current.permissions = { allow: ["Bash(factory *)"], deny };
  current.hooks = {
    ...current.hooks,
    PreToolUse: [
      {
        matcher: "*",
        hooks: [
          {
            type: "command",
            command: `node ${JSON.stringify(guard)} --project ${JSON.stringify(ROOT)}`,
          },
        ],
      },
    ],
  };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(current, null, 2)}\n`);
  const exclude = excludeFile(worktree);
  // The guard's settings and the designer's mockups (`.factory/mockup/`) stay out of every
  // commit. Not all of `.factory/`, which holds the project's config: an older engine's line for
  // it is narrowed.
  const lines = (existsSync(exclude) ? readFileSync(exclude, "utf8") : "")
    .split("\n")
    .map((l) => (l === ".factory/" ? ".factory/mockup/" : l))
    .join("\n");
  const add = [".claude/settings.local.json", ".factory/mockup/"].filter(
    (l) => !lines.split("\n").includes(l),
  );
  const next = add.length ? `${lines}\n${add.join("\n")}\n` : lines;
  if (!existsSync(exclude) || next !== readFileSync(exclude, "utf8")) {
    mkdirSync(dirname(exclude), { recursive: true });
    writeFileSync(exclude, next);
  }
}

const commands = {
  queue(f) {
    const s = load();
    const have = new Set(Object.keys(s.items));
    const open_ = f["no-gh"] ? [] : factoryIssues();
    if (!f["no-gh"]) refreshNeeds(s, open_);
    const plan = stagePlan(s, f["no-gh"] ? undefined : open_);
    const steps = plan.ready
      .filter((x) => !have.has(stepId(x.stage, x.step)))
      .map((x) => ({
        ...newItem({
          id: stepId(x.stage, x.step),
          kind: "step",
          title: x.title,
          source: { stage: x.stage, step: x.step },
          builderModel: P.models.roles.builder,
        }),
      }));
    const issues = open_
      .filter((x) => !have.has(`i${x.issue}`))
      .map((x) => ({
        ...issueItem(x),
        waits: plan.waits[`i${x.issue}`] ?? null,
      }));
    const all = order([...issues, ...steps], plan.ranking, plan.pulls);
    if (f.json) return console.log(JSON.stringify(all, null, 2));
    for (const i of all) {
      const pulled =
        i.source?.stage && plan.pulls[`${i.source.stage}.${i.source.step}`];
      console.log(
        `${i.id.padEnd(8)} ${i.kind.padEnd(7)} ${i.title}${pulled ? `  (pulled forward: ${pulledForLabel(pulled)} waits on it)` : ""}${i.waits ? `  (${i.waits})` : ""}`,
      );
    }
    console.log(
      `\nworking order: ${plan.ranking.join(", ") || "(no ranking: factory rank)"}`,
    );
    console.log(
      `\n${all.length} not yet items. Add one: factory add <stage>.<step> | issue <n>`,
    );
  },

  add(f) {
    const s = load();
    const [what, n] = f._;
    let item;
    if (what === "brief") {
      // A private item: its brief stays in the factory's home (a security fix, say).
      if (!/^[a-z0-9-]{2,24}$/.test(n ?? ""))
        throw new Error("add brief <id> needs a short id");
      if (!f.title || !f.file)
        throw new Error("add brief <id> needs --title and --file");
      mkdirSync(dirname(paths.brief(n)), { recursive: true });
      copyFileSync(f.file, paths.brief(n));
      item = newItem({
        id: n,
        kind: f.kind ?? "change",
        title: f.title,
        source: { brief: true },
        screens: !!f.screens,
        mockupAgreed: !!f["mockup-agreed"],
        builderModel: f.builder ?? P.models.roles.builder,
        builderPinned: typeof f.builder === "string",
      });
    } else if (what === "issue") {
      const issue = Number(n);
      const { title, labels, body } = JSON.parse(
        gh(["issue", "view", String(issue), "--json", "title,labels,body"]),
      );
      // What it needs built first (its `Needs:` line): a step no spec has is refused here.
      const needs = parseNeeds(body);
      const { unknown, unreadable, unchecked } = unmetNeeds(
        needs,
        needsStages(),
      );
      if (unreadable.length)
        throw new Error(
          `issue ${issue} has a Needs: line the factory can't read (${unreadable.map((x) => `"${x}"`).join(", ")}): write it as "Needs: stage 89 step 5" (or "stage 89" for a whole stage)`,
        );
      // Its needs can't be checked while the stages can't be read: not added, and not blamed.
      if (unchecked.length)
        throw new Error(
          `issue ${issue} can't be added yet: it needs ${unchecked.join(", ")}, and the stages weren't read from origin/${P.mainBranch} (${stagesFromMain().error}). Try again once they can be read`,
        );
      if (unknown.length)
        throw new Error(
          `issue ${issue} needs ${unknown.join(", ")}, which no spec has: fix its Needs: line`,
        );
      const has = (name) => labels.some((l) => l.name === name);
      item = newItem({
        id: `i${issue}`,
        kind:
          f.kind ??
          (has("bug") ? "bug" : has("factory-fix") ? "factory" : "change"),
        title,
        source: { issue },
        screens: !!f.screens || has("screens"),
        mockupAgreed: !!f["mockup-agreed"] || has("mockup-agreed"),
        builderModel: f.builder ?? P.models.roles.builder,
        builderPinned: typeof f.builder === "string",
      });
      item.needs = needs;
    } else {
      const [stage, step] = (what ?? "").split(".").map(Number);
      if (!P.stages)
        throw new Error(`${P.name} has no stages: add issue <n> or brief <id>`);
      const { error } = stagesFromMain();
      if (error)
        throw new Error(
          `stage ${stage} step ${step} can't be added: the stages weren't read from origin/${P.mainBranch} (${error})`,
        );
      const ready = readySteps().find(
        (x) => x.stage === stage && x.step === step,
      );
      if (!ready)
        throw new Error(
          `stage ${stage} step ${step} is not ready${P.stages.next ? ` (${P.stages.next})` : ""}`,
        );
      item = newItem({
        id: stepId(stage, step),
        kind: f.kind ?? "step",
        title: ready.title,
        source: { stage, step },
        screens: !!f.screens,
        mockupAgreed: !!f["mockup-agreed"],
        builderModel: f.builder ?? P.models.roles.builder,
        builderPinned: typeof f.builder === "string",
      });
    }
    if (s.items[item.id]) throw new Error(`${item.id} is already an item`);
    item.urgent = !!f.urgent;
    s.items[item.id] = item;
    save(s);
    console.log(print(item, stagePlan(s).waits[item.id]));
  },

  next() {
    const s = load();
    if (s.line !== "running")
      return console.log(`The line is stopped (${s.line}). factory line run`);
    const full = noRoom(s);
    if (full) return console.log(full);
    refreshNeeds(s);
    const plan = stagePlan(s);
    const queued = open(s).filter((i) => i.station === "queued");
    const [first] = order(
      queued.filter((i) => !plan.waits[i.id]),
      plan.ranking,
      plan.pulls,
    );
    const waiting = queued
      .filter((i) => plan.waits[i.id])
      .map((i) => `${i.id} ${plan.waits[i.id]}`);
    console.log(
      first
        ? print(first)
        : `Nothing queued${waiting.length ? ` that can start (${waiting.join("; ")})` : ""}. factory queue lists what can be added.`,
    );
  },

  // Keep the line supplied: when there is room, start the next queued item, or else add and
  // start the next ready step of a ranked stage. Screen steps wait until screens are proved
  // (`factory screens proved`); bugs and factory fixes come in through `add`.
  feed(f) {
    const s = load();
    if (s.line !== "running")
      return console.log(`The line is stopped (${s.line}).`);
    const full = noRoom(s);
    if (full) return console.log(full);
    // Open factory issues (bugs, the retros' factory fixes) go before stage steps. One that needs
    // a step not yet built waits (issue #48), queued or not, until the step is built.
    const openIssues = f["no-gh"] ? null : factoryIssues();
    refreshNeeds(s, openIssues, !f["no-gh"]);
    const plan = stagePlan(s, openIssues ?? undefined);
    const waiting = Object.entries(plan.waits).map(([id, w]) => `${id} ${w}`);
    // What waits is said whatever is fed, so an issue held by its Needs: line is never skipped
    // without a word.
    const sayWaiting = () => {
      for (const w of waiting) console.log(`${w} (not fed until then)`);
    };
    let [item] = order(
      open(s).filter((i) => i.station === "queued" && !plan.waits[i.id]),
      plan.ranking,
      plan.pulls,
    );
    if (!item) {
      const ranked = new Set(plan.ranking);
      const candidates = plan.ready
        .filter((x) => !s.items[stepId(x.stage, x.step)])
        .filter(
          (x) =>
            ranked.has(x.stage) ||
            plan.pulls[`${x.stage}.${x.step}`] !== undefined,
        )
        .filter(
          (x) =>
            s.screensProved ||
            !looksLikeScreens(x.text, P.screens.words ?? undefined),
        )
        .map((x) =>
          newItem({
            id: stepId(x.stage, x.step),
            kind: "step",
            title: x.title,
            source: { stage: x.stage, step: x.step },
            builderModel: P.models.roles.builder,
          }),
        );
      const issues = (openIssues ?? [])
        .filter((x) => !s.items[`i${x.issue}`])
        .filter((x) => !plan.waits[`i${x.issue}`])
        .map(issueItem);
      [item] = order([...issues, ...candidates], plan.ranking, plan.pulls);
      if (!item)
        return console.log(
          `Nothing to feed: no ready step in a ranked stage${waiting.length ? `, and ${waiting.join("; ")}` : ""}.`,
        );
      sayWaiting();
      if (f["dry-run"])
        return console.log(`would add and start ${item.id}: ${item.title}`);
      s.items[item.id] = item;
      save(s);
      console.log(`added ${item.id}: ${item.title}`);
    } else {
      sayWaiting();
      if (f["dry-run"])
        return console.log(`would start ${item.id}: ${item.title}`);
    }
    commands.start({ _: [item.id] });
  },

  // A command the project's config names (`run`, browser.mjs), for a session: the factory runs it
  // in the caller's workspace, outside the session's sandbox but inside its own, which hides the
  // factory's home just as the session's does. One with a `slot` first waits for a free slot in
  // that pool, machine-wide (slots.mjs), so three heavy test runs, say, run at once and the
  // fourth waits. `factory browser` is its old name.
  run(_f, verb = "run") {
    const item = itemAt(load(), process.cwd());
    if (!item)
      throw new TransitionError(`factory ${verb} runs in an item's workspace`);
    const run = browserCommand(rest, { home: home(), commands: P.run, verb });
    const label = `${P.name} ${item.id} ${run.name}`;
    // The floor shows who runs and who waits (best effort: a run never waits on kim).
    const show = () => {
      try {
        pushKim(load());
      } catch {
        // pushKim logs its own failures.
      }
    };
    const slot = run.slot
      ? takePoolSlot(run.slot, { label, state: load(), waiting: show })
      : null;
    if (slot?.waited) show();
    console.log(
      `running ${run.show}${slot ? ` in ${run.slot} slot ${slot.index + 1}` : ""} (the factory's home stays hidden)`,
    );
    try {
      const r = spawnSync(run.command, run.args, {
        cwd: item.worktree,
        stdio: "inherit",
        env: {
          ...process.env,
          ...run.env,
          // Each browser slot has its own e2e port (the project's `ports`), so two runs never
          // meet on one dev server.
          ...(slot && run.slot === "browser" && P.ports
            ? { [P.ports.env]: String(P.ports.browser + slot.index) }
            : {}),
          PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
        },
      });
      process.exitCode = r.status ?? 1;
    } finally {
      slot?.release();
    }
  },

  browser(f) {
    commands.run(f, "browser");
  },

  // How many items this project works at once: `factory parallel 10`. Every project together
  // works at most `factory sessions` (machine-wide).
  parallel(f) {
    const n = Number(f._[0]);
    if (!Number.isInteger(n) || n < 1)
      throw new Error("factory parallel <n>, n at least 1");
    const s = load();
    s.parallel = n;
    save(s);
    console.log(
      `${n} items at a time; every project on this machine ${sessionsCap()} at a time`,
    );
  },

  // The machine's slot pools (slots.mjs), for every project: `factory slots heavy 3` sets one.
  // With nothing, every pool now. A pool with no number is refused, changing nothing.
  slots(f) {
    const [pool, count] = f._;
    if (pool === undefined) {
      for (const p of poolStatus(load())) console.log(poolLine(p));
      return;
    }
    if (!POOL_NAME.test(pool))
      throw new Error(
        `factory slots <pool> <n>: a pool's name is lower case letters, digits and - (got ${pool}; pools: ${poolNames().join(", ")})`,
      );
    if (count === undefined)
      throw new Error(
        `factory slots <pool> <n>: give ${pool} a number, at least 1 (factory slots ${pool} 3); factory slots alone shows every pool`,
      );
    const n = Number(count);
    if (!/^\d+$/.test(String(count)) || !Number.isInteger(n) || n < 1)
      throw new Error(
        `factory slots ${pool} <n>: n is a whole number, at least 1 (got ${count})`,
      );
    if (f._.length > 2)
      throw new Error("factory slots <pool> <n>: one pool and one number");
    setPoolSize(pool, n);
    const shown = poolStatus(load()).find((p) => p.name === pool) ?? {
      name: pool,
      size: poolSize(pool),
      running: 0,
      waiting: 0,
    };
    console.log(poolLine(shown));
  },

  // `factory browsers <n>` is `factory slots browser <n>`.
  browsers(f) {
    const [count] = f._;
    const n = Number(count);
    if (!/^\d+$/.test(String(count ?? "")) || n < 1)
      throw new Error(
        "factory browsers <n>, n at least 1 (it is factory slots browser <n>)",
      );
    setPoolSize("browser", n);
    console.log(
      `browser runs ${n} at a time on this machine; ${load().parallel} items at a time`,
    );
  },

  // How many items every project on the machine works at once, together: `factory sessions 20`.
  // Each project's `parallel` still applies under it.
  sessions(f) {
    const [count] = f._;
    if (count !== undefined) {
      const n = Number(count);
      if (!/^\d+$/.test(String(count)) || n < 1 || f._.length > 1)
        throw new Error(
          `factory sessions <n>: n is a whole number, at least 1 (got ${f._.join(" ")})`,
        );
      saveSettings({ sessions: n });
    }
    const m = machineNow(load());
    console.log(
      `sessions: ${m.busy} of ${sessionsCap()} on this machine (${
        Object.entries(m.byProject)
          .map(([name, n]) => `${name} ${n}`)
          .join(", ") || "no projects"
      })`,
    );
  },

  screens(f) {
    const s = load();
    s.screensProved = f._[0] === "proved";
    save(s);
    console.log(
      `screen steps ${s.screensProved ? "may be fed" : "wait for small fixes first"}`,
    );
  },

  start(f) {
    const s = load();
    const item = s.items[f._[0]];
    if (!item) throw new Error(`no item ${f._[0]}`);
    // An issue that needs a step not yet built waits for it (issue #48): its needs are read
    // again from the issue, so an edited Needs: line counts.
    if (item.station === "queued" && item.source?.issue !== undefined) {
      const needs = issueNeeds(item.source.issue);
      if (needs) item.needs = needs;
      const waits = waitsOn(item.needs, needsStages());
      if (waits)
        throw new TransitionError(
          `${item.id} ${waits}: it starts once that is built (factory feed starts it then)`,
        );
    }
    const branch = `factory/${item.id}`;
    let worktree = f.worktree;
    if (!worktree && !f["dry-run"]) {
      // Under the Factory bot's home when it is set, so the bot owns every item's workspace.
      const parent = process.env.FACTORY_PARENT_WORKTREE
        ? ["--parent-worktree", process.env.FACTORY_PARENT_WORKTREE]
        : ["--no-parent"];
      const out = JSON.parse(
        sh("orca", [
          "worktree",
          "create",
          "--repo",
          `path:${repoRoot()}`,
          "--name",
          `factory-${item.id}`,
          "--branch",
          branch,
          "--base-branch",
          `origin/${P.mainBranch}`,
          "--setup",
          "run",
          ...parent,
          "--json",
        ]),
      );
      worktree = findPath(out);
      if (!worktree)
        throw new Error(
          `orca worktree create returned no path: ${JSON.stringify(out).slice(0, 300)}`,
        );
    }
    s.items[item.id] = apply(item, {
      type: "start",
      branch,
      worktree: worktree ?? `<worktree for ${item.id}>`,
    });
    if (!f["dry-run"]) {
      guardWorkspace(s.items[item.id].worktree, {
        role: "contract",
        id: item.id,
      });
      save(s);
    }
    const l = launch(s.items[item.id], { dryRun: f["dry-run"] });
    console.log(`${print(s.items[item.id])}\nlaunched ${l.role} on ${l.model}`);
  },

  launch(f) {
    const item = load().items[f._[0]];
    if (!item) throw new Error(`no item ${f._[0]}`);
    const l = launch(item, {
      dryRun: f["dry-run"],
      mode: typeof f.mode === "string" ? f.mode : null,
    });
    console.log(
      f["dry-run"]
        ? JSON.stringify(l, null, 2)
        : `launched ${l.role} on ${l.model}`,
    );
  },

  event(f) {
    const s = load();
    const [id, type] = f._;
    const item = s.items[id];
    if (!item) throw new Error(`no item ${id}`);
    // A session in an item's workspace may send only its own role's events: a builder cannot
    // declare its own work verified. The owner and the bot, outside item workspaces, may send any.
    // `--detail` with no text parses as true; a detail is always words.
    if (f.detail === true) throw new Error("--detail needs its text");
    const caller = itemAt(s, process.cwd());
    if (caller) {
      const r = role(caller);
      if (caller.id !== id || !ROLE_EVENTS[r]?.includes(type))
        throw new TransitionError(
          `the ${r} of ${caller.id} may send only: ${(ROLE_EVENTS[r] ?? []).join(", ") || "nothing"}`,
        );
    }
    // A commit defaults to the caller's HEAD, so no session needs `$(git rev-parse HEAD)`, which
    // would keep the call in the sandbox. A block records it too, if it can (the loop guard asks
    // whether a new commit came since the last hold).
    if (["built", "verify-pass", "fixed"].includes(type) && !f.sha && caller)
      f.sha = sh("git", ["rev-parse", "HEAD"], { cwd: process.cwd() }).trim();
    if (type === "blocked" && !f.sha && caller)
      try {
        f.sha = sh("git", ["rev-parse", "HEAD"], {
          cwd: process.cwd(),
        }).trim();
      } catch {
        // Not a checkout: the hold keeps the item's last known commit.
      }
    // Every scenario's file is the item's own (factory-<id>), so it never lands on the builder's.
    if (type === "contract-ok") {
      const m = existsSync(join(paths.scenarios(id), "manifest.json"))
        ? readManifest(id)
        : null;
      const named = m && targetProblem(m, id);
      if (named) throw new TransitionError(`not yet: ${named}`);
      if (item.screens) {
        const problem = walkthroughProblem(
          m ?? readManifest(id),
          P.screens.widths,
        );
        if (problem) throw new TransitionError(`not yet: ${problem}`);
      }
      // The interface the examples assume goes to the builder and the verifier (i63).
      const missing = interfaceProblem(id);
      if (missing) throw new TransitionError(`not yet: ${missing}`);
    }
    // The contract tags the work (models.mjs): needed from its session the first time, optional
    // on a return from scenarios-wrong (the tag stands unless it gives a new one) and from the
    // coordinator.
    let work;
    if (type === "contract-ok") {
      const given = f.kind !== undefined || f.size !== undefined;
      if (given || (caller && !item.work && !item.contractReturn)) {
        const problem = workProblem({ kind: f.kind, size: f.size });
        if (problem)
          throw new TransitionError(
            `contract-ok tags the work, which picks each station's model: ${problem} (screens: the item has screens; risky: migrations, auth, audiences or permissions, money, the factory's guard or crypto; routine: everything else; docs: words only)`,
          );
        work = { kind: f.kind, size: f.size };
      }
    }
    if (type === "verify-pass") {
      const ran = item.scenarioRun;
      if (!ran || ran.sha !== f.sha || !ran.passed)
        throw new TransitionError(
          `no passing scenario run for ${f.sha}: factory scenarios ${id} first`,
        );
    }
    // A flag given with no words is no words (a bare `--detail` reads as true).
    // A session sometimes passes Markdown with its line breaks escaped ("\\n" as two
    // characters, from a quoted shell string), so kim showed one wall with "\\n" in it. Text with
    // no real line break has them made real; text that has real ones is left as written.
    const words = (v) => {
      if (typeof v !== "string" || !v.trim()) return undefined;
      const t = v.trim();
      return t.includes("\n") ? t : t.replace(/(?:\\r)?\\n/g, "\n");
    };
    const summary = words(f.summary);
    if (caller && NEEDS_SUMMARY.includes(type) && !summary)
      throw new TransitionError(
        `${type} needs --summary "<one plain sentence for the owner: what is wrong, no paths or ids>"`,
      );
    // Every hold says what kind it is (`--class`; `--factory` is `--class factory`) and what
    // would have prevented it (`--prevent`), so the measures can judge later changes.
    const cls = f.factory === true ? "factory" : words(f.class);
    const prevent = words(f.prevent);
    if (["blocked", "contract-drift"].includes(type) && !prevent)
      throw new TransitionError(
        `${type} needs --prevent "<what would have prevented this: a check, a rule, a clearer spec>"`,
      );
    if (["blocked", "reclass"].includes(type) && !HOLD_CLASSES.includes(cls))
      throw new TransitionError(
        `${type} needs --class ${HOLD_CLASSES.join("|")}: factory (the factory's own tools broke), spec (the spec contradicts the code or itself) or product (a real choice for the owner)`,
      );
    // A factory fault waits on its fix: the issues given (`--issue`, repeatable), or else a new
    // factory-fix issue, which goes first in the queue. When they all close, reconcile retries.
    let issues = [];
    if (type === "blocked" && cls === "factory") {
      issues = [f.issue ?? []]
        .flat()
        .flatMap((v) => String(v).split(","))
        .map((v) => Number(v.trim().replace(/^#/, "")))
        .filter((n) => n > 0);
      if (!issues.length) {
        const filed = factoryIssue(item, summary);
        if (filed) issues = [filed];
      }
    }
    const round = type === "mockup-ready" ? mockupRoundOf(item) : null;
    let next = apply(item, {
      type,
      model:
        type !== "verify-pass"
          ? undefined
          : !caller && typeof f.model === "string"
            ? f.model
            : ROLE_MODEL(item, "verifier"),
      sha: f.sha,
      pr: f.pr ? Number(f.pr) : undefined,
      detail: words(f.detail),
      summary,
      repeat: f.repeat === true,
      class: cls,
      prevent,
      issues,
      deploy: !!P.deploy,
      work,
      fixRounds: P.ci.fixRounds,
    });
    // The work's builder and its advisor (models.mjs); an item's own --builder still wins.
    if (work) {
      const m = builderFor(
        P.models,
        work,
        next.builderPinned ? next.builderModel : null,
      );
      next = { ...next, builderModel: m.builder, advisorModel: m.advisor };
    }
    // The project's checks (checks.built) run before `built` or `fixed` is accepted, in the item's
    // workspace under the factory's sandbox; a failure refuses the event, and nothing is saved or
    // launched. Only the coordinator or the owner, outside every item's workspace, may skip them,
    // and the skip is kept in the item's history.
    const checked = ["built", "fixed"].includes(type);
    if (f["skip-checks"] === true && !checked)
      throw new TransitionError("--skip-checks is only for built and fixed");
    const skipChecks = checked && f["skip-checks"] === true;
    if (skipChecks && caller)
      throw new TransitionError(
        `--skip-checks may be sent only from outside an item's workspace (by the coordinator); run the project's checks and fix what they report`,
      );
    if (checked && !skipChecks && P.checks.built.length) {
      const failed = runChecks(P.checks.built, {
        cwd: item.worktree,
        home: home(),
      });
      if (failed) throw new TransitionError(checkRefusal(type, failed));
    }
    next = noteLast(next, {
      skipChecks: skipChecks || null,
      summary: summary?.slice(0, 500),
      // Who found the scenarios wrong, for the contract's prompt.
      by: type === "scenarios-wrong" && caller ? role(caller) : null,
      // A session blocked by the factory itself (its tools, sandbox or manifest), not by the item.
      factory: type === "blocked" && cls === "factory" ? true : null,
      issue: issues[0] ?? null,
    });
    if (type === "verify-pass") next = adoptScenarios(next);
    // The owner's gates open in kim; the push after this command shows them.
    if (next.waiting?.reason === "watch the walkthrough")
      next = { ...next, gate: openWalkthroughGate(s, next) };
    if (type === "mockup-ready")
      next = { ...next, gate: openMockupGate(s, next, round) };
    // A move to a station with a session first checks the item's budget.
    if (
      !next.waiting &&
      next.station !== item.station &&
      !["idle", null].includes(role(next))
    )
      next = budgetHold(s, next) ?? next;
    s.items[id] = next;
    save(s);
    console.log(print(next));
    // Moving to a station with a session launches it, unless the item is held; so does a hold
    // dealt with (`resolve`), which runs the station's session again with the detail.
    if (
      !next.waiting &&
      (next.station !== item.station || item.waiting) &&
      !["idle", null].includes(role(next)) &&
      !f["no-launch"]
    ) {
      const l = launch(next);
      console.log(`launched ${l.role} on ${l.model}`);
    }
    if (next.station === "ci" && item.station !== "ci" && !f["no-launch"])
      watchCi(next);
  },

  scenarios(f) {
    const s = load();
    const item = s.items[f._[0]];
    if (!item) throw new Error(`no item ${f._[0]}`);
    if (f.sha === "main" || f.sha === P.mainBranch) {
      sh("git", ["fetch", "-q", "origin", P.mainBranch], { cwd: ROOT });
      f.sha = sh("git", ["rev-parse", `origin/${P.mainBranch}`], {
        cwd: ROOT,
      }).trim();
    }
    const sha =
      f.sha ??
      (item.pr
        ? JSON.parse(
            gh(["pr", "view", String(item.pr), "--json", "headRefOid"]),
          ).headRefOid
        : null);
    if (!sha) throw new Error("no --sha and the item has no PR");
    console.log(
      `running ${item.id}'s scenarios at ${sha} from a clean checkout (installs first; takes a while)`,
    );
    const { failure, ...result } = runScenarios({
      id: item.id,
      sha,
      repoRoot: ROOT,
      walkthrough: !!f.walkthrough,
      setup: P.scenarios.setup,
      ports: P.ports,
      own: item.scenarioFiles ?? [],
      run: P.run,
    });
    const fresh = load();
    fresh.items[item.id] = { ...fresh.items[item.id], scenarioRun: result };
    save(fresh);
    // A fail prints the failing step's whole output, as CI shows a failing job: every failing
    // test's name and message, not just the last ones. The run's whole log stays in the home.
    console.log(
      result.passed
        ? `PASS at ${sha}`
        : `FAIL at ${sha}\n${failureReport(failure)}`,
    );
    if (result.videos) console.log(`walkthrough videos saved for the owner`);
    if (!result.passed) process.exitCode = 1;
  },

  // The engine's scenario run at verify, before any verifier session (README.md, "Verify"): it
  // runs the scenarios at the PR's head, retrying once a run that couldn't start, records the run,
  // then passes the item with no session, or launches the verifier to judge the failure, to
  // re-verify a CI fix, or to review the build. A run that couldn't start twice holds the item as
  // a factory problem, with no session.
  "verify-run"(f) {
    const id = f._[0];
    const first = load().items[id];
    if (!first) throw new Error(`no item ${id}`);
    if (first.station !== "verify" || first.waiting) {
      console.log(`${id} is no longer waiting for its scenario run`);
      return;
    }
    const mark = verifyMark(id);
    mkdirSync(dirname(mark), { recursive: true });
    writeFileSync(
      mark,
      JSON.stringify({ pid: process.pid, at: new Date().toISOString() }),
    );
    try {
      let sha = f.sha ?? null;
      if (!sha && first.pr)
        try {
          sha = JSON.parse(
            gh(["pr", "view", String(first.pr), "--json", "headRefOid"]),
          ).headRefOid;
        } catch (err) {
          console.error(
            `(couldn't read PR #${first.pr}'s head: ${err.message.split("\n")[0]})`,
          );
        }
      sha ??= first.head ?? null;
      let out = null;
      let why = sha ? null : "the item has no PR and no commit to run";
      for (let attempt = 1; sha && attempt <= 2; attempt++) {
        console.log(
          `running ${id}'s scenarios at ${sha} from a clean checkout${attempt > 1 ? " (again)" : ""}`,
        );
        out = scenarioRun(first, sha);
        why = notStarted(out);
        if (!why) break;
        console.log(`the run couldn't start: ${why.split("\n")[0]}`);
      }
      // The state as it is now: the item may have moved on while the scenarios ran.
      const s = load();
      const item = s.items[id];
      if (!item || item.station !== "verify" || item.waiting) {
        console.log(
          `${id} moved on while its scenarios ran: nothing more to do`,
        );
        return;
      }
      if (why) {
        const detail = [
          `The engine's scenario run${sha ? ` at ${sha}` : ""} couldn't start, twice: ${why.split("\n")[0]}`,
          "",
          "```",
          tail(out?.failure ? failureReport(out.failure) : why),
          "```",
          "",
          ...(out?.run?.log ? [`The run's whole log: ${out.run.log}`] : []),
          "If the build itself broke the setup or the web server, send it back to the builder with that finding; otherwise fix the machine and resolve the hold.",
        ].join("\n");
        const summary = "The checks on the owner's examples couldn't start.";
        s.items[id] = noteLast(
          apply(item, {
            type: "blocked",
            class: "factory",
            sha: sha ?? undefined,
            summary: `the scenario run couldn't start (${why.split("\n")[0].slice(0, 200)})`,
            prevent: "a scenario run that starts every time on this machine",
            detail,
          }),
          { summary, factory: true },
        );
        save(s);
        console.log(print(s.items[id]));
        return;
      }
      const run = { ...out.run, by: "engine" };
      const mode = verifyMode(item, run);
      s.items[id] = { ...item, scenarioRun: run };
      save(s);
      console.log(
        `${run.passed ? "PASS" : `FAIL (${run.failed})`} at ${sha}: ${
          {
            judge: "the verifier judges the failure",
            pass: "the build a verifier reviewed is unchanged: verify-pass, no session",
            reverify:
              "a CI fix: the re-verify reads the diff since the reviewed commit",
            review: "the verifier reviews the build",
          }[mode]
        }`,
      );
      if (mode === "pass")
        try {
          commands.event({
            _: [id, "verify-pass"],
            sha,
            model: "engine",
            detail: `the hidden scenarios passed at ${sha}, and the build is the one verified before`,
          });
          return;
        } catch (err) {
          // The pass couldn't be recorded (the adoption refused, say): a verifier looks instead.
          console.error(
            `(couldn't pass ${id} with no session: ${err.message.split("\n")[0]}; the verifier reviews it)`,
          );
        }
      const l = launch(load().items[id], {
        mode: mode === "pass" ? "review" : mode,
      });
      console.log(`launched ${l.role} (${mode}) for ${id} on ${l.model}`);
    } finally {
      rmSync(mark, { force: true });
    }
  },

  reconcile() {
    const s = load();
    try {
      sweepSessions(s);
    } catch (err) {
      console.error(
        `(couldn't sweep the sessions: ${err.message.split("\n")[0]})`,
      );
    }
    const before = Object.fromEntries(open(s).map((i) => [i.id, i]));
    for (const item of open(s).filter((i) => i.pr)) {
      const pr = JSON.parse(
        gh([
          "pr",
          "view",
          String(item.pr),
          "--json",
          "state,headRefOid,statusCheckRollup,mergeCommit,mergeable",
        ]),
      );
      let next = item;
      if (pr.state === "MERGED")
        next = {
          ...apply(
            { ...item, station: "merge" },
            { type: "merged", sha: pr.mergeCommit?.oid, deploy: !!P.deploy },
          ),
        };
      else if (pr.state === "OPEN") {
        next = apply(next, { type: "head-moved", sha: pr.headRefOid });
        if (
          ["ci", "merge"].includes(next.station) &&
          !next.waiting &&
          pr.mergeable === "CONFLICTING"
        )
          next = apply(next, {
            type: "conflict",
            detail: `the PR conflicts with ${P.mainBranch}, so CI can't run: merge origin/${P.mainBranch} and resolve it`,
          });
        else if (next.station === "ci" && !next.waiting) {
          const checks = pr.statusCheckRollup ?? [];
          const done =
            checks.length > 0 &&
            checks.every((c) => (c.status ?? "COMPLETED") === "COMPLETED");
          const failed = checks.some((c) =>
            ["FAILURE", "TIMED_OUT", "CANCELLED", "ERROR"].includes(
              c.conclusion ?? c.state,
            ),
          );
          const since =
            Date.now() - new Date(next.history.at(-1)?.at ?? Date.now());
          if (checks.length === 0 && since > 30 * 60_000)
            next = apply(next, {
              type: "ci-silent",
              detail: `no check started in ${Math.round(since / 60_000)} min`,
            });
          else if (done && failed)
            next = apply(next, {
              type: "ci-failed",
              sha: pr.headRefOid,
              fixRounds: P.ci.fixRounds,
            });
          else if (done)
            next = apply(next, { type: "ci-passed", sha: pr.headRefOid });
        }
      }
      if (next !== item) {
        s.items[item.id] = next;
        console.log(print(next));
      }
    }
    // A factory fault waits on its fix: when every issue it is linked to is closed, the item
    // carries on at its station by itself, and its history says so.
    const again = new Set();
    for (const item of open(s).filter((i) => i.waiting?.issues?.length)) {
      const { issues } = item.waiting;
      let closed;
      try {
        closed = issues.every(
          (n) =>
            JSON.parse(gh(["issue", "view", String(n), "--json", "state"]))
              .state === "CLOSED",
        );
      } catch (err) {
        console.error(
          `(couldn't read ${item.id}'s fix issues: ${err.message.split("\n")[0]})`,
        );
        continue;
      }
      if (!closed) continue;
      const list = issues.map((n) => `#${n}`).join(", ");
      s.items[item.id] = apply(item, {
        type: "resolve",
        fix: true,
        detail: `The factory fix it waited on is in (${list} closed): the ${item.station} station runs again.`,
      });
      again.add(item.id);
      console.log(print(s.items[item.id]));
    }
    save(s);
    // An item that moved to a station with a session (a CI fix, a build after the owner's
    // comments), or whose factory fix merged, gets its session, as `event` does.
    launchMoved(s, before, again);
  },

  // The heartbeat (README, "Using it"): waits on kim for events (the owner's decisions, ranking
  // and line, GitHub's CI results and merges), applies them, then reconciles, merges and feeds;
  // when nothing happens for 30 minutes it does the same anyway. Each step runs in its own
  // process, so a failure never ends the loop. --poll reconciles every --every seconds instead,
  // for when kim can't be reached.
  watch(f) {
    const step = (...args) => {
      const r = spawnSync(
        process.execPath,
        [process.argv[1], ...args, "--project", ROOT],
        {
          stdio: "inherit",
          cwd: ROOT,
        },
      );
      if (r.status)
        console.error(
          `(factory ${args[0]} failed at ${new Date().toISOString()})`,
        );
    };
    const tick = () => {
      step("reconcile");
      // With --merge, an item whose verdict and green CI are for its latest commit merges.
      if (f.merge)
        for (const i of open(load()).filter(
          (i) => i.station === "merge" && !i.waiting,
        ))
          step("merge", i.id);
      // With --feed, a free line fills up to `parallel`: one item a feed, so a raised limit or
      // several items finishing at once doesn't leave the line half empty until later wakes.
      if (f.feed) {
        for (let room = 0; room < 100; room++) {
          const s = load();
          const busy = open(s).filter((i) => i.station !== "queued").length;
          if (s.line !== "running" || noRoom(s)) break;
          const before = Object.keys(s.items).length;
          step("feed");
          const after = load();
          const nowBusy = open(after).filter(
            (i) => i.station !== "queued",
          ).length;
          if (nowBusy <= busy && Object.keys(after.items).length === before)
            break; // nothing to feed
        }
      }
    };
    const sleep = (ms) =>
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    if (f.poll || !load().kim?.id) {
      const every = Number(f.every ?? 120) * 1000;
      if (!f.poll)
        console.log(
          "no factory in kim yet (factory kim --init): polling instead",
        );
      console.log(`reconciling every ${every / 1000}s; Ctrl-C to stop`);
      for (;;) {
        tick();
        sleep(every);
      }
    }
    console.log(
      "waiting on kim's events (30 minutes at most between reconciles); Ctrl-C to stop",
    );
    const batchFile = join(shared(), "kim", "events.json");
    for (;;) {
      const { kim } = load();
      const r = spawnSync(
        "kim",
        [
          "factory",
          "wait",
          kim.id,
          "--timeout",
          String(WAIT_MS),
          ...(kim.cursor != null ? ["--ack", String(kim.cursor)] : []),
        ],
        {
          cwd: ROOT,
          encoding: "utf8",
          timeout: WAIT_MS + 5 * 60_000,
          maxBuffer: 64 << 20,
        },
      );
      let batch = null;
      try {
        if (r.status === 0) batch = JSON.parse(r.stdout);
      } catch {
        // Not JSON: no batch, and the wait is tried again.
      }
      if (!batch) {
        console.error(
          `(kim factory wait failed at ${new Date().toISOString()}: ${(r.stderr || r.error?.message || "").trim().split("\n")[0]}; again in 60s)`,
        );
        sleep(60_000);
        continue;
      }
      const events = batch.events ?? [];
      if (events.length) {
        console.log(
          `${new Date().toISOString()} ${events.length} event(s): ${[...new Set(events.map((e) => e.type))].join(", ")}`,
        );
        mkdirSync(dirname(batchFile), { recursive: true });
        writeFileSync(batchFile, JSON.stringify(batch));
        step("kim", "events", "--file", batchFile);
        // Not applied (the cursor didn't move): they come again on the next wait, in a minute.
        if (load().kim?.cursor !== batch.cursor) sleep(60_000);
      } else {
        // The backstop: nothing came in 30 minutes. The cursor stays as it was.
        const s = load();
        if (batch.cursor != null && s.kim.cursor == null) {
          s.kim.cursor = batch.cursor;
          save(s);
        }
      }
      tick();
    }
  },

  // The owner's Deploy, from the command line: what kim's Deploy button asks for.
  deploy() {
    const done = deploy(load());
    if (done && !done.ok) process.exitCode = 1;
  },

  merge(f) {
    const s = load();
    const item = s.items[f._[0]];
    if (!item) throw new Error(`no item ${f._[0]}`);
    if (s.line !== "running") throw new Error("the line is stopped");
    if (item.station !== "merge")
      throw new Error(`${item.id} is at ${item.station}, not merge`);
    const pr = JSON.parse(
      gh([
        "pr",
        "view",
        String(item.pr),
        "--json",
        "headRefOid,statusCheckRollup",
      ]),
    );
    if (item.verdict?.sha !== pr.headRefOid)
      throw new Error(
        `the verdict is for ${item.verdict?.sha}, the PR is at ${pr.headRefOid}: verify again`,
      );
    const bad = (pr.statusCheckRollup ?? []).filter(
      (c) =>
        !["SUCCESS", "SKIPPED", "NEUTRAL"].includes(c.conclusion ?? c.state),
    );
    if (bad.length)
      throw new Error(
        `CI is not green on ${pr.headRefOid}: ${bad.map((c) => c.name ?? c.context).join(", ")}`,
      );
    if (f["dry-run"])
      return console.log(`would merge #${item.pr} at ${pr.headRefOid}`);
    // --match-head-commit makes GitHub refuse if anything was pushed since the check above.
    gh([
      "pr",
      "merge",
      String(item.pr),
      "--squash",
      "--auto",
      "--match-head-commit",
      pr.headRefOid,
    ]);
    console.log(`#${item.pr} queued to merge at ${pr.headRefOid}`);
  },

  rework(f) {
    const s = load();
    const item = s.items[f._[0]];
    if (!item) throw new Error(`no item ${f._[0]}`);
    if (!f.by || !f.cause)
      throw new Error("rework needs --by <PR or issue> and --cause <class>");
    s.rework = [
      ...(s.rework ?? []),
      {
        item: item.id,
        pr: item.pr,
        by: Number(String(f.by).replace("#", "")),
        cause: f.cause,
        at: new Date().toISOString(),
      },
    ];
    save(s);
    const seen = (s.actions ?? []).some((a) => a.cause === f.cause);
    console.log(
      `rework on ${item.id} (${f.cause})${seen ? ": a REPEAT, a retro already acted on this cause" : ""}`,
    );
  },

  action(f) {
    const s = load();
    if (!f._[0] || !f.fix)
      throw new Error("action needs a cause and --fix <what changed>");
    s.actions = [
      ...(s.actions ?? []),
      { cause: f._[0], fix: f.fix, at: new Date().toISOString() },
    ];
    save(s);
    console.log(`fix recorded for ${f._[0]}`);
  },

  // The quick retro's verdict on one item: the cause class, and the factory-fix issue it opened.
  retro(f) {
    const s = load();
    const item = s.items[f._[0]];
    if (!item) throw new Error(`no item ${f._[0]}`);
    if (!f.cause)
      throw new Error("retro needs --cause <class> (or --cause none)");
    s.items[item.id] = {
      ...item,
      retro: {
        ...item.retro,
        doneAt: new Date().toISOString(),
        cause: f.cause,
        issue: f.issue ? Number(String(f.issue).replace("#", "")) : undefined,
        detail: f.detail,
      },
    };
    save(s);
    console.log(
      `retro recorded for ${item.id}: ${f.cause}${f.issue ? ` (#${f.issue})` : ""}`,
    );
  },

  measures(f) {
    const m = gatherMeasures(load());
    if (f.json) return console.log(JSON.stringify(m, null, 2));
    console.log(`Last ${m.window} merged items
  escape rate        ${m.escapeRate}  (merged items needing any fix within 30 days)${m.escaped.length ? ` ${m.escaped.join(", ")}` : ""}
  repeat-cause rate  ${m.repeatCauseRate}  (rework whose cause a retro had already fixed)
  first-pass yield   ${m.firstPassYield}  (no bounce, no CI fix, no change asked, no drift stop)
  bounces ${m.bounces} · CI fixes ${m.ciFixes} · drift stops ${m.contractStops}
main: ${m.mainGreen} of the last finished CI runs green
holds ${m.holds.total} (${HOLD_CLASSES.map((c) => `${m.holds.byClass[c] ?? 0} ${c}`).join(" · ")})${Object.entries(
      m.holds.byStation,
    )
      .map(
        ([st, by]) =>
          `\n  ${st.padEnd(12)} ${Object.entries(by)
            .map(([c, n]) => `${n} ${c}`)
            .join(", ")}`,
      )
      .join("")}
returns ${m.returns.total}${Object.entries(m.returns.byStation)
      .map(([st, n]) => `\n  ${st.padEnd(12)} ${n}`)
      .join("")}`);
  },

  rank(f) {
    const s = load();
    s.ranking = f._.map(Number);
    save(s);
    console.log(`ranking: ${s.ranking.join(", ") || "(none)"}`);
  },

  line(f) {
    const s = load();
    s.line =
      f._[0] === "run"
        ? "running"
        : `stopped${f.detail ? `: ${f.detail}` : ""}`;
    s.lineSince = new Date().toISOString();
    save(s);
    console.log(`line ${s.line}`);
  },

  // The factory in Keep it moving. `--init` makes it (one a repo: asking again returns it) and
  // registers its GitHub webhook; `push` sends the state now (every change does this itself);
  // `events --file` applies a batch from `kim factory wait`, as the heartbeat does.
  kim(f) {
    const s = load();
    if (f.init) {
      const repo = P.repo;
      const created = JSON.parse(
        sh("kim", ["factory", "create"], { cwd: ROOT }),
      );
      // The hook's address and secret go to GitHub; neither is printed or kept here.
      sh(
        "kim",
        ["factory", "webhook", created.id, "--register", "--repo", repo],
        { cwd: ROOT },
      );
      s.kim = {
        id: created.id,
        url: created.url,
        repo,
        cursor: s.kim?.cursor ?? null,
      };
      delete s.floor;
      save(s);
      console.log(
        `The factory is at ${s.kim.url} (the state goes there after this)`,
      );
      return console.log(
        `Name it in ${join(ROOT, CONFIG)}: kim: { factory: "${created.id}" }, then factory install`,
      );
    }
    if (!s.kim?.id)
      throw new Error("no factory in kim yet: factory kim --init");
    // --dry-run prints what a push would send, and sends and saves nothing.
    if (f._[0] === "push" && f["dry-run"]) {
      const copy = structuredClone(s);
      syncDecisions(copy);
      return console.log(JSON.stringify(kimSnapshot(copy), null, 2));
    }
    if (f._[0] === "push") {
      pushKim(s);
      return console.log(`pushed to ${s.kim.url}`);
    }
    if (f._[0] === "events") {
      if (!f.file) throw new Error("kim events needs --file <batch.json>");
      return applyEvents(s, JSON.parse(readFileSync(f.file, "utf8")));
    }
    console.log(s.kim.url ?? s.kim.id);
  },

  status(f) {
    const s = load();
    if (f.json)
      return console.log(
        JSON.stringify({ ...s, home: paths.state() }, null, 2),
      );
    // One item: its line, then its history, each event with its summary and detail.
    if (f._[0]) {
      const item = s.items[f._[0]];
      if (!item) throw new Error(`no item ${f._[0]}`);
      console.log(print(item, stagePlan(s).waits[item.id]));
      if (item.waiting) console.log(holdLines(s, item).join("\n"));
      const live = readRecords(shared(), item.id).filter((r) => isLive(r));
      console.log(
        live.length
          ? live.map((r) => `live session: ${sessionLine(r)}`).join("\n")
          : "no live session",
      );
      for (const h of item.history ?? []) {
        console.log(
          `\n${h.at}  ${h.event}${h.station ? ` (${h.station})` : ""}`,
        );
        if (h.summary) console.log(`  ${h.summary}`);
        if (h.detail) console.log(String(h.detail).replace(/^/gm, "    "));
      }
      return;
    }
    console.log(
      `line ${s.line} · ${s.parallel} at a time · browsers ${poolSize("browser", s)} at a time · ranking ${s.ranking.join(", ") || "none"}`,
    );
    const m = machineNow(s);
    console.log(
      `machine: sessions ${m.busy} of ${sessionsCap()} · ${poolStatus(s).map(poolLine).join(" · ")}`,
    );
    refreshNeeds(s);
    const plan = stagePlan(s);
    const items = order(open(s), plan.ranking, plan.pulls);
    // The open issues feed doesn't add yet, as feed or queue last read them.
    const held = (s.issueNeeds ?? []).filter(
      (x) => !s.items[`i${x.issue}`] && plan.waits[`i${x.issue}`],
    );
    if (!items.length && !held.length) console.log("No open items.");
    for (const i of items) {
      console.log(print(i, plan.waits[i.id]));
      if (i.waiting) console.log(holdLines(s, i).join("\n"));
    }
    for (const x of held)
      console.log(
        `${`i${x.issue}`.padEnd(8)} ${plan.waits[`i${x.issue}`].padEnd(11)} ${x.title ?? `issue #${x.issue}`} (open issue, not added yet)`,
      );
    const waiting = deployable(s);
    const last = s.deploy?.last;
    if (waiting.length || deployRunning(s))
      console.log(
        `\n${waiting.length} merged, waiting to deploy${deployRunning(s) ? " (deploying now)" : last && !last.ok ? ` (the last deploy failed at ${last.at}: ${last.log})` : ""}`,
      );
    for (const i of waiting) console.log(print(i));
  },

  // Installs the engine outside every checkout, once for the machine: its scripts in the engine's
  // home, a `factory` command on the PATH and the stand-in claude. Sessions run that command, so
  // an item's workspace needs nothing from the branch it was cut from, and a builder can't edit
  // the guard or the rules it runs under. With a project (--project, or the one the working
  // folder is in), it also records the project in projects.json and writes its launchd agent
  // (unless --no-agent); loading the agent is left to the owner. Run it again after changing the
  // engine.
  install(f) {
    const bin = join(engineHome(), "bin");
    mkdirSync(bin, { recursive: true });
    for (const x of readdirSync(import.meta.dirname).filter(
      (x) =>
        (x.endsWith(".mjs") && !x.endsWith(".test.mjs")) || x === "README.md",
    ))
      if (resolve(import.meta.dirname) !== resolve(bin))
        copyFileSync(join(import.meta.dirname, x), join(bin, x));
    // The roles' digests (rolePrompt), beside the engine.
    if (resolve(import.meta.dirname) !== resolve(bin))
      cpSync(join(import.meta.dirname, "digests"), join(bin, "digests"), {
        recursive: true,
      });
    const command = resolve(
      process.env.FACTORY_COMMAND ?? join(homedir(), ".local/bin/factory"),
    );
    mkdirSync(dirname(command), { recursive: true });
    writeFileSync(
      command,
      `#!/bin/sh\nexec node ${JSON.stringify(join(bin, "factory.mjs"))} "$@"\n`,
      { mode: 0o755 },
    );
    console.log(
      `installed the engine in ${bin}, and the factory command (${command})`,
    );
    if (P) {
      register(P, { commonDir: gitCommonDir(ROOT) });
      console.log(
        `project ${P.name}: rules from ${ROOT}, state in ${P.state}, home ${P.home}`,
      );
      if (!f["no-agent"]) {
        const dir = resolve(
          process.env.FACTORY_LAUNCH_AGENTS ??
            join(homedir(), "Library/LaunchAgents"),
        );
        const plist = join(dir, `${P.launchd.label}.plist`);
        mkdirSync(dir, { recursive: true });
        mkdirSync(dirname(P.launchd.log), { recursive: true });
        // macOS shows "App Background Activity" each time a changed agent is loaded, so an
        // unchanged agent is left alone and restarted in place (kickstart doesn't re-register it).
        const agent = launchAgent(P, { command });
        const same = existsSync(plist) && readFileSync(plist, "utf8") === agent;
        if (!same) writeFileSync(plist, agent);
        console.log(
          same
            ? `its heartbeat's launchd agent ${plist} is unchanged. Restart it on the new engine with:\n  launchctl kickstart -k gui/$(id -u)/${P.launchd.label}`
            : `its heartbeat's launchd agent is ${plist} (logging to ${P.launchd.log}). Load it (again) with:\n  launchctl bootout gui/$(id -u)/${P.launchd.label}; launchctl bootstrap gui/$(id -u) ${JSON.stringify(plist)}`,
        );
      }
    }
    // The stand-in claude (session.mjs), for every installed project's chats: in effect once its
    // folder is ahead of the real claude on the PATH Orca reads (README, "Sessions in kim"). A
    // project's own shim folder, from before the engine served several, gets the same script, so
    // a PATH that names it keeps working.
    const projects = Object.values(readRegistry().projects);
    const script = standIn({
      relay: join(bin, "relay.mjs"),
      states: projects.map((p) => join(p.state, "state.json")),
    });
    const standInDir = join(engineHome(), "shim");
    for (const dir of [
      standInDir,
      ...projects.map((p) => join(p.state, "shim")),
    ]) {
      if (dir !== standInDir && !existsSync(dir)) continue;
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "claude"), script, { mode: 0o755 });
    }
    console.log(
      `the stand-in claude is in ${standInDir}, for ${projects.map((p) => p.name).join(", ") || "no project yet"}: put it first on the PATH (export PATH="${standInDir}:$PATH" last in ~/.zshrc), then restart Orca`,
    );
  },

  // The project's config as the engine reads it (defaults filled in, paths absolute).
  config() {
    console.log(
      JSON.stringify(
        P,
        (_, v) =>
          v instanceof RegExp
            ? String(v)
            : typeof v === "function"
              ? "[function]"
              : v,
        2,
      ),
    );
  },

  automations(f) {
    const bot = process.env.FACTORY_BOT;
    if (!bot) throw new Error("set FACTORY_BOT to the bot's name");
    const repo = P.repo;
    for (const [name, on, prompt] of STANDING(repo)) {
      const args = [
        "automations",
        "create",
        "--bot",
        bot,
        "--name",
        name,
        "--on",
        on,
        "--prompt",
        `${prompt} Read ${coordinator()} first.`,
      ];
      if (f["dry-run"])
        console.log(`orca ${args.map((a) => JSON.stringify(a)).join(" ")}`);
      else {
        sh("orca", args);
        console.log(`created: ${name}`);
      }
    }
  },

  // Writes the sandbox, permission rules and guard hook into a workspace (start does this itself).
  "guard-workspace"(f) {
    guardWorkspace(resolve(f._[0] ?? process.cwd()));
    console.log(`guarded ${resolve(f._[0] ?? process.cwd())}`);
  },

  where(f) {
    const item = itemAt(load(), f._[0] ?? process.cwd());
    console.log(
      JSON.stringify(
        item ? { id: item.id, station: item.station, role: role(item) } : null,
      ),
    );
  },
};

let taken;
try {
  taken = takeProject(process.argv.slice(2));
} catch (err) {
  console.error(`factory: ${err.message}`);
  process.exit(1);
}
const [cmd, ...rest] = taken.argv;
if (!commands[cmd]) {
  const lines = readFileSync(new URL(import.meta.url), "utf8")
    .split("\n")
    .slice(1);
  console.log(
    lines
      .slice(
        0,
        lines.findIndex((l) => !l.startsWith("//")),
      )
      .map((l) => l.slice(3))
      .join("\n"),
  );
  process.exit(cmd ? 1 : 0);
}
// From inside an item's workspace (where `factory` runs outside the sandbox), each role may use only
// the subcommands it needs. Running the scenarios is for the roles that judge, never the builder.
const ROLE_COMMANDS = {
  contract: ["event", "run", "browser", "scenarios", "status", "where"],
  designer: ["event", "status", "where"],
  builder: ["event", "run", "browser", "status", "where"],
  verifier: ["event", "run", "browser", "scenarios", "status", "where"],
  design: ["event", "run", "browser", "scenarios", "status", "where"],
  "ci-fixer": ["event", "run", "browser", "status", "where"],
  idle: ["status", "where"],
};
// The project, before anything else. Only install runs without one (it installs the engine).
try {
  P = await loadProject(projectRoot({ flag: taken.project }));
  ROOT = P.root;
  useProject(P);
} catch (err) {
  if (!(cmd === "install" && err instanceof ConfigError && !taken.project)) {
    console.error(`factory ${cmd}: ${err.message}`);
    process.exit(1);
  }
}
if (!P) {
  commands.install(flags(rest));
  process.exit(0);
}
try {
  const here = load();
  const caller = itemAt(here, process.cwd());
  const inRetro =
    here.retroWorktree &&
    resolve(process.cwd()).startsWith(resolve(here.retroWorktree));
  if (
    inRetro &&
    !["retro", "rework", "status", "measures", "where"].includes(cmd)
  )
    throw new TransitionError(
      "the retro may run only: factory retro, rework, status, measures, where",
    );
  if (caller && !(ROLE_COMMANDS[role(caller)] ?? []).includes(cmd))
    throw new TransitionError(
      `the ${role(caller)} of ${caller.id} may run only: factory ${(ROLE_COMMANDS[role(caller)] ?? []).join(", ")}`,
    );
  const before = JSON.stringify(load());
  commands[cmd](flags(rest));
  const after = load();
  const finished = Object.values(after.items).filter(
    (i) =>
      FINISHED.includes(i.station) && i.worktree && !i.worktree.startsWith("<"),
  );
  if (finished.length && !caller && !inRetro) {
    for (const i of finished) {
      after.items[i.id] = cleanUp(i);
      // Its gates' files went with it (cleanUp), so its gates leave the floor too.
      if (!after.items[i.id].worktree)
        for (const [id, g] of Object.entries(after.gates ?? {}))
          if (g.item === i.id) delete after.gates[id];
    }
    save(after);
  }
  // An item that finished with trouble gets its quick retro, once; so does one held over budget.
  const needRetro = Object.values(after.items).filter(
    (i) =>
      !i.retro &&
      ((FINISHED.includes(i.station) && troubles(i).length) ||
        (i.waiting && i.budgetHolds)),
  );
  if (
    needRetro.length &&
    !caller &&
    !inRetro &&
    !process.env.FACTORY_NO_RETRO
  ) {
    for (const i of needRetro) {
      try {
        after.items[i.id] = launchRetro(after, i);
      } catch (err) {
        console.error(
          `(couldn't launch ${i.id}'s retro: ${err.message.split("\n")[0]})`,
        );
      }
    }
    save(after);
  }
  // Every change goes to kim's floor (best effort).
  if (JSON.stringify(after) !== before) pushKim(after);
} catch (err) {
  console.error(
    err instanceof TransitionError
      ? `refused: ${err.message}`
      : `factory ${cmd}: ${err.message}`,
  );
  process.exit(1);
}
