import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keyMayCall } from "../src/server/hub.js";
import { githubEvent } from "../src/server/github.js";
import {
  FactoryGateSchema,
  FactorySnapshotSchema,
  mapText,
  PLAIN_KEYS,
  type FactorySnapshot,
} from "../src/shared/factory.js";
import {
  blobId,
  grantFor,
  newAccountKey,
  newInterviewKey,
  openBytes,
  seal,
  sealBytes,
} from "../src/shared/crypto.js";
import { hubHarness } from "./helpers/harness.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  while (cleanups.length) cleanups.pop()?.();
});

const EXAMPLE = FactorySnapshotSchema.parse(
  JSON.parse(
    readFileSync(
      new URL("../docs/factory/example-state.json", import.meta.url),
      "utf8",
    ),
  ),
);

/** Every blob a snapshot names. */
const blobsOf = (state: FactorySnapshot) =>
  state.gates.flatMap((gate) => [
    ...(gate.video?.parts.flatMap((part) =>
      part.videos.map((video) => video.blob),
    ) ?? []),
    ...(gate.mockup?.rounds.flatMap((round) =>
      round.options.map((option) => option.blob),
    ) ?? []),
  ]);

function setup(
  options: { pushes?: string[]; pages?: Array<[string, string]> } = {},
) {
  const pushes = options.pushes ?? [];
  const harness = hubHarness({
    push: {
      publicKey: "test",
      send: async (endpoint) => {
        pushes.push(endpoint);
        return 201;
      },
    },
    sockets: {
      send: (tag, data) => options.pages?.push([tag, data]),
      sendAll: () => undefined,
    },
  });
  cleanups.push(() => harness.sql.close());
  harness.store.addPushSubscription("https://fcm.googleapis.com/fcm/send/a");
  const { app } = harness;
  const call = async (method: string, url: string, payload?: unknown) =>
    app.inject({ method, url, payload });
  const putBlob = (
    id: string,
    blob: string,
    bytes: Uint8Array,
    type = "video/mp4",
  ) =>
    app.fetch(
      new Request(`https://hub/api/sessions/factories/${id}/blobs/${blob}`, {
        method: "PUT",
        headers: { "content-type": type },
        body: bytes,
      }),
    );
  const create = async () => {
    const created = await call("POST", "/api/sessions/factories", {
      title: "Composable OS",
      origin: { projectKey: "github.com/example/app" },
    });
    expect(created.statusCode).toBe(200);
    return created.json().id as string;
  };
  const pushExample = async (id: string, state = EXAMPLE) => {
    for (const blob of new Set(blobsOf(state)))
      expect(
        (await putBlob(id, blob, new TextEncoder().encode(blob))).status,
      ).toBe(200);
    return call("PUT", `/api/sessions/factories/${id}/state`, state);
  };
  return { ...harness, call, putBlob, create, pushExample, pushes };
}

describe("a factory's state", () => {
  it("is made once per project and holds the engine's snapshot", async () => {
    const { call, create, pushExample, pushes } = setup();
    const id = await create();
    // Asking again for the same project returns the same factory.
    const again = await call("POST", "/api/sessions/factories", {
      origin: { projectKey: "github.com/example/app" },
    });
    expect(again.json()).toMatchObject({ id, created: false });
    const pushed = await pushExample(id);
    expect(pushed.statusCode).toBe(200);
    expect(pushed.json()).toMatchObject({ waiting: 3, notified: true });
    await vi.waitFor(() => expect(pushes).toHaveLength(1));
    const view = (await call("GET", `/api/browser/factories/${id}`)).json();
    expect(view).toMatchObject({
      title: "Composable OS",
      project: { key: "github.com/example/app" },
      url: `https://interviewer.test/f/${id}`,
      current: { id: "91", built: 4, total: 7 },
      counts: { items: 11, byStation: { queued: 3, contract: 0, done: 3 } },
      order: ["91", "89", "78", "86", "88", "87"],
    });
    expect(view.waiting.map((thing: { item: string }) => thing.item)).toEqual([
      "F-114",
      "F-112",
      "F-115",
    ]);
    expect(view.waiting[0]).toMatchObject({
      station: "verify",
      gate: "f114-decision",
      gateType: "decision",
      options: 3,
      pick: null,
      question:
        "Verify failed 3 times on the same criterion. What should the factory do?",
    });
    expect(view.waiting[1]).toMatchObject({
      gateType: "video",
      question: null,
    });
    expect(view.waiting[2]).toMatchObject({
      station: "mockup",
      gate: "f115-mockup",
      gateType: "mockup",
      options: 3,
      pick: "B",
    });
    expect(view.state.items).toHaveLength(11);
    // The same state again is no news: nothing new waits.
    const repeat = await call(
      "PUT",
      `/api/sessions/factories/${id}/state`,
      EXAMPLE,
    );
    expect(repeat.json().notified).toBe(false);
    // The home page lists it beside the interviews.
    const overview = (await call("GET", "/api/browser/overview")).json();
    expect(overview.factories[0]).toMatchObject({ id, waiting: [{}, {}, {}] });
  });

  it("lists only product holds as waiting for the owner", async () => {
    const { call, create, pushExample } = setup();
    const id = await create();
    const state = structuredClone(EXAMPLE);
    const held = state.items.filter(
      (item) => item.waiting && !item.waiting.gate,
    );
    const free = state.items.filter((item) => !item.waiting);
    // A factory fault and a spec defect, each held without a gate.
    for (const [k, cls] of (["factory", "spec"] as const).entries()) {
      const item = held[k] ?? free[k]!;
      item.waiting = {
        reason: `${cls} hold`,
        since: "2026-12-04T00:00:00.000Z",
        gate: null,
        class: cls,
        repeat: false,
        prevent: "a check",
        issues: cls === "factory" ? [714] : [],
        behind: [],
      };
    }
    await pushExample(id, state);
    const view = (await call("GET", `/api/browser/factories/${id}`)).json();
    expect(
      view.waiting.some((thing: { reason: string }) =>
        /^(factory|spec) hold$/.test(thing.reason),
      ),
    ).toBe(false);
    expect(
      view.state.items.filter(
        (item: { waiting: { class: string | null } | null }) =>
          item.waiting?.class === "factory" || item.waiting?.class === "spec",
      ),
    ).toHaveLength(2);
  });

  it("refuses a snapshot whose ids don't agree", async () => {
    const { call, create, pushExample } = setup();
    const id = await create();
    const wrongStation = structuredClone(EXAMPLE);
    wrongStation.items[0]!.station = "paint";
    expect((await pushExample(id, wrongStation)).json().error).toMatch(
      /F-112 is at paint, which isn't a station/,
    );
    const noFile = structuredClone(EXAMPLE);
    noFile.gates[0]!.video!.parts[0]!.videos[0]!.blob = "x".repeat(32);
    const refused = await call(
      "PUT",
      `/api/sessions/factories/${id}/state`,
      noFile,
    );
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/Upload these files.*x{32}/);
  });

  it("adds a gate to the last state, and notifies", async () => {
    const { call, create, pushExample, putBlob, pushes } = setup();
    const id = await create();
    const state = structuredClone(EXAMPLE);
    state.gates = state.gates.filter(
      (gate) => gate.id !== "f112-walkthrough-1",
    );
    state.items[0]!.waiting = null;
    await pushExample(id, state);
    await vi.waitFor(() => expect(pushes).toHaveLength(1));
    const gate = EXAMPLE.gates[0]!;
    for (const blob of blobsOf({ ...state, gates: [gate] }))
      await putBlob(id, blob, new Uint8Array([1]));
    const added = await call(
      "PUT",
      `/api/sessions/factories/${id}/gates/${gate.id}`,
      gate,
    );
    expect(added.json()).toMatchObject({ ok: true, notified: false });
    // The item waits only once the engine says so.
    const waits = structuredClone(state);
    waits.gates.push(gate);
    waits.items[0]!.waiting = EXAMPLE.items[0]!.waiting;
    expect(
      (await call("PUT", `/api/sessions/factories/${id}/state`, waits)).json()
        .notified,
    ).toBe(true);
  });
});

describe("the owner's inputs", () => {
  it("send the ranking and line control to the engine as events", async () => {
    const { call, create, pushExample } = setup();
    const id = await create();
    await pushExample(id);
    const ranked = await call("POST", `/api/browser/factories/${id}/ranking`, {
      stages: ["86", "91"],
    });
    expect(ranked.json().stages).toEqual(["86", "91"]);
    expect(
      (
        await call("POST", `/api/browser/factories/${id}/ranking`, {
          stages: ["99"],
        })
      ).json().error,
    ).toMatch(/Not stages of this factory: 99/);
    await call("POST", `/api/browser/factories/${id}/line`, {
      state: "stopped",
      reason: "Holiday",
    });
    const { events, cursor } = (
      await call("GET", `/api/sessions/factories/${id}/events`)
    ).json();
    expect(events.map((event: { type: string }) => event.type)).toEqual([
      "ranking.changed",
      "line.stopped",
    ]);
    expect(events[0].payload.stages).toEqual([
      "86",
      "91",
      "89",
      "78",
      "88",
      "87",
    ]);
    expect(events[1].payload).toEqual({ reason: "Holiday" });
    const ranking = (
      await call("GET", `/api/sessions/factories/${id}/ranking`)
    ).json();
    expect(ranking.stages.slice(0, 3)).toEqual(["86", "91", "89"]);
    // Unacknowledged, they come again; acknowledged, they're gone.
    expect(
      (await call("GET", `/api/sessions/factories/${id}/events`)).json().events,
    ).toHaveLength(2);
    const after = (
      await call("GET", `/api/sessions/factories/${id}/events?ack=${cursor}`)
    ).json();
    expect(after).toEqual({ type: "events", cursor, events: [] });
    const view = (await call("GET", `/api/browser/factories/${id}`)).json();
    expect(view.ownerLine).toMatchObject({
      state: "stopped",
      reason: "Holiday",
    });
  });

  it("sends the owner's number at a time to the engine, and refuses one outside 1 to 10", async () => {
    const { call, create, pushExample } = setup();
    const id = await create();
    await pushExample(id);
    const before = (await call("GET", `/api/browser/factories/${id}`)).json();
    expect(before.ownerParallel).toBeNull();
    expect(before.line.parallelSince).toBeNull();
    for (const to of [0, 11, "5", 2.5, undefined]) {
      const refused = await call(
        "POST",
        `/api/browser/factories/${id}/parallel`,
        to === undefined ? {} : { to },
      );
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toEqual({ error: "1 to 10" });
    }
    expect(
      (await call("GET", `/api/sessions/factories/${id}/events`)).json().events,
    ).toEqual([]);
    const first = await call("POST", `/api/browser/factories/${id}/parallel`, {
      to: 4,
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ to: 4 });
    expect(Date.parse(first.json().at)).not.toBeNaN();
    await call("POST", `/api/browser/factories/${id}/parallel`, { to: 6 });
    const { events } = (
      await call("GET", `/api/sessions/factories/${id}/events`)
    ).json();
    expect(
      events.map((event: { type: string; payload: unknown }) => [
        event.type,
        event.payload,
      ]),
    ).toEqual([
      ["parallel.changed", { to: 4 }],
      ["parallel.changed", { to: 6 }],
    ]);
    const view = (await call("GET", `/api/browser/factories/${id}`)).json();
    expect(view.ownerParallel).toMatchObject({ to: 6 });
  });

  it("collects walkthrough comments into one decision the owner can undo", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { call, create, pushExample } = setup();
    const id = await create();
    await pushExample(id);
    const gate = `/api/browser/factories/${id}/gates/f112-walkthrough-1`;
    expect(
      (await call("POST", `${gate}/decision`, { decision: "changes" })).json()
        .error,
    ).toMatch(/needs a comment/);
    const comment = (
      await call("POST", `${gate}/comments`, {
        part: "2",
        width: "phone",
        seconds: 51,
        text: "On the phone the keyboard would cover Save here.",
      })
    ).json();
    expect(comment).toMatchObject({ round: 1, part: "2", seconds: 51 });
    expect(
      (
        await call("POST", `${gate}/comments`, {
          part: "9",
          width: "phone",
          seconds: 1,
          text: "?",
        })
      ).json().error,
    ).toMatch(/Part 9 isn't in this walkthrough/);
    const decided = (
      await call("POST", `${gate}/decision`, { decision: "changes" })
    ).json();
    expect(decided).toMatchObject({
      decision: "changes",
      comments: [{ part: "2", width: "phone", seconds: 51 }],
    });
    expect(decided.undoUntil).not.toBeNull();
    // The engine doesn't have it while it can be undone, and it no longer waits.
    const events = () =>
      call("GET", `/api/sessions/factories/${id}/events`).then(
        (response) => response.json().events,
      );
    expect(await events()).toEqual([]);
    const view = (await call("GET", `/api/browser/factories/${id}`)).json();
    expect(view.waiting.map((thing: { item: string }) => thing.item)).toEqual([
      "F-114",
      "F-115",
    ]);
    expect((await call("DELETE", `${gate}/decision`)).statusCode).toBe(200);
    expect(
      (await call("GET", `/api/browser/factories/${id}`)).json().waiting,
    ).toHaveLength(3);
    await call("POST", `${gate}/decision`, { decision: "changes" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await call("DELETE", `${gate}/decision`)).json().error).toMatch(
      /Too late/,
    );
    const [event] = await events();
    expect(event).toMatchObject({
      type: "gate.decided",
      payload: {
        gate: "f112-walkthrough-1",
        item: "F-112",
        type: "video",
        decision: "changes",
        comments: [
          {
            part: "2",
            width: "phone",
            seconds: 51,
            text: "On the phone the keyboard would cover Save here.",
          },
        ],
      },
    });
  });

  it("ends a mockup round with a pick, or another round with a comment", async () => {
    const { call, create, pushExample } = setup();
    const id = await create();
    await pushExample(id);
    const gate = `/api/browser/factories/${id}/gates/f115-mockup/decision`;
    expect(
      (await call("POST", gate, { decision: "another-round" })).json().error,
    ).toMatch(/needs a comment/);
    expect(
      (await call("POST", gate, { decision: "pick", option: "z" })).json()
        .error,
    ).toMatch(/Pick one of this round's options/);
    expect(
      (await call("POST", gate, { decision: "approve" })).json().error,
    ).toMatch(/pick or another round/);
    const picked = await call("POST", gate, {
      decision: "pick",
      option: "b",
      comment: "Keep the photos tab.",
    });
    expect(picked.json()).toMatchObject({ option: "b", type: "mockup" });
    expect(
      (await call("POST", gate, { decision: "pick", option: "a" })).json()
        .error,
    ).toMatch(/decided already/);
    // The last round allowed: another one is refused.
    const last = structuredClone(EXAMPLE);
    last.gates[1]!.mockup!.maxRounds = 2;
    last.gates[1]!.id = "f115-mockup-2";
    last.items[1]!.waiting!.gate = "f115-mockup-2";
    await call("PUT", `/api/sessions/factories/${id}/state`, last);
    expect(
      (
        await call(
          "POST",
          `/api/browser/factories/${id}/gates/f115-mockup-2/decision`,
          { decision: "another-round", comment: "Again" },
        )
      ).json().error,
    ).toMatch(/round 2 of 2/);
  });
});

describe("a decision gate", () => {
  const decisionGate = () =>
    structuredClone(EXAMPLE.gates.find((gate) => gate.type === "decision")!);

  it("needs its question and 2 to 5 options with different ids", () => {
    const gate = decisionGate();
    expect(FactoryGateSchema.parse(gate)).toMatchObject({
      type: "decision",
      video: null,
      mockup: null,
      decision: { options: [{ id: "send-back", primary: true }, {}, {}] },
    });
    // Defaults: no detail, not primary, no comment needed.
    expect(
      FactoryGateSchema.parse({
        ...gate,
        decision: {
          question: "Go on?",
          options: [
            { id: "yes", label: "Yes" },
            { id: "no", label: "No" },
          ],
        },
      }).decision,
    ).toEqual({
      question: "Go on?",
      context: null,
      options: [
        {
          id: "yes",
          label: "Yes",
          detail: null,
          primary: false,
          needsComment: false,
        },
        {
          id: "no",
          label: "No",
          detail: null,
          primary: false,
          needsComment: false,
        },
      ],
    });
    const refused = (decision: unknown) =>
      FactoryGateSchema.safeParse({ ...gate, decision }).success;
    expect(refused(null)).toBe(false);
    expect(
      refused({ ...gate.decision, options: [gate.decision!.options[0]] }),
    ).toBe(false);
    const six = Array.from({ length: 6 }, (_, index) => ({
      id: `o${index}`,
      label: `Option ${index}`,
    }));
    expect(refused({ ...gate.decision, options: six })).toBe(false);
    expect(
      refused({
        ...gate.decision,
        options: [
          { id: "same", label: "A" },
          { id: "same", label: "B" },
        ],
      }),
    ).toBe(false);
  });

  it("seals its text, leaving option ids plain", async () => {
    const gate = FactoryGateSchema.parse(decisionGate());
    const sealed = await mapText(gate, async (text) => `sealed(${text})`);
    expect(sealed.decision!.question).toBe(
      `sealed(${gate.decision!.question})`,
    );
    expect(sealed.decision!.context).toMatch(/^sealed\(/);
    expect(sealed.decision!.options[0]).toEqual({
      id: "send-back",
      label: "sealed(Send back to build)",
      detail: `sealed(${gate.decision!.options[0]!.detail})`,
      primary: true,
      needsComment: false,
    });
  });

  it("ends with one of its options, a comment when it needs one, and can be undone", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { call, create, pushExample } = setup();
    const id = await create();
    await pushExample(id);
    const gate = `/api/browser/factories/${id}/gates/f114-decision/decision`;
    const refused = async (input: unknown) =>
      (await call("POST", gate, input)).json().error as string;
    expect(await refused({ decision: "choose", option: "nope" })).toMatch(
      /Choose one of this decision's options/,
    );
    expect(await refused({ decision: "choose" })).toMatch(
      /Choose one of this decision's options/,
    );
    expect(await refused({ decision: "approve" })).toMatch(
      /one of its options chosen/,
    );
    expect(await refused({ decision: "pick", option: "drop" })).toMatch(
      /one of its options chosen/,
    );
    expect(await refused({ decision: "choose", option: "carry-on" })).toMatch(
      /needs a comment/,
    );
    // Only a decision gate takes "choose".
    expect(
      (
        await call(
          "POST",
          `/api/browser/factories/${id}/gates/f115-mockup/decision`,
          { decision: "choose", option: "a" },
        )
      ).json().error,
    ).toMatch(/pick or another round/);

    const decided = await call("POST", gate, {
      decision: "choose",
      option: "carry-on",
      comment: "The spec is wrong about the discount.",
    });
    expect(decided.statusCode).toBe(200);
    expect(decided.json()).toMatchObject({
      gate: "f114-decision",
      item: "F-114",
      type: "decision",
      decision: "choose",
      option: "carry-on",
      comment: "The spec is wrong about the discount.",
      comments: [],
    });
    expect(await refused({ decision: "choose", option: "send-back" })).toMatch(
      /decided already/,
    );
    const view = () =>
      call("GET", `/api/browser/factories/${id}`).then((response) =>
        response.json(),
      );
    expect(
      (await view()).waiting.map((thing: { item: string }) => thing.item),
    ).toEqual(["F-112", "F-115"]);
    const events = () =>
      call("GET", `/api/sessions/factories/${id}/events`).then(
        (response) => response.json().events,
      );
    expect(await events()).toEqual([]);
    // Undone: it waits again, and the engine never hears of it.
    expect((await call("DELETE", gate)).statusCode).toBe(200);
    expect((await view()).waiting).toHaveLength(3);
    expect((await view()).owner.decisions).toEqual([]);
    expect(await events()).toEqual([]);

    await call("POST", gate, { decision: "choose", option: "send-back" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await call("DELETE", gate)).json().error).toMatch(/Too late/);
    const [event, ...rest] = await events();
    expect(rest).toEqual([]);
    expect(event).toMatchObject({ type: "gate.decided" });
    expect(event.payload).toEqual({
      gate: "f114-decision",
      item: "F-114",
      type: "decision",
      round: 1,
      decision: "choose",
      option: "send-back",
      comment: null,
      comments: [],
    });
  });

  it("refuses comments pinned to a time", async () => {
    const { call, create, pushExample } = setup();
    const id = await create();
    await pushExample(id);
    expect(
      (
        await call(
          "POST",
          `/api/browser/factories/${id}/gates/f114-decision/comments`,
          { part: "1", width: "desktop", seconds: 1, text: "?" },
        )
      ).json().error,
    ).toMatch(/for walkthroughs/);
  });
});

describe("factory wait", () => {
  it("hibernates until an event, and returns what isn't acknowledged", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { app, agents, call, create, pushExample } = setup();
    const id = await create();
    await pushExample(id);
    const open = async (query = "") => {
      const response = await app.fetch(
        new Request(
          `https://hub/api/sessions/factories/${id}/socket?${query}`,
          { headers: { upgrade: "websocket" } },
        ),
      );
      expect(response.status).toBe(200);
      return agents.all.at(-1)!;
    };
    const socket = await open("timeout=60000");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(socket.sent).toEqual([]);
    expect(
      (await call("GET", `/api/browser/factories/${id}`)).json().engine
        .watching,
    ).toBe(true);
    await call("POST", `/api/browser/factories/${id}/ranking`, {
      stages: ["89"],
    });
    await vi.advanceTimersByTimeAsync(0);
    const [batch] = socket.messages();
    expect(batch).toMatchObject({
      type: "events",
      events: [{ type: "ranking.changed" }],
    });
    expect(socket.closed?.code).toBe(1000);
    // Not acknowledged: the next wait has it at once.
    const again = await open();
    expect(again.messages()[0].events).toHaveLength(1);
    // Acknowledged: the next wait waits, until its time is up.
    const quiet = await open(`ack=${batch.cursor}&timeout=5000`);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(quiet.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(quiet.messages()[0]).toEqual({
      type: "events",
      cursor: batch.cursor,
      events: [],
    });
    // A newer wait replaces an older one.
    const older = await open();
    await open();
    expect(older.messages()[0].type).toBe("replaced");
    // A decision reaches a waiting engine once its undo time is up.
    const engine = await open("timeout=60000");
    expect(engine.closed).toBeNull();
    await call(
      "POST",
      `/api/browser/factories/${id}/gates/f115-mockup/decision`,
      { decision: "pick", option: "a" },
    );
    await vi.advanceTimersByTimeAsync(9_000);
    expect(engine.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(engine.messages()[0].events[0]).toMatchObject({
      type: "gate.decided",
      payload: { decision: "pick", option: "a" },
    });
  });
});

describe("GitHub webhooks", () => {
  const deliver = (
    app: ReturnType<typeof setup>["app"],
    hookId: string,
    secret: string,
    event: string,
    payload: unknown,
    delivery = crypto.randomUUID(),
    signWith = secret,
  ) => {
    const body = JSON.stringify(payload);
    return app.fetch(
      new Request(`https://hub/internal/factories/hooks/${hookId}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-github-event": event,
          "x-github-delivery": delivery,
          "x-hub-signature-256": `sha256=${createHmac("sha256", signWith).update(body).digest("hex")}`,
        },
        body,
      }),
    );
  };

  const workflowRun = (overrides: Record<string, unknown> = {}) => ({
    action: "completed",
    workflow_run: {
      id: 41,
      name: "CI",
      head_sha: "abc1234",
      head_branch: "factory/f-112",
      conclusion: "failure",
      pull_requests: [{ number: 702 }],
      ...overrides,
    },
    repository: { full_name: "example/app", default_branch: "main" },
  });

  it("queues what the engine needs from signed deliveries", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { app, call, create } = setup();
    const id = await create();
    const hook = (
      await call("POST", `/api/sessions/factories/${id}/webhook`)
    ).json();
    expect(hook.url).toBe(
      `https://interviewer.test/hooks/github/${hook.hookId}`,
    );
    // One CI event a run, PRs and pushes.
    expect(hook.events).toEqual(["workflow_run", "pull_request", "push"]);
    const run = workflowRun();
    const bad = await deliver(
      app,
      hook.hookId,
      hook.secret,
      "workflow_run",
      run,
      "d1",
      "wrong",
    );
    expect(bad.status).toBe(401);
    expect(
      (await deliver(app, hook.hookId, hook.secret, "workflow_run", run, "d2"))
        .status,
    ).toBe(200);
    // A redelivery is queued once.
    expect(
      await (
        await deliver(app, hook.hookId, hook.secret, "workflow_run", run, "d2")
      ).json(),
    ).toMatchObject({ duplicate: true });
    // A check suite or run says again what the workflow run said.
    for (const [name, payload] of [
      ["check_run", { action: "created", check_run: {} }],
      [
        "check_suite",
        { action: "completed", check_suite: { conclusion: "success" } },
      ],
      ["workflow_run", { ...run, action: "requested" }],
      ["pull_request", { action: "opened", pull_request: { number: 1 } }],
    ] as const)
      expect(
        await (
          await deliver(app, hook.hookId, hook.secret, name, payload)
        ).json(),
      ).toMatchObject({ ignored: name });
    await deliver(app, hook.hookId, hook.secret, "pull_request", {
      action: "closed",
      pull_request: {
        number: 702,
        merged: true,
        head: { sha: "abc1234", ref: "factory/f-112" },
        base: { ref: "main" },
        merge_commit_sha: "def5678",
      },
    });
    const events = async () =>
      (await call("GET", `/api/sessions/factories/${id}/events`)).json()
        .events as Array<{ type: string; payload: unknown }>;
    // Held while the burst settles.
    expect(await events()).toEqual([]);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(
      (await events()).map((event) => [event.type, event.payload]),
    ).toEqual([
      [
        "github.workflow_run",
        {
          name: "CI",
          sha: "abc1234",
          branch: "factory/f-112",
          conclusion: "failure",
          prs: [702],
          runId: 41,
        },
      ],
      [
        "github.pull_request",
        {
          action: "closed",
          pr: 702,
          merged: true,
          sha: "abc1234",
          branch: "factory/f-112",
          base: "main",
          mergeSha: "def5678",
        },
      ],
    ]);
    // A new secret retires the old address.
    await call("POST", `/api/sessions/factories/${id}/webhook`);
    expect(
      (await deliver(app, hook.hookId, hook.secret, "workflow_run", run))
        .status,
    ).toBe(404);
  });

  it("wake a waiting engine once a burst, 3 s after its first event", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { app, agents, call, create } = setup();
    const id = await create();
    const hook = (
      await call("POST", `/api/sessions/factories/${id}/webhook`)
    ).json();
    const wait = async (ack?: number) => {
      const response = await app.fetch(
        new Request(
          `https://hub/api/sessions/factories/${id}/socket?timeout=60000${ack === undefined ? "" : `&ack=${ack}`}`,
          { headers: { upgrade: "websocket" } },
        ),
      );
      expect(response.status).toBe(200);
      return agents.all.at(-1)!;
    };
    const send = (name: string, payload: unknown) =>
      deliver(app, hook.hookId, hook.secret, name, payload);
    const push = (sha: string) => ({
      ref: "refs/heads/main",
      after: sha,
      before: "b0",
      repository: { default_branch: "main" },
    });
    const types = (socket: Awaited<ReturnType<typeof wait>>) =>
      socket
        .messages()
        .map((batch: { events: Array<{ type: string }> }) =>
          batch.events.map((event) => event.type),
        );

    // One CI run finishing: one batch.
    const first = await wait();
    await send("workflow_run", workflowRun({ conclusion: "success" }));
    await vi.advanceTimersByTimeAsync(2_900);
    expect(first.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(types(first)).toEqual([["github.workflow_run"]]);

    // Five events within 3 s: one batch, 3 s after the first.
    const second = await wait(first.messages()[0].cursor);
    for (let n = 0; n < 5; n++) {
      await send("push", push(`s${n}`));
      if (n < 4) await vi.advanceTimersByTimeAsync(700);
    }
    expect(second.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    const [burst] = second.messages();
    expect(second.messages()).toHaveLength(1);
    expect(
      burst.events.map(
        (event: { payload: { sha: string } }) => event.payload.sha,
      ),
    ).toEqual(["s0", "s1", "s2", "s3", "s4"]);

    // Once a burst is the engine's, the next event starts a new one.
    const third = await wait(burst.cursor);
    await send("push", push("s5"));
    await vi.advanceTimersByTimeAsync(2_999);
    expect(third.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(types(third)).toEqual([["github.push"]]);
  });

  it("keeps only pushes to the default branch", () => {
    const push = (ref: string) =>
      githubEvent("push", {
        ref,
        after: "a1",
        before: "b2",
        repository: { default_branch: "main" },
      });
    expect(push("refs/heads/main")).toEqual({
      type: "github.push",
      payload: { branch: "main", sha: "a1", before: "b2" },
    });
    expect(push("refs/heads/feature")).toBeNull();
    // One CI event a run: check suites and runs repeat the workflow run.
    for (const name of ["check_suite", "check_run"])
      expect(
        githubEvent(name, { action: "completed", [name]: { head_sha: "c3" } }),
      ).toBeNull();
    expect(
      githubEvent("workflow_run", {
        action: "completed",
        workflow_run: {
          id: 9,
          name: "CI",
          head_sha: "c3",
          head_branch: "main",
          conclusion: "success",
          pull_requests: [],
        },
      }),
    ).toEqual({
      type: "github.workflow_run",
      payload: {
        name: "CI",
        sha: "c3",
        branch: "main",
        conclusion: "success",
        prs: [],
        runId: 9,
      },
    });
  });
});

describe("files", () => {
  it("are stored once, served as downloads, and removed with the factory", async () => {
    const { app, call, create, putBlob, blobs } = setup();
    const id = await create();
    const bytes = new TextEncoder().encode("<!doctype html><p>A");
    const blob = await blobId(bytes, null);
    expect(
      (
        await call("POST", `/api/sessions/factories/${id}/blobs/missing`, {
          ids: [blob],
        })
      ).json().missing,
    ).toEqual([blob]);
    expect((await putBlob(id, blob, bytes, "text/html")).status).toBe(200);
    expect(
      (await putBlob(id, blob, bytes, "application/x-msdownload")).status,
    ).toBe(400);
    const served = await app.fetch(
      new Request(`https://hub/api/browser/factories/${id}/blobs/${blob}`),
    );
    expect(served.headers.get("content-type")).toBe("application/octet-stream");
    expect(served.headers.get("x-kim-content-type")).toBe("text/html");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(bytes);
    const big = await app.fetch(
      new Request(
        `https://hub/api/sessions/factories/${id}/blobs/${"b".repeat(32)}`,
        {
          method: "PUT",
          headers: {
            "content-type": "video/mp4",
            "content-length": String(30 * 1024 * 1024),
          },
          body: new Uint8Array(1),
        },
      ),
    );
    expect(big.status).toBe(403);
    expect(blobs.size).toBe(1);
    expect(
      (await call("DELETE", `/api/sessions/factories/${id}`)).json(),
    ).toMatchObject({ ok: true, id });
    expect(blobs.size).toBe(0);
    expect((await call("GET", `/api/browser/factories/${id}`)).statusCode).toBe(
      404,
    );
  });
});

describe("an encrypted factory", () => {
  it("holds only sealed text and sealed files", async () => {
    const { call, store, sql, putBlob, app } = setup();
    const account = await newAccountKey();
    store.setAccountKey(account.publicKey, account.fingerprint, [
      {
        id: "recovery-1",
        method: "recovery",
        salt: "a".repeat(43),
        wrapped: "b".repeat(120),
      },
    ]);
    // A plain factory is refused once the account encrypts.
    expect(
      (await call("POST", "/api/sessions/factories", { title: "Plain" })).json()
        .error,
    ).toMatch(/encrypts end to end/);
    const key = await newInterviewKey();
    const created = (
      await call("POST", "/api/sessions/factories", {
        title: await seal(key, "Composable OS"),
        origin: { projectKey: "github.com/example/app" },
        encryption: {
          kid: key.kid,
          grants: [
            {
              fp: account.fingerprint,
              wrapped: await grantFor(account.publicKey, key),
            },
          ],
        },
      })
    ).json();
    const id = created.id as string;
    expect(created.kid).toBe(key.kid);
    // Plain text, and plain files, are refused.
    expect(
      (await call("PUT", `/api/sessions/factories/${id}/state`, EXAMPLE))
        .statusCode,
    ).toBe(400);
    const video = new TextEncoder().encode("a video");
    const blob = await blobId(video, key);
    expect((await putBlob(id, blob, video)).status).toBe(400);
    const sealedVideo = await sealBytes(key, video);
    expect((await putBlob(id, blob, sealedVideo)).status).toBe(200);
    const state = structuredClone(EXAMPLE);
    for (const gate of state.gates)
      for (const part of gate.video?.parts ?? [])
        for (const file of part.videos) file.blob = blob;
    for (const gate of state.gates)
      for (const round of gate.mockup?.rounds ?? [])
        for (const option of round.options) option.blob = blob;
    // The Backlog: an open issue and a stages project's ready step, whose
    // kind and step id are sealed with the text.
    state.backlog = [
      {
        issue: 61,
        title: "Backlog rows wrap their long titles",
        kind: "bug",
        screens: true,
        mockupAgreed: false,
        waits: "waits on #70",
        url: "https://github.com/example/app/issues/61",
        stage: null,
        step: null,
      },
      {
        issue: null,
        title: "Seed the demo catalogue",
        kind: "step",
        screens: false,
        mockupAgreed: false,
        waits: null,
        url: null,
        stage: "s2",
        step: "s2-catalogue",
      },
    ];
    const sealed = await mapText(state, (text) => seal(key, text));
    const pushed = await call(
      "PUT",
      `/api/sessions/factories/${id}/state`,
      sealed,
    );
    expect(pushed.json()).toMatchObject({ ok: true, waiting: 3 });
    const rows = JSON.stringify(sql.all("SELECT * FROM factories"));
    expect(rows).not.toContain("Quote templates");
    expect(rows).not.toContain("Composable OS");
    expect(rows).not.toContain("Backlog rows wrap");
    expect(rows).not.toContain("s2-catalogue");
    expect(rows).not.toContain("Send back to build");
    expect(rows).toContain("send-back");
    // A decision's comment is sealed too.
    const decision = `/api/browser/factories/${id}/gates/f114-decision/decision`;
    expect(
      (
        await call("POST", decision, {
          decision: "choose",
          option: "drop",
          comment: "Not now",
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await call("POST", decision, {
          decision: "choose",
          option: "drop",
          comment: await seal(key, "Not now"),
        })
      ).statusCode,
    ).toBe(200);
    // The owner's text is sealed too.
    expect(
      (
        await call("POST", `/api/browser/factories/${id}/line`, {
          state: "stopped",
          reason: "Holiday",
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await call("POST", `/api/browser/factories/${id}/line`, {
          state: "stopped",
          reason: await seal(key, "Holiday"),
        })
      ).statusCode,
    ).toBe(200);
    // The browser finds the factory's key among its grants.
    const grants = (
      await call(
        "GET",
        `/api/browser/grants?fp=${account.fingerprint}&kid=${key.kid}`,
      )
    ).json().grants;
    expect(grants).toHaveLength(1);
    const served = await app.fetch(
      new Request(`https://hub/api/browser/factories/${id}/blobs/${blob}`),
    );
    expect(served.headers.get("x-kim-sealed")).toBe("1");
    expect(
      new TextDecoder().decode(
        await openBytes(key, new Uint8Array(await served.arrayBuffer())),
      ),
    ).toBe("a video");
  });
});

describe("agent keys", () => {
  it("drive a factory's engine, but can't delete it or read its webhook secret", () => {
    const id = "6f2c3e1a-8b0d-4c2e-9f3a-1b2c3d4e5f60";
    for (const [method, path] of [
      ["GET", "/api/sessions/factories"],
      ["POST", "/api/sessions/factories"],
      ["GET", `/api/sessions/factories/${id}`],
      ["PUT", `/api/sessions/factories/${id}/state`],
      ["PUT", `/api/sessions/factories/${id}/gates/g1`],
      ["PUT", `/api/sessions/factories/${id}/blobs/${"a".repeat(32)}`],
      ["POST", `/api/sessions/factories/${id}/blobs/missing`],
      ["GET", `/api/sessions/factories/${id}/socket`],
      ["POST", `/api/sessions/factories/${id}/ack`],
      ["POST", `/api/sessions/factories/${id}/line`],
    ] as const)
      expect(keyMayCall(method, path), `${method} ${path}`).toBe(true);
    for (const [method, path] of [
      ["DELETE", `/api/sessions/factories/${id}`],
      ["POST", `/api/sessions/factories/${id}/webhook`],
      ["DELETE", `/api/sessions/factories/${id}/webhook`],
    ] as const)
      expect(keyMayCall(method, path), `${method} ${path}`).toBe(false);
  });
});

describe("the owner's Deploy", () => {
  /** The example with two merged items waiting to deploy. */
  const waiting = (deploy: Record<string, unknown> = {}) => {
    const state = structuredClone(EXAMPLE);
    state.stations.splice(
      state.stations.findIndex((station) => station.id === "done"),
      0,
      { id: "deployable", label: "Deployable", terminal: false },
    );
    for (const id of ["F-108", "F-107"])
      state.items.find((item) => item.id === id)!.station = "deployable";
    return {
      ...state,
      deploy: { waiting: ["F-108", "F-107"], running: false, ...deploy },
    } as FactorySnapshot;
  };

  it("is empty in a snapshot from before the engine sent it", () => {
    expect(EXAMPLE.deploy).toEqual({ waiting: [], running: false, last: null });
    expect(PLAIN_KEYS.has("waiting")).toBe(true);
    expect(PLAIN_KEYS.has("sha")).toBe(true);
  });

  it("holds what waits and how the last deploy went, and queues the owner's press", async () => {
    const { call, create, pushExample } = setup();
    const id = await create();
    const last = {
      at: "2026-12-04T01:00:00.000Z",
      ok: false,
      sha: "0123456789abcdef0123456789abcdef01234567",
    };
    expect((await pushExample(id, waiting({ last }))).statusCode).toBe(200);
    const unknown = waiting({ waiting: ["F-999"] });
    expect((await pushExample(id, unknown)).json().error).toMatch(
      /F-999 waits to deploy, but isn't in items/,
    );
    let view = (await call("GET", `/api/browser/factories/${id}`)).json();
    expect(view.state.deploy).toEqual({
      waiting: ["F-108", "F-107"],
      running: false,
      last,
    });
    expect(view.owner.deploy).toBeNull();
    const pressed = await call("POST", `/api/browser/factories/${id}/deploy`);
    expect(pressed.statusCode).toBe(200);
    expect(pressed.json().waiting).toEqual(["F-108", "F-107"]);
    view = (await call("GET", `/api/browser/factories/${id}`)).json();
    expect(view.owner.deploy.at).toBe(pressed.json().at);
    const { events } = (
      await call("GET", `/api/sessions/factories/${id}/events`)
    ).json();
    expect(events).toMatchObject([
      { type: "deploy.requested", payload: { waiting: ["F-108", "F-107"] } },
    ]);
  });
});

describe("an item's time and tokens", () => {
  const withItem = (fields: Record<string, unknown>) => {
    const state = JSON.parse(JSON.stringify(EXAMPLE)) as {
      items: Array<Record<string, unknown>>;
    };
    const item = state.items[0]!;
    delete item.startedAt;
    delete item.finishedAt;
    delete item.tokens;
    delete item.kinds;
    Object.assign(item, fields);
    return FactorySnapshotSchema.safeParse(state);
  };

  it("are null in a snapshot from before the engine sent them", () => {
    const parsed = withItem({});
    expect(parsed.success).toBe(true);
    expect(parsed.data!.items[0]).toMatchObject({
      startedAt: null,
      finishedAt: null,
      tokens: null,
    });
  });

  it("take a start, a finish and a whole number of tokens", () => {
    const parsed = withItem({
      startedAt: "2026-12-03T00:00:00Z",
      finishedAt: "2026-12-03T03:10:00+11:00",
      tokens: 850_000,
    });
    expect(parsed.data!.items[0]).toMatchObject({
      startedAt: "2026-12-03T00:00:00Z",
      finishedAt: "2026-12-03T03:10:00+11:00",
      tokens: 850_000,
    });
    expect(withItem({ tokens: 0 }).success).toBe(true);
    expect(withItem({ tokens: -1 }).success).toBe(false);
    expect(withItem({ tokens: 1.5 }).success).toBe(false);
    expect(withItem({ startedAt: "yesterday" }).success).toBe(false);
  });

  it("take the tokens by kind, null from an engine before kinds", () => {
    expect(withItem({}).data!.items[0]!.kinds).toBeNull();
    const kinds = {
      input: 388,
      cacheWrite: 600_000,
      cacheRead: 8_500_000,
      output: 69_000,
    };
    const parsed = withItem({ tokens: 9_169_388, kinds });
    expect(parsed.data!.items[0]).toMatchObject({ tokens: 9_169_388, kinds });
    expect(withItem({ kinds: null }).success).toBe(true);
    expect(withItem({ kinds: { ...kinds, output: -1 } }).success).toBe(false);
    expect(withItem({ kinds: { ...kinds, input: 0.5 } }).success).toBe(false);
  });

  it("stay plain in a sealed snapshot", () => {
    expect(PLAIN_KEYS.has("startedAt")).toBe(true);
    expect(PLAIN_KEYS.has("finishedAt")).toBe(true);
  });
});

describe("the snapshot's backlog", () => {
  it("defaults to none, for an engine from before it", () => {
    const raw = JSON.parse(
      readFileSync(
        new URL("../docs/factory/example-state.json", import.meta.url),
        "utf8",
      ),
    );
    delete raw.backlog;
    expect(FactorySnapshotSchema.parse(raw).backlog).toEqual([]);
  });

  it("keeps each entry's issue, title, kind, mockup, waits and link", () => {
    const parsed = FactorySnapshotSchema.parse({
      ...EXAMPLE,
      backlog: [
        {
          issue: 71,
          title: "An issue that waits",
          kind: "factory",
          screens: true,
          mockupAgreed: false,
          waits: "waits on #70",
          url: "https://github.com/o/r/issues/71",
        },
      ],
    });
    expect(parsed.backlog).toEqual([
      {
        issue: 71,
        title: "An issue that waits",
        kind: "factory",
        screens: true,
        mockupAgreed: false,
        waits: "waits on #70",
        url: "https://github.com/o/r/issues/71",
        stage: null,
        step: null,
      },
    ]);
  });

  it("refuses a kind the feed doesn't know", () => {
    expect(() =>
      FactorySnapshotSchema.parse({
        ...EXAMPLE,
        backlog: [{ issue: 1, title: "x", kind: "chore" }],
      }),
    ).toThrow();
  });
});
