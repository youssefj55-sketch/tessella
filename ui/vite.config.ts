import { defineConfig } from "vitest/config";

// Tauri serves the built files itself; the dev server is only used by `cargo tauri dev`.
export default defineConfig({
  clearScreen: false,
  // tests/themes.test.ts reads docs/THEMES.md, one level up.
  server: { port: 5173, strictPort: true, fs: { allow: [".."] } },
  build: {
    target: "safari16",
    sourcemap: false,
    chunkSizeWarningLimit: 4000,
  },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    // tests/themes.test.ts reads the stylesheet as text (?raw).
    css: { include: [/styles\.css/] },
    coverage: { include: ["src/**/*.ts"], reporter: ["text-summary", "json-summary"] },
  },
});
