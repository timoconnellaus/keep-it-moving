import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import type { IncomingMessage } from "node:http";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  ORIGIN,
  stubGoogle,
  workerSetup,
} from "./helpers/factory-i67-worker.js";

/**
 * Item i67 (#67), the CLI's side: `kim factory push` checks every file in
 * one `missing` call, and an upload that is interrupted is tried once more.
 * The CLI talks to the Worker over real HTTP, as it would in production.
 */

const exec = promisify(execFile);
beforeAll(stubGoogle);
afterAll(() => vi.unstubAllGlobals());
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const cli = new URL("../src/cli.ts", import.meta.url).pathname;
const repo = new URL("..", import.meta.url).pathname;
const example = JSON.parse(
  readFileSync(
    new URL("../docs/factory/example-state.json", import.meta.url),
    "utf8",
  ),
);

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "kim-i67-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface Seen {
  method: string;
  path: string;
}

/**
 * The Worker over HTTP. `interrupt` names requests whose connection drops
 * before an answer, as a flaky network would.
 */
async function served() {
  const s = workerSetup();
  cleanups.push(s.close);
  const seen: Seen[] = [];
  let interrupt: (request: Seen) => boolean = () => false;
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const started = serve(
      {
        fetch: async (
          request: Request,
          node: { incoming: IncomingMessage },
        ): Promise<Response> => {
          const url = new URL(request.url);
          const one = { method: request.method, path: url.pathname };
          seen.push(one);
          if (interrupt(one)) {
            node.incoming.socket.destroy();
            return new Response(null, { status: 500 });
          }
          return s.call(`${url.pathname}${url.search}`, {
            method: request.method,
            headers: request.headers,
            body:
              request.method === "GET" || request.method === "HEAD"
                ? undefined
                : request.body,
          });
        },
        hostname: "127.0.0.1",
        port: 0,
      },
      () => resolve(started),
    );
  });
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  );
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const email = "ann.i67-cli@example.com";
  const token = await s.cliToken(await s.signIn(email));
  // One machine: the CLI's own files carry over between its runs.
  const home = tempDir();
  const config = tempDir();
  const kim = async (...args: string[]) => {
    const env: Record<string, string | undefined> = {
      ...process.env,
      KEEP_IT_MOVING_URL: address,
      KEEP_IT_MOVING_TOKEN: token,
      KEEP_IT_MOVING_NO_AUTO_UPDATE: "1",
      HOME: home,
      XDG_CONFIG_HOME: config,
    };
    delete env.KEEP_IT_MOVING_CONTENT_KEY;
    delete env.CLAUDECODE;
    const { stdout } = await exec(
      process.execPath,
      ["--import", "tsx", cli, ...args],
      {
        env,
        cwd: repo,
      },
    );
    return JSON.parse(stdout);
  };
  const { id } = await kim("factory", "create", "--title", "Ann's app");
  return {
    ...s,
    seen,
    kim,
    id: id as string,
    origin: ORIGIN,
    interrupting: (rule: (request: Seen) => boolean) => {
      interrupt = rule;
    },
  };
}

/**
 * The example state with 12 of its gates' files as local files, the way an
 * engine writes it (`file` in place of `blob`). The same names and contents
 * each time.
 */
function stateWith12Files() {
  const dir = tempDir();
  const state = structuredClone(example);
  state.gates = state.gates.filter(
    (gate: { id: string }) => gate.id !== "f107-walkthrough-2",
  );
  for (const item of state.items)
    for (const entry of item.history ?? [])
      if (Array.isArray(entry.links))
        entry.links = entry.links.filter(
          (link: { gate?: string }) => link.gate !== "f107-walkthrough-2",
        );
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
  expect(n).toBe(12);
  const file = join(dir, "state.json");
  writeFileSync(file, JSON.stringify(state));
  return file;
}

const isMissing = (r: Seen) =>
  r.method === "POST" && r.path.endsWith("/blobs/missing");
const isUpload = (r: Seen) =>
  r.method === "PUT" && /\/blobs\/[^/]+$/.test(r.path);
const isState = (r: Seen) => r.method === "PUT" && r.path.endsWith("/state");

describe("i67: kim factory push", () => {
  it("given a state with 12 gate files, when it is pushed, then the CLI checks them all in one missing request and uploads each once; pushed again, it checks once and uploads none", async () => {
    const k = await served();
    const before = k.seen.length;
    const pushed = await k.kim(
      "factory",
      "push",
      k.id,
      "--file",
      stateWith12Files(),
    );
    expect(pushed).toMatchObject({ ok: true });
    const first = k.seen.slice(before);
    expect(first.filter(isMissing)).toHaveLength(1);
    expect(first.filter(isUpload)).toHaveLength(12);
    expect(new Set(first.filter(isUpload).map((r) => r.path)).size).toBe(12);
    expect(k.puts).toHaveLength(12);
    // The second time, nothing is new.
    const again = k.seen.length;
    await k.kim("factory", "push", k.id, "--file", stateWith12Files());
    const second = k.seen.slice(again);
    expect(second.filter(isMissing)).toHaveLength(1);
    expect(second.filter(isUpload)).toHaveLength(0);
    expect(second.filter(isState)).toHaveLength(1);
    expect(k.puts).toHaveLength(12);
  }, 90_000);

  it("given an upload whose connection drops once, when the state is pushed, then that file is sent again and the push succeeds", async () => {
    const k = await served();
    let dropped: string | null = null;
    k.interrupting((r) => {
      if (!isUpload(r) || dropped) return false;
      dropped = r.path;
      return true;
    });
    const before = k.seen.length;
    const pushed = await k.kim(
      "factory",
      "push",
      k.id,
      "--file",
      stateWith12Files(),
    );
    expect(pushed).toMatchObject({ ok: true });
    expect(dropped).not.toBeNull();
    const tries = k.seen.slice(before).filter((r) => r.path === dropped);
    expect(tries).toHaveLength(2);
    expect(k.puts).toHaveLength(12);
    const shown = await k.kim("factory", "show", k.id);
    expect(shown.state.gates).toHaveLength(3);
  }, 90_000);

  it("given an upload whose connection drops every time, when the state is pushed, then the file is tried twice, the push fails, and no state is sent", async () => {
    const k = await served();
    let dropped: string | null = null;
    k.interrupting((r) => {
      if (!isUpload(r)) return false;
      dropped ??= r.path;
      return r.path === dropped;
    });
    const before = k.seen.length;
    await expect(
      k.kim("factory", "push", k.id, "--file", stateWith12Files()),
    ).rejects.toThrow();
    const after = k.seen.slice(before);
    expect(after.filter((r) => r.path === dropped)).toHaveLength(2);
    expect(after.filter(isState)).toHaveLength(0);
  }, 90_000);
});
