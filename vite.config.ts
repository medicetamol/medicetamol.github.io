import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// One id per build. It is baked into the bundle (__BUILD_ID__) and also written to
// /version.json, so a long-idle tab can ask "is there a newer deploy?" before reloading.
const buildId = Date.now().toString(36);

function emitVersionFile(): Plugin {
  return {
    name: "emit-version-file",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: JSON.stringify({ id: buildId }),
      });
    },
  };
}

// Service worker: saves the app shell (HTML + JS + CSS, no question data) so pages open
// instantly and offline. Emitted as /sw.js, replacing public/sw.js in the build output.
function emitServiceWorker(): Plugin {
  return {
    name: "emit-service-worker",
    apply: "build",
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter((f) => /\.(js|css)$/.test(f));
      const shell = ["/index.html", ...files.map((f) => `/${f}`)];
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: `const CACHE = "mc-shell-${buildId}";
const SHELL = ${JSON.stringify(shell)};
const STATIC = "mc-static";
const APP_ROUTE = /^\\/((about|allotment|pyqs|module|modules|custom|quiz|solve|result|progress|bookmarks|settings|report|queries)(\\/.*)?)?$/;

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL.map((url) => new Request(url, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith("mc-shell-") && k !== CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

const fromShell = (key, request) =>
  caches.open(CACHE)
    .then((c) => c.match(key, { ignoreVary: true }))
    .then((hit) => hit || fetch(request));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    if (APP_ROUTE.test(url.pathname)) e.respondWith(fromShell("/index.html", req));
    return;
  }
  if (url.pathname.startsWith("/assets/")) {
    e.respondWith(fromShell(url.pathname, req));
    return;
  }
  // Icons and the web manifest: serve the saved copy, refresh it in the background.
  if (/\\.(png|jpg|svg|ico|webp|woff2|webmanifest)$/.test(url.pathname)) {
    e.respondWith(
      caches.open(STATIC).then(async (c) => {
        const hit = await c.match(req, { ignoreVary: true });
        const fresh = fetch(req).then((res) => {
          if (res.ok) c.put(req, res.clone());
          return res;
        });
        if (!hit) return fresh;
        e.waitUntil(fresh.catch(() => {}));
        return hit;
      })
    );
  }
});
`,
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), emitVersionFile(), emitServiceWorker()],
  base: "/",
  define: { __BUILD_ID__: JSON.stringify(buildId) },
  build: {
    // The Firebase chunk is about 545 kB and loads after first paint.
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      // These two files are meant to stay in the main bundle.
      onwarn(warning, warn) {
        if (warning.message.includes("dynamic import will not move module")) return;
        warn(warning);
      },
      output: {
        // Keep big third-party code in its own long-lived chunks so the entry
        // bundle stays small. Firebase is only fetched after first paint.
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("firebase")) return "firebase";
          if (id.includes("framer-motion")) return "motion";
          if (/node_modules\/(react|react-dom|react-router|react-router-dom|scheduler|@remix-run)\//.test(id)) {
            return "react";
          }
        },
      },
    },
  },
});
