import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// Issue #64: a decision is answered in its Waiting-for-you box on the item's sheet and full page,
// with no Decide button. The box shows the question, the options as buttons (the recommended one
// marked and selected), a Comment field and Send; the session's report folds below it, closed. A
// walkthrough or mockup gate's main actions show in the box too. A factory of its own per width and
// attempt, so a decision made in one run doesn't take the gate from the next.

const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

// A reason of about 600 characters, whole sentences.
const SENTENCES = [
  "The examples say an invoice shows the client's billing address, but the agreed design shows the site address under the client's name.",
  "The verifier failed the build on example 3 because the printed invoice had the site address.",
  "The builder changed it to the billing address, and then the design check failed it because the header no longer matched the mockup.",
  "Both readings are reasonable and the examples can't settle it.",
  "The factory needs you to say which address an invoice shows, and whether the other one should appear anywhere on the page at all.",
  "Until you answer, the build waits here and nothing else moves.",
];
const REASON = SENTENCES.join(" ");

const QUESTION =
  "Verify failed 3 times on the same criterion. What should the factory do?";
const REPORT_LEAD = "Bounce 1: the discount was applied after tax.";
const REPORT = [
  "**Acceptance criterion 4**: a line's discount is applied before tax.",
  "",
  `- ${REPORT_LEAD}`,
  "- Bounce 2: the build moved it before tax, and the totals no longer matched the import.",
].join("\n");

const stations = [
  "queued",
  "contract",
  "build",
  "verify",
  "walkthrough",
  "mockup",
  "ci",
  "merge",
  "done",
  "dropped",
].map((id) => ({
  id,
  label: id === "ci" ? "CI" : id[0]!.toUpperCase() + id.slice(1),
  terminal: id === "done" || id === "dropped",
}));

const T = {
  i46: "Invoices show the client's address",
  i47: "A quote can be copied",
  i48: "Quote templates: list and editor",
  i49: "Job card: record page",
};

function state(dir: string) {
  const waiting = (reason: string, gate: string) => ({
    reason,
    since: ago(5),
    gate,
    class: "product",
    repeat: false,
    prevent: null,
    issues: [],
    behind: [],
  });
  const gate = (id: string, item: string, type: string, title: string) => ({
    id,
    item,
    type,
    title,
    status: "open",
    openedAt: ago(5),
    closedAt: null,
    round: 1,
    summary: null,
    by: null,
    video: null,
    mockup: null,
    decision: null,
  });
  // A few bytes stand in for each recording and a plain page for each mockup, uploaded by the push.
  mkdirSync(join(dir, "files"), { recursive: true });
  const file = (name: string, body: string) => {
    const path = join(dir, "files", name);
    writeFileSync(path, body);
    return path;
  };
  return {
    stations,
    line: { state: "running", since: ago(60), parallel: 2, working: 0 },
    items: [
      {
        id: "i46",
        title: T.i46,
        kind: "change",
        station: "verify",
        activity: "Blocked",
        updatedAt: ago(5),
        waiting: waiting(REASON, "g-i46"),
      },
      {
        id: "i47",
        title: T.i47,
        kind: "change",
        station: "verify",
        activity: "Blocked",
        updatedAt: ago(4),
        waiting: waiting(
          "the examples don't say whether a copy keeps its discount",
          "g-i47",
        ),
      },
      {
        id: "i48",
        title: T.i48,
        kind: "change",
        station: "walkthrough",
        activity: "Watch the walkthrough",
        updatedAt: ago(3),
        waiting: waiting("Watch the walkthrough", "g-i48"),
      },
      {
        id: "i49",
        title: T.i49,
        kind: "change",
        station: "mockup",
        activity: "Choose a mockup",
        updatedAt: ago(2),
        waiting: waiting("Choose a mockup", "g-i49"),
      },
    ],
    gates: [
      {
        ...gate("g-i46", "i46", "decision", T.i46),
        decision: {
          question: QUESTION,
          context: REPORT,
          options: [
            {
              id: "a",
              label: "Send back to build",
              detail: "Build it as the spec says, discount before tax.",
              primary: true,
              needsComment: false,
            },
            {
              id: "b",
              label: "Carry on anyway",
              detail: "Pass verify with criterion 4 failing; the PR says why.",
              primary: false,
              needsComment: true,
            },
          ],
        },
      },
      {
        ...gate("g-i47", "i47", "decision", T.i47),
        decision: {
          question: "Should a copied quote keep its discount?",
          context: "**The examples** don't say. The builder kept it.",
          options: [
            {
              id: "x",
              label: "Keep the discount",
              detail: "A copy is the same quote with a new number.",
              primary: true,
              needsComment: false,
            },
            {
              id: "y",
              label: "Drop the discount",
              detail: "A copy starts at list price.",
              primary: false,
              needsComment: false,
            },
          ],
        },
      },
      {
        ...gate("g-i48", "i48", "video", T.i48),
        summary: "The agreed examples, acted out at both widths.",
        video: {
          parts: [
            {
              id: "1",
              title: "Open the list",
              seconds: 30,
              scenes: [{ at: 0, text: "Opens Set-up, then Quote templates" }],
              videos: [
                {
                  width: "desktop",
                  px: 1280,
                  file: file("i48-1-desktop.mp4", "recording i48 1 desktop"),
                  contentType: "video/mp4",
                  seconds: 30,
                },
                {
                  width: "phone",
                  px: 390,
                  file: file("i48-1-phone.mp4", "recording i48 1 phone"),
                  contentType: "video/mp4",
                  seconds: 30,
                },
              ],
            },
          ],
        },
      },
      {
        ...gate("g-i49", "i49", "mockup", T.i49),
        mockup: {
          maxRounds: 3,
          rounds: [
            {
              round: 1,
              request: null,
              pick: "b",
              options: (
                [
                  ["a", "A", "Two columns"],
                  ["b", "B", "Summary, then tabs"],
                  ["c", "C", "Split view"],
                ] as Array<[string, string, string]>
              ).map(([id, label, title]) => ({
                id,
                label,
                title,
                file: file(
                  `i49-1-${id}.html`,
                  `<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${title}</h1>`,
                ),
                contentType: "text/html",
                overall: null,
                scores: [],
                strongest: null,
                weakest: null,
              })),
            },
          ],
        },
      },
    ],
  };
}

const decisionPost = (page: Page, gate: string) =>
  page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      request.url().includes(`/gates/${gate}/decision`),
  );

const box = (scope: Page | Locator) =>
  scope.getByRole("region", { name: "Waiting for you" });
const send = (scope: Locator) =>
  scope.getByRole("button", { name: "Send", exact: true });
const comment = (scope: Locator) =>
  scope.getByRole("textbox", { name: /^Comment/ });

// Presses an action; when it only selects (a Send then decides), presses Send.
async function decideWith(page: Page, scope: Locator, action: Locator) {
  await action.click();
  const posted = await page
    .waitForRequest(
      (r) => r.method() === "POST" && /\/decision/.test(r.url()),
      {
        timeout: 2_000,
      },
    )
    .then(() => true)
    .catch(() => false);
  if (!posted) await send(scope).click();
}

test(
  "a decision is answered in its Waiting-for-you box",
  { tag: "@phone" },
  async ({ page }) => {
    test.setTimeout(Math.max(test.info().timeout, 120_000));
    const factory = kim(
      "factory",
      "create",
      "--project",
      `E2E Decide ${test.info().project.name} ${test.info().retry}`,
    );
    const dir = join(
      STATE,
      `decide-${test.info().project.name}-${test.info().retry}`,
    );
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "state.json");
    writeFileSync(file, JSON.stringify(state(dir)));
    kim("factory", "push", factory.id, "--file", file);
    const floor = new URL(factory.url as string).pathname;
    const sheet = page.getByRole("dialog");

    await scene(
      page,
      "Where the floor's card shortens a 600-character reason, it ends at a sentence with …, never mid-word",
      async () => {
        await page.goto(floor);
        await expect(page.getByText(T.i46).first()).toBeVisible();
        const text = await page.locator("body").innerText();
        const start = REASON.slice(0, 40);
        let at = text.indexOf(start);
        while (at >= 0) {
          const rest = text.slice(at);
          if (!rest.startsWith(REASON)) {
            const cut = rest.indexOf("…");
            expect(cut, "a shortened reason ends with …").toBeGreaterThan(0);
            const shown = rest.slice(0, cut).trimEnd();
            expect(REASON.startsWith(shown)).toBe(true);
            expect(shown, "it ends at a sentence").toMatch(/[.!?]$/);
          }
          at = text.indexOf(start, at + 1);
        }
      },
    );

    await scene(
      page,
      "1. i46's sheet: the box shows the question, both options as buttons with the first recommended and selected, a Comment field and Send, and no Decide button",
      async () => {
        await page.goto(`${floor}?item=i46`);
        const here = box(sheet);
        await expect(here).toBeVisible();
        await expect(here.getByText(QUESTION)).toBeVisible();
        const a = here.getByRole("button", { name: /Send back to build/ });
        const b = here.getByRole("button", { name: /Carry on anyway/ });
        await expect(a).toBeVisible();
        await expect(b).toBeVisible();
        await expect(a).toContainText("Recommended");
        await expect(b).not.toContainText("Recommended");
        await expect(a).toHaveAttribute("aria-pressed", "true");
        await expect(b).toHaveAttribute("aria-pressed", "false");
        await expect(comment(here)).toBeVisible();
        await expect(send(here)).toBeEnabled();
        await expect(
          sheet.getByRole("link", { name: "Decide", exact: true }),
        ).toHaveCount(0);
        await expect(
          sheet.getByRole("button", { name: "Decide", exact: true }),
        ).toHaveCount(0);
      },
    );

    await scene(
      page,
      "4. The session's report sits under the question in a Full report fold, closed; opening it expands it in place, as Markdown",
      async () => {
        const here = box(sheet);
        const fold = here.getByText("Full report", { exact: true });
        await expect(fold).toBeVisible();
        await expect(here.getByText(REPORT_LEAD)).toBeHidden();
        const question = await here.getByText(QUESTION).boundingBox();
        const folded = await fold.boundingBox();
        expect(folded!.y).toBeGreaterThan(question!.y);
        await fold.click();
        await expect(here.getByText(REPORT_LEAD)).toBeVisible();
        await expect(
          here.locator("strong", { hasText: "Acceptance criterion 4" }),
        ).toBeVisible();
        await expect(here).not.toContainText("**Acceptance");
        await expect(sheet).toBeVisible();
        expect(new URL(page.url()).search).toBe("?item=i46");
      },
    );

    await scene(
      page,
      "5. A reason of 600 characters: the box shows all of it",
      async () => {
        expect(REASON.length).toBeGreaterThan(560);
        await expect(box(sheet)).toContainText(REASON);
      },
    );

    await scene(
      page,
      "3. An option that needs a comment: Send stays disabled until the comment has text, and the field says why",
      async () => {
        const here = box(sheet);
        const b = here.getByRole("button", { name: /Carry on anyway/ });
        await b.click();
        await expect(b).toHaveAttribute("aria-pressed", "true");
        await expect(send(here)).toBeDisabled();
        await expect(comment(here)).toHaveAccessibleDescription(
          /need|required/i,
        );
        await comment(here).fill("The PR says why the import keeps its rule");
        await expect(send(here)).toBeEnabled();
        await comment(here).fill("");
        await expect(send(here)).toBeDisabled();
        await here.getByRole("button", { name: /Send back to build/ }).click();
        await expect(send(here)).toBeEnabled();
      },
    );

    await scene(
      page,
      "6. On the sheet, the text field is labelled Comment",
      async () => {
        await expect(comment(box(sheet))).toBeVisible();
      },
    );

    await scene(
      page,
      "11. At 390 wide, the option buttons stack full width and Send stays visible under the comment",
      async () => {
        const here = box(sheet);
        if ((page.viewportSize()?.width ?? 1280) > 400) {
          await expect(send(here)).toBeVisible();
          return;
        }
        const width = (await here.boundingBox())!.width;
        const a = (await here
          .getByRole("button", { name: /Send back to build/ })
          .boundingBox())!;
        const b = (await here
          .getByRole("button", { name: /Carry on anyway/ })
          .boundingBox())!;
        expect(a.width).toBeGreaterThan(width * 0.8);
        expect(b.width).toBeGreaterThan(width * 0.8);
        expect(Math.abs(a.x - b.x)).toBeLessThan(2);
        expect(b.y).toBeGreaterThanOrEqual(a.y + a.height - 1);
        // Read both boxes at the same scroll position: Send may need
        // scrolling to, and a box read before the scroll is in other
        // coordinates.
        await send(here).scrollIntoViewIfNeeded();
        await expect(send(here)).toBeInViewport();
        const field = (await comment(here).boundingBox())!;
        const button = (await send(here).boundingBox())!;
        expect(button.y).toBeGreaterThanOrEqual(field.y + field.height - 1);
      },
    );

    await scene(
      page,
      "2. With the recommended option selected, Send posts the decision, the box clears, and Undo shows for 10 seconds",
      async () => {
        const here = box(sheet);
        const posted = decisionPost(page, "g-i46");
        await send(here).click();
        const body = (await posted).postDataJSON();
        expect(body.decision).toBe("choose");
        expect(body.option).toBe("a");
        await expect(
          sheet.getByRole("button", { name: /^Undo/ }),
        ).toBeVisible();
        await expect(send(sheet)).toHaveCount(0);
        await expect(
          sheet.getByRole("button", { name: /Carry on anyway/ }),
        ).toHaveCount(0);
        await expect(sheet.getByRole("button", { name: /^Undo/ })).toHaveCount(
          0,
          { timeout: 14_000 },
        );
      },
    );

    await scene(
      page,
      "6. On a decision's gate page and a mockup's gate page, the text field is labelled Comment",
      async () => {
        await page.goto(`${floor}/gates/g-i47`);
        await expect(
          page.getByRole("textbox", { name: /^Comment/ }),
        ).toBeVisible();
        await page.goto(`${floor}/gates/g-i49`);
        await expect(
          page.getByRole("textbox", { name: /^Comment/ }),
        ).toBeVisible();
      },
    );

    await scene(
      page,
      "10. i47's full page: its box behaves exactly as on the sheet",
      async () => {
        await page.goto(`${floor}/items/i47`);
        const here = box(page);
        await expect(here).toBeVisible();
        await expect(
          here.getByText("Should a copied quote keep its discount?"),
        ).toBeVisible();
        const x = here.getByRole("button", { name: /Keep the discount/ });
        const y = here.getByRole("button", { name: /Drop the discount/ });
        await expect(x).toContainText("Recommended");
        await expect(x).toHaveAttribute("aria-pressed", "true");
        await expect(y).toHaveAttribute("aria-pressed", "false");
        await expect(comment(here)).toBeVisible();
        await expect(
          page.getByRole("link", { name: "Decide", exact: true }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Decide", exact: true }),
        ).toHaveCount(0);
        await expect(
          here.getByText("Full report", { exact: true }),
        ).toBeVisible();
        await expect(
          here.getByText("don't say. The builder kept it."),
        ).toBeHidden();
        await y.click();
        await expect(y).toHaveAttribute("aria-pressed", "true");
        const posted = decisionPost(page, "g-i47");
        await send(here).click();
        const body = (await posted).postDataJSON();
        expect(body.decision).toBe("choose");
        expect(body.option).toBe("y");
        await expect(page.getByRole("button", { name: /^Undo/ })).toBeVisible();
        await expect(send(here)).toHaveCount(0);
      },
    );

    await scene(
      page,
      "8. A walkthrough gate: the box shows Approve, Send back with a comment and Open the walkthrough; Approve decides it from the sheet",
      async () => {
        await page.goto(`${floor}?item=i48`);
        const here = box(sheet);
        await expect(here).toBeVisible();
        const approve = here.getByRole("button", { name: /^Approve/ });
        await expect(approve).toBeVisible();
        await expect(
          here.getByRole("button", { name: /^Send back with a comment/ }),
        ).toBeVisible();
        const open = here.getByRole("link", { name: "Open the walkthrough" });
        await expect(open).toBeVisible();
        await expect(open).toHaveAttribute("href", /\/gates\/g-i48$/);
        const posted = decisionPost(page, "g-i48");
        await decideWith(page, here, approve);
        expect((await posted).postDataJSON().decision).toBe("approve");
        expect(new URL(page.url()).pathname).toBe(floor);
        await expect(
          sheet.getByRole("button", { name: /^Undo/ }),
        ).toBeVisible();
      },
    );

    await scene(
      page,
      "9. A mockup gate: the box shows A, B and C with B marked Critic's pick, and Open the mockups; picking B and pressing Send decides it",
      async () => {
        await page.goto(`${floor}?item=i49`);
        const here = box(sheet);
        await expect(here).toBeVisible();
        const a = here.getByRole("button", { name: /Two columns/ });
        const b = here.getByRole("button", { name: /Summary, then tabs/ });
        const c = here.getByRole("button", { name: /Split view/ });
        await expect(a).toContainText("A");
        await expect(b).toContainText("B");
        await expect(c).toContainText("C");
        await expect(b).toContainText("Critic's pick");
        await expect(a).not.toContainText("Critic's pick");
        await expect(c).not.toContainText("Critic's pick");
        const open = here.getByRole("link", { name: "Open the mockups" });
        await expect(open).toHaveAttribute("href", /\/gates\/g-i49$/);
        await b.click();
        await expect(b).toHaveAttribute("aria-pressed", "true");
        const posted = decisionPost(page, "g-i49");
        await send(here).click();
        const body = (await posted).postDataJSON();
        expect(body.decision).toBe("pick");
        expect(body.option).toBe("b");
        await expect(
          sheet.getByRole("button", { name: /^Undo/ }),
        ).toBeVisible();
      },
    );
  },
);
