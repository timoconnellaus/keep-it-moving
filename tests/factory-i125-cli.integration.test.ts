import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { hubHarness } from "./helpers/harness.js";
import { serveHarness } from "./helpers/serve.js";

const exec = promisify(execFile);
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const tsx = new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url)
  .pathname;
const cli = new URL("../src/cli.ts", import.meta.url).pathname;
const repo = new URL("..", import.meta.url).pathname;

/** The token from the CI run that failed: issued, and starting with `--`. */
const TWO_DASHES = "--gjzhWbrxd1Fx_kJTd-2G9TSENiqXz3";
/** One issued with a single dash. */
const ONE_DASH = "-Gjzhwbrxd1Fx_kJTd-2G9TSENiqXz3A";

/**
 * An interview sent to bob, whose agent works it through the inbox, with
 * the session token set to `token` as if the hub had issued it.
 */
async function inboxWith(token: string) {
  const harness = hubHarness();
  const { store, sql } = harness;
  const session = store.createSession("", { title: "Venue survey" });
  const questions = store.addQuestions(session.id, [
    { prompt: "Which room?", type: "single-choice", options: ["Big", "Small"] },
    { prompt: "Headline?" },
  ]);
  store.assignSession(session.id, "bob@example.com", "Ann");
  sql.all("UPDATE sessions SET token = ? WHERE id = ?", token, session.id);
  const served = await serveHarness(harness, (request) => {
    const url = new URL(request.url);
    const inbox = /^\/api\/sessions\/inbox\/(.+)$/.exec(url.pathname);
    if (!inbox) return harness.app.fetch(request);
    const forwarded = new Request(
      new URL(`/api/inbox/${inbox[1]}`, url),
      request,
    );
    forwarded.headers.set("x-kim-respondent", "bob@example.com");
    forwarded.headers.set("x-kim-drafter", "bob@example.com");
    return harness.app.fetch(forwarded);
  });
  cleanups.push(async () => {
    await served.close();
    setTimeout(() => sql.close(), 3_000).unref();
  });
  const env = { ...process.env };
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.CLAUDE_CODE_REMOTE;
  delete env.CLAUDE_CODE_REMOTE_SESSION_ID;
  const run = async (...args: string[]) => {
    const { stdout } = await exec(process.execPath, [tsx, cli, ...args], {
      env: {
        ...env,
        KEEP_IT_MOVING_URL: served.address,
        KEEP_IT_MOVING_TOKEN: "test",
      },
      cwd: repo,
    });
    return JSON.parse(stdout);
  };
  return { store, session, questions, run };
}

describe("the CLI reads a dash-leading session token as the interview", () => {
  it("drafts with a token that starts with two dashes", async () => {
    const { run, store, session, questions } = await inboxWith(TWO_DASHES);
    expect(await run("draft", TWO_DASHES, "1", "--note", "x")).toMatchObject({
      question: { id: questions[0]!.id, number: 1 },
      url: expect.stringContaining(TWO_DASHES),
    });
    expect(store.drafts(session.id)[questions[0]!.id]).toBeDefined();
  });

  it("sends an answer with that token, as the failed CI run tried to", async () => {
    const { run, store, session } = await inboxWith(TWO_DASHES);
    expect(
      await run("draft", TWO_DASHES, "2", "Welcome", "--send"),
    ).toMatchObject({ sent: true, answer: { text: "Welcome" } });
    expect(store.getSession(session.id, "").questions[1]!.answer).toMatchObject(
      { text: "Welcome", answeredBy: "bob@example.com" },
    );
  });

  it("shows the interview with that token", async () => {
    const { run } = await inboxWith(TWO_DASHES);
    expect(await run("inbox", "show", TWO_DASHES)).toMatchObject({
      id: TWO_DASHES,
      from: "Ann",
    });
  });

  it("clears a draft with that token, the flag still a flag", async () => {
    const { run, store, session, questions } = await inboxWith(TWO_DASHES);
    await run("draft", TWO_DASHES, "1", "--option", "small");
    expect(store.drafts(session.id)[questions[0]!.id]).toBeDefined();
    expect(await run("draft", TWO_DASHES, "1", "--clear")).toMatchObject({
      cleared: true,
    });
    expect(store.drafts(session.id)[questions[0]!.id]).toBeUndefined();
  });

  it("drafts with a token that starts with one dash", async () => {
    const { run, questions } = await inboxWith(ONE_DASH);
    expect(await run("draft", ONE_DASH, "1", "--note", "x")).toMatchObject({
      question: { id: questions[0]!.id, number: 1 },
    });
  });
});
