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
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith(".css"))
            ? "assets/site.css"
            : "assets/[name]-[hash][extname]",
        chunkFileNames: "assets/[name]-[hash].js",
        entryFileNames: "assets/[name].js",
      },
    },
  },
});
