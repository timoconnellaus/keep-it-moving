import { describe, expect, it } from "vitest";
import { hubHarness } from "./helpers/harness.js";

/** An interview with a live frame of a running app, and its two sides. */
async function review() {
  const { app, store } = hubHarness();
  const session = (
    await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: { title: "Review checkout" },
    })
  ).json();
  const add = (payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `/api/sessions/${session.id}/artifacts`,
      payload,
    });
  const frame = (
    await add({
      kind: "live",
      title: "/checkout",
      content: "http://localhost:4417/checkout",
    })
  ).json();
  const ask = (payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `/api/browser/${session.token}/chat`,
      payload,
    });
  const userSets = (pin: string, state: string) =>
    app.inject({
      method: "POST",
      url: `/api/browser/${session.token}/pins/${pin}/state`,
      payload: { state },
    });
  const agentSets = (pin: string, state: string) =>
    app.inject({
      method: "POST",
      url: `/api/sessions/${session.id}/pins/${pin}/state`,
      payload: { state },
    });
  const browser = async () =>
    (
      await app.inject({
        method: "GET",
        url: `/api/browser/${session.token}/session`,
      })
    ).json();
  const wait = async () =>
    (
      await app.inject({
        method: "GET",
        url: `/api/sessions/${session.id}/wait?idle=0&timeout=1500`,
      })
    ).json();
  return {
    app,
    store,
    session,
    frame,
    add,
    ask,
    userSets,
    agentSets,
    browser,
    wait,
  };
}

const livePin = (artifactId: string) => ({
  artifactId,
  element: 'button "Pay"',
  selector: null,
  x: 600,
  y: 420,
  fx: 0.5,
  fy: 0.5,
  width: 1280,
  route: "/checkout?step=2",
  component: "PayButton < Checkout",
  source: "/src/Checkout.tsx:42",
  shot: "abcdefghij0123456789wxyz",
});

describe("live frames", () => {
  it("frame the app by its loopback URL, which the page gets as content", async () => {
    const { frame, browser } = await review();
    expect(frame).toMatchObject({ kind: "live", format: "live" });
    const [shown] = (await browser()).artifacts;
    expect(shown).toMatchObject({
      format: "live",
      content: "http://localhost:4417/checkout",
    });
  });

  it("refuse a URL that isn't on this machine", async () => {
    const { add } = await review();
    for (const content of [
      "https://example.com/",
      "http://localhost.example.com/",
      "javascript:alert(1)",
      "http://user:pw@localhost:4417/",
    ]) {
      const response = await add({ kind: "live", title: "x", content });
      expect(response.statusCode, content).toBe(400);
    }
    expect(
      (await add({ kind: "live", title: "v6", content: "http://[::1]:4417/" }))
        .statusCode,
    ).toBe(200);
  });
});

describe("pins on a running app", () => {
  it("hand the agent the route, the component and source, and the screenshot", async () => {
    const { frame, ask, wait } = await review();
    await ask({ text: "Bigger", pin: livePin(frame.id) });
    const batch = await wait();
    expect(batch.messages[0].pin).toEqual({
      n: 1,
      artifactId: frame.id,
      artifact: "/checkout",
      element: 'button "Pay"',
      x: 600,
      y: 420,
      width: 1280,
      route: "/checkout?step=2",
      component: "PayButton < Checkout",
      source: "/src/Checkout.tsx:42",
      shot: "abcdefghij0123456789wxyz",
    });
  });
});

describe("pin states", () => {
  it("go open, seen and fixed by the agent, then closed or reopened by the user", async () => {
    const { frame, ask, agentSets, userSets, browser, wait } = await review();
    await ask({ text: "Bigger", pin: livePin(frame.id) });
    await wait();
    const state = async () => (await browser()).chat[0].pin.state;
    expect(await state()).toBe("open");

    expect((await agentSets("1", "seen")).json()).toMatchObject({
      n: 1,
      state: "seen",
    });
    expect(await state()).toBe("seen");
    expect((await agentSets("1", "fixed")).statusCode).toBe(200);
    expect(await state()).toBe("fixed");

    // The user reopens it: the agent hears, with what was asked.
    expect((await userSets("1", "open")).statusCode).toBe(200);
    const reopened = await wait();
    expect(reopened.pins).toEqual([
      expect.objectContaining({
        n: 1,
        state: "open",
        comment: "Bigger",
        element: 'button "Pay"',
        route: "/checkout?step=2",
      }),
    ]);

    const { chat } = await browser();
    expect((await userSets(chat[0].id, "closed")).statusCode).toBe(200);
    expect(await state()).toBe("closed");
    expect((await wait()).pins).toEqual([
      expect.objectContaining({ n: 1, state: "closed" }),
    ]);
  });

  it("are each side's own to set", async () => {
    const { frame, ask, agentSets, userSets } = await review();
    await ask({ text: "Bigger", pin: livePin(frame.id) });
    expect((await agentSets("1", "closed")).json().error).toMatch(
      /only the user closes or reopens/,
    );
    expect((await userSets("1", "fixed")).json().error).toMatch(
      /Only the agent marks/,
    );
    expect((await agentSets("9", "seen")).json().error).toMatch(/No pin 9/);
  });
});
