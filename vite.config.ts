import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// ogg-opus-decoder can also load a 4 MB speech-enhancing build of its decoder. Nothing here asks for it,
// so it is left out of the build.
const LEFT_OUT = "virtual:opus-ml-left-out";
const withoutOpusMl: Plugin = {
  name: "without-opus-ml",
  enforce: "pre",
  resolveId: (id) => (id === "@wasm-audio-decoders/opus-ml" ? LEFT_OUT : null),
  load: (id) => (id === LEFT_OUT ? "export {};" : null),
};

export default defineConfig({
  // Smoke-build the reusable UI without an HTML entry point or a deployment URL.
  build: {
    lib: {
      entry: "src/index.ts",
      formats: ["es"],
      fileName: "whatsapp",
      cssFileName: "whatsapp",
    },
    rolldownOptions: {
      external: [/^react(?:-dom)?(?:\/|$)/, /^convex(?:\/|$)/, "lucide-react"],
    },
  },
  plugins: [react(), tailwindcss(), withoutOpusMl],
});
