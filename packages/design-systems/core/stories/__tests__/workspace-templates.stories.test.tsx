// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ControlledReviewWorkspaceFixture } from "../workspace-templates.fixture";

afterEach(cleanup);

describe("workspace template stories", () => {
  it("maps controlled queue selection to the host-supplied detail", () => {
    render(<ControlledReviewWorkspaceFixture />);
    expect(screen.getByText("Two assumptions changed.")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /Central region/ }));

    expect(screen.getByText("The plan is ready for approval.")).toBeVisible();
    expect(screen.getByText("Morgan")).toBeVisible();
  });
});
