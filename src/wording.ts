/**
 * The record that a mockup's words were checked: one file per mockup under
 * .kim/words, kept in git beside it. A check is for the mockup as it stood,
 * by the hash of its file, so any later edit makes it stale. The TV's server
 * reads the same files (tv-screen, server/kim.ts): change the shape in both.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { sha256 } from "./recordings.js";
import { KIM_DIR } from "./designSync.js";

export const WORDS = "words";

const CheckSchema = z.object({
  /** sha256 of the mockup's file when it was checked. */
  hash: z.string(),
  at: z.string(),
  /** What the check changed, in a line; or with `unchanged`, why none was needed. */
  note: z.string().min(1),
  /** The words weren't read again: a change that touched none of them. */
  unchanged: z.literal(true).optional(),
});
const WordsSchema = z.object({ checks: z.array(CheckSchema) });
export type WordsCheck = z.infer<typeof CheckSchema>;

/** mockups/gym/classes.html → words/gym/classes.json, both under .kim. */
export const wordsPath = (mockup: string) =>
  `${WORDS}/${mockup.replace(/^mockups\//, "").replace(/\.html?$/i, "")}.json`;

export function wordsChecks(root: string, mockup: string): WordsCheck[] {
  const file = join(root, KIM_DIR, wordsPath(mockup));
  if (!existsSync(file)) return [];
  const read = WordsSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
  return read.success ? read.data.checks : [];
}

const hashOf = (root: string, mockup: string) =>
  sha256(readFileSync(join(root, KIM_DIR, mockup)));

/** Where a mockup's wording check stands: done for the file as it is now, done for an older one, or never. */
export function wordsState(
  root: string,
  mockup: string,
): { state: "checked" | "stale" | "never"; last?: WordsCheck } {
  const last = wordsChecks(root, mockup).at(-1);
  if (!last) return { state: "never" };
  return {
    state: last.hash === hashOf(root, mockup) ? "checked" : "stale",
    last,
  };
}

/** Write down that the words were checked (or, with `unchanged`, that this change touched none). */
export function saveWordsCheck(
  root: string,
  mockup: string,
  note: string,
  unchanged = false,
): WordsCheck {
  const check: WordsCheck = {
    hash: hashOf(root, mockup),
    at: new Date().toISOString(),
    note,
    ...(unchanged ? { unchanged: true as const } : {}),
  };
  const file = join(root, KIM_DIR, wordsPath(mockup));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `${JSON.stringify({ checks: [...wordsChecks(root, mockup), check] }, null, 2)}\n`,
  );
  return check;
}

/** What `kim record` says when it refuses, and how to get past it. */
export function wordsRefusal(mockup: string, state: "stale" | "never"): string {
  const page = `${KIM_DIR}/${mockup}`;
  return [
    state === "never"
      ? `${page} has no wording check, so it isn't recorded.`
      : `${page} changed since its wording was checked, so it isn't recorded.`,
    "Load the ux-writing skill, read every word on screen in every state (labels, buttons, links, empty states, messages, sample data), fix what it finds, then:",
    `  kim words ${page} --note "<what you changed, in a line>"`,
    "If this change touched no words (a layout or script fix), say so instead; it is written down:",
    `  kim words ${page} --unchanged "<why no words changed>"`,
  ].join("\n");
}
