import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";
import { SESSION_LIMITS, type ToRelay } from "./shared/factorySessions.js";

const gzip = promisify(gzipCallback);

/**
 * `kim factory relay`: a stand-in between Orca and Claude Code. It runs the
 * real `claude` as its child and passes the stream-json conversation through
 * untouched both ways, line by line, while telling kim the session's key
 * events (docs/factory.md, "Sessions"). kim being slow or down never holds
 * up the pumps: events wait in a bounded queue, the socket reconnects with
 * backoff, and anything that throws inside the relay is dropped.
 */

/** A WebSocket as the relay uses it: Node's global one, or a test's. */
export interface RelaySocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

/** What the relay needs of kim: the factory and its key, its socket, the bucket. */
export interface RelayKim {
  /** The factory's id, and its key's seal and open when it is encrypted. */
  resolve(): Promise<{ factory: string; key: RelayKey | null }>;
  /** Opens the session's relay socket (a path under the service). */
  socket(path: string): Promise<RelaySocket>;
  /** PUTs bytes to a path under the service; throws when refused. */
  upload(path: string, bytes: Uint8Array): Promise<void>;
}

export interface RelayKey {
  seal(text: string): Promise<string>;
  open(text: string): Promise<string>;
  sealBytes(bytes: Uint8Array): Promise<Uint8Array>;
}

export interface RelayOptions {
  /** The factory as named on the command line: its spool folder. */
  factoryRef: string;
  item: string;
  role: string;
  title: string | null;
  content: "full" | "none";
  command: string;
  args: string[];
  stdin: Readable;
  stdout: Writable;
  /** Where spools go: <dir>/<factory>/<session>.jsonl. */
  spoolDir: string;
  kim: RelayKim;
  /** Problems with kim, for stderr; never the stream. */
  log?: (message: string) => void;
  /** How long the end waits for the last snapshot and events. */
  exitWaitMs?: number;
  /** Reconnect backoff, first and longest. */
  backoffMs?: [number, number];
  /** Passes this process's SIGTERM and SIGINT to the child (the CLI does). */
  forwardSignals?: boolean;
}

export interface RelayResult {
  code: number | null;
  signal: NodeJS.Signals | null;
}

/** Events waiting for kim, at most; the oldest go first. */
export const RELAY_QUEUE_MAX = 500;
/** A string inside a line longer than this is cut in what kim gets (the spool keeps it whole). */
const STRING_MAX = 20_000;
/** A batch of live lines, at most (under the platform's 1 MiB message). */
const BATCH_BYTES = 512 * 1024;
// Partial text: at most this often, and only its last characters.
const PARTIAL_EVERY_MS = 80;
const PARTIAL_MAX = 8_000;
const PING_MS = 30_000;
const UPLOAD_WAIT_MS = 20_000;

type Json = Record<string, unknown>;

/** The session id Orca's arguments name, and whether they resume it. */
export function sessionFromArgs(args: string[]): {
  id: string | null;
  resumed: boolean;
} {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    for (const [name, resumed] of [
      ["--resume", true],
      ["-r", true],
      ["--session-id", false],
    ] as const) {
      if (arg === name && args[index + 1] && !args[index + 1]!.startsWith("-"))
        return { id: args[index + 1]!, resumed };
      if (arg.startsWith(`${name}=`))
        return { id: arg.slice(name.length + 1), resumed };
    }
  }
  return { id: null, resumed: false };
}

/** A line for kim: long strings (a big tool result) cut, so it fits a message. */
export function shrinkLine(line: string, max = STRING_MAX): string {
  if (line.length <= max) return line;
  try {
    return JSON.stringify(shrink(JSON.parse(line), max));
  } catch {
    return `${line.slice(0, max)}…`;
  }
}
function shrink(value: unknown, max: number): unknown {
  if (typeof value === "string")
    return value.length > max
      ? `${value.slice(0, max)}… [${value.length - max} more characters]`
      : value;
  if (Array.isArray(value)) return value.map((item) => shrink(item, max));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, shrink(item, max)]),
    );
  return value;
}

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Splits a byte stream into whole lines (newline kept), handing each on. */
function lines(
  stream: Readable,
  onLine: (line: Buffer) => void,
  onEnd: (rest: Buffer | null) => void,
) {
  let held: Buffer[] = [];
  stream.on("data", (chunk: Buffer | string) => {
    let data = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    let at: number;
    while ((at = data.indexOf(10)) >= 0) {
      const line = held.length
        ? Buffer.concat([...held, data.subarray(0, at + 1)])
        : data.subarray(0, at + 1);
      held = [];
      onLine(line);
      data = data.subarray(at + 1);
    }
    if (data.length) held.push(Buffer.from(data));
  });
  stream.on("end", () => onEnd(held.length ? Buffer.concat(held) : null));
}

const parse = (line: Buffer): Json | null => {
  try {
    const value = JSON.parse(line.toString("utf8")) as unknown;
    return value && typeof value === "object" ? (value as Json) : null;
  } catch {
    return null;
  }
};

/** Runs the child under the relay until it exits. */
export async function runRelay(options: RelayOptions): Promise<RelayResult> {
  const relay = new Relay(options);
  return relay.run();
}

class Relay {
  private child!: ChildProcess;
  private session: string | null;
  private readonly resumed: boolean;
  private readonly replays: boolean;
  /** Lines seen before the session id was known, for the spool. */
  private early: string[] = [];
  private spool: string | null = null;
  /** Lines in the spool so far. */
  private lineCount = 0;
  /** Lines in the last snapshot uploaded. */
  private snapshotLines = 0;
  /** Permission requests open now: their tool and input, by request id. */
  private readonly pending = new Map<
    string,
    { tool: string; input: unknown }
  >();
  private readonly answered = new Set<string>();
  private turn: "live" | "stopped" = "live";
  private lastText: string | null = null;

  // kim
  private factory: string | null = null;
  private key: RelayKey | null = null;
  /** Settles once kim's factory and key are known, or can't be. */
  private ready: Promise<void> = Promise.resolve();
  private socket: RelaySocket | null = null;
  private connecting = false;
  private replaced = false;
  private closing = false;
  private attempt = 0;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  /** Events, built in order (sealing and the snapshot take a moment). */
  private chain: Promise<void> = Promise.resolve();
  private readonly queue: string[] = [];
  private watching = false;
  private live: string[] = [];
  private liveFrom = 0;
  private liveChain: Promise<void> = Promise.resolve();
  private flushScheduled = false;
  // The text being typed now, sent to kim (as a whole, a few times a
  // second) only while the owner watches; never spooled.
  private partial = "";
  private partialTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: RelayOptions) {
    const named = sessionFromArgs(options.args);
    this.session = named.id;
    this.resumed = named.resumed;
    this.replays = options.args.includes("--replay-user-messages");
  }

  private get full() {
    return this.options.content === "full";
  }

  private log(message: string) {
    try {
      this.options.log?.(`kim relay: ${message}`);
    } catch {
      /* never the stream's problem */
    }
  }

  /** Whatever the relay does beside the pumps, it does safely. */
  private safely(what: string, fn: () => void) {
    try {
      fn();
    } catch (error) {
      this.log(`${what}: ${error instanceof Error ? error.message : error}`);
    }
  }

  run(): Promise<RelayResult> {
    const { stdin, stdout } = this.options;
    this.child = spawn(this.options.command, this.options.args, {
      stdio: ["pipe", "pipe", "inherit"],
    });
    const childIn = this.child.stdin!;
    const childOut = this.child.stdout!;
    childIn.on("error", () => undefined);
    stdout.on("error", () => undefined);

    // Orca → claude, a whole line at a time.
    lines(
      stdin,
      (line) => {
        const message = parse(line);
        let forward = true;
        if (message)
          this.safely("stdin", () => (forward = this.fromOrca(message)));
        if (forward) this.toChild(line);
      },
      (rest) => {
        if (rest) this.toChild(rest);
        childIn.end();
      },
    );
    // claude → Orca, a whole line at a time.
    lines(
      childOut,
      (line) => {
        this.toOrca(line);
        const message = parse(line);
        if (message)
          this.safely("stdout", () => this.fromClaude(message, line));
      },
      (rest) => {
        if (rest) this.toOrca(rest);
      },
    );
    if (this.session) this.begin();
    this.safely("kim", () => (this.ready = this.setup()));

    return new Promise((resolve) => {
      let ended = false;
      const finish = (code: number | null, signal: NodeJS.Signals | null) => {
        if (ended) return;
        ended = true;
        void this.end(code, signal).then(() => resolve({ code, signal }));
      };
      this.child.on("error", (error) => {
        process.stderr.write(`kim relay: ${error.message}\n`);
        finish(127, null);
      });
      if (this.options.forwardSignals)
        for (const signal of ["SIGTERM", "SIGINT"] as const)
          process.on(signal, () => this.child.kill(signal));
      // Every byte of stdout first, then the exit.
      let exited: [number | null, NodeJS.Signals | null] | null = null;
      let drained = false;
      childOut.on("close", () => {
        drained = true;
        if (exited) finish(...exited);
      });
      this.child.on("exit", (code, signal) => {
        exited = [code, signal];
        if (drained) finish(code, signal);
      });
    });
  }

  private toChild(line: Buffer | string) {
    const input = this.child.stdin!;
    if (input.writable && !input.write(line)) {
      this.options.stdin.pause();
      input.once("drain", () => this.options.stdin.resume());
    }
  }

  private toOrca(line: Buffer | string) {
    const { stdout } = this.options;
    if (!stdout.write(line)) {
      this.child.stdout!.pause();
      stdout.once("drain", () => this.child.stdout!.resume());
    }
  }

  // ------------------------------------------------------------ the stream

  /** A line from Orca: returns false to drop it (an answer kim gave first). */
  private fromOrca(message: Json): boolean {
    if (message.type === "control_response") {
      const response = message.response as Json | undefined;
      const id = String(response?.request_id ?? "");
      if (this.answered.has(id)) return false;
      if (this.pending.has(id)) {
        this.pending.delete(id);
        this.answered.add(id);
        const inner = response?.response as Json | undefined;
        const allowed =
          response?.subtype === "success" && inner?.behavior === "allow";
        this.decided(
          id,
          allowed,
          "orca",
          typeof inner?.message === "string" ? inner.message : null,
        );
        this.event({
          type: "approval.settled",
          session: this.session,
          requestId: id,
          behavior: allowed ? "allow" : "deny",
          by: "orca",
        });
      }
    }
    if (message.type === "user") {
      // Without replays claude doesn't echo it: the transcript takes it here.
      if (!this.replays) this.append(JSON.stringify(message));
      this.running();
    }
    return true;
  }

  private fromClaude(message: Json, line: Buffer) {
    if (
      !this.session &&
      message.type === "system" &&
      typeof message.session_id === "string" &&
      message.session_id
    ) {
      this.session = message.session_id;
      this.begin();
    }
    if (message.type === "stream_event") this.typing(message);
    else {
      if (message.type === "assistant" || message.type === "result")
        this.stopTyping(message);
      this.append(line.toString("utf8"));
    }
    if (
      message.type === "system" &&
      message.subtype === "session_state_changed" &&
      message.state === "running"
    )
      this.running();
    if (message.type === "assistant") {
      const content = (message.message as Json | undefined)?.content;
      const text = Array.isArray(content)
        ? content
            .filter((block: Json) => block?.type === "text")
            .map((block: Json) => String(block.text ?? ""))
            .join("\n")
            .trim()
        : "";
      if (text) this.lastText = text;
    }
    if (message.type === "control_request") {
      const request = message.request as Json | undefined;
      const id = String(message.request_id ?? "");
      if (request?.subtype === "can_use_tool" && id) {
        const tool = String(request.tool_name ?? "tool");
        this.pending.set(id, { tool, input: request.input });
        const description =
          typeof request.description === "string"
            ? cut(request.description, SESSION_LIMITS.description)
            : null;
        this.event({
          type: "approval.requested",
          session: this.session,
          requestId: id,
          tool: cut(tool, 200),
          description,
          input: this.full
            ? cut(JSON.stringify(request.input ?? null), SESSION_LIMITS.input)
            : null,
        });
      }
    }
    if (message.type === "result") {
      this.turn = "stopped";
      const said =
        typeof message.result === "string" && message.result.trim()
          ? message.result.trim()
          : this.lastText;
      this.lastText = null;
      this.event(
        {
          type: "session.stopped",
          session: this.session,
          subtype: typeof message.subtype === "string" ? message.subtype : null,
          lastMessage:
            this.full && said ? cut(said, SESSION_LIMITS.lastMessage) : null,
        },
        true,
      );
    }
  }

  private running() {
    if (this.turn !== "stopped") return;
    this.turn = "live";
    this.event({ type: "session.running", session: this.session });
  }

  /** The session is known: its spool opens and kim hears it began. */
  private begin() {
    const session = this.session!;
    if (this.full) {
      const safe = (part: string) => part.replace(/[^A-Za-z0-9._-]/g, "_");
      this.spool = `${this.options.spoolDir}/${safe(this.options.factoryRef)}/${safe(session)}.jsonl`;
      this.safely("spool", () => {
        mkdirSync(dirname(this.spool!), { recursive: true, mode: 0o700 });
        // A resume carries on the same file.
        if (existsSync(this.spool!))
          this.lineCount = readFileSync(this.spool!, "utf8")
            .split("\n")
            .filter(Boolean).length;
      });
      const early = this.early;
      this.early = [];
      for (const line of early) this.append(line);
    }
    this.event({
      type: this.resumed ? "session.resumed" : "session.started",
      session,
      item: this.options.item,
      role: this.options.role,
      title: this.options.title,
      at: new Date().toISOString(),
      content: this.options.content,
    });
    this.connect();
  }

  /** A line into the spool, and to kim while the owner watches. */
  private append(line: string) {
    if (!this.full) return;
    const text = line.endsWith("\n") ? line.slice(0, -1) : line;
    if (!text.trim()) return;
    if (!this.spool) {
      this.early.push(text);
      return;
    }
    this.safely("spool", () => appendFileSync(this.spool!, `${text}\n`));
    const index = this.lineCount++;
    if (this.watching) this.sendLive(index, text);
  }

  // How a permission request was answered goes in the transcript, at the call
  // it settled: the page shows it there ("Refused by you" and the reason).
  private decided(
    requestId: string,
    allowed: boolean,
    by: "owner" | "orca",
    message: string | null,
  ) {
    this.append(
      JSON.stringify({
        type: "permission_decision",
        request_id: requestId,
        behavior: allowed ? "allow" : "deny",
        by,
        ...(message ? { message } : {}),
      }),
    );
  }

  // ----------------------------------------------------------------- kim

  private async setup() {
    try {
      const { factory, key } = await this.options.kim.resolve();
      this.factory = factory;
      this.key = key;
      this.connect();
    } catch (error) {
      this.log(
        `can't reach the factory (${error instanceof Error ? error.message : error}); the session runs without kim`,
      );
    }
  }

  private sessionPath() {
    return `/api/sessions/factories/${encodeURIComponent(this.factory!)}/sessions/${encodeURIComponent(this.session!)}`;
  }

  /** The socket, once the factory and session are known; again after a drop. */
  private connect() {
    if (
      !this.factory ||
      !this.session ||
      this.socket ||
      this.connecting ||
      this.replaced ||
      this.closing
    )
      return;
    this.connecting = true;
    void this.options.kim
      .socket(`${this.sessionPath()}/relay`)
      .then((socket) => {
        this.connecting = false;
        if (this.closing) return socket.close();
        this.socket = socket;
        socket.onopen = () => {
          this.attempt = 0;
          this.flush();
        };
        socket.onmessage = (event) =>
          this.safely("kim", () => this.fromKim(String(event.data)));
        socket.onerror = () => undefined;
        socket.onclose = (event) => {
          if (this.socket !== socket) return;
          this.socket = null;
          this.watching = false;
          if (this.pinger) clearInterval(this.pinger);
          this.pinger = null;
          if (event.code === 4409) this.replaced = true;
          if (event.code === 4404 || event.code === 1008) this.replaced = true;
          this.reconnect();
        };
        this.pinger = setInterval(() => {
          if (socket.readyState === 1) socket.send("ping");
        }, PING_MS);
        this.pinger.unref?.();
      })
      .catch((error: unknown) => {
        this.connecting = false;
        this.log(
          `can't connect (${error instanceof Error ? error.message : error})`,
        );
        this.reconnect();
      });
  }

  private reconnect() {
    if (this.replaced || this.closing || this.retry) return;
    const [first, most] = this.options.backoffMs ?? [1_000, 30_000];
    const ceiling = Math.min(most, first * 2 ** this.attempt++);
    this.retry = setTimeout(
      () => {
        this.retry = null;
        this.connect();
      },
      ceiling / 2 + Math.random() * (ceiling / 2),
    );
    this.retry.unref?.();
  }

  private open() {
    return this.socket?.readyState === 1 ? this.socket : null;
  }

  /** Sends what waits, while the socket is open. */
  private flush() {
    const socket = this.open();
    if (!socket) return;
    while (this.queue.length) {
      try {
        socket.send(this.queue[0]!);
      } catch {
        return;
      }
      this.queue.shift();
    }
  }

  /**
   * An event for kim, in order: its words sealed in an encrypted factory,
   * and at a stop (`snapshot`) after the transcript's upload.
   */
  private event(event: Json, snapshot = false) {
    // The transcript as it is now: a stop's snapshot is of its own lines,
    // even when kim's factory is known only later.
    const upto = this.lineCount;
    this.chain = this.chain
      .then(async () => {
        // The factory and its key first: a stop before kim is reached still
        // gets its snapshot, and an encrypted factory's words are sealed.
        await this.ready;
        if (snapshot) event.snapshot = await this.uploadSnapshot(upto);
        if (this.key)
          for (const field of ["title", "description", "input", "lastMessage"])
            if (typeof event[field] === "string")
              event[field] = await this.key.seal(event[field]);
        this.queue.push(JSON.stringify({ type: "event", event }));
        while (this.queue.length > RELAY_QUEUE_MAX) this.queue.shift();
        this.flush();
      })
      .catch((error: unknown) =>
        this.log(
          `an event was dropped (${error instanceof Error ? error.message : error})`,
        ),
      );
  }

  /** The spool's first `upto` lines, gzipped (and sealed), to the bucket; what kim records of it. */
  private async uploadSnapshot(upto: number): Promise<Json | null> {
    if (!this.full || !this.spool || !this.factory || !this.session)
      return null;
    try {
      const text = readFileSync(this.spool, "utf8");
      const kept = text
        .split("\n")
        .filter(Boolean)
        .slice(0, upto)
        .map((line) => shrinkLine(line));
      let bytes: Uint8Array = await gzip(Buffer.from(`${kept.join("\n")}\n`));
      if (this.key) bytes = await this.key.sealBytes(bytes);
      if (bytes.length > SESSION_LIMITS.snapshotBytes) {
        this.log("the transcript is too big for a snapshot");
        return null;
      }
      await Promise.race([
        this.options.kim.upload(`${this.sessionPath()}/snapshot`, bytes),
        new Promise((_, fail) =>
          setTimeout(
            () => fail(new Error("timed out")),
            UPLOAD_WAIT_MS,
          ).unref(),
        ),
      ]);
      this.snapshotLines = kept.length;
      return {
        at: new Date().toISOString(),
        bytes: bytes.length,
        lines: kept.length,
      };
    } catch (error) {
      this.log(
        `the snapshot wasn't saved (${error instanceof Error ? error.message : error})`,
      );
      return null;
    }
  }

  private fromKim(data: string) {
    if (data === "pong") return;
    const message = JSON.parse(data) as
      ToRelay | { type: "error"; message: string };
    if (message.type === "error") return this.log(message.message);
    if (message.type === "replaced") {
      this.replaced = true;
      return;
    }
    if (message.type === "watch") {
      if (!this.full) return;
      this.watching = message.on;
      if (!message.on) return;
      this.catchUp(message.from ?? this.snapshotLines);
      return;
    }
    if (message.type === "approve") return void this.approve(message);
    if (message.type === "reply") return void this.reply(message.text);
  }

  /** The owner's answer from kim: to claude, and Orca's prompt cleared. */
  private async approve(message: Extract<ToRelay, { type: "approve" }>) {
    const { requestId, behavior } = message;
    const open = this.pending.get(requestId);
    if (!open || this.answered.has(requestId)) return;
    const said =
      message.message && this.key
        ? await this.key.open(message.message)
        : message.message;
    if (!this.pending.has(requestId)) return;
    this.pending.delete(requestId);
    this.answered.add(requestId);
    this.toChild(
      `${JSON.stringify({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: requestId,
          response:
            behavior === "allow"
              ? { behavior: "allow", updatedInput: open.input ?? {} }
              : { behavior: "deny", message: said || "Denied from kim" },
        },
      })}\n`,
    );
    this.decided(
      requestId,
      behavior === "allow",
      "owner",
      behavior === "allow" ? null : said || "Denied from kim",
    );
    this.toOrca(
      `${JSON.stringify({ type: "control_cancel_request", request_id: requestId })}\n`,
    );
    this.event({
      type: "approval.settled",
      session: this.session,
      requestId,
      behavior,
      by: "owner",
    });
  }

  /** The owner's reply from kim: a user message to claude. */
  private async reply(sealed: string) {
    const text = this.key ? await this.key.open(sealed) : sealed;
    const line = JSON.stringify({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      session_id: this.session,
    });
    this.toChild(`${line}\n`);
    // With replays on, claude echoes it to stdout, and the spool takes it there.
    if (!this.replays) this.append(line);
    this.running();
  }

  /** Watching began: the spool's lines since the owner's snapshot, then each new one. */
  private catchUp(from: number) {
    if (!this.spool) return;
    let all: string[] = [];
    try {
      all = existsSync(this.spool)
        ? readFileSync(this.spool, "utf8").split("\n").filter(Boolean)
        : [];
    } catch {
      return;
    }
    const start = Math.max(0, Math.min(from, all.length));
    all
      .slice(start)
      .forEach((line, index) => this.sendLive(start + index, line));
  }

  /** A live line, batched with its neighbours. */
  private sendLive(index: number, line: string) {
    this.liveLine(index, line);
  }

  // A text delta from the main session: what the agent is typing, for a page that watches.
  private typing(message: Json) {
    if (message.parent_tool_use_id) return;
    const event = message.event as Json | undefined;
    if (event?.type === "message_start") this.partial = "";
    const delta = event?.delta as Json | undefined;
    if (
      event?.type !== "content_block_delta" ||
      delta?.type !== "text_delta" ||
      typeof delta.text !== "string"
    )
      return;
    this.partial += delta.text;
    if (!this.watching || this.partialTimer) return;
    this.partialTimer = setTimeout(() => this.sendPartial(), PARTIAL_EVERY_MS);
  }

  // The finished text (or the turn's end) replaces what was being typed.
  private stopTyping(message: Json) {
    if (message.parent_tool_use_id) return;
    this.partial = "";
    if (this.partialTimer) clearTimeout(this.partialTimer);
    this.partialTimer = null;
  }

  private sendPartial() {
    this.partialTimer = null;
    if (!this.watching || !this.partial) return;
    const typed = this.partial;
    const text =
      typed.length > PARTIAL_MAX ? `…${typed.slice(-PARTIAL_MAX)}` : typed;
    // After the lines before it, so it never lands ahead of them.
    this.flushLive();
    this.liveChain = this.liveChain
      .then(async () => {
        const sealed = this.key ? await this.key.seal(text) : text;
        this.open()?.send(JSON.stringify({ type: "partial", text: sealed }));
      })
      .catch(() => undefined);
  }

  private liveLine(index: number, line: string) {
    if (!this.live.length) this.liveFrom = index;
    else if (this.liveFrom + this.live.length !== index) {
      this.flushLive();
      this.liveFrom = index;
    }
    this.live.push(shrinkLine(line));
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    setImmediate(() => this.flushLive());
  }

  private flushLive() {
    this.flushScheduled = false;
    if (!this.live.length) return;
    const lines = this.live;
    const from = this.liveFrom;
    this.live = [];
    this.liveChain = this.liveChain
      .then(async () => {
        const sealed = this.key
          ? await Promise.all(lines.map((line) => this.key!.seal(line)))
          : lines;
        let batch: string[] = [];
        let size = 0;
        let start = from;
        const send = () => {
          if (!batch.length) return;
          this.open()?.send(
            JSON.stringify({ type: "lines", from: start, lines: batch }),
          );
          start += batch.length;
          batch = [];
          size = 0;
        };
        for (const line of sealed) {
          if (size + line.length > BATCH_BYTES) send();
          batch.push(line);
          size += line.length;
        }
        send();
      })
      .catch(() => undefined);
  }

  /** The child exited: the last snapshot and `session.ended`, waited for a moment. */
  private async end(code: number | null, signal: NodeJS.Signals | null) {
    if (this.session)
      this.event(
        { type: "session.ended", session: this.session, code, signal },
        true,
      );
    const settled = this.chain.then(
      () =>
        new Promise<void>((done) => {
          // Sent, or nobody is there to send to.
          const check = () => {
            this.flush();
            if (!this.queue.length || !this.open()) return done();
            setTimeout(check, 50).unref();
          };
          check();
        }),
    );
    await Promise.race([
      settled,
      new Promise((done) =>
        setTimeout(done, this.options.exitWaitMs ?? 5_000).unref(),
      ),
    ]);
    this.closing = true;
    if (this.retry) clearTimeout(this.retry);
    if (this.pinger) clearInterval(this.pinger);
    try {
      this.socket?.close(1000, "Session ended");
    } catch {
      /* closing */
    }
  }
}
