import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { KIM_DIR, slug } from "./designSync.js";
import { FlowSchema, type Flow } from "./shared/recordings.js";

/** Where a repo's recordings are, under .kim/. */
export const RECORDINGS = "recordings";

/** A mockup's folder of recordings, under .kim/: its own path, without .html. */
export const recordingsFolder = (mockup: string) =>
  mockup.replace(/^mockups\//, `${RECORDINGS}/`).replace(/\.html?$/i, "");

export interface Recording {
  id: string;
  flow: Flow;
  /** The video's path, when there is one. */
  file: string | null;
  /** It shows an older mockup, or the flow was edited since. */
  stale: boolean;
}

export const sha256 = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

/** What a video is recorded from: everything but the words about it. */
export const flowHash = ({ size, url, before, steps }: Flow) =>
  sha256(JSON.stringify([size, url, before, steps]));

const pathOf = (root: string, mockup: string, id: string, ext: string) =>
  join(root, KIM_DIR, recordingsFolder(mockup), `${id}.${ext}`);
export const videoPath = (root: string, mockup: string, id: string) =>
  pathOf(root, mockup, id, "mp4");

function isStale(root: string, flow: Flow): boolean {
  const video = flow.video;
  if (!video) return false;
  if (video.flow && video.flow !== flowHash(flow)) return true;
  return Object.entries(video.files).some(([path, hash]) => {
    const file = join(root, KIM_DIR, path);
    return !existsSync(file) || sha256(readFileSync(file)) !== hash;
  });
}

/** A mockup's recordings, by id. `mockup` is its path under .kim/. */
export function listRecordings(root: string, mockup: string): Recording[] {
  const folder = join(root, KIM_DIR, recordingsFolder(mockup));
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => /^[a-z0-9][a-z0-9-]*\.json$/.test(name))
    .sort()
    .map((name) => {
      const id = name.slice(0, -".json".length);
      let flow: Flow;
      try {
        flow = FlowSchema.parse(
          JSON.parse(readFileSync(join(folder, name), "utf8")),
        );
      } catch (error) {
        throw new Error(
          `${KIM_DIR}/${recordingsFolder(mockup)}/${name} isn't a flow: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const file = videoPath(root, mockup, id);
      const made = Boolean(flow.video) && existsSync(file);
      return {
        id,
        flow,
        file: made ? file : null,
        stale: made && isStale(root, flow),
      };
    });
}

/** Writes a flow; its id is its name's words, so the same name replaces it. */
export function saveFlow(
  root: string,
  mockup: string,
  flow: Flow,
  id = slug(flow.name),
): string {
  const folder = join(root, KIM_DIR, recordingsFolder(mockup));
  mkdirSync(folder, { recursive: true });
  // The flows go in git, and the videos are made from them.
  const ignore = join(root, KIM_DIR, RECORDINGS, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*.mp4\n");
  writeFileSync(
    pathOf(root, mockup, id, "json"),
    `${JSON.stringify(flow, null, 2)}\n`,
  );
  return id;
}
