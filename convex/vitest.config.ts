import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Pure tests run in Node; behavioural tests opt into edge-runtime with a file comment.
    environment: "node",
    server: { deps: { inline: ["convex-test"] } },
  },
});
