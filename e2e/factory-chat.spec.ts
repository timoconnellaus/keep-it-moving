import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { scene } from "./factory-scene.js";
import { CLI, KIM_HOME, REPO, STATE, kim, kimEnv } from "./helpers.js";

// Issue #26: the factory chat, with its canvas. The owner writes to the coordinator, whose reply
// names a draft; the draft opens beside the chat (over it on a phone) and the owner adds it to the
// line; the coordinator's update that needs the owner stands out. A real `kim factory relay`
// runs a stand-in Claude as the coordinator (e2e/stand-in-claude.mjs). A factory of its own, so
// the example factory the other journeys use stays as it is.

const STAND_IN = join(REPO, "e2e/stand-in-claude.mjs");
const DRAFT = "The board shows how long each item has been at its station";
const ASK = "i60 can't go on until you choose a reading";

function state() {
  const now = Date.now();
  const ago = (minutes: number) =>
    new Date(now - minutes * 60_000).toISOString();
  const stations = [
    "queued",
    "contract",
    "build",
    "verify",
    "done",
    "dropped",
  ].map((id) => ({
    id,
    label: id[0]!.toUpperCase() + id.slice(1),
    terminal: id === "done" || id === "dropped",
  }));
  return {
    stations,
    line: { state: "running", since: ago(90), parallel: 2, working: 1 },
    items: [
      {
        id: "i60",
        title: "Invoices show the client's address",
        kind: "change",
        station: "contract",
        activity: "Writing the contract",
        updatedAt: ago(20),
      },
      {
        id: "i61",
        title: "A quote can be copied",
        kind: "change",
        station: "build",
        activity: "Building",
        updatedAt: ago(4),
      },
    ],
    chat: {
      drafts: [
        {
          id: "d1",
          title: DRAFT,
          kind: "change",
          size: "small",
          screens: true,
          waits: [58],
          examples: [1, 2, 3, 4, 5].map(
            (n) =>
              `Given an item ${n} hours at its station, when the board opens, then its card says ${n}h.`,
          ),
          mockups: [
            { name: "a-time-beside-station.html", agreed: true },
            { name: "b-bar-under-card.html", agreed: false },
          ],
          state: "drafting",
          at: ago(30),
          updatedAt: ago(10),
        },
        {
          id: "d2",
          title: "A held item says who can release it",
          kind: "change",
          screens: false,
          examples: [
            "Given a held item, when the owner opens it, then it names who holds it.",
          ],
          state: "drafting",
          at: ago(300),
          updatedAt: ago(200),
        },
      ],
      proposals: [
        {
          id: "p1",
          item: "i61",
          field: "title",
          to: "A quote can be copied to a new job",
          detail: "The old title didn't say where the copy goes.",
          state: "proposed",
          at: ago(8),
        },
      ],
      updates: [
        {
          id: "u1",
          at: ago(120),
          text: "Hold cleared. i61 stopped in Build when its worktree failed to set up; I ran the set-up again.",
          item: "i61",
        },
        {
          id: "u2",
          at: ago(110),
          text: "Doctor. Two worktrees were left behind by merged items. I removed both.",
        },
        {
          id: "u3",
          at: ago(60),
          text: `${ASK}. The contract reads two ways and I can't pick for you.`,
          item: "i60",
          needsOwner: true,
        },
      ],
    },
  };
}

// The coordinator's session under the relay, as the engine starts it.
class Coordinator {
  readonly id = randomUUID();
  readonly relay: ChildProcess;
  log = "";
  constructor(factory: string) {
    this.relay = spawn(
      "node",
      [
        CLI,
        "factory",
        "relay",
        factory,
        "--item",
        "coordinator",
        "--role",
        "coordinator",
        "--title",
        "Coordinator",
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
  // The coordinator's turn: it says this, and the turn ends.
  replies(text: string) {
    const usage = { input_tokens: 10, output_tokens: 10 };
    const lines = [
      {
        type: "assistant",
        message: {
          id: `m-${randomUUID()}`,
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text }],
          usage,
        },
        parent_tool_use_id: null,
      },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: text,
        total_cost_usd: 0.01,
        usage,
      },
    ];
    this.relay.stdin!.write(
      `${JSON.stringify({ type: "stand_in", print: lines })}\n`,
    );
  }
  stop() {
    if (this.relay.exitCode === null) this.relay.kill("SIGKILL");
  }
}

const noSidewaysScroll = async (page: Page) =>
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);

test(
  "the factory chat, with its canvas",
  { tag: "@phone" },
  async ({ page }, info) => {
    const phone = info.project.name === "phone";
    // A factory per width: a project's factory is created once.
    const factory = kim(
      "factory",
      "create",
      "--project",
      `E2E Chat ${info.project.name}`,
    ).id as string;
    const dir = join(STATE, "chat");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `state-${info.project.name}.json`);
    writeFileSync(file, JSON.stringify(state()));
    kim("factory", "push", factory, "--file", file);
    const coordinator = new Coordinator(factory);
    try {
      // The coordinator's session is up and has ended its first turn: it waits for the owner.
      const session = async () => {
        const res = await page.request.get(`/api/browser/factories/${factory}`);
        const view = (await res.json()) as {
          sessions: Array<{ id: string; state: string }>;
        };
        return view.sessions.find((one) => one.id === coordinator.id)?.state;
      };
      await expect.poll(session, { timeout: 20_000 }).toBe("live");
      coordinator.replies("Morning. The line is running.");
      await expect.poll(session, { timeout: 20_000 }).toBe("stopped");
      await page.goto(`/f/${factory}/chat`);
      const chat = page.getByRole("region", { name: "Factory chat" });

      await scene(
        page,
        "The coordinator's update that needs the owner stands out from its other updates",
        async () => {
          const needs = chat.getByRole("article", { name: "Needs you" });
          await expect(needs).toContainText(ASK);
          await expect(
            needs.getByRole("button", { name: /i60/ }),
          ).toBeVisible();
          if (phone)
            await expect(
              chat.getByRole("button", { name: /2 updates · hold cleared/ }),
            ).toBeVisible();
          else
            await expect(
              chat.getByRole("region", { name: "Updates" }),
            ).toContainText("Doctor.");
          await noSidewaysScroll(page);
        },
      );

      await scene(
        page,
        "The owner writes to the factory and the coordinator's reply names its draft",
        async () => {
          const box = chat.getByRole("textbox", {
            name: "Message the factory",
          });
          await box.fill("The board should show how long each item waits");
          await box.press("Enter");
          await expect(chat.locator(".fc-owner p")).toHaveText(
            "The board should show how long each item waits",
          );
          await expect(box).toHaveValue("");
          await expect.poll(session, { timeout: 20_000 }).toBe("live");
          coordinator.replies(
            "One total per card. Drafted d1, which waits behind #58.",
          );
          await expect(chat.locator(".fc-reply").last()).toContainText(
            "One total per card",
            { timeout: 20_000 },
          );
          await expect(
            chat.locator(".fc-reply").last().getByRole("button", { name: /D/ }),
          ).toContainText(DRAFT);
        },
      );

      const opened = phone
        ? page.getByRole("dialog")
        : page.getByRole("region", { name: "Canvas" });
      await scene(
        page,
        "The draft opens on the canvas, with its confirm pinned at its foot",
        async () => {
          await chat
            .locator(".fc-reply")
            .last()
            .getByRole("button", { name: /D/ })
            .first()
            .click();
          await expect(
            opened.getByRole("heading", { name: DRAFT }),
          ).toBeVisible();
          if (!phone)
            await expect(
              opened.getByRole("tab", { selected: true }),
            ).toContainText(`Draft · ${DRAFT}`);
          const confirm = opened.getByRole("region", {
            name: "Add this to the line?",
          });
          await expect(confirm).toContainText(
            "labelled factory, screens, mockup-agreed",
          );
          await expect(confirm).toContainText(
            "Contract, with a-time-beside-station.html as the binding design",
          );
          await noSidewaysScroll(page);
        },
      );

      await scene(
        page,
        "The owner adds it to the line, and it says so until the engine files it",
        async () => {
          await opened.getByRole("button", { name: "Yes, add it" }).click();
          await expect(opened.getByRole("status")).toHaveText(
            "Adding it to the line…",
          );
        },
      );

      await scene(
        page,
        "A reload keeps the conversation and the confirm",
        async () => {
          await page.reload();
          await expect(chat.locator(".fc-owner p")).toHaveText(
            "The board should show how long each item waits",
          );
          await expect(chat.locator(".fc-reply").last()).toContainText(
            "One total per card",
          );
          if (phone)
            await chat.getByRole("button", { name: /^Drafts 2/ }).click();
          const drafts = chat.getByRole("region", { name: "Drafts" });
          await drafts.getByRole("button", { name: new RegExp(DRAFT) }).click();
          await expect(opened.getByRole("status")).toHaveText(
            "Adding it to the line…",
          );
          // A draft without enough examples can't be added yet.
          if (phone) await page.getByRole("button", { name: "Chat" }).click();
          await drafts
            .getByRole("button", {
              name: /A held item says who can release it/,
            })
            .click();
          await expect(
            opened.getByRole("button", { name: "Add to the line" }),
          ).toBeDisabled();
          await expect(opened).toContainText("1 of 5 examples");
        },
      );
    } finally {
      coordinator.stop();
    }
  },
);
