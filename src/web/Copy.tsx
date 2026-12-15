import { useEffect, useRef, useState } from "react";

type State = "idle" | "working" | "copied" | "saved" | "failed";

function CopyIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <rect
        x="4.5"
        y="4.5"
        width="8"
        height="8"
        rx="1.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M9.5 2.2A1.6 1.6 0 0 0 8.4 1.5H3.1a1.6 1.6 0 0 0-1.6 1.6v5.3a1.6 1.6 0 0 0 .7 1.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

const fileName = (name: string) =>
  `${
    name
      .replace(/[^\w .-]+/g, " ")
      .trim()
      .replace(/\s+/g, "-") || "picture"
  }.png`;

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName(name);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Puts a PNG on the clipboard. The clipboard is given the promise, inside
 * the click, so a picture that takes a while to draw still counts as the
 * user's own copy. A browser that won't take a picture gets it as a file.
 */
async function copyPicture(
  picture: Promise<Blob>,
  name: string,
): Promise<State> {
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined")
      throw new Error("no picture clipboard");
    await navigator.clipboard.write([
      new ClipboardItem({ "image/png": picture }),
    ]);
    return "copied";
  } catch {
    try {
      save(await picture, name);
      return "saved";
    } catch (error) {
      // The reason, for whoever opens the console to see why.
      console.warn("Copy picture:", error);
      return "failed";
    }
  }
}

async function copyText(text: string): Promise<State> {
  try {
    await navigator.clipboard.writeText(text);
    return "copied";
  } catch {
    return "failed";
  }
}

/**
 * Copies what is open: a mockup or diagram as a PNG (`picture`), a document
 * as its text (`text`).
 */
export function CopyButton({
  name,
  picture,
  text,
}: {
  /** What the file is called when the picture is saved instead. */
  name: string;
  picture?: (() => Promise<Blob>) | undefined;
  text?: string | undefined;
}) {
  const [state, setState] = useState<State>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!picture && text === undefined) return null;
  const idle = picture ? "Copy picture" : "Copy text";
  const label = {
    idle,
    working: "Copying…",
    copied: "Copied",
    saved: "Saved as a file",
    failed: "Couldn't copy",
  }[state];
  const copy = async () => {
    clearTimeout(timer.current);
    setState("working");
    const made = picture ? picture() : null;
    // The clipboard reports a failed picture as its own failure.
    made?.catch(() => undefined);
    setState(made ? await copyPicture(made, name) : await copyText(text ?? ""));
    timer.current = setTimeout(() => setState("idle"), 2_400);
  };
  return (
    <button
      type="button"
      className="pbtn copy-button"
      title={picture ? "Copy as a PNG" : "Copy the text"}
      // Its words are hidden where the bar is narrow.
      aria-label={label}
      disabled={state === "working"}
      onClick={() => void copy()}
    >
      <CopyIcon />
      <span className="ptext" aria-live="polite">
        {label}
      </span>
    </button>
  );
}
