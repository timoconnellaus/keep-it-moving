import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { KIM_DIR } from "./designSync.js";
import { listRecordings, sha256 } from "./recordings.js";
import {
  NoBrowser,
  renderPictures,
  type Picture,
  type PictureJob,
  type ServedFile,
} from "./render.js";
import {
  folderOfGroup,
  groupOf,
  isLibraryPath,
  isPage,
  LIBRARY_LIMITS,
  LIBRARY_ROOTS,
  libraryType,
  pageMeta,
  type LibraryEntry,
  type LibraryOrigin,
  type LibraryPicture,
} from "./shared/library.js";
import type { LibraryRecording } from "./shared/recordings.js";

/**
 * `kim library`: sends the repo's mockups, and the files they share, to
 * the project's library. Only what the library lacks goes up: every file
 * is named by its hash, the service says which hashes it has no file for,
 * and a page's picture is drawn again only when the page, or a file it
 * could load, changed.
 */

/** Bump to draw every picture again after a change to how they are drawn. */
const PICTURE_VERSION = "p1";
/** The library shows pictures as they come, this many at a time. */
const COMMIT_EVERY = 40;

export interface LocalFile {
  /** Under .kim/, with forward slashes. */
  path: string;
  hash: string;
  size: number;
}

export interface Scan {
  files: LocalFile[];
  /** Files left out, and why. */
  skipped: Array<{ path: string; reason: string }>;
}

/** Every file the library holds, from the repo's .kim/mockups and .kim/design-system. */
export function scanLibrary(root: string): Scan {
  const files: LocalFile[] = [];
  const skipped: Scan["skipped"] = [];
  const walk = (folder: string) => {
    const directory = join(root, KIM_DIR, folder);
    for (const name of readdirSync(directory).sort()) {
      if (name.startsWith(".")) continue;
      const path = `${folder}/${name}`;
      const stat = statSync(join(directory, name));
      if (stat.isDirectory()) {
        walk(path);
        continue;
      }
      if (!stat.isFile() || !libraryType(path)) continue;
      if (!isLibraryPath(path)) {
        skipped.push({
          path,
          reason: "its name has characters a library path can't",
        });
        continue;
      }
      if (stat.size > LIBRARY_LIMITS.fileBytes) {
        skipped.push({
          path,
          reason: `it is ${(stat.size / 1e6).toFixed(1)} MB; a library file is at most 1.4 MB`,
        });
        continue;
      }
      files.push({
        path,
        hash: sha256(readFileSync(join(directory, name))),
        size: stat.size,
      });
    }
  };
  for (const folder of LIBRARY_ROOTS)
    if (existsSync(join(root, KIM_DIR, folder))) walk(folder);
  if (files.length > LIBRARY_LIMITS.files)
    throw new Error(
      `${KIM_DIR}/ has ${files.length} files for the library; it holds at most ${LIBRARY_LIMITS.files}`,
    );
  return { files, skipped };
}

/**
 * What a page's picture is drawn from: the page, its frame, and every file
 * that isn't a page (a stylesheet or script any page may link). A change
 * to a shared file redraws every page, which is what it may have changed.
 */
export function pictureKey(
  page: LocalFile,
  frame: { w: number; h: number },
  files: LocalFile[],
): string {
  const shared = files
    .filter((file) => !isPage(file.path))
    .map((file) => `${file.path}:${file.hash}`)
    .sort();
  return sha256(
    [PICTURE_VERSION, page.hash, `${frame.w}x${frame.h}`, ...shared].join("\n"),
  );
}

export type SyncApi = (path: string, body: unknown) => Promise<unknown>;

export interface SyncOptions {
  root: string;
  origin: LibraryOrigin;
  commit: string | null;
  api: SyncApi;
  /** False to send the files without drawing pictures. */
  pictures: boolean;
  /** Draws pictures; the tests replace it. */
  draw?: typeof renderPictures;
  progress?: (message: string) => void;
}

export interface SyncResult {
  url: string;
  branch: string;
  files: number;
  pages: number;
  /** Files sent this time; the rest were there already. */
  sent: number;
  drawn: number;
  /** Recordings of the pages' flows, when there are any (`kim record`). */
  recordings?: number;
  /** Pages shown without a picture, and why. */
  undrawn: Array<{ path: string; reason: string }>;
  /** What pages asked for that .kim/ doesn't have. */
  missing: Array<{ path: string; asked: string[] }>;
  skipped: Scan["skipped"];
  /** The folders whose pages changed this time, each with a link that opens on it. */
  folders?: Array<{ folder: string; title: string; url: string }>;
  note?: string;
}

/** The folders of the pages just sent, each linked: the library opened on that folder. */
export function changedFolders(
  url: string,
  paths: string[],
): Array<{ folder: string; title: string; url: string }> {
  const seen = new Map<string, string>();
  for (const path of paths.filter(isPage)) {
    const { id, title } = groupOf(path);
    if (!seen.has(id)) seen.set(id, title);
  }
  return [...seen]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, title]) => {
      const folder = folderOfGroup(id);
      const link = new URL(url);
      link.searchParams.set("folder", folder);
      return { folder, title, url: link.toString() };
    });
}

interface Plan {
  url: string;
  missing: string[];
  previous: LibraryEntry[] | null;
}

/** One sync: after it, the branch's library is what .kim/ holds now. */
export async function syncLibrary(options: SyncOptions): Promise<SyncResult> {
  const { root, origin, api } = options;
  const progress = options.progress ?? (() => undefined);
  const { files, skipped } = scanLibrary(root);
  const read = (path: string) => readFileSync(join(root, KIM_DIR, path));

  const pages = files
    .filter((file) => isPage(file.path))
    .map((file) => {
      const meta = pageMeta(file.path, read(file.path).toString("utf8"));
      return { file, meta, key: pictureKey(file, meta, files) };
    });

  // Each page's recordings, and where each video is.
  const recordings = new Map<string, LibraryRecording[]>();
  const videos = new Map<string, string>();
  for (const { file } of pages) {
    let found;
    try {
      found = listRecordings(root, file.path);
    } catch (error) {
      skipped.push({
        path: file.path,
        reason: `its recordings: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    const kept: LibraryRecording[] = [];
    for (const { id, flow, file: video, stale } of found) {
      if (!video || !flow.video) continue;
      const bytes = readFileSync(video);
      if (bytes.length > LIBRARY_LIMITS.fileBytes) {
        skipped.push({
          path: file.path,
          reason: `its recording "${flow.name}" is ${(bytes.length / 1e6).toFixed(1)} MB; a library file is at most 1.4 MB, so make it shorter`,
        });
        continue;
      }
      const hash = sha256(bytes);
      videos.set(hash, video);
      kept.push({
        id,
        name: flow.name,
        description: flow.description,
        hash,
        seconds: flow.video.seconds,
        w: flow.video.w,
        h: flow.video.h,
        ...(stale ? { stale } : {}),
      });
    }
    if (kept.length) recordings.set(file.path, kept);
  }

  let plan = (await api("/api/sessions/library/plan", {
    origin,
    hashes: [...files.map((file) => file.hash), ...videos.keys()],
  })) as Plan;

  // Pictures the library has that were drawn from the same files.
  const known = new Map<string, LibraryPicture>();
  for (const entry of plan.previous ?? [])
    if (entry.page?.picture)
      known.set(entry.page.picture.key, entry.page.picture);
  if (known.size) {
    const lacking = new Set(
      (
        (await api("/api/sessions/library/plan", {
          origin,
          hashes: [...known.values()].map((picture) => picture.hash),
        })) as Plan
      ).missing,
    );
    for (const [key, picture] of known)
      if (lacking.has(picture.hash)) known.delete(key);
  }

  const upload = async (
    items: Array<{ hash: string; bytes: () => Uint8Array }>,
  ) => {
    let batch: Array<{ hash: string; body: string }> = [];
    let size = 0;
    const flush = async () => {
      if (!batch.length) return;
      await api("/api/sessions/library/files", { files: batch });
      batch = [];
      size = 0;
    };
    for (const item of items) {
      const bytes = item.bytes();
      if (size + bytes.length > LIBRARY_LIMITS.batchBytes) await flush();
      batch.push({
        hash: item.hash,
        body: Buffer.from(bytes).toString("base64"),
      });
      size += bytes.length;
      if (batch.length >= 200) await flush();
    }
    await flush();
  };

  const lacking = new Set(plan.missing);
  const toSend = files.filter((file) => lacking.delete(file.hash));
  if (toSend.length) progress(`Sending ${toSend.length} files`);
  await upload(
    toSend.map((file) => ({ hash: file.hash, bytes: () => read(file.path) })),
  );
  const newVideos = [...videos].filter(([hash]) => lacking.delete(hash));
  if (newVideos.length) progress(`Sending ${newVideos.length} recordings`);
  await upload(
    newVideos.map(([hash, video]) => ({
      hash,
      bytes: () => readFileSync(video),
    })),
  );

  const pictures = new Map<string, LibraryPicture>();
  for (const page of pages) {
    const picture = known.get(page.key);
    if (picture) pictures.set(page.file.path, picture);
  }
  const entries = (): LibraryEntry[] =>
    files.map((file) => {
      const page = pages.find((each) => each.file === file);
      return page
        ? {
            ...file,
            page: {
              title: page.meta.title,
              w: page.meta.w,
              h: page.meta.h,
              picture: pictures.get(file.path) ?? null,
              ...(recordings.has(file.path)
                ? { recordings: recordings.get(file.path)! }
                : {}),
            },
          }
        : { ...file };
    });
  const commit = async () => {
    plan = {
      ...plan,
      ...((await api("/api/sessions/library/commit", {
        origin,
        commit: options.commit,
        entries: entries(),
      })) as { url: string }),
    };
  };
  // Everything shows at once; pictures follow as they are drawn.
  await commit();

  const todo = pages.filter((page) => !pictures.has(page.file.path));
  const undrawn: SyncResult["undrawn"] = [];
  const missing: SyncResult["missing"] = [];
  let drawn = 0;
  let note: string | undefined;
  if (todo.length && options.pictures) {
    progress(`Drawing ${todo.length} pictures`);
    const types = async (path: string): Promise<ServedFile | null> => {
      const type = libraryType(path);
      const file = join(root, KIM_DIR, path);
      if (!type || !isLibraryPath(path) || !existsSync(file)) return null;
      return { type, body: readFileSync(file) };
    };
    const fresh: Array<{ path: string; picture: Picture; key: string }> = [];
    let since = 0;
    // One at a time: uploads and commits must not overlap.
    let chain = Promise.resolve();
    const land = async () => {
      const batch = fresh.splice(0);
      if (!batch.length) return;
      const sized = batch.map((item) => ({
        ...item,
        hash: sha256(item.picture.jpeg),
      }));
      await upload(
        sized.map((item) => ({
          hash: item.hash,
          bytes: () => item.picture.jpeg,
        })),
      );
      for (const item of sized)
        pictures.set(item.path, {
          hash: item.hash,
          w: item.picture.w,
          h: item.picture.h,
          key: item.key,
        });
      await commit();
      progress(`Drew ${drawn} of ${todo.length}`);
    };
    try {
      await (options.draw ?? renderPictures)(
        todo.map((page): PictureJob => ({
          path: page.file.path,
          width: page.meta.w,
          height: page.meta.h,
        })),
        types,
        (job, result) => {
          if (result instanceof Error) {
            undrawn.push({ path: job.path, reason: result.message });
            return;
          }
          if (result.jpeg.length > LIBRARY_LIMITS.fileBytes) {
            undrawn.push({ path: job.path, reason: "its picture is too big" });
            return;
          }
          if (result.missing.length)
            missing.push({ path: job.path, asked: result.missing });
          drawn += 1;
          fresh.push({
            path: job.path,
            picture: result,
            key: pages.find((page) => page.file.path === job.path)!.key,
          });
          if (++since >= COMMIT_EVERY) {
            since = 0;
            chain = chain.then(land);
          }
        },
      );
      await chain.then(land);
    } catch (error) {
      await chain.then(land).catch(() => undefined);
      if (!(error instanceof NoBrowser)) throw error;
      note =
        "No Chrome, Edge or Chromium here to draw pictures with (KIM_BROWSER names one); the pages are in the library without them";
    }
  }
  const drawnPaths = new Set(pictures.keys());
  for (const page of todo)
    if (
      !drawnPaths.has(page.file.path) &&
      !undrawn.some((each) => each.path === page.file.path)
    )
      undrawn.push({
        path: page.file.path,
        reason: options.pictures ? "no browser to draw it" : "--no-pictures",
      });

  const sentVideos = new Set(newVideos.map(([hash]) => hash));
  const folders = changedFolders(plan.url, [
    ...toSend.map((file) => file.path),
    ...[...recordings].flatMap(([path, list]) =>
      list.some((each) => sentVideos.has(each.hash)) ? [path] : [],
    ),
  ]);
  return {
    url: plan.url,
    branch: origin.branch,
    files: files.length,
    pages: pages.length,
    sent: toSend.length,
    drawn,
    ...(videos.size ? { recordings: videos.size } : {}),
    undrawn,
    missing,
    skipped,
    ...(folders.length ? { folders } : {}),
    ...(note ? { note } : {}),
  };
}
