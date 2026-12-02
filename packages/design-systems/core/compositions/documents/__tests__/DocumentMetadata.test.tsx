// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { DocumentCard } from "../DocumentCard";

afterEach(cleanup);

const requiredProps = {
  title: "Item Alpha",
  type: "PDF",
  date: "2026-09-15",
  status: "Ready",
};

describe("DocumentCard PDF metadata", () => {
  it("keeps the existing card content when metadata is missing", () => {
    render(<DocumentCard {...requiredProps} />);

    expect(screen.getByRole("heading", { name: "Item Alpha" })).toBeVisible();
    expect(screen.getByText("PDF · 2026-09-15")).toBeVisible();
    expect(screen.queryByText("Details")).toBeNull();
  });

  it("shows valid compact facts and omits blank detail values", () => {
    render(
      <DocumentCard
        {...requiredProps}
        metadata={{ pageCount: 1, fileSizeBytes: 2_450_000, author: "  " }}
      />,
    );

    expect(screen.getByText("1")).toBeVisible();
    expect(screen.getByText("2.5 MB")).toBeVisible();
    expect(screen.queryByText("Details")).toBeNull();
  });

  it("reveals full host-supplied details in an accessible description list", async () => {
    render(
      <DocumentCard
        {...requiredProps}
        metadata={{
          author: "Risk Operations",
          subject: "Renewal review",
          createdAt: "September 10, 2026",
          modifiedAt: "September 15, 2026",
        }}
      />,
    );

    const disclosure = screen.getByText("Details").closest("details");
    expect(disclosure).not.toBeNull();
    expect(disclosure).not.toHaveAttribute("open");

    await userEvent.click(screen.getByText("Details"));

    expect(disclosure).toHaveAttribute("open");
    const list = disclosure?.querySelector("dl");
    expect(list).not.toBeNull();
    expect(within(list as HTMLElement).getByText("Author").tagName).toBe("DT");
    expect(within(list as HTMLElement).getByText("Risk Operations").tagName).toBe("DD");
    expect(within(list as HTMLElement).getByText("Renewal review")).toBeVisible();
    expect(within(list as HTMLElement).getByText("September 10, 2026")).toBeVisible();
    expect(within(list as HTMLElement).getByText("September 15, 2026")).toBeVisible();
  });

  it.each([
    ["zero pages", { pageCount: 0 }],
    ["fractional pages", { pageCount: 1.5 }],
    ["NaN pages", { pageCount: Number.NaN }],
    ["infinite pages", { pageCount: Number.POSITIVE_INFINITY }],
    ["negative size", { fileSizeBytes: -1 }],
    ["fractional size", { fileSizeBytes: 1.5 }],
    ["NaN size", { fileSizeBytes: Number.NaN }],
    ["infinite size", { fileSizeBytes: Number.POSITIVE_INFINITY }],
  ])("omits invalid %s", (_label, metadata) => {
    const { container } = render(<DocumentCard {...requiredProps} metadata={metadata} />);

    expect(container.querySelector("dl")).toBeNull();
    expect(screen.queryByText("Details")).toBeNull();
  });

  it("renders hostile metadata as plain text", async () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const { container } = render(
      <DocumentCard {...requiredProps} metadata={{ author: hostile, subject: "A".repeat(200) }} />,
    );

    await userEvent.click(screen.getByText("Details"));

    expect(screen.getByText(hostile)).toBeVisible();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("A".repeat(200))).toHaveClass("break-words");
  });
});
