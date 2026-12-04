// Item i24's stand-in for `claude` in stream-json mode, run under `kim factory relay` by the
// session page's journey. It plays a builder session for item i694 as Claude Code prints it: an
// init line naming the model, thinking, the agent's words, tool calls with their results (Bash,
// Read, Edit, TodoWrite, a subagent with its own calls), partial text while it types, permission
// requests and results with their cost. What it does next is set by the line Orca sends:
//
// - a user message starting "Build": the first turn, three steps of tool calls, then a result;
// - "Keep going": a step with one command, then it types, and waits for `{"type":"fake.next"}`;
// - "Approve this": a command that asks for permission, then goes on with the answer;
// - anything else: it answers "You said: <text>".
import process from "node:process";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const at = args.indexOf("--session-id");
const session = at >= 0 ? args[at + 1] : "i24-session";
const MODEL = "claude-opus-5-5";
const ROOT = "/work/app";

const say = (value) =>
  process.stdout.write(
    `${JSON.stringify({ ...value, session_id: session })}\n`,
  );

let counter = 0;
let cost = 0;
let context = 45_000;
const usage = () => ({
  input_tokens: 1_200,
  cache_read_input_tokens: context - 5_000,
  cache_creation_input_tokens: 3_800,
  output_tokens: 400,
});
const assistant = (content, parent = null) =>
  say({
    type: "assistant",
    message: {
      id: `msg-${++counter}`,
      type: "message",
      role: "assistant",
      model: MODEL,
      content,
      usage: usage(),
    },
    parent_tool_use_id: parent,
  });
const toolResult = (id, content, isError = false, parent = null) =>
  say({
    type: "user",
    message: {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: id, content, is_error: isError },
      ],
    },
    parent_tool_use_id: parent,
  });
const call = (name, input, output, { isError = false, parent = null } = {}) => {
  const id = `toolu-${++counter}`;
  assistant([{ type: "tool_use", id, name, input }], parent);
  if (output !== undefined) toolResult(id, output, isError, parent);
  return id;
};
const text = (words, parent = null) =>
  assistant([{ type: "text", text: words }], parent);
const result = (words, spent) => {
  cost += spent;
  say({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 42_000,
    num_turns: 6,
    result: words,
    total_cost_usd: cost,
    usage: usage(),
  });
};
const typing = (words) =>
  say({
    type: "stream_event",
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: words },
    },
    parent_tool_use_id: null,
  });

function firstTurn() {
  assistant([
    {
      type: "thinking",
      thinking:
        "I should find where the tool timeout is set first. Then I will raise it and run the tests.",
      signature: "sig",
    },
  ]);
  text("I'll find where the tool timeout is set.");

  // Step 1: searching, four calls, one of them failed.
  call(
    "Bash",
    { command: "grep -rn timeout src/server", description: "Find the timeout" },
    "src/server/tools.ts:12:  timeout: 30000,\nsrc/server/limits.ts:4:  timeout: 5000,",
  );
  call(
    "Bash",
    { command: "ls src/legacy", description: "Look for old tools" },
    "ls: src/legacy: No such file or directory",
    { isError: true },
  );
  call(
    "Read",
    { file_path: `${ROOT}/src/server/tools.ts` },
    "export const tools = {\n  timeout: 30000,\n};",
  );
  call(
    "Bash",
    { command: "git log --oneline -3", description: "Recent changes" },
    "Add the tools\nFirst version",
  );
  text("Found it in the tools file. Planning the change.");

  // Step 2: a checklist and a subagent with its own calls.
  call(
    "TodoWrite",
    {
      todos: [
        {
          content: "Find the timeout",
          status: "completed",
          activeForm: "Finding the timeout",
        },
        {
          content: "Raise the tool timeout",
          status: "in_progress",
          activeForm: "Raising the tool timeout",
        },
        {
          content: "Run the tests",
          status: "pending",
          activeForm: "Running the tests",
        },
      ],
    },
    "Todos have been modified successfully.",
  );
  const task = call("Agent", {
    description: "Find callers of the timeout",
    subagent_type: "Explore",
    prompt: "Find every caller of the tool timeout in src.",
  });
  call(
    "Bash",
    { command: "grep -rln tools.timeout src", description: "Find callers" },
    "src/server/run.ts\nsrc/server/queue.ts",
    { parent: task },
  );
  text("Two files read the timeout: run.ts and queue.ts.", task);
  toolResult(task, "Two files read the timeout: run.ts and queue.ts.");
  text("Raising the timeout now.");

  // Step 3: the edit, then the tests.
  call(
    "Edit",
    {
      file_path: `${ROOT}/src/server/tools.ts`,
      old_string: "  timeout: 30000,",
      new_string: "  timeout: 60000,",
    },
    "The file has been updated.",
  );
  call(
    "Bash",
    { command: "npm test", description: "Run the tests" },
    "Tests  42 passed (42)",
  );
  text(
    [
      "Raised the tool timeout from 30 to 60 seconds, and the tests pass.",
      "",
      "What I checked:",
      "",
      ...Array.from(
        { length: 30 },
        (_, n) => `- Caller ${n + 1} keeps working with the longer timeout.`,
      ),
    ].join("\n"),
  );
  result("Raised the tool timeout from 30 to 60 seconds.", 0.4213);
}

let next = null;
function keepGoing() {
  context = 52_000;
  text("Running the slow tests once more.");
  call(
    "Bash",
    { command: "npm run test:slow", description: "Run the slow tests" },
    "Tests  12 passed (12)",
  );
  typing("The slow tests ");
  typing("are");
  next = () => {
    text("The slow tests are passing too.");
    result("The slow tests are passing too.", 0.1318);
  };
}

let asked = 0;
let waiting = null;
function approveThis() {
  const request = `req-${++asked}`;
  const command = asked === 1 ? "npm run build" : "git push";
  const description = asked === 1 ? "Build the app" : "Push the branch";
  const id = call("Bash", { command, description });
  waiting = { request, id };
  say({
    type: "control_request",
    request_id: request,
    request: {
      subtype: "can_use_tool",
      tool_name: "Bash",
      display_name: "Bash",
      input: { command, description },
      description,
      tool_use_id: id,
    },
  });
}

function answered(answer) {
  const { id } = waiting;
  waiting = null;
  if (answer.behavior === "allow") {
    toolResult(id, "Built in 3s");
    text("The build passed.");
    result("The build passed.", 0.06);
  } else {
    toolResult(id, answer.message || "Refused", true);
    text("Understood, I won't push.");
    result("Understood, I won't push.", 0.02);
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.type === "control_response" && waiting) {
    answered(message.response?.response ?? {});
    return;
  }
  if (message.type === "fake.next" && next) {
    const go = next;
    next = null;
    go();
    return;
  }
  if (message.type !== "user") return;
  const content = message.message?.content;
  const said =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((block) => block?.text ?? "").join("")
        : "";
  if (said.startsWith("Build")) return firstTurn();
  if (said === "Keep going") return keepGoing();
  if (said === "Approve this") return approveThis();
  text(`You said: ${said}`);
  result(`You said: ${said}`, 0.01);
});
input.on("close", () => process.exit(0));
say({
  type: "system",
  subtype: "init",
  model: MODEL,
  tools: ["Bash", "Read", "Edit", "Write", "TodoWrite", "Agent"],
});
