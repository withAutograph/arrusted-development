import { render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it } from "vite-plus/test";
import {
  Badge,
  ICON_NAMES,
  IconProvider,
  PageTabs,
  StatusPill,
  Surface,
  Tag,
  Typography,
  focusRing,
  useIconMap,
} from "../index";
import * as Icons from "../../icons/index";

describe("geometry tokens and pill style hooks", () => {
  it("wires Tag to --radius-tag", () => {
    render(<Tag label="Engineering" />);
    const tag = screen.getByText("Engineering");
    expect(tag.className).toContain("rounded-[var(--radius-tag)]");
  });

  it("wires focusRing to --focus-ring-width, --focus-ring-color, and --focus-ring-offset", () => {
    expect(focusRing).toContain("var(--focus-ring-width)");
    expect(focusRing).toContain("var(--focus-ring-color)");
    expect(focusRing).toContain("var(--focus-ring-offset)");
  });

  it("wires Typography micro variant to --label-text-transform and --label-letter-spacing", () => {
    render(<Typography variant="micro">Section</Typography>);
    const label = screen.getByText("Section");
    expect(label.className).toContain("var(--label-text-transform)");
    expect(label.className).toContain("var(--label-letter-spacing)");
  });

  it("exposes data-badge and data-tone on Badge and StatusPill for [data-pill-style=outline]", () => {
    render(
      <div data-pill-style="outline">
        <Badge tone="success">Active</Badge>
        <Badge tone="danger" variant="outline">
          Blocked
        </Badge>
        <StatusPill label="Ready" tone="info" />
      </div>,
    );

    const active = screen.getByText("Active");
    expect(active.getAttribute("data-badge")).toBe("soft");
    expect(active.getAttribute("data-tone")).toBe("success");

    const blocked = screen.getByText("Blocked");
    expect(blocked.getAttribute("data-badge")).toBe("outline");
    expect(blocked.getAttribute("data-tone")).toBe("danger");

    const ready = screen.getByText("Ready").closest("[data-badge]");
    expect(ready?.getAttribute("data-badge")).toBe("soft");
    expect(ready?.getAttribute("data-tone")).toBe("info");
  });
});

describe("IconProvider", () => {
  it("renders bundled Heroicons by default and overrides only specified icons", () => {
    const CustomCheck = (props: Icons.IconProps) => <svg data-testid="custom-check" {...props} />;

    render(
      <IconProvider icons={{ Check: CustomCheck }}>
        <Icons.Check className="h-4 w-4" />
        <Icons.Search data-testid="default-search" className="h-4 w-4" />
      </IconProvider>,
    );

    const check = screen.getByTestId("custom-check");
    expect(check.getAttribute("class")).toContain("h-4 w-4");

    const search = screen.getByTestId("default-search");
    expect(search.tagName.toLowerCase()).toBe("svg");
  });

  it("merges nested IconProvider overrides with parent overrides", () => {
    const OuterCheck = (props: Icons.IconProps) => <svg data-testid="outer-check" {...props} />;
    const OuterSearch = (props: Icons.IconProps) => <svg data-testid="outer-search" {...props} />;
    const InnerCheck = (props: Icons.IconProps) => <svg data-testid="inner-check" {...props} />;

    function MapProbe() {
      const map = useIconMap();
      return <span data-testid="keys">{Object.keys(map).sort().join(",")}</span>;
    }

    render(
      <IconProvider icons={{ Check: OuterCheck, Search: OuterSearch }}>
        <IconProvider icons={{ Check: InnerCheck }}>
          <Icons.Check />
          <Icons.Search />
          <MapProbe />
        </IconProvider>
      </IconProvider>,
    );

    expect(screen.getByTestId("inner-check")).toBeTruthy();
    expect(screen.getByTestId("outer-search")).toBeTruthy();
    expect(screen.getByTestId("keys").textContent).toBe("Check,Search");
  });

  it("wires Surface and Badge to --border-width-default and PageTabs indicator to --border-width-emphasis", () => {
    const { container } = render(
      <div>
        <Surface data-testid="surface">Content</Surface>
        <Badge>Pill</Badge>
        <PageTabs
          value="a"
          options={[
            { id: "a", label: "Tab A" },
            { id: "b", label: "Tab B" },
          ]}
          onChange={() => {}}
        />
      </div>,
    );
    expect(screen.getByTestId("surface").className).toContain("var(--border-width-default)");
    expect(screen.getByText("Pill").className).toContain("var(--border-width-default)");
    const indicator = container.querySelector('nav [aria-hidden="true"]') as HTMLElement | null;
    expect(indicator?.style.height).toBe("var(--border-width-emphasis)");
  });

  it("forwards refs to default Heroicons and keeps Icons barrel strictly icon components", () => {
    const ref = createRef<SVGSVGElement>();
    render(<Icons.Close ref={ref} />);
    expect(ref.current).toBeInstanceOf(SVGSVGElement);

    const exportedNames = Object.keys(Icons).sort();
    expect(exportedNames).toEqual([...ICON_NAMES].sort());
    for (const name of ICON_NAMES) {
      expect(Icons[name]).toBeDefined();
    }
  });
});
