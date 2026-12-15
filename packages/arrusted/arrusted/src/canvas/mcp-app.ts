import { readFileSync } from "node:fs";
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
 * (`assets/mcp-app.html`) via a static `new URL(..., import.meta.url)` asset
 * reference so Next.js / Turbopack emits and traces it automatically. Returns
 * `null` (with a one-time warning) when the asset is absent so
 * `createCanvasHost` degrades cleanly to text-only MCP tools instead of
 * failing the MCP endpoint.
 */
export async function readCanvasMcpAppHtml(): Promise<string | null> {
  if (cachedHtml !== undefined) return cachedHtml;
  try {
    cachedHtml = readFileSync(
      fileURLToPath(new URL("../../assets/mcp-app.html", import.meta.url).href),
      "utf8",
    );
    return cachedHtml;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") {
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
    // eslint-disable-next-line no-console
    console.warn("[arrusted/canvas/mcp-app] Failed to read packaged assets/mcp-app.html:", err);
    return null;
  }
}
