import { expect, test } from "@playwright/test";
import { scene } from "./factory-scene.js";
import { interview, kim } from "./helpers.js";

// Answering an interview: the agent asks (kim question add), the person answers in the browser,
// and the answers are kept: on the page after a reload, and for the agent.
test("answering an interview", { tag: "@phone" }, async ({ page }) => {
  const asked = interview("Plan the launch", [
    {
      type: "single-choice",
      prompt: "Which day do we launch?",
      options: ["Monday", "Wednesday", "Friday"],
      default: "Wednesday",
      recommendation: "Midweek leaves time to fix what breaks.",
    },
    { type: "text", prompt: "Who should hear first?" },
  ]);
  const day = page.locator("article.question", {
    has: page.getByRole("heading", { name: "Which day do we launch?" }),
  });
  const who = page.locator("article.question", {
    has: page.getByRole("heading", { name: "Who should hear first?" }),
  });

  await scene(page, "The person opens the interview", async () => {
    await page.goto(asked.path);
    await expect(
      day.getByText("Midweek leaves time to fix what breaks."),
    ).toBeVisible();
  });

  await scene(page, "They pick a day and save it", async () => {
    await day.getByRole("button", { name: "Monday" }).click();
    await day.getByRole("button", { name: "Save", exact: true }).click();
    await expect(day.getByLabel("Saved")).toBeVisible();
  });

  await scene(page, "They write who should hear first", async () => {
    await who.getByLabel("Your answer").fill("The beta testers");
    await who.getByRole("button", { name: "Save", exact: true }).click();
    await expect(who.getByLabel("Saved")).toBeVisible();
    await expect(page.getByText("2 of 2 answered")).toBeVisible();
  });

  await scene(page, "The answers are kept after a reload", async () => {
    await page.reload();
    await expect(day.getByLabel("Saved")).toBeVisible();
    await expect(day.getByText("Monday")).toBeVisible();
    await expect(who.getByText("The beta testers")).toBeVisible();
  });

  // The agent sees the same answers.
  const shown = JSON.stringify(kim("session", "show", asked.id));
  expect(shown).toContain("Monday");
  expect(shown).toContain("The beta testers");
});
