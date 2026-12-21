import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

const apiPort = process.env.CODEX_WEB_API_PORT ?? "14318";

const SUPPORTED_BRANDS = new Set(["base", "fmzh"]);

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const brand = resolveBrand(env.CODEX_BRAND ?? env.VITE_BRAND);

  // Never reuse the runtime port: local tunnels can expose even a loopback listener.
  const localServer = {
    host: "127.0.0.1",
    port: 14317,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:" + apiPort, ws: true } }
  };
  return {
    plugins: [react(), brandingIndexPlugin(brand), publicAssetsPlugin()],
    server: localServer,
    preview: localServer,
    build: {
      copyPublicDir: false,
      outDir: "dist/client",
      rollupOptions: { output: { manualChunks: { react: ["react", "react-dom/client"] } } }
    }
  };
});

function resolveBrand(value: string | undefined): string {
  const brand = value?.trim().toLowerCase() || "base";
  if (!SUPPORTED_BRANDS.has(brand)) {
    throw new Error(`Unsupported CODEX_BRAND "${brand}". Expected one of: ${[...SUPPORTED_BRANDS].join(", ")}`);
  }
  return brand;
}

function brandingIndexPlugin(brand: string): Plugin {
  return {
    name: "codex-branding-index",
    transformIndexHtml(html) {
      return html.replaceAll("__CODEX_BRAND__", brand);
    }
  };
}

// Only ship the known PWA assets. Never recursively copy arbitrary files from public/.
function publicAssetsPlugin(): Plugin {
  const assets = new Set(["sw.js"]);
  for (const brand of SUPPORTED_BRANDS) {
    for (const file of ["apple-touch-icon.png", "icon-192.png", "icon-512.png", "site.webmanifest"]) {
      assets.add(`branding/${brand}/${file}`);
    }
  }
  const checkedAssets = new Map<string, Buffer>();
  return {
    name: "checked-public-assets",
    configResolved(config) {
      const root = config.publicDir;
      checkedAssets.clear();
      if (!lstatSync(root).isDirectory()) throw new Error("Expected a real public directory");
      const directories = new Set(["branding", ...[...SUPPORTED_BRANDS].map(brand => `branding/${brand}`)]);
      for (const dir of ["", ...directories]) {
        for (const entry of readdirSync(join(root, dir), { withFileTypes: true, encoding: "utf8" })) {
          const name = dir ? `${dir}/${entry.name}` : entry.name;
          if (entry.isDirectory() && directories.has(name)) continue;
          if (!entry.isFile() || !assets.has(name)) throw new Error(`Unexpected public asset: ${name}`);
          checkedAssets.set(name, readFileSync(join(root, name)));
        }
      }
      for (const name of assets) {
        if (!checkedAssets.has(name)) throw new Error(`Missing public asset: ${name}`);
      }
    },
    generateBundle() {
      for (const [fileName, source] of checkedAssets) {
        this.emitFile({ type: "asset", fileName, source });
      }
    }
  };
}
