import { execFile } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { hubHarness } from "./helpers/harness.js";
import { serveHarness } from "./helpers/serve.js";

// i67: `kim factory push` asks which files are missing in one request, keeps
// their hashes between pushes, and sends an upload cut off once again.

const exec = promisify(execFile);
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const cli = new URL("../src/cli.ts", import.meta.url).pathname;
const repo = new URL("..", import.meta.url).pathname;

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "kim-i67-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Every file under a folder, by its name.
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [name];
  });
}

// The hub over HTTP, each request recorded; `refuseFirstPut` cuts the first upload off.
async function served(options: { refuseFirstPut?: boolean } = {}) {
  const harness = hubHarness();
  const requests: Array<{ method: string; path: string }> = [];
  let refused = false;
  const server = await serveHarness(harness, async (request) => {
    const path = new URL(request.url).pathname;
    requests.push({ method: request.method, path });
    if (
      options.refuseFirstPut &&
      !refused &&
      request.method === "PUT" &&
      path.includes("/blobs/")
    ) {
      refused = true;
      return Response.json(
        { error: "Can't read from request stream" },
        { status: 500 },
      );
    }
    return harness.app.fetch(request);
  });
  cleanups.push(async () => {
    await server.close();
    setTimeout(() => harness.sql.close(), 3_000).unref();
  });
  const home = tempDir();
  const kim = async (...args: string[]) => {
    const env: Record<string, string | undefined> = {
      ...process.env,
      KEEP_IT_MOVING_URL: server.address,
      KEEP_IT_MOVING_TOKEN: "test",
      KEEP_IT_MOVING_NO_AUTO_UPDATE: "1",
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
    };
    delete env.KEEP_IT_MOVING_CONTENT_KEY;
    delete env.CLAUDECODE;
    // tsx as a loader: no IPC socket, which a sandbox may not allow.
    const { stdout } = await exec(
      process.execPath,
      ["--import", "tsx", cli, ...args],
      { env, cwd: repo },
    );
    return JSON.parse(stdout);
  };
  return { harness, kim, requests, home };
}

// A walkthrough gate whose six parts have two videos each: twelve files.
function gateWithTwelveFiles() {
  const dir = tempDir();
  const parts = Array.from({ length: 6 }, (_, n) => ({
    id: String(n + 1),
    title: `Part ${n + 1}`,
    seconds: 10,
    scenes: [{ at: 0, text: "Opens the list" }],
    videos: ["desktop", "phone"].map((width) => {
      const name = `part-${n + 1}-${width}.mp4`;
      writeFileSync(join(dir, name), `video ${name}`);
      return {
        width,
        px: width === "desktop" ? 1280 : 390,
        file: name,
        seconds: 10,
      };
    }),
  }));
  const gate = {
    id: "i67-walkthrough",
    item: "F-112",
    type: "video",
    title: "Files stream",
    status: "open",
    openedAt: "2026-12-04T00:00:00Z",
    closedAt: null,
    round: 1,
    summary: "Twelve videos.",
    video: { parts },
  };
  const file = join(dir, "gate.json");
  writeFileSync(file, JSON.stringify(gate));
  return file;
}

const missingCalls = (requests: Array<{ method: string; path: string }>) =>
  requests.filter(
    ({ method, path }) => method === "POST" && path.endsWith("/blobs/missing"),
  );
const uploads = (requests: Array<{ method: string; path: string }>) =>
  requests.filter(
    ({ method, path }) =>
      method === "PUT" && /\/blobs\/[A-Za-z0-9_-]{32}$/.test(path),
  );

describe("kim factory push's files", () => {
  it("asks once which of a push's files are missing, and keeps their hashes", async () => {
    const { harness, kim, requests, home } = await served();
    const { id } = await kim("factory", "create", "--title", "Files");
    const gate = gateWithTwelveFiles();
    // The state's push: its gates' 16 files, in one question.
    const dir = tempDir();
    const state = JSON.parse(
      readFileSync(join(repo, "docs/factory/example-state.json"), "utf8"),
    );
    let n = 0;
    for (const each of state.gates)
      for (const option of [
        ...(each.video?.parts ?? []).flatMap(
          (part: { videos: unknown[] }) => part.videos,
        ),
        ...(each.mockup?.rounds ?? []).flatMap(
          (round: { options: unknown[] }) => round.options,
        ),
      ] as Array<{ blob?: string; file?: string; contentType?: string }>) {
        const name = `file-${n++}.${option.contentType === "text/html" ? "html" : "mp4"}`;
        writeFileSync(join(dir, name), `file ${name}`);
        delete option.blob;
        option.file = name;
      }
    writeFileSync(join(dir, "state.json"), JSON.stringify(state));
    requests.length = 0;
    await kim("factory", "push", id, "--file", join(dir, "state.json"));
    expect(missingCalls(requests)).toHaveLength(1);
    expect(uploads(requests)).toHaveLength(16);
    // A gate's 12 files: one question too.
    requests.length = 0;
    await kim("factory", "gate", id, "--file", gate);
    expect(missingCalls(requests)).toHaveLength(1);
    expect(uploads(requests)).toHaveLength(12);
    expect(harness.blobs.size).toBe(28);
    // Their hashes are kept, by each file's size and time.
    expect(filesUnder(home)).toContain("factory-file-hashes.json");
    // Again: one question, nothing sent.
    requests.length = 0;
    await kim("factory", "gate", id, "--file", gate);
    expect(missingCalls(requests)).toHaveLength(1);
    expect(uploads(requests)).toHaveLength(0);
  }, 60_000);

  it("sends an upload that was cut off once more, and it lands", async () => {
    const { harness, kim, requests } = await served({ refuseFirstPut: true });
    const { id } = await kim("factory", "create", "--title", "Files");
    const dir = tempDir();
    const file = join(dir, "walkthrough.mp4");
    writeFileSync(file, "a walkthrough");
    requests.length = 0;
    const { files } = await kim("factory", "upload", id, file);
    expect(files).toMatchObject([{ uploaded: true }]);
    expect(uploads(requests)).toHaveLength(2);
    expect(harness.blobs.size).toBe(1);
  }, 60_000);
});
