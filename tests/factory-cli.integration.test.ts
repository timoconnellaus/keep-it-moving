import { execFile } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
  const kimWith = async (
    extra: Record<string, string>,
    account: AccountKey | null,
    ...args: string[]
  ) => {
    const env: Record<string, string | undefined> = {
      ...process.env,
      ...extra,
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
  const kim = (account: AccountKey | null, ...args: string[]) =>
    kimWith({}, account, ...args);
  return { harness, kim, kimWith };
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
  it("registers its webhook once: again updates the repo's hook, not adds one", async () => {
    const { kim, kimWith } = await served();
    const { id } = await kim(null, "factory", "create", "--title", "Kim");
    // A stand-in gh: the repo's hooks in a file, and every call logged.
    const bin = tempDir();
    const hooks = join(bin, "hooks.json");
    const calls = join(bin, "calls.log");
    writeFileSync(hooks, "[]");
    writeFileSync(calls, "");
    writeFileSync(
      join(bin, "gh"),
      `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const input = args.includes("--input") ? fs.readFileSync(0, "utf8") : "";
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, input: input ? JSON.parse(input) : null }) + "\\n");
const hooks = JSON.parse(fs.readFileSync(${JSON.stringify(hooks)}, "utf8"));
const method = args[args.indexOf("-X") + 1];
const save = () => fs.writeFileSync(${JSON.stringify(hooks)}, JSON.stringify(hooks));
const config = (body) => ({ url: body.config.url, content_type: "json" });
if (args.indexOf("-X") < 0) { console.log(JSON.stringify(hooks)); process.exit(0); }
const body = JSON.parse(input);
if (method === "POST") {
  const hook = { id: hooks.length + 1, events: body.events, config: config(body) };
  hooks.push(hook); save(); console.log(JSON.stringify(hook));
} else {
  const hook = hooks.find((h) => args[1].endsWith("/hooks/" + h.id));
  hook.events = body.events; hook.config = config(body); save(); console.log(JSON.stringify(hook));
}
`,
    );
    chmodSync(join(bin, "gh"), 0o755);
    const env = { PATH: `${bin}:${process.env.PATH}` };
    const register = () =>
      kimWith(
        env,
        null,
        "factory",
        "webhook",
        id,
        "--register",
        "--repo",
        "me/app",
      );
    const first = await register();
    expect(first.registered).toEqual({ repo: "me/app", hookId: 1 });
    const second = await register();
    expect(second.registered).toEqual({ repo: "me/app", hookId: 1 });
    const repoHooks = JSON.parse(readFileSync(hooks, "utf8"));
    expect(repoHooks).toEqual([
      {
        id: 1,
        events: ["workflow_run", "pull_request", "push"],
        config: { url: second.url, content_type: "json" },
      },
    ]);
    const sent = readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(sent.at(-1).args.slice(0, 3)).toEqual([
      "api",
      "repos/me/app/hooks/1",
      "-X",
    ]);
    expect(sent.at(-1).input.config.secret).toBe(second.secret);
  }, 30_000);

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
