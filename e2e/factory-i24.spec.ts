import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { scene } from "./factory-scene.js";
import { CLI, KIM_HOME, REPO, factoryPath, kimEnv, seed } from "./helpers.js";

// Item i24: a session's page reads like a chat. The agent's words on the left, the factory's
// prompts and the owner's replies on the right, tool calls grouped by step, an approval card and
// a status line docked at the bottom, and a reply box. A real `kim factory relay` runs a stand-in
// for Claude (factory-i24-claude.mjs) that plays i694's builder session; this test is Orca,
// writing to the relay's stdin and reading its stdout.

const FAKE = join(REPO, "e2e/factory-i24-claude.mjs");

interface Relay {
  child: ChildProcessWithoutNullStreams;
  /** Everything the relay passed back to Orca. */
  out: () => string;
  /** A line from Orca to the session. */
  send: (value: object) => void;
  user: (text: string) => void;
  path: string;
}

function relay(session: string): Relay {
  const child = spawn(
    "node",
    [
      CLI,
      "factory",
      "relay",
      seed().factory.id,
      "--item",
      "i694",
      "--role",
      "builder",
      "--title",
      "Raise the tool timeout",
      "--",
      process.execPath,
      FAKE,
      "--session-id",
      session,
    ],
    { env: kimEnv(), cwd: join(KIM_HOME, "work"), stdio: "pipe" },
  );
  let out = "";
  child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
  child.stderr.on("data", () => undefined);
  const send = (value: object) =>
    child.stdin.write(`${JSON.stringify(value)}\n`);
  return {
    child,
    out: () => out,
    send,
    user: (text) =>
      send({
        type: "user",
        message: { role: "user", content: text },
        parent_tool_use_id: null,
        session_id: "",
      }),
    path: factoryPath(`/sessions/${encodeURIComponent(session)}`),
  };
}

const results = (r: Relay) =>
  r
    .out()
    .split("\n")
    .filter((line) => line.includes('"type":"result"')).length;

async function turnEnds(r: Relay, count: number) {
  await expect
    .poll(() => results(r), { timeout: 30_000 })
    .toBeGreaterThanOrEqual(count);
}

const steps = (page: Page) => page.getByTestId("step");
const line = (group: Locator) => group.locator("summary").first();
const isPhone = () => test.info().project.name === "phone";

/** True when the element's text is red: a failure or a refusal. */
async function red(locator: Locator) {
  const [r, g, b] = await locator.evaluate((el) => {
    // Any colour syntax, read back as a pixel.
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d")!;
    context.fillStyle = getComputedStyle(el).color;
    context.fillRect(0, 0, 1, 1);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  });
  return r! >= 140 && r! > g! + 60 && r! > b! + 60;
}

/** The dock (approval card and status line) stays in view at the bottom while the transcript scrolls. */
async function docked(page: Page, dock: Locator) {
  await page
    .getByText("I'll find where the tool timeout is set.")
    .scrollIntoViewIfNeeded();
  await expect(
    page.getByText("I'll find where the tool timeout is set."),
  ).toBeInViewport();
  await expect(dock).toBeInViewport();
  const box = (await dock.boundingBox())!;
  const height = page.viewportSize()!.height;
  expect(box.y + box.height).toBeGreaterThan(height * 0.6);
  expect(box.y + box.height).toBeLessThanOrEqual(height + 1);
}

test.describe("a session's page reads like a chat", () => {
  test(
    "i694's builder session, from the first turn to its end",
    { tag: "@phone" },
    async ({ page }) => {
      test.setTimeout(300_000);
      const r = relay(`i24-${test.info().project.name}-${Date.now()}`);
      try {
        r.user("Build item i694: raise the tool timeout.");
        await turnEnds(r, 1);

        await scene(
          page,
          "Opening i694's builder session shows its steps grouped, the current group open, and the edit to tools.ts as a diff",
          async () => {
            await page.goto(r.path);
            await expect(steps(page)).toHaveCount(3, { timeout: 20_000 });
            const [search, plan, edit] = [
              steps(page).nth(0),
              steps(page).nth(1),
              steps(page).nth(2),
            ];
            await expect(edit).toHaveAttribute("open", "");
            await expect(search).not.toHaveAttribute("open", "");
            await expect(plan).not.toHaveAttribute("open", "");
            await expect(edit).toContainText("src/server/tools.ts");
            await expect(
              edit.locator("del", { hasText: "timeout: 30000" }),
            ).toBeVisible();
            await expect(
              edit.locator("ins", { hasText: "timeout: 60000" }),
            ).toBeVisible();
            // The prompt and the agent's words, each on its side.
            await expect(
              page.getByText("Build item i694: raise the tool timeout."),
            ).toBeVisible();
            await expect(
              page.getByText("Raising the timeout now."),
            ).toBeVisible();
          },
        );

        await scene(
          page,
          "A folded step's line counts its calls and shows the failed one in red; opened, a command's output stays folded and a read shows its file",
          async () => {
            const search = steps(page).nth(0);
            await expect(line(search)).toContainText(/\b4\b/);
            const failed = line(search).getByText(/1 (failed|refused)/);
            await expect(failed).toBeVisible();
            expect(await red(failed)).toBe(true);
            await expect(
              search
                .getByText("grep -rn timeout src/server")
                .filter({ visible: true }),
            ).toHaveCount(0);
            await line(search).click();
            await expect(search).toHaveAttribute("open", "");
            const command = search.getByText("grep -rn timeout src/server");
            await expect(command).toBeVisible();
            await expect(
              search.getByText(/limits\.ts:4/).filter({ visible: true }),
            ).toHaveCount(0);
            await expect(
              search
                .getByText("src/server/tools.ts")
                .filter({ visible: true })
                .first(),
            ).toBeVisible();
            await command.click();
            await expect(
              search
                .getByText(/limits\.ts:4/)
                .filter({ visible: true })
                .first(),
            ).toBeVisible();
          },
        );

        await scene(
          page,
          "Thinking is one line, a checklist is checked off, and a subagent's own calls are grouped under it",
          async () => {
            await expect(
              page.getByText(
                "I should find where the tool timeout is set first.",
              ),
            ).toBeVisible();
            await expect(
              page.getByText(/Then I will raise it/),
            ).not.toBeVisible();
            const plan = steps(page).nth(1);
            await line(plan).click();
            await expect(
              plan.getByRole("checkbox", { name: "Find the timeout" }),
            ).toBeChecked();
            await expect(
              plan.getByRole("checkbox", { name: "Run the tests" }),
            ).not.toBeChecked();
            const subagent = plan.getByTestId("subagent");
            await expect(subagent).toHaveCount(1);
            await expect(subagent).toContainText("Find callers of the timeout");
            await expect(
              subagent.getByText("tools.timeout").filter({ visible: true }),
            ).toHaveCount(0);
            await subagent.locator("summary").first().click();
            await expect(
              subagent
                .getByText("tools.timeout")
                .filter({ visible: true })
                .first(),
            ).toBeVisible();
            // Its own words are inside it, not in the session's own chat.
            const words = "Two files read the timeout: run.ts and queue.ts.";
            const everywhere = await page.getByText(words).count();
            expect(everywhere).toBeGreaterThan(0);
            expect(await subagent.getByText(words).count()).toBe(everywhere);
            await expect(steps(page)).toHaveCount(3);
          },
        );

        await scene(
          page,
          "While the session works, the page shows the agent typing and the status line: working, this turn's time, total time, cost, context used and Opus",
          async () => {
            r.user("Keep going");
            await expect(
              page.getByText("The slow tests are", { exact: false }).first(),
            ).toBeVisible({ timeout: 20_000 });
            await expect(
              page.getByText("The slow tests are passing too."),
            ).toHaveCount(0);
            await expect(steps(page)).toHaveCount(4);
            await expect(steps(page).nth(3)).toHaveAttribute("open", "");
            await expect(steps(page).nth(2)).not.toHaveAttribute("open", "");
            const status = page.getByLabel("Session status");
            await expect(status).toBeVisible();
            await expect(status).toContainText("Working");
            await expect(status).toContainText(/\d+s this turn/);
            await expect(status).toContainText(
              /\d+[smh]\b.*total|total.*\d+[smh]\b/,
            );
            await expect(status).toContainText("$0.42");
            await expect(status).toContainText("52k context");
            await expect(status).toContainText("Opus");
            await expect(status).not.toContainText("claude-opus");
            r.send({ type: "fake.next" });
            await expect(
              page.getByText("The slow tests are passing too."),
            ).toBeVisible({ timeout: 20_000 });
            await expect(status).toContainText("Waiting");
            await expect(status).toContainText("$0.55");
          },
        );

        await scene(
          page,
          "An approval asked while the page is open shows the docked card; approving it lets the session go on, in kim and in Orca",
          async () => {
            r.user("Approve this");
            const card = page.getByRole("region", { name: "Approval needed" });
            await expect(card).toBeVisible({ timeout: 20_000 });
            await expect(card).toContainText("Bash");
            await expect(card).toContainText("npm run build");
            await docked(page, card);
            await expect(page.getByLabel("Session status")).toBeInViewport();
            if (isPhone()) {
              const width = page.viewportSize()!.width;
              expect(
                await page.evaluate(() => document.documentElement.scrollWidth),
              ).toBeLessThanOrEqual(width + 1);
              for (const group of await steps(page).all()) {
                const box = (await line(group).boundingBox())!;
                expect(box.x).toBeGreaterThanOrEqual(0);
                expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
              }
            }
            await card.getByRole("button", { name: "Approve" }).click();
            await expect(page.getByText("The build passed.")).toBeVisible({
              timeout: 20_000,
            });
            await expect(card).toHaveCount(0);
            await expect
              .poll(() => /"control_cancel_request"[^\n]*"req-1"/.test(r.out()))
              .toBe(true);
            await turnEnds(r, 3);
          },
        );

        if (isPhone())
          await scene(
            page,
            "At 390 wide, the dock stays at the bottom and the groups stay readable",
            async () => {
              const width = page.viewportSize()!.width;
              await docked(page, page.getByLabel("Session status"));
              expect(
                await page.evaluate(() => document.documentElement.scrollWidth),
              ).toBeLessThanOrEqual(width + 1);
              for (const group of await steps(page).all()) {
                const box = (await line(group).boundingBox())!;
                expect(box.x).toBeGreaterThanOrEqual(0);
                expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
                const size = await line(group).evaluate((el) =>
                  parseFloat(getComputedStyle(el).fontSize),
                );
                expect(size).toBeGreaterThanOrEqual(13);
              }
            },
          );

        await scene(
          page,
          "A second approval, denied with a reason: the agent gets the reason, and its step's line shows the refused call in red",
          async () => {
            r.user("Approve this");
            const card = page.getByRole("region", { name: "Approval needed" });
            await expect(card).toContainText("git push", { timeout: 20_000 });
            await card.getByRole("button", { name: "Deny" }).click();
            await card.getByLabel(/Why not/).fill("Not on main, please");
            await card.getByRole("button", { name: "Deny" }).click();
            await expect(
              page.getByText("Understood, I won't push."),
            ).toBeVisible({ timeout: 20_000 });
            await expect(card).toHaveCount(0);
            const last = steps(page).last();
            const refused = line(last).getByText(/1 (failed|refused)/);
            await expect(refused).toBeVisible();
            expect(await red(refused)).toBe(true);
            await turnEnds(r, 4);
          },
        );

        await scene(
          page,
          "A reply typed under the last message goes into the stopped session, and shows on the right",
          async () => {
            const reply = page.getByRole("form", { name: "Reply" });
            await expect(reply).toBeVisible();
            const lastWords = page.getByText("Understood, I won't push.");
            await lastWords.scrollIntoViewIfNeeded();
            expect((await reply.boundingBox())!.y).toBeGreaterThanOrEqual(
              (await lastWords.boundingBox())!.y,
            );
            await reply
              .getByRole("textbox")
              .fill("Please also update the README");
            await reply.getByRole("button", { name: "Send" }).click();
            const answer = page.getByText(
              "You said: Please also update the README",
            );
            await expect(answer).toBeVisible({ timeout: 20_000 });
            const mine = page.getByText("Please also update the README", {
              exact: true,
            });
            await expect(mine).toBeVisible();
            if (!isPhone()) {
              const agent = (await answer.boundingBox())!;
              const owner = (await mine.boundingBox())!;
              expect(owner.x).toBeGreaterThan(agent.x + 100);
            }
            await turnEnds(r, 5);
          },
        );

        await scene(
          page,
          "Given a finished session, its page shows no reply box and says it can't be resumed from kim yet",
          async () => {
            r.child.stdin.end();
            await expect(
              page.getByText(
                "This session has finished. Replying to a finished session isn't possible from kim yet.",
              ),
            ).toBeVisible({ timeout: 20_000 });
            await expect(page.getByRole("form", { name: "Reply" })).toHaveCount(
              0,
            );
            await expect(
              page.getByRole("textbox", { name: /Reply/ }),
            ).toHaveCount(0);
          },
        );
      } finally {
        r.child.kill();
      }
    },
  );

  test(
    "a stopped session whose relay has gone",
    { tag: "@phone" },
    async ({ page }) => {
      test.setTimeout(120_000);
      const r = relay(`i24-gone-${test.info().project.name}-${Date.now()}`);
      try {
        r.user("Hello there");
        await turnEnds(r, 1);
        await page.goto(r.path);
        await expect(page.getByText("You said: Hello there")).toBeVisible({
          timeout: 20_000,
        });
        await expect(page.getByRole("form", { name: "Reply" })).toBeVisible();
        // A stopped session's status line: waiting, with its cost and model.
        const status = page.getByLabel("Session status");
        await expect(status).toContainText("Waiting");
        await expect(status).toContainText("$0.01");
        await expect(status).toContainText("Opus");

        await scene(
          page,
          "Given a stopped session whose relay has gone, the reply can't be sent and the page says the relay isn't connected",
          async () => {
            r.child.kill("SIGKILL");
            await expect(page.getByText(/Not connected/).first()).toBeVisible({
              timeout: 20_000,
            });
            const send = page.getByRole("button", { name: "Send" });
            if (await send.count()) await expect(send).toBeDisabled();
            const said = await page.evaluate(() =>
              [
                document.body.innerText,
                ...Array.from(document.querySelectorAll("textarea, input")).map(
                  (el) => el.getAttribute("placeholder") ?? "",
                ),
              ].join("\n"),
            );
            expect(said).toMatch(/relay isn't connected/i);
          },
        );
      } finally {
        r.child.kill();
      }
    },
  );
});
