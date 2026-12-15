// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import * as authAgent from "../src/auth/agent";
import * as authUi from "../src/auth/ui";
import * as canvas from "../src/canvas/index";
import * as canvasChartsAdvanced from "../src/canvas/charts-advanced";
import * as canvasClient from "../src/canvas/client";
import * as canvasMcpApp from "../src/canvas/mcp-app";
import * as canvasProtocol from "../src/canvas/protocol";
import * as canvasServer from "../src/canvas/server";

const distUiEntry = path.resolve(import.meta.dirname, "../dist/ui/index.js");
const distUiGridAdvanced = path.resolve(import.meta.dirname, "../dist/ui/grid-advanced.js");
const distUiStyles = path.resolve(import.meta.dirname, "../dist/ui/styles.css");
const distCanvasEntry = path.resolve(import.meta.dirname, "../dist/canvas/index.js");
const distCanvasChartsAdvanced = path.resolve(
  import.meta.dirname,
  "../dist/canvas/charts-advanced.js",
);
const distCanvasMcpApp = path.resolve(import.meta.dirname, "../dist/canvas/mcp-app.js");

afterEach(() => {
  cleanup();
});

describe("arrusted/canvas and arrusted/auth subpath exports", () => {
  it("exports canvas UI, handoff helpers, memory client, layout helpers, and advanced charts subpath", () => {
    expect(typeof canvas.Canvas).toBe("function");
    expect(typeof canvas.CopySessionButton).toBe("function");
    expect(typeof canvas.formatAgentSessionPrompt).toBe("function");
    expect(
      canvas.formatAgentSessionPrompt({
        sessionId: "sess-123",
        title: "Q3 Comp",
        mcpUrl: "https://app.example.com/starter/api/mcp",
      }),
    ).toBe(
      'Continue Canvas work session "Q3 Comp" (session_id: sess-123) using open_canvas. MCP endpoint: https://app.example.com/starter/api/mcp',
    );
    expect(typeof canvas.createMemoryCanvasClient).toBe("function");
    expect(typeof canvas.parseLayout).toBe("function");
    expect(typeof canvasChartsAdvanced.bootstrapAdvancedCharts).toBe("function");
    expect(typeof canvasMcpApp.readCanvasMcpAppHtml).toBe("function");
  });

  it("exports canvas-host client, server, protocol, and agent-grant auth helpers", () => {
    expect(typeof canvasClient.createCanvasHttpClient).toBe("function");
    expect(typeof canvasServer.createCanvasHost).toBe("function");
    expect(canvasProtocol.draftPaths).toBeDefined();
    expect(typeof authAgent.createSingleOrganizationAuth).toBe("function");
    expect(typeof authAgent.withCanvasFrameCors).toBe("function");
    expect(typeof authAgent.agentResourceMetadata).toBe("function");
    expect(typeof authUi.AgentGrantPage).toBe("function");
    expect(typeof authUi.CanvasDevicePage).toBe("function");
    expect(typeof authUi.createAgentAuthClient).toBe("function");
    expect(typeof authUi.agentAuthClient.signIn.email).toBe("function");
    // oauthProviderClient() registers the oauth2 namespace on the Better Auth client.
    expect(typeof authUi.agentAuthClient.oauth2?.consent).toBe("function");
  });

  it.skipIf(!existsSync(distUiEntry) || !existsSync(distCanvasEntry))(
    "shares ToastProvider context between built dist/ui and dist/canvas and isolates enterprise charts",
    async () => {
      const distUi = await import(distUiEntry);
      const distCanvas = await import(distCanvasEntry);
      const distChartsAdvanced = await import(distCanvasChartsAdvanced);

      expect(typeof distChartsAdvanced.bootstrapAdvancedCharts).toBe("function");
      distChartsAdvanced.bootstrapAdvancedCharts({ allowMissingLicense: true });
      expect(() =>
        distChartsAdvanced.bootstrapAdvancedCharts({ licenseKey: "different-key" }),
      ).toThrow(/already been bootstrapped/u);

      const canvasIndexSource = readFileSync(distCanvasEntry, "utf8");
      expect(canvasIndexSource).not.toContain("ag-charts-enterprise");

      const chartsAdvancedSource = readFileSync(distCanvasChartsAdvanced, "utf8");
      expect(chartsAdvancedSource).toContain('process.env.NODE_ENV === "production"');
      expect(chartsAdvancedSource).toContain("process.env.NEXT_PUBLIC_AG_CHARTS_LICENSE_KEY");

      const distMcpApp = await import(distCanvasMcpApp);
      const html1 = await distMcpApp.readCanvasMcpAppHtml();
      const html2 = await distMcpApp.readCanvasMcpAppHtml();
      expect(html1).toBe(html2);
      expect(html1).toContain("<!doctype html>");
      expect(html1).not.toContain("LicenseManager");
      expect(html1).not.toContain("AllEnterpriseModule");
      expect(Buffer.byteLength(html1, "utf8")).toBeLessThan(4_500_000);

      const memory = distCanvas.createMemoryCanvasClient({
        definition: {
          models: [
            {
              id: "item",
              label: "Item",
              plural_label: "Items",
              title_field: "name",
              fields: [{ id: "name", label: "Name", type: "text" }],
            },
          ],
          change_types: [],
        },
        rows: {},
        drafts: true,
      });

      function Probe() {
        distCanvas.useReview(memory.client, memory.client.drafts, "s1", ["item"]);
        return createElement("div", { "data-testid": "toast-probe" }, "ok");
      }

      const { getByTestId } = render(
        createElement(distUi.ToastProvider, null, createElement(Probe)),
      );
      expect(getByTestId("toast-probe").textContent).toBe("ok");

      const styles = readFileSync(distUiStyles, "utf8");
      expect(styles).toContain(".org-chart-canvas");
      expect(styles).toContain(".relation-graph-frame");

      const gridAdvanced = readFileSync(distUiGridAdvanced, "utf8");
      expect(gridAdvanced).toContain('process.env.NODE_ENV === "production"');
      expect(gridAdvanced).toContain("process.env.NEXT_PUBLIC_AG_GRID_LICENSE_KEY");
    },
  );
});
