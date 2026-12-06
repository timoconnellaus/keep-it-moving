import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scene } from "./factory-scene.js";
import { kim, STATE } from "./helpers.js";

// Issue #281: a card's waiting chip ("Waiting on the coordinator") stays inside the card in a
// narrow station column. When the top row has no room, the chip moves to its own line under the
// kind and id, its full words readable, and nothing in the top row reaches past the card's edge or
// over the folded column beside it. Factories of their own per run, so the example factory stays
// as it is.

const SPEC = "Waiting on the coordinator";
const FIX = "With the coordinator: a factory fix";

type Box = { left: number; right: number; top: number; bottom: number };

test(
  "a card's waiting chip stays inside the card in a narrow column",
  { tag: "@phone" },
  async ({ page }) => {
    const run = `${test.info().project.name}-${test.info().retry}-${Date.now()}`;
    const dir = join(STATE, `i281-${run}`);
    mkdirSync(dir, { recursive: true });
    const held = (cls: "spec" | "factory") => ({
      activity: `${cls === "spec" ? SPEC : FIX}: the spec needs a word`,
      waiting: {
        reason: "the spec needs a word",
        since: "2026-12-03T03:10:00Z",
        gate: null,
        class: cls,
        repeat: false,
        prevent: "Agree the words first",
        issues: cls === "factory" ? [58] : [],
        behind: [],
      },
    });
    // A factory with the given stations. The first holds the spec hold i280 and the plain i282;
    // the next with work the factory hold i281; each after it but Mockup and Done one plain item,
    // an agent's, with no waiting chip.
    const make = (name: string, ids: string[]) => {
      const factory = kim(
        "factory",
        "create",
        "--project",
        `E2E i281 ${name} ${run}`,
      );
      const stations = ids.map((id) => ({
        id,
        label: id === "ci" ? "CI" : id[0]!.toUpperCase() + id.slice(1),
        terminal: id === "done",
      }));
      const filled = ids.filter((id) => id !== "mockup" && id !== "done");
      const item = (n: number, station: string) => ({
        id: `i${n}`,
        title: `Quote templates ${n - 279}`,
        kind: "change",
        station,
        activity: "Building",
        updatedAt: "2026-12-03T03:10:00Z",
      });
      const items = [
        { ...item(280, filled[0]!), ...held("spec") },
        { ...item(281, filled[1]!), ...held("factory") },
        item(282, filled[0]!),
        ...filled.slice(2).map((station, n) => item(283 + n, station)),
      ];
      const file = join(dir, `${name}.json`);
      writeFileSync(
        file,
        JSON.stringify({
          stations,
          line: { state: "running", since: "2026-12-01T09:00:00.000Z" },
          items,
        }),
      );
      kim("factory", "push", factory.id, "--file", file);
      return new URL(factory.url as string).pathname;
    };
    // Two stations: wide columns. Many, with Mockup empty and so folded to a rail right after
    // Contract (where i280 waits on the coordinator): narrow columns.
    const wide = make("wide", ["contract", "build"]);
    const narrow = make("narrow", [
      "contract",
      "mockup",
      "build",
      "verify",
      "ci",
      "merge",
      "design",
      "walkthrough",
      "done",
    ]);
    await page.addInitScript(() =>
      window.localStorage.setItem("kim:factory:floor", "board"),
    );

    const open = async (path: string, width: number) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      await expect(
        page.getByRole("heading", { name: "Factory", level: 1 }),
      ).toBeVisible();
      await expect(
        page.getByText("Quote templates 1", { exact: true }),
      ).toBeVisible();
    };
    const card = (id: string) =>
      page.locator(".item-card").filter({
        has: page.locator(".item-id", { hasText: new RegExp(`^${id}$`) }),
      });
    const box = async (where: ReturnType<Page["locator"]>): Promise<Box> => {
      const b = (await where.boundingBox())!;
      return {
        left: b.x,
        right: b.x + b.width,
        top: b.y,
        bottom: b.y + b.height,
      };
    };
    const chip = (id: string, words: string) =>
      card(id).getByText(words, { exact: true });
    // Every element of each card's top row, and of its waiting chip, within the card's edges.
    const allInside = async () => {
      const out = await page.evaluate(() => {
        const bad: string[] = [];
        for (const c of document.querySelectorAll(".item-card")) {
          const edge = c.getBoundingClientRect();
          const top = c.querySelector(".item-card-top");
          if (!top) continue;
          const parts = [top, ...top.querySelectorAll("*")];
          for (const p of parts) {
            const r = p.getBoundingClientRect();
            if (!r.width) continue;
            if (r.right > edge.right + 0.5 || r.left < edge.left - 0.5)
              bad.push(
                `${c.querySelector(".item-id")?.textContent}: "${p.textContent}" spans ${Math.round(r.left)}-${Math.round(r.right)}, the card ${Math.round(edge.left)}-${Math.round(edge.right)}`,
              );
          }
          for (const p of c.querySelectorAll(".state-badge")) {
            const el = p as HTMLElement;
            if (el.scrollWidth > el.clientWidth + 1)
              bad.push(`"${el.textContent}" is cut off inside its chip`);
          }
        }
        return bad;
      });
      expect(out, "everything in a card's top row stays inside it").toEqual([]);
    };
    // The chip reads its full words, uncut.
    const readable = async (id: string, words: string) => {
      const where = chip(id, words);
      await expect(where).toBeVisible();
      await expect(where).toHaveText(words);
      const cut = await where.evaluate(
        (el) =>
          el.scrollWidth > el.clientWidth + 1 ||
          getComputedStyle(el).textOverflow === "ellipsis",
      );
      expect(cut, `"${words}" is shown whole`).toBe(false);
    };

    const desktop = test.info().project.name === "desktop";

    if (desktop) {
      await scene(
        page,
        "Example 1: in a wide column the kind and id share a line, and a chip too long for it moves under them",
        async () => {
          await open(wide, 1280);
          // "With the coordinator: a factory fix" (issue #303) is too long for even the widest
          // column's top row, so it takes the line under the kind and id, inside the card.
          const kind = await box(card("i281").locator(".kind"));
          const id = await box(card("i281").locator(".item-id"));
          const held = await box(chip("i281", FIX));
          const middle = (b: Box) => (b.top + b.bottom) / 2;
          expect(Math.abs(middle(id) - middle(kind))).toBeLessThan(4);
          expect(held.top).toBeGreaterThanOrEqual(kind.bottom - 0.5);
          await readable("i281", FIX);
          const edge = await box(card("i281"));
          expect(held.right).toBeLessThanOrEqual(edge.right + 0.5);
          expect(held.left).toBeGreaterThanOrEqual(edge.left - 0.5);
        },
      );

      await scene(
        page,
        "Example 2: in a column too narrow for it, the waiting chip wraps to its own line inside the card",
        async () => {
          await open(narrow, 1280);
          for (const [id, words] of [
            ["i280", SPEC],
            ["i281", FIX],
          ] as const) {
            const kind = await box(card(id).locator(".kind"));
            const edge = await box(card(id));
            const held = await box(chip(id, words));
            expect(
              held.top,
              `${id}'s chip sits under its kind and id`,
            ).toBeGreaterThanOrEqual(kind.bottom - 0.5);
            expect(held.right).toBeLessThanOrEqual(edge.right + 0.5);
            expect(held.left).toBeGreaterThanOrEqual(edge.left - 0.5);
            expect(held.bottom).toBeLessThanOrEqual(edge.bottom + 0.5);
            await readable(id, words);
          }
        },
      );

      for (const width of [1280, 834])
        await scene(
          page,
          `Example 3: at ${width} wide, nothing in a card's top row reaches past the card's edge`,
          async () => {
            for (const path of [wide, narrow]) {
              await open(path, width);
              await allInside();
              await readable("i280", SPEC);
              await readable("i281", FIX);
            }
            // The screen checks picture each scene at the project's own width.
            await page.setViewportSize({ width: 1280, height: 900 });
          },
        );

      await scene(
        page,
        "Example 4: no chip from the card beside a folded column (Mockup) overlaps it",
        async () => {
          await open(narrow, 1280);
          const rail = page.getByRole("region", { name: /^Mockup:/ });
          await expect(rail).toBeVisible();
          const folded = await box(rail);
          const held = await box(chip("i280", SPEC));
          expect(
            held.right,
            "the coordinator chip ends before the Mockup rail",
          ).toBeLessThanOrEqual(folded.left);
          // What is drawn at the rail's middle is the rail itself, not the chip.
          const hit = await page.evaluate(
            ({ x, y }) =>
              document
                .elementFromPoint(x, y)
                ?.closest("section")
                ?.getAttribute("aria-label") ?? "",
            {
              x: (folded.left + folded.right) / 2,
              y: held.top + 2,
            },
          );
          expect(hit).toMatch(/^Mockup:/);
          await readable("i280", SPEC);
        },
      );

      await scene(
        page,
        "Example 5: a card with no waiting chip keeps its top row on one line",
        async () => {
          for (const path of [wide, narrow]) {
            await open(path, 1280);
            const plain = card("i282");
            await expect(plain.locator(".state-badge")).toHaveCount(0);
            const kind = await box(plain.locator(".kind"));
            const id = await box(plain.locator(".item-id"));
            const full = await box(plain.locator(".full-link"));
            const middle = (b: Box) => (b.top + b.bottom) / 2;
            expect(Math.abs(middle(id) - middle(kind))).toBeLessThan(4);
            expect(Math.abs(middle(full) - middle(kind))).toBeLessThan(4);
            expect(id.left).toBeGreaterThan(kind.right);
            expect(full.left).toBeGreaterThan(id.right);
            const top = await box(plain.locator(".item-card-top"));
            expect(top.bottom - top.top).toBeLessThan(30);
          }
        },
      );
    }

    await scene(
      page,
      "Example 3: at 390 wide, the floor's list keeps each waiting chip inside its row",
      async () => {
        for (const path of [wide, narrow]) {
          await open(path, 390);
          for (const [id, words] of [
            ["i280", SPEC],
            ["i281", FIX],
          ] as const) {
            const row = page.locator(".floor-row").filter({
              has: page.locator(".item-id", {
                hasText: new RegExp(`^${id}$`),
              }),
            });
            const where = row.getByText(words, { exact: true });
            await expect(where).toBeVisible();
            const edge = await box(row);
            const held = await box(where);
            expect(held.right).toBeLessThanOrEqual(edge.right + 0.5);
            expect(held.left).toBeGreaterThanOrEqual(edge.left - 0.5);
            const cut = await where.evaluate(
              (el) => el.scrollWidth > el.clientWidth + 1,
            );
            expect(cut, `"${words}" is shown whole`).toBe(false);
          }
          const sideways = await page.evaluate(
            () =>
              document.documentElement.scrollWidth >
              document.documentElement.clientWidth,
          );
          expect(sideways, "the page doesn't scroll sideways").toBe(false);
        }
      },
    );
  },
);
