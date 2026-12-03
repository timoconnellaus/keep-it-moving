import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { hubHarness } from "./helpers/harness.js";
import { serveHarness } from "./helpers/serve.js";

const exec = promisify(execFile);
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const tsx = new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url)
  .pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;
const repo = new URL("..", import.meta.url).pathname;
const example = JSON.parse(
  readFileSync(
    new URL("../docs/factory/example-state.json", import.meta.url),
    "utf8",
  ),
);

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "kim-factory-test-"));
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

/**
 * The example state with its gates' files as local files, the way an
 * engine writes it: `file` in place of `blob`.
 */
function stateWithFiles() {
  const dir = tempDir();
  const state = structuredClone(example);
  let n = 0;
  for (const gate of state.gates) {
    for (const part of gate.video?.parts ?? [])
      for (const video of part.videos) {
        const name = `part-${part.id}-${video.width}-${n++}.mp4`;
        writeFileSync(join(dir, name), `video ${name}`);
        delete video.blob;
        video.file = name;
      }
    for (const round of gate.mockup?.rounds ?? [])
      for (const option of round.options) {
        const name = `round-${round.round}-${option.id}-${n++}.html`;
        writeFileSync(
          join(dir, name),
          `<!doctype html><h1>${option.title}</h1>`,
        );
        delete option.blob;
        option.file = name;
      }
  }
  const file = join(dir, "state.json");
  writeFileSync(file, JSON.stringify(state));
  return file;
}

describe("kim factory", () => {
  it("creates, pushes with files, and waits for the owner's events", async () => {
    const { harness, kim } = await served();
    const created = await kim(null, "factory", "create", "--title", "Kim");
    expect(created).toMatchObject({ title: "Kim", created: true });
    const id = created.id as string;
    // In its repo, the factory needs no name.
    expect((await kim(null, "factory", "create")).id).toBe(id);
    const pushed = await kim(
      null,
      "factory",
      "push",
      "--file",
      stateWithFiles(),
    );
    expect(pushed).toMatchObject({ ok: true, waiting: 3 });
    expect(harness.blobs.size).toBe(16);
    // Pushing again uploads nothing new.
    await kim(null, "factory", "push", id, "--file", stateWithFiles());
    expect(harness.blobs.size).toBe(16);
    const shown = await kim(null, "factory", "show", id);
    expect(shown.state.gates[0].video.parts[0].videos[0].blob).toMatch(
      /^[A-Za-z0-9_-]{32}$/,
    );
    await harness.app.inject({
      method: "POST",
      url: `/api/browser/factories/${id}/ranking`,
      payload: { stages: ["86"] },
    });
    const waited = await kim(null, "factory", "wait", id);
    expect(waited.events).toMatchObject([{ type: "ranking.changed" }]);
    expect((await kim(null, "factory", "ranking", id)).stages[0]).toBe("86");
    const quiet = await kim(
      null,
      "factory",
      "wait",
      id,
      "--ack",
      String(waited.cursor),
      "--timeout",
      "300",
    );
    expect(quiet).toEqual({ factory: id, cursor: waited.cursor, events: [] });
  }, 60_000);

  it("seals the state, the files and the owner's words in an encrypted account", async () => {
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
      "Secret factory",
    );
    expect(kid).toMatch(/^[A-Za-z0-9_-]{11}$/);
    await kim(account, "factory", "push", id, "--file", stateWithFiles());
    const stored = JSON.stringify(harness.sql.all("SELECT * FROM factories"));
    expect(stored).not.toContain("Secret factory");
    expect(stored).not.toContain("Quote templates");
    for (const { bytes } of harness.blobs.values())
      expect(sealedBlobKid(bytes)).toBe(kid);
    const shown = await kim(account, "factory", "show", id);
    expect(shown.title).toBe("Secret factory");
    expect(shown.state.items[0].title).toBe("Quote templates: list and editor");
    await kim(account, "factory", "stop", id, "--reason", "Main is red");
    const { events } = await kim(account, "factory", "wait", id);
    expect(events).toMatchObject([
      { type: "line.stopped", payload: { reason: "Main is red" } },
    ]);
  }, 60_000);
});
