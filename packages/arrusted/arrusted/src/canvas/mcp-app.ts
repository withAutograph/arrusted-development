import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export {
  CANVAS_FRAME_CLIENT_ID,
  CANVAS_RESOURCE_MIME_TYPE,
  CANVAS_RESOURCE_URI,
  type CanvasChat,
  type CanvasFrameConfig,
} from "../../../../canvas-host/mcp-app/resource";

let cachedHtml: string | undefined;

function resolveMcpAppHtmlPath(): string {
  // Only this packaged path uses a static `new URL(..., import.meta.url)` so
  // Next.js / Vercel NFT file tracing includes assets/mcp-app.html without
  // failing on monorepo-only paths in external npm installs.
  const packagedUrl = new URL("../../assets/mcp-app.html", import.meta.url);
  if (packagedUrl.protocol === "file:") {
    const packaged = fileURLToPath(packagedUrl);
    if (existsSync(packaged)) return packaged;
    const workspaceFallback = path.resolve(
      path.dirname(packaged),
      "../../../canvas-host/dist/mcp-app.html",
    );
    if (existsSync(workspaceFallback)) return workspaceFallback;
  }
  throw new Error(
    "Packaged Canvas MCP App bundle (assets/mcp-app.html) was not found. " +
      "Ensure `arrusted` is built and assets/mcp-app.html is present.",
  );
}

/**
 * Reads and memoizes the packaged MIT community Canvas MCP App HTML bundle
 * (`assets/mcp-app.html`) for serving via `createCanvasHost({ data: { chat: () => ({ html: readCanvasMcpAppHtml, ... }) } })`.
 */
export async function readCanvasMcpAppHtml(): Promise<string> {
  if (cachedHtml === undefined) {
    cachedHtml = readFileSync(resolveMcpAppHtmlPath(), "utf8");
  }
  return cachedHtml;
}
