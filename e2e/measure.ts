// How two elements sit against each other, read in one go: both rectangles come from a single
// page.evaluate, so the same frame. Reading one element and then the other lets a page that
// scrolls between the two reads move one of them, and fail a layout that holds.
import { expect, type Locator } from "@playwright/test";

async function rects(first: Locator, second: Locator) {
  const handles = await Promise.all([
    first.elementHandle(),
    second.elementHandle(),
  ]);
  try {
    const read = await first.page().evaluate(
      (elements) =>
        elements.map((element) => {
          const { top, bottom, right, height } =
            element!.getBoundingClientRect();
          // An element that isn't rendered (display: none, or gone) reads as all zeros.
          const rendered = element!.getClientRects().length > 0;
          return { top, bottom, right, height, rendered };
        }),
      handles,
    );
    expect(
      read.map((r) => r.rendered),
      "both elements are rendered",
    ).toEqual([true, true]);
    return [read[0]!, read[1]!] as const;
  } finally {
    await Promise.all(handles.map((handle) => handle?.dispose()));
  }
}

// One element sits wholly below another (a call's output under its command).
export async function below(upper: Locator, lower: Locator): Promise<void> {
  const [top, under] = await rects(upper, lower);
  expect(under.top).toBeGreaterThanOrEqual(top.top + top.height - 1);
}

// One element sits inside another's box (a checklist's last item inside its step).
export async function inside(inner: Locator, outer: Locator): Promise<void> {
  const [box, frame] = await rects(inner, outer);
  expect(box.top).toBeGreaterThanOrEqual(frame.top);
  expect(box.bottom).toBeLessThanOrEqual(frame.bottom);
  expect(box.right).toBeLessThanOrEqual(frame.right);
}
