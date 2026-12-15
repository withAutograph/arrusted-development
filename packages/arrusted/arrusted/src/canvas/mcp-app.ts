import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export {
  CANVAS_FRAME_CLIENT_ID,
  CANVAS_RESOURCE_MIME_TYPE,
  CANVAS_RESOURCE_URI,
  type CanvasChat,
  type CanvasFrameConfig,
} from "../../../../canvas-host/mcp-app/resource";

let cachedHtml: string | null | undefined;
let warnedMissing = false;

/**
 * Reads and memoizes the packaged MIT community Canvas MCP App HTML bundle
 * (`assets/mcp-app.html`). Returns `null` (with a one-time warning) when the
 * asset is absent so `createCanvasHost` degrades cleanly to text-only MCP tools
 * instead of failing the MCP endpoint.
 */
export async function readCanvasMcpAppHtml(): Promise<string | null> {
  if (cachedHtml !== undefined) return cachedHtml;
  // Static `new URL(..., import.meta.url)` so Next.js / Vercel NFT file tracing
  // includes assets/mcp-app.html automatically.
  const packagedUrl = new URL("../../assets/mcp-app.html", import.meta.url);
  if (packagedUrl.protocol === "file:") {
    const packaged = fileURLToPath(packagedUrl);
    if (existsSync(packaged)) {
      cachedHtml = readFileSync(packaged, "utf8");
      return cachedHtml;
    }
  }
  if (!warnedMissing) {
    warnedMissing = true;
    // eslint-disable-next-line no-console
    console.warn(
      "[arrusted/canvas/mcp-app] Packaged assets/mcp-app.html was not found; serving MCP tools in text-only mode.",
    );
  }
  cachedHtml = null;
  return null;
}
