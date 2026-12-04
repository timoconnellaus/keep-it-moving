import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { FactoryView } from "../src/shared/factory.js";
import { LineBar, machineLine } from "../src/web/factory/parts.js";
import { hubHarness } from "./helpers/harness.js";

// Issue #49: the floor's line bar shows the machine every project shares: each slot pool's runs
// and waits, and the sessions every project works against the machine's cap. The snapshot is the
// engine's own (factory/kim.mjs), read from a made-up engine home, pushed through the hub.
// It runs in node: the hub harness needs node:sqlite, which a jsdom test can't load on CI's
// Node 22, so the bar is rendered with react-dom/server and read as text.

type ToSnapshot = (
  state: unknown,
  options: { plan: { stages: []; ranking: []; pulls: object } },
) => unknown;

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

const busy = (n: number, prefix: string) =>
  Object.fromEntries(
    Array.from({ length: n }, (_, k) => [
      `${prefix}${k}`,
      {
        id: `${prefix}${k}`,
        kind: "change",
        title: `Item ${k}`,
        source: { issue: k + 1 },
        station: "build",
        history: [{ at: "2026-12-04T01:00:00Z", event: "start" }],
      },
    ]),
  );

/** An engine home: heavy at 3, all held, one run waiting; another project with 10 busy. */
function engineHome(): { home: string; state: object } {
  const base = mkdtempSync(join(tmpdir(), "machine-"));
  const home = join(base, "engine");
  const heavy = join(home, "heavy-slots");
  mkdirSync(heavy, { recursive: true });
  // Held by this process, which is alive.
  for (const n of [0, 1, 2])
    writeFileSync(
      join(heavy, `slot-${n}`),
      JSON.stringify({ pid: process.pid, label: `run ${n}` }),
    );
  writeFileSync(
    join(heavy, `waiting-${process.pid}`),
    JSON.stringify({ pid: process.pid, label: "the fourth" }),
  );
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({ slots: { browser: 2, heavy: 3 }, sessions: 20 }),
  );
  const other = join(base, "other-state");
  mkdirSync(other, { recursive: true });
  writeFileSync(
    join(other, "state.json"),
    JSON.stringify({ version: 1, items: busy(10, "c") }),
  );
  writeFileSync(
    join(home, "projects.json"),
    JSON.stringify({
      projects: { other: { name: "other", root: base, state: other } },
    }),
  );
  return {
    home,
    state: {
      version: 1,
      items: busy(8, "k"),
      ranking: [],
      line: "running",
      parallel: 10,
    },
  };
}

describe("the machine on the floor", () => {
  it("shows each pool's runs and waits, and the machine's sessions, from the engine's snapshot", async () => {
    const { home, state } = engineHome();
    const before = process.env.FACTORY_ENGINE_HOME;
    process.env.FACTORY_ENGINE_HOME = home;
    cleanups.push(() => {
      if (before === undefined) delete process.env.FACTORY_ENGINE_HOME;
      else process.env.FACTORY_ENGINE_HOME = before;
    });
    const engine = resolve("factory/kim.mjs");
    const { toSnapshot } = (await import(engine)) as {
      toSnapshot: ToSnapshot;
    };
    const snapshot = toSnapshot(state, {
      plan: { stages: [], ranking: [], pulls: {} },
    });

    const harness = hubHarness();
    cleanups.push(() => harness.sql.close());
    const call = (method: string, url: string, payload?: unknown) =>
      harness.app.inject({ method, url, payload });
    const created = await call("POST", "/api/sessions/factories", {
      title: "Keep it moving",
      origin: { projectKey: "github.com/example/kim" },
    });
    const id = created.json().id as string;
    expect(
      (await call("PUT", `/api/sessions/factories/${id}/state`, snapshot))
        .statusCode,
    ).toBe(200);
    const view = (
      await call("GET", `/api/browser/factories/${id}`)
    ).json() as FactoryView;

    expect(view.state?.machine?.pools).toContainEqual({
      name: "heavy",
      size: 3,
      running: 3,
      waiting: 1,
    });
    expect(view.state?.machine?.sessions).toEqual({ busy: 18, max: 20 });
    const html = renderToStaticMarkup(<LineBar view={view} />);
    expect(html).toMatch(/<section[^>]*aria-label="The line"/);
    const bar = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(bar).toContain("heavy: 3 running, 1 waiting");
    expect(bar).toContain("Sessions 18 of 20 on this machine");
    expect(bar).toContain("browser: none running");
  });

  it("words a pool with nobody waiting, and says nothing when the engine sent no machine", () => {
    expect(
      machineLine({
        pools: [
          { name: "browser", size: 2, running: 2, waiting: 0 },
          { name: "heavy", size: 3, running: 0, waiting: 0 },
        ],
        sessions: null,
      }),
    ).toBe("browser: 2 running · heavy: none running");
    expect(machineLine(null)).toBeNull();
  });
});
