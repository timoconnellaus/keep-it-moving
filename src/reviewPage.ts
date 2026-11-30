/**
 * The review's page, served by `kim review start` at /__kim/review on the
 * app's own local origin: the running app in a frame, at a desktop, tablet
 * or phone width, with the comments pinned to it beside it. It is one
 * self-contained document (no build step, nothing fetched from elsewhere),
 * and talks to the review through /__kim/api/.
 *
 * Pin colours here match the ones `PIN_COLOURS` gives the picker.
 */
export const PIN_COLOURS = {
  colours: {
    open: "#1f6bff",
    seen: "#f2357b",
    fixed: "#ffd23f",
    closed: "#2fbf71",
  },
  inks: { fixed: "#0e0f11" },
};

export const REVIEW_PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Review</title>
<style>
  :root {
    color-scheme: light;
    --ground: #e8eaed; --panel: #f6f6f7; --card: #ffffff; --ink: #0e0f11;
    --muted: #676c74; --faint: #9aa0a9; --line: #e4e6ea; --line-strong: #d3d7dd;
    --blue: #1f6bff; --blue-soft: #e8f0ff; --yellow: #ffd23f; --yellow-soft: #fff3c4;
    --pink: #f2357b; --pink-soft: #fde6ee; --green: #2fbf71; --green-soft: #e3f7ec;
    --canvas: #eef0f3; --danger: #b42318;
    --display: "Outfit", "Avenir Next", ui-sans-serif, system-ui, sans-serif;
    --body: "Figtree", ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0; display: flex; flex-direction: column; min-width: 320px;
    font-family: var(--body); font-size: 13px; line-height: 1.45;
    color: var(--ink); background: var(--card); -webkit-font-smoothing: antialiased;
  }
  button, input, textarea { font: inherit; color: inherit; }
  button { cursor: pointer; }
  button:disabled { cursor: not-allowed; opacity: 0.5; }
  :focus-visible { outline: 3px solid var(--blue); outline-offset: 2px; border-radius: 8px; }

  .top { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 14px; border-bottom: 1px solid var(--line); }
  .brand { display: flex; align-items: center; gap: 8px; font-family: var(--display); font-weight: 600; font-size: 15px; letter-spacing: -0.015em; }
  .mark { width: 22px; height: 22px; border-radius: 6px; background: var(--ink); color: #fff; display: grid; place-items: center; font-size: 12px; }
  .kind { font-family: var(--body); font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 99px; background: var(--blue-soft); color: var(--blue); letter-spacing: 0; }
  .from { color: var(--muted); font-size: 12px; }
  .from a { color: var(--ink); text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 3px; }
  .spacer { flex: 1; }
  .status { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); }
  .status code { font-family: var(--mono); font-size: 11px; color: var(--ink); max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-block; vertical-align: bottom; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--green); flex: none; }
  .dot.off { background: var(--faint); }
  .dot.bad { background: var(--danger); }
  .dot.busy { background: var(--pink); animation: pulse 1.6s ease-in-out infinite; }
  @keyframes pulse { 50% { opacity: 0.35; } }
  @media (prefers-reduced-motion: reduce) { .dot.busy { animation: none; } }
  .btn { border: 1px solid var(--line-strong); background: var(--card); border-radius: 8px; padding: 6px 12px; font-weight: 600; font-size: 12px; }
  .btn.primary { background: var(--blue); border-color: var(--blue); color: #fff; }

  .tools { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 14px; border-bottom: 1px solid var(--line); background: var(--panel); }
  .nav { display: flex; gap: 2px; }
  .nav button, .nav a { border: 0; background: none; width: 26px; height: 26px; border-radius: 6px; color: var(--muted); font-size: 14px; display: grid; place-items: center; text-decoration: none; }
  .nav button:hover, .nav a:hover { background: var(--line); }
  .route { flex: 1; min-width: 140px; max-width: 380px; background: var(--card); border: 1px solid var(--line-strong); border-radius: 8px; padding: 5px 10px; font-family: var(--mono); font-size: 12px; }
  .seg { display: flex; background: var(--ground); border-radius: 8px; padding: 2px; }
  .seg button { border: 0; background: none; padding: 4px 10px; border-radius: 6px; font-size: 12px; font-weight: 500; color: var(--muted); }
  .seg button[aria-pressed="true"] { background: var(--card); color: var(--ink); box-shadow: 0 1px 2px rgb(14 15 17 / 0.12); }
  .size { font-family: var(--mono); font-size: 11px; color: var(--faint); }
  .comment-toggle { border: 1px solid var(--line-strong); background: var(--card); border-radius: 8px; padding: 5px 11px; font-size: 12px; font-weight: 600; }
  .comment-toggle[aria-pressed="true"] { border-color: var(--blue); background: var(--blue); color: #fff; }
  .comment-toggle kbd { font-family: var(--mono); font-size: 10px; opacity: 0.7; margin-left: 4px; }

  .main { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 340px; }
  .stage { background: var(--canvas); display: grid; place-items: center; padding: 16px; overflow: hidden; min-width: 0; min-height: 0; }
  .fit { position: relative; }
  .frame { position: absolute; top: 0; left: 0; transform-origin: top left; border: 0; background: #fff; border-radius: 10px; box-shadow: 0 0 0 1px var(--line-strong), 0 18px 44px -18px rgb(14 15 17 / 0.28); }
  .catch { position: absolute; inset: 0; cursor: crosshair; border-radius: 10px; display: none; }
  .commenting .catch { display: block; }
  .commenting .fit { outline: 3px solid var(--blue); outline-offset: 3px; border-radius: 12px; }

  .side { border-left: 1px solid var(--line); display: flex; flex-direction: column; min-height: 0; background: var(--card); }
  .side-head { padding: 12px 14px 0; }
  .side-head h2 { font-family: var(--display); font-size: 15px; font-weight: 600; margin: 0 0 8px; letter-spacing: -0.015em; }
  .tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--line); }
  .tabs button { border: 0; background: none; padding: 6px 8px; font-size: 12px; font-weight: 500; color: var(--muted); border-bottom: 2px solid transparent; margin-bottom: -1px; }
  .tabs button[aria-pressed="true"] { color: var(--ink); border-bottom-color: var(--ink); }
  .tabs span { color: var(--faint); }
  .list { flex: 1; overflow: auto; padding: 4px 10px 10px; min-height: 0; }
  .empty { color: var(--muted); padding: 18px 6px; font-size: 13px; }
  .group { font-size: 11px; font-weight: 600; color: var(--muted); margin: 12px 4px 6px; display: flex; justify-content: space-between; gap: 8px; }
  .group code { font-family: var(--mono); font-weight: 500; color: var(--ink); overflow-wrap: anywhere; }
  .group button { border: 0; background: none; padding: 0; color: var(--blue); font-weight: 500; font-size: 11px; white-space: nowrap; }
  .card { border: 1px solid var(--line); border-radius: 10px; padding: 10px; margin-bottom: 8px; background: var(--card); }
  .card.pin-card { cursor: pointer; }
  .card.hot { border-color: var(--blue); box-shadow: 0 0 0 3px var(--blue-soft); }
  .card[data-state="closed"] { background: var(--panel); }
  .card[data-state="closed"] .said { color: var(--muted); }
  .card-top { display: flex; align-items: center; gap: 7px; }
  .num { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; font-size: 11px; font-weight: 700; background: var(--blue); color: #fff; flex: none; }
  .card[data-state="seen"] .num { background: var(--pink); }
  .card[data-state="fixed"] .num { background: var(--yellow); color: var(--ink); }
  .card[data-state="closed"] .num { background: var(--green); }
  .el { font-weight: 600; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0; }
  .badge { font-size: 10.5px; font-weight: 600; padding: 2px 7px; border-radius: 99px; white-space: nowrap; background: var(--blue-soft); color: var(--blue); }
  .card[data-state="seen"] .badge { background: var(--pink-soft); color: #c01f5c; }
  .card[data-state="fixed"] .badge { background: var(--yellow-soft); color: #7a5b00; }
  .card[data-state="closed"] .badge { background: var(--green-soft); color: #1a7a47; }
  .said { margin: 7px 0 6px; font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .src { font-family: var(--mono); font-size: 10.5px; color: var(--muted); overflow-wrap: anywhere; }
  .reply { margin-top: 8px; padding: 7px 9px; border-left: 3px solid var(--line-strong); background: var(--panel); border-radius: 0 7px 7px 0; font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .reply.agent { border-left-color: var(--pink); }
  .reply b { font-size: 11px; color: var(--muted); font-weight: 600; display: block; }
  .acts { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
  .acts button { border: 1px solid var(--line-strong); background: var(--card); border-radius: 7px; padding: 4px 10px; font-size: 12px; font-weight: 600; }
  .acts .ok { background: var(--ink); border-color: var(--ink); color: #fff; }
  .field { width: 100%; border: 1px solid var(--line-strong); border-radius: 8px; padding: 7px 9px; font-size: 12.5px; background: var(--card); resize: vertical; margin-top: 8px; display: block; }
  .draft { border-color: var(--blue); box-shadow: 0 0 0 3px var(--blue-soft); }
  .hint { font-size: 11px; color: var(--muted); margin-top: 6px; }
  .talk { border-top: 1px solid var(--line); padding: 10px; max-height: 40%; display: flex; flex-direction: column; min-height: 0; }
  .talk-log { overflow: auto; min-height: 0; }
  .talk-log .reply:first-child { margin-top: 0; }
  .talk .field { margin-top: 8px; resize: none; }
  .toast { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); background: var(--ink); color: #fff; padding: 8px 14px; border-radius: 9px; font-size: 12.5px; max-width: 80vw; z-index: 5; }
  .banner { padding: 8px 14px; background: var(--green-soft); color: #1a7a47; font-weight: 600; font-size: 12.5px; border-bottom: 1px solid var(--line); }
  .banner.bad { background: #fdecea; color: var(--danger); }
  [hidden] { display: none !important; }

  @media (max-width: 820px) {
    body { height: auto; }
    .main { grid-template-columns: 1fr; }
    .stage { height: 70vh; }
    .side { border-left: 0; border-top: 1px solid var(--line); }
    .list { max-height: 60vh; }
  }
</style>
</head>
<body>
<header class="top">
  <div class="brand"><span class="mark" aria-hidden="true">K</span><span id="title">Review</span> <span class="kind">Review</span></div>
  <span class="from" id="from" hidden>from the interview <a id="from-link" target="_blank" rel="noreferrer"></a></span>
  <span class="spacer"></span>
  <span class="status" id="server"></span>
  <span class="status" id="agent"></span>
  <button class="btn primary" type="button" id="finish">Finish review</button>
</header>
<div class="banner" id="banner" hidden></div>
<div class="tools">
  <div class="nav">
    <button type="button" id="back" title="Back" aria-label="Back">&larr;</button>
    <button type="button" id="forward" title="Forward" aria-label="Forward">&rarr;</button>
    <button type="button" id="reload" title="Reload" aria-label="Reload">&#8635;</button>
  </div>
  <input class="route" id="route" aria-label="The app's page" spellcheck="false" autocomplete="off" list="routes">
  <datalist id="routes"></datalist>
  <div class="nav"><a id="open" target="_blank" rel="noreferrer" title="Open this page in its own tab" aria-label="Open this page in its own tab">&#8599;</a></div>
  <div class="seg" id="widths" role="group" aria-label="Width">
    <button type="button" data-device="desktop" aria-pressed="true">Desktop</button>
    <button type="button" data-device="tablet" aria-pressed="false">Tablet</button>
    <button type="button" data-device="phone" aria-pressed="false">Phone</button>
  </div>
  <span class="size" id="size"></span>
  <span class="spacer"></span>
  <button class="comment-toggle" type="button" id="comment" aria-pressed="false">Comment <kbd>C</kbd></button>
</div>
<div class="main" id="main">
  <div class="stage" id="stage">
    <div class="fit" id="fit">
      <iframe class="frame" id="frame" title="The app being reviewed"></iframe>
      <div class="catch" id="catch" title="Click what you want to comment on"></div>
    </div>
  </div>
  <aside class="side">
    <div class="side-head">
      <h2>Pins</h2>
      <div class="tabs" id="tabs">
        <button type="button" data-filter="all" aria-pressed="true">All <span></span></button>
        <button type="button" data-filter="open" aria-pressed="false">Open <span></span></button>
        <button type="button" data-filter="fixed" aria-pressed="false">To check <span></span></button>
        <button type="button" data-filter="closed" aria-pressed="false">Done <span></span></button>
      </div>
    </div>
    <div class="list" id="list"></div>
    <div class="talk">
      <div class="talk-log" id="talk"></div>
      <textarea class="field" id="say" rows="1" data-key="say" placeholder="Message the agent about the whole review…"></textarea>
      <div class="hint">To comment on one thing, turn on Comment and click it in the app.</div>
    </div>
  </aside>
</div>
<div class="toast" id="toast" hidden role="status"></div>

<script>
(function () {
  "use strict";
  var API = "/__kim/api/";
  var DEVICES = { desktop: null, tablet: { w: 834, h: 1112 }, phone: { w: 390, h: 844 } };
  var LABELS = { open: "Open", seen: " is on it", fixed: "Fixed, check it", closed: "Done" };
  var byId = function (id) { return document.getElementById(id); };
  var frame = byId("frame"), stage = byId("stage"), fit = byId("fit"), catcher = byId("catch");
  var state = null;
  var ui = { device: "desktop", filter: "all", selected: null, commenting: false, draft: null, draftText: "", replies: {}, route: null, scale: 1, lost: false };
  var pending = {};

  // Builds an element: h("div", { class: "x", onclick: fn }, child, "text").
  function h(tag, attrs) {
    var el = document.createElement(tag);
    for (var name in attrs || {}) {
      var value = attrs[name];
      if (value === null || value === undefined || value === false) continue;
      if (name.slice(0, 2) === "on") el.addEventListener(name.slice(2), value);
      else if (name === "value") el.value = value;
      else el.setAttribute(name, value === true ? "" : value);
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined || child === false) continue;
      el.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
    return el;
  }

  var toastTimer;
  function toast(text) {
    var el = byId("toast");
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 5000);
  }

  function send(path, body) {
    return fetch(API + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-kim": "1" },
      body: JSON.stringify(body || {})
    }).then(function (response) {
      return response.json().then(function (value) {
        if (!response.ok) throw new Error(value.error || "That didn't work.");
        state = value;
        render();
        return value;
      });
    }).catch(function (error) {
      toast(error.message || "kim isn't answering.");
      throw error;
    });
  }

  // The app's frame
  function app() {
    try { return frame.contentWindow; } catch (error) { return null; }
  }
  function tell(message) {
    var win = app();
    if (win) win.postMessage(message, window.location.origin);
  }
  function currentRoute() {
    try {
      var at = frame.contentWindow.location;
      if (at.origin !== window.location.origin) return null;
      return at.pathname + at.search + at.hash;
    } catch (error) {
      return null;
    }
  }
  function go(route) {
    route = String(route || "/").trim();
    if (route.charAt(0) !== "/") route = "/" + route;
    if (route.indexOf("/__kim/") === 0) route = "/";
    if (currentRoute() === null) frame.src = route;
    else frame.contentWindow.location.href = route;
  }
  function refit() {
    var availW = Math.max(100, stage.clientWidth - 32), availH = Math.max(100, stage.clientHeight - 32);
    var device = DEVICES[ui.device];
    var w, hgt, s;
    if (device) {
      w = device.w; hgt = device.h;
      s = Math.min(1, availW / w, availH / hgt);
    } else {
      // A desktop fills the room it has, never narrower than a laptop.
      w = Math.max(1280, availW);
      s = availW / w;
      hgt = Math.round(availH / s);
    }
    ui.scale = s;
    frame.style.width = w + "px";
    frame.style.height = hgt + "px";
    frame.style.transform = "scale(" + s + ")";
    fit.style.width = Math.round(w * s) + "px";
    fit.style.height = Math.round(hgt * s) + "px";
    byId("size").textContent = Math.round(w) + " × " + hgt + (s < 0.995 ? " at " + Math.round(s * 100) + "%" : "");
  }
  function drawPins() {
    if (!state) return;
    var pins = state.pins.slice();
    if (ui.draft) pins.push({ n: nextNumber(), state: "open", element: ui.draft.element, selector: ui.draft.selector, fx: ui.draft.fx, fy: ui.draft.fy, x: ui.draft.x, y: ui.draft.y, width: ui.draft.width, route: ui.draft.route });
    tell({ type: "kim-pins", pins: pins });
  }
  function nextNumber() {
    return state.pins.reduce(function (most, pin) { return Math.max(most, pin.n); }, 0) + 1;
  }

  // Commenting: clicks on the app are caught, and the picker inside it says what's there.
  function setCommenting(on) {
    ui.commenting = Boolean(on) && state && state.status === "active";
    byId("main").classList.toggle("commenting", ui.commenting);
    byId("comment").setAttribute("aria-pressed", String(ui.commenting));
    if (!ui.commenting) tell({ type: "kim-hover" });
  }
  function point(event) {
    var box = catcher.getBoundingClientRect();
    return { x: (event.clientX - box.left) / ui.scale, y: (event.clientY - box.top) / ui.scale };
  }
  var hoverQueued = false, hoverAt = null;
  catcher.addEventListener("mousemove", function (event) {
    hoverAt = point(event);
    if (hoverQueued) return;
    hoverQueued = true;
    requestAnimationFrame(function () {
      hoverQueued = false;
      if (ui.commenting && hoverAt) tell({ type: "kim-hover", x: hoverAt.x, y: hoverAt.y });
    });
  });
  catcher.addEventListener("mouseleave", function () {
    hoverAt = null;
    tell({ type: "kim-hover" });
  });
  catcher.addEventListener("wheel", function (event) {
    var win = app();
    if (win) win.scrollBy(event.deltaX / ui.scale, event.deltaY / ui.scale);
  }, { passive: true });
  catcher.addEventListener("click", function (event) {
    var at = point(event);
    var req = String(Date.now()) + Math.random().toString(36).slice(2);
    pending[req] = true;
    tell({ type: "kim-hover" });
    tell({ type: "kim-pick", req: req, x: at.x, y: at.y });
  });
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (event.origin !== window.location.origin || event.source !== app() || !data) return;
    if (data.type === "kim-key" && data.key === "Escape") escape();
    if (data.type !== "kim-picked" || !pending[data.req]) return;
    delete pending[data.req];
    ui.draft = {
      element: String(data.element || "page").slice(0, 300),
      selector: typeof data.selector === "string" ? data.selector.slice(0, 1000) : null,
      fx: Number(data.fx) || 0, fy: Number(data.fy) || 0,
      x: Number(data.x) || 0, y: Number(data.y) || 0,
      width: Number(data.width) || 1280,
      route: typeof data.route === "string" ? data.route : (currentRoute() || "/"),
      component: typeof data.component === "string" ? data.component.slice(0, 300) : null,
      source: typeof data.source === "string" ? data.source.slice(0, 1000) : null,
      shot: typeof data.shot === "string" ? data.shot : null
    };
    ui.draftText = "";
    ui.selected = null;
    setCommenting(false);
    render();
    var box = document.querySelector('[data-key="draft"]');
    if (box) box.focus();
  });
  function sendDraft() {
    var text = ui.draftText.trim();
    if (!ui.draft || !text) return;
    var draft = ui.draft;
    var body = { comment: text };
    for (var key in draft) if (draft[key] !== null) body[key] = draft[key];
    ui.draft = null;
    ui.draftText = "";
    send("pins", body).then(function () {
      ui.selected = state.pins[state.pins.length - 1].n;
      render();
    }, function () {
      ui.draft = draft;
      ui.draftText = text;
      render();
    });
  }
  function escape() {
    if (ui.draft) { ui.draft = null; ui.draftText = ""; render(); }
    else if (ui.commenting) setCommenting(false);
  }

  // The pin list
  function matches(pinState) {
    return ui.filter === "all" || pinState === ui.filter || (ui.filter === "open" && pinState === "seen");
  }
  function select(pin) {
    ui.selected = pin.n;
    if (pin.route !== ui.route) {
      go(pin.route);
      setTimeout(function () { tell({ type: "kim-focus", n: pin.n }); }, 900);
    } else tell({ type: "kim-focus", n: pin.n });
    render();
  }
  function agentName() {
    return (state && state.app.agent) || "The agent";
  }
  function threadOf(n) {
    return state.messages.filter(function (message) { return message.pin === n; });
  }
  function bubble(message) {
    return h("div", { class: "reply " + message.author }, h("b", null, message.author === "agent" ? agentName() : "You"), message.text);
  }
  function card(pin) {
    var active = state.status === "active";
    var hot = ui.selected === pin.n;
    var where = [pin.component, pin.source].filter(Boolean).join(" · ");
    var acts = h("div", { class: "acts" },
      active && pin.state !== "closed" && h("button", { type: "button", class: "ok", title: "It's right now: close the pin", onclick: function (event) { event.stopPropagation(); send("pins/" + pin.n + "/state", { state: "closed" }); } }, "✓ Close"),
      active && (pin.state === "fixed" || pin.state === "closed") && h("button", { type: "button", title: "It still isn't right: send it back", onclick: function (event) { event.stopPropagation(); send("pins/" + pin.n + "/state", { state: "open" }); } }, "Reopen"));
    var el = h("div", { class: "card pin-card" + (hot ? " hot" : ""), "data-state": pin.state, onclick: function () { if (ui.selected !== pin.n) select(pin); } },
      h("div", { class: "card-top" },
        h("span", { class: "num" }, String(pin.n)),
        h("span", { class: "el", title: pin.element }, pin.element),
        h("span", { class: "badge" }, pin.state === "seen" ? agentName() + LABELS.seen : LABELS[pin.state])),
      h("p", { class: "said" }, pin.comment),
      where && h("div", { class: "src" }, where));
    threadOf(pin.n).forEach(function (message) { el.appendChild(bubble(message)); });
    if (acts.childNodes.length) el.appendChild(acts);
    if (hot && active) {
      var key = "reply-" + pin.n;
      el.appendChild(h("textarea", {
        class: "field", rows: "1", "data-key": key,
        placeholder: pin.state === "fixed" || pin.state === "closed" ? "Say what's still wrong (this reopens it)…" : "Add to this pin…",
        value: ui.replies[pin.n] || "",
        onclick: function (event) { event.stopPropagation(); },
        oninput: function (event) { ui.replies[pin.n] = event.target.value; },
        onkeydown: function (event) {
          if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
          event.preventDefault();
          var text = (ui.replies[pin.n] || "").trim();
          if (!text) return;
          delete ui.replies[pin.n];
          send("messages", { text: text, pin: pin.n });
        }
      }));
    }
    return el;
  }
  function draftCard() {
    var draft = ui.draft;
    return h("div", { class: "card draft" },
      h("div", { class: "card-top" },
        h("span", { class: "num" }, String(nextNumber())),
        h("span", { class: "el", title: draft.element }, draft.element),
        h("span", { class: "badge" }, "New")),
      h("textarea", {
        class: "field", rows: "3", "data-key": "draft", placeholder: "What should change here?",
        value: ui.draftText,
        oninput: function (event) { ui.draftText = event.target.value; },
        onkeydown: function (event) {
          if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendDraft(); }
        }
      }),
      h("div", { class: "acts" },
        h("button", { type: "button", class: "ok", onclick: sendDraft }, "Pin it"),
        h("button", { type: "button", onclick: escape }, "Cancel")),
      h("div", { class: "hint" }, "Enter pins it, Shift+Enter adds a line, Esc cancels."));
  }

  function render() {
    if (!state) return;
    var active = state.status === "active";
    // Keep the caret where it was through the redraw.
    var focused = document.activeElement && document.activeElement.getAttribute("data-key");
    var caret = focused ? document.activeElement.selectionStart : null;

    document.title = state.title + " · Review";
    byId("title").textContent = state.title;
    var from = state.app.interview;
    byId("from").hidden = !from;
    if (from) { byId("from-link").textContent = from.title; byId("from-link").href = from.url; }

    var server = byId("server");
    server.replaceChildren();
    if (ui.lost) server.append(h("i", { class: "dot bad" }), "kim stopped serving this review");
    else if (state.app.serverExited) server.append(h("i", { class: "dot bad" }), "The dev server stopped");
    else if (state.app.command) server.append(h("i", { class: "dot" }), h("code", null, state.app.command), " on :" + (new URL(state.app.target).port || "80"));
    else server.append(h("i", { class: "dot" }), h("code", null, new URL(state.app.target).host));

    var working = state.pins.filter(function (pin) { return pin.state === "seen"; });
    var agent = byId("agent");
    agent.replaceChildren();
    if (!state.agent.here) agent.append(h("i", { class: "dot off" }), agentName() + " is away");
    else if (working.length) agent.append(h("i", { class: "dot busy" }), agentName() + " is on pin " + working.map(function (pin) { return pin.n; }).join(", "));
    else agent.append(h("i", { class: "dot" }), agentName() + (state.agent.waiting ? " is waiting for comments" : " is here"));

    var finish = byId("finish");
    finish.hidden = !active;
    var banner = byId("banner");
    banner.hidden = active;
    if (!active) banner.textContent = "This review is finished. " + agentName() + " has been told.";
    byId("comment").disabled = !active;
    byId("say").disabled = !active;
    if (!active && ui.commenting) setCommenting(false);

    var counts = { all: 0, open: 0, fixed: 0, closed: 0 };
    state.pins.forEach(function (pin) {
      counts.all++;
      if (pin.state === "open" || pin.state === "seen") counts.open++;
      else counts[pin.state]++;
    });
    Array.prototype.forEach.call(byId("tabs").children, function (tab) {
      tab.setAttribute("aria-pressed", String(tab.dataset.filter === ui.filter));
      tab.querySelector("span").textContent = String(counts[tab.dataset.filter]);
    });

    var list = byId("list");
    var scroll = list.scrollTop;
    list.replaceChildren();
    if (ui.draft) list.appendChild(draftCard());
    var shown = state.pins.filter(function (pin) { return matches(pin.state); });
    if (!shown.length && !ui.draft)
      list.appendChild(h("div", { class: "empty" }, state.pins.length ? "No pins here." : active ? "No pins yet. Turn on Comment, then click anything in the app to say what should change." : "No pins were placed."));
    var routes = [];
    shown.forEach(function (pin) { if (routes.indexOf(pin.route) < 0) routes.push(pin.route); });
    routes.sort(function (a, b) { return (b === ui.route) - (a === ui.route); });
    routes.forEach(function (route) {
      var here = route === ui.route;
      list.appendChild(h("div", { class: "group" },
        h("span", null, here ? "On this page · " : "", h("code", null, route)),
        !here && h("button", { type: "button", onclick: function () { go(route); } }, "Go there →")));
      shown.filter(function (pin) { return pin.route === route; }).forEach(function (pin) { list.appendChild(card(pin)); });
    });
    list.scrollTop = scroll;

    var talk = byId("talk");
    var general = state.messages.filter(function (message) { return message.pin === null; });
    var atEnd = talk.scrollHeight - talk.scrollTop - talk.clientHeight < 30;
    talk.replaceChildren.apply(talk, general.map(bubble));
    if (atEnd) talk.scrollTop = talk.scrollHeight;

    var known = byId("routes");
    known.replaceChildren.apply(known, state.app.routes.concat(routes).filter(function (route, index, all) { return all.indexOf(route) === index; }).map(function (route) { return h("option", { value: route }); }));

    if (focused) {
      var again = document.querySelector('[data-key="' + focused + '"]');
      if (again && again !== document.activeElement) {
        again.focus();
        try { again.setSelectionRange(caret, caret); } catch (error) {}
      }
    }
    drawPins();
  }

  // Controls
  byId("back").addEventListener("click", function () { try { frame.contentWindow.history.back(); } catch (error) {} });
  byId("forward").addEventListener("click", function () { try { frame.contentWindow.history.forward(); } catch (error) {} });
  byId("reload").addEventListener("click", function () {
    if (currentRoute() === null) frame.src = ui.route || "/";
    else frame.contentWindow.location.reload();
  });
  byId("route").addEventListener("keydown", function (event) {
    if (event.key === "Enter") { go(event.target.value); event.target.blur(); }
    if (event.key === "Escape") { event.target.value = ui.route || "/"; event.target.blur(); }
  });
  byId("route").addEventListener("change", function (event) { if (event.target.value !== ui.route) go(event.target.value); });
  byId("widths").addEventListener("click", function (event) {
    var button = event.target.closest("button");
    if (!button) return;
    ui.device = button.dataset.device;
    Array.prototype.forEach.call(byId("widths").children, function (other) { other.setAttribute("aria-pressed", String(other === button)); });
    refit();
  });
  byId("tabs").addEventListener("click", function (event) {
    var button = event.target.closest("button");
    if (!button) return;
    ui.filter = button.dataset.filter;
    render();
  });
  byId("comment").addEventListener("click", function () { setCommenting(!ui.commenting); });
  byId("say").addEventListener("keydown", function (event) {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    var text = event.target.value.trim();
    if (!text) return;
    event.target.value = "";
    send("messages", { text: text }).catch(function () { event.target.value = text; });
  });
  byId("finish").addEventListener("click", function () {
    var open = state.pins.filter(function (pin) { return pin.state !== "closed"; }).length;
    var question = open ? open + (open === 1 ? " pin isn't" : " pins aren't") + " closed yet. Finish the review anyway?" : "Finish the review?";
    if (window.confirm(question)) send("finish");
  });
  window.addEventListener("keydown", function (event) {
    if (event.key === "Escape") return escape();
    var typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) || event.target.isContentEditable;
    if (!typing && !event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === "c") setCommenting(!ui.commenting);
  });
  new ResizeObserver(refit).observe(stage);
  frame.addEventListener("load", function () { follow(); drawPins(); });

  // Where the app is now: it routes itself, so look.
  function follow() {
    var route = currentRoute();
    if (route === null || route === ui.route || route.indexOf("/__kim/") === 0) return;
    ui.route = route;
    var input = byId("route");
    if (document.activeElement !== input) input.value = route;
    byId("open").href = route;
    try { window.history.replaceState(null, "", "?at=" + encodeURIComponent(route)); } catch (error) {}
    render();
  }
  setInterval(follow, 400);

  fetch(API + "state").then(function (response) { return response.json(); }).then(function (value) {
    state = value;
    var asked = new URLSearchParams(window.location.search).get("at");
    refit();
    frame.src = asked && asked.charAt(0) === "/" && asked.indexOf("/__kim/") !== 0 ? asked : state.app.start;
    render();
    var live = new EventSource(API + "events");
    live.onmessage = function (event) {
      ui.lost = false;
      state = JSON.parse(event.data);
      render();
    };
    live.onerror = function () {
      if (ui.lost) return;
      ui.lost = true;
      render();
    };
  }, function () { toast("kim isn't answering. Is the review still running?"); });
})();
</script>
</body>
</html>
`;
