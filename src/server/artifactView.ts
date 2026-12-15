import { controlKind, type ControlValues } from "../shared/bindings.js";

/**
 * Serves an html artifact as its own sandbox, even if opened directly:
 * scripts run with an opaque origin that can't read or write the API, and
 * requests it makes carry no referrer (which would include the session token).
 * Only this site's pages may frame it.
 */
export const ARTIFACT_VIEW_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": "sandbox allow-scripts; frame-ancestors 'self'",
  "referrer-policy": "no-referrer",
  "cache-control": "no-cache",
  "x-content-type-options": "nosniff",
};

/**
 * Whether a request would show the artifact as a whole page, which would
 * let anyone's HTML pose as this site (a fake sign-in, say) at a link they
 * send. The page only ever frames it. A browser that sends no
 * Sec-Fetch-Dest gets it, still sandboxed.
 */
export const opensAsPage = (request: Request) =>
  request.headers.get("sec-fetch-dest") === "document";

/**
 * Applies control values inside a served artifact: a function source, run
 * as `(source)(window, initial)`. It applies the saved values at once,
 * from the head, so they show before first paint, then follows
 * `{ type: "kim-set", values }` messages from the page framing it. Each
 * message is the whole state: a control it leaves out goes back to what
 * the artifact had. Setting a font variable loads that family from Google
 * Fonts unless it is a generic or system font. Plain JavaScript in a
 * string, since bundlers rewrite a function's own source.
 */
export const APPLIER_SOURCE = `(function (window, initial) {
  var document = window.document;
  var root = document.documentElement;
  var CONTROL = /^(--[A-Za-z_][\\w-]*|@[a-z][a-z0-9-]*|#[\\w-]+)$/;
  var SYSTEM_FONT = /^(serif|sans-serif|monospace|cursive|fantasy|math|emoji|system-ui|ui-[a-z-]+|-apple-system|blinkmacsystemfont|inherit|initial|unset|revert|arial|helvetica|helvetica neue|georgia|times|times new roman|courier|courier new|verdana|tahoma|trebuchet ms|segoe ui|sf pro.*|menlo|monaco|consolas)$/i;
  var originals = {};
  var current = {};
  var fonts = {};
  Object.keys(initial.originals || {}).forEach(function (control) {
    originals[control] = initial.originals[control];
  });
  function slots(control) {
    return document.querySelectorAll('[data-kim-text="' + control.slice(1) + '"]');
  }
  function read(control) {
    if (control.slice(0, 2) === "--") return root.style.getPropertyValue(control) || null;
    if (control[0] === "@") return root.getAttribute("data-kim-" + control.slice(1));
    var found = slots(control);
    return found.length ? found[0].textContent : undefined;
  }
  function loadFont(value) {
    var family = String(value).split(",")[0].trim().replace(/^["']|["']$/g, "");
    if (!family || SYSTEM_FONT.test(family) || /[()]/.test(family) || fonts[family]) return;
    fonts[family] = true;
    var query = "https://fonts.googleapis.com/css2?family=" + encodeURIComponent(family).replace(/%20/g, "+");
    var link = document.createElement("link");
    link.rel = "stylesheet";
    // Not every family has these weights; Google refuses the request then.
    link.onerror = function () {
      link.onerror = null;
      link.href = query + "&display=swap";
    };
    link.href = query + ":wght@400;500;600;700&display=swap";
    (document.head || root).appendChild(link);
  }
  function write(control, value) {
    if (control.slice(0, 2) === "--") {
      if (value === null) root.style.removeProperty(control);
      else {
        root.style.setProperty(control, value);
        if (/font|family|typeface/i.test(control)) loadFont(value);
      }
    } else if (control[0] === "@") {
      if (value === null) root.removeAttribute("data-kim-" + control.slice(1));
      else root.setAttribute("data-kim-" + control.slice(1), value);
    } else if (value !== null) {
      slots(control).forEach(function (slot) {
        slot.textContent = value;
      });
    }
  }
  function apply(values) {
    Object.keys(current).forEach(function (control) {
      if (!(control in values)) write(control, control in originals ? originals[control] : null);
    });
    var next = {};
    Object.keys(values).forEach(function (control) {
      var value = values[control];
      if (!CONTROL.test(control) || typeof value !== "string") return;
      if (!(control in originals)) {
        var original = read(control);
        if (original !== undefined) originals[control] = original;
      }
      write(control, value);
      next[control] = value;
    });
    current = next;
  }
  apply(initial.values || {});
  // Text slots the server couldn't fill exist once the document has parsed.
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", function () {
      apply(current);
    });
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (event.source !== window.parent || !data || data.type !== "kim-set") return;
    if (data.values && typeof data.values === "object") apply(data.values);
  });
})`;

/**
 * Comments and keys inside a served artifact: a function source, run as
 * `(source)(window)`. Asked `{ type: "kim-pick", req, x, y }` by the page
 * framing it, it finds the element at that point of the viewport (its
 * `data-name`, else a short description and a selector that finds it
 * again), outlines it for a moment and answers `kim-picked`. Sent
 * `{ type: "kim-pins", pins }`, it draws each pin on its element, so pins
 * follow the element as the page scrolls or reflows. Esc goes up to the
 * framing page as `kim-key`, so it backs out even when the frame has
 * focus. Its marks live in one layer over the page and change nothing in
 * it. Pins are drawn in their state's colour, and closed ones not at all.
 *
 * Run as `(source)(window, { live: true })` in a running app (`kim review
 * start` adds it to every page), it also says which route the element is
 * on and, in a React dev build, which components it is in and where it is
 * written; it asks the proxy for a screenshot of the moment, by an id it
 * sends with the pick; and it draws only the pins placed on the route it
 * is showing. There `{ type: "kim-hover", x, y }` outlines the element
 * under that point (no point clears it), and `{ type: "kim-focus", n }`
 * scrolls to pin n's element. `colours` and `inks` in the options give
 * each pin state its own.
 */
export const COMMENTS_SOURCE = `(function (window, options) {
  var document = window.document;
  var live = Boolean(options && options.live);
  var PINK = "#f2357b";
  var STATE_COLOURS = (options && options.colours) || { open: PINK, seen: "#c27c00", fixed: "#1f8a4c" };
  var INKS = (options && options.inks) || {};
  var MARK = STATE_COLOURS.open || PINK;
  var hovered = null;
  var BLOCK = "button, a, input, select, textarea, label, summary, h1, h2, h3, h4, h5, h6, p, li, td, th, img, svg, figure, figcaption, blockquote";
  var TEXTUAL = /^(button|a|label|summary|h[1-6]|p|li|td|th|figcaption|blockquote)$/;
  var layer = null;
  var pins = [];
  function squash(text) {
    return String(text || "").replace(/\\s+/g, " ").trim();
  }
  function clip(text, max) {
    return text.length > max ? text.slice(0, max - 1) + "\\u2026" : text;
  }
  function quoteAttribute(value) {
    return '"' + String(value).replace(/["\\\\]/g, "\\\\$&") + '"';
  }
  // What a person would call the element: its label or text, else its id or class.
  function describe(el) {
    var tag = el.tagName.toLowerCase();
    var label = el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("placeholder") || el.getAttribute("title");
    if (!label && el.labels && el.labels.length) label = el.labels[0].textContent;
    if (!label && TEXTUAL.test(tag)) label = el.textContent;
    label = squash(label);
    if (label) return tag + ' "' + clip(label, 40) + '"';
    if (el.id) return tag + "#" + el.id;
    var name = typeof el.className === "string" ? el.className.trim().split(/\\s+/)[0] : "";
    return name ? tag + "." + name : tag;
  }
  // A path from the nearest unique id, or from the body.
  function selectorFor(el) {
    var parts = [];
    for (var node = el; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      if (node.id && /^[A-Za-z][\\w-]*$/.test(node.id) && document.querySelectorAll("#" + node.id).length === 1) {
        parts.unshift("#" + node.id);
        return parts.join(" > ");
      }
      var index = 1;
      for (var sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling)
        if (sibling.tagName === node.tagName) index++;
      parts.unshift(node.tagName.toLowerCase() + ":nth-of-type(" + index + ")");
    }
    return parts.length ? "body > " + parts.join(" > ") : "body";
  }
  function elementAt(x, y) {
    var el = document.elementFromPoint ? document.elementFromPoint(x, y) : null;
    if (!el || el === document.documentElement || el === document.body) return { el: document.body, element: "page", selector: "body" };
    var named = el.closest("[data-name]");
    if (named) return { el: named, element: named.getAttribute("data-name"), selector: null };
    var block = el.closest(BLOCK) || el;
    return { el: block, element: describe(block), selector: selectorFor(block) };
  }
  function find(pin) {
    try {
      return pin.selector ? document.querySelector(pin.selector) : document.querySelector("[data-name=" + quoteAttribute(pin.element) + "]");
    } catch (error) {
      return null;
    }
  }
  function overlay() {
    if (!layer || !layer.isConnected) {
      layer = document.createElement("div");
      layer.setAttribute("aria-hidden", "true");
      layer.setAttribute("data-kim-layer", "");
      layer.style.cssText = "position:absolute;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none";
      document.documentElement.appendChild(layer);
    }
    return layer;
  }
  function route() {
    return window.location.pathname + window.location.search + window.location.hash;
  }
  // Where a path or URL from this app is, without the origin or a cache-busting query.
  function shorten(file) {
    try {
      var url = new URL(file, window.location.href);
      if (url.origin === window.location.origin || /^(localhost|127\\.0\\.0\\.1|\\[::1\\])$/.test(url.hostname)) file = url.pathname;
      else file = url.href;
    } catch (error) {}
    return String(file).replace(/[?#].*$/, "").replace(/^\\/@fs\\//, "/");
  }
  // React 18 and older record where each element was written; React 19
  // keeps the stack that made it, at a line of the compiled module, which
  // the proxy maps back to the source (so it says so: compiled).
  function sourceOf(fiber) {
    var written = fiber._debugSource;
    if (written && written.fileName)
      return { at: shorten(written.fileName) + ":" + written.lineNumber + (written.columnNumber ? ":" + written.columnNumber : ""), compiled: false };
    var stack = fiber._debugStack && fiber._debugStack.stack;
    if (typeof stack !== "string") return null;
    var lines = stack.split("\\n");
    for (var i = 0; i < lines.length; i++) {
      var frame = /((?:https?|file):\\/\\/[^\\s()]+?):(\\d+):(\\d+)\\)?\\s*$/.exec(lines[i]);
      if (!frame || /node_modules|\\/\\.vite\\/deps\\/|react-dom|react_jsx|jsx-dev-runtime|jsx-runtime|\\/_next\\/static\\/chunks\\//.test(frame[1])) continue;
      return { at: shorten(frame[1]) + ":" + frame[2] + ":" + frame[3], compiled: true };
    }
    return null;
  }
  function nameOf(type) {
    if (!type || typeof type === "string") return null;
    var name = type.displayName || type.name || (type.render && (type.render.displayName || type.render.name)) || (type.type && (type.type.displayName || type.type.name));
    return name && !/^(Fragment|Suspense|StrictMode|Profiler|Provider|Consumer|Context)$/.test(name) ? name : null;
  }
  function reactOf(el) {
    for (var node = el; node; node = node.parentElement) {
      var keys = Object.keys(node);
      for (var i = 0; i < keys.length; i++) {
        if (keys[i].indexOf("__reactFiber$") !== 0 && keys[i].indexOf("__reactInternalInstance$") !== 0) continue;
        var names = [];
        var source = null;
        for (var fiber = node[keys[i]]; fiber && (names.length < 3 || !source); fiber = fiber["return"]) {
          if (!source) source = sourceOf(fiber);
          var name = nameOf(fiber.type);
          if (name && names.length < 3 && names.indexOf(name) < 0) names.push(name);
        }
        return { component: names.length ? names.join(" < ") : null, source: source ? source.at : null, compiled: Boolean(source && source.compiled) };
      }
    }
    return { component: null, source: null, compiled: false };
  }
  function shotId() {
    var bytes = new Uint8Array(24);
    window.crypto.getRandomValues(bytes);
    var id = "";
    for (var i = 0; i < bytes.length; i++) id += (bytes[i] % 36).toString(36);
    return id;
  }
  // The proxy renders the page as it is now, signed in with this frame's cookies, and keeps the PNG for the agent.
  function askForShot(id, data, compiledSource) {
    try {
      window.fetch("/__kim/shot", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-kim-shot": "1" },
        body: JSON.stringify({
          id: id,
          route: route(),
          width: document.documentElement.clientWidth || window.innerWidth,
          height: window.innerHeight,
          scrollX: window.scrollX,
          scrollY: window.scrollY,
          x: data.x,
          y: data.y,
          source: compiledSource
        })
      })["catch"](function () {});
    } catch (error) {}
  }
  function draw() {
    var host = overlay();
    host.replaceChildren();
    pins.forEach(function (pin) {
      if (pin.state === "closed") return;
      if (live && pin.route && pin.route !== route()) return;
      var el = find(pin);
      var x = pin.x;
      var y = pin.y;
      if (el) {
        var r = el.getBoundingClientRect();
        x = r.left + window.scrollX + pin.fx * r.width;
        y = r.top + window.scrollY + pin.fy * r.height;
      }
      var mark = document.createElement("span");
      mark.textContent = String(pin.n);
      mark.style.cssText = "position:absolute;left:" + x + "px;top:" + y + "px;transform:translateY(-100%);display:grid;place-items:center;width:26px;height:26px;border-radius:50% 50% 50% 0;background:" + (STATE_COLOURS[pin.state] || MARK) + ";color:" + (INKS[pin.state] || "#fff") + ";font:700 12px/1 system-ui,sans-serif;box-shadow:0 0 0 2px #fff,0 6px 14px -4px rgb(14 15 17 / .4)";
      host.appendChild(mark);
    });
  }
  function flash(rect) {
    var box = document.createElement("div");
    box.style.cssText = "position:absolute;left:" + (rect.left + window.scrollX - 4) + "px;top:" + (rect.top + window.scrollY - 4) + "px;width:" + (rect.width + 8) + "px;height:" + (rect.height + 8) + "px;border:3px solid " + MARK + ";border-radius:6px;box-sizing:border-box";
    overlay().appendChild(box);
    setTimeout(function () {
      box.remove();
    }, 900);
  }
  // The element a comment would land on, outlined while the pointer is over it.
  function hover(data) {
    if (hovered) hovered.remove();
    hovered = null;
    if (typeof data.x !== "number" || typeof data.y !== "number") return;
    var found = elementAt(data.x, data.y);
    if (found.el === document.body) return;
    var r = found.el.getBoundingClientRect();
    hovered = document.createElement("div");
    hovered.style.cssText = "position:absolute;left:" + (r.left + window.scrollX - 2) + "px;top:" + (r.top + window.scrollY - 2) + "px;width:" + (r.width + 4) + "px;height:" + (r.height + 4) + "px;border:2px solid " + MARK + ";border-radius:5px;box-sizing:border-box";
    overlay().appendChild(hovered);
  }
  function focus(n) {
    var pin = null;
    pins.forEach(function (item) {
      if (item.n === n) pin = item;
    });
    var el = pin && find(pin);
    if (!el) return;
    if (el.scrollIntoView) el.scrollIntoView({ block: "center" });
    flash(el.getBoundingClientRect());
  }
  function pick(data) {
    var found = elementAt(data.x, data.y);
    var r = found.el.getBoundingClientRect();
    if (found.el !== document.body) flash(r);
    var within = function (value) {
      return Math.min(1, Math.max(0, value));
    };
    var picked = {
      type: "kim-picked",
      req: data.req,
      element: found.element,
      selector: found.selector,
      fx: r.width ? within((data.x - r.left) / r.width) : 0,
      fy: r.height ? within((data.y - r.top) / r.height) : 0,
      x: data.x + window.scrollX,
      y: data.y + window.scrollY,
      width: document.documentElement.clientWidth || window.innerWidth
    };
    if (live) {
      var react = reactOf(found.el);
      picked.route = route();
      picked.component = react.component;
      picked.source = react.source;
      picked.shot = shotId();
      askForShot(picked.shot, data, react.compiled ? react.source : null);
    }
    window.parent.postMessage(picked, "*");
  }
  var queued = false;
  function redraw() {
    if (queued || !pins.length) return;
    queued = true;
    (window.requestAnimationFrame || setTimeout)(function () {
      queued = false;
      draw();
    });
  }
  window.addEventListener("scroll", redraw, { passive: true });
  window.addEventListener("resize", redraw);
  window.addEventListener("load", redraw);
  // A running app changes route without reloading: draw that route's pins.
  if (live) {
    var shown = window.location.href;
    setInterval(function () {
      if (window.location.href === shown) return;
      shown = window.location.href;
      if (pins.length) draw();
    }, 400);
  }
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (event.source !== window.parent || !data) return;
    if (data.type === "kim-pick") pick(data);
    if (data.type === "kim-pins" && Array.isArray(data.pins)) {
      pins = data.pins;
      draw();
    }
    if (live && data.type === "kim-hover") hover(data);
    if (live && data.type === "kim-focus") focus(data.n);
  });
  window.addEventListener("keydown", function (event) {
    if (event.key === "Escape") window.parent.postMessage({ type: "kim-key", key: "Escape" }, "*");
  }, true);
})`;

/**
 * Copy picture inside a served page: a function source, run as
 * `(source)(window)`. Asked `{ type: "kim-shot", req }` by the page framing
 * it, it loads the capture script (src/design/shot.ts, built beside the
 * design viewer and readable from a sandboxed frame) and answers
 * `kim-shot-done` with the page as a PNG, or with what went wrong.
 */
export const SHOT_SOURCE = `(function (window) {
  var loading;
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (event.source !== window.parent || !data || data.type !== "kim-shot") return;
    function done(answer) {
      answer.type = "kim-shot-done";
      answer.req = data.req;
      window.parent.postMessage(answer, "*");
    }
    // The address is a variable so the CLI's packer, which reads the
    // addresses of dynamic imports as dependencies, doesn't take this one.
    var address = "/design-viewer/shot.js";
    loading = loading || import(address);
    loading
      .then(function (shot) { return shot.shoot(window, data.req); })
      .then(function (blob) { done({ blob: blob }); })
      .catch(function (error) { done({ error: String((error && error.message) || error) }); });
  });
})`;

/** `script` in the head, but after a doctype: anything before one means quirks mode. */
export function intoHead(content: string, script: string): string {
  const anchor =
    /<head\b[^>]*>/i.exec(content) ??
    /<html\b[^>]*>/i.exec(content) ??
    /^\s*<!doctype[^>]*>/i.exec(content);
  const at = anchor ? anchor.index + anchor[0].length : 0;
  return content.slice(0, at) + script + content.slice(at);
}

/** A library's page as served: the stored file, able to answer Copy picture. */
export const withShot = (html: string) =>
  intoHead(html, `<script>${SHOT_SOURCE}(window);</script>`);

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const unescapeHtml = (text: string) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, "&");

/**
 * An html artifact as served: saved answers' values written in, so a
 * reload, the agent's view and later questions show what was decided, the
 * applier script that follows live previews, and the comments script. Text slots holding only
 * text are filled here; the script sets variables and attributes from
 * the head, before anything paints.
 */
/**
 * For a page framed from memory (`srcdoc`), which has no URL of its own: no
 * referrer on what it loads, since the frame would otherwise send the
 * interview's page URL.
 */
const INLINE_SETUP = `<meta name="referrer" content="no-referrer">`;

export function renderArtifact(
  html: string,
  values: ControlValues,
  options: { inline?: boolean } = {},
): string {
  const originals: ControlValues = {};
  let content = html;
  for (const [control, value] of Object.entries(values)) {
    if (controlKind(control) !== "text") continue;
    const name = control.slice(1).replace(/[-]/g, "\\-");
    const slot = new RegExp(
      `(<([a-zA-Z][\\w-]*)\\b[^>]*\\bdata-kim-text\\s*=\\s*(["']?)${name}\\3(?![\\w-])[^>]*>)([^<]*)(</\\2\\s*>)`,
      "g",
    );
    content = content.replace(
      slot,
      (_match, open: string, _tag, _quote, text: string, close: string) => {
        originals[control] ??= unescapeHtml(text);
        return `${open}${escapeHtml(value)}${close}`;
      },
    );
  }
  const state = JSON.stringify({ values, originals }).replace(/</g, "\\u003c");
  const script = `${options.inline ? INLINE_SETUP : ""}<script>${APPLIER_SOURCE}(window, ${state});${COMMENTS_SOURCE}(window);${SHOT_SOURCE}(window);</script>`;
  return intoHead(content, script);
}
