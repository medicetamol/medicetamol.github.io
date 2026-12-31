import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { AuthProvider } from "./lib/AuthContext";
import { installAutoRefresh } from "./lib/autoRefresh";
import { installManifestRefresh } from "./data/manifestStore";
import { installViewportLock } from "./lib/lockZoom";
import { safeReload } from "./lib/reloadGuard";
import "./lib/pwa"; // starts listening for the browser install prompt immediately
import "./theme.css";
import "./index.css";

installAutoRefresh(); // reload after 6h+ away (pull-to-refresh is off)
installManifestRefresh(); // pick up new question counts from the API (cheap version check)
// A new deploy replaces the hashed page files; a tab still running the old build then fails
// to fetch a page chunk. Vite fires this event for that: reload once to pick up the new build.
window.addEventListener("vite:preloadError", (e) => {
  e.preventDefault();
  safeReload();
});

installViewportLock(); // no page zoom / rubber-band pull (iOS ignores user-scalable=no)

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AuthProvider>
      <BrowserRouter basename="/">
        <App />
      </BrowserRouter>
    </AuthProvider>
  </React.StrictMode>
);

// Service worker (generated in vite.config.ts): installable, and the app shell opens offline.
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // not fatal: the site still works, it just can't be installed
    });
  });
}
