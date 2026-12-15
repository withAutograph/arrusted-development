import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const distCanvasMcpApp = path.resolve(import.meta.dirname, "../dist/canvas/mcp-app.js");

describe("arrusted/canvas/mcp-app packaged bundle", () => {
  it.skipIf(!existsSync(distCanvasMcpApp))(
    "reads and memoizes the MIT community mcp-app.html bundle from dist",
    async () => {
      const distMcpApp = await import(distCanvasMcpApp);
      const html1 = await distMcpApp.readCanvasMcpAppHtml();
      const html2 = await distMcpApp.readCanvasMcpAppHtml();
      expect(html1).toBe(html2);
      expect(html1).toContain("<!doctype html>");
      expect(html1).not.toContain("LicenseManager");
      expect(html1).not.toContain("AllEnterpriseModule");
      expect(Buffer.byteLength(html1, "utf8")).toBeLessThan(4_500_000);
    },
  );
});
