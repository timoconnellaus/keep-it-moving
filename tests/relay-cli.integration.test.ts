import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hubHarness } from "./helpers/harness.js";
import { serveHarness } from "./helpers/serve.js";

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
  const dir = mkdtempSync(join(tmpdir(), "kim-relay-cli-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("kim factory relay, end to end", () => {
  it("passes Orca's session through and lets the owner answer it from kim", async () => {
    const harness = hubHarness();
    // The Worker's snapshot route, which goes to the bucket, not the hub.
    const snapshots = new Map<string, Uint8Array>();
    const server = await serveHarness(harness, async (request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/snapshot") && request.method === "PUT") {
        snapshots.set(path, new Uint8Array(await request.arrayBuffer()));
        return Response.json({ ok: true });
      }
      return harness.app.fetch(request);
    });
    cleanups.push(async () => {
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
    const state = {
      ...example,
      gates: [],
      items: example.items.map((item: Record<string, unknown>) => ({
        ...item,
        waiting: null,
      })),
    };
    await harness.app.inject({
      method: "PUT",
      url: `/api/sessions/factories/${id}/state`,
      payload: state,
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
        "s-e2e",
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

    user("hello");
    await vi.waitFor(
      async () =>
        expect((await view()).sessions[0]).toMatchObject({
          id: "s-e2e",
          state: "stopped",
          connected: true,
          lastMessage: "You said: hello",
          snapshot: { lines: 4 },
        }),
      { timeout: 20_000, interval: 100 },
    );
    const snapshot = gunzipSync(
      snapshots.get(`/api/sessions/factories/${id}/sessions/s-e2e/snapshot`)!,
    ).toString("utf8");
    expect(snapshot).toContain("You said: hello");

    // The owner opens the session: it streams.
    const page = harness.factorySessions.openViewer(id, "s-e2e");
    user("approve-me");
    await vi.waitFor(
      async () =>
        expect((await view()).sessions[0].pendingApproval).toMatchObject({
          tool: "Bash",
        }),
      { timeout: 10_000, interval: 50 },
    );
    expect(
      page.socket.messages().flatMap((message) => message.lines as string[]),
    ).toEqual(expect.arrayContaining([expect.stringContaining("approve-me")]));
    const approved = await harness.app.inject({
      method: "POST",
      url: `/api/browser/factories/${id}/sessions/s-e2e/approval`,
      payload: { requestId: "req-1", behavior: "allow" },
    });
    expect(approved.statusCode).toBe(200);
    await vi.waitFor(() => expect(out).toContain("Done: allow"), {
      timeout: 10_000,
    });
    expect(out).toContain(
      '{"type":"control_cancel_request","request_id":"req-1"}',
    );
    page.close();

    // A reply from kim, once stopped.
    await vi.waitFor(
      async () => expect((await view()).sessions[0].state).toBe("stopped"),
      { timeout: 10_000, interval: 50 },
    );
    expect(
      (
        await harness.app.inject({
          method: "POST",
          url: `/api/browser/factories/${id}/sessions/s-e2e/reply`,
          payload: { text: "From kim" },
        })
      ).statusCode,
    ).toBe(200);
    await vi.waitFor(() => expect(out).toContain("You said: From kim"), {
      timeout: 10_000,
    });

    child.stdin.end();
    const code = await new Promise((done) => child.on("exit", done));
    expect(code).toBe(0);
    expect(err).toBe("");
    await vi.waitFor(
      async () =>
        expect((await view()).sessions[0]).toMatchObject({
          state: "ended",
          exit: { code: 0 },
        }),
      { timeout: 5_000, interval: 50 },
    );
    // Every line Orca got is whole JSON.
    for (const line of out.split("\n").filter(Boolean))
      expect(() => JSON.parse(line)).not.toThrow();
  }, 60_000);
});
