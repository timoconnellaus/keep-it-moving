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
  it("writes a turn's stream_event, assistant and result lines as separate chunks, each at least 25 ms apart, by default", async () => {
    const f = start();
    await f.until(f.has("system"));
    f.user("hello");
    await f.until(f.has("result"));
    const turn = turnChunks(f.chunks);
    expect(turn.map(kinds)).toEqual([
      ["stream_event"],
      ["assistant"],
      ["result"],
    ]);
    for (let n = 1; n < turn.length; n++)
      expect(turn[n].at - turn[n - 1].at).toBeGreaterThanOrEqual(20);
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
    expect(turn.at(-1)!.at - turn[0].at).toBeLessThan(20);
  });

  it("waits FAKE_LINE_GAP_MS=60 before the result line", async () => {
    const f = start(60);
    await f.until(f.has("system"));
    f.user("hello");
    await f.until(f.has("result"));
    const turn = turnChunks(f.chunks);
    expect(turn.map(kinds).slice(-2)).toEqual([["assistant"], ["result"]]);
    expect(turn.at(-1)!.at - turn.at(-2)!.at).toBeGreaterThanOrEqual(55);
  });

  it("sends a permission request's tool_use and control_request apart, and the answer's tool_result, Done line and result apart, in order", async () => {
    const f = start();
    await f.until(f.has("system"));
    f.user("approve-me");
    await f.until(f.has("control_request"));
    expect(turnChunks(f.chunks).map(kinds)).toEqual([
      ["assistant"],
      ["control_request"],
    ]);
    const asked = f.chunks.length;
    f.send({
      type: "control_response",
      response: { response: { behavior: "allow" } },
    });
    await f.until(f.has("result"));
    const answer = f.chunks.slice(asked);
    expect(answer.map(kinds)).toEqual([["user"], ["assistant"], ["result"]]);
    for (let n = 1; n < answer.length; n++)
      expect(answer[n].at - answer[n - 1].at).toBeGreaterThanOrEqual(20);
  });

  it("sends the bulk turn's 300 lines with no gap, under 1 s, and its result after a gap", async () => {
    const f = start();
    await f.until(f.has("system"));
    const from = performance.now();
    f.user("many");
    await f.until(f.has("result"));
    expect(performance.now() - from).toBeLessThan(1_000);
    const turn = turnChunks(f.chunks);
    const bulk = turn.filter((c) => kinds(c).includes("assistant"));
    expect(bulk.flatMap(kinds)).toHaveLength(300);
    expect(kinds(turn.at(-1)!)).toEqual(["result"]);
    expect(turn.at(-1)!.at - bulk.at(-1)!.at).toBeGreaterThanOrEqual(20);
  });
});
