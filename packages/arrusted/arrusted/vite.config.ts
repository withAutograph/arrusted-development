import path from "node:path";
import { fileURLToPath } from "node:url";
import { lintDefaults, reactPlugins } from "@autograph/vite-config";
import { defineConfig } from "vite-plus";

const packageRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: packageRoot,
  plugins: reactPlugins(),
  lint: lintDefaults(),
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    environment: "node",
    include: [path.join(packageRoot, "__tests__/**/*.test.{ts,tsx}")],
  },
});
