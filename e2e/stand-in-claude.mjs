#!/usr/bin/env node
// A stand-in for `claude -p --input-format stream-json --output-format stream-json`, for the
// session page's journey (e2e/session-page.spec.ts). It prints the init line, then:
// - a `{ "type": "stand_in", "print": [lines] }` line on stdin (the test, playing Orca, says what
//   Claude prints next) prints those lines as they are;
// - a user message is heard: it prints a `stand_in_heard` system line, which the page ignores;
// - kim's or Orca's `control_response` finishes the asked call: allowed, it ran; denied, the
//   result is the refusal with its message, as Claude Code does.
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const at = args.indexOf("--session-id");
const session = at >= 0 ? args[at + 1] : "stand-in";
const say = (line) =>
  process.stdout.write(`${JSON.stringify({ ...line, session_id: session })}\n`);

// The calls asked for permission, by request id: their tool_use id.
const asked = new Map();

say({
  type: "system",
  subtype: "init",
  session_id: session,
  model: "claude-opus-5-5",
  tools: ["Bash", "Read", "Edit", "Write", "TodoWrite", "Agent"],
});

const input = createInterface({ input: process.stdin });
input.on("line", (raw) => {
  let line;
  try {
    line = JSON.parse(raw);
  } catch {
    return;
  }
  if (line.type === "stand_in") {
    for (const printed of line.print ?? []) {
      if (
        printed.type === "control_request" &&
        printed.request?.subtype === "can_use_tool"
      )
        asked.set(printed.request_id, printed.request.tool_use_id);
      say(printed);
    }
    return;
  }
  if (line.type === "user") {
    const content = line.message?.content;
    if (typeof content === "string")
      say({ type: "system", subtype: "stand_in_heard", text: content });
    return;
  }
  if (line.type === "control_response") {
    const id = line.response?.request_id;
    const tool = asked.get(id);
    if (!tool) return;
    asked.delete(id);
    const answer = line.response?.response ?? {};
    const allowed = answer.behavior === "allow";
    say({
      type: "system",
      subtype: "stand_in_answered",
      text: allowed ? "allow" : "deny",
    });
    say({
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: tool,
            content: allowed ? "Build finished" : String(answer.message ?? ""),
            is_error: !allowed,
          },
        ],
      },
      parent_tool_use_id: null,
    });
  }
});
input.on("close", () => process.exit(0));
