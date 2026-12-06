// The commands that move an item: start, launch, event.

import { defaultFactoryOf, stationsOf } from "./factories.mjs";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { factoryIssue, watchCi } from "./bot.mjs";
import {
  addBlocker,
  keepBlockers,
  linkWaits,
  readBlockers,
} from "./blockers.mjs";
import {
  checkOnMain,
  checkRefusal,
  compareWithMain,
  fetchMain,
  mainHoldWords,
  runChecks,
} from "./checks.mjs";
import { gh, P, ROOT, sh } from "./context.mjs";
import { EngineBehind, sessionBar } from "./engine-fresh.mjs";
import {
  mockupRoundOf,
  openMockupGate,
  openWalkthroughGate,
  pushKim,
} from "./floor.mjs";
import { launch, NotLaunched, ROLE_EVENTS, ROLE_MODEL } from "./launch.mjs";
import { budgetHold, print } from "./line.mjs";
import {
  apply,
  HOLD_CLASSES,
  NEEDS_SUMMARY,
  noteLast,
  role,
  STATION_OF,
  TransitionError,
} from "./machine.mjs";
import { builderFor, workProblem } from "./models.mjs";
import { overlapReason, readOpenPrOverlaps } from "./open-prs.mjs";
import {
  behindMain,
  behindRefusal,
  checkPr,
  mergedMainSince,
} from "./pr-check.mjs";
import { examplesProblem, waitsOn } from "./plan.mjs";
import {
  dropIfClosed,
  issueNeeds,
  needsStages,
  offFeedQueued,
  screensDataProblem,
  specWaits,
} from "./queue.mjs";
import {
  changedScenarioRefusal,
  changedScenarios,
  engineStubProblem,
  interfaceProblem,
  interfaceText,
  mapProblem,
  overwrites,
  readManifest,
  reservedRefusal,
  targetProblem,
  walkthroughProblem,
} from "./scenarios.mjs";
import {
  home,
  itemAt,
  load,
  paths,
  peek,
  save,
  shared,
  update,
} from "./store.mjs";
import { proofRefusal, proveScenarios } from "./prove.mjs";
import { takePoolSlot } from "./slots.mjs";
import { recordAtStation } from "./times.mjs";
import {
  adoptScenarios,
  ChangedScenarioError,
  FormatError,
  OverwriteError,
  formatStoredScenarios,
  untrackedNote,
  verdictRefusal,
  verdictWorkspace,
} from "./verify.mjs";
import { cleanUp, findPath, guardWorkspace, repoRoot } from "./workspace.mjs";

export const itemCommands = {
  start(f) {
    const s = load();
    const item = s.items[f._[0]];
    if (!item) throw new Error(`no item ${f._[0]}`);
    // No session on an engine main has moved past (issue #98): the item stays where it is, with
    // no workspace.
    const bar = f["dry-run"] ? null : sessionBar(s);
    if (bar) throw new TransitionError(`${item.id} ${bar}`);
    // An issue that needs a step not yet built waits for it (issue #48): its needs are read
    // again from the issue, so an edited Needs: line counts.
    if (item.station === "queued" && item.source?.issue !== undefined) {
      // An issue closed since it was queued has nothing left to build (issue #115): the item is
      // dropped, with no workspace; when GitHub can't be read it isn't started.
      // (Not with --no-gh: feed --no-gh passes it on.)
      const { item: checked, error } = f["no-gh"]
        ? { item }
        : dropIfClosed(item);
      if (error) throw new TransitionError(error);
      if (checked !== item) {
        const why = checked.history.at(-1).detail;
        if (f["dry-run"])
          return console.log(`would drop ${item.id}, not start it: ${why}`);
        s.items[item.id] = checked;
        save(s);
        return console.log(
          `${print(checked)}\n${item.id} isn't started: ${why}, so it is dropped`,
        );
      }
      // An issue whose `factory` label was taken off isn't started (issue #193).
      const off = f["no-gh"] ? null : offFeedQueued(item);
      if (off) throw new TransitionError(off);
      const needs = issueNeeds(item.source.issue);
      if (needs) item.needs = needs;
      const waits = waitsOn(item.needs, needsStages());
      if (waits)
        throw new TransitionError(
          `${item.id} ${waits}: it starts once that is built (factory feed starts it then)`,
        );
      // An issue blocked by another on GitHub waits for it to close (issue #70), from the links
      // feed last read; --force starts it anyway.
      const linked = linkWaits(s, item);
      if (linked && !f.force)
        throw new TransitionError(
          `${item.id} ${linked}: it starts once they close (factory feed starts it then; --force starts it now)`,
        );
      // Its examples (issue #47), and a screens issue's ## Data section (issue #136), are read
      // again from the issue, so a body edited since it was added counts. (With --no-gh, feed
      // --no-gh, only a screens issue's body is read.)
      if (!f["no-gh"] || item.screens) {
        let body;
        try {
          ({ body } = JSON.parse(
            gh([
              "issue",
              "view",
              String(item.source.issue),
              "--json",
              "title,labels,body",
            ]),
          ));
        } catch (err) {
          throw new TransitionError(
            `${item.id} can't start: issue ${item.source.issue} wasn't read, so its examples${item.screens ? " and ## Data section" : ""} can't be checked (${String(err.message).split("\n")[0]})`,
          );
        }
        const examples = examplesProblem(item.source.issue, body);
        // Marked `intake`, so feed passes the item over and tries the next.
        const problem =
          examples ||
          (item.screens && screensDataProblem(item.source.issue, body));
        if (problem)
          throw Object.assign(new TransitionError(problem), { intake: true });
      }
    }
    // A stage step whose spec needs a step not yet built waits for it (issue #43), as an issue
    // with a Needs: line does.
    if (item.station === "queued" && item.source?.stage !== undefined) {
      const waits = specWaits(item);
      if (waits)
        throw new TransitionError(
          `${item.id} ${waits}: it starts once that is built (factory feed starts it then)`,
        );
    }
    // An item sent back to wait (needs-issue) whose workspace wasn't cleaned up yet loses it now,
    // so it starts again from main.
    if (
      item.station === "queued" &&
      item.worktree &&
      !item.worktree.startsWith("<") &&
      !f["dry-run"]
    ) {
      const cleaned = cleanUp(item);
      if (cleaned.worktree)
        throw new TransitionError(
          `${item.id} can't start: its old workspace ${item.worktree} couldn't be removed`,
        );
      Object.assign(item, cleaned);
      s.items[item.id] = item;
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
      stations: stationsOf(P, item),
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
    let l;
    try {
      l = launch(s.items[item.id], { dryRun: f["dry-run"] });
    } catch (err) {
      // Started; its session waits for the label, or for GitHub (issue #193).
      if (!(err instanceof NotLaunched)) throw err;
      return console.log(`${print(s.items[item.id])}\n${err.message}`);
    }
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
    // `--detail` with no text parses as true; a detail is always words. `--detail-file` reads
    // it from a file (Markdown with backticks, which the guard refuses in a command line).
    if (f["detail-file"] !== undefined) f.detail = detailFile(f);
    if (f.detail === true) throw new Error("--detail needs its text");
    const caller = itemAt(s, process.cwd());
    if (caller) {
      const r = role(caller);
      if (caller.id !== id || !ROLE_EVENTS[r]?.includes(type)) {
        // Another station's verdict (a design-pass while the item is at verify, #302) says where
        // the item is and what that station expects.
        const sentAt = Object.entries(ROLE_EVENTS)
          .filter(([, evs]) => evs.includes(type) && type !== "blocked")
          .map(([k]) => STATION_OF[k])
          .filter(Boolean);
        // A repair's events aren't a station's: its refusal is its own list alone.
        const elsewhere =
          caller.id === id && sentAt.length && r !== "repair"
            ? ` (${id} is at ${caller.station}; ${type} is sent at ${sentAt.join(" or ")})`
            : "";
        throw new TransitionError(
          `the ${r} of ${caller.id} may send only: ${(ROLE_EVENTS[r] ?? []).join(", ") || "nothing"}${elsewhere}`,
        );
      }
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
    // A build with its own file at a scenario's target is refused while its session can still
    // rename it: the scenario run would refuse it later, as a hold. So `--skip-checks` doesn't
    // skip this.
    if (
      ["built", "fixed"].includes(type) &&
      existsSync(join(paths.scenarios(id), "manifest.json"))
    ) {
      const taken = overwrites({
        manifest: readManifest(id),
        id,
        sha:
          f.sha ??
          sh("git", ["rev-parse", "HEAD"], { cwd: item.worktree }).trim(),
        cwd: item.worktree,
        own: item.scenarioFiles ?? [],
      });
      if (taken.length)
        throw new TransitionError(reservedRefusal(id, type, taken));
    }
    // An adopted scenario file changes only through the contract (i186): the next verdict's
    // adoption would copy the stored scenario over the branch's change. Refused, nothing saved.
    if (
      ["resolve", "built", "fixed"].includes(type) &&
      item.scenarioFiles?.length
    ) {
      let sha = f.sha;
      if (!sha && item.worktree && existsSync(item.worktree))
        sha = sh("git", ["rev-parse", "HEAD"], { cwd: item.worktree }).trim();
      const changed = changedScenarios({
        id,
        scenarioFiles: item.scenarioFiles,
        sha,
        cwd: item.worktree,
      });
      if (changed.length)
        throw new TransitionError(changedScenarioRefusal(id, type, changed));
    }
    // A build is of the main branch as it is now (i75): `built` is refused while origin/<main>
    // has commits the built commit hasn't, with the count and the fix.
    if (type === "built" && item.worktree && existsSync(item.worktree)) {
      const sha =
        f.sha ??
        sh("git", ["rev-parse", "HEAD"], { cwd: item.worktree }).trim();
      const n = behindMain({ cwd: item.worktree, sha, main: P.mainBranch });
      if (n)
        throw new TransitionError(behindRefusal({ id, n, main: P.mainBranch }));
    }
    // The PR's body ends with the item's trailer and its head is the event's commit (issues
    // #101, #110), or the event is refused while its session can still put it right.
    const prNumber = f.pr ? Number(f.pr) : item.pr;
    if (["built", "fixed"].includes(type) && prNumber) {
      let sha = f.sha;
      if (!sha && item.worktree && existsSync(item.worktree))
        sha = sh("git", ["rev-parse", "HEAD"], { cwd: item.worktree }).trim();
      const problem = checkPr({
        id,
        type,
        pr: prNumber,
        sha,
        issue: item.source?.issue ?? null,
      });
      if (problem) throw new TransitionError(problem);
    }
    // A fix that merged main since the PR conflicted starts the conflict count again (#112).
    const mergedMain =
      type === "fixed" &&
      !!item.conflictSha &&
      !!item.worktree &&
      existsSync(item.worktree) &&
      mergedMainSince({
        cwd: item.worktree,
        from: item.conflictSha,
        to: f.sha ?? "HEAD",
        main: P.mainBranch,
      });
    // Every scenario's file is the item's own (factory-<id>), so it never lands on the builder's.
    if (type === "contract-ok") {
      const m = existsSync(join(paths.scenarios(id), "manifest.json"))
        ? readManifest(id)
        : null;
      const named = m && targetProblem(m, id);
      if (named) throw new TransitionError(`not yet: ${named}`);
      // An engine scenario shares the one fake gh and orca (#238).
      const stubs = m && engineStubProblem(m, id);
      if (stubs) throw new TransitionError(`not yet: ${stubs}`);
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
      // Nor may the map of the work weaken it (i161).
      const weakened = mapProblem(id);
      if (weakened) throw new TransitionError(`not yet: ${weakened}`);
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
      // The stored scenarios are formatted now, so the adopted copy is tidy (issue #123).
      const failed = formatStoredScenarios(item);
      if (failed)
        throw new TransitionError(
          `not yet: the format step failed on the scenario files (${P.commands.format}), so nothing was stored: fix what it reports in the scenarios and send contract-ok again.\n${failed}`,
        );
    }
    // The verdict's workspace (#302): at the commit it names, with no change to a tracked file.
    // Untracked files don't refuse it (the factory writes some itself); its history lists them.
    let untracked = null;
    if (type === "verify-pass" && item.worktree && existsSync(item.worktree)) {
      const ws = verdictWorkspace(item.worktree);
      const refused = verdictRefusal(type, f.sha, ws);
      if (refused) throw new TransitionError(refused);
      untracked = untrackedNote(ws.untracked);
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
    // The new issue is filed only once the machine accepts the block (below, issue #300).
    let issues = [];
    if (type === "blocked" && cls === "factory")
      issues = [f.issue ?? []]
        .flat()
        .flatMap((v) => String(v).split(","))
        .map((v) => Number(v.trim().replace(/^#/, "")))
        .filter((n) => n > 0);
    // An issue that turns out to need another first (issue #70): the other is linked on GitHub as
    // blocking it, and the item goes back to wait, re-fed once that closes. Nothing changes when
    // the link can't be made.
    // A detail from --detail-file is the file's text exactly as written (#189).
    let detail =
      f["detail-file"] !== undefined && f.detail.trim()
        ? f.detail
        : words(f.detail);
    if (type === "needs-issue") {
      const raw = f._[2] ?? [f.issue ?? []].flat()[0];
      const m = Number(String(raw ?? "").replace(/^#/, ""));
      if (!Number.isInteger(m) || m <= 0)
        throw new TransitionError(
          "needs-issue needs the issue it waits on: factory event <id> needs-issue <n> [--detail ...] (file it first with gh issue create if it isn't an issue yet)",
        );
      const n = item.source?.issue;
      if (m === n)
        throw new TransitionError(`${id} can't wait on its own issue #${n}`);
      apply(item, { type }); // refused here, before GitHub is touched, if it can't go back
      try {
        addBlocker(P.repo, n, m);
      } catch (err) {
        throw new TransitionError(
          `#${m} couldn't be linked on GitHub as blocking #${n}, so ${id} stays at the contract: ${
            String(err.stderr || err.message)
              .trim()
              .split("\n")[0]
          }`,
        );
      }
      const read = readBlockers(P.repo, n);
      const was = s.issueBlocks?.issues?.[n];
      keepBlockers(
        s,
        P.repo,
        n,
        read.entry ?? {
          title: was?.title ?? item.title,
          blockedBy: [
            ...(was?.blockedBy ?? []).filter((b) => b.number !== m),
            { number: m, state: "OPEN", repo: P.repo },
          ],
        },
      );
      detail = `waits on #${m}${detail ? `: ${detail}` : ""}`;
    }
    // The contract sends an item back to be routed (issue #173): to the project's default factory,
    // with the reason it isn't this factory's. The station is checked first.
    if (type === "reroute") {
      apply(item, { type, detail: "-", to: defaultFactoryOf(P) });
      if (!detail)
        throw new TransitionError(
          "reroute needs --detail: why the item isn't this factory's",
        );
    }
    const round = type === "mockup-ready" ? mockupRoundOf(item) : null;
    const args = {
      type,
      model:
        type !== "verify-pass"
          ? undefined
          : !caller && typeof f.model === "string"
            ? f.model
            : ROLE_MODEL(item, "verifier"),
      sha: f.sha,
      pr: f.pr ? Number(f.pr) : undefined,
      detail,
      summary,
      repeat: f.repeat === true,
      class: cls,
      prevent,
      issues,
      deploy: !!P.deploy,
      work,
      fixRounds: P.ci.fixRounds,
      stations: stationsOf(P, item),
      mergedMain,
      to: type === "reroute" ? defaultFactoryOf(P) : undefined,
    };
    // A transition the machine refuses is refused before the checks run, and before a factory
    // fault's fix issue is filed: a refused block files nothing (issue #300).
    apply(item, args);
    if (type === "blocked" && cls === "factory" && !issues.length) {
      const filed = factoryIssue(item, summary);
      if (filed) issues = [filed];
      args.issues = issues;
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
    // A check failing on main too holds the item for main's shared fix (#237), set here.
    let mainHold = null;
    // The checks' flaky tests and those failing on main too (#298), kept on the history entry.
    const checkNotes = { flaky: [], alsoOnMain: [] };
    // A check with a slot waits for one in its pool, as `factory run` does: the floor shows
    // who waits, and the wait is the item's time at its station (times.mjs). The contract's
    // proof (#301) takes its slots the same way.
    const take = (where) => (pool, check) => {
      const show = () => {
        try {
          pushKim(load());
        } catch {
          // pushKim logs its own failures.
        }
      };
      const slot = takePoolSlot(pool, {
        label: `${P.name} ${item.id} ${type} check${where}: ${check.run}`,
        state: load(),
        waiting: show,
      });
      if (slot.waited) {
        show();
        recordAtStation(shared(), item.id, "slot", slot.waitedFrom, slot.at, {
          pool,
          run: check.run,
        });
      }
      return slot;
    };
    if (checked && !skipChecks && P.checks.built.length) {
      // A failing test file is run again alone before it counts (#298): one that passes alone
      // is flaky, kept on the event's history entry, and fails nothing.
      let rest = P.checks.built;
      while (rest.length) {
        const failed = runChecks(rest, {
          cwd: item.worktree,
          home: home(),
          main: P.mainBranch,
          take: take(""),
          flaky: checkNotes.flaky,
          label: `${item.id}-${type}`,
        });
        if (!failed) break;
        // The same check on a clean checkout of main (#237): a failure main has too isn't the
        // item's. A check that couldn't start (no Node, no sandbox) or didn't finish isn't run
        // there.
        const main =
          failed.status == null || !item.worktree
            ? null
            : onMain(failed.check, item, take(" on main"));
        const compared =
          main && !main.error ? compareWithMain(failed, main) : null;
        if (!compared?.onMain)
          throw new TransitionError(checkRefusal(type, failed, main));
        if (!compared.names.length) {
          // A check naming no test that fails on main too: held for main's shared fix (#237).
          const issue = sharedIssue(
            failed.check.run,
            item,
            mainHoldWords(failed, main).summary,
          );
          mainHold = mainHoldWords(failed, main, issue);
          mainHold.issue = issue;
          break;
        }
        // Every failing test fails on main too (#298): not this item's, so the event is accepted,
        // naming them and main's commit; main's shared fix issue is filed (or found) for them.
        checkNotes.alsoOnMain.push({
          check: failed.check.run,
          sha: main.sha,
          tests: compared.shared,
          issue: sharedIssue(
            failed.check.run,
            item,
            mainHoldWords(failed, main).summary,
          ),
        });
        console.log(
          `${failed.check.run}: ${compared.shared.join("; ")} also failing on main at ${String(main.sha).slice(0, 7)}: not this item's`,
        );
        rest = rest.slice(rest.indexOf(failed.check) + 1);
      }
    }
    // The contract proves its scenarios on main before the builder starts (#301, prove.mjs): they
    // lint and typecheck, fail on main on their tests (unless marked guards-existing), and run a
    // test in every file. Only the coordinator, outside every item's workspace, may skip it.
    if (f["skip-proof"] === true && type !== "contract-ok")
      throw new TransitionError("--skip-proof is only for contract-ok");
    const skipProof = type === "contract-ok" && f["skip-proof"] === true;
    if (skipProof && caller)
      throw new TransitionError(
        `--skip-proof may be sent only from outside an item's workspace (by the coordinator); fix what the proof reports and send contract-ok again`,
      );
    let proved = null;
    if (
      type === "contract-ok" &&
      !skipProof &&
      !process.env.FACTORY_NO_PROOF &&
      existsSync(join(paths.scenarios(id), "manifest.json"))
    ) {
      const main = fetchMain(ROOT, { main: P.mainBranch });
      if (main.error)
        throw new TransitionError(
          `not yet: the scenarios can't be proven on main: ${main.error}`,
        );
      console.log(
        `proving ${id}'s scenarios on main at ${main.sha.slice(0, 7)} (lint, typecheck, each scenario; this takes minutes)`,
      );
      const proof = proveScenarios({
        id,
        sha: main.sha,
        repoRoot: ROOT,
        setup: P.scenarios.setup,
        lint: P.commands.lint ?? null,
        typecheck: P.commands.typecheck ?? null,
        ports: P.ports,
        run: P.run,
        env: P.scenarios.env ?? null,
        iface: interfaceText(id) ?? "",
        take: (pool, cmd) => take(" proof")(pool, { run: cmd }),
      });
      if (proof.problems.length)
        throw new TransitionError(proofRefusal(main.sha, proof.problems));
      proved = main.sha.slice(0, 12);
    }
    // The event on an item as it is (`base`). The slow steps' results (the scenarios adopted, the
    // open PRs read, the gates opened) are kept, so running it again under the lock, on the item
    // as another process left it since this one loaded it, does none of them twice (i185).
    const slow = {};
    const make = (base) => {
      let next = apply(base, args);
      // The work's builder and its advisor (models.mjs); an item's own --builder still wins.
      if (work) {
        const m = builderFor(
          P.models,
          work,
          next.builderPinned ? next.builderModel : null,
        );
        next = { ...next, builderModel: m.builder, advisorModel: m.advisor };
      }
      next = noteLast(next, {
        skipChecks: skipChecks || null,
        flaky: checkNotes.flaky.length
          ? checkNotes.flaky.map(({ check, file, name }) => ({
              check,
              file,
              name,
            }))
          : null,
        alsoOnMain: checkNotes.alsoOnMain.length ? checkNotes.alsoOnMain : null,
        skipProof: skipProof || null,
        proved,
        summary: summary?.slice(0, 500),
        // Who found the scenarios wrong, for the contract's prompt.
        // The engine's own scenario run at verify sends it with `by: "engine"` (i52).
        // A resolve run from outside every item's workspace is the coordinator's (#303).
        by:
          type === "resolve"
            ? caller
              ? role(caller) === "repair"
                ? "repair"
                : null
              : "coordinator"
            : type !== "scenarios-wrong"
              ? null
              : caller
                ? role(caller)
                : f.by === "engine"
                  ? "engine"
                  : null,
        // A session blocked by the factory itself (its tools, sandbox or manifest), not by the item.
        factory: type === "blocked" && cls === "factory" ? true : null,
        issue: issues[0] ?? null,
        untracked,
      });
      // The check fails on main too: held at its station as a factory problem, waiting on the
      // shared fix, its reason naming the check, the tests and main's commit (#237).
      if (mainHold) {
        const held = apply(base, {
          type: "blocked",
          class: "factory",
          summary: mainHold.summary,
          detail: mainHold.detail,
          prevent: mainHold.prevent,
          issues: mainHold.issue ? [mainHold.issue] : [],
        });
        next = noteLast(
          { ...held, waiting: { ...held.waiting, reason: mainHold.reason } },
          {
            summary: mainHold.summary,
            factory: true,
            issue: mainHold.issue,
          },
        );
      }
      // A format that fails on the adopted scenarios holds the item at verify, as a factory
      // problem, with nothing committed (issue #123); an adopted scenario file the branch
      // changed holds it as the spec's (i186).
      if (type === "verify-pass") {
        if (!("adopted" in slow))
          try {
            const a = adoptScenarios(next);
            slow.adopted = {
              scenarioFiles: a.scenarioFiles,
              verdict: a.verdict,
            };
          } catch (err) {
            if (
              !(err instanceof FormatError) &&
              !(err instanceof ChangedScenarioError) &&
              !(err instanceof OverwriteError)
            )
              throw err;
            slow.adopted = err;
          }
        if (slow.adopted instanceof ChangedScenarioError)
          next = apply(base, {
            type: "blocked",
            class: "spec",
            summary: slow.adopted.message.slice(0, 500),
            detail: slow.adopted.output,
            prevent:
              "an adopted scenario file changed only through the contract (scenarios-wrong), the cause fixed elsewhere",
          });
        else if (slow.adopted instanceof FormatError)
          next = apply(base, {
            type: "blocked",
            class: "factory",
            summary: slow.adopted.message.slice(0, 500),
            detail: slow.adopted.output,
            prevent:
              "the stored scenarios formatted at contract-ok, in a workspace whose format command runs",
          });
        else if (slow.adopted instanceof OverwriteError)
          next = apply(base, {
            type: "blocked",
            class: "factory",
            summary: slow.adopted.message.slice(0, 500),
            detail: slow.adopted.output,
            prevent:
              "scenario files named factory-<id>, which a builder's file can't take",
          });
        else next = { ...next, ...slow.adopted };
      }
      // Other open PRs on the item's files (open-prs.mjs): one deleting or moving a file it
      // changes holds it for the owner at verify; one only editing them is named in the
      // verifier's prompt. gh failing doesn't refuse the event.
      if (checked && next.station === "verify" && !next.waiting) {
        slow.found ??= item.worktree
          ? readOpenPrOverlaps(next, f.pr ? Number(f.pr) : (next.pr ?? null))
          : { holds: [], edits: [] };
        const found = slow.found;
        if (found.error) {
          if (!slow.said)
            console.error(`(couldn't check the open PRs: ${found.error})`);
          slow.said = true;
          next = { ...next, openOverlaps: null };
        } else {
          next = {
            ...next,
            openOverlaps: found.edits.length ? found.edits : null,
          };
          if (found.holds.length)
            next = apply(next, {
              type: "open-pr-overlap",
              reason: overlapReason(found.holds),
              detail: found.holds
                .map((h) => `#${h.pr} ${h.verb} ${h.files.join(", ")}`)
                .join("; "),
            });
        }
      }
      // The owner's gates open in kim; the push after this command shows them.
      if (next.waiting?.reason === "watch the walkthrough")
        next = { ...next, gate: (slow.walk ??= openWalkthroughGate(s, next)) };
      if (type === "mockup-ready")
        next = {
          ...next,
          gate: (slow.mockup ??= openMockupGate(s, next, round)),
        };
      // A move to a station with a session first checks the item's budget.
      if (
        !next.waiting &&
        next.station !== base.station &&
        !["idle", null, "retro"].includes(role(next))
      )
        next = budgetHold(s, next) ?? next;
      return next;
    };
    const first = make(item);
    // Written to the item as it is in the file under the lock, read again there: when another
    // process changed it since this one loaded it (another event, the heartbeat), the event is
    // applied again to the item as that left it, so neither is lost (i185).
    const { was, next } = update((d) => {
      const now = d.items[id];
      if (!now) throw new Error(`no item ${id}`);
      const out =
        JSON.stringify(now) === JSON.stringify(item) ? first : make(now);
      d.items[id] = out;
      for (const g of [slow.walk, slow.mockup])
        if (g && s.gates?.[g]) d.gates = { ...d.gates, [g]: s.gates[g] };
      // needs-issue kept the issue's new blocker (keepBlockers) on this process's state; it
      // goes into the file too, so status shows what the item waits on before the next read.
      if (type === "needs-issue" && s.issueBlocks)
        d.issueBlocks = s.issueBlocks;
      return { was: now, next: out };
    });
    s.items[id] = next;
    console.log(print(next));
    // Moving to a station with a session launches it, unless the item is held; so does a hold
    // dealt with (`resolve`), which runs the station's session again with the detail.
    if (
      !next.waiting &&
      (next.station !== was.station || was.waiting) &&
      !["idle", null].includes(role(next)) &&
      !f["no-launch"]
    ) {
      try {
        const l = launch(next);
        console.log(`launched ${l.role} on ${l.model}`);
      } catch (err) {
        // The event stands; its session starts once the engine is up to date (issue #98).
        if (!(err instanceof EngineBehind)) throw err;
        console.log(err.message);
      }
    }
    if (next.station === "ci" && was.station !== "ci" && !f["no-launch"])
      watchCi(next);
  },
};

// The result of `check` on origin/<main> as it is now: fetched in the item's workspace, then
// read from the factory's state when that commit and check ran before (any item), or run on a
// clean checkout and recorded (#237). `{ error }` when main couldn't be checked; not recorded.
const MAIN_CHECKS_KEPT = 50;
function onMain(check, item, take) {
  const f = fetchMain(item.worktree, { main: P.mainBranch });
  if (f.error) return f;
  const key = `${f.sha} ${check.run}`;
  const kept = peek().mainChecks?.[key];
  if (kept) return { sha: f.sha, ...kept };
  console.log(
    `${check.run} failed; running it on main at ${f.sha.slice(0, 7)}`,
  );
  const r = checkOnMain(check, {
    cwd: item.worktree,
    sha: f.sha,
    home: home(),
    setup: P.scenarios?.setup ?? null,
    take,
  });
  if (r.error) return r;
  update((d) => {
    const all = {
      ...d.mainChecks,
      [key]: {
        failed: r.failed,
        status: r.status,
        names: r.names,
        at: new Date().toISOString(),
      },
    };
    d.mainChecks = Object.fromEntries(
      Object.entries(all)
        .sort(([, a], [, b]) => String(a.at).localeCompare(String(b.at)))
        .slice(-MAIN_CHECKS_KEPT),
    );
  });
  return r;
}

// The one factory-fix issue for a check failing on main (#237), by its `run`: the one recorded
// while it is open (or GitHub can't say), else a new one, filed and recorded. Null when it
// couldn't be filed.
function sharedIssue(run, item, summary) {
  const kept = peek().mainCheckIssues?.[run];
  if (kept) {
    let state = null;
    try {
      state = JSON.parse(
        gh(["issue", "view", String(kept), "--json", "state"]),
      ).state;
    } catch (err) {
      console.error(
        `(couldn't read the shared fix #${kept}: ${String(err.message).split("\n")[0]})`,
      );
    }
    if (state !== "CLOSED") return kept;
  }
  const filed = factoryIssue(item, summary);
  if (filed)
    update((d) => {
      d.mainCheckIssues = { ...d.mainCheckIssues, [run]: filed };
    });
  return filed;
}

// `--detail-file <path>`: the detail is the file's text, exactly as written, so Markdown with
// backticks (which the guard refuses in a command line, #189) can be sent. Read before anything
// is checked, saved or sent; the factory's hidden home is never read from.
export function detailFile(f) {
  const given = f["detail-file"];
  if (f.detail !== undefined)
    throw new Error("use --detail or --detail-file, not both");
  if (given === true || given === "")
    throw new Error("--detail-file needs its path");
  const path = resolve(process.cwd(), String(given));
  const real = (p) => {
    // The deepest part that exists, resolved, with the rest put back: a symlink or `..` can't
    // slip a path into the home, whether or not the file exists.
    let head = p;
    const rest = [];
    while (!existsSync(head) && dirname(head) !== head) {
      rest.unshift(head.slice(dirname(head).length).replace(/^[\\/]/, ""));
      head = dirname(head);
    }
    try {
      return join(realpathSync(head), ...rest);
    } catch {
      return p;
    }
  };
  const inside = (a, b) => {
    const r = relative(b, a);
    return (
      r === "" || (r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r))
    );
  };
  const h = home();
  if (inside(path, h) || inside(real(path), real(h)))
    throw new Error(
      `--detail-file ${given} is inside the factory's hidden home, which is closed to sessions`,
    );
  if (!existsSync(path) || !statSync(path).isFile())
    throw new Error(`no file at ${given}`);
  return readFileSync(path, "utf8");
}
