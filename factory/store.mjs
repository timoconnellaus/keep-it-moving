// Where the factory keeps things, outside every checkout. Each project has two places, named in
// its config (`paths`, project.mjs), and the machine has one more, shared by every project:
//
//   the project's home (paths.home, default ~/.<name>-factory; $FACTORY_HOME overrides): hidden.
//   The OS sandbox and the guard close it to every session in an item's workspace (the contract
//   session may write its own scenarios).
//     scenarios/<item>/     the item's executable scenarios and manifest.json, until merge
//     briefs/<item>.md      a private item's brief (one not on GitHub)
//     runs/                 scenario runs: clean checkouts and their logs
//
//   the project's state (paths.state, default ~/.local/share/<name>-factory; $FACTORY_SHARED
//   overrides): open, so the `factory` command loads even inside a sandbox, and the design check
//   can read the walkthroughs.
//     state.json            items, their gates in kim, the owner's stage ranking, the line's state, parallelism, the kim factory
//     walkthroughs/<item>/  recorded walkthroughs: videos, scene pictures, their words and findings
//     gates/<item>/         the files of the owner's gates in kim
//     kim/                  the snapshot as last pushed to kim, measures, the last batch of events
//
//   the engine's home ($FACTORY_ENGINE_HOME, default ~/.local/share/factory), for the machine:
//     bin/                  the installed engine (`factory install`)
//     shim/claude           the stand-in claude (session.mjs), for every installed project
//     projects.json         the installed projects (project.mjs)
//     settings.json         machine-wide settings: how many browser runs at once
//     browser-slots/        the browser slots (slots.mjs), shared by every project

import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

// The project the command runs for (project.mjs), set once at start.
let project = null;
export function useProject(p) {
  project = p;
}

function need(what) {
  throw new Error(
    `no project is loaded, so the factory doesn't know its ${what}`,
  );
}

export function home() {
  return resolve(
    process.env.FACTORY_HOME ?? project?.home ?? need("hidden home"),
  );
}

export function shared() {
  return resolve(
    process.env.FACTORY_SHARED ?? project?.state ?? need("state folder"),
  );
}

export function engineHome() {
  return resolve(
    process.env.FACTORY_ENGINE_HOME ?? join(homedir(), ".local/share/factory"),
  );
}

// The browser slots' folder (slots.mjs): one for the machine, whichever project runs.
export const browserSlots = () => join(engineHome(), "browser-slots");

export const paths = {
  state: () => join(shared(), "state.json"),
  scenarios: (id) => join(home(), "scenarios", id),
  walkthroughs: (id) => join(shared(), "walkthroughs", id),
  brief: (id) => join(home(), "briefs", `${id}.md`),
};

const empty = () => ({
  version: 1,
  items: {},
  ranking: [],
  line: "running",
  parallel: 1,
});

// The factory in kim is the config's (kim.factory) when it names one; a state that names another
// is refused rather than pushed to the wrong place.
export function load() {
  const file = paths.state();
  const s = existsSync(file)
    ? { ...empty(), ...JSON.parse(readFileSync(file, "utf8")) }
    : empty();
  const id = project?.kim?.factory;
  if (id && s.kim?.id && s.kim.id !== id)
    throw new Error(
      `the config's kim factory (${id}) isn't the state's (${s.kim.id}): fix kim.factory in the config`,
    );
  if (id && !s.kim?.id) s.kim = { ...s.kim, id, cursor: s.kim?.cursor ?? null };
  return s;
}

export function save(state) {
  mkdirSync(shared(), { recursive: true });
  const file = paths.state();
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, file); // atomic, so the plugin never reads half a file
}

// Machine-wide settings (the engine's home): how many browser runs at once, for every project.
const settingsFile = () => join(engineHome(), "settings.json");
export function settings() {
  const file = settingsFile();
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}
export function saveSettings(next) {
  mkdirSync(engineHome(), { recursive: true });
  const file = settingsFile();
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(
    tmp,
    `${JSON.stringify({ ...settings(), ...next }, null, 2)}\n`,
  );
  renameSync(tmp, file);
}
// How many browser runs at once: the machine's setting, else the project's (set before the
// slots were shared), else two.
export const browsers = (state) => settings().browsers ?? state?.browsers ?? 2;

// A path with symlinks resolved as far as it exists (/tmp and /private/tmp are one place).
export function real(path) {
  let p = resolve(path);
  const rest = [];
  while (!existsSync(p) && p !== resolve(p, "..")) {
    rest.unshift(p.slice(resolve(p, "..").length + 1));
    p = resolve(p, "..");
  }
  try {
    p = realpathSync(p);
  } catch {
    // Not there: the path as given.
  }
  return resolve(p, ...rest);
}

// The item whose workspace holds this path, if any.
export function itemAt(state, path) {
  return (
    Object.values(state.items).find(
      (i) => i.worktree && isInside(path, i.worktree),
    ) ?? null
  );
}

export function isInside(path, dir) {
  const p = real(path);
  const d = real(dir);
  return p === d || p.startsWith(d + sep);
}
