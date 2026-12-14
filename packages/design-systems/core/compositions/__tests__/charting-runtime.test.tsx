// @vitest-environment jsdom

import { render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { expect, it, vi } from "vite-plus/test";

const community = vi.hoisted(() => ({
  AllCommunityModule: { moduleName: "all-community" },
  ModuleRegistry: { registerModules: vi.fn() },
}));
const enterprise = vi.hoisted(() => ({
  AllEnterpriseModule: { moduleName: "all-enterprise" },
  LicenseManager: { setLicenseKey: vi.fn() },
  ModuleRegistry: { registerModules: vi.fn() },
}));
vi.mock("ag-charts-community", () => community);
vi.mock("ag-charts-enterprise", () => enterprise);
vi.mock("ag-charts-react", () => ({
  AgCharts: (props: { options: { title?: { text?: string } } }) => (
    <div data-testid="ag-charts">{props.options.title?.text}</div>
  ),
}));

import { AgChartsHost } from "../charting/runtime";
import { bootstrapAdvancedCharts } from "../charting/charts-advanced";

it("registers MIT community modules once by default and gates enterprise charts until bootstrapped", async () => {
  const options = { title: { text: "Spread" } } as never;

  const enterpriseBefore = render(
    <AgChartsHost options={options} label="heatmap" height={120} requiresEnterprise />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent("arrusted/canvas/charts-advanced");
  enterpriseBefore.unmount();

  const { rerender } = render(<AgChartsHost options={options} label="spread" height={120} />);
  await waitFor(() => expect(screen.getByTestId("ag-charts")).toHaveTextContent("Spread"));
  rerender(<AgChartsHost options={options} label="spread" height={160} />);

  expect(community.ModuleRegistry.registerModules).toHaveBeenCalledTimes(1);
  expect(community.ModuleRegistry.registerModules).toHaveBeenCalledWith([
    community.AllCommunityModule,
  ]);
  expect(enterprise.LicenseManager.setLicenseKey).not.toHaveBeenCalled();

  bootstrapAdvancedCharts({ licenseKey: "key-a" });
  expect(enterprise.LicenseManager.setLicenseKey).toHaveBeenCalledWith("key-a");
  expect(enterprise.ModuleRegistry.registerModules).toHaveBeenCalledTimes(1);
  expect(enterprise.ModuleRegistry.registerModules).toHaveBeenCalledWith([
    enterprise.AllEnterpriseModule,
  ]);

  rerender(<AgChartsHost options={options} label="heatmap" height={120} requiresEnterprise />);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByTestId("ag-charts")).toHaveTextContent("Spread");
});
