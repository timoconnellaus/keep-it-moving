import type { Hono } from "hono";
import {
  isPage,
  LIBRARY_LIMITS,
  LibraryCommitSchema,
  LibraryPlanSchema,
  libraryType,
  LibraryUploadSchema,
  sha256Hex,
  type LibraryBranchView,
  type LibraryEntry,
  type LibraryOrigin,
  type LibrarySummary,
  type LibraryView,
} from "../shared/library.js";
import {
  ARTIFACT_VIEW_HEADERS,
  opensAsPage,
  withShot,
} from "./artifactView.js";
import { newLinkToken } from "./embeds.js";
import { first, type Sql } from "./sql.js";
import type { InterviewStore } from "./store.js";

/** An uploaded file no sync names yet is kept this long, for the sync that sent it. */
const UNCLAIMED_MS = 60 * 60 * 1000;

const now = () => new Date().toISOString();

const bytesOf = (base64: string): Uint8Array => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1)
    bytes[index] = binary.charCodeAt(index);
  return bytes;
};

/** What a file is, as its manifest stores it. */
type Manifest = LibraryEntry[];

/** Every stored file an entry uses: its own, and its page's picture and recordings. */
const hashesOf = ({ hash, page }: LibraryEntry): string[] => [
  hash,
  ...(page?.picture ? [page.picture.hash] : []),
  ...(page?.recordings ?? []).map((recording) => recording.hash),
];

/**
 * Libraries in a workspace's database: one per project, a manifest per
 * branch (each file's path and hash), and the files themselves once each,
 * by hash, whichever branches and paths use them.
 */
export function libraryStore(sql: Sql) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS libraries (
      project_id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS library_branches (
      project_id TEXT NOT NULL, branch TEXT NOT NULL, sync_id TEXT UNIQUE NOT NULL,
      commit_sha TEXT, manifest TEXT NOT NULL, pages INTEGER NOT NULL DEFAULT 0,
      synced_at TEXT NOT NULL, PRIMARY KEY (project_id, branch)
    );
    CREATE TABLE IF NOT EXISTS library_files (
      hash TEXT PRIMARY KEY, body TEXT NOT NULL, size INTEGER NOT NULL, created_at TEXT NOT NULL
    );
  `);

  const manifestOf = (projectId: string, branch: string): Manifest | null => {
    const row = first(
      sql,
      "SELECT manifest FROM library_branches WHERE project_id = ? AND branch = ?",
      projectId,
      branch,
    );
    return row ? (JSON.parse(String(row.manifest)) as Manifest) : null;
  };

  const branches = (projectId: string): LibraryBranchView[] =>
    sql
      .all(
        "SELECT branch, synced_at, pages FROM library_branches WHERE project_id = ? ORDER BY synced_at DESC",
        projectId,
      )
      .map((row) => ({
        branch: String(row.branch),
        syncedAt: String(row.synced_at),
        pages: Number(row.pages),
      }));

  /** Drops files no branch names, but for ones a sync may still be sending. */
  const sweep = () => {
    const used = new Set<string>();
    for (const row of sql.all("SELECT manifest FROM library_branches"))
      for (const entry of JSON.parse(String(row.manifest)) as Manifest)
        for (const hash of hashesOf(entry)) used.add(hash);
    const before = new Date(Date.now() - UNCLAIMED_MS).toISOString();
    for (const row of sql.all(
      "SELECT hash FROM library_files WHERE created_at < ?",
      before,
    ))
      if (!used.has(String(row.hash)))
        sql.all("DELETE FROM library_files WHERE hash = ?", String(row.hash));
  };

  return {
    /** The library's token, making the library on a project's first sync. */
    tokenFor(projectId: string): { token: string; created: boolean } {
      const found = first(
        sql,
        "SELECT token FROM libraries WHERE project_id = ?",
        projectId,
      );
      if (found) return { token: String(found.token), created: false };
      const token = newLinkToken();
      sql.all(
        "INSERT INTO libraries (project_id, token, created_at) VALUES (?, ?, ?)",
        projectId,
        token,
        now(),
      );
      return { token, created: true };
    },
    manifestOf,
    branches,
    /** Which of these hashes the library has no file for. */
    missing(hashes: string[]): string[] {
      const lacking: string[] = [];
      for (const hash of new Set(hashes))
        if (!first(sql, "SELECT 1 FROM library_files WHERE hash = ?", hash))
          lacking.push(hash);
      return lacking;
    },
    put(hash: string, body: string, size: number) {
      sql.all(
        "INSERT INTO library_files (hash, body, size, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (hash) DO NOTHING",
        hash,
        body,
        size,
        now(),
      );
    },
    file(hash: string): Uint8Array | null {
      const row = first(
        sql,
        "SELECT body FROM library_files WHERE hash = ?",
        hash,
      );
      return row ? bytesOf(String(row.body)) : null;
    },
    /** A branch's library becomes these files; returns the sync's id. */
    commit(
      projectId: string,
      branch: string,
      commit: string | null,
      entries: Manifest,
    ): string {
      const syncId = crypto.randomUUID();
      return sql.transaction(() => {
        sql.all(
          `INSERT INTO library_branches (project_id, branch, sync_id, commit_sha, manifest, pages, synced_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (project_id, branch) DO UPDATE SET sync_id = excluded.sync_id,
             commit_sha = excluded.commit_sha, manifest = excluded.manifest,
             pages = excluded.pages, synced_at = excluded.synced_at`,
          projectId,
          branch,
          syncId,
          commit,
          JSON.stringify(entries),
          entries.filter((entry) => entry.page).length,
          now(),
        );
        // The branch synced longest ago makes room for a new one.
        for (const old of branches(projectId).slice(LIBRARY_LIMITS.branches))
          sql.all(
            "DELETE FROM library_branches WHERE project_id = ? AND branch = ?",
            projectId,
            old.branch,
          );
        sweep();
        return syncId;
      });
    },
    removeBranch(projectId: string, branch: string): boolean {
      const had = manifestOf(projectId, branch) !== null;
      sql.all(
        "DELETE FROM library_branches WHERE project_id = ? AND branch = ?",
        projectId,
        branch,
      );
      if (had) sweep();
      return had;
    },
    branch(projectId: string, branch: string | null) {
      const row = branch
        ? first(
            sql,
            "SELECT * FROM library_branches WHERE project_id = ? AND branch = ?",
            projectId,
            branch,
          )
        : first(
            sql,
            "SELECT * FROM library_branches WHERE project_id = ? ORDER BY synced_at DESC LIMIT 1",
            projectId,
          );
      return row
        ? {
            branch: String(row.branch),
            syncId: String(row.sync_id),
            commit: row.commit_sha === null ? null : String(row.commit_sha),
            syncedAt: String(row.synced_at),
            manifest: JSON.parse(String(row.manifest)) as Manifest,
          }
        : null;
    },
    /** The hash of the file at a path of one sync of the library with this token. */
    hashAt(token: string, syncId: string, path: string): string | null {
      const row = first(
        sql,
        `SELECT b.manifest FROM library_branches b JOIN libraries l ON l.project_id = b.project_id
         WHERE l.token = ? AND b.sync_id = ?`,
        token,
        syncId,
      );
      if (!row) return null;
      const manifest = JSON.parse(String(row.manifest)) as Manifest;
      return manifest.find((entry) => entry.path === path)?.hash ?? null;
    },
    hasToken: (token: string) =>
      Boolean(first(sql, "SELECT 1 FROM libraries WHERE token = ?", token)),
    projectIds: (): string[] =>
      sql
        .all("SELECT DISTINCT project_id FROM library_branches")
        .map((row) => String(row.project_id)),
  };
}

const FILE_HEADERS = {
  "access-control-allow-origin": "*",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

/**
 * The library's routes: the CLI's sync under /api/sessions/library, the
 * page's reads under /api/browser/library, and the files themselves under
 * /lf/<token>/, which the Worker lets through without a sign-in because a
 * mockup's frame, sandboxed, loads its stylesheets and scripts with no
 * cookie. Mounted before the interview routes, whose `:id` and `:token`
 * would take these paths.
 */
export function libraryRoutes(
  app: Hono,
  options: {
    sql: Sql;
    store: InterviewStore;
    baseUrl: string;
    /** Tells open pages the library changed. */
    changed(projectId: string): void;
  },
) {
  const { store, baseUrl } = options;
  const library = libraryStore(options.sql);

  const projectOf = (origin: LibraryOrigin): string => {
    const id = store.resolveProject(origin);
    if (!id)
      throw new Error(
        "A library belongs to a project: run this inside the repo, or pass --project",
      );
    return id;
  };
  const urlFor = (projectId: string, branch: string) =>
    `${baseUrl}/library/${projectId}?branch=${encodeURIComponent(branch)}`;
  /** The library is plain text, so an account that encrypts doesn't get one yet. */
  const refuseEncrypted = () => {
    if (store.accountKey())
      throw new Error(
        "This account encrypts interviews end to end, and the library isn't encrypted yet, so nothing was sent",
      );
  };

  app.post("/api/sessions/library/plan", async (c) => {
    refuseEncrypted();
    const input = LibraryPlanSchema.parse(await c.req.json());
    const projectId = projectOf(input.origin);
    const { token, created } = library.tokenFor(projectId);
    return c.json({
      projectId,
      token,
      created,
      url: urlFor(projectId, input.origin.branch),
      missing: library.missing(input.hashes),
      // What the branch has now (a new branch: what the latest one has), so
      // pictures drawn from the same files are kept.
      previous:
        library.manifestOf(projectId, input.origin.branch) ??
        library.branch(projectId, null)?.manifest ??
        null,
    });
  });

  app.post("/api/sessions/library/files", async (c) => {
    refuseEncrypted();
    const { files } = LibraryUploadSchema.parse(await c.req.json());
    for (const file of files) {
      const bytes = bytesOf(file.body);
      if (bytes.length > LIBRARY_LIMITS.fileBytes)
        throw new Error("A file in a library is at most 1.4 MB");
      if ((await sha256Hex(bytes)) !== file.hash)
        throw new Error(`A file doesn't match its hash (${file.hash})`);
      library.put(file.hash, file.body, bytes.length);
    }
    return c.json({ stored: files.length });
  });

  app.post("/api/sessions/library/commit", async (c) => {
    refuseEncrypted();
    const input = LibraryCommitSchema.parse(await c.req.json());
    const paths = new Set<string>();
    for (const entry of input.entries) {
      if (paths.has(entry.path))
        throw new Error(`${entry.path} is listed twice`);
      paths.add(entry.path);
      if (entry.page && !isPage(entry.path))
        throw new Error(`${entry.path} isn't a page`);
    }
    const lacking = library.missing(input.entries.flatMap(hashesOf));
    if (lacking.length)
      return c.json(
        { error: "Some files haven't been sent", missing: lacking },
        409,
      );
    const projectId = projectOf(input.origin);
    library.tokenFor(projectId);
    const syncId = library.commit(
      projectId,
      input.origin.branch,
      input.commit ?? null,
      input.entries,
    );
    options.changed(projectId);
    return c.json({
      projectId,
      syncId,
      url: urlFor(projectId, input.origin.branch),
      files: input.entries.length,
      pages: input.entries.filter((entry) => entry.page).length,
    });
  });

  app.post("/api/sessions/library/remove", async (c) => {
    const input = LibraryPlanSchema.pick({ origin: true }).parse(
      await c.req.json(),
    );
    const projectId = projectOf(input.origin);
    const removed = library.removeBranch(projectId, input.origin.branch);
    if (removed) options.changed(projectId);
    return c.json({ removed });
  });

  const summaries = (): LibrarySummary[] =>
    library.projectIds().flatMap((id) => {
      const project = store.projectFor(id);
      return project
        ? [
            {
              project: {
                id: project.id,
                name: project.name,
                color: project.color,
              },
              branches: library.branches(id),
            },
          ]
        : [];
    });

  app.get("/api/browser/library", (c) => c.json({ libraries: summaries() }));

  app.get("/api/browser/library/:projectId", (c) => {
    const projectId = c.req.param("projectId");
    const project = store.projectFor(projectId);
    const branch = library.branch(projectId, c.req.query("branch") || null);
    if (!project || !branch) throw new Error("Library not found");
    const view: LibraryView = {
      project: { id: project.id, name: project.name, color: project.color },
      token: library.tokenFor(projectId).token,
      branch: branch.branch,
      syncId: branch.syncId,
      syncedAt: branch.syncedAt,
      commit: branch.commit,
      branches: library.branches(projectId),
      pages: branch.manifest.flatMap((entry) =>
        entry.page ? [{ path: entry.path, ...entry.page }] : [],
      ),
    };
    return c.json(view);
  });

  // A picture or a recording, by its hash: the same address for as long as it is the same one.
  for (const [kind, type] of [
    ["h", "image/jpeg"],
    ["v", "video/mp4"],
  ] as const)
    app.get(`/lf/:token/${kind}/:hash`, (c) => {
      const body = library.hasToken(c.req.param("token"))
        ? library.file(c.req.param("hash"))
        : null;
      if (!body) return c.text("Not found", 404);
      return new Response(body as Uint8Array<ArrayBuffer>, {
        headers: {
          ...FILE_HEADERS,
          "content-type": type,
          "cache-control": "private, max-age=31536000, immutable",
        },
      });
    });

  // A file of one sync, at its path, so what a page links beside it loads.
  app.get("/lf/:token/:syncId/*", (c) => {
    // Framed, never a page of its own: see opensAsPage.
    if (opensAsPage(c.req.raw))
      return c.text("Open this from its library's page.", 403);
    const { token, syncId } = c.req.param();
    const prefix = `/lf/${token}/${syncId}/`;
    const path = decodeURIComponent(
      new URL(c.req.url).pathname.slice(prefix.length),
    );
    const type = libraryType(path);
    const hash = type ? library.hashAt(token, syncId, path) : null;
    const body = hash ? library.file(hash) : null;
    if (!type || !body) return c.text("Not found", 404);
    const page = isPage(path);
    // A page answers Copy picture; every other file goes out as stored.
    const served = page
      ? withShot(new TextDecoder().decode(body))
      : (body as Uint8Array<ArrayBuffer>);
    return new Response(served, {
      headers: {
        ...FILE_HEADERS,
        ...(page ? ARTIFACT_VIEW_HEADERS : {}),
        "content-type": type,
        "cache-control": "private, max-age=31536000, immutable",
      },
    });
  });
}
