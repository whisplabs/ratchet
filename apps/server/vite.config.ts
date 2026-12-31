import { defineConfig } from "vite";

// Only the browser half. The server renders the same components itself.
export default defineConfig({
  build: {
    cssCodeSplit: false,
    outDir: "dist/client",
    rolldownOptions: {
      input: {
        dashboard: "src/web/client/dashboard.ts",
        home: "src/web/client/home.ts",
      },
      output: {
        assetFileNames: (asset) => {
          if (asset.names.some((name) => name.endsWith(".css"))) {
            return "assets/site.css";
          }
          // Stable versioned names for the two Latin fonts preloaded in document.ts.
          if (asset.names.includes("geist-latin-wght-normal.woff2")) {
            return "assets/fonts/geist-latin-v6.woff2";
          }
          if (asset.names.includes("geist-mono-latin-wght-normal.woff2")) {
            return "assets/fonts/geist-mono-latin-v6.woff2";
          }
          if (asset.names.some((name) => name.endsWith(".woff2"))) {
            return "assets/fonts/[name]-[hash][extname]";
          }
          return "assets/[name]-[hash][extname]";
        },
        chunkFileNames: "assets/[name]-[hash].js",
        entryFileNames: "assets/[name].js",
      },
    },
  },
});
