// kim's floor (README, "Where the owner sees it"): the snapshot pushed after every change, the
// measures it shows, the owner's gates (walkthroughs, mockups, decisions) opened and decided, and
// the batches of kim's events the heartbeat applies.

import { factoriesOf, parallelOf, stationsOf } from "./factories.mjs";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { watchCi } from "./bot.mjs";
import { applyProposal, chatMessages, fileDraft } from "./chat-events.mjs";
import { gh, P, sh } from "./context.mjs";
import { applyFix, listChanges, setParallel } from "./changes.mjs";
import { deploy } from "./deploy.mjs";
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
import {
  gateFiles,
  ownerEvent,
  parallelFactory,
  parallelTo,
  toSnapshot,
} from "./kim.mjs";
import { launchMoved, machineNow, open, print } from "./line.mjs";
import { apply, decisionOptions, TransitionError } from "./machine.mjs";
import {
  measures,
  rebuildTotals,
  reworkLinks,
  tokenTotals,
} from "./measures.mjs";
import { MAIN_CHECKOUT, stagePlan } from "./queue.mjs";
import { PLAN_FACTOR } from "./project.mjs";
import { firstContext, readRecords, transcriptOf } from "./sessions.mjs";
import { poolStatus } from "./slots.mjs";
import { save, sessionsCap, shared } from "./store.mjs";
import { readTimes, sessionsFor } from "./times.mjs";
import { fileKinds, planCost, transcriptRoots } from "./tokens.mjs";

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
export function pushKim(s) {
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
export function kimSnapshot(s) {
  const snapshot = toSnapshot(s, {
    plan: stagePlan(s),
    measures: floorMeasures(s),
    repo: s.kim.repo ?? P.repo,
    mainBranch: P.mainBranch,
    // The stages' specs are read from the engine's checkout of main (queue.mjs, stagesFromMain).
    root: MAIN_CHECKOUT(),
    changes: listChanges(P.name),
    factories: factoriesOf(P),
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
export function openWalkthroughGate(s, item) {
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
export const mockupDir = (item, round) =>
  join(item.worktree, ".factory", "mockup", `round-${round}`);

export const mockupRoundOf = (item) =>
  item.history.filter((h) => h.event === "mockup-ready").length + 1;

export function openMockupGate(s, item, round) {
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
export function syncDecisions(s) {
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
      stations: stationsOf(P, item),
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

// The measures (measures.mjs), with what they need from GitHub.
export function gatherMeasures(s) {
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
  const items = Object.values(s.items);
  // Each item's time spans and session records, from the state folder (times.mjs).
  const times = {};
  const sessions = {};
  for (const i of items) {
    times[i.id] = readTimes(shared(), i.id);
    sessions[i.id] = sessionsFor(shared(), i.id, readRecords(shared(), i.id));
  }
  const tokens = sessionTokens(s);
  return {
    ...measures({
      items,
      rework: s.rework,
      actions: s.actions,
      reworkPrs: reworkLinks(prs),
      mainRuns,
      times,
      sessions,
      now: Date.now(),
    }),
    tokens,
    firstTurn: firstTurns(s),
    rebuilds: rebuildTotals({ items, sessions: tokens.sessions }),
  };
}

// Each role's mean first-turn context (issue #166): what its sessions start with, over its last
// FIRST_TURN_WINDOW sessions by start, from every item's records (merged ones too) and the
// retro's. A session without a transcript is left out; a role with none readable has no entry.
export const FIRST_TURN_WINDOW = 20;
export function firstTurns(s, { roots = transcriptRoots() } = {}) {
  const seen = new Set();
  const byRole = {};
  for (const id of [...Object.keys(s.items ?? {}), "retro"])
    for (const record of readRecords(shared(), id)) {
      const file = transcriptOf(record, { roots });
      if (!file || seen.has(file) || !record.role) continue;
      seen.add(file);
      const tokens = firstContext(file);
      if (tokens == null) continue;
      (byRole[record.role] ??= []).push({ at: record.startedAt ?? "", tokens });
    }
  const out = {};
  for (const [r, list] of Object.entries(byRole)) {
    const last = list
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
      .slice(-FIRST_TURN_WINDOW);
    out[r] = {
      sessions: last.length,
      mean: last.reduce((t, x) => t + x.tokens, 0) / last.length,
    };
  }
  return out;
}

// Every recorded session's tokens (sessions/<item>/*.json, merged items too), by kind, item,
// model, role and rework, at the plan's rates (README.md, "Measures"). A transcript is counted
// once, for its first record, and a message once per item: a resumed session adds only what the
// item's earlier sessions don't have. A file is read again only when it changes (tokens.mjs).
export function sessionTokens(s, { roots = transcriptRoots() } = {}) {
  const seen = new Set();
  const sessions = [];
  for (const id of Object.keys(s.items ?? {})) {
    const messages = new Set(); // the item's message ids counted so far
    // A finished item's records are kept beside its times when it is cleaned up (times.mjs).
    // They come in start order, so a copied message counts under the session that had it first.
    for (const record of sessionsFor(shared(), id, readRecords(shared(), id))) {
      const file = transcriptOf(record, { roots });
      if (!file || seen.has(file)) continue;
      seen.add(file);
      sessions.push({
        record: { ...record, item: record.item ?? id },
        kinds: fileKinds(file, messages),
      });
    }
  }
  return tokenTotals({
    items: Object.values(s.items ?? {}),
    sessions,
    cost: (kinds, model) =>
      planCost(kinds, model, P.plan?.factor ?? PLAN_FACTOR),
  });
}

// A batch of kim's events (`kim factory wait`): the owner's decisions on gates, their ranking and
// line, and GitHub's (which need only the reconcile the heartbeat runs after the batch). Each event
// on its own, so one that fails is logged and the rest still apply; then the cursor, so the next
// wait acknowledges the batch.
export function applyEvents(s, batch) {
  const before = Object.fromEntries(open(s).map((i) => [i.id, i]));
  const again = new Set();
  let github = 0;
  // The owner's Deploy (or Retry): one deploy a batch, however often it was pressed.
  let deployAsked = null;
  // The owner's number at a time: only the batch's latest for each factory is applied, as
  // `factory parallel <n> [<factory>]`. One for a factory the project doesn't define is ignored.
  const parallelAsked = new Map();
  // The chat's messages for the coordinator: one launch (or resume) for the batch, after it.
  const chat = [];
  for (const e of batch.events ?? []) {
    try {
      if (e.type === "deploy.requested") deployAsked ??= e;
      else if (e.type === "chat.message") chat.push(e);
      // The owner's confirms in kim's chat (chat-events.mjs): the engine files, applies and logs.
      else if (e.type === "draft.confirmed") fileDraft(s, e.payload);
      else if (e.type === "proposal.confirmed") applyProposal(s, e.payload);
      else if (e.type === "parallel.changed") {
        const id = parallelFactory(e.payload);
        if (parallelTo(e.payload?.to) === null)
          console.log(
            `(parallel ${JSON.stringify(e.payload?.to ?? null)} from kim ignored: not a whole number, 1 or more)`,
          );
        else if (!factoriesOf(P).some((x) => x.id === id))
          console.log(
            `(parallel for factory ${id} from kim ignored: the project has no such factory)`,
          );
        else parallelAsked.set(id, e);
      }
      // The owner's apply of a retro's fix: a slots action sets the pool and logs the change, once.
      else if (e.type === "fix.requested")
        console.log(applyFix(s, String(e.payload?.item ?? "")));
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
  for (const [id, asked] of parallelAsked) {
    const to = asked.payload.to;
    const factory = factoriesOf(P).find((x) => x.id === id);
    setParallel(s, to, {
      project: P.name,
      by: "owner",
      factory: id,
      from: parallelOf(s, factory),
    });
    console.log(
      `parallel ${to}${id === "main" ? "" : ` in ${id}`}, set in kim`,
    );
  }
  if (github) console.log(`${github} GitHub event(s): reconciling`);
  if (chat.length)
    try {
      chatMessages(s, chat);
    } catch (err) {
      console.error(
        `(couldn't launch the coordinator for the chat: ${err.message.split("\n")[0]})`,
      );
    }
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
