import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/worker/env.js";
import worker from "../src/worker/index.js";
import { hubHarness } from "./helpers/harness.js";

// i68: GitHub webhook bursts wake the factory once, not once per event.
// Deliveries go through the Worker (its /hooks/github/<id> route) to a real
// node:sqlite hub; the engine waits on the hub's factory socket, and fake
// timers drive the hub's alarm.

const ORIGIN = "https://kim.test";
const OWNER = "owner@example.com";

const closers: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  while (closers.length) closers.pop()?.();
});

function memoryKv() {
  const data = new Map<string, string>();
  return {
    data,
    async get(key: string, type?: string | { type?: string }) {
      const value = data.get(key) ?? null;
      const kind = typeof type === "string" ? type : type?.type;
      return value !== null && kind === "json" ? JSON.parse(value) : value;
    },
    async getWithMetadata(key: string) {
      return { value: data.get(key) ?? null, metadata: null };
    },
    async put(key: string, value: string) {
      data.set(key, value);
    },
    async delete(key: string) {
      data.delete(key);
    },
    async list({ prefix = "" }: { prefix?: string } = {}) {
      return {
        keys: [...data.keys()]
          .filter((name) => name.startsWith(prefix))
          .map((name) => ({ name })),
        list_complete: true,
      };
    },
  };
}

/** The Worker in front of one owner's hub, with a factory and its webhook. */
async function setup() {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const harness = hubHarness();
  closers.push(() => {
    for (const socket of harness.agents.list()) socket.disconnect();
    harness.sql.close();
  });
  /** Every request the Worker handed to the hub (the Durable Object). */
  const reachedHub: string[] = [];
  const kv = memoryKv();
  const env = {
    PUBLIC_URL: ORIGIN,
    OWNER_EMAIL: OWNER,
    GOOGLE_CLIENT_ID: "google-client",
    GOOGLE_CLIENT_SECRET: "secret",
    OAUTH_KV: kv,
    ASSETS: {
      fetch: async (request: Request) =>
        new Response(`asset ${new URL(request.url).pathname}`),
    },
    HUB: {
      idFromName: (name: string) => ({
        name,
        equals: (other: { name?: string }) => other.name === name,
        toString: () => name,
      }),
      get: () => ({
        fetch: (input: RequestInfo, init?: RequestInit) => {
          const request = new Request(input, init);
          reachedHub.push(new URL(request.url).pathname);
          return harness.app.fetch(request);
        },
      }),
    },
  } as unknown as Env;

  const created = await harness.app.inject({
    method: "POST",
    url: "/api/sessions/factories",
    payload: {
      title: "App",
      origin: { projectKey: "github.com/example/app" },
    },
  });
  expect(created.statusCode).toBe(200);
  const id = created.json().id as string;
  const hook = (
    await harness.app.inject({
      method: "POST",
      url: `/api/sessions/factories/${id}/webhook`,
    })
  ).json() as { hookId: string; secret: string; url: string; events: string[] };
  // What the Worker's own webhook route records when the CLI asks for one.
  await kv.put(`factory-hook:${hook.hookId}`, OWNER);

  /** GitHub sends a delivery to the factory's address, through the Worker. */
  const deliver = async (
    event: string,
    payload: unknown,
    options: { delivery?: string; secret?: string } = {},
  ) => {
    const body = JSON.stringify(payload);
    const signature = createHmac("sha256", options.secret ?? hook.secret)
      .update(body)
      .digest("hex");
    return (await worker.fetch!(
      new Request(`${ORIGIN}/hooks/github/${hook.hookId}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-github-event": event,
          "x-github-delivery": options.delivery ?? crypto.randomUUID(),
          "x-hub-signature-256": `sha256=${signature}`,
        },
        body,
      }) as Parameters<NonNullable<typeof worker.fetch>>[0],
      env,
      {
        waitUntil: () => undefined,
        passThroughOnException: () => undefined,
        props: {},
      } as unknown as ExecutionContext,
    )) as Response;
  };

  /** `kim factory wait`: the engine's socket on the hub. */
  const wait = async (query = "timeout=600000") => {
    const response = await harness.app.fetch(
      new Request(`https://hub/api/sessions/factories/${id}/socket?${query}`, {
        headers: { upgrade: "websocket" },
      }),
    );
    expect(response.status).toBe(200);
    return harness.agents.all.at(-1)!;
  };
  /** The engine's batch without waiting. */
  const events = async () =>
    (
      await harness.app.inject({
        method: "GET",
        url: `/api/sessions/factories/${id}/events`,
      })
    ).json() as {
      cursor: number;
      events: Array<{ type: string; payload: Record<string, unknown> }>;
    };
  type Batch = {
    type: "events";
    cursor: number;
    events: Array<{ type: string; payload: Record<string, unknown> }>;
  };
  const batches = (socket: { messages(): unknown[] }): Batch[] =>
    socket
      .messages()
      .filter(
        (message): message is Batch =>
          (message as { type?: unknown }).type === "events",
      );

  return { harness, id, hook, deliver, wait, events, batches, reachedHub };
}

// ------------------------------------------------------------- payloads

const SHA = "abc1234";
const BRANCH = "factory/i42";
const checkRun = (action: string, name = "test") => ({
  action,
  check_run: {
    name,
    head_sha: SHA,
    conclusion: action === "completed" ? "success" : null,
    pull_requests: [{ number: 702 }],
    check_suite: { head_branch: BRANCH },
  },
  repository: { full_name: "example/app", default_branch: "main" },
});
const checkSuite = (action: string) => ({
  action,
  check_suite: {
    head_sha: SHA,
    head_branch: BRANCH,
    conclusion: action === "completed" ? "success" : null,
    pull_requests: [{ number: 702 }],
    app: { slug: "github-actions" },
  },
  repository: { full_name: "example/app", default_branch: "main" },
});
const workflowRun = (action: string, id = 9, sha = SHA) => ({
  action,
  workflow_run: {
    id,
    name: "CI",
    head_sha: sha,
    head_branch: BRANCH,
    conclusion: action === "completed" ? "success" : null,
    pull_requests: [{ number: 702 }],
  },
  repository: { full_name: "example/app", default_branch: "main" },
});
const pullRequest = (action: string, number = 702) => ({
  action,
  pull_request: {
    number,
    merged: action === "closed",
    head: { sha: SHA, ref: BRANCH },
    base: { ref: "main" },
    merge_commit_sha: action === "closed" ? "def5678" : null,
  },
  repository: { full_name: "example/app", default_branch: "main" },
});
const push = (ref: string, after = "a1") => ({
  ref,
  after,
  before: "b2",
  repository: { full_name: "example/app", default_branch: "main" },
});

// ------------------------------------------------------------- scenarios

describe("i68: GitHub webhook bursts wake the factory once", () => {
  it("asks GitHub for one CI event type, closed PRs and pushes, nothing else", async () => {
    const { hook } = await setup();
    expect([...hook.events].sort()).toEqual(
      ["pull_request", "push", "workflow_run"].sort(),
    );
  });

  it("drops a check_run created delivery in the Worker: it never reaches the DO", async () => {
    const { deliver, reachedHub, events } = await setup();
    const response = await deliver("check_run", checkRun("created"));
    expect(response.ok).toBe(true);
    expect(reachedHub).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await events()).events).toEqual([]);
  });

  it("drops every delivery not on the allowlist in the Worker, by event and action", async () => {
    const { deliver, reachedHub } = await setup();
    const dropped: Array<[string, unknown]> = [
      ["check_run", checkRun("completed")],
      ["check_suite", checkSuite("requested")],
      ["check_suite", checkSuite("completed")],
      ["workflow_run", workflowRun("requested")],
      ["workflow_run", workflowRun("in_progress")],
      ["pull_request", pullRequest("opened")],
      ["pull_request", pullRequest("synchronize")],
      ["issues", { action: "opened", issue: { number: 1 } }],
    ];
    for (const [event, payload] of dropped) {
      const response = await deliver(event, payload);
      expect(
        response.ok,
        `${event} ${JSON.stringify(payload).slice(0, 40)}`,
      ).toBe(true);
    }
    expect(reachedHub).toEqual([]);
  });

  it("forwards what is on the allowlist; the hub still checks the signature", async () => {
    const { deliver, reachedHub, events } = await setup();
    expect(
      (
        await deliver("workflow_run", workflowRun("completed"), {
          secret: "wrong",
        })
      ).status,
    ).toBe(401);
    expect(reachedHub).toHaveLength(1);
    expect(
      (await deliver("workflow_run", workflowRun("completed"))).status,
    ).toBe(200);
    expect((await deliver("pull_request", pullRequest("closed"))).status).toBe(
      200,
    );
    expect((await deliver("push", push("refs/heads/main"))).status).toBe(200);
    expect(reachedHub).toHaveLength(4);
    // Queued, but the engine's only once the burst has settled.
    expect((await events()).events).toEqual([]);
    await vi.advanceTimersByTimeAsync(3_100);
    expect((await events()).events.map((event) => event.type)).toEqual([
      "github.workflow_run",
      "github.pull_request",
      "github.push",
    ]);
  });

  it("makes one batch for the engine when one CI run finishes", async () => {
    const { deliver, wait, batches, events } = await setup();
    const engine = await wait();
    // What GitHub sends when one CI run finishes: each job's check run, the
    // suite, the workflow run, and a redelivery of the workflow run.
    await deliver("check_run", checkRun("completed", "lint"));
    await deliver("check_run", checkRun("completed", "test"));
    await deliver("check_suite", checkSuite("completed"));
    await deliver("workflow_run", workflowRun("completed"), {
      delivery: "run-9",
    });
    await deliver("workflow_run", workflowRun("completed"), {
      delivery: "run-9",
    });
    await vi.advanceTimersByTimeAsync(3_100);
    const [batch, ...more] = batches(engine);
    expect(more).toEqual([]);
    expect(batch.events.map((event: { type: string }) => event.type)).toEqual([
      "github.workflow_run",
    ]);
    expect(batch.events[0].payload).toMatchObject({
      name: "CI",
      sha: SHA,
      conclusion: "success",
      prs: [702],
      runId: 9,
    });
    // Acknowledged, nothing else from that run wakes the engine again.
    const next = await wait(`ack=${batch.cursor}&timeout=600000`);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(batches(next)).toEqual([]);
    expect((await events()).events).toEqual([]);
  });

  it("holds a lone event 3 s, then the engine has it", async () => {
    const { deliver, wait, batches, events } = await setup();
    const engine = await wait();
    await deliver("pull_request", pullRequest("closed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(batches(engine)).toEqual([]);
    // Not in the engine's batch without waiting either, yet.
    expect((await events()).events).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_900);
    expect(batches(engine)).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(batches(engine)).toHaveLength(1);
    expect(
      batches(engine)[0].events.map((e: { type: string }) => e.type),
    ).toEqual(["github.pull_request"]);
  });

  it("brings five events within 3 s as one batch; a push to another branch isn't in it", async () => {
    const { deliver, wait, batches, reachedHub } = await setup();
    const engine = await wait();
    await deliver("workflow_run", workflowRun("completed", 1, "s1"));
    await vi.advanceTimersByTimeAsync(500);
    await deliver("pull_request", pullRequest("closed", 701));
    await vi.advanceTimersByTimeAsync(500);
    await deliver("push", push("refs/heads/feature", "f1"));
    await deliver("workflow_run", workflowRun("completed", 2, "s2"));
    await vi.advanceTimersByTimeAsync(1_000);
    await deliver("push", push("refs/heads/main", "m1"));
    await vi.advanceTimersByTimeAsync(900);
    // 2.9 s after the first: the last of the burst, and still no batch.
    await deliver("pull_request", pullRequest("closed", 702));
    expect(batches(engine)).toEqual([]);
    expect(reachedHub.length).toBeGreaterThanOrEqual(5);
    // 3 s after the first, not 3 s after the last.
    await vi.advanceTimersByTimeAsync(200);
    const all = batches(engine);
    expect(all).toHaveLength(1);
    expect(
      all[0].events.map(
        (event: { type: string; payload: Record<string, unknown> }) => [
          event.type,
          event.payload.sha ?? event.payload.pr,
        ],
      ),
    ).toEqual([
      ["github.workflow_run", "s1"],
      ["github.pull_request", SHA],
      ["github.workflow_run", "s2"],
      ["github.push", "m1"],
      ["github.pull_request", SHA],
    ]);
    expect(
      all[0].events.some(
        (event: { type: string; payload: Record<string, unknown> }) =>
          event.type === "github.push" && event.payload.sha === "f1",
      ),
    ).toBe(false);
  });

  it("starts a new burst for an event after the window: a second batch, 3 s after it", async () => {
    const { deliver, wait, batches } = await setup();
    const first = await wait();
    await deliver("workflow_run", workflowRun("completed", 1, "s1"));
    await vi.advanceTimersByTimeAsync(3_100);
    const [batch] = batches(first);
    expect(batch.events).toHaveLength(1);
    const second = await wait(`ack=${batch.cursor}&timeout=600000`);
    await deliver("workflow_run", workflowRun("completed", 2, "s2"));
    await vi.advanceTimersByTimeAsync(2_900);
    expect(batches(second)).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(batches(second)).toHaveLength(1);
    expect(
      batches(second)[0].events.map(
        (event: { payload: Record<string, unknown> }) => event.payload.sha,
      ),
    ).toEqual(["s2"]);
  });
});
