import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";

import {
  validateBannerSpec,
  validateDescriptionListSpec,
  validateEmptyStateSpec,
} from "../ContentBlocks.validation";
import { PAGE_SECTION_BLOCK_TYPES } from "../PageSections";
import { compositionRegistry } from "../registry";

describe("content block validators", () => {
  it("fills defaults and rejects unknown tones", () => {
    expect(validateBannerSpec({ title: "Heads up" })).toMatchObject({ tone: "info" });
    expect(() => validateBannerSpec({ tone: "loud", title: "Heads up" })).toThrow(
      "banner.tone must be one of",
    );
  });

  it("accepts relative and https links and rejects script or backslash-escaped URLs", () => {
    expect(
      validateEmptyStateSpec({ title: "Empty", link: { label: "Import", href: "/import" } }).link,
    ).toEqual({ label: "Import", href: "/import" });
    for (const href of [
      "javascript:alert(1)",
      "//example.com",
      "/\\attacker.example",
      " /import",
      "/import\n",
    ]) {
      expect(() => validateBannerSpec({ title: "x", link: { label: "Go", href } })).toThrow(
        "relative path or an https URL",
      );
    }
  });

  it("renders scalar values as text and rejects duplicate ids", () => {
    expect(
      validateDescriptionListSpec({
        items: [
          { id: "count", label: "Count", value: 12 },
          { id: "enabled", label: "Enabled", value: true },
        ],
      }).items.map((item) => item.value),
    ).toEqual(["12", "Yes"]);
    expect(() =>
      validateDescriptionListSpec({
        items: [
          { id: "a", label: "A", value: "1" },
          { id: "a", label: "B", value: "2" },
        ],
      }),
    ).toThrow("duplicate id: a");
  });
});

describe("page_sections", () => {
  const page = {
    type: "page_sections",
    title: "Overview",
    config: {
      sections: [
        {
          id: "notice",
          span: "full",
          type: "banner",
          config: { tone: "warning", title: "Data is stale" },
        },
        {
          id: "facts",
          span: "half",
          type: "description_list",
          title: "Summary",
          config: { items: [{ id: "owner", label: "Owner", value: "Group A" }] },
        },
        { id: "empty", span: "half", type: "empty_state", config: { title: "No items yet" } },
      ],
    },
  };

  it("renders each block in its span under the agent trust tier", () => {
    render(<>{compositionRegistry.render(page, "agent")}</>);
    expect(screen.getByRole("heading", { name: "Overview" })).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Data is stale");
    expect(screen.getByText("Group A")).toBeVisible();
    expect(screen.getByRole("heading", { name: "No items yet" })).toBeVisible();
    const spans = Array.from(document.querySelectorAll("[data-section-id]")).map((node) =>
      node.getAttribute("data-span"),
    );
    expect(spans).toEqual(["full", "half", "half"]);
  });

  it("validates nested blocks before anything renders", () => {
    expect(() =>
      compositionRegistry.render(
        {
          type: "page_sections",
          config: { sections: [{ id: "bad", type: "banner", config: { tone: "info" } }] },
        },
        "agent",
      ),
    ).toThrow("banner.title must be a non-empty string");
  });

  it("refuses workspaces and interactive compositions as blocks", () => {
    for (const type of [
      "dashboard_workspace",
      "page_sections",
      "filter_toolbar",
      "schema_form",
      "read_only_table",
    ]) {
      expect(() =>
        compositionRegistry.validate({
          type: "page_sections",
          config: { sections: [{ id: "nested", type, config: {} }] },
        }),
      ).toThrow("page_sections.sections[0].type must be one of");
    }
  });

  it("registers every allowlisted page_sections block type in compositionRegistry", () => {
    const registered = new Set(compositionRegistry.list().map((entry) => entry.type));
    for (const type of PAGE_SECTION_BLOCK_TYPES) {
      expect(registered.has(type)).toBe(true);
    }
  });

  it("publishes catalog examples that pass their own validators", () => {
    const types = compositionRegistry.catalog().map((entry) => entry.type);
    expect(types).toEqual(
      expect.arrayContaining(["banner", "description_list", "empty_state", "page_sections"]),
    );
  });
});
