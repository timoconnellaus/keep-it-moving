# Reviewing live UI from a dev server

Goal: review the app the agent built, running on its dev server, in the interviewer's canvas, pinning comments on it as on a mockup, for the agent to fix.

## Decisions

- **Scope (v1):** pin comments on the built UI, and check it at phone, tablet and desktop widths. Not in v1: comparing with the mockup, questions about the build, sign-off.
- **Picker:** a local proxy from kim sits in front of the dev server. It adds the existing picker and applier script (`artifactView.ts`) to each HTML response, strips `X-Frame-Options` / `frame-ancestors`, and passes websockets through for HMR. The app needs no change. Logins carry over, since localhost cookies are shared across ports.
- **Proxy process:** its own `kim review serve`, which keeps running while the agent works and stops with `kim session stop`.
- **Dev server:** the agent passes `--url` to attach to a running server, or `--run "npm run dev"`. With `--run`, kim reads the first localhost URL the server prints (`--url` overrides). kim stops a server it started when the interview stops, and leaves one it only attached to running.
- **Live frame:** a new artifact kind, one frame per route, at 1280, 834 or 390 wide on the Design canvas. Shows "dev server offline" when the proxy's heartbeat stops.
- **Live pins record:** the element and position, as mockup pins do, plus the route, the viewport width, a screenshot of the area, and the component's source file and line (React dev builds).
- **Screenshot:** the picker asks `kim review serve`, which renders the same route, width and scroll position in headless Chrome through the proxy, so it's signed in like the user's tab. It won't capture state the user clicked into, such as an open modal, so the pin keeps the selector as well.
- **Pin states (live and mockup pins):** open → **seen** (agent picked it up) → **fixed** (change is in) → **closed** by the user with ✓, or reopened. Fixed pins stay visible in a different colour until the user checks them.
- **Who reviews:** only the user, on the machine running the dev server.
- **Written to `.kim/`:** only the pin threads, recorded in this plan; no screenshots.

## Later

- Tailscale serve for the phone and the other Mac.
- Assignees outside the tailnet: a public tunnel or a screenshot fallback.
- Comparing the mockup with the build; questions bound to a live frame; sign-off.

## Next steps

1. `kim review serve`: proxy (script injection, header stripping, websocket pass-through), `--url` / `--run`, URL detection, lifecycle tied to the session.
2. Live-frame artifact kind: schema, store, canvas frame with offline state, picker wiring via `kim-pick`.
3. Live pin payload: route, width, source location (React fiber `_debugSource`), screenshot request to `serve`.
4. Pin states for every pin: `kim pin seen|fixed <session> <pin>`, ✓ / reopen in the UI, colours.
5. Skill docs: how the agent runs a review.
