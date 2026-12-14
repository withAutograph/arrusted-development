// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import * as canvas from "../src/canvas/index";
import * as canvasClient from "../src/canvas/client";
import * as canvasProtocol from "../src/canvas/protocol";
import * as canvasServer from "../src/canvas/server";

const distUiEntry = path.resolve(import.meta.dirname, "../dist/ui/index.js");
const distUiGridAdvanced = path.resolve(import.meta.dirname, "../dist/ui/grid-advanced.js");
const distUiStyles = path.resolve(import.meta.dirname, "../dist/ui/styles.css");
const distCanvasEntry = path.resolve(import.meta.dirname, "../dist/canvas/index.js");

afterEach(() => {
  cleanup();
});

describe("arrusted/canvas subpath exports", () => {
  it("exports canvas UI, chart bootstrap, memory client, and layout helpers", () => {
    expect(typeof canvas.Canvas).toBe("function");
    expect(typeof canvas.bootstrapAgCharts).toBe("function");
    expect(typeof canvas.createMemoryCanvasClient).toBe("function");
    expect(typeof canvas.parseLayout).toBe("function");
  });

  it("exports canvas-host client, server, and protocol helpers", () => {
    expect(typeof canvasClient.createCanvasHttpClient).toBe("function");
    expect(typeof canvasServer.createCanvasHost).toBe("function");
    expect(canvasProtocol.draftPaths).toBeDefined();
  });

  it.skipIf(!existsSync(distUiEntry) || !existsSync(distCanvasEntry))(
    "shares ToastProvider context between built dist/ui and dist/canvas and exposes bootstrapAgCharts",
    async () => {
      const distUi = await import(distUiEntry);
      const distCanvas = await import(distCanvasEntry);

      expect(typeof distCanvas.bootstrapAgCharts).toBe("function");
      distCanvas.bootstrapAgCharts({ allowMissingLicense: true });
      expect(() => distCanvas.bootstrapAgCharts({ licenseKey: "different-key" })).toThrow(
        /already been bootstrapped/u,
      );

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
