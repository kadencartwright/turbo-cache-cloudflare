import { foldkit } from "@foldkit/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// Built into ui/dist, which the Worker serves as static assets on the same
// origin as the API.
export default defineConfig({
  root: import.meta.dirname,
  plugins: [tailwindcss(), foldkit()],
  build: { target: "es2022", sourcemap: false, emptyOutDir: true },
  optimizeDeps: { entries: ["src/entry.ts"] },
});
