// Launching sessions: each role's model, effort and events, one session per item and station
// (stopping the rest), resuming a builder, the heartbeat's sweep, and the quick retro.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { modelFor, P, sh } from "./context.mjs";
import { EngineBehind, heldForEngine, sessionBar } from "./engine-fresh.mjs";
import {
  apply,
  FINISHED,
  isOffFeed,
  repairState,
  ROLE_EVENTS,
  role,
  troubles,
  verifierModel,
} from "./machine.mjs";
import { pick } from "./models.mjs";
import { noSessionByDesign } from "./no-session-reasons.mjs";
import {
  digest,
  NOTES,
  readFirst,
  repairPrompt,
  resumePrompt,
  rolePrompt,
} from "./prompts.mjs";
import {
  ancestors,
  isLive,
  lastContext,
  readRecords,
  recordedItems,
  REBUILD_EVENT,
  RESUME_UNDER,
  rebuildPath,
  stopSession,
  transcriptOf,
  writeLaunch,
} from "./sessions.mjs";
import { mergeMain } from "./pr-check.mjs";
import { feedLabel } from "./queue.mjs";
import { appendHistory, peek, shared, update } from "./store.mjs";
import { bringUp, checksBehind, upToMainEvent } from "./up-to-main.mjs";
import { startVerifyRun } from "./verify.mjs";
import {
  checkpoint,
  coordinatorMemory,
  COORDINATOR_MEMORY,
  coordinatorWorkspace,
  guardWorkspace,
  retroWorkspace,
} from "./workspace.mjs";

// The retro's prompt: the item, its record and troubles, and the role's "After an item". At the
// Retro station (`station`), the item waits on the retro's record: it says so.
function retroPrompt(item, record, { station = false, worktree } = {}) {
  const file = join(P.docs.roles, "retro.md");
  return [
    `You are the retro for factory item ${item.id}: ${item.title}. Do the quick retro ("After an item") in your role below.`,
    station
      ? `The item is at the Retro station: it is merged, and it isn't done until you record its retro. Its troubles: ${record.troubles.join("; ")}.`
      : "",
    `${readFirst()} \`factory\` is a command on your PATH; run it as a plain command.`,
    `Its workspace ${worktree === item.worktree ? "is" : "was"} ${item.worktree ?? item.workspaceWas}; its sessions' transcripts are under $CLAUDE_CONFIG_DIR/projects/ (or ~/.claude/projects/), in the folder named from that path with every / and . turned into -.`,
    `When you finish, run \`factory retro ${item.id} --cause <class> [--issue <n> --fix "<the fix in words>" --action issue]\` and stop.`,
    "",
    "The item's record:",
    "```json",
    JSON.stringify(record, null, 2),
    "```",
    "",
    digest("retro"),
    "",
    existsSync(file) ? readFileSync(file, "utf8") : "",
  ]
    .filter((l, k) => k !== 1 || l)
    .join("\n");
}

const launchRecord = (extra = {}) => ({
  role: "retro",
  at: new Date().toISOString(),
  skills: P.sessions?.skills ?? null,
  codeMode: P.sessions?.codeMode === true,
  tools: P.sessions?.tools?.retro ?? null,
  ...extra,
});

const orcaLaunch = (worktree, prompt) =>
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

// The retro of an item held over its budget, while it waits (README.md, "Budget"): in the
// standing retro workspace, its session the workspace's own ("retro"), not the item's.
export function launchRetro(s, item) {
  const worktree = retroWorkspace(s);
  s.retroWorktree = worktree;
  guardWorkspace(worktree, { role: "retro", id: "retro" });
  const record = { ...item, troubles: troubles(item) };
  writeLaunch(shared(), "retro", launchRecord());
  orcaLaunch(worktree, retroPrompt(item, record, { worktree }));
  console.log(
    `launched the retro for ${item.id}: ${record.troubles.join("; ")}`,
  );
  return {
    ...item,
    retro: { launchedAt: new Date().toISOString(), troubles: record.troubles },
  };
}

// The Retro station's session (README.md, "Retros"): an item merged with trouble waits at retro
// until its retro is recorded. It runs in the standing retro workspace on main (the item's own is
// on its merged branch, and goes at clean-up), but its session record is the item's (role retro,
// station retro: session.mjs reads the item from this launch), so the heartbeat's no-session
// check and kim see it. The launch is noted on the item (`retro.launchedAt`, `retro.troubles`),
// in the state file and on `item`.
function launchRetroStation(item, { dryRun } = {}) {
  const record = { ...item, troubles: troubles(item) };
  const model = modelFor("retro");
  if (dryRun) return { role: "retro", model, args: [], resume: null };
  const worktree = retroWorkspace(peek());
  update((d) => {
    d.retroWorktree = worktree;
  });
  // The standing workspace has no item: its session reads which one from this launch.
  writeLaunch(shared(), "retro", launchRecord({ item: item.id }));
  guardWorkspace(worktree, { role: "retro", id: "retro" });
  const stopped = stopItemSessions(item.id, {
    why: `${item.id} launches its retro`,
  });
  writeLaunch(shared(), item.id, launchRecord({ station: "retro" }));
  orcaLaunch(worktree, retroPrompt(item, record, { station: true, worktree }));
  const retro = {
    ...item.retro,
    launchedAt: new Date().toISOString(),
    troubles: record.troubles,
  };
  item.retro = retro;
  update((d) => {
    if (d.items?.[item.id]) d.items[item.id] = { ...d.items[item.id], retro };
  });
  console.log(
    `launched the retro for ${item.id}: ${record.troubles.join("; ")}`,
  );
  return { role: "retro", model, resume: null, stopped: stopped.length };
}

// The repair session of a factory hold (README.md, "Holds"), launched by the heartbeat's
// reconcile (cmd-heartbeat.mjs, repairHolds) in the item's own workspace, as a station's session
// is: the item's live sessions stop, the guard is written for the role `repair`, and the launch
// is recorded (role repair, the item's station) so the relay records the session as the
// repair's. The launch goes in the item's history (`repair`, with its try), in the state file and
// on the item returned.
export function launchRepair(item) {
  if (!item.worktree) throw new Error(`${item.id} has no workspace`);
  const r = repairState(item);
  if (r.open) throw new Error(`${item.id}'s repair is already open`);
  const tries = r.failed.length + 1;
  const model = modelFor("repair");
  const prompt = repairPrompt(item, { failed: r.failed, tries });
  stopItemSessions(item.id, { why: `${item.id} launches its repair` });
  guardWorkspace(item.worktree, { role: "repair", id: item.id });
  writeLaunch(shared(), item.id, {
    role: "repair",
    station: item.station,
    at: new Date().toISOString(),
    resume: null,
    skills: P.sessions?.skills ?? null,
    codeMode: P.sessions?.codeMode === true,
    tools: P.sessions?.tools?.repair ?? null,
  });
  // The repair is open before its session starts: the session's stand-in (session.mjs) reads its
  // role from the item, so it starts as the repair's.
  const next = update((d) => {
    const now = d.items?.[item.id];
    if (!now) return null;
    d.items[item.id] = apply(now, { type: "repair" });
    return d.items[item.id];
  });
  try {
    sh("orca", [
      "agent",
      "launch",
      "--agent",
      "claude",
      "--worktree",
      `path:${item.worktree}`,
      "--model",
      model,
      ...effortArgs("repair"),
      "--prompt",
      prompt,
      "--json",
    ]);
  } catch (err) {
    // A launch that fails is a failed repair, with its error, so it can't loop.
    const why = `the repair session couldn't launch: ${String(err.message).split("\n")[0]}`;
    update((d) => {
      const now = d.items?.[item.id];
      if (!now || !repairState(now).open) return;
      d.items[item.id] = apply(now, {
        type: "repair-failed",
        detail: why,
        by: "engine",
      });
      return d.items[item.id];
    });
    throw err;
  }
  console.log(
    `${item.id}: launched its repair (try ${next?.history.findLast((h) => h.event === "repair")?.try ?? r.count + 1}) on ${model}`,
  );
  return { role: "repair", model, item: next };
}

// The coordinator behind kim's chat (README, "The chat and the coordinator"), woken by the
// owner's messages or the engine's wakes that kim could hand to no session of it (the hub's
// `chat.message`): `entries` are those, `recent` the chat before them. Nothing is launched while
// one runs (kim gives it the messages itself). Its last session is resumed while its context is
// small (under RESUME_UNDER tokens), however long ago it spoke, so it keeps the conversation;
// past that, or with no transcript, a fresh session starts from its role, its memory file and
// the recent chat. Returns how it went: "running", "resumed" or "fresh".
export function launchCoordinator(s, { entries = [], recent = [] } = {}) {
  const records = readRecords(shared(), "coordinator");
  if (records.some((r) => isLive(r))) return "running";
  const worktree = coordinatorWorkspace(s);
  s.coordinatorWorktree = worktree;
  guardWorkspace(worktree, { role: "coordinator", id: "coordinator" });
  const memory = coordinatorMemory(worktree);
  const prev = records.filter((r) => r.sessionId).at(-1);
  let context = null;
  try {
    context = prev ? lastContext(transcriptOf(prev)) : null;
  } catch {
    // No transcript: start fresh.
  }
  const resume =
    context && context.tokens < RESUME_UNDER ? prev.sessionId : null;
  const line = (e) =>
    `- ${e.from ?? "owner"}${e.type === "wake" ? " (wake)" : ""}${e.item ? ` [${e.item}]` : ""}${e.at ? ` ${e.at}` : ""}: ${e.text}`;
  const news = entries.length
    ? ["New in the chat:", ...entries.map(line)]
    : ["Nothing new in the chat: check the line (factory status)."];
  const file = join(P.docs.roles, "coordinator.md");
  const prompt = resume
    ? news.join("\n")
    : [
        "You are the factory's coordinator, behind the owner's chat in kim. Your role is below; what you say at the end of each turn is your reply in the chat.",
        `${readFirst()} \`factory\` is a command on your PATH; run it as a plain command.`,
        `Your memory file is ${COORDINATOR_MEMORY} in this workspace: it is how a fresh session of you picks up, so keep it short and current (what the owner wants, what you are working out with them, what you promised). It never goes in a commit.`,
        "",
        "Your memory file now:",
        memory.trim() || "(empty)",
        "",
        ...(recent.length
          ? [
              "The chat's recent history, oldest first:",
              ...recent.map(line),
              "",
            ]
          : []),
        ...news,
        "",
        digest("coordinator"),
        "",
        existsSync(file) ? readFileSync(file, "utf8") : "",
      ].join("\n");
  writeLaunch(shared(), "coordinator", {
    role: "coordinator",
    at: new Date().toISOString(),
    resume,
    skills: P.sessions?.skills ?? null,
    codeMode: P.sessions?.codeMode === true,
    tools: P.sessions?.tools?.coordinator ?? null,
  });
  sh("orca", [
    "agent",
    "launch",
    "--agent",
    "claude",
    "--worktree",
    `path:${worktree}`,
    "--model",
    modelFor("coordinator"),
    ...effortArgs("coordinator"),
    "--prompt",
    prompt,
    "--json",
  ]);
  const how = resume ? "resumed" : "fresh";
  console.log(
    `launched the coordinator (${how === "resumed" ? `resuming ${resume}` : "fresh, from its memory and the recent chat"})`,
  );
  return how;
}

// Each role's events (machine.mjs, where a refusal names them too).
export { ROLE_EVENTS };

// A role's model: the project's (its config's `models.roles`), by the item's work when the
// contract has tagged it (`models.byWork`, `models.bySize`; models.mjs). The builder's is the
// item's own, set from the table at contract-ok unless the item named one (--builder). The
// verifier's is the table's, the config's, or else the other model from the builder's. The
// verifier's judge and re-verify sessions have their own (`judge`, `reverify`).
export const ROLE_MODEL = (item, r, mode = null) =>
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

// The roles whose sessions write the item's code: what one leaves uncommitted when it is stopped
// is committed as a checkpoint (issue #267). A reviewer's or verifier's stray edits are not.
const WRITERS = new Set(["builder", "ci-fixer"]);

// Waits (at most `ms`) for a stopped session's processes to exit, so its last writes are on disk.
function waitGone(rec, ms = 5000) {
  const until = Date.now() + ms;
  const gone = (pid) => {
    try {
      process.kill(pid, 0);
      return false;
    } catch (err) {
      return err.code !== "EPERM";
    }
  };
  const pids = [rec.pid, rec.child].filter(Boolean);
  while (Date.now() < until && !pids.every(gone))
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
}

// A stopped writer's uncommitted work, committed to the item's branch, with a history line; a
// commit that fails is said in the history too, so the next station's refusal has its cause.
export function checkpointStopped(id, rec, why) {
  if (!WRITERS.has(rec.role)) return null;
  const worktree = peek().items?.[id]?.worktree;
  if (!worktree) return null;
  waitGone(rec);
  const done = checkpoint(worktree, {
    role: rec.role,
    station: rec.station,
    why,
  });
  if (!done) return null;
  const summary = done.error
    ? `couldn't commit the stopped ${rec.role}'s work: ${done.error}`
    : `checkpoint ${done.sha.slice(0, 7)}: the stopped ${rec.role}'s uncommitted work, committed`;
  appendHistory(id, {
    at: new Date().toISOString(),
    event: "checkpoint",
    station: rec.station,
    summary,
    ...(done.sha ? { sha: done.sha } : {}),
  });
  console.log(`${id}: ${summary}`);
  return done;
}

// One session per item and station (issue #93): every live session of the item (any role) is
// stopped before the next starts, and a writer's uncommitted work is committed first (#267). One
// that is this process's own ancestor (it sent the event that launches the next) is stopped a
// little later, so its command can finish.
export function stopItemSessions(id, { why = "a new session starts" } = {}) {
  const live = readRecords(shared(), id).filter((r) => isLive(r));
  const mine = live.length ? ancestors() : new Set();
  const stopped = [];
  for (const rec of live) {
    const how = stopSession(rec, { later: mine.has(rec.pid) });
    stopped.push({ ...rec, how });
    console.log(
      `stopped ${id}'s ${rec.role} session (pid ${rec.pid})${how === "later" ? " in 90s, once its command finishes" : ""}: ${why}`,
    );
    if (how === "now") checkpointStopped(id, rec, why);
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
  const path = rebuildPath(item, context, {
    trial: P.sessions?.resumeTrial !== false,
  });
  return { record: prev, context, resume: path.resume, path };
}

// A launch that doesn't happen, while the move that asked for it stands (issue #193): the
// item's issue was taken off the feed (held by off-feed), or its labels couldn't be read (the
// next reconcile launches it). Callers that let an EngineBehind pass let this pass too.
export class NotLaunched extends EngineBehind {}

// An issue item's label, read before its session starts (issue #193). Taken off the feed: the
// item is held by `off-feed` (in the state file now, and on `item`, so the caller's own later save
// keeps it), its live sessions are stopped, and nothing is launched. A read that fails records
// nothing and launches nothing; the next reconcile launches the station's session.
function checkFeed(item) {
  if (item.source?.issue === undefined) return;
  const { onFeed, error } = feedLabel(item.source.issue);
  if (error) {
    heldForEngine(item.id);
    throw new NotLaunched(
      `${item.id}'s session isn't launched: issue #${item.source.issue}'s labels couldn't be read on GitHub (${error}); the next reconcile launches it`,
    );
  }
  if (onFeed) return;
  const held = update((d) => {
    const now = d.items?.[item.id];
    if (!now || FINISHED.includes(now.station) || isOffFeed(now)) return now;
    d.items[item.id] = apply(now, {
      type: "off-feed",
      detail: `issue #${item.source.issue} has no factory label`,
    });
    return d.items[item.id];
  });
  if (held && isOffFeed(held)) {
    const entry = held.history.at(-1);
    item.waiting = held.waiting;
    if (
      !(item.history ?? []).some(
        (h) => h.at === entry.at && h.event === entry.event,
      )
    )
      item.history = [...(item.history ?? []), entry];
  }
  stopItemSessions(item.id, { why: `${item.id} is taken off the feed` });
  throw new NotLaunched(
    `${item.id} is taken off the feed (issue #${item.source.issue} has no factory label): it is held, and nothing is launched until the label is back`,
  );
}

// The design check judges the branch by the screen checks (`screens.checks.files`): when main's
// differ from the branch's, the branch is brought up to main before the session starts (issue
// #269), so a fix to the checks on main reaches it. The merge is recorded (`up-to-main`); a
// conflict holds the item (`up-to-main-conflict`, in the state file now and on `item`, so the
// caller's own later save keeps it) and nothing is launched.
function designUpToMain(item) {
  if (!checksBehind(item)) return;
  const up = bringUp(item);
  const event = upToMainEvent(item, up, "for its design check");
  if (!event) return;
  const done = update((d) => {
    const now = d.items?.[item.id];
    if (!now) return null;
    d.items[item.id] = apply(now, event);
    return d.items[item.id];
  });
  const recorded = done ?? apply(item, event);
  item.waiting = recorded.waiting;
  const entry = recorded.history.at(-1);
  if (
    !(item.history ?? []).some(
      (h) => h.at === entry.at && h.event === entry.event,
    )
  )
    item.history = [...(item.history ?? []), entry];
  if (!up.conflict) return;
  throw new NotLaunched(
    `${item.id}'s design check isn't launched: ${event.reason}; it is held for the coordinator`,
  );
}

// The station's session. At verify the engine runs the scenarios first (verify-run, in the
// background), and that run launches the verifier in the mode its result calls for; `mode` is
// that launch. A dry run shows the session's launch (the review, unless `mode` says otherwise).
export function launch(item, { dryRun, mode = null } = {}) {
  const r = role(item);
  if (!r || r === "idle")
    throw new Error(`${item.id} at ${item.station} has no session to launch`);
  // A repair's session is the heartbeat's to launch (launchRepair), never a station's.
  if (r === "repair")
    throw new Error(
      `${item.id} has a repair open: no station session launches`,
    );
  // The retro's issue was closed at the merge, so its label isn't read; its workspace may be the
  // standing retro one.
  if (r === "retro") {
    const bar = dryRun ? null : sessionBar();
    if (bar) {
      heldForEngine(item.id);
      noSessionByDesign("engine-behind");
      throw new EngineBehind(`${item.id} ${bar}`);
    }
    return launchRetroStation(item, { dryRun });
  }
  if (!item.worktree)
    throw new Error(`${item.id} has no workspace yet: run start`);
  if (mode && !["review", "judge", "reverify"].includes(mode))
    throw new Error(`--mode is review, judge or reverify, not ${mode}`);
  // A verifier's launch for an item that has left verify (the scenario run ended after it moved
  // on) is refused before any session starts, naming where the item is (#302).
  if (mode && r !== "verifier")
    throw new NotLaunched(
      `${item.id} is at ${item.station}, not verify: its verifier (${mode}) isn't launched`,
    );
  // No session on an engine main has moved past (issue #98): the reconcile that installs it
  // launches it then.
  const bar = dryRun ? null : sessionBar();
  if (bar) {
    heldForEngine(item.id);
    noSessionByDesign("engine-behind");
    throw new EngineBehind(`${item.id} ${bar}`);
  }
  if (!dryRun) checkFeed(item);
  // Its scenario run comes first; any session still live for the item stops now, not when the
  // run's verifier starts.
  if (r === "verifier" && !mode && !dryRun) {
    stopItemSessions(item.id, { why: `${item.id} is at verify` });
    noSessionByDesign("verify-run");
    return startVerifyRun(item);
  }
  if (r === "verifier") mode ??= "review";
  const model = P.models.ids[ROLE_MODEL(item, r, mode)];
  const prev = r === "builder" ? lastBuilder(item) : null;
  const resume = prev?.resume ? prev.record.sessionId : null;
  // The build starts from the main branch as it is now (i75): main is merged in, or, on a
  // conflict, the merge is aborted and the prompt names the files for the builder to resolve.
  const upToMain =
    r === "builder" && !dryRun
      ? mergeMain({ cwd: item.worktree, main: P.mainBranch })
      : null;
  const conflicts = upToMain?.conflicts ?? [];
  if (r === "design" && !dryRun) designUpToMain(item);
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
    resume
      ? resumePrompt(item, r, { conflicts })
      : rolePrompt(item, r, mode, { conflicts }),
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
    tools: P.sessions?.tools?.[r] ?? null,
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
  if (prev) {
    // The rebuild's path, in the item's history (the resume trial's facts, for the measures).
    const k = prev.context ? Math.round(prev.context.tokens / 1000) : null;
    const entry = {
      at: new Date().toISOString(),
      event: REBUILD_EVENT,
      station: item.station,
      summary: resume
        ? `builder resumes its last session (${resume}${k === null ? "" : `, ${k}k context`})`
        : `rebuild starts fresh: ${prev.path.why}`,
      resumed: !!resume,
      resume,
      trial: prev.path.trial,
    };
    item.history = [...(item.history ?? []), entry];
    appendHistory(item.id, entry);
  }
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
export function sweepSessions(s) {
  for (const id of recordedItems(shared())) {
    if (id === "retro" || id === "coordinator") continue;
    const item = s.items[id];
    const live = readRecords(shared(), id).filter((r) => isLive(r));
    if (!live.length) continue;
    const current =
      item && !FINISHED.includes(item.station) ? role(item) : null;
    const keep = live.filter((r) => r.role === current).at(-1);
    for (const rec of live) {
      if (rec === keep) continue;
      stopSession(rec);
      const why = !item
        ? "no such item"
        : rec.role === current
          ? "a newer one runs"
          : `the item is at ${item.station}`;
      console.log(
        `stopped ${id}'s ${rec.role} session (pid ${rec.pid}): ${why}`,
      );
      if (item && rec.role !== current) checkpointStopped(id, rec, why);
    }
  }
}
