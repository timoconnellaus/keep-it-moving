import { useState, type ComponentProps, type ReactNode } from "react";
import { artifactViewUrl } from "../shared/workspace.js";
import { browserApi } from "./embed.js";
import { DEVICES, Preview } from "./Preview.js";

/**
 * A preview with a page's own buttons: turn a tablet or phone on its side,
 * reload, and open it in a browser tab of its own. Only an html artifact
 * has them. Used wherever a page is shown at full size: a frame opened
 * from the canvas, and a tab that shows one artifact.
 */
export function PagePreview({
  extraTools,
  ...props
}: Omit<ComponentProps<typeof Preview>, "tools" | "landscape" | "reloadKey"> & {
  /** Buttons that come before the page's own. */
  extraTools?: ReactNode;
}) {
  const { token, artifact, device } = props;
  // Turned for this artifact at this width: another width starts upright.
  const [turned, setTurned] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const turnKey = `${artifact.id}:${device}`;
  const landscape = turned === turnKey;
  const html = artifact.format === "html";
  const rotatable = html && DEVICES[device].h > 0;
  const tools = html && (
    <>
      {extraTools}
      {rotatable && (
        <button
          type="button"
          className={`pbtn${landscape ? " on" : ""}`}
          aria-pressed={landscape}
          title="Rotate"
          onClick={() => setTurned(landscape ? null : turnKey)}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <rect
              x="1.5"
              y="5.5"
              width="11"
              height="7"
              rx="1.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
            />
            <path
              d="M3 3.5A4 4 0 0 1 9.5 2.2M9.6.6v1.9H7.7"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="ptext">Rotate</span>
        </button>
      )}
      <button
        type="button"
        className="pbtn"
        title="Reload"
        aria-label="Reload"
        onClick={() => setReloadKey((key) => key + 1)}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <path
            d="M12 7a5 5 0 1 1-1.5-3.6M12 1.5v3h-3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      <a
        className="pbtn"
        href={artifactViewUrl(browserApi(token), artifact)}
        target="_blank"
        rel="noreferrer"
        title="Open in a new tab"
        aria-label="Open in a new tab"
      >
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <path
            d="M8 1.5h4.5V6M12.5 1.5 6.5 7.5M11 9v3.5H1.5V3H5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </a>
    </>
  );
  return (
    <Preview
      {...props}
      tools={tools || undefined}
      landscape={landscape}
      reloadKey={reloadKey}
    />
  );
}
