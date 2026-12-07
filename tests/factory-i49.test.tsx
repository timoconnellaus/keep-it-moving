// Issue #49, on kim's floor: the header shows each machine-wide slot pool ("heavy: 3 running,
// 1 waiting") and the machine's sessions ("18 of 20"). End to end: the engine (factory/) runs on a
// machine with two installed projects and four `factory run` calls for three heavy slots; its
// snapshot (`factory kim push --dry-run`) goes to the hub over its HTTP API, as `kim factory
// push` sends it; the floor renders the hub's view.
//
// The hub runs on node:sqlite, which a jsdom test file can't load, so this file runs in Node and
// gives the floor a jsdom window of its own, as vitest's jsdom environment does.
//
// The factory's sandbox is macOS's sandbox-exec, which can't nest inside a session's sandbox and
// doesn't exist on Linux: a stand-in `sandbox-exec` first on the PATH drops the profile and runs
// the command.
import {
  execFileSync,
  spawn,
  spawnSync,
  type ChildProcess,
} from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { builtinEnvironments } from "vitest/runtime";
import { hubHarness } from "./helpers/harness.js";

const FACTORY = resolve("factory/factory.mjs");
const KIM_ID = "4f0c1b9e-49a0-4c49-9a49-000000000049";

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.unstubAllGlobals();
  while (cleanups.length) cleanups.pop()?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function script(file: string, body: string) {
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

/** An item as the engine's state holds it, at `station`. */
function item(id: string, station: string, worktree: string | null) {
  const at = "2026-12-04T00:00:00.000Z";
  return {
    id,
    kind: "change",
    title: `Item ${id}`,
    source: { issue: Number(id.replace(/\D/g, "")) },
    screens: false,
    mockupAgreed: false,
    builderModel: "opus",
    urgent: false,
    station,
    waiting: null,
    bounces: 0,
    ciFixes: 0,
    branch: worktree ? `factory/${id}` : null,
    worktree,
    pr: null,
    verdict: null,
    reworks: null,
    history: [
      { at, event: "queued", station: "queued" },
      ...(station === "queued"
        ? []
        : [{ at, event: "start", station: "contract" }]),
    ],
  };
}

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  close = vi.fn();
  constructor(readonly url: string) {}
}

it("shows each slot pool and the machine's sessions in the floor's header: heavy: 3 running, 1 waiting; 18 of 20", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "i49-floor-")));
  const bin = join(base, "bin");
  mkdirSync(bin);
  script(join(bin, "sandbox-exec"), 'shift 2\nexec "$@"');
  script(join(bin, "gh"), "exit 1");
  script(join(bin, "kim"), "echo '{}'");
  script(join(bin, "orca"), "echo '{}'");
  const log = join(base, "runs.log");
  const release = join(base, "release");
  writeFileSync(log, "");
  // Holds its slot until the test lets it go.
  const hold = join(base, "hold.sh");
  script(
    hold,
    `echo "+ $1" >> ${JSON.stringify(log)}\nwhile [ ! -f ${JSON.stringify(release)} ]; do sleep 0.2; done`,
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_COMMAND: join(base, "cmd", "factory"),
    FACTORY_LAUNCH_AGENTS: join(base, "agents"),
    FACTORY_NO_RETRO: "1",
  };
  for (const k of [
    "FACTORY_HOME",
    "FACTORY_SHARED",
    "FACTORY_PROJECT",
    "FACTORY_REPO",
  ])
    delete env[k];

  /** An installed project with `busy` items at build, each with its workspace. */
  function project(name: string, busy: number, config = "") {
    const root = join(base, name);
    mkdirSync(join(root, ".factory"), { recursive: true });
    writeFileSync(
      join(root, ".factory", "config.mjs"),
      `export default {
  name: ${JSON.stringify(name)},
  repo: "me/${name}",
  paths: { state: ${JSON.stringify(join(base, `${name}-state`))}, home: ${JSON.stringify(join(base, `${name}-home`))} },
  launchd: { label: "dev.factory.test-${name}" },
  ${config}
};
`,
    );
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
    const items: Record<string, ReturnType<typeof item>> = {};
    for (let n = 1; n <= busy; n++) {
      const worktree = join(base, `${name}-ws`, `i${n}`);
      mkdirSync(worktree, { recursive: true });
      items[`i${n}`] = item(`i${n}`, "build", worktree);
    }
    mkdirSync(join(base, `${name}-state`), { recursive: true });
    writeFileSync(
      join(base, `${name}-state`, "state.json"),
      JSON.stringify({
        version: 1,
        items,
        ranking: [],
        line: "running",
        parallel: 20,
      }),
    );
    const factory = (cwd: string, ...args: string[]) =>
      spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
        cwd,
        env,
        encoding: "utf8",
      });
    const installed = factory(base, "install", "--no-agent");
    expect(installed.status, installed.stderr).toBe(0);
    return { root, factory, ws: (id: string) => join(base, `${name}-ws`, id) };
  }

  project("cosx", 12);
  const kim = project(
    "kimx",
    6,
    `kim: { factory: ${JSON.stringify(KIM_ID)} },
  run: { slow: { run: ["sh", ${JSON.stringify(hold)}], slot: "heavy" } },`,
  );
  for (const args of [
    ["slots", "heavy", "3"],
    ["sessions", "20"],
  ]) {
    const r = kim.factory(base, ...args);
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
  }

  // Four sessions ask for a heavy slot: three run, one waits.
  const runs: ChildProcess[] = ["i1", "i2", "i3", "i4"].map((id) =>
    spawn(
      process.execPath,
      [FACTORY, "run", "slow", id, "--project", kim.root],
      {
        cwd: kim.ws(id),
        env,
        stdio: "ignore",
        detached: true,
      },
    ),
  );
  cleanups.push(() => {
    writeFileSync(release, "");
    for (const r of runs)
      try {
        process.kill(-r.pid!, "SIGKILL");
      } catch {
        // Gone already.
      }
  });

  // The hub, and the factory the engine pushes to.
  const harness = hubHarness();
  cleanups.push(() => harness.sql.close());
  const call = async (method: string, url: string, payload?: unknown) =>
    harness.app.inject({ method, url, payload });
  const created = await call("POST", "/api/sessions/factories", {
    title: "kimx",
    origin: { projectKey: "github.com/me/kimx" },
  });
  expect(created.statusCode).toBe(200);
  const id = created.json().id as string;

  // A window for the floor, then the floor.
  const dom = await builtinEnvironments.jsdom.setup(globalThis, {
    jsdom: { url: "http://localhost/" },
  });
  cleanups.push(() => void dom.teardown(globalThis));
  const { cleanup, render } = await import("@testing-library/react");
  const { Floor } = await import("../src/web/factory/Floor.js");
  cleanups.unshift(cleanup);
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

  const words = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
  let seen = "";
  const until = Date.now() + 40_000;
  for (;;) {
    const started = readFileSync(log, "utf8").split("\n").filter(Boolean);
    const dry = kim.factory(base, "kim", "push", "--dry-run");
    expect(dry.status, dry.stderr).toBe(0);
    const pushed = await call(
      "PUT",
      `/api/sessions/factories/${id}/state`,
      JSON.parse(dry.stdout),
    );
    expect(pushed.statusCode, pushed.body).toBe(200);
    const view = (await call("GET", `/api/browser/factories/${id}`)).json();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => ({
        ok: true,
        status: 200,
        json: async () =>
          String(url).includes("/factories/")
            ? structuredClone(view)
            : { email: "owner@example.com", name: "Owner" },
      })),
    );
    render(<Floor factory={id} />);
    await vi
      .waitFor(() => expect(words()).toMatch(/18 of 20/), {
        timeout: 3_000,
      })
      .catch(() => undefined);
    seen = words();
    cleanup();
    if (
      started.length === 3 &&
      /heavy: 3 running, 1 waiting/.test(seen) &&
      /18 of 20/.test(seen)
    )
      break;
    if (Date.now() > until) break;
    await sleep(500);
  }
  expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toHaveLength(3);
  expect(seen).toMatch(/heavy: 3 running, 1 waiting/);
  expect(seen).toMatch(/18 of 20/);

  writeFileSync(release, "");
  await Promise.all(
    runs.map(
      (r) =>
        new Promise((done) =>
          r.exitCode !== null ? done(null) : r.on("exit", done),
        ),
    ),
  );
}, 120_000);
