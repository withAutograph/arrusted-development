import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { Breadcrumbs } from "../Breadcrumbs";

afterEach(cleanup);

const renderLink = ({ label, href }: { label: string; href: string }) => <a href={href}>{label}</a>;

describe("Breadcrumbs", () => {
  it("links every crumb except the one you are standing on", () => {
    render(
      <Breadcrumbs
        entries={[{ label: "Review queue", href: "/review" }, { label: "Current item" }]}
        renderLink={renderLink}
      />,
    );
    expect(screen.getByRole("link", { name: "Review queue" })).toHaveAttribute("href", "/review");
    // A link to where you already are is a promise the app cannot keep.
    expect(screen.queryByRole("link", { name: "Current item" })).toBeNull();
  });

  it("marks the current page for assistive technology", () => {
    render(
      <Breadcrumbs
        entries={[{ label: "Review queue", href: "/review" }, { label: "Current item" }]}
        renderLink={renderLink}
      />,
    );
    expect(screen.getByText("Current item")).toHaveAttribute("aria-current", "page");
  });

  it("does not link a crumb that was given no destination", () => {
    render(
      <Breadcrumbs
        entries={[{ label: "Archived" }, { label: "Review queue", href: "/x" }, { label: "Here" }]}
        renderLink={renderLink}
      />,
    );
    expect(screen.queryByRole("link", { name: "Archived" })).toBeNull();
    expect(screen.getByRole("link", { name: "Review queue" })).toBeTruthy();
  });

  it("renders nothing when there is nowhere to go back to", () => {
    // One crumb is just the page title, which the page header already states.
    const { container } = render(
      <Breadcrumbs entries={[{ label: "Review queue" }]} renderLink={renderLink} />,
    );
    expect(container.querySelector("[data-breadcrumbs]")).toBeNull();
  });

  it("hides the separators from the accessible name", () => {
    render(
      <Breadcrumbs
        entries={[{ label: "Review queue", href: "/review" }, { label: "Current item" }]}
        renderLink={renderLink}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(nav.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1);
  });

  it("collapses middle link entries into an overflow menu when maxVisible is set", async () => {
    const user = userEvent.setup();
    render(
      <Breadcrumbs
        maxVisible={3}
        entries={[
          { label: "Home", href: "/" },
          { label: "Section", href: "/section" },
          { label: "Group", href: "/section/group" },
          { label: "Current item" },
        ]}
        renderLink={renderLink}
      />,
    );
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
    expect(screen.queryByRole("link", { name: "Section" })).toBeNull();
    expect(screen.getByText("Current item")).toHaveAttribute("aria-current", "page");

    const trigger = screen.getByRole("button", { name: "Show 2 hidden items" });
    await user.click(trigger);
    expect(screen.getByRole("link", { name: "Section" })).toHaveAttribute("href", "/section");
    expect(screen.getByRole("link", { name: "Group" })).toHaveAttribute("href", "/section/group");
  });

  it("normalizes fractional maxVisible and avoids key collision with entry id 'menu'", () => {
    render(
      <Breadcrumbs
        maxVisible={3.5}
        entries={[
          { id: "menu", label: "Home", href: "/" },
          { id: "b", label: "Section", href: "/section" },
          { id: "c", label: "Group", href: "/section/group" },
          { id: "d", label: "Current item" },
        ]}
        renderLink={renderLink}
      />,
    );
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("button", { name: "Show 2 hidden items" })).toBeTruthy();
    expect(screen.getByText("Current item")).toHaveAttribute("aria-current", "page");
  });
});
