// The relay tests' fake Claude (tests/helpers/fakeClaude.mjs) writes each line of a turn as its
// own chunk, a gap apart, so a relay test that waits on the wrong line fails every time (#61).
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

const fake = new URL("./helpers/fakeClaude.mjs", import.meta.url).pathname;
const running: Array<() => void> = [];
afterEach(() => {
  while (running.length) running.pop()?.();
});

type Chunk = { at: number; lines: Array<Record<string, unknown>> };

/** The fake, with every chunk it writes to stdout and when it arrived. */
function start(gap?: number) {
  const env = { ...process.env };
  delete env.FAKE_LINE_GAP_MS;
  if (gap !== undefined) env.FAKE_LINE_GAP_MS = String(gap);
  const child = spawn(process.execPath, [fake], {
    env,
    stdio: ["pipe", "pipe", "inherit"],
  });
  running.push(() => child.kill());
  // Each chunk with the lines it finished (a long line can span chunks).
  const chunks: Chunk[] = [];
  let partial = "";
  child.stdout.on("data", (data: Buffer) => {
    const parts = (partial + String(data)).split("\n");
    partial = parts.pop() ?? "";
    chunks.push({
      at: performance.now(),
      lines: parts
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>),
    });
  });
  const send = (value: unknown) =>
    child.stdin.write(`${JSON.stringify(value)}\n`);
  const user = (text: string) =>
    send({ type: "user", message: { role: "user", content: text } });
  const until = async (check: () => boolean, ms = 4_000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error("Timed out waiting");
      await new Promise((done) => setTimeout(done, 5));
    }
  };
  const lines = () => chunks.flatMap((c) => c.lines);
  const has = (type: string) => () => lines().some((l) => l.type === type);
  return { chunks, send, user, until, lines, has };
}

/** The chunks after the init line, each with the types of its lines. */
const turnChunks = (chunks: Chunk[]) =>
  chunks
    .map((c) => ({ ...c, lines: c.lines.filter((l) => l.type !== "system") }))
    .filter((c) => c.lines.length);
const kinds = (c: Chunk) => c.lines.map((l) => String(l.type));

describe("the fake Claude", () => {
  // Timing is checked only where a busy machine can't break it (#206): a pipe may hand over two
  // lines written 25 ms apart as one chunk, and a blocked reader squeezes the gaps it sees, but
  // the whole turn can't arrive sooner than its gaps add up to. Upper bounds are loose for the
  // same reason.
  it("writes a turn's stream_event, assistant and result lines in order, at least 25 ms apart, by default", async () => {
    const f = start();
    await f.until(f.has("system"));
    const from = performance.now();
    f.user("hello");
    await f.until(f.has("result"));
    const turn = turnChunks(f.chunks);
    expect(turn.flatMap(kinds)).toEqual([
      "stream_event",
      "assistant",
      "result",
    ]);
    expect(turn.at(-1)!.at - from).toBeGreaterThanOrEqual(2 * 20);
  });

  it("writes them in one tick with FAKE_LINE_GAP_MS=0", async () => {
    const f = start(0);
    await f.until(f.has("system"));
    f.user("hello");
    await f.until(f.has("result"));
    const turn = turnChunks(f.chunks);
    expect(turn.flatMap(kinds)).toEqual([
      "stream_event",
      "assistant",
      "result",
    ]);
    expect(turn.at(-1)!.at - turn[0].at).toBeLessThan(500);
  });

  it("waits FAKE_LINE_GAP_MS=60 before the result line", async () => {
    const f = start(60);
    await f.until(f.has("system"));
    const from = performance.now();
    f.user("hello");
    await f.until(f.has("result"));
    const turn = turnChunks(f.chunks);
    expect(turn.flatMap(kinds).slice(-2)).toEqual(["assistant", "result"]);
    expect(turn.at(-1)!.at - from).toBeGreaterThanOrEqual(2 * 55);
  });

  it("sends a permission request's tool_use and control_request, then the answer's tool_result, Done line and result after their gaps, in order", async () => {
    const f = start();
    await f.until(f.has("system"));
    f.user("approve-me");
    await f.until(f.has("control_request"));
    expect(turnChunks(f.chunks).flatMap(kinds)).toEqual([
      "assistant",
      "control_request",
    ]);
    const asked = f.chunks.length;
    const answered = performance.now();
    f.send({
      type: "control_response",
      response: { response: { behavior: "allow" } },
    });
    await f.until(f.has("result"));
    const answer = f.chunks.slice(asked);
    expect(answer.flatMap(kinds)).toEqual(["user", "assistant", "result"]);
    expect(answer.at(-1)!.at - answered).toBeGreaterThanOrEqual(2 * 20);
  });

  it("sends the bulk turn's 300 lines with no gap, and its result after a gap", async () => {
    const f = start();
    await f.until(f.has("system"));
    const from = performance.now();
    f.user("many");
    await f.until(f.has("result"));
    // 300 lines 25 ms apart would take 7.5 s; with no gap they take a few ms.
    expect(performance.now() - from).toBeLessThan(3_000);
    const all = turnChunks(f.chunks).flatMap(kinds);
    expect(all.filter((k) => k === "assistant")).toHaveLength(300);
    expect(all.at(-1)).toBe("result");
    expect(f.chunks.at(-1)!.at - from).toBeGreaterThanOrEqual(20);
  });
});
