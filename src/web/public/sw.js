/*
 * Shows a notification when the Worker pushes. Pushes carry no data, so
 * this asks the server which interview is waiting; with the sign-in
 * expired that request fails and a plain "needs you" opens the home page.
 * A push can come from an account linked to the signed-in one; the
 * overview carries those accounts' interviews and factories too.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) =>
  event.waitUntil(self.clients.claim()),
);

const ICON = "/icons/icon-192.png";

/*
 * An end-to-end encrypted interview's title and messages are sealed, and
 * this worker doesn't hold the key: its notifications say what happened
 * without saying what it was about.
 */
const SEALED = /kim1\.[A-Za-z0-9_-]{11}\./;
const sealed = (text) => typeof text === "string" && SEALED.test(text);
const titleOf = (session) =>
  sealed(session.title)
    ? session.project
      ? `${session.project.name} · An encrypted interview`
      : "An encrypted interview"
    : session.project
      ? `${session.project.name} · ${session.title}`
      : session.title;
const BADGE = "/icons/badge-96.png";

/* What a factory's waiting item is waiting for, in words. */
const GATE_WORDS = {
  video: () => "Walkthrough ready to watch",
  mockup: (thing) =>
    `${thing.options ?? "The"} mockup${thing.options === 1 ? "" : "s"} to choose from` +
    (thing.pick && !sealed(thing.pick)
      ? ` · critic's pick is ${thing.pick}`
      : ""),
  decision: (thing) =>
    thing.question && !sealed(thing.question)
      ? thing.question
      : "Needs your decision",
};

/*
 * Factories' news, newest first: items waiting for the owner at a gate or
 * blocked, and lines the engine stopped. One notification shows, the
 * newest, with how many more wait.
 */
function factoryNews(factories) {
  const news = [];
  for (const factory of factories ?? []) {
    const name = factory.project?.name ?? "A factory";
    for (const thing of factory.waiting ?? []) {
      // A session's tool call waiting for permission: answerable from here.
      if (thing.approval) {
        news.push({
          at: thing.since,
          waits: true,
          factory: name,
          title: `${thing.item} ${thing.approval.role} needs approval: ${thing.approval.tool}`,
          body: sealed(thing.title) ? name : thing.title,
          url: `/f/${factory.id}/sessions/${encodeURIComponent(thing.approval.session)}`,
          approval: {
            factory: factory.id,
            session: thing.approval.session,
            requestId: thing.approval.requestId,
          },
        });
        continue;
      }
      news.push({
        at: thing.since,
        waits: true,
        factory: name,
        title: sealed(thing.title) ? name : thing.title,
        body: thing.gate
          ? (GATE_WORDS[thing.gateType] ?? GATE_WORDS.video)(thing)
          : sealed(thing.reason)
            ? `Blocked at ${thing.item}`
            : `Blocked: ${thing.reason}`,
        url: thing.gate
          ? `/f/${factory.id}/gates/${encodeURIComponent(thing.gate)}`
          : `/f/${factory.id}/items/${encodeURIComponent(thing.item)}`,
      });
    }
    const line = factory.line;
    const ownStop =
      factory.ownerLine?.state === "stopped" &&
      (!line?.since || factory.ownerLine.at >= line.since);
    if (line?.state === "stopped" && !ownStop)
      news.push({
        at: line.since ?? factory.pushedAt ?? "",
        waits: false,
        factory: name,
        title: `${name} factory stopped`,
        body:
          line.reason && !sealed(line.reason)
            ? line.reason
            : "The line is stopped.",
        url: `/f/${factory.id}`,
      });
  }
  return news.sort((a, b) => b.at.localeCompare(a.at));
}

async function waitingNotification() {
  let sessions = null;
  let factories = [];
  try {
    const response = await fetch("/api/browser/overview", {
      credentials: "same-origin",
      redirect: "error",
    });
    if (response.ok) {
      const overview = await response.json();
      // A linked account's interviews are this person's too: they count
      // with the rest, and their pages open from this account.
      sessions = overview.sessions
        ? [...overview.sessions, ...(overview.linkedSessions ?? [])]
        : null;
      factories = overview.factories ?? [];
    }
  } catch {
    /* signed out or offline */
  }
  if (!sessions)
    return self.registration.showNotification("An interview needs you", {
      body: "Open Keep it moving to answer.",
      icon: ICON,
      badge: BADGE,
      tag: "keep-it-moving",
      data: { url: "/" },
    });
  const waiting = sessions
    .filter((session) => session.open > 0)
    .sort((a, b) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity));
  const latest = waiting[0];
  const reply = latestReply(sessions);
  const news = factoryNews(factories);
  const newest = news[0];
  // A factory's news, when it is newer than any interview's.
  if (
    newest &&
    (!latest || newest.at >= latest.lastActivity) &&
    (!reply || newest.at >= reply.lastReply.at)
  ) {
    const more =
      news.filter((item) => item.waits && item !== newest).length +
      waiting.length;
    const here = news.filter(
      (item) =>
        item.waits && item !== newest && item.factory === newest.factory,
    ).length;
    return self.registration.showNotification(newest.title, {
      body:
        newest.body +
        (more
          ? ` · ${more} more wait${more === 1 ? "s" : ""} for you${here === more ? ` in ${newest.factory}` : ""}`
          : ""),
      icon: ICON,
      badge: BADGE,
      tag: "keep-it-moving",
      renotify: true,
      data: { url: newest.url, approval: newest.approval ?? null },
      ...(newest.approval
        ? {
            actions: [
              { action: "approve", title: "Approve" },
              { action: "deny", title: "Deny" },
            ],
          }
        : {}),
    });
  }
  // An agent's chat reply pushes too; show it when it is the newest thing.
  if (reply && (!latest || reply.lastReply.at >= latest.lastActivity)) {
    const text = reply.lastReply.text;
    return self.registration.showNotification(titleOf(reply), {
      body: sealed(text)
        ? "The agent replied."
        : `Agent: ${text.length > 170 ? `${text.slice(0, 169)}…` : text}`,
      icon: ICON,
      badge: BADGE,
      tag: "keep-it-moving",
      renotify: true,
      data: { url: `/s/${reply.token}` },
    });
  }
  // Every push must show something; this one is a test or already answered.
  if (!latest)
    return self.registration.showNotification("Keep it moving", {
      body: "Nothing is waiting on you right now.",
      icon: ICON,
      badge: BADGE,
      tag: "keep-it-moving",
      data: { url: "/" },
    });
  const others = waiting.length - 1;
  return self.registration.showNotification(titleOf(latest), {
    body:
      `${latest.open} question${latest.open === 1 ? "" : "s"} waiting` +
      (others
        ? ` · ${others} more interview${others === 1 ? "" : "s"} need you`
        : ""),
    icon: ICON,
    badge: BADGE,
    tag: "keep-it-moving",
    renotify: true,
    data: { url: `/s/${latest.token}` },
  });
}

/** The active interview whose agent replied in its chat most recently. */
function latestReply(sessions) {
  return (
    sessions
      .filter((session) => session.status === "active" && session.lastReply)
      .sort((a, b) => b.lastReply.at.localeCompare(a.lastReply.at))[0] ?? null
  );
}

self.addEventListener("push", (event) =>
  event.waitUntil(waitingNotification()),
);

/*
 * Approve or Deny on an approval's notification answers it from here; the
 * session page opens instead when the answer is refused (it was answered
 * already, or the session's relay is gone).
 */
async function answerApproval(approval, behavior) {
  try {
    const response = await fetch(
      `/api/browser/factories/${approval.factory}/sessions/${encodeURIComponent(approval.session)}/approval`,
      {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId: approval.requestId, behavior }),
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? "/", self.location.origin)
    .href;
  const approval = event.notification.data?.approval;
  event.waitUntil(
    (async () => {
      if (
        approval &&
        (event.action === "approve" || event.action === "deny") &&
        (await answerApproval(
          approval,
          event.action === "approve" ? "allow" : "deny",
        ))
      )
        return;
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const open = windows.find((client) => client.url === url);
      if (open) return open.focus();
      const any = windows[0];
      if (any) {
        await any.navigate(url);
        return any.focus();
      }
      return self.clients.openWindow(url);
    })(),
  );
});
