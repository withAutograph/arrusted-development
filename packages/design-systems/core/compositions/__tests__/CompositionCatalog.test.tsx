import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { compositionRegistry } from "../registry";
import { CompositionRegistry, requireObject, requireString } from "../spec";

function fixture() {
  const registry = new CompositionRegistry();
  registry.register({
    type: "example",
    description: "Example composition",
    validate(value: unknown) {
      const input = requireObject(value, "example");
      return { label: requireString(input.label, "label") };
    },
    render: ({ spec }) => spec.config.label,
    capabilities: {
      importName: "Example",
      description: "Supply a label from host data.",
      interactions: [],
      example: { type: "example", config: { label: "Review" } },
    },
  });
  return registry;
}

describe("composition discovery", () => {
  it("provides a JSON example that renders through the same agent boundary", () => {
    const registry = fixture();
    const [entry] = JSON.parse(JSON.stringify(registry.catalog()));
    expect(entry.importPath).toBe("@autograph/compositions");
    expect(entry).not.toHaveProperty("knownConsumers");
    expect(entry).not.toHaveProperty("tests");
    expect(entry).not.toHaveProperty("storyId");
    expect(registry.render(entry.example, "agent")).toBe("Review");
  });

  it.each([() => {}, Symbol("action"), 1n, Infinity, new Date()])(
    "rejects non-JSON input before validators can discard it",
    (unsafe) => {
      expect(() =>
        fixture().render({ type: "example", config: { label: "Review", unsafe } }, "agent"),
      ).toThrow();
    },
  );

  it("rejects cyclic specs within the depth bound", () => {
    const config: Record<string, unknown> = { label: "Review" };
    config.self = config;
    expect(() => fixture().render({ type: "example", config }, "saved_view")).toThrow(/depth/);
  });

  it.each(compositionRegistry.list().map((item) => item.type))(
    "renders the JSON catalog example for %s at the agent boundary",
    (type) => {
      const entry = compositionRegistry.catalog().find((item) => item.type === type);
      expect(entry?.example).toBeDefined();
      const example = JSON.parse(JSON.stringify(entry!.example));
      const markup = renderToStaticMarkup(compositionRegistry.render(example, "agent"));
      expect(markup.length).toBeGreaterThan(0);
      if (example.config.title) expect(markup).toContain(example.config.title);
    },
  );
});
