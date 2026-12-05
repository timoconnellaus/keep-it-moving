import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  runRelay,
  sessionFromArgs,
  shrinkLine,
  type RelayKey,
  type RelayKim,
  type RelaySocket,
} from "../src/relay.js";

/** A promise the test settles when it chooses. */
function later() {
  let settle!: () => void;
  const promise = new Promise<void>((done) => (settle = done));
  return { promise, settle };
}

const fake = new URL("./helpers/fakeClaude.mjs", import.meta.url).pathname;
const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "kim-relay-test-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const until = async (check: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("Timed out waiting");
    await new Promise((done) => setTimeout(done, 10));
  }
};

/** A socket in memory: what the relay sent, and kim's side to answer it. */
class FakeSocket implements RelaySocket {
  readyState = 0;
  sent: string[] = [];
  onopen: RelaySocket["onopen"] = null;
  onmessage: RelaySocket["onmessage"] = null;
  onclose: RelaySocket["onclose"] = null;
  onerror: RelaySocket["onerror"] = null;
  constructor(readonly path: string) {
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.({});
    }, 5);
  }
  send(data: string) {
    if (this.readyState !== 1) throw new Error("Not open");
    this.sent.push(data);
  }
  close(code = 1000) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code });
  }
  /** kim says something. */
  tell(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  messages() {
    return this.sent
      .filter((data) => data !== "ping")
      .map((data) => JSON.parse(data));
  }
}

/** kim as the relay sees it: a factory, its sockets, the bucket. */
function fakeKim(
  options: {
    down?: boolean;
    hang?: boolean;
    key?: RelayKey | null;
    /** kim is reached only once this settles. */
    late?: Promise<void>;
  } = {},
) {
  const sockets: FakeSocket[] = [];
  const uploads: Array<{ path: string; bytes: Uint8Array }> = [];
  const kim: RelayKim = {
    resolve: () =>
      options.hang
        ? new Promise(() => undefined)
        : options.down
          ? Promise.reject(new Error("ECONNREFUSED"))
          : (options.late ?? Promise.resolve()).then(() => ({
              factory: "fac-1",
              key: options.key ?? null,
            })),
    socket: async (path) => {
      if (options.down) throw new Error("ECONNREFUSED");
      const socket = new FakeSocket(path);
      sockets.push(socket);
      return socket;
    },
    upload: async (path, bytes) => {
      if (options.down) throw new Error("ECONNREFUSED");
      uploads.push({ path, bytes });
    },
  };
  const events = () =>
    sockets
      .flatMap((socket) =>
        socket.messages().filter((message) => message.type === "event"),
      )
      .map((message) => message.event);
  return { kim, sockets, uploads, events };
}

/** The relay over the fake child, with Orca's side as streams. */
function relay(
  kim: RelayKim,
  options: {
    args?: string[];
    content?: "full" | "none";
    env?: Record<string, string>;
  } = {},
) {
  const dir = tempDir();
  const log = join(dir, "child-stdin.log");
  process.env.FAKE_LOG = log;
  Object.assign(process.env, options.env ?? {});
  cleanups.push(() => {
    delete process.env.FAKE_LOG;
    for (const name of Object.keys(options.env ?? {})) delete process.env[name];
  });
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let out = "";
  stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
  const problems: string[] = [];
  const done = runRelay({
    factoryRef: "fac-1",
    item: "F-112",
    role: "builder",
    title: "Build the quote screen",
    content: options.content ?? "full",
    command: process.execPath,
    args: [fake, ...(options.args ?? [])],
    stdin,
    stdout,
    spoolDir: join(dir, "spool"),
    kim,
    log: (message) => problems.push(message),
    exitWaitMs: 1_000,
    backoffMs: [20, 50],
  });
  const send = (value: unknown) => stdin.write(`${JSON.stringify(value)}\n`);
  const user = (text: string) =>
    send({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      session_id: "",
    });
  return {
    stdin,
    send,
    user,
    done,
    problems,
    dir,
    out: () => out,
    lines: () =>
      out
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    childGot: () => {
      try {
        return readFileSync(log, "utf8");
      } catch {
        return "";
      }
    },
    spool: (session = "fake-session-1") =>
      readFileSync(join(dir, "spool", "fac-1", `${session}.jsonl`), "utf8"),
  };
}

describe("the relay's arguments", () => {
  it("finds the session id in --session-id and --resume, as two words or one", () => {
    expect(sessionFromArgs(["-p", "--session-id", "abc"])).toEqual({
      id: "abc",
      resumed: false,
    });
    expect(sessionFromArgs(["--session-id=abc"])).toEqual({
      id: "abc",
      resumed: false,
    });
    expect(sessionFromArgs(["--resume", "abc", "--verbose"])).toEqual({
      id: "abc",
      resumed: true,
    });
    expect(sessionFromArgs(["--resume=abc"])).toEqual({
      id: "abc",
      resumed: true,
    });
    expect(sessionFromArgs(["--verbose"])).toEqual({
      id: null,
      resumed: false,
    });
  });

  it("cuts long strings in a line for kim, keeping it JSON", () => {
    const line = JSON.stringify({ type: "user", text: "y".repeat(50) });
    const cut = JSON.parse(shrinkLine(line, 10));
    expect(cut.type).toBe("user");
    expect(cut.text).toMatch(/^y{10}… \[40 more characters\]$/);
  });
});

describe("kim factory relay", () => {
  it("passes the stream through exactly, both ways", async () => {
    const { kim } = fakeKim();
    const r = relay(kim);
    const orca = [
      JSON.stringify({
        type: "user",
        message: { role: "user", content: "héllo ✓" },
        parent_tool_use_id: null,
        session_id: "",
      }),
      "not json at all",
      JSON.stringify({
        type: "control_request",
        request_id: "init",
        request: { subtype: "initialize" },
      }),
    ];
    // In awkward pieces, as a pipe may deliver them.
    const bytes = Buffer.from(`${orca.join("\n")}\n`);
    for (let at = 0; at < bytes.length; at += 7)
      r.stdin.write(bytes.subarray(at, at + 7));
    await until(() => r.out().includes('You said: héllo ✓"}'));
    r.stdin.end();
    expect(await r.done).toEqual({ code: 0, signal: null });
    expect(r.childGot()).toBe(`${orca.join("\n")}\n`);
    const out = r.lines();
    expect(out[0]).toMatchObject({ type: "system", subtype: "init" });
    expect(out.map((line) => line.type)).toEqual([
      "system",
      "stream_event",
      "assistant",
      "result",
    ]);
  });

  it("exits with the child's code", async () => {
    const r = relay(fakeKim().kim, { env: { FAKE_EXIT: "3" } });
    r.stdin.end();
    expect(await r.done).toEqual({ code: 3, signal: null });
  });

  it("takes the session id from the init line, and tells kim it started", async () => {
    const k = fakeKim();
    const r = relay(k.kim);
    r.user("hello");
    await until(() =>
      k.events().some((event) => event.type === "session.stopped"),
    );
    expect(k.sockets[0]!.path).toBe(
      "/api/sessions/factories/fac-1/sessions/fake-session-1/relay",
    );
    const [started, stopped] = k.events();
    expect(started).toMatchObject({
      type: "session.started",
      session: "fake-session-1",
      item: "F-112",
      role: "builder",
      title: "Build the quote screen",
      content: "full",
    });
    expect(stopped).toMatchObject({
      type: "session.stopped",
      session: "fake-session-1",
      subtype: "success",
      lastMessage: "You said: hello",
      snapshot: { lines: 4 },
    });
    // The snapshot: the spool gzipped, without partial deltas.
    expect(k.uploads[0]!.path).toBe(
      "/api/sessions/factories/fac-1/sessions/fake-session-1/snapshot",
    );
    const snapshot = gunzipSync(k.uploads[0]!.bytes).toString("utf8");
    expect(snapshot).toBe(r.spool());
    expect(snapshot).not.toContain("stream_event");
    r.stdin.end();
    await r.done;
    expect(k.events().at(-1)).toMatchObject({
      type: "session.ended",
      session: "fake-session-1",
      code: 0,
      signal: null,
    });
  });

  it("takes the session id from --resume, and says it resumed into the same spool", async () => {
    const first = fakeKim();
    const r1 = relay(first.kim, { args: ["--session-id", "s-77"] });
    r1.user("one");
    await until(() =>
      first.events().some((event) => event.type === "session.stopped"),
    );
    r1.stdin.end();
    await r1.done;
    expect(first.events()[0]).toMatchObject({
      type: "session.started",
      session: "s-77",
    });
    expect(first.sockets[0]!.path).toContain("/sessions/s-77/relay");
    const k = fakeKim();
    const r2 = relay(k.kim, { args: ["--resume", "s-77"] });
    expect(k.events()).toEqual([]);
    await until(() => k.events().length > 0);
    expect(k.events()[0]).toMatchObject({
      type: "session.resumed",
      session: "s-77",
    });
    r2.stdin.end();
    await r2.done;
  });

  it("asks kim for an approval and writes the owner's answer to claude", async () => {
    const k = fakeKim();
    const r = relay(k.kim);
    r.user("approve-me");
    await until(() =>
      k.events().some((event) => event.type === "approval.requested"),
    );
    expect(k.events()[1]).toEqual({
      type: "approval.requested",
      session: "fake-session-1",
      requestId: "req-1",
      tool: "Bash",
      description: "List files",
      input: JSON.stringify({ command: "ls -la", description: "List files" }),
    });
    k.sockets[0]!.tell({
      type: "approve",
      requestId: "req-1",
      behavior: "allow",
      message: null,
    });
    await until(() => r.out().includes("Done: allow"));
    const answer = r
      .childGot()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .at(-1);
    expect(answer).toEqual({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "req-1",
        response: {
          behavior: "allow",
          updatedInput: { command: "ls -la", description: "List files" },
        },
      },
    });
    // Orca hears the request was answered elsewhere.
    expect(r.lines()).toContainEqual({
      type: "control_cancel_request",
      request_id: "req-1",
    });
    await until(() =>
      k.events().some((event) => event.type === "approval.settled"),
    );
    expect(
      k.events().find((event) => event.type === "approval.settled"),
    ).toEqual({
      type: "approval.settled",
      session: "fake-session-1",
      requestId: "req-1",
      behavior: "allow",
      by: "owner",
    });
    // Orca's late answer for the same request is dropped.
    const before = r.childGot();
    r.send({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "req-1",
        response: { behavior: "deny", message: "late" },
      },
    });
    r.user("hello");
    await until(() => r.out().includes("You said: hello"));
    expect(r.childGot().slice(before.length)).not.toContain("late");
    r.stdin.end();
    await r.done;
  });

  it("denies with the owner's message", async () => {
    const k = fakeKim();
    const r = relay(k.kim);
    r.user("approve-me");
    await until(() =>
      k.events().some((event) => event.type === "approval.requested"),
    );
    k.sockets[0]!.tell({
      type: "approve",
      requestId: "req-1",
      behavior: "deny",
      message: "Not that folder",
    });
    await until(() => r.out().includes("Done: deny"));
    expect(r.childGot()).toContain(
      JSON.stringify({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: "req-1",
          response: { behavior: "deny", message: "Not that folder" },
        },
      }),
    );
    // The transcript keeps the answer at its call, with the owner's reason.
    expect(r.spool()).toContain(
      JSON.stringify({
        type: "permission_decision",
        request_id: "req-1",
        behavior: "deny",
        by: "owner",
        message: "Not that folder",
      }),
    );
    r.stdin.end();
    await r.done;
  });

  it("lets Orca answer first, and then drops kim's answer", async () => {
    const k = fakeKim();
    const r = relay(k.kim);
    r.user("approve-me");
    await until(() =>
      k.events().some((event) => event.type === "approval.requested"),
    );
    r.send({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "req-1",
        response: { behavior: "allow", updatedInput: { command: "ls" } },
      },
    });
    await until(() =>
      k.events().some((event) => event.type === "approval.settled"),
    );
    expect(
      k.events().find((event) => event.type === "approval.settled"),
    ).toMatchObject({
      requestId: "req-1",
      behavior: "allow",
      by: "orca",
    });
    k.sockets[0]!.tell({
      type: "approve",
      requestId: "req-1",
      behavior: "deny",
      message: null,
    });
    await until(() => r.out().includes("Done: allow"));
    await new Promise((done) => setTimeout(done, 50));
    expect(r.childGot().match(/control_response/g)).toHaveLength(1);
    expect(r.out()).not.toContain("control_cancel_request");
    expect(r.spool()).toContain(
      JSON.stringify({
        type: "permission_decision",
        request_id: "req-1",
        behavior: "allow",
        by: "orca",
      }),
    );
    r.stdin.end();
    await r.done;
  });

  it("writes the owner's reply as a user message, into the spool too", async () => {
    const k = fakeKim();
    const r = relay(k.kim);
    r.user("hello");
    await until(() =>
      k.events().some((event) => event.type === "session.stopped"),
    );
    k.sockets[0]!.tell({ type: "reply", text: "Carry on" });
    await until(() => r.out().includes("You said: Carry on"));
    expect(r.childGot()).toContain(
      JSON.stringify({
        type: "user",
        message: { role: "user", content: "Carry on" },
        parent_tool_use_id: null,
        session_id: "fake-session-1",
      }),
    );
    expect(r.spool()).toContain('"content":"Carry on"');
    await until(() =>
      k.events().some((event) => event.type === "session.running"),
    );
    r.stdin.end();
    await r.done;
  });

  it("never splits a line of Orca's with one of its own", async () => {
    const k = fakeKim();
    const r = relay(k.kim);
    r.user("hello");
    await until(() =>
      k.events().some((event) => event.type === "session.stopped"),
    );
    // A long line of Orca's arrives in pieces while kim's reply comes in.
    const long = JSON.stringify({
      type: "keep_alive",
      pad: "z".repeat(200_000),
    });
    r.stdin.write(long.slice(0, 1_000));
    k.sockets[0]!.tell({ type: "reply", text: "between" });
    await new Promise((done) => setTimeout(done, 30));
    r.stdin.write(`${long.slice(1_000)}\n`);
    await until(() => r.out().includes("You said: between"));
    await until(() => r.childGot().includes("keep_alive"));
    const got = r.childGot().split("\n").filter(Boolean);
    for (const line of got) expect(() => JSON.parse(line)).not.toThrow();
    expect(got).toContain(long);
    // And Orca's stdout gets whole lines, the relay's own among claude's.
    k.sockets[0]!.tell({ type: "watch", on: true, from: 0 });
    r.user("approve-me");
    r.user("many");
    await until(
      () =>
        r.out().includes("Done: allow") || r.out().includes("control_request"),
    );
    k.sockets[0]!.tell({
      type: "approve",
      requestId: "req-1",
      behavior: "allow",
      message: null,
    });
    await until(() => r.out().includes("many done"));
    for (const line of r.out().split("\n").filter(Boolean))
      expect(() => JSON.parse(line)).not.toThrow();
    r.stdin.end();
    await r.done;
  });

  it("streams the spool since the snapshot while watched, and stops when told", async () => {
    const k = fakeKim();
    const r = relay(k.kim);
    r.user("hello");
    await until(() =>
      k.events().some((event) => event.type === "session.stopped"),
    );
    const socket = k.sockets[0]!;
    const lines = () =>
      socket.messages().filter((message) => message.type === "lines");
    expect(lines()).toEqual([]);
    r.user("again");
    // The turn's result line, the last of the lines the snapshot is to catch.
    await until(() => r.out().includes('"result":"You said: again"'));
    // The owner's snapshot ends at line 4: the next turn's lines come first.
    socket.tell({ type: "watch", on: true, from: 4 });
    await until(() => lines().length > 0);
    const caught = lines()[0];
    expect(caught.from).toBe(4);
    expect(caught.lines.map((line: string) => JSON.parse(line).type)).toEqual([
      "user",
      "assistant",
      "result",
    ]);
    // Then each new line.
    r.user("third");
    await until(() =>
      lines().some((message) => message.from + message.lines.length === 10),
    );
    expect(
      lines()
        .flatMap((message) => message.lines)
        .map((line: string) => JSON.parse(line).type),
    ).toEqual(["user", "assistant", "result", "user", "assistant", "result"]);
    socket.tell({ type: "watch", on: false });
    const count = lines().length;
    r.user("fourth");
    await until(() => r.out().includes('"result":"You said: fourth"'));
    await new Promise((done) => setTimeout(done, 30));
    expect(lines().length).toBe(count);
    r.stdin.end();
    await r.done;
  });

  it("sends what the agent is typing only while watched, and never spools it", async () => {
    const k = fakeKim();
    const r = relay(k.kim);
    r.user("hello");
    await until(() =>
      k.events().some((event) => event.type === "session.stopped"),
    );
    const socket = k.sockets[0]!;
    const partials = () =>
      socket.messages().filter((message) => message.type === "partial");
    // Nobody watches: no partials.
    r.user("typing");
    await until(() => r.out().includes("The slow tests are fixed."));
    await new Promise((done) => setTimeout(done, 120));
    expect(partials()).toEqual([]);
    socket.tell({ type: "watch", on: true, from: 0 });
    r.user("typing");
    await until(() => partials().length > 0);
    expect(partials().at(-1)).toEqual({
      type: "partial",
      text: "The slow tests are",
    });
    await until(() => r.out().split("The slow tests are fixed.").length > 3);
    await new Promise((done) => setTimeout(done, 120));
    expect(partials()).toHaveLength(1);
    expect(r.spool()).not.toContain("stream_event");
    r.stdin.end();
    await r.done;
  });

  it("sends no words, snapshot or live lines with --content none", async () => {
    const k = fakeKim();
    const r = relay(k.kim, { content: "none" });
    r.user("approve-me");
    await until(() =>
      k.events().some((event) => event.type === "approval.requested"),
    );
    expect(k.events()[1]).toMatchObject({
      tool: "Bash",
      description: "List files",
      input: null,
    });
    k.sockets[0]!.tell({ type: "watch", on: true, from: 0 });
    k.sockets[0]!.tell({
      type: "approve",
      requestId: "req-1",
      behavior: "allow",
      message: null,
    });
    await until(() =>
      k.events().some((event) => event.type === "session.stopped"),
    );
    expect(
      k.events().find((event) => event.type === "session.stopped"),
    ).toMatchObject({
      lastMessage: null,
      snapshot: null,
    });
    expect(k.events()[0]).toMatchObject({ content: "none" });
    expect(k.uploads).toEqual([]);
    expect(
      k.sockets[0]!.messages().filter((message) => message.type === "lines"),
    ).toEqual([]);
    r.stdin.end();
    await r.done;
  });

  it("seals the words and the snapshot in an encrypted factory", async () => {
    const key: RelayKey = {
      seal: async (text) => `sealed(${text})`,
      open: async (text) => text.replace(/^sealed\((.*)\)$/, "$1"),
      sealBytes: async (bytes) => new Uint8Array([9, ...bytes]),
    };
    const k = fakeKim({ key });
    const r = relay(k.kim);
    r.user("hello");
    await until(() =>
      k.events().some((event) => event.type === "session.stopped"),
    );
    expect(k.events()[0].title).toBe("sealed(Build the quote screen)");
    expect(k.events()[1].lastMessage).toBe("sealed(You said: hello)");
    expect(k.uploads[0]!.bytes[0]).toBe(9);
    k.sockets[0]!.tell({ type: "reply", text: "sealed(Go on)" });
    await until(() => r.out().includes("You said: Go on"));
    r.stdin.end();
    await r.done;
  });

  it("sends a stop's snapshot of its own lines once kim is reached late", async () => {
    const kim = later();
    const k = fakeKim({ late: kim.promise });
    const r = relay(k.kim);
    r.user("hello");
    // Count only after the stop itself: the assistant line comes first and
    // the result line may reach the relay in a later chunk.
    await until(
      () =>
        r
          .out()
          .split("\n")
          .filter((line) => line.includes('"result"')).length === 1,
    );
    const first = r.spool().split("\n").filter(Boolean).length;
    // A later turn stops before kim is reached too.
    r.user("again");
    await until(
      () =>
        r
          .out()
          .split("\n")
          .filter((line) => line.includes('"result"')).length === 2,
    );
    const second = r.spool().split("\n").filter(Boolean).length;
    expect(k.events()).toEqual([]);
    kim.settle();
    await until(
      () =>
        k.events().filter((event) => event.type === "session.stopped")
          .length === 2,
    );
    const stops = k
      .events()
      .filter((event) => event.type === "session.stopped");
    expect(stops[0]).toMatchObject({
      lastMessage: "You said: hello",
      snapshot: { lines: first },
    });
    expect(stops[1]).toMatchObject({
      lastMessage: "You said: again",
      snapshot: { lines: second },
    });
    expect(k.uploads).toHaveLength(2);
    const snapshot = gunzipSync(k.uploads[0]!.bytes).toString("utf8");
    expect(snapshot).toContain("You said: hello");
    expect(snapshot).not.toContain("again");
    r.stdin.end();
    await r.done;
  });

  it("sends no snapshot with --content none, even when kim is reached late", async () => {
    const kim = later();
    const k = fakeKim({ late: kim.promise });
    const r = relay(k.kim, { content: "none" });
    r.user("hello");
    await until(() => r.out().includes("You said: hello"));
    kim.settle();
    await until(() =>
      k.events().some((event) => event.type === "session.stopped"),
    );
    expect(
      k.events().find((event) => event.type === "session.stopped"),
    ).toMatchObject({ lastMessage: null, snapshot: null });
    expect(k.uploads).toEqual([]);
    r.stdin.end();
    await r.done;
  });

  it("seals what happened before an encrypted factory was reached", async () => {
    const key: RelayKey = {
      seal: async (text) => `sealed(${text})`,
      open: async (text) => text.replace(/^sealed\((.*)\)$/, "$1"),
      sealBytes: async (bytes) => new Uint8Array([9, ...bytes]),
    };
    const kim = later();
    const k = fakeKim({ key, late: kim.promise });
    const r = relay(k.kim);
    r.user("hello");
    await until(() => r.out().includes("You said: hello"));
    kim.settle();
    await until(() =>
      k.events().some((event) => event.type === "session.stopped"),
    );
    expect(k.events()[0].title).toBe("sealed(Build the quote screen)");
    expect(k.events()[1].lastMessage).toBe("sealed(You said: hello)");
    expect(k.uploads[0]!.bytes[0]).toBe(9);
    r.stdin.end();
    await r.done;
  });

  it("never waits for kim when it is down or slow", async () => {
    for (const options of [{ down: true }, { hang: true }]) {
      const k = fakeKim(options);
      const r = relay(k.kim);
      const started = Date.now();
      r.user("hello");
      await until(() => r.out().includes("You said: hello"), 2_000);
      expect(Date.now() - started).toBeLessThan(1_500);
      r.user("approve-me");
      await until(() => r.out().includes("control_request"), 2_000);
      r.send({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: "req-1",
          response: { behavior: "allow", updatedInput: {} },
        },
      });
      await until(() => r.out().includes("Done: allow"), 2_000);
      r.stdin.end();
      expect(await r.done).toEqual({ code: 0, signal: null });
      expect(k.events()).toEqual([]);
    }
  });

  it("reconnects after a drop and sends what waited", async () => {
    const k = fakeKim();
    const r = relay(k.kim);
    r.user("hello");
    await until(() =>
      k.events().some((event) => event.type === "session.stopped"),
    );
    k.sockets[0]!.close(1006);
    r.user("approve-me");
    await until(
      () =>
        k.sockets.length === 2 &&
        k.sockets[1]!.messages().some(
          (message) => message.event?.type === "approval.requested",
        ),
    );
    r.send({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "req-1",
        response: { behavior: "allow", updatedInput: {} },
      },
    });
    r.stdin.end();
    await r.done;
    // A newer relay of the session ends this one's reconnects.
    k.sockets[1]!.close(4409);
    await new Promise((done) => setTimeout(done, 100));
    expect(k.sockets).toHaveLength(2);
  });
});
