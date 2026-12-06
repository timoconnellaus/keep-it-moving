import { expect, test, type Page, type Request } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, REPO, STATE } from "./helpers.js";

// An item that waits for the owner is answered where it is: its sheet over the floor and its full
// page have a Waiting-for-you box with the question, the whole reason, the gate's choices as
// buttons, a Comment field and Send, then Undo for ten seconds. No Decide link or button. A
// factory of its own, so the decisions made here leave the example factory the other journeys use
// as it is.

// A reason of about 600 characters, in sentences, kept whole in the box.
const REASON = [
  "Stuck after 3 bounces at verify.",
  "The verifier found that a line's discount is applied after tax, though the spec says before.",
  "The builder moved it before tax, and then the quote's total no longer matched the price list import, which applies it after.",
  "The builder put the import's rule back to keep its totals, and the criterion failed again.",
  "The spec and the import can't both hold, and the builder thinks the import should change in a step of its own.",
  "Choose whether to send it back with a comment, carry on anyway, or drop the item for now.",
].join(" ");

function pushFactory(name: string) {
  const factory = kim("factory", "create", "--project", name);
  const dir = join(STATE, `waiting-box-${factory.id}`);
  mkdirSync(join(dir, "files"), { recursive: true });
  const state = JSON.parse(
    readFileSync(join(REPO, "docs/factory/example-state.json"), "utf8"),
  );
  for (const gate of state.gates) {
    for (const part of gate.video?.parts ?? [])
      for (const video of part.videos) {
        video.file = join(
          dir,
          "files",
          `${gate.id}-${part.id}-${video.width}.mp4`,
        );
        writeFileSync(video.file, `recording ${gate.id} ${part.id}`);
        delete video.blob;
      }
    for (const round of gate.mockup?.rounds ?? [])
      for (const option of round.options) {
        option.file = join(
          dir,
          "files",
          `${gate.id}-${round.round}-${option.id}.html`,
        );
        writeFileSync(
          option.file,
          `<!doctype html><meta charset="utf-8"><title>${option.title}</title><h1>${option.title}</h1>`,
        );
        delete option.blob;
      }
  }
  for (const stage of state.stages) delete stage.spec;
  const held = state.items.find((item: { id: string }) => item.id === "F-114");
  held.waiting.reason = REASON;
  // Times moved so the newest is two minutes ago.
  const iso = /^\d{4}-\d\d-\d\dT/;
  const times: number[] = [];
  JSON.stringify(state, (_, value) => {
    if (typeof value === "string" && iso.test(value))
      times.push(Date.parse(value));
    return value;
  });
  const shift = Date.now() - 120_000 - Math.max(...times);
  const moved = JSON.parse(JSON.stringify(state), (_, value) =>
    typeof value === "string" && iso.test(value)
      ? new Date(Date.parse(value) + shift).toISOString()
      : value,
  );
  const file = join(dir, "state.json");
  writeFileSync(file, JSON.stringify(moved));
  kim("factory", "push", factory.id, "--file", file);
  return {
    id: factory.id as string,
    path: new URL(factory.url as string).pathname,
  };
}

const decisionPost = (page: Page, gate: string) =>
  page.waitForRequest(
    (request: Request) =>
      request.method() === "POST" &&
      request.url().endsWith(`/gates/${gate}/decision`),
  );

test(
  "answering a gate from the item's Waiting-for-you box",
  { tag: "@phone" },
  async ({ page }) => {
    test.setTimeout(120_000);
    const factory = pushFactory(`E2E Waiting box ${test.info().project.name}`);
    const sheet = () => page.getByRole("dialog");
    const inSheet = () =>
      sheet().getByRole("region", { name: "Waiting for you" });
    // The item's full page: the same box as the sheet's (both show the item's view). The screen
    // checks picture it here: over the floor they count the floor's links behind the modal sheet
    // as targets beside the sheet's buttons.
    const box = () => page.getByRole("region", { name: "Waiting for you" });

    await scene(
      page,
      "The floor shortens a long reason at a sentence's end",
      async () => {
        await page.goto(factory.path);
        const row = page
          .getByRole("region", { name: "Waiting for you" })
          .first();
        // Its first sentences that fit, ending at a sentence's end, then "…".
        const shown = REASON.split(". ").slice(0, 2).join(". ");
        await expect(row).toContainText(`${shown}.…`);
        await expect(row).not.toContainText(REASON);
      },
    );

    await test.step("The sheet over the floor has the box, and no Decide", async () => {
      await page.goto(`${factory.path}?item=F-114`);
      await expect(inSheet()).toContainText(
        "Verify failed 3 times on the same criterion. What should the factory do?",
      );
      await expect(inSheet()).toContainText(REASON);
      await expect(
        inSheet().getByRole("button", { name: /Send back to build/ }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(
        inSheet().getByRole("button", { name: "Send", exact: true }),
      ).toBeVisible();
      await expect(sheet().getByRole("link", { name: "Decide" })).toHaveCount(
        0,
      );
      await expect(sheet().getByRole("button", { name: "Decide" })).toHaveCount(
        0,
      );
    });

    await scene(
      page,
      "The item asks the question, gives the whole reason and the options, the recommended one selected",
      async () => {
        await page.goto(`${factory.path}/items/F-114`);
        await expect(box()).toContainText(
          "Verify failed 3 times on the same criterion. What should the factory do?",
        );
        await expect(box()).toContainText(REASON);
        const back = box().getByRole("button", { name: /Send back to build/ });
        await expect(back).toHaveAttribute("aria-pressed", "true");
        await expect(back).toContainText("Recommended");
        await expect(
          box().getByRole("button", { name: /Carry on anyway/ }),
        ).toHaveAttribute("aria-pressed", "false");
        await expect(
          box().getByRole("textbox", { name: /^Comment/ }),
        ).toBeVisible();
        await expect(
          box().getByRole("button", { name: "Send", exact: true }),
        ).toBeEnabled();
        await expect(page.getByRole("link", { name: "Decide" })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Decide" })).toHaveCount(
          0,
        );
      },
    );

    await scene(
      page,
      "The full report opens in place, as Markdown",
      async () => {
        const report = box().locator("details");
        await expect(report).not.toHaveAttribute("open");
        await box().getByText("Full report", { exact: true }).click();
        await expect(report).toHaveAttribute("open");
        await expect(report.locator("strong").first()).toHaveText(
          "Acceptance criterion 4",
        );
      },
    );

    await scene(
      page,
      "An option that needs a comment holds Send until there is one",
      async () => {
        await box()
          .getByRole("button", { name: /Carry on anyway/ })
          .click();
        const send = box().getByRole("button", { name: "Send", exact: true });
        await expect(send).toBeDisabled();
        const comment = box().getByRole("textbox", { name: /^Comment/ });
        await expect(comment).toHaveAccessibleDescription(/needed/);
        await comment.fill("The spec is right; the import changes later");
        await expect(send).toBeEnabled();
      },
    );

    await scene(
      page,
      "Send answers it in place, then Undo puts it back",
      async () => {
        await box()
          .getByRole("button", { name: /Send back to build/ })
          .click();
        await box()
          .getByRole("textbox", { name: /^Comment/ })
          .fill("");
        const posted = decisionPost(page, "f114-decision");
        await box().getByRole("button", { name: "Send", exact: true }).click();
        expect((await posted).postDataJSON()).toEqual({
          decision: "choose",
          option: "send-back",
        });
        await expect(
          box().getByRole("button", { name: /^Undo/ }),
        ).toBeVisible();
        await expect(
          box().getByRole("button", { name: "Send", exact: true }),
        ).toHaveCount(0);
        await expect(box().getByRole("textbox")).toHaveCount(0);
        await box().getByRole("button", { name: /^Undo/ }).click();
        await expect(
          box().getByRole("button", { name: "Send", exact: true }),
        ).toBeVisible();
      },
    );

    await scene(
      page,
      "On a phone the options stack, full width, and Send sits under the comment",
      async () => {
        const width = (await box().boundingBox())!.width;
        const options = box().locator(".waiting-box-option");
        const first = (await options.nth(0).boundingBox())!;
        const second = (await options.nth(1).boundingBox())!;
        if ((page.viewportSize()?.width ?? 1280) <= 390) {
          expect(second.y).toBeGreaterThan(first.y);
          expect(first.width).toBeGreaterThan(width - 40);
        }
        const send = box().getByRole("button", { name: "Send", exact: true });
        await send.scrollIntoViewIfNeeded();
        const field = (await box()
          .getByRole("textbox", { name: /^Comment/ })
          .boundingBox())!;
        expect((await send.boundingBox())!.y).toBeGreaterThan(
          field.y + field.height - 1,
        );
      },
    );

    await scene(
      page,
      "A mockup's options are its round's, the critic's pick marked",
      async () => {
        await page.goto(`${factory.path}/items/F-115`);
        const pick = box().getByRole("button", { name: /Summary, then tabs/ });
        await expect(pick).toContainText("Critic's pick");
        await expect(pick).toHaveAttribute("aria-pressed", "true");
        await expect(
          box().getByRole("button", { name: /Two columns/ }),
        ).not.toContainText("Critic's pick");
        await expect(
          box().getByRole("link", { name: "Open the mockups", exact: true }),
        ).toHaveAttribute("href", `${factory.path}/gates/f115-mockup`);
      },
    );

    await test.step("A mockup is picked from the sheet, staying on the floor", async () => {
      await page.goto(`${factory.path}?item=F-115`);
      const posted = decisionPost(page, "f115-mockup");
      await inSheet().getByRole("button", { name: /^B/ }).click();
      await inSheet()
        .getByRole("button", { name: "Send", exact: true })
        .click();
      expect((await posted).postDataJSON()).toEqual({
        decision: "pick",
        option: "b",
      });
      await expect(
        inSheet().getByRole("button", { name: /^Undo/ }),
      ).toBeVisible();
      expect(new URL(page.url()).pathname).toBe(factory.path);
    });

    await scene(
      page,
      "The walkthrough's own page labels its field Comment",
      async () => {
        await page.goto(`${factory.path}/gates/f112-walkthrough-1`);
        await expect(
          page.getByRole("textbox", { name: /^Comment/ }).first(),
        ).toBeAttached();
      },
    );

    await scene(
      page,
      "A walkthrough is approved from its full page, and Undo goes after ten seconds",
      async () => {
        await page.goto(`${factory.path}/items/F-112`);
        const pageBox = page.getByRole("region", { name: "Waiting for you" });
        await expect(
          pageBox.getByRole("link", {
            name: "Open the walkthrough",
            exact: true,
          }),
        ).toHaveAttribute("href", `${factory.path}/gates/f112-walkthrough-1`);
        await expect(
          pageBox.getByRole("button", { name: /^Send back with a comment/ }),
        ).toBeVisible();
        await pageBox.getByRole("button", { name: /^Approve/ }).click();
        const posted = decisionPost(page, "f112-walkthrough-1");
        await pageBox
          .getByRole("button", { name: "Send", exact: true })
          .click();
        expect((await posted).postDataJSON()).toEqual({ decision: "approve" });
        const undo = pageBox.getByRole("button", { name: /^Undo/ });
        await expect(undo).toBeVisible();
        await expect(undo).toHaveCount(0, { timeout: 15_000 });
      },
    );
  },
);
