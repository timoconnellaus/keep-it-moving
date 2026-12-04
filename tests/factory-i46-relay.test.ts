import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { runRelay, type RelayKim, type RelaySocket } from "../src/relay.js";

/**
 * i46: a stop that arrives before the relay knows its factory still sends
 * its snapshot once the factory is known (the coordinator's answer on #46).
 */

const fake = new URL("./helpers/fakeClaude.mjs", import.meta.url).pathname;
const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "kim-relay-i46-"));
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
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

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
  messages() {
    return this.sent
      .filter((data) => data !== "ping")
      .map((data) => JSON.parse(data));
  }
}

/**
 * kim whose factory is found only when the test says so (`reach()`), or
 * never (`hang`), or is down (`down`).
 */
function slowKim(options: { down?: boolean; hang?: boolean } = {}) {
  const sockets: FakeSocket[] = [];
  const uploads: Array<{ path: string; bytes: Uint8Array }> = [];
  let reach!: () => void;
  const reached = new Promise<void>((done) => (reach = done));
  const kim: RelayKim = {
    resolve: async () => {
      if (options.down) throw new Error("ECONNREFUSED");
      if (options.hang) return new Promise(() => undefined);
      await reached;
      return { factory: "fac-1", key: null };
    },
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
  return { kim, sockets, uploads, events, reach };
}

function relay(kim: RelayKim, content: "full" | "none" = "full") {
  const dir = tempDir();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let out = "";
  stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
  const done = runRelay({
    factoryRef: "fac-1",
    item: "F-112",
    role: "builder",
    title: "Build the quote screen",
    content,
    command: process.execPath,
    args: [fake],
    stdin,
    stdout,
    spoolDir: join(dir, "spool"),
    kim,
    log: () => undefined,
    exitWaitMs: 1_000,
    backoffMs: [20, 50],
  });
  const user = (text: string) =>
    stdin.write(
      `${JSON.stringify({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, session_id: "" })}\n`,
    );
  const spool = () =>
    readFileSync(join(dir, "spool", "fac-1", "fake-session-1.jsonl"), "utf8");
  return { stdin, user, done, out: () => out, spool };
}

const turnEnded = (out: string, text: string) =>
  out
    .split("\n")
    .filter(Boolean)
    .some((line) => {
      const message = JSON.parse(line);
      return message.type === "result" && message.result === text;
    });

const SNAPSHOT_PATH =
  "/api/sessions/factories/fac-1/sessions/fake-session-1/snapshot";

describe("a stop before kim is reached (i46)", () => {
  it("given a turn that ends before the relay knows its factory, when the factory is found, then kim gets a snapshot of the turn's lines", async () => {
    const k = slowKim();
    const r = relay(k.kim);
    r.user("hello");
    await until(() => turnEnded(r.out(), "You said: hello"));
    // The turn is over; kim hasn't been reached yet.
    await pause(50);
    expect(k.uploads).toEqual([]);
    k.reach();
    await until(() =>
      k.events().some((event) => event.type === "session.stopped"),
    );
    await until(() =>
      k
        .events()
        .some(
          (event) =>
            event.session === "fake-session-1" && event.snapshot?.lines === 4,
        ),
    );
    const stopped = k
      .events()
      .find((event) => event.type === "session.stopped");
    expect(stopped).toMatchObject({
      session: "fake-session-1",
      subtype: "success",
      lastMessage: "You said: hello",
    });
    expect(k.uploads.length).toBeGreaterThan(0);
    expect(k.uploads.at(-1)!.path).toBe(SNAPSHOT_PATH);
    const snapshot = gunzipSync(k.uploads.at(-1)!.bytes).toString("utf8");
    expect(snapshot).toBe(r.spool());
    expect(snapshot.split("\n").filter(Boolean)).toHaveLength(4);
    expect(snapshot).toContain("You said: hello");
    r.stdin.end();
    await r.done;
  });

  it("given the session started before kim was reached, when the factory is found, then kim hears it started before it stopped", async () => {
    const k = slowKim();
    const r = relay(k.kim);
    r.user("hello");
    await until(() => turnEnded(r.out(), "You said: hello"));
    k.reach();
    await until(() => k.events().some((event) => event.snapshot?.lines === 4));
    const types = k.events().map((event) => event.type);
    expect(types[0]).toBe("session.started");
    expect(types.indexOf("session.stopped")).toBeGreaterThan(0);
    r.stdin.end();
    await r.done;
  });

  it("given an early stop's snapshot was sent, when a later turn stops, then that stop gets its own snapshot of all the lines", async () => {
    const k = slowKim();
    const r = relay(k.kim);
    r.user("hello");
    await until(() => turnEnded(r.out(), "You said: hello"));
    k.reach();
    await until(() => k.events().some((event) => event.snapshot?.lines === 4));
    const before = k.uploads.length;
    r.user("again");
    await until(() =>
      k
        .events()
        .some(
          (event) =>
            event.type === "session.stopped" &&
            event.lastMessage === "You said: again",
        ),
    );
    const stops = k
      .events()
      .filter((event) => event.type === "session.stopped");
    expect(stops.at(-1)).toMatchObject({
      session: "fake-session-1",
      lastMessage: "You said: again",
      snapshot: { lines: 7 },
    });
    expect(k.uploads.length).toBe(before + 1);
    const snapshot = gunzipSync(k.uploads.at(-1)!.bytes).toString("utf8");
    expect(snapshot).toBe(r.spool());
    expect(snapshot).toContain("You said: again");
    r.stdin.end();
    await r.done;
  });

  it("given a stop before kim is reached, when the session ends before the factory is found, then the stream is whole and the relay still exits with the child's code", async () => {
    const k = slowKim();
    const r = relay(k.kim);
    r.user("hello");
    await until(() => turnEnded(r.out(), "You said: hello"));
    r.stdin.end();
    const started = Date.now();
    expect(await r.done).toEqual({ code: 0, signal: null });
    expect(Date.now() - started).toBeLessThan(3_000);
    for (const line of r.out().split("\n").filter(Boolean))
      expect(() => JSON.parse(line)).not.toThrow();
    k.reach();
  });

  it("given --content none, when a turn ends before kim is reached and the factory is then found, then no snapshot or words are sent", async () => {
    const k = slowKim();
    const r = relay(k.kim, "none");
    r.user("hello");
    await until(() => turnEnded(r.out(), "You said: hello"));
    k.reach();
    await until(() =>
      k.events().some((event) => event.type === "session.stopped"),
    );
    await pause(200);
    expect(k.uploads).toEqual([]);
    for (const event of k.events()) {
      expect(event.snapshot ?? null).toBeNull();
      expect(event.lastMessage ?? null).toBeNull();
    }
    expect(
      k.sockets.flatMap((socket) =>
        socket.messages().filter((message) => message.type === "lines"),
      ),
    ).toEqual([]);
    r.stdin.end();
    await r.done;
  });

  it("given kim is down, when a turn ends, then the stream is never held up and nothing is sent", async () => {
    const k = slowKim({ down: true });
    const r = relay(k.kim);
    const started = Date.now();
    r.user("hello");
    await until(() => turnEnded(r.out(), "You said: hello"), 2_000);
    expect(Date.now() - started).toBeLessThan(1_500);
    r.user("again");
    await until(() => turnEnded(r.out(), "You said: again"), 2_000);
    r.stdin.end();
    expect(await r.done).toEqual({ code: 0, signal: null });
    expect(k.events()).toEqual([]);
    expect(k.uploads).toEqual([]);
  });

  it("given kim never answers, when turns end, then the stream is never held up and the relay exits with the child", async () => {
    const k = slowKim({ hang: true });
    const r = relay(k.kim);
    const started = Date.now();
    r.user("hello");
    await until(() => turnEnded(r.out(), "You said: hello"), 2_000);
    expect(Date.now() - started).toBeLessThan(1_500);
    r.user("again");
    await until(() => turnEnded(r.out(), "You said: again"), 2_000);
    r.stdin.end();
    const ending = Date.now();
    expect(await r.done).toEqual({ code: 0, signal: null });
    expect(Date.now() - ending).toBeLessThan(3_000);
  });
});
