import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hubHarness } from "./helpers/harness.js";
import { serveHarness } from "./helpers/serve.js";

/**
 * i46, end to end: `kim factory relay` over real HTTP, with kim slow to name
 * the factory's key, so the first turn ends before the relay knows its
 * factory. The owner still sees that stop's snapshot in kim.
 */

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const tsx = new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url)
  .pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;
const fake = new URL("./helpers/fakeClaude.mjs", import.meta.url).pathname;
const example = JSON.parse(
  readFileSync(
    new URL("../docs/factory/example-state.json", import.meta.url),
    "utf8",
  ),
);

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "kim-relay-i46-cli-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const turnEnded = (out: string, text: string) =>
  out
    .split("\n")
    .filter(Boolean)
    .some((line) => {
      try {
        const message = JSON.parse(line);
        return message.type === "result" && message.result === text;
      } catch {
        return false;
      }
    });

describe("kim factory relay, when kim is slow to be reached (i46)", () => {
  it("given the first turn ends before the relay knows its factory, when kim answers, then the owner sees that stop with a snapshot of its lines, and a later stop gets its own", async () => {
    const harness = hubHarness();
    const snapshots = new Map<string, Uint8Array>();
    // kim is slow: the factory's key is held until the first turn is over.
    let release!: () => void;
    const released = new Promise<void>((done) => (release = done));
    let held = 0;
    const server = await serveHarness(harness, async (request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/snapshot") && request.method === "PUT") {
        snapshots.set(path, new Uint8Array(await request.arrayBuffer()));
        return Response.json({ ok: true });
      }
      if (path.endsWith("/grant")) {
        held++;
        await released;
      }
      return harness.app.fetch(request);
    });
    cleanups.push(async () => {
      release();
      await server.close();
      setTimeout(() => harness.sql.close(), 3_000).unref();
    });
    const id = (
      await harness.app.inject({
        method: "POST",
        url: "/api/sessions/factories",
        payload: { title: "Kim" },
      })
    ).json().id as string;
    await harness.app.inject({
      method: "PUT",
      url: `/api/sessions/factories/${id}/state`,
      payload: {
        ...example,
        gates: [],
        items: example.items.map((item: Record<string, unknown>) => ({
          ...item,
          waiting: null,
        })),
      },
    });

    const child = spawn(
      process.execPath,
      [
        tsx,
        cli,
        "factory",
        "relay",
        id,
        "--item",
        "F-112",
        "--role",
        "builder",
        "--title",
        "Build it",
        "--",
        process.execPath,
        fake,
        "--session-id",
        "s-i46",
        "--replay-user-messages",
      ],
      {
        env: {
          ...process.env,
          KEEP_IT_MOVING_URL: server.address,
          KEEP_IT_MOVING_TOKEN: "test",
          KEEP_IT_MOVING_NO_AUTO_UPDATE: "1",
          HOME: tempDir(),
          XDG_CONFIG_HOME: tempDir(),
          KEEP_IT_MOVING_CONTENT_KEY: "",
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    cleanups.push(() => void child.kill());
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk));
    let err = "";
    child.stderr.on("data", (chunk: Buffer) => (err += chunk));
    const user = (text: string) =>
      child.stdin.write(
        `${JSON.stringify({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, session_id: "" })}\n`,
      );
    const view = async () =>
      (
        await harness.app.inject({
          method: "GET",
          url: `/api/browser/factories/${id}`,
        })
      ).json();
    const snapshotPath = `/api/sessions/factories/${id}/sessions/s-i46/snapshot`;

    // the first turn ends while kim is still being reached.
    user("hello");
    await vi.waitFor(
      () => expect(turnEnded(out, "You said: hello")).toBe(true),
      {
        timeout: 20_000,
        interval: 50,
      },
    );
    await vi.waitFor(() => expect(held).toBeGreaterThan(0), {
      timeout: 20_000,
      interval: 50,
    });
    expect(snapshots.size).toBe(0);
    release();

    // once kim is reached, the owner sees the stop and its snapshot.
    await vi.waitFor(
      async () =>
        expect((await view()).sessions[0]).toMatchObject({
          id: "s-i46",
          state: "stopped",
          connected: true,
          lastMessage: "You said: hello",
          snapshot: { lines: 4 },
        }),
      { timeout: 20_000, interval: 100 },
    );
    const first = gunzipSync(snapshots.get(snapshotPath)!).toString("utf8");
    expect(first).toContain("You said: hello");
    expect(first.split("\n").filter(Boolean)).toHaveLength(4);

    // a later stop gets its own snapshot.
    user("again");
    await vi.waitFor(
      async () =>
        expect((await view()).sessions[0]).toMatchObject({
          state: "stopped",
          lastMessage: "You said: again",
          snapshot: { lines: 7 },
        }),
      { timeout: 20_000, interval: 100 },
    );
    const second = gunzipSync(snapshots.get(snapshotPath)!).toString("utf8");
    expect(second).toContain("You said: hello");
    expect(second).toContain("You said: again");

    child.stdin.end();
    const code = await new Promise((done) => child.on("exit", done));
    expect(code).toBe(0);
    expect(err).toBe("");
    for (const line of out.split("\n").filter(Boolean))
      expect(() => JSON.parse(line)).not.toThrow();
  }, 90_000);
});
