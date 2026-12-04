import { useCallback, useEffect, useRef, useState } from "react";
import { openBytes } from "../../shared/crypto.js";
import type { FactoryView } from "../../shared/factory.js";
import { encryption, useEncryption } from "../keys.js";
import { liveSocket, probeStatus, type LiveStop } from "../liveSocket.js";

export interface FactoryPage {
  /** The factory, opened; null until it loads. */
  view: FactoryView | null;
  /** Why there is nothing to show, or why live updates stopped. */
  problem: string;
  /** Live updates stopped for good. */
  gone: boolean;
}

/** No factory here for this account (it may be another account's). */
export const NOT_HERE = "There is no factory at this address.";

const STOPS: Record<LiveStop, string> = {
  deleted: "This factory was deleted.",
  unshared: "This factory isn't yours to see.",
  "signed-out": "You're signed out. Reload to sign in again.",
};

/** A view's version; 0 from a service that doesn't count them. */
const versionOf = (view: FactoryView | null) => view?.version ?? 0;

/**
 * A factory, kept current: loaded once, then fetched again whenever the
 * service says it changed (a push, an input from any tab, a decision or its
 * undo) and this page's view is older.
 */
export function useFactory(id: string): FactoryPage {
  const keys = useEncryption();
  const [view, setView] = useState<FactoryView | null>(null);
  const [problem, setProblem] = useState("");
  const [gone, setGone] = useState(false);
  // As sent, to open again once this browser is unlocked.
  const sealed = useRef<FactoryView | null>(null);
  // Opening takes a moment: only the newest to arrive lands.
  const arrivals = useRef(0);
  const land = useCallback(async (next: FactoryView) => {
    // A view fetched before a newer one came stays unused.
    if (sealed.current && versionOf(next) < versionOf(sealed.current)) return;
    const ticket = ++arrivals.current;
    sealed.current = next;
    const opened = await encryption.unseal(next);
    if (ticket === arrivals.current) setView(opened);
  }, []);

  useEffect(() => {
    let live = true;
    // Live once: a socket closed as deleted after this was a deletion.
    let opened = false;
    encryption.noteFactory(id);
    const path = `/api/browser/factories/${encodeURIComponent(id)}`;
    // One fetch at a time; a change meanwhile fetches once more after it.
    let fetching = false;
    let again = false;
    const refetch = async () => {
      if (fetching) {
        again = true;
        return;
      }
      fetching = true;
      try {
        const response = await fetch(path);
        if (live && response.ok)
          await land((await response.json()) as FactoryView);
      } catch {
        // The socket's next change, or a reconnect, tries again.
      } finally {
        fetching = false;
      }
      if (again && live) {
        again = false;
        void refetch();
      }
    };
    void fetch(path)
      .then(async (response) => {
        if (!live) return;
        if (response.ok) {
          // The socket may have brought a newer one already.
          if (!sealed.current)
            await land((await response.json()) as FactoryView);
        } else if (response.status === 404 || response.status === 403) {
          // Another account's says so; the server's words name it.
          const { error } = (await response.json().catch(() => ({}))) as {
            error?: string;
          };
          setProblem(response.status === 403 && error ? error : NOT_HERE);
          setGone(true);
        } else
          setProblem("The factory couldn't be loaded. Reload to try again.");
      })
      .catch(() => {
        if (live) setProblem("Can't reach the server. Reload to try again.");
      });
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const close = liveSocket({
      url: `${protocol}//${location.host}/ws/factories/${encodeURIComponent(id)}`,
      probe: probeStatus(path),
      onOpen: () => {
        opened = true;
        setProblem("");
      },
      onMessage: (data) => {
        try {
          const message = JSON.parse(data) as {
            type?: string;
            factory?: FactoryView;
            version?: number;
          };
          if (message.type !== "factory") return;
          if (message.factory) void land(message.factory);
          else if (
            typeof message.version === "number" &&
            message.version > versionOf(sealed.current)
          )
            void refetch();
        } catch {
          // Not for this page.
        }
      },
      onStop: (reason) => {
        // Refused before it ever opened: it was never here for this account,
        // and the first load says why.
        if (!opened && reason !== "signed-out")
          setProblem((said) => said || NOT_HERE);
        else setProblem(STOPS[reason]);
        setGone(true);
      },
    });
    return () => {
      live = false;
      close();
    };
  }, [id, land]);

  // Unlocking opens what was locked.
  useEffect(() => {
    if (sealed.current) void land(sealed.current);
  }, [keys.status, land]);

  return { view, problem, gone };
}

/** A write to the factory, as the page: the answer, or the service's error. */
export async function send<T>(
  factory: string,
  method: "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(
    `/api/browser/factories/${encodeURIComponent(factory)}/${path}`,
    {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    },
  ).catch(() => null);
  if (!response) throw new Error("Can't reach the server. Try again.");
  const answer = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) throw new Error(answer.error ?? `HTTP ${response.status}`);
  return answer;
}

/** Text the owner wrote, sealed when the factory is encrypted. */
export const sealText = (view: FactoryView, text: string) =>
  encryption.sealFor(view.kid, text);

export interface OpenedBlob {
  url: string;
  type: string;
  /** An HTML mockup's source, to frame with `srcdoc`. */
  html: string | null;
  // A Markdown file's text (a stage's spec).
  text: string | null;
}

/** Fetched files, by factory and blob: a blob's id is a hash of its file. */
const blobs = new Map<string, Promise<OpenedBlob>>();
encryption.onLock(() => blobs.clear());

async function fetchBlob(view: FactoryView, blob: string): Promise<OpenedBlob> {
  const response = await fetch(
    `/api/browser/factories/${encodeURIComponent(view.id)}/blobs/${blob}`,
  );
  if (!response.ok) throw new Error("This file isn't in the factory any more.");
  let bytes = new Uint8Array(await response.arrayBuffer());
  if (response.headers.get("x-kim-sealed") === "1") {
    const key = view.kid ? await encryption.keyring.get(view.kid) : null;
    if (!key) throw new Error("Unlock this browser to open this file.");
    bytes = await openBytes(key, bytes);
  }
  const type =
    response.headers.get("x-kim-content-type") ?? "application/octet-stream";
  return {
    url: URL.createObjectURL(new Blob([bytes], { type })),
    type,
    html: type === "text/html" ? new TextDecoder().decode(bytes) : null,
    text: type === "text/markdown" ? new TextDecoder().decode(bytes) : null,
  };
}

/** A video or mockup file, downloaded and opened in the browser. */
export function useBlob(
  view: FactoryView,
  blob: string | null,
): { file: OpenedBlob | null; error: string } {
  const keys = useEncryption();
  const [loaded, setLoaded] = useState<{
    blob: string;
    file: OpenedBlob | null;
    error: string;
  } | null>(null);
  const { id, kid } = view;
  useEffect(() => {
    if (!blob) return;
    let live = true;
    const key = `${id}:${blob}`;
    let load = blobs.get(key);
    if (!load) {
      load = fetchBlob({ id, kid } as FactoryView, blob);
      blobs.set(key, load);
      // A failure isn't kept: unlocking or a retry may open it.
      load.catch(() => blobs.delete(key));
    }
    load.then(
      (file) => live && setLoaded({ blob, file, error: "" }),
      (failure: Error) =>
        live && setLoaded({ blob, file: null, error: failure.message }),
    );
    return () => {
      live = false;
    };
  }, [id, kid, blob, keys.status]);
  return loaded && loaded.blob === blob
    ? { file: loaded.file, error: loaded.error }
    : { file: null, error: "" };
}

/** Whether the page is as narrow as a phone (kim's 620px breakpoint). */
export function usePhone(): boolean {
  const query = "(max-width: 620px)";
  const [phone, setPhone] = useState(
    () => typeof matchMedia === "function" && matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const media = matchMedia(query);
    const change = () => setPhone(media.matches);
    change();
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return phone;
}

/** The time, ticking: relative times and the undo count stay current. */
export function useNow(everyMs: number, running = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs, running]);
  return now;
}
