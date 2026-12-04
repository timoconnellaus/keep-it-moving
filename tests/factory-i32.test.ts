import { afterEach, describe, expect, it } from "vitest";
import { FactorySnapshotSchema } from "../src/shared/factory.js";
import { hubHarness } from "./helpers/harness.js";

// Item i32 (issue #32): a merged item waits for the owner's Deploy. The engine's snapshot gains
// `deploy: { waiting: [ids], running, last: { at, ok, sha } }`, which kim keeps and shows the
// floor's banner from. (The Deploy button and its `deploy.requested` event are acted out in the
// floor's journey.)

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

const at = "2026-12-04T09:30:00.000Z";
const item = (id: string, title: string) => ({
  id,
  title,
  kind: "change",
  station: "deployable",
  updatedAt: at,
  pr: { number: Number(id.slice(1)), url: null, state: "merged" as const },
});

const snapshot = (deploy: unknown) => ({
  stations: [
    { id: "build", label: "Build" },
    { id: "merge", label: "Merge" },
    { id: "deployable", label: "Deployable" },
    { id: "done", label: "Done", terminal: true },
  ],
  line: { state: "running", since: at },
  items: [
    item("i41", "Search the plans"),
    item("i42", "Undo a deleted comment"),
  ],
  deploy,
});

const DEPLOY = {
  waiting: ["i41", "i42"],
  running: false,
  last: { at, ok: false, sha: "a41a41a41a41a41a41a41a41a41a41a41a41a41a" },
};

describe("the deploy in a factory's snapshot", () => {
  it("1. Given a snapshot with items waiting to deploy, when it is read, then the deploy is kept whole", () => {
    const parsed = FactorySnapshotSchema.parse(snapshot(DEPLOY));
    expect(parsed.deploy).toEqual(DEPLOY);
    expect(parsed.stations.map((s) => s.id)).toContain("deployable");
  });

  it("2. Given a deploy running that never ran before, when it is read, then it is running with no last result", () => {
    const parsed = FactorySnapshotSchema.parse(
      snapshot({ waiting: ["i41"], running: true, last: null }),
    );
    expect(parsed.deploy).toEqual({
      waiting: ["i41"],
      running: true,
      last: null,
    });
  });

  it("3. Given the engine pushes a snapshot with a deploy, when the owner opens the factory, then its view has the deploy", async () => {
    const harness = hubHarness();
    cleanups.push(() => harness.sql.close());
    const { app } = harness;
    const created = await app.inject({
      method: "POST",
      url: "/api/sessions/factories",
      payload: {
        title: "Deploys",
        origin: { projectKey: "github.com/me/i32" },
      },
    });
    expect(created.statusCode).toBe(200);
    const id = created.json().id as string;
    const pushed = await app.inject({
      method: "PUT",
      url: `/api/sessions/factories/${id}/state`,
      payload: snapshot(DEPLOY),
    });
    expect(pushed.statusCode).toBe(200);
    const view = (
      await app.inject({ method: "GET", url: `/api/browser/factories/${id}` })
    ).json();
    expect(view.state.deploy).toEqual(DEPLOY);
  });
});
