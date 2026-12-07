import { execFile } from "node:child_process";
import { createHmac } from "node:crypto";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMBED_HEADER, WAKE_EVERY_MS } from "../src/server/embeds.js";
import type { LinkedMultica } from "../src/server/hub.js";
import { hubHarness } from "./helpers/harness.js";
import { serveHarness } from "./helpers/serve.js";

const exec = promisify(execFile);
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length) await cleanups.pop()?.();
});

const SECRET = "test-multica-secret";
const MULTICA = "https://multica.test";
const ISSUE_ID = "01a24dbd-7b27-7594-99fe-2d45a62ea66a";
const WORKSPACE = "386db40f-e91f-4005-91af-ff9ca9e1ed0b";

/** What went out to webhooks and Multica, with the response each got. */
function outgoing() {
  const sent: Array<{
    url: string;
    method: string;
    headers: Headers;
    body: string;
  }> = [];
  let comments = 0;
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const entry = {
      url,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: String(init?.body ?? ""),
    };
    sent.push(entry);
    if (url === `${MULTICA}/api/issues/COS-7`)
      return Response.json({ id: ISSUE_ID, identifier: "COS-7" });
    if (url === `${MULTICA}/api/workspaces/${WORKSPACE}`)
      return Response.json({ id: WORKSPACE, name: "Composable" });
    if (url === `${MULTICA}/api/issues/${ISSUE_ID}/comments`)
      return Response.json({ id: `comment-${++comments}` });
    return new Response("ok");
  }) as unknown as typeof globalThis.fetch;
  return { sent, fetch };
}

/** A hub with an interview and two questions, and what it sends out. */
function setup(
  options: { secret?: boolean; linkedMultica?: LinkedMultica } = {},
) {
  const out = outgoing();
  const harness = hubHarness({
    wake: {
      ...(options.secret === false ? {} : { secretKey: SECRET }),
      fetch: out.fetch,
    },
    linkedMultica: options.linkedMultica,
  });
  cleanups.push(() => harness.sql.close());
  const session = harness.store.createSession("", { title: "Venue" });
  const questions = harness.store.addQuestions(session.id, [
    { type: "text", prompt: "Which room?" },
    { type: "text", prompt: "When?" },
  ]);
  const { inject } = harness.app;
  const embed = async () =>
    (
      await inject({ method: "POST", url: `/api/sessions/${session.id}/embed` })
    ).json() as { embedToken: string; embedUrl: string; token: string };
  /** A request the Worker would send for this embed token. */
  const asEmbed = (
    embedToken: string,
    method: string,
    url: string,
    payload?: unknown,
  ) =>
    inject({
      method,
      url,
      payload,
      headers: { [EMBED_HEADER]: embedToken },
    });
  const answer = (index: number, text: string) =>
    harness.store.answerQuestion(session.id, questions[index]!.id, {
      answer: text,
    });
  return {
    ...harness,
    ...out,
    inject,
    session,
    questions,
    embed,
    asEmbed,
    answer,
  };
}

/** Lets the hub's deferred work (deliveries, wakes) run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("embed links", () => {
  it("open one interview's page routes, and nothing else in the workspace", async () => {
    const { embed, asEmbed, session, store, questions } = setup();
    const { embedToken, embedUrl, token } = await embed();
    expect(embedToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(embedUrl).toBe(`https://interviewer.test/e/${embedToken}`);
    const base = `/api/browser/${token}`;
    expect(
      (await asEmbed(embedToken, "GET", `${base}/session`)).json(),
    ).toMatchObject({
      title: "Venue",
    });
    expect(
      (
        await asEmbed(
          embedToken,
          "POST",
          `${base}/questions/${questions[0]!.id}/answer`,
          {
            answer: "The big one",
          },
        )
      ).statusCode,
    ).toBe(200);
    expect(
      (await asEmbed(embedToken, "POST", `${base}/chat`, { text: "Parking?" }))
        .statusCode,
    ).toBe(200);
    // Not the list, not assigning, not another interview, not the agent API.
    const other = store.createSession("", { title: "Other" });
    for (const [method, url] of [
      ["GET", "/api/browser/overview"],
      ["POST", `${base}/assign`],
      ["GET", `${base}/grant`],
      ["GET", `/api/browser/${other.token}/session`],
      ["GET", `/api/sessions/${session.id}`],
      ["GET", "/api/browser/account/multica"],
    ] as const)
      expect(
        (
          await asEmbed(
            embedToken,
            method,
            url,
            method === "POST" ? {} : undefined,
          )
        ).statusCode,
      ).toBe(403);
    // A made-up embed token opens nothing.
    expect(
      (await asEmbed("x".repeat(32), "GET", `${base}/session`)).statusCode,
    ).toBe(403);
  });

  it("stops working when revoked or replaced", async () => {
    const { embed, asEmbed, inject, session } = setup();
    const first = await embed();
    const second = await embed();
    const url = `/api/browser/${first.token}/session`;
    expect((await asEmbed(first.embedToken, "GET", url)).statusCode).toBe(403);
    expect((await asEmbed(second.embedToken, "GET", url)).statusCode).toBe(200);
    const status = (
      await inject({ method: "GET", url: `/api/sessions/${session.id}/embed` })
    ).json();
    expect(status).toMatchObject({ embedded: true, targets: [] });
    const revoked = (
      await inject({
        method: "DELETE",
        url: `/api/sessions/${session.id}/embed`,
      })
    ).json();
    expect(revoked).toMatchObject({ revoked: true, hash: expect.any(String) });
    expect((await asEmbed(second.embedToken, "GET", url)).statusCode).toBe(403);
  });

  it("shows a stopped interview read-only", async () => {
    const { embed, asEmbed, store, session, questions } = setup();
    const { embedToken, token } = await embed();
    store.setSessionStatus(session.id, "stopped");
    const base = `/api/browser/${token}`;
    expect(
      (await asEmbed(embedToken, "GET", `${base}/session`)).json(),
    ).toMatchObject({ status: "stopped" });
    expect(
      (
        await asEmbed(
          embedToken,
          "POST",
          `${base}/questions/${questions[0]!.id}/answer`,
          {
            answer: "Late",
          },
        )
      ).statusCode,
    ).toBe(409);
    expect(
      (await asEmbed(embedToken, "POST", `${base}/chat`, { text: "Hi" }))
        .statusCode,
    ).toBe(409);
  });

  it("refuses an end-to-end encrypted interview", async () => {
    const { inject, sql, session } = setup();
    sql.all("UPDATE sessions SET kid = 'k1' WHERE id = ?", session.id);
    const response = await inject({
      method: "POST",
      url: `/api/sessions/${session.id}/embed`,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "encrypted" });
  });

  it("leaves nothing behind when the interview is deleted", async () => {
    const { embed, inject, session } = setup();
    await embed();
    const deleted = (
      await inject({ method: "DELETE", url: `/api/sessions/${session.id}` })
    ).json();
    expect(deleted.embedHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("wake targets", () => {
  /** A webhook on the interview, and its secret. */
  async function hooked() {
    const s = setup();
    const made = (
      await s.app.inject({
        method: "POST",
        url: `/api/sessions/${s.session.id}/wake`,
        payload: { kind: "webhook", url: "https://hooks.test/kim" },
      })
    ).json() as { secret: string; target: { id: string; config: object } };
    expect(made.secret).toMatch(/^whsec_/);
    expect(made.target.config).not.toHaveProperty("secret");
    return { ...s, secret: made.secret, targetId: made.target.id };
  }
  const webhooks = (sent: ReturnType<typeof outgoing>["sent"]) =>
    sent.filter((entry) => entry.url === "https://hooks.test/kim");

  it("posts a signed webhook when the user answers with no agent connected", async () => {
    const { answer, sent, secret, session } = await hooked();
    answer(0, "The big one");
    await settle();
    const [call] = webhooks(sent);
    expect(call).toBeDefined();
    expect(JSON.parse(call!.body)).toMatchObject({
      interviewId: session.id,
      url: `https://interviewer.test/s/${session.token}`,
      activity: "answer",
      answers: 1,
    });
    expect(call!.headers.get("x-kim-signature")).toBe(
      `sha256=${createHmac("sha256", secret).update(call!.body).digest("hex")}`,
    );
  });

  it("fires at most every two minutes", async () => {
    const { answer, sent, store, session } = await hooked();
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    answer(0, "One");
    await settle();
    answer(1, "Two");
    store.addChatMessage(session.id, "user", { text: "And another thing" });
    await settle();
    expect(webhooks(sent)).toHaveLength(1);
    clock.mockReturnValue(start + WAKE_EVERY_MS + 1);
    store.addChatMessage(session.id, "user", { text: "Still there?" });
    await settle();
    expect(webhooks(sent)).toHaveLength(2);
    expect(JSON.parse(webhooks(sent)[1]!.body)).toMatchObject({
      activity: "message",
      answers: 2,
    });
  });

  it("stays quiet while an agent is connected, and for the agent's own replies", async () => {
    const { answer, sent, store, session, agents } = await hooked();
    store.addChatMessage(session.id, "agent", { text: "Here's a thought" });
    await settle();
    expect(webhooks(sent)).toHaveLength(0);
    // A `kim wait` holding the interview's socket.
    agents.accept({
      sessionId: session.id,
      mode: "attach",
      idle: 0,
      deadline: Date.now() + 60_000,
    });
    answer(0, "While it waits");
    await settle();
    expect(webhooks(sent)).toHaveLength(0);
  });

  it("can be removed", async () => {
    const { answer, sent, app, session, targetId } = await hooked();
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/sessions/${session.id}/wake/${targetId}`,
        })
      ).statusCode,
    ).toBe(200);
    answer(0, "Nobody hears");
    await settle();
    expect(webhooks(sent)).toHaveLength(0);
  });
});

describe("Multica", () => {
  /** The account connected to Multica, and an embed comment on COS-7. */
  async function connected() {
    const s = setup();
    const saved = await s.app.inject({
      method: "PUT",
      url: "/api/browser/account/multica",
      payload: {
        serverUrl: `${MULTICA}/`,
        token: "mul_secret_token",
      },
    });
    expect(saved.json()).toMatchObject({
      available: true,
      account: { serverUrl: MULTICA },
    });
    expect(saved.json().account).not.toHaveProperty("workspaceId");
    const { embedToken, embedUrl } = await s.embed();
    const target = await s.app.inject({
      method: "POST",
      url: `/api/sessions/${s.session.id}/wake`,
      payload: {
        kind: "multica",
        issue: "COS-7",
        workspaceId: WORKSPACE,
        embedToken,
      },
    });
    expect(target.statusCode).toBe(200);
    return { ...s, embedUrl, target: target.json() };
  }

  it("keeps the token sealed, and never shows it to the page", async () => {
    const { sql, app } = await connected();
    const [row] = sql.all("SELECT token FROM multica_account");
    expect(String(row!.token)).toMatch(/^v1\./);
    expect(String(row!.token)).not.toContain("mul_secret_token");
    const settings = await app.inject({
      method: "GET",
      url: "/api/browser/account/multica",
    });
    expect(settings.body).not.toContain("mul_secret_token");
    // The test names the workspace; the connection keeps none.
    const unnamed = await app.inject({
      method: "POST",
      url: "/api/browser/account/multica/test",
    });
    expect(unnamed.json()).toMatchObject({
      error: "Name a workspace to test with",
    });
    const test = await app.inject({
      method: "POST",
      url: "/api/browser/account/multica/test",
      payload: { workspaceId: WORKSPACE },
    });
    expect(test.json()).toEqual({ ok: true, workspace: "Composable" });
  });

  it("posts the embed comment as the user, framing the embed link", async () => {
    const { sent, target, embedUrl } = await connected();
    const post = sent.find((entry) => entry.method === "POST")!;
    expect(post.url).toBe(`${MULTICA}/api/issues/${ISSUE_ID}/comments`);
    expect(post.headers.get("authorization")).toBe("Bearer mul_secret_token");
    expect(post.headers.get("x-workspace-id")).toBe(WORKSPACE);
    const { content, parent_id } = JSON.parse(post.body);
    expect(parent_id).toBeUndefined();
    expect(content).toContain(
      `Interview: Venue. Answer here, or open it: ${embedUrl}`,
    );
    expect(content).toContain("```html");
    expect(content).toContain(`<iframe src="${embedUrl}"`);
    expect(target).toMatchObject({
      issueId: ISSUE_ID,
      commentId: "comment-1",
      target: {
        kind: "multica",
        config: { issue: "COS-7", commentId: "comment-1" },
      },
    });
  });

  it("wakes the issue's agent with a reply under the embed comment", async () => {
    const { sent, answer, store, session } = await connected();
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    answer(0, "The big one");
    await settle();
    const replies = () =>
      sent
        .filter((entry) => entry.method === "POST")
        .slice(1)
        .map((entry) => JSON.parse(entry.body));
    expect(replies()).toEqual([
      { content: "Answering in kim (1 new answer)", parent_id: "comment-1" },
    ]);
    clock.mockReturnValue(start + WAKE_EVERY_MS);
    store.markDelivered(
      session.id,
      store.undeliveredEvents(session.id).at(-1)!.id,
    );
    store.addChatMessage(session.id, "user", { text: "Hello?" });
    await settle();
    expect(replies().at(-1)).toEqual({
      content: "Message in kim",
      parent_id: "comment-1",
    });
  });

  it("is one connection for linked logins, whichever saved it", async () => {
    // Ann's browser login saved it; her CLI is signed in as a linked login.
    const browser = setup();
    await browser.app.inject({
      method: "PUT",
      url: "/api/browser/account/multica",
      payload: { serverUrl: MULTICA, token: "mul_secret_token" },
    });
    const linked: LinkedMultica = {
      find: async () =>
        (
          await browser.app.inject({ method: "GET", url: "/internal/multica" })
        ).json().account,
      clear: async () =>
        void (await browser.app.inject({
          method: "DELETE",
          url: "/internal/multica",
        })),
    };
    const cli = setup({ linkedMultica: linked });
    expect(
      (
        await cli.app.inject({
          method: "GET",
          url: "/api/browser/account/multica",
        })
      ).json().account,
    ).toMatchObject({ serverUrl: MULTICA });
    const { embedToken } = await cli.embed();
    const target = await cli.app.inject({
      method: "POST",
      url: `/api/sessions/${cli.session.id}/wake`,
      payload: {
        kind: "multica",
        issue: "COS-7",
        workspaceId: WORKSPACE,
        embedToken,
      },
    });
    expect(target.statusCode).toBe(200);
    const post = cli.sent.find((entry) => entry.method === "POST")!;
    expect(post.headers.get("authorization")).toBe("Bearer mul_secret_token");
    // Saving from the other login leaves the account one connection.
    await cli.app.inject({
      method: "PUT",
      url: "/api/browser/account/multica",
      payload: { serverUrl: MULTICA, token: "mul_newer_token" },
    });
    expect(
      (
        await browser.app.inject({ method: "GET", url: "/internal/multica" })
      ).json().account,
    ).toBeNull();
  });

  it("hands back the embed comment for an agent to post itself", async () => {
    const { embed } = setup();
    const made = await embed();
    const { comment } = made as unknown as { comment: string };
    expect(comment).toContain(made.embedUrl);
    expect(comment).toContain("```html");
  });

  it("is unavailable without the Worker secret", async () => {
    const { app, session } = setup({ secret: false });
    expect(
      (
        await app.inject({ method: "GET", url: "/api/browser/account/multica" })
      ).json(),
    ).toEqual({ available: false, account: null });
    const refused = await app.inject({
      method: "POST",
      url: `/api/sessions/${session.id}/wake`,
      payload: { kind: "multica", issue: "COS-7" },
    });
    expect(refused.statusCode).toBe(503);
  });
});

describe("the CLI", () => {
  const tsx = new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url)
    .pathname;
  const cli = new URL("../src/cli.ts", import.meta.url).pathname;
  const env = (address: string, extra: Record<string, string> = {}) => {
    const base = { ...process.env };
    delete base.CLAUDE_CODE_SESSION_ID;
    delete base.MULTICA_TASK_ID;
    delete base.MULTICA_TASK_ENV_FILE;
    delete base.MULTICA_AGENT_ID;
    return {
      ...base,
      KEEP_IT_MOVING_URL: address,
      KEEP_IT_MOVING_TOKEN: "test",
      ...extra,
    };
  };

  it("creates an interview with an embed link and a webhook", async () => {
    const harness = hubHarness();
    const server = await serveHarness(harness);
    cleanups.push(async () => {
      await server.close();
      setTimeout(() => harness.sql.close(), 3_000).unref();
    });
    const { stdout } = await exec(
      process.execPath,
      [
        tsx,
        cli,
        "session",
        "create",
        "--title",
        "Embedded",
        "--embed",
        "--webhook",
        "https://hooks.test/kim",
      ],
      { env: env(server.address) },
    );
    const created = JSON.parse(stdout);
    expect(created.embedUrl).toMatch(/\/e\/[A-Za-z0-9_-]{32}$/);
    expect(created.webhook).toMatchObject({
      secret: expect.stringMatching(/^whsec_/),
      target: { kind: "webhook" },
    });
    const shown = JSON.parse(
      (
        await exec(
          process.execPath,
          [tsx, cli, "session", "embed", created.id],
          {
            env: env(server.address),
          },
        )
      ).stdout,
    );
    expect(shown).toMatchObject({
      embedded: true,
      targets: [{ kind: "webhook" }],
    });
  });

  it("keeps every hook out of a Multica run, a warm process's too", async () => {
    for (const multica of [
      { MULTICA_TASK_ID: "task-1" },
      // A warm process: the task's variables are in a file.
      { MULTICA_TASK_ENV_FILE: "/tmp/task-env.json", MULTICA_AGENT_ID: "a-1" },
    ])
      for (const event of ["post-tool-use", "stop", "session-end"]) {
        const { stdout, stderr } = await exec(
          process.execPath,
          [tsx, cli, "hook", event],
          { env: env("http://127.0.0.1:9", multica) },
        );
        expect(stdout).toBe("");
        expect(stderr).toBe("");
      }
  });
});
