// Mounts the "more questions below" watcher late, as a slow machine can: the question cards
// are on screen before the scroll watcher (its IntersectionObserver) exists.
import { createElement, useEffect, useState, type ComponentProps } from "react";
import { vi } from "vitest";

export const WATCHER_DELAY_MS = 300;

vi.mock("../src/web/QuestionNav.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../src/web/QuestionNav.js")>();
  function LateMoreBelow(props: ComponentProps<typeof real.MoreBelow>) {
    const [ready, setReady] = useState(false);
    useEffect(() => {
      const timer = setTimeout(() => setReady(true), WATCHER_DELAY_MS);
      return () => clearTimeout(timer);
    }, []);
    return ready ? createElement(real.MoreBelow, props) : null;
  }
  return { ...real, MoreBelow: LateMoreBelow };
});
