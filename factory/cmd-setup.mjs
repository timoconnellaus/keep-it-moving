// Setting the factory up: install, config, automations, guard-workspace, where.

import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { coordinator, STANDING } from "./bot.mjs";
import { seeEngine } from "./changes.mjs";
import { engineRecordOf, writeEngineRecord } from "./engine-fresh.mjs";
import { P, ROOT, sh } from "./context.mjs";
import { role } from "./machine.mjs";
import {
  gitCommonDir,
  launchAgent,
  readRegistry,
  register,
} from "./project.mjs";
import { standIn } from "./session.mjs";
import { engineHome, itemAt, load } from "./store.mjs";
import { guardWorkspace } from "./workspace.mjs";

// The last commit touching the engine's own folder (the one installed from), or null outside git.
function engineCommit() {
  try {
    return (
      execFileSync(
        "git",
        ["-C", import.meta.dirname, "log", "-1", "--format=%H", "--", "."],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      ).trim() || null
    );
  } catch {
    return null;
  }
}

export const setupCommands = {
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
        (x.endsWith(".mjs") && !x.endsWith(".test.mjs")) ||
        // factories.ts: the types a project's .factory/factories.ts imports.
        ["README.md", "factories.ts"].includes(x),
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
    // What was installed (engine.json): the checkout's commit and its factory/ tree, which the
    // heartbeat compares with origin/main's (engine-fresh.mjs). Run from the installed copy (no
    // git), the record stays as it was.
    const record = engineRecordOf(import.meta.dirname);
    if (record) writeEngineRecord(record);
    // The change log (changes.mjs): an engine whose folder's last commit differs from the one the
    // last install recorded is a change.
    const change = seeEngine(engineCommit());
    if (change) console.log(`change ${change.n}: ${change.text}`);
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
