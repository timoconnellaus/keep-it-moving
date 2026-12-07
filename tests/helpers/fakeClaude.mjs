// A stand-in for `claude` in stream-json mode, for the relay's tests: it
// prints the lines Claude Code prints (an init line, assistant messages, a
// permission request, a result) and records every line it reads.
//
// Each line of a turn after the first is its own write, `FAKE_LINE_GAP_MS`
// (default 25) after the one before, so the relay sees them as separate
// chunks in order, as from Claude Code, and a test that waits on an earlier
// line than the one it asserts on fails every time (issue #61). 0 writes a
// turn's lines in one tick.
import { appendFileSync } from "node:fs";
import process from "node:process";
import { createInterface } from "node:readline";
import { setTimeout } from "node:timers";

const args = process.argv.slice(2);
const named = (flag) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};
const session = named("--session-id") ?? named("--resume") ?? "fake-session-1";
const log = process.env.FAKE_LOG;
const gap = Number(process.env.FAKE_LINE_GAP_MS ?? 25);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
// Lines go out one after another, across turns. `together` sends a line with
// no gap before it (the bulk turn's lines).
let queue = Promise.resolve();
let first = true;
const say = (value, { together = false } = {}) => {
  const line = `${JSON.stringify(value)}\n`;
  const wait = !first && !together && gap > 0;
  first = false;
  queue = queue.then(async () => {
    if (wait) await pause(gap);
    process.stdout.write(line);
  });
};
// A new turn: its first line goes with no gap.
const turn = () => {
  first = true;
};
const assistant = (content, options) =>
  say(
    {
      type: "assistant",
      message: { role: "assistant", content },
      session_id: session,
    },
    options,
  );
const result = (text) =>
  say({
    type: "result",
    subtype: "success",
    result: text,
    session_id: session,
    is_error: false,
  });

let waiting = null;
let asked = 0;
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  if (log) appendFileSync(log, `${line}\n`);
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.type === "control_response" && waiting) {
    const answer = message.response?.response ?? {};
    const id = waiting;
    waiting = null;
    turn();
    say({
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: `tool-${id}`,
            content: answer.behavior === "allow" ? "ran" : answer.message,
            is_error: answer.behavior !== "allow",
          },
        ],
      },
      session_id: session,
    });
    assistant([{ type: "text", text: `Done: ${answer.behavior}` }]);
    result(`Done: ${answer.behavior}`);
    return;
  }
  if (message.type !== "user") return;
  turn();
  if (process.argv.includes("--replay-user-messages"))
    say({ ...message, session_id: session, isReplay: true });
  const text = message.message?.content;
  if (text === "approve-me") {
    const id = `req-${++asked}`;
    waiting = id;
    assistant([
      {
        type: "tool_use",
        id: `tool-${id}`,
        name: "Bash",
        input: { command: "ls -la", description: "List files" },
      },
    ]);
    say({
      type: "control_request",
      request_id: id,
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        display_name: "Bash",
        input: { command: "ls -la", description: "List files" },
        description: "List files",
        tool_use_id: `tool-${id}`,
      },
    });
    return;
  }
  if (text === "typing") {
    // Text deltas, a pause, then the finished text.
    for (const part of ["The slow ", "tests are"])
      say({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: part },
        },
        parent_tool_use_id: null,
        session_id: session,
      });
    setTimeout(() => {
      turn();
      assistant([{ type: "text", text: "The slow tests are fixed." }]);
      result("The slow tests are fixed.");
    }, 300);
    return;
  }
  if (text === "many") {
    for (let n = 0; n < 300; n++)
      assistant([{ type: "text", text: `line ${n} ${"x".repeat(n * 7)}` }], {
        together: n > 0,
      });
    result("many done");
    return;
  }
  say({
    type: "stream_event",
    event: { type: "content_block_delta", delta: { text: "Hi" } },
    session_id: session,
  });
  assistant([{ type: "text", text: `You said: ${text}` }]);
  result(`You said: ${text}`);
});
input.on("close", () => {
  // Whatever is still to be written goes first.
  void queue.then(() => process.exit(Number(process.env.FAKE_EXIT ?? 0)));
});
say({ type: "system", subtype: "init", session_id: session, tools: ["Bash"] });
