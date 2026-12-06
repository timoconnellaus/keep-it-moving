// The scenario runs' commands: scenarios, and the engine's verify-run.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { commands, gh, P, ROOT, sh } from "./context.mjs";
import { launch, NotLaunched } from "./launch.mjs";
import { print } from "./line.mjs";
import { apply, noteLast, verifyMode } from "./machine.mjs";
import { failureReport, runScenarios } from "./scenarios.mjs";
import { load, save } from "./store.mjs";
import { notStarted, scenarioRun, tail, verifyMark } from "./verify.mjs";

export const verifyCommands = {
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
      typecheck: P.commands.typecheck ?? null,
      env: P.scenarios.env ?? null,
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
      // The scenarios themselves don't typecheck (i52): the contract's fault, not the build's. The
      // engine sends the item back to the contract itself, with every error in a scenario file;
      // no judge, no verdict, nothing adopted. The event launches the contract.
      if (out.failure?.fault === "scenarios")
        try {
          console.log(
            `FAIL (${out.failure.command}) at ${sha}: the scenarios don't typecheck, back to the contract`,
          );
          commands.event({
            _: [id, "scenarios-wrong"],
            by: "engine",
            summary:
              "The checks on the owner's examples had type errors, so they went back to be fixed.",
            detail: failureReport(out.failure),
          });
          return;
        } catch (err) {
          console.error(
            `(couldn't send ${id} back to the contract: ${err.message.split("\n")[0]}; the verifier judges it)`,
          );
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
      try {
        const l = launch(load().items[id], {
          mode: mode === "pass" ? "review" : mode,
        });
        console.log(`launched ${l.role} (${mode}) for ${id} on ${l.model}`);
      } catch (err) {
        // Taken off the feed, or its labels unread (issue #193): no verifier now.
        if (!(err instanceof NotLaunched)) throw err;
        console.log(err.message);
      }
    } finally {
      rmSync(mark, { force: true });
    }
  },
};
