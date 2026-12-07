import { useEffect, useState } from "react";

interface Settings {
  available: boolean;
  account: {
    serverUrl: string;
    updatedAt: string;
  } | null;
}

const send = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(path, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const value = (await response.json().catch(() => ({}))) as {
    error?: string;
  };
  if (!response.ok) throw new Error(value.error ?? `HTTP ${response.status}`);
  return value;
};

/**
 * The Multica connection, in the account menu: the server and a personal
 * access token, which kim keeps sealed and uses to reply under an embedded
 * interview's comment when the user answers and no agent is connected.
 * The token never comes back to the page.
 */
export function MulticaSettings() {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [serverUrl, setServerUrl] = useState("https://api.multica.ai");
  const [testing, setTesting] = useState(false);
  const [workspaceId, setWorkspaceId] = useState("");
  const [token, setToken] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const show = (next: Settings) => {
    setSettings(next);
    if (next.account) setServerUrl(next.account.serverUrl);
  };
  useEffect(() => {
    if (!open) return;
    void fetch("/api/browser/account/multica")
      .then((response) =>
        response.ok ? (response.json() as Promise<Settings>) : null,
      )
      .then((next) => next && show(next))
      .catch(() => undefined);
  }, [open]);
  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    setStatus("");
    try {
      setStatus(await action());
    } catch (failure) {
      setStatus((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <button type="button" role="menuitem" onClick={() => setOpen(true)}>
        Multica…
      </button>
    );
  return (
    <div className="account-multica" aria-label="Multica">
      <span className="account-links-head">
        Multica: replies under an embedded interview's comment to wake its agent
      </span>
      {settings && !settings.available ? (
        <span>Multica isn't available on this deployment.</span>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              show(
                (await send("PUT", "/api/browser/account/multica", {
                  serverUrl,
                  token,
                })) as Settings,
              );
              setToken("");
              return "Saved.";
            });
          }}
        >
          <label>
            Server
            <input
              value={serverUrl}
              onChange={(event) => setServerUrl(event.target.value)}
            />
          </label>
          <label>
            Personal access token
            <input
              type="password"
              value={token}
              autoComplete="off"
              placeholder={
                settings?.account
                  ? "Saved; paste a new one to replace it"
                  : "mul_…"
              }
              onChange={(event) => setToken(event.target.value)}
            />
          </label>
          <div className="account-multica-actions">
            <button type="submit" disabled={busy}>
              Save
            </button>
            {settings?.account && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setTesting(true)}
                >
                  Test…
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      show(
                        (await send(
                          "DELETE",
                          "/api/browser/account/multica",
                        )) as Settings,
                      );
                      return "Disconnected.";
                    })
                  }
                >
                  Disconnect
                </button>
              </>
            )}
          </div>
        </form>
      )}
      {testing && (
        <div
          className="e2e-overlay"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) setTesting(false);
          }}
        >
          <form
            className="e2e-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Test the Multica connection"
            onSubmit={(event) => {
              event.preventDefault();
              setTesting(false);
              void run(async () => {
                const { workspace } = (await send(
                  "POST",
                  "/api/browser/account/multica/test",
                  { workspaceId },
                )) as { workspace?: string };
                return `Connected to ${workspace || "the workspace"}.`;
              });
            }}
          >
            <p>
              The token works in every workspace you're in. Name one to read, to
              check it: the id in Multica's workspace settings.
            </p>
            <label>
              Workspace id
              <input
                autoFocus
                value={workspaceId}
                onChange={(event) => setWorkspaceId(event.target.value)}
              />
            </label>
            <div className="account-multica-actions">
              <button
                type="submit"
                className="primary"
                disabled={!workspaceId.trim()}
              >
                Test
              </button>
              <button type="button" onClick={() => setTesting(false)}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}
      {status && <span role="status">{status}</span>}
    </div>
  );
}
