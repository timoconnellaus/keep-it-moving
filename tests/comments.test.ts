// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMMENTS_SOURCE, renderArtifact } from "../src/server/artifactView.js";

const PAGE = `
<header data-name="store header"><a href="#">Field &amp; Ink</a></header>
<main>
  <h1>Checkout</h1>
  <form>
    <label>Email <input id="email" placeholder="you@example.com"></label>
    <div class="row"><button type="button"><span>Pay $48.00</span></button></div>
  </form>
</main>`;

describe("the comments script", () => {
  // Each script gets a frame of its own, as on the page.
  let frame: Window;
  let sent: unknown[];
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  const start = (options?: {
    live: boolean;
    colours?: Record<string, string>;
    inks?: Record<string, string>;
  }) => {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    frame = iframe.contentWindow!;
    frame.document.body.innerHTML = PAGE;
    sent = [];
    vi.spyOn(frame.parent, "postMessage").mockImplementation(
      (message: unknown) => {
        sent.push(message);
      },
    );
    (
      new Function(`return ${COMMENTS_SOURCE}`)() as (
        win: Window,
        options?: object,
      ) => void
    )(frame, options);
  };
  const $ = (selector: string) => frame.document.querySelector(selector)!;
  /** The route the frame shows, as the script reads it. */
  const here = () =>
    frame.location.pathname + frame.location.search + frame.location.hash;
  /** jsdom has no layout: the point lands on `target`, inside a 100×40 box at (20, 10). */
  const pointAt = (target: Element) => {
    frame.document.elementFromPoint = () => target;
    for (const el of frame.document.querySelectorAll("*"))
      el.getBoundingClientRect = () =>
        ({ left: 20, top: 10, width: 100, height: 40 }) as DOMRect;
  };
  const pick = (x = 70, y = 20, source: unknown = frame.parent) =>
    frame.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "kim-pick", req: "r1", x, y },
        source: source as Window,
      }),
    );

  it("names an element by its data-name", () => {
    start();
    pointAt($("header a"));
    pick();
    expect(sent).toEqual([
      {
        type: "kim-picked",
        req: "r1",
        element: "store header",
        selector: null,
        fx: 0.5,
        fy: 0.25,
        x: 70,
        y: 20,
        width: expect.any(Number) as number,
      },
    ]);
  });

  it("describes an unnamed element by its text, with a selector that finds it again", () => {
    start();
    const span = $("button span");
    pointAt(span);
    pick();
    const [reply] = sent as Array<{ element: string; selector: string }>;
    expect(reply!.element).toBe('button "Pay $48.00"');
    expect(frame.document.querySelector(reply!.selector)).toBe($("button"));
  });

  it("describes a field by its label, and starts its selector from an id", () => {
    start();
    pointAt($("#email"));
    pick();
    const [reply] = sent as Array<{ element: string; selector: string }>;
    expect(reply!.element).toBe('input "you@example.com"');
    expect(reply!.selector).toBe("#email");
  });

  it("calls a point on no element the page", () => {
    start();
    pointAt(frame.document.body);
    pick();
    expect(sent).toMatchObject([{ element: "page", selector: "body" }]);
  });

  it("outlines the element for a moment", () => {
    vi.useFakeTimers();
    start();
    pointAt($("h1"));
    pick();
    const outline = () =>
      [...frame.document.documentElement.querySelectorAll("div")].filter(
        (div) => div.style.border.includes("3px"),
      );
    expect(outline()).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(outline()).toHaveLength(0);
    vi.useRealTimers();
  });

  it("answers only the page framing it", () => {
    start();
    pointAt($("h1"));
    pick(70, 20, frame);
    expect(sent).toEqual([]);
  });

  it("draws pins on their elements, outside the page's own markup", () => {
    start();
    pointAt($("h1"));
    frame.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "kim-pins",
          pins: [
            {
              n: 1,
              element: "store header",
              selector: null,
              fx: 0.5,
              fy: 0,
              x: 0,
              y: 0,
            },
            {
              n: 2,
              element: 'button "Pay"',
              selector: "#missing",
              fx: 0,
              fy: 0,
              x: 5,
              y: 600,
            },
          ],
        },
        source: frame.parent,
      }),
    );
    const marks = [
      ...frame.document.documentElement.querySelectorAll("span"),
    ].filter((span) => span.style.borderRadius);
    expect(marks.map((mark) => mark.textContent)).toEqual(["1", "2"]);
    // On its element's box; one whose element is gone keeps its point.
    expect([marks[0]!.style.left, marks[0]!.style.top]).toEqual([
      "70px",
      "10px",
    ]);
    expect([marks[1]!.style.left, marks[1]!.style.top]).toEqual([
      "5px",
      "600px",
    ]);
    expect(frame.document.body.innerHTML.trim()).toBe(PAGE.trim());
  });

  it("draws each pin in its state's colour, and closed ones not at all", () => {
    start();
    pointAt($("h1"));
    const at = {
      element: "x",
      selector: "h1",
      fx: 0,
      fy: 0,
      x: 0,
      y: 0,
      width: 1024,
    };
    frame.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "kim-pins",
          pins: [
            { ...at, n: 1, state: "open" },
            { ...at, n: 2, state: "fixed" },
            { ...at, n: 3, state: "closed" },
          ],
        },
        source: frame.parent,
      }),
    );
    const marks = [...frame.document.querySelectorAll("[aria-hidden] span")];
    expect(marks.map((mark) => mark.textContent)).toEqual(["1", "2"]);
    expect((marks[1] as HTMLElement).style.background).toBe("rgb(31, 138, 76)");
  });

  describe("in a running app", () => {
    it("adds the route, the React component and source, and asks for a screenshot", () => {
      start({ live: true });
      const button = $("button");
      // As React's dev build leaves it on a host element.
      Object.assign(button, {
        __reactFiber$x: {
          type: "button",
          _debugSource: {
            fileName: "/src/Pay.tsx",
            lineNumber: 12,
            columnNumber: 5,
          },
          return: {
            type: function PayButton() {},
            return: { type: { displayName: "Checkout" }, return: null },
          },
        },
      });
      const posted: Array<[string, RequestInit]> = [];
      frame.fetch = ((url: string, init: RequestInit) => {
        posted.push([url, init]);
        return Promise.resolve(new Response(null, { status: 202 }));
      }) as typeof fetch;
      pointAt(button);
      pick();
      const [picked] = sent as Array<Record<string, unknown>>;
      expect(picked).toMatchObject({
        type: "kim-picked",
        element: 'button "Pay $48.00"',
        route: here(),
        component: "PayButton < Checkout",
        source: "/src/Pay.tsx:12:5",
        shot: expect.stringMatching(/^[a-z0-9]{24}$/),
      });
      expect(posted).toHaveLength(1);
      expect(posted[0]![0]).toBe("/__kim/shot");
      expect(posted[0]![1].headers).toMatchObject({ "x-kim-shot": "1" });
      expect(JSON.parse(String(posted[0]![1].body))).toMatchObject({
        id: picked!.shot,
        route: here(),
        x: 70,
        y: 20,
      });
    });

    it("reads where an element is written from React 19's stack", () => {
      start({ live: true });
      const button = $("button");
      Object.assign(button, {
        __reactFiber$y: {
          type: "button",
          _debugStack: {
            stack: [
              "Error: react-stack-top-frame",
              "    at exports.jsxDEV (http://localhost:4417/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:250:30)",
              "    at PayButton (http://localhost:4417/src/Pay.tsx?t=171:14:7)",
            ].join("\n"),
          },
          return: null,
        },
      });
      frame.fetch = (() => Promise.resolve(new Response(null))) as typeof fetch;
      pointAt(button);
      pick();
      expect(sent[0]).toMatchObject({
        source: "/src/Pay.tsx:14:7",
        component: null,
      });
    });

    it("draws only the pins placed on the route it shows", () => {
      start({ live: true });
      pointAt($("h1"));
      const at = {
        element: "x",
        selector: "h1",
        fx: 0,
        fy: 0,
        x: 0,
        y: 0,
        width: 1024,
      };
      frame.dispatchEvent(
        new MessageEvent("message", {
          data: {
            type: "kim-pins",
            pins: [
              { ...at, n: 1, route: here() },
              { ...at, n: 2, route: "/cart" },
            ],
          },
          source: frame.parent,
        }),
      );
      const marks = [...frame.document.querySelectorAll("[aria-hidden] span")];
      expect(marks.map((mark) => mark.textContent)).toEqual(["1"]);
    });

    it("outlines what's under the pointer, and draws each pin state in the colour it's given", () => {
      start({
        live: true,
        colours: { open: "#1f6bff", fixed: "#ffd23f" },
        inks: { fixed: "#0e0f11" },
      });
      pointAt($("h1"));
      const tell = (data: object) =>
        frame.dispatchEvent(
          new MessageEvent("message", { data, source: frame.parent }),
        );
      const boxes = () => [
        ...frame.document.querySelectorAll<HTMLElement>("[aria-hidden] div"),
      ];
      tell({ type: "kim-hover", x: 30, y: 20 });
      expect(boxes()).toHaveLength(1);
      expect(boxes()[0]!.style.left).toBe("18px");
      // No point: the pointer left.
      tell({ type: "kim-hover" });
      expect(boxes()).toHaveLength(0);

      const at = { element: "x", selector: "h1", fx: 0, fy: 0, x: 0, y: 0 };
      tell({
        type: "kim-pins",
        pins: [
          { ...at, n: 1, width: 1024, route: here(), state: "open" },
          { ...at, n: 2, width: 1024, route: here(), state: "fixed" },
        ],
      });
      const marks = [
        ...frame.document.querySelectorAll<HTMLElement>("[aria-hidden] span"),
      ];
      expect(marks.map((mark) => mark.style.color)).toEqual([
        "rgb(255, 255, 255)",
        "rgb(14, 15, 17)",
      ]);
      // Asked to show a pin, it scrolls to its element and rings it.
      const scrolled = vi.fn();
      $("h1").scrollIntoView = scrolled;
      tell({ type: "kim-focus", n: 2 });
      expect(scrolled).toHaveBeenCalled();
      expect(boxes()).toHaveLength(1);
    });

    it("leaves a mockup's picks as they were", () => {
      start();
      pointAt($("button"));
      pick();
      expect(Object.keys(sent[0] as object)).not.toContain("route");
    });
  });

  it("passes Esc up, even with focus in the frame", () => {
    start();
    ($("#email") as HTMLInputElement).focus();
    $("#email").dispatchEvent(
      new frame.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    $("#email").dispatchEvent(
      new frame.KeyboardEvent("keydown", { key: "a", bubbles: true }),
    );
    expect(sent).toEqual([{ type: "kim-key", key: "Escape" }]);
  });

  it("is served in every html artifact", () => {
    expect(renderArtifact("<html><head></head></html>", {})).toContain(
      `${COMMENTS_SOURCE}(window);`,
    );
  });
});
