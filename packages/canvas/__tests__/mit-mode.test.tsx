// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { DataDefinition } from "@autograph/generated-app-runtime/data";
import {
  isAdvancedGridBootstrapped,
  isBasicGridBootstrapped,
  resetGridBootstrapForTesting,
} from "@modules/editable-grid/grid-state";

import { ChartUnit } from "../chart-unit";
import { isEnterpriseChartKind } from "../chart-spec";
import { GridUnit } from "../grid-unit";
import { createMemoryCanvasClient } from "../memory-client";
import { createSelectionStore } from "../selection";
import { useCanvasSession } from "../use-canvas-session";

const definition: DataDefinition = {
  formatVersion: 1,
  appId: "mit-mode-test",
  schemaVersion: "1",
  models: [
    {
      id: "person",
      name: "Person",
      fields: [
        {
          id: "full_name",
          name: "full_name",
          label: "Full name",
          type: "text",
          required: true,
          readOnly: false,
        },
        {
          id: "employee_ref",
          name: "employee_ref",
          label: "Employee Ref",
          type: "text",
          is_unique: true,
          required: false,
          readOnly: false,
        },
        { id: "team", name: "team", label: "Team", type: "text", required: false, readOnly: false },
        { id: "pay", name: "pay", label: "Pay", type: "number", required: false, readOnly: false },
        { id: "low", name: "low", label: "Low", type: "number", required: false, readOnly: false },
        {
          id: "high",
          name: "high",
          label: "High",
          type: "number",
          required: false,
          readOnly: false,
        },
      ],
      relations: [],
    },
  ],
};

afterEach(() => {
  cleanup();
  resetGridBootstrapForTesting();
});

describe("MIT community mode in Canvas units", () => {
  it("auto-bootstraps basic grid in GridUnit without AG Grid #272 and keeps key columns visible", async () => {
    expect(isAdvancedGridBootstrapped()).toBe(false);
    expect(isBasicGridBootstrapped()).toBe(false);

    const sessionId = "00000000-0000-4000-8000-000000000099";
    const { client } = createMemoryCanvasClient({
      definition,
      rows: {
        person: [
          {
            id: "00000000-0000-4000-8000-000000000001",
            values: {
              full_name: { type: "text", value: "Ada Lovelace" },
              employee_ref: { type: "text", value: "EMP-001" },
              team: { type: "text", value: "Core" },
              pay: { type: "number", value: "150" },
              low: { type: "number", value: "120" },
              high: { type: "number", value: "180" },
            },
          },
        ],
      },
      session: { id: sessionId, title: "MIT", as_of: "2026-10-01" },
    });
    const selection = createSelectionStore(definition);

    function Harness() {
      const session = useCanvasSession(client, sessionId);
      if (session.status !== "ready") return null;
      return (
        <div style={{ width: 1200, height: 600 }}>
          <GridUnit
            client={client}
            modelId="person"
            selection={selection}
            session={session}
            unitId="g1"
          />
        </div>
      );
    }

    const { container } = render(<Harness />);
    await waitFor(() => {
      expect(isBasicGridBootstrapped()).toBe(true);
      expect(isAdvancedGridBootstrapped()).toBe(false);
      expect(container.querySelector('[data-grid-analytics="basic"]')).not.toBeNull();
    });
    // Key column ("Employee Ref") stays visible in MIT basic mode where no Columns panel exists.
    await screen.findByText("Employee Ref");
    expect(container.querySelector('[col-id="employee_ref"]')).not.toBeNull();
    await screen.findByText("EMP-001");
  });

  it("guards Enterprise-only chart kinds (heatmap, range) with a badge without querying data", () => {
    expect(isEnterpriseChartKind("heatmap")).toBe(true);
    expect(isEnterpriseChartKind("range")).toBe(true);
    expect(isEnterpriseChartKind("breakdown")).toBe(false);
    expect(isEnterpriseChartKind("donut")).toBe(false);
    expect(isEnterpriseChartKind("stacked_timeline")).toBe(false);

    const sessionId = "00000000-0000-4000-8000-000000000098";
    const { client } = createMemoryCanvasClient({
      definition,
      rows: { person: [] },
      session: { id: sessionId, title: "MIT", as_of: "2026-10-01" },
    });
    const listSpy = vi.spyOn(client.data, "list");
    const aggSpy = vi.spyOn(client.data, "aggregate");
    const selection = createSelectionStore(definition);
    const session = {
      session: { id: sessionId, as_of: "2026-10-01" },
      revision: 1,
      generation: 0,
    };

    const { rerender } = render(
      <ChartUnit
        client={client}
        config={{
          kind: "heatmap",
          model_id: "person",
          group_by: "team",
          series_by: "full_name",
          metric: { fn: "count" },
        }}
        selection={selection}
        session={session}
        unitId="c1"
      />,
    );
    expect(screen.getByText("Enterprise")).toBeInTheDocument();
    expect(screen.getByText(/heatmap chart requires AG Charts Enterprise/u)).toBeInTheDocument();

    rerender(
      <ChartUnit
        client={client}
        config={{
          kind: "range",
          model_id: "person",
          group_by: "team",
          value: "pay",
          low: "low",
          high: "high",
        }}
        selection={selection}
        session={session}
        unitId="c2"
      />,
    );
    expect(screen.getByText("Enterprise")).toBeInTheDocument();
    expect(screen.getByText(/range chart requires AG Charts Enterprise/u)).toBeInTheDocument();
    expect(listSpy).not.toHaveBeenCalled();
    expect(aggSpy).not.toHaveBeenCalled();
  });
});
