import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  lockAccountKey,
  newAccountKey,
  newRecoveryCode,
  newSalt,
  sealedBlobKid,
  toBase64Url,
  type AccountKey,
} from "../src/shared/crypto.js";
import { ARTIFACT_MAX_BYTES } from "../src/shared/schema.js";
import { FactorySnapshotSchema } from "../src/shared/factory.js";
import { hubHarness } from "./helpers/harness.js";
import { serveHarness } from "./helpers/serve.js";

// Item i23: a page per stage. A stage's spec goes to kim as a text/markdown file, uploaded once
// and sealed in an encrypted account; a stage carries its summary, its spec, its address on
// GitHub and each step's item, and a push with 85 stages and their summaries still fits.

const exec = promisify(execFile);
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const tsx = new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url)
  .pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;
const repo = new URL("..", import.meta.url).pathname;
const engine = new URL("../factory/kim.mjs", import.meta.url).href;

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "kim-factory-i23-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function served() {
  const harness = hubHarness();
  const server = await serveHarness(harness);
  cleanups.push(async () => {
    await server.close();
    setTimeout(() => harness.sql.close(), 3_000).unref();
  });
  const kim = async (account: AccountKey | null, ...args: string[]) => {
    const env: Record<string, string | undefined> = {
      ...process.env,
      KEEP_IT_MOVING_URL: server.address,
      KEEP_IT_MOVING_TOKEN: "test",
      KEEP_IT_MOVING_NO_AUTO_UPDATE: "1",
      HOME: tempDir(),
      XDG_CONFIG_HOME: tempDir(),
    };
    delete env.KEEP_IT_MOVING_CONTENT_KEY;
    delete env.CLAUDECODE;
    if (account) env.KEEP_IT_MOVING_CONTENT_KEY = toBase64Url(account.pkcs8);
    const { stdout } = await exec(process.execPath, [tsx, cli, ...args], {
      env,
      cwd: repo,
    });
    return JSON.parse(stdout);
  };
  return { harness, kim };
}

const SUMMARY = "Stage 44 gives a business its whole price list.";

// The 185 KB spec of stage 44, and a snapshot naming it as the engine writes it.
function stage44(dir: string) {
  const spec = join(dir, "44-big.md");
  writeFileSync(
    spec,
    `# Stage 44: Big\n\n## Goal\n\n${SUMMARY}\n\n## Detail\n\n${"A line of the spec.\n".repeat(9_500)}`,
  );
  return {
    id: "44",
    title: "Stage 44: Big",
    state: "in-progress",
    finishedAt: null,
    summary: SUMMARY,
    spec: { file: spec, contentType: "text/markdown" },
    url: "https://github.com/me/my-app/blob/main/docs/stages/44-big.md",
    steps: [
      {
        id: "1",
        title: "The price list",
        state: "built",
        note: null,
        item: "i31",
      },
      {
        id: "2",
        title: "Its words",
        state: "not-built",
        note: null,
        item: null,
      },
    ],
    notes: [],
  };
}

function snapshotFile(stages: unknown[]) {
  const dir = tempDir();
  const file = join(dir, "state.json");
  writeFileSync(
    file,
    JSON.stringify({
      stations: [
        { id: "build", label: "Build", terminal: false },
        { id: "done", label: "Done", terminal: true },
      ],
      line: { state: "running" },
      items: [],
      stages,
      gates: [],
    }),
  );
  return { dir, file };
}

describe("a stage's page data", () => {
  it("Given stage 44's spec (185 KB), when the engine pushes twice with it unchanged, then both snapshots carry the same text/markdown blob, uploaded once", async () => {
    const { harness, kim } = await served();
    const { id } = await kim(null, "factory", "create", "--title", "Specs");
    const dir = tempDir();
    const first = snapshotFile([stage44(dir)]);
    await kim(null, "factory", "push", id, "--file", first.file);
    const once = (await kim(null, "factory", "show", id)).state.stages[0];
    expect(once.spec).toEqual({
      blob: expect.stringMatching(/^[A-Za-z0-9_-]{32}$/),
      contentType: "text/markdown",
    });
    expect(harness.blobs.size).toBe(1);
    expect([...harness.blobs.values()][0]!.contentType).toBe("text/markdown");

    await kim(null, "factory", "push", id, "--file", first.file);
    const twice = (await kim(null, "factory", "show", id)).state.stages[0];
    expect(twice.spec.blob).toBe(once.spec.blob);
    expect(harness.blobs.size).toBe(1);

    // The stage keeps what its page shows.
    expect(twice.summary).toBe(SUMMARY);
    expect(twice.url).toBe(
      "https://github.com/me/my-app/blob/main/docs/stages/44-big.md",
    );
    expect(
      twice.steps.map((s: { id: string; item: string | null }) => [
        s.id,
        s.item,
      ]),
    ).toEqual([
      ["1", "i31"],
      ["2", null],
    ]);
  }, 60_000);

  it("Given an encrypted account, when the engine pushes stage 44, then its spec's blob is sealed and its summary isn't stored in the clear", async () => {
    const { harness, kim } = await served();
    const account = await newAccountKey();
    const salt = newSalt();
    harness.store.setAccountKey(account.publicKey, account.fingerprint, [
      {
        id: "recovery-1",
        method: "recovery",
        salt: toBase64Url(salt),
        wrapped: await lockAccountKey(
          account,
          "recovery",
          newRecoveryCode().secret,
          salt,
        ),
      },
    ]);
    const { id, kid } = await kim(
      account,
      "factory",
      "create",
      "--title",
      "Secret specs",
    );
    const { file } = snapshotFile([stage44(tempDir())]);
    await kim(account, "factory", "push", id, "--file", file);
    expect(harness.blobs.size).toBe(1);
    for (const { bytes } of harness.blobs.values())
      expect(sealedBlobKid(bytes)).toBe(kid);
    const stored = JSON.stringify(harness.sql.all("SELECT * FROM factories"));
    expect(stored).not.toContain(SUMMARY);
    const shown = (await kim(account, "factory", "show", id)).state.stages[0];
    expect(shown.summary).toBe(SUMMARY);
    expect(shown.spec.contentType).toBe("text/markdown");
  }, 60_000);

  it("Given a project whose stages.read sends none of the new fields, when the engine pushes 85 stages with their summaries, then the snapshot validates, is under 1.9 MB, and the push succeeds", async () => {
    const root = tempDir();
    mkdirSync(join(root, "docs/stages"), { recursive: true });
    const goal = `${"A business gets a thing it needs. ".repeat(44)}`.trim();
    expect(goal.length).toBeGreaterThan(1_400);
    const stages = Array.from({ length: 85 }, (_, n) => {
      const number = n + 1;
      const file = `docs/stages/${number}-stage.md`;
      writeFileSync(
        join(root, file),
        `# Stage ${number}\n\n## Goal\n\n${goal}\n\n## Steps\n\n1. One.\n2. Two.\n`,
      );
      return {
        stage: number,
        name: `Stage number ${number}`,
        file,
        built: number % 3 === 0 ? 2 : 1,
        total: 2,
        next: [],
        steps: [
          { id: 1, state: "built", text: "One.", needs: [] },
          {
            id: 2,
            state: number % 3 === 0 ? "built" : "not built",
            text: "Two.",
            needs: [],
          },
        ],
      };
    });
    const { toSnapshot } = (await import(engine)) as {
      toSnapshot: (state: unknown, options: unknown) => unknown;
    };
    const snapshot = toSnapshot(
      { items: {}, gates: {}, line: "running" },
      {
        plan: { stages, ranking: [], pulls: {} },
        repo: "me/my-app",
        mainBranch: "main",
        root,
      },
    );
    // The engine names each spec as a file for the push to upload; the push turns it into a
    // blob id (as it does for gate files), so the schema is checked after that same step.
    const raw = snapshot as {
      stages: Array<{ spec: { file: string; contentType: string } | null }>;
    };
    for (const s of raw.stages)
      expect(s.spec?.contentType).toBe("text/markdown");
    expect(raw.stages.map((s) => s.spec?.file).sort()).toEqual(
      stages.map((s) => join(root, s.file)).sort(),
    );
    const uploaded = {
      ...raw,
      stages: raw.stages.map((s) => ({
        ...s,
        spec: s.spec
          ? { blob: "b".repeat(32), contentType: s.spec.contentType }
          : null,
      })),
    };
    const parsed = FactorySnapshotSchema.parse(uploaded);
    expect(parsed.stages).toHaveLength(85);
    expect(parsed.stages.filter((s) => s.state === "finished")).toHaveLength(
      28,
    );
    for (const s of parsed.stages as Array<{ summary?: string | null }>)
      expect(s.summary?.trim()).toBe(goal);
    expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThan(
      ARTIFACT_MAX_BYTES,
    );

    const { kim } = await served();
    const { id } = await kim(null, "factory", "create", "--title", "Many");
    const file = join(root, "state.json");
    writeFileSync(file, JSON.stringify(snapshot));
    const pushed = await kim(null, "factory", "push", id, "--file", file);
    expect(pushed).toMatchObject({ ok: true });
    const shown = await kim(null, "factory", "show", id);
    expect(shown.state.stages).toHaveLength(85);
  }, 60_000);
});
