import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { scene } from "./factory-scene.js";
import { CLI, KIM_HOME, REPO, kim, kimEnv } from "./helpers.js";

// Issue #24: a session's page reads like a chat. A real `kim factory relay` runs a stand-in
// Claude (e2e/stand-in-claude.mjs); the test plays Orca, telling the stand-in what Claude prints
// next, and the owner answers from the page. A factory of its own, so the example factory the
// other journeys use stays as it is.

const STAND_IN = join(REPO, "e2e/stand-in-claude.mjs");
const USAGE = {
  input_tokens: 2_000,
  cache_read_input_tokens: 50_000,
  cache_creation_input_tokens: 0,
  output_tokens: 120,
};

type Line = Record<string, unknown>;
const assistant = (content: Line[], parent: string | null = null): Line => ({
  type: "assistant",
  message: {
    id: `m-${randomUUID()}`,
    role: "assistant",
    model: "claude-opus-5-5",
    content,
    usage: USAGE,
  },
  parent_tool_use_id: parent,
});
const says = (text: string) => assistant([{ type: "text", text }]);
const thinks = (thinking: string) =>
  assistant([{ type: "thinking", thinking, signature: "" }]);
const calls = (
  id: string,
  name: string,
  input: Line,
  parent: string | null = null,
) => assistant([{ type: "tool_use", id, name, input }], parent);
const answered = (
  id: string,
  content: unknown,
  isError = false,
  parent: string | null = null,
): Line => ({
  type: "user",
  message: {
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: id, content, is_error: isError },
    ],
  },
  parent_tool_use_id: parent,
});
const ends = (cost: number, result: string): Line => ({
  type: "result",
  subtype: "success",
  is_error: false,
  result,
  total_cost_usd: cost,
  usage: USAGE,
});
const typed = (text: string): Line => ({
  type: "stream_event",
  event: {
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text },
  },
  parent_tool_use_id: null,
});

// The element sits in the bottom of the window: wholly on screen, its bottom edge below 60% of
// the height. toBeInViewport passes a box that is only partly on screen.
// One element sits wholly below another (a call's output under its command).
async function below(upper: Locator, lower: Locator) {
  const top = (await upper.boundingBox())!;
  const under = (await lower.boundingBox())!;
  expect(under.y).toBeGreaterThanOrEqual(top.y + top.height - 1);
}

// One element sits inside another's box (a checklist's last item inside its step).
async function inside(inner: Locator, outer: Locator) {
  const box = (await inner.boundingBox())!;
  const frame = (await outer.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(frame.y);
  expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height);
  expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
}

async function docked(page: Page, element: Locator) {
  await expect(async () => {
    const box = (await element.boundingBox())!;
    const height = page.viewportSize()!.height;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(height + 0.5);
    expect(box.y + box.height).toBeGreaterThan(height * 0.6);
  }).toPass({ timeout: 3_000 });
}

// One session under the relay, as Orca starts it.
class Session {
  readonly id = randomUUID();
  readonly relay: ChildProcess;
  log = "";
  constructor(factory: string, title: string) {
    this.relay = spawn(
      "node",
      [
        CLI,
        "factory",
        "relay",
        factory,
        "--item",
        "i694",
        "--role",
        "builder",
        "--title",
        title,
        "--",
        "node",
        STAND_IN,
        "--session-id",
        this.id,
      ],
      { env: kimEnv(), cwd: join(KIM_HOME, "work"), stdio: "pipe" },
    );
    this.relay.stderr!.on("data", (chunk) => (this.log += String(chunk)));
    this.relay.stdout!.on("data", () => {});
  }
  // What Claude prints next.
  print(...lines: Line[]) {
    this.relay.stdin!.write(
      `${JSON.stringify({ type: "stand_in", print: lines })}\n`,
    );
  }
  // What Orca's user types.
  ask(text: string) {
    this.relay.stdin!.write(
      `${JSON.stringify({
        type: "user",
        message: { role: "user", content: text },
        parent_tool_use_id: null,
      })}\n`,
    );
  }
  async open(page: Page, factory: string) {
    await expect(async () => {
      await page.goto(`/f/${factory}/sessions/${this.id}`);
      await expect(
        page.getByRole("group", { name: "Session status" }),
      ).toBeVisible({ timeout: 2_000 });
    }, this.log).toPass({ timeout: 20_000 });
  }
  stop() {
    if (this.relay.exitCode === null) this.relay.kill("SIGKILL");
  }
}

test(
  "a session's page reads like a chat",
  { tag: "@phone" },
  async ({ page }, info) => {
    const phone = info.project.name === "phone";
    const factory = kim("factory", "create", "--project", "E2E Sessions")
      .id as string;
    const session = new Session(factory, "Make the slow tests fast");
    const quiet = new Session(factory, "Tidy the readme");
    try {
      const steps = page.getByTestId("step");
      const status = page.getByRole("group", { name: "Session status" });
      const dock = page.locator(".session-dock");

      session.ask("Make the slow tests fast");
      session.print(
        thinks("I should find the slow tests first. Then I'll time each one."),
        calls("t1", "Bash", { command: 'grep -rn "sleep" src' }),
        answered("t1", "src/server/slow.ts:12: await sleep(500)"),
        calls("t2", "Bash", { command: "rg --files tests" }),
        answered("t2", "tests/slow.test.ts"),
        calls("t3", "Bash", { command: 'find . -name "*.test.ts"' }),
        answered("t3", "./tests/slow.test.ts"),
        calls("t4", "Bash", { command: "grep -c sleep tests" }),
        answered("t4", "grep: tests: Is a directory", true),
        says("Found the slow one: a half second sleep in the server."),
      );
      await session.open(page, factory);

      await scene(
        page,
        "The owner's request sits on the right, the agent's answer on the left",
        async () => {
          const mine = page.locator(".chat-user .bubble").first();
          const theirs = page.locator(".chat-agent").first();
          await expect(mine).toHaveText("Make the slow tests fast");
          await expect(theirs).toContainText("Found the slow one");
          if (!phone) {
            const a = (await mine.boundingBox())!;
            const b = (await theirs.boundingBox())!;
            expect(a.x - b.x).toBeGreaterThan(100);
          }
        },
      );

      await scene(
        page,
        "A turn's commands fold into one step, its failures counted in red",
        async () => {
          await expect(steps).toHaveCount(1);
          const summary = steps.first().locator("summary").first();
          await expect(summary).toHaveText(
            "Searched the code, 4 commands, 1 failed",
          );
          await expect(summary.locator(".step-bad")).toHaveCSS(
            "color",
            /rgb\((1\d\d|2\d\d), \d{1,2}, \d{1,2}\)/,
          );
        },
      );

      await scene(page, "Thinking shows as one line", async () => {
        await expect(page.locator(".thought").first()).toContainText(
          "I should find the slow tests first.",
        );
        await expect(page.getByText("time each one")).toHaveCount(0);
      });

      await scene(
        page,
        "A command shows its output when the owner clicks it",
        async () => {
          const output = steps.first().getByText("await sleep(500)");
          await expect(output).toBeHidden();
          await steps
            .first()
            .getByText('grep -rn "sleep" src', { exact: true })
            .click();
          await expect(output).toBeVisible();
          // The output is under its command, at full width, not beside it.
          await below(
            steps.first().getByText('grep -rn "sleep" src', { exact: true }),
            output,
          );
        },
      );

      session.print(
        calls("t5", "Read", {
          file_path: "/home/agent/work/src/server/slow.ts",
        }),
        answered("t5", "await sleep(500)"),
        calls("t6", "Edit", {
          file_path: "/home/agent/work/src/server/slow.ts",
          old_string: "await sleep(500)",
          new_string: "await sleep(5)",
        }),
        answered("t6", "The file was updated"),
        calls("t7", "Write", {
          file_path: "/home/agent/work/tests/fast.test.ts",
          content: "test the server\nin five milliseconds",
        }),
        answered("t7", "The file was written"),
        calls("t8", "TodoWrite", {
          todos: [
            {
              content: "Find the slow tests",
              status: "completed",
              activeForm: "Finding the slow tests",
            },
            {
              content: "Make them fast",
              status: "in_progress",
              activeForm: "Making them fast",
            },
          ],
        }),
        answered("t8", "The plan was saved"),
        calls("t9", "Agent", {
          description: "Check the other suites",
          prompt: "Run the other suites and say how long they take",
          subagent_type: "general-purpose",
        }),
        calls("c1", "Bash", { command: "npm run test:other" }, "t9"),
        answered("c1", "All suites passed", false, "t9"),
        answered("t9", [{ type: "text", text: "The other suites pass." }]),
      );

      await scene(
        page,
        "Only the latest step is open; the earlier one folds",
        async () => {
          await expect(steps).toHaveCount(2);
          await expect(steps.nth(0)).not.toHaveAttribute("open", "");
          await expect(steps.nth(1)).toHaveAttribute("open", "");
        },
      );

      await scene(
        page,
        "A read shows its path and an edit its diff, line by line",
        async () => {
          const step = steps.nth(1);
          await expect(
            step.getByText("src/server/slow.ts").first(),
          ).toBeVisible();
          await expect(
            step.locator("del", { hasText: "await sleep(500)" }),
          ).toBeVisible();
          await expect(
            step.locator("ins", { hasText: "await sleep(5)" }).first(),
          ).toBeVisible();
          await expect(
            step.locator("ins", { hasText: "in five milliseconds" }),
          ).toBeVisible();
          await expect(page.getByText('"file_path"')).toHaveCount(0);
          await expect(page.getByText("old_string")).toHaveCount(0);
        },
      );

      await scene(page, "The plan shows as a checklist", async () => {
        await expect(
          page.getByRole("checkbox", { name: "Find the slow tests" }),
        ).toBeChecked();
        await expect(
          page.getByRole("checkbox", { name: "Make them fast" }),
        ).not.toBeChecked();
        // The whole list stays inside its step's box.
        await inside(
          page.getByRole("checkbox", { name: "Make them fast" }),
          steps.nth(1),
        );
        await below(
          page.getByRole("checkbox", { name: "Make them fast" }),
          page.getByTestId("subagent"),
        );
      });

      await scene(
        page,
        "A subagent's work sits inside its own fold",
        async () => {
          const subagent = page.getByTestId("subagent");
          await expect(subagent.locator("summary").first()).toContainText(
            "Check the other suites",
          );
          await expect(page.getByText("npm run test:other")).toHaveCount(1);
          await subagent.locator("summary").first().click();
          await expect(
            subagent.getByText("npm run test:other").first(),
          ).toBeVisible();
        },
      );

      await scene(
        page,
        "A step the owner opens stays open as the agent goes on",
        async () => {
          await steps.nth(0).locator("summary").first().click();
          await expect(steps.nth(0)).toHaveAttribute("open", "");
          session.print(
            says("Now the suite again."),
            calls("t10", "Bash", { command: "npm test" }),
            answered("t10", "Tests passed in 2 seconds"),
          );
          await expect(steps).toHaveCount(3);
          await expect(steps.nth(0)).toHaveAttribute("open", "");
          await expect(steps.nth(1)).not.toHaveAttribute("open", "");
          await expect(steps.nth(2)).toHaveAttribute("open", "");
        },
      );

      await scene(page, "The agent's words appear as it types", async () => {
        session.print(
          {
            type: "stream_event",
            event: { type: "message_start", message: {} },
            parent_tool_use_id: null,
          },
          typed("The tests now "),
          typed("take two seconds"),
        );
        await expect(page.locator(".typing")).toContainText(
          "The tests now take two seconds",
        );
        session.print(
          says("The tests now take two seconds, down from forty."),
          ends(0.42, "The tests now take two seconds, down from forty."),
        );
        await expect(page.locator(".typing")).toHaveCount(0);
        await expect(
          page.getByText("The tests now take two seconds, down from forty."),
        ).toBeVisible();
      });

      await scene(
        page,
        "The docked status line says how the session stands",
        async () => {
          await expect(status).toContainText("Waiting");
          await expect(status).toContainText(/\d+s this turn/);
          await expect(status).toContainText(/\d+s total/);
          await expect(status).toContainText("$0.42");
          await expect(status).toContainText("52k context");
          await expect(status).toContainText("Opus 5.5");
          await expect(status).not.toContainText("claude-opus");
        },
      );

      await scene(
        page,
        "The owner replies to the stopped session",
        async () => {
          const reply = page.getByRole("form", { name: "Reply" });
          // The label's two parts don't touch: a space, and a gap on screen.
          const label = reply.locator("label");
          await expect(label).toHaveText(
            "Reply the session waits for its next message",
          );
          const gap = await label.evaluate((el) => {
            const note = el.querySelector("span")!.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(el.firstChild!);
            const word = range.getBoundingClientRect();
            return note.top >= word.bottom - 1 ? 8 : note.left - word.right;
          });
          expect(gap).toBeGreaterThanOrEqual(6);
          await reply.getByRole("textbox").fill("Also check the build");
          await reply.getByRole("button", { name: "Send" }).click();
          await expect(
            page.locator(".chat-user .bubble", {
              hasText: "Also check the build",
            }),
          ).toBeVisible();
          await expect(status).toContainText("Working");
          await expect(page.getByRole("form", { name: "Reply" })).toHaveCount(
            0,
          );
        },
      );

      await scene(
        page,
        "An approval waits in the dock with its command, and the owner approves it",
        async () => {
          // A long command, as an agent's scripts often are: the card stays compact.
          const build = [
            "npm run build",
            ...Array.from({ length: 40 }, (_, n) => `echo built part ${n + 1}`),
          ].join("\n");
          session.print(calls("t11", "Bash", { command: build }), {
            type: "control_request",
            request_id: "r1",
            request: {
              subtype: "can_use_tool",
              tool_name: "Bash",
              input: { command: build },
              description:
                "Build the app and print each part as it finishes, so the owner can see how far the build got before anything else runs on this machine",
              tool_use_id: "t11",
            },
          });
          const card = page.getByRole("region", { name: "Approval needed" });
          await expect(card).toContainText("npm run build");
          await expect(card).not.toContainText("{");
          await expect(status).toContainText("Waiting");
          // The card and the status line are held at the bottom of the screen while the
          // transcript scrolls under them, at either end of it.
          for (const dy of [-100_000, 100_000]) {
            await page.mouse.move(100, 100);
            await page.mouse.wheel(0, dy);
            await docked(page, card);
            await docked(page, status);
          }
          await card.getByRole("button", { name: "Approve" }).click();
          await expect(card).toHaveCount(0);
          // The decision stays in the transcript, at the call it settled.
          await expect(steps.last()).toContainText("Allowed by you");
          await expect(dock).not.toContainText("Allowed");
          await expect(steps.last().locator("summary").first()).toHaveText(
            "Ran commands, 1 command",
          );
          // A script shows its first line, and the whole of it when opened.
          const script = steps.last().locator(".call-bash");
          await expect(script.locator("summary")).toContainText(
            "npm run build40 more lines",
          );
          await script.locator("summary").click();
          await expect(script.getByText("echo built part 40")).toBeVisible();
        },
      );

      await scene(page, "The owner denies one and says why", async () => {
        session.print(calls("t12", "Bash", { command: "rm -rf dist" }), {
          type: "control_request",
          request_id: "r2",
          request: {
            subtype: "can_use_tool",
            tool_name: "Bash",
            input: { command: "rm -rf dist" },
            tool_use_id: "t12",
          },
        });
        const card = page.getByRole("region", { name: "Approval needed" });
        await expect(card).toContainText("rm -rf dist");
        await card.getByRole("button", { name: "Deny" }).click();
        await card
          .getByLabel("Why not? (optional, for the agent)")
          .fill("Keep the build for now");
        await card.getByRole("button", { name: "Deny" }).click();
        await expect(card).toHaveCount(0);
        await expect(steps.last().locator("summary").first()).toHaveText(
          "Ran commands, 2 commands, 1 refused",
        );
        await expect(
          steps.last().getByText("Refused by you:").locator(".."),
        ).toHaveText("Refused by you: Keep the build for now");
        await expect(steps.last()).toContainText("Allowed by you");
        await expect(dock).not.toContainText("Refused");
        session.print(
          says("I kept the build."),
          ends(0.55, "I kept the build."),
        );
        await expect(status).toContainText("$0.55");
      });

      if (phone)
        await scene(
          page,
          "On a phone nothing scrolls sideways and the dock stays in view",
          async () => {
            // Against the screen, not clientWidth: a too-wide line widens a phone's layout
            // viewport, and clientWidth with it.
            const [inner, scroll] = await page.evaluate(() => [
              window.innerWidth,
              document.documentElement.scrollWidth,
            ]);
            expect(inner).toBe(390);
            expect(scroll).toBeLessThanOrEqual(390);
            for (const summary of await page
              .locator("[data-testid=step] > summary")
              .all()) {
              const size = await summary.evaluate((el) =>
                parseFloat(getComputedStyle(el).fontSize),
              );
              expect(size).toBeGreaterThanOrEqual(13);
              const box = (await summary.boundingBox())!;
              expect(box.x + box.width).toBeLessThanOrEqual(390);
            }
            await page.mouse.move(100, 100);
            await page.mouse.wheel(0, -100_000);
            await docked(page, dock);
            await docked(page, status);
          },
        );

      await scene(
        page,
        "A finished session says so, with nothing to reply in",
        async () => {
          session.relay.stdin!.end();
          await expect(
            page.getByText(
              "This session has finished. Replying to a finished session isn't possible from kim yet.",
              { exact: true },
            ),
          ).toBeVisible({ timeout: 15_000 });
          await expect(page.getByRole("form", { name: "Reply" })).toHaveCount(
            0,
          );
          await expect(page.getByRole("textbox")).toHaveCount(0);
          // A finished session has no turn: only its total.
          await expect(status).toContainText("Finished");
          await expect(status).toContainText("total");
          await expect(status).not.toContainText("this turn");
        },
      );

      await scene(
        page,
        "When the relay is gone the reply box says so and Send waits",
        async () => {
          quiet.print(says("The readme is tidy."), ends(0.03, "Tidy."));
          await quiet.open(page, factory);
          const reply = page.getByRole("form", { name: "Reply" });
          await expect(reply).toBeVisible();
          quiet.stop();
          await expect(async () => {
            await page.reload();
            await expect(reply).toContainText(
              "The session's relay isn't connected, so a reply can't reach it now.",
              { timeout: 2_000 },
            );
          }).toPass({ timeout: 20_000 });
          await expect(
            reply.getByRole("button", { name: "Send" }),
          ).toBeDisabled();
          await expect(reply.getByRole("textbox")).toBeDisabled();
          // The off field looks off: the panel's grey, not the white of one to type in.
          expect(
            await reply
              .getByRole("textbox")
              .evaluate((el) => getComputedStyle(el).backgroundColor),
          ).not.toBe("rgb(255, 255, 255)");
          // The dock wears the surface it sits on (its nearest ancestor with a
          // background), so at rest it can't be told from it.
          const [dockBg, underBg] = await page.evaluate(() => {
            const dock = document.querySelector(".session-dock")!;
            let under = dock.parentElement;
            const clear = (el: Element) =>
              getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)";
            while (under && clear(under)) under = under.parentElement;
            return [
              getComputedStyle(dock).backgroundColor,
              under ? getComputedStyle(under).backgroundColor : "",
            ];
          });
          expect(dockBg).toBe(underBg);
          // Said once, not three ways.
          await expect(reply).not.toContainText("waits for its next message");
          // The reply box is in the page under the last message, not docked over it.
          await expect(page.locator(".session-dock form")).toHaveCount(0);
        },
      );
    } finally {
      session.stop();
      quiet.stop();
    }
  },
);
