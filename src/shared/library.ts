import { z } from "zod";
import { LibraryRecordingSchema } from "./recordings.js";

/**
 * A project's library: every mockup in the repo's `.kim/mockups`, with the
 * files they share, as one branch last sent it (`kim library`). The repo
 * is the source; the library is a copy to look across.
 */

/** The folders of `.kim/` a library holds: the mockups and what they link. */
export const LIBRARY_ROOTS = ["mockups", "design-system"] as const;

export const LIBRARY_LIMITS = {
  /** Files in one branch's library. */
  files: 4_000,
  /** One file, in bytes: a row of the workspace's database holds it. */
  fileBytes: 1_400_000,
  /** Branches of one project; the one synced longest ago makes room. */
  branches: 30,
  /** One upload request, in bytes of files. */
  batchBytes: 3_000_000,
} as const;

/** What a file is served as, by its extension. Anything else isn't synced. */
export const LIBRARY_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
};

export const extensionOf = (path: string) =>
  /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";

/** A file's content type in the library, or null when it isn't one it holds. */
export const libraryType = (path: string): string | null =>
  LIBRARY_TYPES[extensionOf(path)] ?? null;

export const isPage = (path: string) => /\.html?$/i.test(path);

const HASH = /^[0-9a-f]{64}$/;
/** A path under `.kim/`, forward slashes, no dot segments or hidden files. */
const PATH =
  /^(?:mockups|design-system)(?:\/[A-Za-z0-9_@()+,=~ -][A-Za-z0-9._@()+,=~ -]*)+$/;

export const isLibraryPath = (path: string) =>
  path.length <= 300 && PATH.test(path) && libraryType(path) !== null;

const PictureSchema = z.object({
  hash: z.string().regex(HASH),
  /** The picture's own size in pixels. */
  w: z.number().int().positive().max(4_000),
  h: z.number().int().positive().max(20_000),
  /** What it was drawn from: the page and everything it could load. */
  key: z.string().regex(HASH),
});
export type LibraryPicture = z.infer<typeof PictureSchema>;

const PageSchema = z.object({
  title: z.string().trim().min(1).max(200),
  /** The frame it is shown at. */
  w: z.number().int().positive().max(4_000),
  h: z.number().int().positive().max(4_000),
  picture: PictureSchema.nullable(),
  /** Videos of its flows; absent when it has none. */
  recordings: z.array(LibraryRecordingSchema).max(40).optional(),
});
export type LibraryPage = z.infer<typeof PageSchema>;

const FileSchema = z.object({
  path: z.string().refine(isLibraryPath, "Not a file a library holds"),
  hash: z.string().regex(HASH),
  size: z.number().int().nonnegative().max(LIBRARY_LIMITS.fileBytes),
});

const EntrySchema = FileSchema.extend({
  /** A mockup's page; absent on a file mockups only load. */
  page: PageSchema.optional(),
});
export type LibraryEntry = z.infer<typeof EntrySchema>;

const OriginSchema = z.object({
  project: z.string().trim().min(1).max(200).optional(),
  projectKey: z.string().trim().min(1).max(300).optional(),
  projectName: z.string().trim().min(1).max(200).optional(),
  branch: z.string().trim().min(1).max(250),
});
export type LibraryOrigin = z.infer<typeof OriginSchema>;

/** What the CLI has, to learn which files the library lacks. */
export const LibraryPlanSchema = z.object({
  origin: OriginSchema,
  hashes: z.array(z.string().regex(HASH)).max(LIBRARY_LIMITS.files * 2),
});

export const LibraryUploadSchema = z.object({
  files: z
    .array(
      z.object({
        hash: z.string().regex(HASH),
        /** The file's bytes, base64. */
        body: z.string().max(Math.ceil(LIBRARY_LIMITS.fileBytes / 3) * 4 + 4),
      }),
    )
    .min(1)
    .max(500),
});

export const LibraryCommitSchema = z.object({
  origin: OriginSchema,
  commit: z.string().max(64).nullable().optional(),
  entries: z.array(EntrySchema).max(LIBRARY_LIMITS.files),
});
export type LibraryCommit = z.infer<typeof LibraryCommitSchema>;

/** One branch of a library, as its page lists it. */
export interface LibraryBranchView {
  branch: string;
  syncedAt: string;
  pages: number;
}

/** A project's library on one branch, as its page shows it. */
export interface LibraryView {
  project: { id: string; name: string; color: string };
  /** The secret part of the library's file addresses. */
  token: string;
  branch: string;
  /** This sync's id: every file's address has it, so a new sync is a new address. */
  syncId: string;
  syncedAt: string;
  commit: string | null;
  branches: LibraryBranchView[];
  pages: Array<LibraryPage & { path: string }>;
}

export interface LibrarySummary {
  project: { id: string; name: string; color: string };
  branches: LibraryBranchView[];
}

/** Where a library's files are served, under the library's token. */
export const LIBRARY_FILES_PATH = /^\/lf\/([A-Za-z0-9_-]{32})\/(.+)$/;
export const libraryFileUrl = (token: string, syncId: string, path: string) =>
  `/lf/${token}/${syncId}/${path.split("/").map(encodeURIComponent).join("/")}`;
export const libraryPictureUrl = (token: string, hash: string) =>
  `/lf/${token}/h/${hash}`;
export const libraryRecordingUrl = (token: string, hash: string) =>
  `/lf/${token}/v/${hash}`;

/** "book-a-class.html" → "Book a class". */
export function titleFromPath(path: string): string {
  const name = path
    .split("/")
    .pop()!
    .replace(/\.[^.]+$/, "");
  const words = name.replace(/[-_.]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : path;
}

const decode = (text: string) =>
  text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

/**
 * A mockup's title and frame, from the page itself. The title is its
 * `<title>`, else its file name. The frame is desktop unless the page says
 * otherwise: `<meta name="kim-frame" content="phone">` (or tablet, desktop,
 * or a size such as 390x844), else the word phone, mobile or tablet in its
 * path or title, as an interview's mockups go by their titles.
 */
export function pageMeta(
  path: string,
  html: string,
): { title: string; w: number; h: number } {
  const head = html.slice(0, 20_000);
  const named = /<title[^>]*>([^<]*)<\/title>/i.exec(head)?.[1]?.trim();
  const title = (named ? decode(named) : titleFromPath(path)).slice(0, 200);
  const meta =
    /<meta\b[^>]*\bname\s*=\s*["']?kim-frame["']?[^>]*>/i.exec(head)?.[0] ?? "";
  const said =
    /\bcontent\s*=\s*["']?([^"'>\s]+)/i.exec(meta)?.[1]?.toLowerCase() ?? "";
  const size = /^(\d{2,4})x(\d{2,4})$/.exec(said);
  if (size) return { title, w: Number(size[1]), h: Number(size[2]) };
  const words = said || `${path.replace(/[/._-]+/g, " ")} ${title}`;
  if (/\b(mobile|phone)\b/i.test(words)) return { title, w: 390, h: 844 };
  if (/\b(tablet|ipad)\b/i.test(words)) return { title, w: 834, h: 1112 };
  return { title, w: 1280, h: 800 };
}

/**
 * The row a page sits in on the library's canvas: its folder under
 * `mockups/`, as words ("gym/member-phone" → "Gym / Member phone"). Pages
 * at the top of `mockups/` share a row, and the design system has its own.
 */
export function groupOf(path: string): { id: string; title: string } {
  const parts = path.split("/");
  const root = parts[0]!;
  const folders = parts.slice(1, -1);
  if (root === "design-system")
    return { id: "design-system", title: "Design system" };
  if (!folders.length) return { id: "mockups", title: "Mockups" };
  return {
    id: `mockups/${folders.join("/")}`,
    title: folders.map((folder) => titleFromPath(folder)).join(" / "),
  };
}

/**
 * A folder as a library link names it (`?folder=`): its path under
 * .kim/mockups ("gym/programs"), or "design-system". The other way, the
 * group a link's folder opens.
 */
export function folderOfGroup(id: string): string {
  return id.startsWith("mockups/") ? id.slice("mockups/".length) : id;
}
export function groupOfFolder(folder: string): string {
  const trimmed = folder.replace(/^\/+|\/+$/g, "");
  return trimmed === "design-system" || trimmed === "mockups"
    ? trimmed
    : `mockups/${trimmed}`;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as Uint8Array<ArrayBuffer>,
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
