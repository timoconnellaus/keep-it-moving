import { describe, expect, it } from "vitest";
import { hubHarness } from "./helpers/harness.js";

/** An interview with a mockup to pin comments to, and its two sides. */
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
      kind: "mockup",
      title: "Checkout",
      content: "<!doctype html><html><body><button>Pay</button></body></html>",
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

const pinOn = (artifactId: string) => ({
  artifactId,
  element: 'button "Pay"',
  selector: null,
  x: 600,
  y: 420,
  fx: 0.5,
  fy: 0.5,
  width: 1280,
});

describe("pin states", () => {
  it("go open, seen and fixed by the agent, then closed or reopened by the user", async () => {
    const { frame, ask, agentSets, userSets, browser, wait } = await review();
    await ask({ text: "Bigger", pin: pinOn(frame.id) });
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
        artifact: "Checkout",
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
    await ask({ text: "Bigger", pin: pinOn(frame.id) });
    expect((await agentSets("1", "closed")).json().error).toMatch(
      /only the user closes or reopens/,
    );
    expect((await userSets("1", "fixed")).json().error).toMatch(
      /Only the agent marks/,
    );
    expect((await agentSets("9", "seen")).json().error).toMatch(/No pin 9/);
  });
});
