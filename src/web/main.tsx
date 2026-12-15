import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { CliKey } from "./Encryption.js";
import { embedToken } from "./embed.js";
import { Home } from "./Home.js";
import { Libraries, Library } from "./Library.js";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Application root is missing");
createRoot(root).render(
  <StrictMode>
    {window.location.pathname.startsWith("/s/") || embedToken ? (
      <App />
    ) : window.location.pathname === "/cli-key" ? (
      <CliKey />
    ) : window.location.pathname === "/library" ? (
      <Libraries />
    ) : window.location.pathname.startsWith("/library/") ? (
      <Library />
    ) : (
      <Home />
    )}
  </StrictMode>,
);

// Installable as an app, and the target of push notifications; not inside
// another app's frame.
if ("serviceWorker" in navigator && !embedToken)
  void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
