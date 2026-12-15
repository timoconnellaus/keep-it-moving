/**
 * A picture of the page this runs in, for Copy picture: the whole document
 * at the width it is shown at, as a PNG. Loaded into an artifact's or a
 * library page's sandboxed frame on the first request (SHOT_SOURCE in
 * src/server/artifactView.ts), so a mockup that is never copied pays nothing.
 *
 * The frame's origin is opaque, so a picture or font from a site that sends
 * no CORS header can't be read here. Those are asked of the framing page
 * (`kim-shot-fetch`), which fetches them through the Worker.
 */
import { createContext, domToBlob } from "modern-screenshot";

/** A canvas past these draws nothing in some browsers. */
const MAX_SIDE = 16_000;
const MAX_AREA = 120_000_000;

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("unreadable"));
    reader.readAsDataURL(blob);
  });

const asked = new Map<string, (data: string | false) => void>();
let listening = false;

function askParent(win: Window, req: string, url: string) {
  if (!listening) {
    listening = true;
    win.addEventListener("message", (event: MessageEvent) => {
      const data = event.data as {
        type?: unknown;
        id?: unknown;
        data?: unknown;
      };
      if (event.source !== win.parent || data?.type !== "kim-shot-fetched")
        return;
      const answer = asked.get(String(data.id));
      asked.delete(String(data.id));
      answer?.(typeof data.data === "string" ? data.data : false);
    });
  }
  const id = `${req}:${asked.size}:${Math.random().toString(36).slice(2)}`;
  return new Promise<string | false>((resolve) => {
    asked.set(id, resolve);
    win.parent.postMessage({ type: "kim-shot-fetch", req, id, url }, "*");
    setTimeout(() => {
      if (asked.delete(id)) resolve(false);
    }, 10_000);
  });
}

async function fetched(win: Window, req: string, url: string) {
  if (!/^https?:/i.test(url)) return false;
  try {
    const response = await fetch(url, { mode: "cors" });
    if (response.ok) return await dataUrl(await response.blob());
  } catch {
    // No CORS header, or unreachable from here: the framing page may get it.
  }
  return askParent(win, req, new URL(url, win.location.href).href);
}

/** A stylesheet's text, read directly or through the framing page. */
async function textOf(win: Window, req: string, url: string) {
  const found = await fetched(win, req, url);
  if (!found) return "";
  try {
    return await (await fetch(found)).text();
  } catch {
    return "";
  }
}

/** Every @font-face the page's stylesheets hold, with where its addresses start from. */
async function fontFaces(win: Window, req: string) {
  const faces: { css: string; base: string }[] = [];
  const take = (css: string, base: string) => {
    for (const match of css.matchAll(/@font-face\s*\{[^}]*\}/g))
      faces.push({ css: match[0], base });
  };
  const read = async (sheet: CSSStyleSheet, depth: number): Promise<void> => {
    const base = sheet.href ?? win.document.baseURI;
    let rules: CSSRule[];
    try {
      rules = [...sheet.cssRules];
    } catch {
      // Linked from another origin, which here is every linked sheet: the
      // frame's own origin is opaque. Its text can still be fetched.
      if (sheet.href) take(await textOf(win, req, sheet.href), base);
      return;
    }
    for (const rule of rules) {
      if (/^@font-face/i.test(rule.cssText)) take(rule.cssText, base);
      const imported = (rule as CSSImportRule).styleSheet;
      if (imported && depth < 3) await read(imported, depth + 1);
    }
  };
  for (const sheet of win.document.styleSheets) await read(sheet, 0);
  return faces;
}

const family = (name: string) =>
  name
    .trim()
    .replace(/^["']|["']$/g, "")
    .toLowerCase();

/** The font families the page's elements ask for. */
function usedFamilies(win: Window) {
  const used = new Set<string>();
  const seen = new Set<string>();
  const elements = win.document.querySelectorAll("*");
  for (let at = 0; at < elements.length && at < 8_000; at++) {
    const asked = win.getComputedStyle(elements[at]!).fontFamily;
    if (seen.has(asked)) continue;
    seen.add(asked);
    for (const name of asked.split(",")) used.add(family(name));
  }
  return used;
}

/** Whether any of the page's characters fall in a face's unicode-range. */
function covers(range: string, points: Set<number>) {
  const spans = range.split(",").flatMap((part) => {
    const text = part.trim().replace(/^u\+/i, "");
    if (!text) return [];
    const [from, to] = text.includes("-")
      ? text.split("-")
      : [text.replace(/\?/g, "0"), text.replace(/\?/g, "f")];
    return [[parseInt(from!, 16), parseInt(to!, 16)] as const];
  });
  for (const point of points)
    if (spans.some(([from, to]) => point >= from && point <= to)) return true;
  return false;
}

/**
 * The page's web fonts as @font-face rules that carry the font itself. A
 * picture is drawn from a copy of the page that can load nothing, and the
 * capture library skips any stylesheet it can't read the rules of, so
 * without this a linked font falls back to a system one. Only the faces
 * the page uses are carried: its families, and the ranges its text needs.
 */
async function fontCss(win: Window, req: string) {
  const used = usedFamilies(win);
  const points = new Set<number>();
  for (const char of win.document.documentElement.textContent ?? "")
    points.add(char.codePointAt(0)!);
  const wanted = (await fontFaces(win, req))
    .filter(({ css }) => {
      const name = /font-family\s*:\s*([^;}]+)/i.exec(css)?.[1];
      const range = /unicode-range\s*:\s*([^;}]+)/i.exec(css)?.[1];
      return (
        name && used.has(family(name)) && (!range || covers(range, points))
      );
    })
    .slice(0, 40);
  const carried = await Promise.all(
    wanted.map(async ({ css, base }) => {
      const src = /url\(\s*["']?([^"')]+)["']?\s*\)/i.exec(
        /src\s*:[^;}]*url\([^;}]+/i.exec(css)?.[0] ?? "",
      )?.[1];
      if (!src) return "";
      const data = src.startsWith("data:")
        ? src
        : await fetched(win, req, new URL(src, base).href);
      if (!data) return "";
      let first = true;
      return css.replace(/src\s*:[^;}]+;?/gi, () => {
        const keep = first ? `src:url("${data}");` : "";
        first = false;
        return keep;
      });
    }),
  );
  return carried.filter(Boolean).join("\n");
}

/** A system design's own drawing, without the viewer's zoom controls around it. */
function drawn(win: Window, svg: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const image = win.document.createElement("img");
    image.onload = () => {
      // A drawing has no pixels of its own: a small one is drawn large
      // enough to read when pasted, a large one at twice its size.
      const side = Math.max(image.width, image.height, 1);
      const scale = Math.min(Math.max(2, 2_000 / side), 6, MAX_SIDE / side);
      const canvas = win.document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext("2d");
      if (!context) return reject(new Error("No canvas"));
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("No picture"))),
        "image/png",
      );
    };
    image.onerror = () => reject(new Error("The design didn't draw"));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

/**
 * Where the capture works out an element's default styles, so it writes
 * down only what the page changed. The library makes an empty frame for
 * this and reads its document, which a sandboxed page can't do: a frame
 * inside it has another origin. A shadow root does the same job in this
 * document, since the page's styles don't reach into one, and its host is
 * reset so nothing is inherited.
 */
function defaultsRoom(win: Window) {
  const doc = win.document;
  const host = doc.createElement("div");
  host.setAttribute("data-kim-layer", "");
  host.style.cssText =
    "all:initial;position:fixed;width:0;height:0;visibility:hidden";
  const room = host.attachShadow({ mode: "open" });
  doc.documentElement.appendChild(host);
  return {
    contentWindow: {
      document: {
        createElement: (name: string) => doc.createElement(name),
        createElementNS: (space: string, name: string) =>
          doc.createElementNS(space, name),
        body: room,
      },
      getComputedStyle: (el: Element, pseudo?: string | null) =>
        win.getComputedStyle(el, pseudo),
    },
    remove: () => host.remove(),
  };
}

const painted = (color: string) =>
  color && color !== "transparent" && !/,\s*0\)$/.test(color);

export async function shoot(win: Window, req: string): Promise<Blob> {
  const design = (win as { kimDesignSvg?: () => string }).kimDesignSvg?.();
  if (design) return drawn(win, design);
  const doc = win.document;
  const root = doc.documentElement;
  const width = Math.max(root.scrollWidth, root.clientWidth, 1);
  const height = Math.max(
    root.scrollHeight,
    doc.body?.scrollHeight ?? 0,
    root.clientHeight,
    1,
  );
  const scale = Math.min(
    2,
    MAX_SIDE / width,
    MAX_SIDE / height,
    Math.sqrt(MAX_AREA / (width * height)),
  );
  const backgrounds = [root, doc.body]
    .filter((el): el is HTMLElement => !!el)
    .map((el) => win.getComputedStyle(el).backgroundColor);
  const context = await createContext(root, {
    width,
    height,
    scale,
    type: "image/png",
    backgroundColor: backgrounds.find(painted) ?? "#ffffff",
    timeout: 10_000,
    fetchFn: (url) => fetched(win, req, url),
    font: { cssText: await fontCss(win, req).catch(() => "") },
    // Comment pins and outlines are kim's, not the mockup's.
    filter: (node) =>
      !(node instanceof Element && node.hasAttribute("data-kim-layer")),
  });
  // Stands in for the frame the library would make: see defaultsRoom.
  context.sandbox = defaultsRoom(win) as unknown as HTMLIFrameElement;
  return domToBlob(context);
}
