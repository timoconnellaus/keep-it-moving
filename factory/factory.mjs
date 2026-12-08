#!/usr/bin/env node
// The factory's control (README.md). Run `factory <command>` (on the PATH after `factory install`),
// in a project's checkout or with `--project <dir>`.
//
//   queue                 ready stage steps and factory issues not yet items, in order; then the
//                         issues waiting on others (GitHub's blocked-by links) and any cycle
//   add <stage>.<step> | issue <n> | brief <id> --title <t> --file <md>   [--kind bug|change|factory] [--screens] [--mockup-agreed] [--builder opus|fable] [--urgent] [--factory <id>]
//                         an issue with an open blocker is refused unless --force; the item goes
//                         to the first factory whose `takes` matches it, else the default, unless
//                         --factory <id> names one (README.md, "Factories")
//   move <id> <factory>   move a queued item to another of the project's factories
//   kind <id> bug|change|factory [--detail <why>]   correct an item's kind, the coordinator's
//                         only; logged in its history and the change log, the item kept as it is
//   next                  the item to start next (respects the stopped line and parallelism)
//   start <id> [--force]  create the item's Orca workspace and launch its contract session
//                         (--force starts an issue still blocked by another)
//   launch <id> [--mode review|judge|reverify]   launch the session for the item's current
//                         station; at verify, the engine's scenario run first (verify-run)
//   event <id> <type>     [--sha <sha>] [--pr <n>] [--detail <text>] [--detail-file <path>]
//                         (machine.mjs lists the types; --detail-file: the detail from a file);
//                         contract-ok tags the work: --kind screens|risky|routine|docs
//                         --size small|normal|large (models.mjs picks each station's model)
//                         and proves the scenarios on main first (prove.mjs; [--skip-proof],
//                         not from an item's workspace)
//                         built and fixed run the project's checks first ([--skip-checks], not
//                         from an item's workspace), and refuse a build with its own file at a
//                         scenario's target; needs-issue <n> (the contract) links the item's
//                         issue as blocked by #n on GitHub and sends it back to wait for it;
//                         reroute --detail <why> (the contract) sends it back, queued, to the
//                         project's default factory to be routed again
//   scenarios <id> [--sha <sha>] [--walkthrough]   run the hidden scenarios from a clean checkout
//   verify-run <id> [--sha <sha>]   the engine's own scenario run at verify, before any verifier
//                         session (launch starts it in the background; README, "Verify")
//   reconcile             check every open item against GitHub; main's engine, when it differs
//                         from the installed one, is checked in the background
//   engine [--retest]     the installed engine against main's; --retest checks main's engine
//                         again now (after a flaky failure, or a CI run again), logged in changes
//   install-now <sha>     main's engine at that commit installs at the next beat, even with a
//                         session live and within 3 hours of the last install (the coordinator's)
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
//   retro <id> --cause <class> [--issue <n>] [--fix <text>] [--action <json>]   the quick
//                         retro's verdict on an item; --action a fix kim's owner can apply:
//                         {"kind":"slots","pool":"browser","to":3} or {"kind":"issue","number":12}
//   changes [--json]      the machine's log of factory changes (engine installs, parallel,
//                         sessions, slots, models), numbered, with their verdicts
//   change verdict <n> <text>   the coordinator's one-line verdict on change n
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
//   draft new --title <t> --kind change|bug|factory --size small|normal|large [--screens]
//                         [--waits <n,n>] --examples-file <md> [--data-file <md>] [--mockup <path>]
//                         [--agree <path>] | set <id> ... | drop <id> | show [<id>]
//                         the coordinator's draft of a new item, in kim's chat; the engine files
//                         it on the owner's confirm (README.md, "The chat and the coordinator")
//   propose <id> --kind <k> | --title <t> [--detail <why>]   a change to an item, applied by
//                         the engine on the owner's confirm
//   update "<text>" [--item <id>] [--needs-owner] | --settle <u>   the coordinator's update in
//                         kim's chat; --needs-owner counts in Your turn until settled
//   status [<id>] [--json] the items on the line; with an id, its history; --json the state file
//                         (it changes nothing: cleanup, retros and the kim push are the heartbeat's)
//   doctor [--json]       the state's invariants: each finding and its repair, or "state is
//                         consistent" (exit 1/0); --json the findings; changes nothing. The
//                         heartbeat runs it each beat and makes the safe repairs
//   install [--project <dir>] [--no-agent]   install the engine for the machine, and the
//                         project: its place in projects.json and its launchd agent
//   automations [--dry-run]  the Factory bot's standing GitHub automations (FACTORY_BOT names it)
//   where <path>          the item and role for a path
//   config                the project's config, checked, as the engine reads it

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { flags } from "./args.mjs";
import { commands, P, setProject, setRest } from "./context.mjs";
import { coordinatorRefusal } from "./chat.mjs";
import { chatCommands } from "./cmd-chat.mjs";
import { heartbeatCommands } from "./cmd-heartbeat.mjs";
import { itemCommands } from "./cmd-items.mjs";
import { queueCommands } from "./cmd-queue.mjs";
import { recordCommands } from "./cmd-records.mjs";
import { setupCommands } from "./cmd-setup.mjs";
import { slotCommands } from "./cmd-slots.mjs";
import { verifyCommands } from "./cmd-verify.mjs";
import { seeModels } from "./changes.mjs";
import { pushKim } from "./floor.mjs";
import { launchRetro } from "./launch.mjs";
import { FINISHED, role, TransitionError, troubles } from "./machine.mjs";
import {
  ConfigError,
  loadProject,
  projectRoot,
  takeProject,
} from "./project.mjs";
import { itemAt, load, save, useProject } from "./store.mjs";
import { cleanUp } from "./workspace.mjs";

// Every command, by the job its file does (the cmd-*.mjs files).
Object.assign(
  commands,
  queueCommands,
  slotCommands,
  itemCommands,
  verifyCommands,
  heartbeatCommands,
  recordCommands,
  setupCommands,
  chatCommands,
);

let taken;
try {
  taken = takeProject(process.argv.slice(2));
} catch (err) {
  console.error(`factory: ${err.message}`);
  process.exit(1);
}
const [cmd, ...rest] = taken.argv;
setRest(rest);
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
  retro: ["retro", "rework", "status", "measures", "where"],
  idle: ["status", "where"],
};
// The commands that only look: no cleanup, retro or push after them.
const LOOKS = ["status", "doctor", "where", "config"];
// The project, before anything else. Only install runs without one (it installs the engine).
try {
  setProject(await loadProject(projectRoot({ flag: taken.project })));
  useProject(P);
  // The config's models table, as read now: a change from the one last seen is logged.
  try {
    seeModels(P.name, P.models);
  } catch (err) {
    console.error(`(the change log wasn't updated: ${err.message})`);
  }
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
  // The coordinator behind kim's chat (README.md, "The chat and the coordinator") prepares; what
  // only the owner may do is refused here, by the engine, whatever its prompt says.
  const inCoordinator =
    here.coordinatorWorktree &&
    resolve(process.cwd()).startsWith(resolve(here.coordinatorWorktree));
  const refusal = inCoordinator && coordinatorRefusal(cmd, rest);
  if (refusal) throw new TransitionError(refusal);
  if (caller && cmd === "kind")
    throw new TransitionError("only the coordinator changes an item's kind");
  if (caller && !(ROLE_COMMANDS[role(caller)] ?? []).includes(cmd))
    throw new TransitionError(
      `the ${role(caller)} of ${caller.id} may run only: factory ${(ROLE_COMMANDS[role(caller)] ?? []).join(", ")}`,
    );
  const before = JSON.stringify(load());
  commands[cmd](flags(rest));
  // A look changes nothing (issue #300): cleanup, the retro's launch and the push to kim are the
  // heartbeat's and the moving commands'.
  if (LOOKS.includes(cmd)) process.exit(process.exitCode ?? 0);
  const after = load();
  // A finished item's workspace goes, and so does that of one sent back to wait on an issue
  // (needs-issue, issue #70) or sent back to be routed (reroute, issue #173), which gets no
  // retro: it isn't finished.
  const finished = Object.values(after.items).filter(
    (i) =>
      (FINISHED.includes(i.station) ||
        (i.station === "queued" &&
          ["needs-issue", "reroute"].includes(i.history?.at(-1)?.event))) &&
      i.worktree &&
      !i.worktree.startsWith("<"),
  );
  if (finished.length && !caller && !inRetro && !inCoordinator) {
    for (const i of finished) {
      after.items[i.id] = cleanUp(i);
      // Its gates' files went with it (cleanUp), so its gates leave the floor too.
      if (!after.items[i.id].worktree)
        for (const [id, g] of Object.entries(after.gates ?? {}))
          if (g.item === i.id) delete after.gates[id];
    }
    save(after);
  }
  // An item dropped with trouble gets its quick retro, once; so does one held over budget while
  // it waits. An item merged with trouble has its retro at the Retro station (launch.mjs), so a
  // done (or deployable) item gets none here.
  const needRetro = Object.values(after.items).filter(
    (i) =>
      !i.retro &&
      ((i.station === "dropped" && troubles(i).length) ||
        (!FINISHED.includes(i.station) &&
          i.station !== "retro" &&
          i.waiting &&
          i.budgetHolds)),
  );
  if (
    needRetro.length &&
    !caller &&
    !inRetro &&
    !inCoordinator &&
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
