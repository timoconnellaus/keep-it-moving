import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { z } from "zod";
import { PIN_STATES_BY, pinStates, type PinState } from "./shared/schema.js";

/**
 * A review of a running app: the comments the user pinned to it, where each
 * is in the loop (open, seen, fixed, closed), and what they and the agent
 * said. It lives in one file on this machine and nowhere else: `kim review
 * start` serves it beside the app, and the agent reads it through kim.
 */

/** A review's id, which no interview's can be mistaken for. */
export const REVIEW_ID = /^rv_[a-z0-9]{12}$/;
export const isReviewId = (value: string) => REVIEW_ID.test(value);
export function newReviewId(): string {
  let id = "";
  for (const byte of randomBytes(12)) id += (byte % 36).toString(36);
  return `rv_${id}`;
}

/** After the user's last move, how long before the agent is told, so a burst arrives as one. */
export const REVIEW_SETTLE_MS = 1_500;

const fraction = z.number().finite().min(0).max(1);
const optionalText = (max: number) =>
  z.string().trim().min(1).max(max).nullable().optional();

export const ReviewPinInputSchema = z.object({
  comment: z.string().trim().min(1).max(4_000),
  /** What the element is called: its `data-name`, else a short description. */
  element: z.string().trim().min(1).max(300),
  selector: z.string().trim().min(1).max(1_000).nullable().default(null),
  /** Where in the element, as fractions of its box. */
  fx: fraction,
  fy: fraction,
  /** Where in the page, in its pixels, at `width`. */
  x: z.number().finite().min(0).max(1_000_000),
  y: z.number().finite().min(0).max(1_000_000),
  width: z.number().finite().positive().max(10_000),
  /** The page's path, query and hash, as the app routes them. */
  route: z.string().trim().min(1).max(2_000).startsWith("/"),
  /** The React components it is in, innermost first. */
  component: optionalText(300),
  /** Where the element is written, when the dev build says. */
  source: optionalText(1_000),
  /** The screenshot asked for when it was placed. */
  shot: z
    .string()
    .regex(/^[a-z0-9]{16,40}$/)
    .nullable()
    .optional(),
});

const MessageInputSchema = z.object({
  text: z.string().trim().min(1).max(8_000),
  /** The pin it is about; none for the review as a whole. */
  pin: z.number().int().positive().nullable().optional(),
});
const StateInputSchema = z.object({ state: z.enum(pinStates) });

export type ReviewAuthor = "user" | "agent";

export interface ReviewMessage {
  id: string;
  author: ReviewAuthor;
  text: string;
  /** The pin it is about, or null for the review as a whole. */
  pin: number | null;
  createdAt: string;
}

export interface ReviewPin {
  n: number;
  state: PinState;
  comment: string;
  element: string;
  selector: string | null;
  fx: number;
  fy: number;
  x: number;
  y: number;
  width: number;
  route: string;
  component: string | null;
  source: string | null;
  /** The compiled position `source` was mapped back from (React 19). */
  compiledSource?: string;
  shot: string | null;
  /** The screenshot's file on this machine, or why there isn't one. */
  screenshot?: string;
  screenshotError?: string;
  createdAt: string;
}

/** What a screenshot request came to. */
export interface ShotResult {
  screenshot?: string;
  screenshotError?: string;
  /** The source line, mapped back from the compiled module. */
  source?: string;
  compiledSource?: string;
}

export interface ReviewEvent {
  seq: number;
  type:
    | "pin.added"
    | "pin.reopened"
    | "pin.closed"
    | "pin.seen"
    | "pin.fixed"
    | "message"
    | "finished";
  by: ReviewAuthor;
  pin?: number;
  messageId?: string;
  at: string;
}

interface ReviewData {
  id: string;
  title: string;
  status: "active" | "finished";
  createdAt: string;
  pins: ReviewPin[];
  messages: ReviewMessage[];
  events: ReviewEvent[];
  seq: number;
  /** The agent has every event up to this one. */
  cursor: number;
}

/** What the agent gets: what the user did since it last looked. */
export interface ReviewBatch {
  reviewId: string;
  status: "active" | "finished";
  /** The user finished the review: stop it with `kim review stop`. */
  finished?: true;
  /** New pins, and ones the user reopened: these need work. */
  pins: AgentPin[];
  /** Pins the user closed: done. */
  closed: Array<{ n: number; element: string; comment: string }>;
  /** What the user wrote, on a pin or about the whole review. */
  messages: Array<{
    messageId: string;
    text: string;
    pin?: number;
    element?: string;
  }>;
  /** Pins still waiting on the agent. */
  openPins: number;
  events: ReviewEvent[];
}

export type AgentPin = Omit<ReviewPin, "fx" | "fy" | "shot"> & {
  thread: Array<{ author: ReviewAuthor; text: string }>;
};

export class ReviewStore {
  private data: ReviewData;
  private readonly listeners = new Set<() => void>();
  /** Screenshots that finished before their pin was sent. */
  private readonly shots = new Map<string, ShotResult>();
  /** When the agent last asked for anything, and how many of its waits are open. */
  private agentAt = 0;
  private waiting = 0;

  constructor(
    private readonly file: string,
    initial: { id: string; title: string },
    private readonly now: () => number = Date.now,
  ) {
    let saved: ReviewData | null = null;
    try {
      saved = JSON.parse(readFileSync(file, "utf8")) as ReviewData;
    } catch {
      saved = null;
    }
    this.data =
      saved?.id === initial.id
        ? saved
        : {
            id: initial.id,
            title: initial.title,
            status: "active",
            createdAt: this.stamp(),
            pins: [],
            messages: [],
            events: [],
            seq: 0,
            cursor: 0,
          };
    if (!saved) this.save();
  }

  private stamp() {
    return new Date(this.now()).toISOString();
  }

  private save() {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(this.data, null, 2)}\n`, {
      mode: 0o600,
    });
    renameSync(temporary, this.file);
  }

  private changed(event?: Omit<ReviewEvent, "seq" | "at">) {
    if (event)
      this.data.events.push({
        ...event,
        seq: ++this.data.seq,
        at: this.stamp(),
      });
    this.save();
    for (const listener of [...this.listeners]) listener();
  }

  /** Calls `listener` after every change, until the returned function is called. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get id() {
    return this.data.id;
  }
  get status() {
    return this.data.status;
  }

  private requireActive() {
    if (this.data.status !== "active")
      throw new Error("The review is finished.");
  }

  private pin(n: number | string): ReviewPin {
    const number = Number(String(n).replace(/^#/, ""));
    const pin = this.data.pins.find((item) => item.n === number);
    if (!pin) throw new Error(`No pin ${n} in this review`);
    return pin;
  }

  /** Everything the review's page shows. */
  snapshot() {
    return {
      id: this.data.id,
      title: this.data.title,
      status: this.data.status,
      pins: this.data.pins,
      messages: this.data.messages,
      agent: {
        waiting: this.waiting > 0,
        /** It asked for something in the last minute, or is waiting now. */
        here: this.waiting > 0 || this.now() - this.agentAt < 60_000,
      },
    };
  }

  /** The user pins a comment to the app. */
  addPin(input: unknown): ReviewPin {
    this.requireActive();
    const { comment, ...at } = ReviewPinInputSchema.parse(input);
    const pin: ReviewPin = {
      n: Math.max(0, ...this.data.pins.map((item) => item.n)) + 1,
      state: "open",
      comment,
      ...at,
      component: at.component ?? null,
      source: at.source ?? null,
      shot: at.shot ?? null,
      createdAt: this.stamp(),
    };
    if (pin.shot) applyShot(pin, this.shots.get(pin.shot));
    this.data.pins.push(pin);
    this.changed({ type: "pin.added", by: "user", pin: pin.n });
    return pin;
  }

  /**
   * Moves a pin on: the agent marks it seen or fixed, the user closes or
   * reopens it.
   */
  setPinState(n: number | string, by: ReviewAuthor, input: unknown): ReviewPin {
    this.requireActive();
    const { state } = StateInputSchema.parse(input);
    if (!PIN_STATES_BY[by].includes(state))
      throw new Error(
        by === "agent"
          ? `The agent marks a pin ${PIN_STATES_BY.agent.join(" or ")}; only the user closes or reopens it`
          : `Only the agent marks a pin ${PIN_STATES_BY.agent.join(" or ")}`,
      );
    const pin = this.pin(n);
    if (pin.state === state) return pin;
    pin.state = state;
    this.changed({
      type: `pin.${state === "open" ? "reopened" : state}` as ReviewEvent["type"],
      by,
      pin: pin.n,
    });
    return pin;
  }

  /**
   * A message, on a pin or about the whole review. The user writing on a
   * pin the agent called fixed, or one they closed, reopens it.
   */
  addMessage(by: ReviewAuthor, input: unknown): ReviewMessage {
    this.requireActive();
    const { text, pin: n } = MessageInputSchema.parse(input);
    const pin = n ? this.pin(n) : null;
    const message: ReviewMessage = {
      id: randomBytes(8).toString("hex"),
      author: by,
      text,
      pin: pin?.n ?? null,
      createdAt: this.stamp(),
    };
    this.data.messages.push(message);
    if (
      by === "user" &&
      pin &&
      (pin.state === "fixed" || pin.state === "closed")
    )
      pin.state = "open";
    this.changed({
      type: "message",
      by,
      messageId: message.id,
      ...(pin ? { pin: pin.n } : {}),
    });
    return message;
  }

  /** The user is done reviewing. */
  finish() {
    if (this.data.status === "finished") return;
    this.data.status = "finished";
    this.changed({ type: "finished", by: "user" });
  }

  /** A finished review is carried on: the user reviews again. */
  reopen() {
    if (this.data.status === "active") return;
    this.data.status = "active";
    this.changed();
  }

  /** A screenshot came out, or didn't: its pin, now or when it's sent, says so. */
  resolveShot(id: string, result: ShotResult) {
    this.shots.set(id, { ...this.shots.get(id), ...result });
    const pin = this.data.pins.find((item) => item.shot === id);
    if (!pin) return;
    applyShot(pin, this.shots.get(id));
    this.changed();
  }

  private thread(n: number) {
    return this.data.messages
      .filter((message) => message.pin === n)
      .map(({ author, text }) => ({ author, text }));
  }

  private agentPin(pin: ReviewPin): AgentPin {
    const rest: Partial<ReviewPin> = { ...pin };
    delete rest.fx;
    delete rest.fy;
    delete rest.shot;
    return {
      ...(rest as Omit<ReviewPin, "fx" | "fy" | "shot">),
      x: Math.round(pin.x),
      y: Math.round(pin.y),
      width: Math.round(pin.width),
      thread: this.thread(pin.n),
    };
  }

  /** Every pin, as the agent reads them. */
  agentPins(): AgentPin[] {
    this.touch();
    return this.data.pins.map((pin) => this.agentPin(pin));
  }

  /** The agent asked for something: the page shows it as here. */
  touch() {
    this.agentAt = this.now();
  }

  private pending(): ReviewEvent[] {
    return this.data.events.filter(
      (event) => event.seq > this.data.cursor && event.by === "user",
    );
  }

  /** When what the user did is due to reach the agent, or null when there's nothing. */
  dueAt(): number | null {
    const latest = this.pending().at(-1);
    return latest ? Date.parse(latest.at) + REVIEW_SETTLE_MS : null;
  }

  /**
   * What the user did since the agent last took a batch, counted as
   * delivered from now. A pin both added and closed in between is only
   * closed.
   */
  take(): ReviewBatch {
    this.touch();
    const events = this.pending();
    const last = new Map<number, ReviewEvent["type"]>();
    for (const event of events)
      if (event.pin !== undefined && event.type !== "message")
        last.set(event.pin, event.type);
    // A message on a pin is that pin's news too, unless it's closed.
    for (const event of events)
      if (event.type === "message" && event.pin !== undefined) {
        const pin = this.data.pins.find((item) => item.n === event.pin);
        if (pin && pin.state === "open" && !last.has(pin.n))
          last.set(pin.n, "pin.reopened");
      }
    const pinsBy = (...types: ReviewEvent["type"][]) =>
      this.data.pins.filter((pin) => types.includes(last.get(pin.n)!));
    const batch: ReviewBatch = {
      reviewId: this.data.id,
      status: this.data.status,
      ...(events.some((event) => event.type === "finished")
        ? { finished: true as const }
        : {}),
      pins: pinsBy("pin.added", "pin.reopened")
        .filter((pin) => pin.state !== "closed")
        .map((pin) => this.agentPin(pin)),
      closed: this.data.pins
        .filter(
          (pin) => pin.state === "closed" && last.get(pin.n) !== undefined,
        )
        .map(({ n, element, comment }) => ({ n, element, comment })),
      messages: events
        .filter((event) => event.type === "message")
        .flatMap((event) => {
          const message = this.data.messages.find(
            (item) => item.id === event.messageId,
          );
          if (!message) return [];
          const pin = this.data.pins.find((item) => item.n === message.pin);
          return [
            {
              messageId: message.id,
              text: message.text,
              ...(pin ? { pin: pin.n, element: pin.element } : {}),
            },
          ];
        }),
      openPins: this.data.pins.filter(
        (pin) => pin.state === "open" || pin.state === "seen",
      ).length,
      events,
    };
    if (events.length) {
      this.data.cursor = this.data.seq;
      this.save();
    }
    return batch;
  }

  /**
   * Waits until what the user did is due, or `timeoutMs` passes, and takes
   * it. An empty batch says nothing came. Null when `signal` ended the
   * wait: nothing is taken, since no one is there to have it.
   */
  wait(timeoutMs: number, signal?: AbortSignal): Promise<ReviewBatch | null> {
    this.waiting++;
    this.notify();
    return new Promise<ReviewBatch | null>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = this.now() + timeoutMs;
      const done = () => {
        clearTimeout(timer);
        off();
        signal?.removeEventListener("abort", done);
        this.waiting--;
        resolve(signal?.aborted ? null : this.take());
        this.notify();
      };
      const check = () => {
        clearTimeout(timer);
        const at = Math.min(this.dueAt() ?? Infinity, deadline);
        if (at <= this.now()) return done();
        timer = setTimeout(check, Math.min(at - this.now(), 60_000));
      };
      const off = this.onChange(check);
      signal?.addEventListener("abort", done, { once: true });
      if (signal?.aborted) return done();
      check();
    });
  }

  private notify() {
    for (const listener of [...this.listeners]) listener();
  }
}

function applyShot(pin: ReviewPin, result: ShotResult | undefined) {
  if (!result) return;
  if (result.screenshot) pin.screenshot = result.screenshot;
  if (result.screenshotError) pin.screenshotError = result.screenshotError;
  if (result.source && pin.source === result.compiledSource) {
    pin.source = result.source;
    pin.compiledSource = result.compiledSource!;
  }
}
