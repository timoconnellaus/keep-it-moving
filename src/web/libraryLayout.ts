import {
  groupOf,
  type LibraryPage,
  type LibraryView,
} from "../shared/library.js";

/** Space between frames in a line, between lines, and between folders, in canvas pixels. */
export const LIBRARY_COL_GAP = 120;
export const LIBRARY_LINE_GAP = 240;
// Wide, since a folder's name keeps its size on screen however far out the view is.
export const LIBRARY_ROW_GAP = 2_000;
/** A folder's lines are at least this wide: four desktop frames. */
export const LIBRARY_LINE_MIN = 5_600;
/** The shape a folder's block, and the whole canvas, is laid out towards: wider than tall. */
const ASPECT = 1.6;

export type LibraryItem = LibraryPage & { path: string };

export interface LibraryFrame {
  page: LibraryItem;
  /** The folder it is in: its row's id. */
  row: string;
  x: number;
  y: number;
  w: number;
  /** As tall as its picture at the frame's width, else the frame's height. */
  h: number;
}
export interface LibraryRow {
  id: string;
  title: string;
  count: number;
  x: number;
  y: number;
  /** Its block's width, which its name has to fit in. */
  w: number;
}

/** A page's height on the canvas: its whole picture, at the frame's width. */
export const shownHeight = (page: LibraryPage) =>
  page.picture
    ? Math.round((page.picture.h * page.w) / page.picture.w)
    : page.h;

/** Whether a page matches what was typed: every word, in its title or path. */
export function matches(page: LibraryItem, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${page.title} ${page.path}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

/**
 * Lays the library out as a block per folder, in path order, the design
 * system last. A folder's pages wrap into lines, and the folders wrap into
 * shelves, each towards a shape wider than tall, so a library of hundreds
 * of pages fits a screen as one picture instead of one long strip.
 */
export function layoutLibrary(pages: LibraryView["pages"]): {
  rows: LibraryRow[];
  frames: LibraryFrame[];
} {
  const groups = new Map<string, { title: string; pages: LibraryItem[] }>();
  for (const page of [...pages].sort((a, b) => a.path.localeCompare(b.path))) {
    const { id, title } = groupOf(page.path);
    const group = groups.get(id) ?? { title, pages: [] };
    group.pages.push(page);
    groups.set(id, group);
  }
  const ordered = [...groups].sort(
    ([a], [b]) =>
      Number(a === "design-system") - Number(b === "design-system") ||
      a.localeCompare(b),
  );
  // Each folder as a block of its own, from 0,0.
  const blocks = ordered.map(([id, group]) => {
    const area = group.pages.reduce(
      (sum, page) =>
        sum +
        (page.w + LIBRARY_COL_GAP) * (shownHeight(page) + LIBRARY_LINE_GAP),
      0,
    );
    const lineWidth = Math.max(LIBRARY_LINE_MIN, Math.sqrt(area * ASPECT));
    const placed: Array<Omit<LibraryFrame, "row">> = [];
    let x = 0;
    let y = 0;
    let tallest = 0;
    let width = 0;
    for (const page of group.pages) {
      if (x > 0 && x + page.w > lineWidth) {
        y += tallest + LIBRARY_LINE_GAP;
        x = 0;
        tallest = 0;
      }
      const h = shownHeight(page);
      placed.push({ page, x, y, w: page.w, h });
      width = Math.max(width, x + page.w);
      x += page.w + LIBRARY_COL_GAP;
      tallest = Math.max(tallest, h);
    }
    return { id, title: group.title, placed, w: width, h: y + tallest };
  });
  // The blocks on shelves, left to right, then down.
  const total = blocks.reduce(
    (sum, block) =>
      sum + (block.w + LIBRARY_ROW_GAP) * (block.h + LIBRARY_ROW_GAP),
    0,
  );
  const shelfWidth = Math.max(
    ...blocks.map((block) => block.w),
    Math.sqrt(total * ASPECT),
  );
  const rows: LibraryRow[] = [];
  const frames: LibraryFrame[] = [];
  let x = 0;
  let y = 0;
  let tallest = 0;
  for (const block of blocks) {
    // A block goes on this shelf when most of it fits.
    if (x > 0 && x + block.w / 2 > shelfWidth) {
      y += tallest + LIBRARY_ROW_GAP;
      x = 0;
      tallest = 0;
    }
    rows.push({
      id: block.id,
      title: block.title,
      count: block.placed.length,
      x,
      y,
      w: block.w,
    });
    for (const frame of block.placed)
      frames.push({
        ...frame,
        row: block.id,
        x: frame.x + x,
        y: frame.y + y,
      });
    x += block.w + LIBRARY_ROW_GAP;
    tallest = Math.max(tallest, block.h);
  }
  return { rows, frames };
}
