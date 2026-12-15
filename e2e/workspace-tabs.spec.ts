import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { interview, kim } from "./helpers.js";

// The workspace keeps each kind of thing on a tab of its own: the agent adds a plan, two
// mockups, a system design and a drawn diagram, and the person finds only the mockups on the
// canvas, the design and the diagram under Diagrams, and the plan under Document.
test("the workspace's tabs", async ({ page }) => {
  const asked = interview("Plan the sign-up page", [
    { type: "text", prompt: "Who signs up first?" },
  ]);
  const dir = mkdtempSync(join(tmpdir(), "kim-tabs-"));
  const file = (name: string, content: string) => {
    const path = join(dir, name);
    writeFileSync(path, content);
    return path;
  };
  const mockup = (words: string) =>
    `<!doctype html><html><body style="margin:40px"><h1 data-name="heading">${words}</h1></body></html>`;
  kim(
    "plan",
    asked.id,
    "--file",
    file("plan.md", "## Decisions\n\nSign up with an email address.\n"),
  );
  for (const [title, words] of [
    ["Layout A", "One column"],
    ["Layout B", "Two columns"],
  ] as const)
    kim(
      "artifact",
      "add",
      asked.id,
      "--file",
      file(`${title}.html`, mockup(words)),
      "--title",
      title,
      "--description",
      words,
    );
  kim(
    "artifact",
    "add",
    asked.id,
    "--file",
    file("flow.d2", "browser -> worker: sign up\nworker -> store: save\n"),
    "--title",
    "Sign-up flow",
    "--description",
    "What a sign-up passes through",
  );
  kim(
    "artifact",
    "add",
    asked.id,
    "--kind",
    "diagram",
    "--file",
    file(
      "rollout.svg",
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 60"><text x="10" y="35">Beta, then everyone</text></svg>',
    ),
    "--title",
    "Rollout",
    "--description",
    "Who gets it when",
  );
  kim("stage", "open", asked.id);

  const tabs = page.getByRole("tablist", { name: "Workspace views" });
  const panel = page.getByRole("tabpanel");

  await test.step("The canvas holds the two mockups", async () => {
    await page.goto(asked.path);
    await expect(tabs.getByRole("tab")).toHaveText([
      "Canvas2",
      "Diagrams2",
      "Document1",
    ]);
    await expect(tabs.getByRole("tab", { name: /Canvas/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(panel.locator(".frame-name")).toHaveText([
      "Layout A",
      "Layout B",
    ]);
  });

  // What is on the clipboard: a picture's size, or the text.
  const clipboard = () =>
    page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      if (!item!.types.includes("image/png"))
        return { text: await navigator.clipboard.readText() };
      const bitmap = await createImageBitmap(await item!.getType("image/png"));
      return { width: bitmap.width, height: bitmap.height };
    });
  const copy = async (label: string) => {
    await page.getByRole("button", { name: label }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible({
      timeout: 30_000,
    });
    return clipboard();
  };
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);

  await test.step("An open mockup copies as a picture of the whole page", async () => {
    await page.getByRole("button", { name: "Preview Layout A" }).click();
    await expect(
      page
        .frameLocator('iframe[title*="interactive preview"]')
        .getByRole("heading"),
    ).toHaveText("One column");
    // The desktop width, at twice the size.
    expect(await copy("Copy picture")).toMatchObject({ width: 2560 });
    await page.keyboard.press("Escape");
  });

  await test.step("Diagrams lists the design and the diagram", async () => {
    await tabs.getByRole("tab", { name: /Diagrams/ }).click();
    const list = page.getByRole("navigation", { name: "Designs" });
    await expect(list.getByRole("heading")).toHaveText([
      "Architecture",
      "Diagram",
    ]);
    await list.getByRole("button", { name: /Rollout/ }).click();
    await expect(panel.locator(".diagram img")).toBeVisible();
    const diagram = await copy("Copy picture");
    expect(diagram.width).toBeGreaterThan(300);
    await list.getByRole("button", { name: /Sign-up flow/ }).click();
    await expect(panel.locator("iframe")).toBeVisible();
    // The design's own drawing, not the viewer around it.
    const design = await copy("Copy picture");
    expect(design.width).toBeGreaterThan(300);
    expect(design.height).toBeGreaterThan(300);
  });

  await test.step("Document shows the plan", async () => {
    await tabs.getByRole("tab", { name: /Document/ }).click();
    await expect(
      panel.getByText("Sign up with an email address."),
    ).toBeVisible();
    expect(await copy("Copy text")).toEqual({
      text: "## Decisions\n\nSign up with an email address.\n",
    });
  });
});
