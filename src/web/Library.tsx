import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStore,
  type Node,
  type NodeProps,
  type ReactFlowState,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { CopyButton } from "./Copy.js";
import { shootFrame } from "./frames.js";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  folderOfGroup,
  groupOfFolder,
  libraryFileUrl,
  libraryPictureUrl,
  libraryRecordingUrl,
  type LibrarySummary,
  type LibraryView,
} from "../shared/library.js";
import type { LibraryRecording } from "../shared/recordings.js";
import { Account } from "./Account.js";
import {
  layoutLibrary,
  matches,
  type LibraryFrame,
  type LibraryItem,
  type LibraryRow,
} from "./libraryLayout.js";
import { liveSocket, probeStatus } from "./liveSocket.js";
import { Logo } from "./Logo.js";
import { ProjectChip, relativeTime } from "./overview.js";
import { DEVICES, FitIcon, type Device } from "./Preview.js";

const reduceMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const fitMs = () => (reduceMotion() ? 0 : 520);

/** Refetches when the server says a library changed. */
function useLibraryPing(onChange: (projectId: string | null) => void) {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    return liveSocket({
      url: `${protocol}//${location.host}/ws/overview`,
      probe: probeStatus("/api/browser/me"),
      onMessage: (data) => {
        try {
          const message = JSON.parse(data) as {
            type?: string;
            projectId?: string;
          };
          if (message.type === "library")
            latest.current(message.projectId ?? null);
        } catch {
          /* not for this page */
        }
      },
      onStop: () => undefined,
    });
  }, []);
}

const count = (pages: number) =>
  `${pages} ${pages === 1 ? "mockup" : "mockups"}`;

/** `/library`: every project that has one. */
export function Libraries() {
  const [libraries, setLibraries] = useState<LibrarySummary[] | null>(null);
  const [version, setVersion] = useState(0);
  useLibraryPing(() => setVersion((value) => value + 1));
  useEffect(() => {
    void fetch("/api/browser/library")
      .then((response) =>
        response.ok
          ? (response.json() as Promise<{ libraries: LibrarySummary[] }>)
          : null,
      )
      .then((body) => setLibraries(body?.libraries ?? []))
      .catch(() => setLibraries([]));
  }, [version]);
  return (
    <div className="home-page">
      <header className="top-bar">
        <a href="/" className="top-bar-brand">
          <Logo />
          Keep it moving
        </a>
        <span className="spacer" />
        <Account />
      </header>
      <main className="home">
        <div className="home-head">
          <h1>Libraries</h1>
        </div>
        {libraries === null && <p className="home-empty">Loading…</p>}
        {libraries !== null && !libraries.length && (
          <div className="empty">
            <h2>No libraries yet</h2>
            <p>
              A project's mockups appear here when <code>kim library</code> runs
              in its repo.
            </p>
          </div>
        )}
        {libraries !== null && libraries.length > 0 && (
          <section className="home-list" aria-label="Libraries">
            {libraries.map(({ project, branches }) => {
              const latest = branches[0];
              return (
                <a
                  key={project.id}
                  className="home-row"
                  href={`/library/${project.id}`}
                >
                  <span className="home-row-main">
                    <span className="home-row-title">{project.name}</span>
                    <span className="home-row-meta">
                      <span className="home-row-project">
                        <ProjectChip
                          project={{ ...project, key: "" }}
                          size={16}
                        />
                        {latest ? count(latest.pages) : "Empty"}
                      </span>
                      {latest && <span>{latest.branch}</span>}
                      {branches.length > 1 && (
                        <span>{branches.length} branches</span>
                      )}
                      {latest && (
                        <span>Sent {relativeTime(latest.syncedAt)}</span>
                      )}
                    </span>
                  </span>
                </a>
              );
            })}
          </section>
        )}
      </main>
    </div>
  );
}

interface FrameData extends Record<string, unknown> {
  frame: LibraryFrame;
}
interface RowData extends Record<string, unknown> {
  row: LibraryRow;
}
type FrameNodeType = Node<FrameData, "frame">;
type RowNodeType = Node<RowData, "row">;
type LibraryNode = FrameNodeType | RowNodeType;

interface Shown {
  token: string;
  syncId: string;
  selected: string | null;
  select(path: string): void;
  /** Opens a mockup, live or playing one of its recordings. */
  open(path: string, recording?: string): void;
}
const ShownContext = createContext<Shown | null>(null);

function RowNode({ data }: NodeProps<RowNodeType>) {
  // The name keeps its size on screen, so it is cut to its block's width there.
  const room = useStore((s) => Math.round(data.row.w * s.transform[2]));
  return (
    <div className="row-node">
      <div className="row-label library-row-label" style={{ maxWidth: room }}>
        <b>{data.row.title}</b>
        <span>{data.row.count}</span>
      </div>
    </div>
  );
}

/** From this zoom in, a frame in view is the live page, not its picture. */
export const LIVE_ZOOM = 0.45;

/** How long after a page loads before it takes its picture's place. */
const PAINT_MS = 180;

/** A frame narrower than this on screen has no room for its name. */
const LABEL_ROOM = 84;

/** One mockup on the canvas: its picture under its name. */
function FrameNode({
  data,
  positionAbsoluteX: x,
  positionAbsoluteY: y,
}: NodeProps<FrameNodeType>) {
  const shown = useContext(ShownContext)!;
  const { page, w, h } = data.frame;
  // Zoomed in far enough to read, and in view, a frame is the page itself;
  // further out it is its picture, so hundreds of frames cost nothing.
  const live = useStore(
    useCallback(
      (s: ReactFlowState) => {
        const [tx, ty, zoom] = s.transform;
        const left = x * zoom + tx;
        const top = y * zoom + ty;
        return (
          zoom >= LIVE_ZOOM &&
          left < s.width &&
          left + w * zoom > 0 &&
          top < s.height &&
          top + h * zoom > 0
        );
      },
      [x, y, w, h],
    ),
  );
  const address = `${shown.syncId}:${page.path}`;
  // The picture stays until the page has drawn, so nothing flashes white.
  const [loaded, setLoaded] = useState<string | null>(null);
  // The label's room on screen is the frame's own width: zoomed far out,
  // names would pile on each other, so only the pictures show.
  const room = useStore((s) => Math.round(w * s.transform[2]));
  return (
    <div
      className={`frame library-frame${shown.selected === page.path ? " selected" : ""}`}
      onClick={() => shown.select(page.path)}
      onDoubleClick={() => shown.open(page.path)}
    >
      {room >= LABEL_ROOM && (
        <div
          className="frame-label"
          style={{ maxWidth: room }}
          title="Double-click to open"
        >
          <button
            className="frame-play nodrag"
            type="button"
            aria-label={`Open ${page.title}`}
            title="Open"
            onClick={(event) => {
              event.stopPropagation();
              shown.open(page.path);
            }}
          >
            <svg width="9" height="10" viewBox="0 0 9 10" aria-hidden="true">
              <path d="M1 1.2v7.6L8 5z" fill="currentColor" />
            </svg>
          </button>
          <span className="frame-name">{page.title}</span>
          {page.recordings && (
            <button
              className="frame-recordings nodrag"
              type="button"
              title={page.recordings.map((each) => each.name).join("\n")}
              aria-label={`Play the recordings of ${page.title}`}
              onClick={(event) => {
                event.stopPropagation();
                shown.open(page.path, page.recordings![0]!.id);
              }}
            >
              {page.recordings.length}{" "}
              {page.recordings.length === 1 ? "recording" : "recordings"}
            </button>
          )}
        </div>
      )}
      <div className="frame-body" style={{ width: w, height: h }}>
        {live && (
          <iframe
            key={address}
            className={loaded === address ? "loaded" : ""}
            title={page.title}
            sandbox="allow-scripts"
            tabIndex={-1}
            src={libraryFileUrl(shown.token, shown.syncId, page.path)}
            style={{ width: w, height: h }}
            // Loaded isn't painted: give its fonts and styles a moment first.
            onLoad={() => setTimeout(() => setLoaded(address), PAINT_MS)}
          />
        )}
        {page.picture ? (
          <img
            src={libraryPictureUrl(shown.token, page.picture.hash)}
            alt=""
            width={w}
            height={h}
            loading="lazy"
            decoding="async"
            draggable={false}
          />
        ) : (
          <div className="library-undrawn">{page.title}</div>
        )}
      </div>
    </div>
  );
}

const NODE_TYPES = { frame: FrameNode, row: RowNode };

function InvZoom({ stage }: { stage: React.RefObject<HTMLElement | null> }) {
  const zoom = useStore((s) => s.transform[2]);
  useLayoutEffect(() => {
    stage.current?.style.setProperty("--inv", String(1 / zoom));
  }, [zoom, stage]);
  return null;
}

function ZoomReadout() {
  const zoom = useStore((s) => Math.round(s.transform[2] * 100));
  return <span className="zoom-readout">{zoom}%</span>;
}

const SIZES: Array<{ id: "own" | Device; label: string }> = [
  { id: "own", label: "Its size" },
  { id: "desktop", label: "Desktop" },
  { id: "tablet", label: "Tablet" },
  { id: "mobile", label: "Mobile" },
];

/**
 * A recording, over and over, as large as there is room for. The video is
 * fetched whole first: Safari plays a file from its address only when the
 * server sends it in ranges, and these are small.
 */
function Looped({
  src,
  recording,
}: {
  src: string;
  recording: LibraryRecording;
}) {
  const [video, setVideo] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let url: string | null = null;
    let current = true;
    setVideo(null);
    setFailed(false);
    void fetch(src)
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const blob = await response.blob();
        if (!current) return;
        url = URL.createObjectURL(blob);
        setVideo(url);
      })
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [src]);
  if (failed)
    return (
      <div className="library-none">
        The recording didn't load. Close this and open it again.
      </div>
    );
  return (
    <video
      className="library-video"
      aria-label={recording.name}
      src={video ?? undefined}
      width={recording.w}
      height={recording.h}
      autoPlay
      loop
      muted
      playsInline
      controls
    />
  );
}

/** A mockup at full size, live: the page itself, at its own width or a device's. */
function Opened({
  library,
  page,
  position,
  playing,
  onPlay,
  onClose,
  onStep,
}: {
  library: LibraryView;
  page: LibraryItem;
  /** The id of the recording shown in place of the live page. */
  playing: string | null;
  onPlay(recording: string | null): void;
  /** "3 of 12" among the pages shown. */
  position: string;
  onClose(): void;
  onStep(by: number): void;
}) {
  const [size, setSize] = useState<"own" | Device>("own");
  const [copied, setCopied] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const element = body.current;
    if (!element) return;
    const measure = () =>
      setBox({ w: element.clientWidth, h: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowRight") onStep(1);
      if (event.key === "ArrowLeft") onStep(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onStep]);
  useEffect(() => setCopied(false), [page.path]);

  const width = size === "own" ? page.w : DEVICES[size].w;
  const pad = 24;
  const scale = box ? Math.min(1, (box.w - pad * 2) / width) : 1;
  const height = box ? Math.max(200, (box.h - pad * 2) / scale) : page.h;
  const file = `.kim/${page.path}`;
  const recording = page.recordings?.find((each) => each.id === playing);
  return (
    <div
      className="preview full library-opened"
      role="dialog"
      aria-modal="true"
    >
      <div className="preview-bar">
        <span className="preview-name">
          {page.title}
          <span className="library-position">{position}</span>
        </span>
        <button
          type="button"
          className="library-path"
          title="Copy the file's path"
          onClick={() =>
            void navigator.clipboard
              ?.writeText(file)
              .then(() => setCopied(true))
              .catch(() => undefined)
          }
        >
          <code>{file}</code>
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
        {!recording && (
          <>
            <div className="seg" role="group" aria-label="Width">
              {SIZES.map((each) => (
                <button
                  key={each.id}
                  type="button"
                  className={size === each.id ? "on" : ""}
                  aria-pressed={size === each.id}
                  onClick={() => setSize(each.id)}
                >
                  {each.label}
                  <span className="seg-num">
                    {each.id === "own" ? page.w : DEVICES[each.id].w}
                  </span>
                </button>
              ))}
            </div>
            <CopyButton
              name={page.title}
              picture={() => {
                const win = frame.current?.contentWindow;
                return win
                  ? shootFrame(win)
                  : Promise.reject(new Error("Not loaded"));
              }}
            />
          </>
        )}
        <button
          type="button"
          className="pbtn"
          title="Previous (←)"
          aria-label="Previous mockup"
          onClick={() => onStep(-1)}
        >
          ‹
        </button>
        <button
          type="button"
          className="pbtn"
          title="Next (→)"
          aria-label="Next mockup"
          onClick={() => onStep(1)}
        >
          ›
        </button>
        <button
          type="button"
          className="pbtn close"
          title="Close (Esc)"
          aria-label="Close"
          onClick={onClose}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path
              d="M2 2l8 8M10 2l-8 8"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          </svg>
          <span className="ptext">Close</span>
        </button>
      </div>
      {page.recordings && (
        <div className="library-recordings">
          <div className="seg" role="group" aria-label="Recordings">
            <button
              type="button"
              className={recording ? "" : "on"}
              aria-pressed={!recording}
              onClick={() => onPlay(null)}
            >
              Live page
            </button>
            {page.recordings.map((each) => (
              <button
                key={each.id}
                type="button"
                className={recording === each ? "on" : ""}
                aria-pressed={recording === each}
                title={each.description}
                onClick={() => onPlay(each.id)}
              >
                {each.name}
                <span className="seg-num">{Math.round(each.seconds)}s</span>
              </button>
            ))}
          </div>
          {recording && (
            <p>
              {recording.description}
              {recording.stale && (
                <b> Recorded before the mockup last changed.</b>
              )}
            </p>
          )}
        </div>
      )}
      <div
        className={`preview-body library-opened-body${recording ? " playing" : ""}`}
        ref={body}
      >
        {recording && (
          <Looped
            src={libraryRecordingUrl(library.token, recording.hash)}
            recording={recording}
          />
        )}
        {box && !recording && (
          <div
            className="library-live"
            style={{ width: width * scale, height: height * scale }}
          >
            <iframe
              ref={frame}
              key={`${library.syncId}:${page.path}`}
              title={page.title}
              // The server's CSP sandboxes it too; this holds if a proxy drops the header.
              sandbox="allow-scripts"
              src={libraryFileUrl(library.token, library.syncId, page.path)}
              style={{
                width,
                height,
                transform: `scale(${scale})`,
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function LibraryCanvas({
  library,
  query,
  jump,
  start,
}: {
  library: LibraryView;
  query: string;
  /** A row to bring into view, and a counter so the same row can be asked twice. */
  jump: { id: string; n: number } | null;
  /** The row the page was opened on (a link's `?folder=`): shown first, in place of everything. */
  start: string | null;
}) {
  const stage = useRef<HTMLElement>(null);
  const flow = useReactFlow<LibraryNode>();
  const [selected, setSelected] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const pages = useMemo(
    () => library.pages.filter((page) => matches(page, query)),
    [library.pages, query],
  );
  const { rows, frames } = useMemo(() => layoutLibrary(pages), [pages]);
  const nodes = useMemo<LibraryNode[]>(
    () => [
      ...rows.map((row): RowNodeType => ({
        id: `row:${row.id}`,
        type: "row",
        position: { x: row.x, y: row.y },
        data: { row },
        draggable: false,
        selectable: false,
      })),
      ...frames.map((frame): FrameNodeType => ({
        id: frame.page.path,
        type: "frame",
        position: { x: frame.x, y: frame.y },
        data: { frame },
        width: frame.w,
        height: frame.h,
        draggable: false,
        selectable: false,
      })),
    ],
    [rows, frames],
  );

  // What is shown changed (a search, another branch): bring it all into view;
  // the first time, the folder a link named, when it has one.
  const shape = `${library.branch}\n${query}`;
  // Set once the folder a link named has been shown: from then on, fit all.
  const started = useRef(false);
  useEffect(() => {
    const inStart =
      !started.current && start
        ? frames.filter((frame) => frame.row === start)
        : [];
    const timer = setTimeout(() => {
      started.current = true;
      void flow.fitView(
        inStart.length
          ? {
              nodes: inStart.map((frame) => ({ id: frame.page.path })),
              padding: 0.18,
              duration: 0,
            }
          : { padding: 0.1, duration: 0 },
      );
    }, 30);
    return () => clearTimeout(timer);
  }, [shape, flow]);
  useEffect(() => {
    if (!jump) return;
    const row = rows.find((each) => each.id === jump.id);
    if (!row) return;
    const inRow = frames.filter((frame) => frame.row === row.id);
    void flow.fitView({
      nodes: inRow.map((frame) => ({ id: frame.page.path })),
      padding: 0.18,
      duration: fitMs(),
    });
    // Only when asked: a relayout doesn't move the view.
  }, [jump]);

  const shown: Shown = {
    token: library.token,
    syncId: library.syncId,
    selected,
    select: setSelected,
    open: (path, recording) => {
      setOpened(path);
      setPlaying(recording ?? null);
    },
  };
  const order = frames.map((frame) => frame.page);
  const openedIndex = order.findIndex((page) => page.path === opened);
  const openedPage = openedIndex >= 0 ? order[openedIndex]! : null;
  return (
    <ShownContext.Provider value={shown}>
      <section className="stage library-stage" ref={stage} aria-label="Library">
        <ReactFlow<LibraryNode>
          nodes={nodes}
          nodeTypes={NODE_TYPES}
          minZoom={0.02}
          maxZoom={2}
          panOnScroll
          onlyRenderVisibleElements
          nodesDraggable={false}
          elementsSelectable={false}
          nodesConnectable={false}
          selectionKeyCode={null}
          multiSelectionKeyCode={null}
          deleteKeyCode={null}
          zoomOnDoubleClick={false}
          onPaneClick={() => setSelected(null)}
          attributionPosition="bottom-right"
        >
          <InvZoom stage={stage} />
          <Background
            variant={BackgroundVariant.Dots}
            gap={24}
            size={1.4}
            color="#c4c9d1"
          />
          <Controls
            position="bottom-left"
            showInteractive={false}
            fitViewOptions={{ padding: 0.1, duration: fitMs() }}
          />
          <MiniMap<LibraryNode>
            position="top-right"
            style={{ width: 150, height: 100 }}
            pannable
            zoomable
            ariaLabel="Library overview"
            nodeColor={(node) =>
              node.type === "row" ? "transparent" : "#d9dee6"
            }
            nodeStrokeColor={(node) =>
              node.type === "row" ? "transparent" : "#b7bec9"
            }
            nodeBorderRadius={2}
            maskColor="rgb(238 240 243 / 0.72)"
          />
          <Panel position="bottom-center" className="toolbar-panel">
            <div className="toolbar" role="toolbar" aria-label="Library tools">
              <button
                type="button"
                className="tool"
                onClick={() =>
                  void flow.fitView({ padding: 0.1, duration: fitMs() })
                }
                title="Fit all"
              >
                <FitIcon />
                <span className="tool-text">Fit all</span>
              </button>
              <ZoomReadout />
            </div>
          </Panel>
        </ReactFlow>
        {!pages.length && (
          <div className="library-none">
            {library.pages.length ? "No mockups match" : "No mockups yet"}
          </div>
        )}
      </section>
      {openedPage && (
        <Opened
          library={library}
          page={openedPage}
          position={`${openedIndex + 1} of ${order.length}`}
          playing={playing}
          onPlay={setPlaying}
          onClose={() => setOpened(null)}
          onStep={(by) => {
            const next =
              order[(openedIndex + by + order.length) % order.length]!;
            setOpened(next.path);
            setPlaying(null);
            setSelected(next.path);
          }}
        />
      )}
    </ShownContext.Provider>
  );
}

/** `/library/<project>`: every mockup of one branch, on one canvas. */
export function Library() {
  const projectId = location.pathname.split("/")[2] ?? "";
  const [branch, setBranch] = useState(
    () => new URLSearchParams(location.search).get("branch") ?? "",
  );
  const [library, setLibrary] = useState<LibraryView | null>(null);
  const [gone, setGone] = useState(false);
  const [version, setVersion] = useState(0);
  const [query, setQuery] = useState("");
  const [jump, setJump] = useState<{ id: string; n: number } | null>(null);
  // The folder a link opened on (`?folder=gym/programs`), as its row's id.
  const [start] = useState(() => {
    const folder = new URLSearchParams(location.search).get("folder");
    return folder ? groupOfFolder(folder) : null;
  });
  useLibraryPing((changed) => {
    if (!changed || changed === projectId) setVersion((value) => value + 1);
  });
  useEffect(() => {
    let current = true;
    const search = branch ? `?branch=${encodeURIComponent(branch)}` : "";
    void fetch(`/api/browser/library/${encodeURIComponent(projectId)}${search}`)
      .then(async (response) => {
        if (!current) return;
        if (response.status === 404) return setGone(true);
        if (!response.ok) return;
        setGone(false);
        setLibrary((await response.json()) as LibraryView);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [projectId, branch, version]);
  useEffect(() => {
    if (library) document.title = `${library.project.name} library`;
  }, [library]);

  const rows = useMemo(
    () => (library ? layoutLibrary(library.pages).rows : []),
    [library],
  );
  const pickBranch = (next: string) => {
    setBranch(next);
    history.replaceState(null, "", `?branch=${encodeURIComponent(next)}`);
  };
  // Going to a folder puts it in the address, so a copied link opens on it.
  const goTo = (id: string) => {
    setJump({ id, n: (jump?.n ?? 0) + 1 });
    const params = new URLSearchParams(location.search);
    params.set("folder", folderOfGroup(id));
    history.replaceState(null, "", `?${params.toString()}`);
  };
  return (
    <div className="library-page">
      <header className="library-bar">
        <a href="/library" className="top-bar-brand" aria-label="Libraries">
          <Logo />
        </a>
        {library && (
          <>
            <span className="library-project">
              <ProjectChip project={{ ...library.project, key: "" }} />
              <b>{library.project.name}</b>
            </span>
            <label className="library-field">
              <span className="sr-only">Branch</span>
              <select
                value={library.branch}
                onChange={(event) => pickBranch(event.target.value)}
              >
                {library.branches.map((each) => (
                  <option key={each.branch} value={each.branch}>
                    {each.branch}
                  </option>
                ))}
              </select>
            </label>
            <label className="library-field">
              <span className="sr-only">Go to a folder</span>
              <select
                value=""
                onChange={(event) =>
                  event.target.value && goTo(event.target.value)
                }
              >
                <option value="">Go to…</option>
                {rows.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.title} ({row.count})
                  </option>
                ))}
              </select>
            </label>
            <label className="library-field library-search">
              <span className="sr-only">Search mockups</span>
              <input
                type="search"
                placeholder="Search mockups"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <span className="spacer" />
            <span className="library-meta">
              {count(library.pages.length)} · sent{" "}
              {relativeTime(library.syncedAt)}
            </span>
          </>
        )}
        {!library && <span className="spacer" />}
        <Account />
      </header>
      {library ? (
        <ReactFlowProvider>
          <LibraryCanvas
            library={library}
            query={query}
            jump={jump}
            start={start}
          />
        </ReactFlowProvider>
      ) : (
        <div className="library-none standalone">
          {gone ? "This library isn't here" : "Loading…"}
        </div>
      )}
    </div>
  );
}
