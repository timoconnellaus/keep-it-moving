// The heartbeat's commands: reconcile, watch, deploy, merge, and kim (the floor's link, push and
// events).

import { stationsOf } from "./factories.mjs";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gh, P, ROOT, sh } from "./context.mjs";
import { deploy } from "./deploy.mjs";
import {
  checkEngine,
  EngineBehind,
  engineCheck,
  engineLine,
  retestEngine,
  sessionBar,
  takeHeld,
} from "./engine-fresh.mjs";
import { wakeForBeat } from "./chat-events.mjs";
import { closeGate } from "./gates.mjs";
import { applyEvents, kimSnapshot, pushKim, syncDecisions } from "./floor.mjs";
import {
  launch,
  launchRepair,
  stopItemSessions,
  sweepSessions,
} from "./launch.mjs";
import {
  budgetHold,
  launchMoved,
  noRoom,
  open,
  print,
  waitForRoom,
} from "./line.mjs";
import {
  apply,
  closeComment,
  isOffFeed,
  repairState,
  role,
} from "./machine.mjs";
import { readMain, runQueue, wakeMainRed } from "./merge-queue.mjs";
import { bringUp, upToMainEvent } from "./up-to-main.mjs";
import {
  dropIfClosed,
  feedLabel,
  specWaits,
  stagesFromMain,
} from "./queue.mjs";
import { CONFIG } from "./project.mjs";
import { load, peek, save, shared, update } from "./store.mjs";
import { isLive, readRecords } from "./sessions.mjs";
import { NO_SESSION_BY_DESIGN } from "./no-session-reasons.mjs";
import { factoryIssue } from "./bot.mjs";
import {
  checkState,
  doctorEntry,
  readGithub,
  SAFE,
  showFinding,
} from "./doctor.mjs";
import { launchRetro } from "./launch.mjs";

// The repairs of factory holds (README.md, "Holds"), at each reconcile after the engine's own
// repairs (`skip`: the items those resolved). An open repair whose session is no longer live,
// launched more than REPAIR_GRACE ago, and not reported, has failed ("the repair session ended
// without a report"). Then each open item held as a factory problem, with no open repair: after
// two failed repairs on its hold, the engine escalates it to the owner (class product) with every
// report; otherwise a repair launches (launch.mjs, launchRepair), outside the lock. Holds of class
// product or spec are never touched, nor an escalated one.
export const REPAIR_GRACE = 10 * 60_000;
export const REPAIR_TRIES = 2;
export const NO_REPORT = "the repair session ended without a report";
export function repairHolds(
  skip = new Set(),
  { relaunch = launchRepair } = {},
) {
  const factoryHeld = (i) =>
    i.waiting?.class === "factory" && !skip.has(i.id) && !!i.worktree;
  for (const item of open(peek()).filter(factoryHeld)) {
    const { open: was } = repairState(item);
    if (!was) continue;
    if (Date.now() - Date.parse(was.at) <= REPAIR_GRACE) continue;
    const live = readRecords(shared(), item.id).some(
      (rec) => rec.role === "repair" && isLive(rec),
    );
    if (live) continue;
    update((d) => {
      const now = d.items?.[item.id];
      if (now && repairState(now).open?.at === was.at)
        d.items[item.id] = apply(now, {
          type: "repair-failed",
          detail: NO_REPORT,
          by: "engine",
        });
    });
    console.log(`${item.id}: its repair (try ${was.try}) ${NO_REPORT}`);
  }
  for (const item of open(peek()).filter(factoryHeld)) {
    const r = repairState(item);
    if (r.open || r.escalated) continue;
    if (r.failed.length >= REPAIR_TRIES) {
      const detail = [
        `The factory couldn't repair this hold: ${r.failed.length} repairs failed. What should happen next?`,
        ...r.failed.map((x, k) => `Repair ${k + 1}: ${x}`),
      ].join("\n\n");
      const next = update((d) => {
        const now = d.items?.[item.id];
        if (!now || now.waiting?.class !== "factory") return null;
        d.items[item.id] = apply(now, {
          type: "escalate",
          detail,
          by: "engine",
        });
        return d.items[item.id];
      });
      if (next) console.log(print(next));
      continue;
    }
    if (sessionBar()) continue;
    try {
      relaunch(item);
    } catch (err) {
      console.error(
        `(couldn't launch ${item.id}'s repair: ${String(err.message).split("\n")[0]})`,
      );
    }
  }
}

// An open item at a station whose role has a session, not held, with no live session of that
// role, has lost its session (i185: a session stopped, or was never started, and nothing said so):
// the first beat that finds it so notes it on the item (`noSession`), and the next beat that still
// does launches the station's session again (issue #127), with a history line. A relaunch whose
// session is lost again is tried again after 10, then 20, then 40 minutes; after the third, or
// when a launch throws, the item is held as a factory problem, "no session at <station>", filing
// the fix issue (best effort). A live session in between clears the note and its count, as does
// a move or a hold. An item for which a by-design reason holds (NO_SESSION_BY_DESIGN in
// no-session-reasons.mjs: the engine behind main's, verify's scenario run alive, a red main) is
// neither noted nor held, and an earlier note clears. `skip` names items this beat moved or
// launched. At retro (README.md, "Retros") nothing is relaunched: the beat after the note holds
// the item for the coordinator (a spec hold), "retro not recorded", and it never moves to done
// by itself.
// The state is changed under the lock, on the item as it is in the file.
export const RELAUNCH_WAITS = [10, 20, 40];
export function holdSessionless(skip = new Set(), { relaunch = launch } = {}) {
  const state = peek();
  // Where `ps` can't run (a sandbox), a session whose process is there counts as live, rather
  // than every item being held for a session it can't see.
  let ps;
  const running = (rec) => {
    if (isLive(rec)) return true;
    ps ??= !spawnSync("ps", ["-p", String(process.pid)]).error;
    if (ps || !rec.pid) return false;
    try {
      process.kill(rec.pid, 0);
      return true;
    } catch (err) {
      return err.code === "EPERM";
    }
  };
  const now = new Date().toISOString();
  const lost = (item) => {
    const r = role(item);
    if (!r || r === "idle" || item.waiting || skip.has(item.id)) return false;
    // Its by-design reasons for no session are the table's, and only the table's (issue #251).
    if (NO_SESSION_BY_DESIGN.some((e) => e.applies(item, state))) return false;
    return !readRecords(shared(), item.id).some(
      (rec) => rec.role === r && running(rec),
    );
  };
  const due = (item) => item.noSession?.station === item.station && lost(item);
  const tries = (item) => item.noSession?.tries ?? 0;
  const spent = (item) => tries(item) >= RELAUNCH_WAITS.length;
  // A relaunch waits its turn: 10 minutes after the first, 20 after the second, 40 after the third.
  const ready = (item) =>
    tries(item) === 0 ||
    Date.now() - Date.parse(item.noSession.lastTry) >=
      RELAUNCH_WAITS[tries(item) - 1] * 60_000;
  const summary = (item, error) =>
    error
      ? `no session at ${item.station}: relaunching it failed (${error})`
      : `no session at ${item.station}: the factory has no session working on it, so it would wait forever`;
  // The relaunches, outside the lock (a launch takes the lock itself): what each one did.
  const relaunched = {};
  const relaunches = (i) => i.station !== "retro";
  for (const item of open(peek()).filter(
    (i) => relaunches(i) && due(i) && !spent(i) && ready(i),
  )) {
    const held = budgetHold(peek(), item);
    if (held) {
      relaunched[item.id] = { held };
      continue;
    }
    try {
      const l = relaunch(item);
      relaunched[item.id] = { ok: true };
      console.log(
        `${item.id}: relaunched its ${l?.role ?? role(item)}: nothing was running at ${item.station}`,
      );
    } catch (err) {
      // A launch the engine or the feed refused by design waits for the beat that allows it.
      if (err instanceof EngineBehind) continue;
      relaunched[item.id] = { error: String(err.message).split("\n")[0] };
    }
  }
  // The fix issues are filed before the lock (gh is slow), for the items due a hold.
  const filed = {};
  for (const item of open(peek()).filter(
    (i) => relaunches(i) && due(i) && (spent(i) || relaunched[i.id]?.error),
  ))
    filed[item.id] = factoryIssue(
      item,
      summary(item, relaunched[item.id]?.error),
    );
  update((d) => {
    for (const item of open(d)) {
      const r = relaunched[item.id];
      if (r?.held) {
        d.items[item.id] = r.held;
        continue;
      }
      if (r?.ok) {
        const entry = {
          at: now,
          event: "relaunched",
          station: item.station,
          summary: `relaunched: nothing was running at ${item.station}`,
        };
        d.items[item.id] = {
          ...item,
          noSession: {
            ...item.noSession,
            tries: tries(item) + 1,
            lastTry: now,
          },
          history: [...(item.history ?? []), entry],
        };
        continue;
      }
      if (!lost(item)) {
        if (item.noSession) {
          const rest = { ...item };
          delete rest.noSession;
          d.items[item.id] = rest;
        }
        continue;
      }
      if (item.noSession?.station !== item.station) {
        d.items[item.id] = {
          ...item,
          noSession: { station: item.station, at: now },
        };
        console.log(`${item.id}: no session at ${item.station} (noted)`);
        continue;
      }
      if (item.station === "retro") {
        const { noSession, ...rest } = item;
        d.items[item.id] = apply(rest, {
          type: "blocked",
          class: "spec",
          summary:
            "retro not recorded: its retro session ended without recording what went wrong",
          detail: `The heartbeat found no live retro session for ${item.id} at retro (first at ${noSession.at}), and its retro isn't recorded. Run the retro again (resolve the hold), or record it: factory retro ${item.id} --cause <class> [--issue <n> --fix "<words>" --action issue].`,
          prevent:
            "a retro session that always ends by recording its retro (factory retro)",
        });
        console.log(print(d.items[item.id]));
        continue;
      }
      if (!r?.error && !spent(item)) continue; // its next relaunch waits its turn
      const { noSession, ...rest } = item;
      const issue = filed[item.id] ?? null;
      d.items[item.id] = apply(rest, {
        type: "blocked",
        class: "factory",
        summary: summary(item, r?.error),
        detail: r?.error
          ? `The heartbeat found no live ${role(item)} session for ${item.id} at ${item.station} (first at ${noSession.at}), and launching one failed: ${r.error}`
          : `The heartbeat found no live ${role(item)} session for ${item.id} at ${item.station} (first at ${noSession.at}), and relaunched it ${tries(item)} times.`,
        prevent:
          "a session that stops, or isn't started, says why (an event), so the item never waits on nothing",
        issues: issue ? [issue] : [],
      });
      console.log(print(d.items[item.id]));
    }
  });
}

// The doctor on the heartbeat (issue #300): every finding printed, and only the safe repairs made,
// each logged on its item's history. A stalled retro is relaunched once (not while retros are
// off, FACTORY_NO_RETRO); one stalled again files a factory-fix issue, once. A queued item feed
// refused on beat after beat is held for the coordinator with the refusal. Every other finding
// is the coordinator's (`factory doctor`). `read` (GitHub), `fileIssue` and `relaunch` are
// injectable. While the project's line is stopped (by the owner, or by the engine's check), the
// findings are printed and no repair is made: nothing launches and no item changes.
export function doctorBeat({
  read = (s) => readGithub(s, gh),
  fileIssue = factoryIssue,
  relaunch = launchRetro,
} = {}) {
  const s = peek();
  const { github, error } = read(s);
  if (error)
    console.error(
      `(doctor couldn't read GitHub: ${error}; its GitHub checks wait)`,
    );
  const findings = checkState(s, { github });
  for (const f of findings) console.log(`doctor: ${f.detail}`);
  if (s.line !== "running") {
    if (findings.some((x) => SAFE.includes(x.invariant)))
      console.log(`doctor: no repairs while the line is stopped (${s.line})`);
    return findings;
  }
  for (const f of findings.filter((x) => SAFE.includes(x.invariant))) {
    const item = s.items[f.item];
    try {
      if (f.invariant === "feed-refused")
        update((d) => {
          const now = d.items[item.id];
          if (now?.station !== "queued" || now.waiting) return;
          const text = now.feedRefused?.text ?? "see factory status";
          d.items[item.id] = {
            ...apply(now, { type: "feed-refused", detail: text }),
            feedRefused: null,
          };
          console.log(print(d.items[item.id]));
        });
      else if (f.invariant === "retro-stalled" && !item.retro.relaunches) {
        if (process.env.FACTORY_NO_RETRO) continue;
        const copy = structuredClone(s);
        const launched = relaunch(copy, item);
        update((d) => {
          const now = d.items[item.id];
          if (!now || now.retro?.cause) return;
          if (copy.retroWorktree) d.retroWorktree = copy.retroWorktree;
          now.retro = { ...now.retro, ...launched.retro, relaunches: 1 };
          now.history = [
            ...(now.history ?? []),
            doctorEntry(
              now,
              `the retro launched at ${item.retro.launchedAt} never finished: relaunched it`,
            ),
          ];
        });
      } else if (f.invariant === "retro-stalled") {
        const n = fileIssue(
          item,
          `the retro of ${item.id} was relaunched and still never finished`,
        );
        if (!n) continue;
        update((d) => {
          const now = d.items[item.id];
          if (!now) return;
          now.retro = { ...now.retro, stalledIssue: n };
          now.history = [
            ...(now.history ?? []),
            doctorEntry(
              now,
              `the retro failed again after its relaunch: filed #${n}`,
              { issues: [n] },
            ),
          ];
        });
        console.log(`doctor: filed #${n} for ${item.id}'s retro`);
      }
    } catch (err) {
      console.error(
        `(doctor couldn't repair ${f.item}: ${String(err.message).split("\n")[0]})`,
      );
    }
  }
  return findings;
}

// How long the heartbeat waits on kim before it reconciles anyway (the owner's choice, 2026-12-03).
const WAIT_MS = 30 * 60_000;

export const heartbeatCommands = {
  // `factory engine`: the engine line; --check runs the check of main's engine (the beat starts
  // it in the background); --retest checks main's engine again now, even at a commit whose check
  // failed, and logs that in the change log.
  engine(f) {
    if (f.check || f.retest) {
      const r = f.retest ? retestEngine() : engineCheck();
      if (f.retest) console.log(engineLine(peek()));
      process.exit(r.failed ? 1 : 0);
    }
    console.log(engineLine(peek()));
  },

  // The state's invariants (doctor.mjs): each finding and its repair, or `state is consistent`.
  // It changes nothing; --json prints the findings as data. Exit 1 with findings (plain).
  doctor(f) {
    const s = peek();
    const { github, error } = readGithub(s, gh);
    if (error)
      console.error(`(couldn't read GitHub: ${error}; its checks are skipped)`);
    const findings = checkState(s, { github });
    if (f.json) return console.log(JSON.stringify(findings, null, 2));
    if (!findings.length) return console.log("state is consistent");
    for (const x of findings) console.log(showFinding(x));
    process.exitCode = 1;
  },

  reconcile() {
    const s = load();
    // The engine first (issue #98): main's factory/ against the installed one. A different one is
    // checked in the background (issue #299), started once this is saved: installed when it
    // passes, the line stopped when it fails.
    const engine = checkEngine(s);
    save(s);
    engine.start?.();
    try {
      sweepSessions(s);
    } catch (err) {
      console.error(
        `(couldn't sweep the sessions: ${err.message.split("\n")[0]})`,
      );
    }
    const before = Object.fromEntries(open(s).map((i) => [i.id, i]));
    // Each PR as read on this beat, for the merge queue after the loop.
    const prs = {};
    // An item at retro is merged already: its merge isn't applied again.
    for (const item of open(s).filter((i) => i.pr && i.station !== "retro")) {
      const pr = JSON.parse(
        gh([
          "pr",
          "view",
          String(item.pr),
          "--json",
          "state,headRefOid,statusCheckRollup,mergeCommit,mergeable,body",
        ]),
      );
      prs[item.id] = pr;
      let next = item;
      if (pr.state === "MERGED")
        next = {
          ...apply(
            { ...item, station: "merge" },
            {
              type: "merged",
              sha: pr.mergeCommit?.oid,
              deploy: !!P.deploy,
              body: pr.body,
            },
          ),
        };
      else if (pr.state === "OPEN") {
        next = apply(next, { type: "head-moved", sha: pr.headRefOid });
        // An item in the merge queue (verified, at ci, no hold) is the queue's: only its front is
        // read, brought up to main and moved (merge-queue.mjs, after this loop).
        const queued = next.station === "ci" && !next.waiting && next.verdict;
        if (
          !queued &&
          ["ci", "merge"].includes(next.station) &&
          !next.waiting &&
          pr.mergeable === "CONFLICTING"
        )
          next = apply(next, {
            type: "conflict",
            sha: pr.headRefOid,
            detail: `the PR conflicts with ${P.mainBranch}, so CI can't run: merge origin/${P.mainBranch} and resolve it`,
          });
        else if (!queued && next.station === "ci" && !next.waiting) {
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
            next = apply(next, {
              type: "ci-passed",
              sha: pr.headRefOid,
              stations: stationsOf(P, next),
            });
        }
      }
      if (next !== item) {
        s.items[item.id] = next;
        console.log(print(next));
      }
    }
    // The merge queue: its front brought up to main, its CI read, the pause while main is red.
    const main = readMain();
    try {
      runQueue(s, prs, main);
    } catch (err) {
      console.error(
        `(couldn't run the merge queue: ${String(err.message).split("\n")[0]})`,
      );
    }
    // A queued item whose issue was closed on GitHub is dropped before it starts (issue #115);
    // when GitHub can't be read it stays queued, and the line says why.
    for (const item of open(s).filter(
      (i) => i.station === "queued" && i.source?.issue !== undefined,
    )) {
      const { item: next, error } = dropIfClosed(item);
      if (error) console.error(error);
      if (next !== item) {
        s.items[item.id] = next;
        console.log(print(next));
      }
    }
    // A stage step whose spec now needs a step not yet built (issue #43) goes back to queued, or
    // stays there, with no hold: nothing for the owner to decide, no place on the line, and its
    // decision gate (if one is open) closed. Only before anything is built for it (queued, or at
    // the contract with no PR), and only when the stages were read: a failed fetch moves nothing.
    if (P.stages && !stagesFromMain().error) {
      for (const item of open(s).filter(
        (i) =>
          i.source?.stage !== undefined &&
          (i.station === "queued" || (i.station === "contract" && !i.pr)),
      )) {
        const waits = specWaits(item);
        if (!waits) continue;
        const last = item.history?.at(-1);
        if (
          item.station === "queued" &&
          !item.waiting &&
          last?.event === "spec-waits" &&
          last.detail === waits
        )
          continue; // already says so
        let next = apply(item, { type: "spec-waits", detail: waits });
        const gate = s.gates?.[item.gate];
        if (gate?.status === "open") {
          s.gates[gate.id] = closeGate(gate, new Date().toISOString());
          next = { ...next, gate: null };
        }
        s.items[item.id] = next;
        console.log(print(next, waits));
      }
    }
    // A factory fault waits on its fix: when every issue it is linked to is closed, the item
    // carries on at its station by itself, and its history says so.
    // Items whose session a stale engine refused get it once the engine is up to date.
    const again = new Set(sessionBar(s) ? [] : takeHeld());
    // An issue item whose `factory` label was taken off is held where it is (issue #193), and
    // every live session of it stopped; put back, the hold ends and its station's session is
    // launched again. A queued one just stays queued (feed and start pass it over), and one whose
    // labels can't be read is left as it is this beat. One at retro is past its merge: its issue
    // was closed then, so its labels say nothing about the feed and aren't read (issue #282).
    for (const item of open(s).filter(
      (i) =>
        !["queued", "retro"].includes(i.station) &&
        i.source?.issue !== undefined,
    )) {
      const { onFeed, error } = feedLabel(item.source.issue);
      if (error) {
        console.error(
          `(couldn't read ${item.id}'s labels on issue #${item.source.issue}: ${error})`,
        );
        continue;
      }
      const held = isOffFeed(item);
      if (onFeed === held) {
        const n = item.source.issue;
        s.items[item.id] = apply(item, {
          type: onFeed ? "on-feed" : "off-feed",
          detail: onFeed
            ? `issue #${n} has the factory label again`
            : `issue #${n} has no factory label`,
        });
        console.log(print(s.items[item.id]));
        if (onFeed) again.add(item.id);
        else
          stopItemSessions(item.id, {
            why: `${item.id} is taken off the feed`,
          });
      }
    }
    // An item whose CI fixer found main red waits; once main's latest run is green, its fixer
    // runs again (once).
    for (const id of wakeMainRed(s, main)) again.add(id);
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
      // The fix is on main: the branch is brought up to main first, so it reaches the item
      // (issue #269). A conflict holds it again, for the coordinator, and launches nothing.
      const up = bringUp(item);
      if (up.error && up.error !== "no workspace") {
        console.error(
          `(couldn't bring ${item.id} up to ${P.mainBranch} for its retry: ${up.error}; the next reconcile tries again)`,
        );
        continue;
      }
      const upEvent = upToMainEvent(item, up, "for its retry");
      let next = apply(item, {
        type: "resolve",
        fix: true,
        by: "engine",
        detail: up.conflict
          ? `The factory fix it waited on is in (${list} closed), but the branch conflicts with ${P.mainBranch}.`
          : `The factory fix it waited on is in (${list} closed): the ${item.station} station runs again.`,
      });
      if (upEvent) next = apply(next, upEvent);
      s.items[item.id] = next;
      if (!up.conflict) again.add(item.id);
      console.log(print(s.items[item.id]));
    }
    // An issue item's issue closes at its merge: a close left pending (the merge just now, or
    // one that failed before, with no network say) is made here, done and deployable items too,
    // until it succeeds. A failed close never loses the merge: the state is saved either way.
    for (const item of Object.values(s.items).filter(
      (i) => i.issueClose?.pending,
    )) {
      const n = String(item.issueClose.issue);
      try {
        const { state } = JSON.parse(
          gh(["issue", "view", n, "--json", "state"]),
        );
        let detail = `issue #${n} was already closed`;
        if (state !== "CLOSED") {
          gh(["issue", "close", n, "--comment", closeComment(item)]);
          detail = `closed issue #${n}`;
        }
        s.items[item.id] = apply(item, { type: "issue-closed", detail });
        console.log(`${item.id}: ${detail}`);
      } catch (err) {
        console.error(
          `(couldn't close #${n}: ${String(err.message).split("\n")[0]})`,
        );
      }
    }
    save(s);
    // An item that moved to a station with a session (a CI fix, a build after the owner's
    // comments), or whose factory fix merged, gets its session, as `event` does.
    launchMoved(s, before, again);
    // A factory hold the engine couldn't clear gets a repair session, two at most (README.md,
    // "Holds").
    repairHolds(again);
    // Those just moved or launched are left to the next beat; every other item at a station with
    // a session must have one.
    holdSessionless(
      new Set(
        Object.keys(before).filter(
          (id) =>
            again.has(id) ||
            s.items[id]?.station !== before[id].station ||
            !!s.items[id]?.waiting !== !!before[id].waiting,
        ),
      ),
    );
    // The doctor last, on the state as this beat left it (issue #300); then what the coordinator
    // behind kim's chat is woken for, without a message (chat.mjs, wakeReasons): a hold for it, a
    // retro's fix issue, a queued item that can't start, the doctor's findings it doesn't repair
    // itself, a merged engine change. Each once.
    let findings = [];
    try {
      findings = doctorBeat().filter((f) => !SAFE.includes(f.invariant));
    } catch (err) {
      console.error(
        `(the doctor couldn't run: ${String(err.message).split("\n")[0]})`,
      );
    }
    try {
      wakeForBeat({ findings });
    } catch (err) {
      console.error(
        `(couldn't wake the coordinator: ${String(err.message).split("\n")[0]})`,
      );
    }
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
          const full = s.line === "running" ? noRoom(s) : null;
          if (s.line !== "running" || full) {
            // The next item's wait for room is its time waiting for a slot (times.mjs).
            waitForRoom(s, full);
            break;
          }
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
};
