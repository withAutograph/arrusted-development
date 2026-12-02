import { describe, expect, it } from "vite-plus/test";

import { CompositionRegistry } from "../../spec";
import { validateRelationNavigatorSpec } from "../RelationNavigator.validation";
import { graph } from "./fixtures";

function withRecords(records: unknown[], extra: Record<string, unknown> = {}) {
  return { rootId: "a", records, ...extra };
}

describe("relation_navigator validator", () => {
  it("accepts a graph and fills empty fields and relations", () => {
    const config = validateRelationNavigatorSpec({
      rootId: "a",
      records: [
        { id: "a", type: "Group", title: "Group A", fields: [{ label: "Count", value: 3 }] },
      ],
    });
    expect(config.records[0]).toMatchObject({
      fields: [{ id: "field-0", label: "Count", value: "3" }],
      relations: [],
    });
    expect(validateRelationNavigatorSpec(graph).records).toHaveLength(4);
  });

  it("rejects duplicate record ids, field ids, relation names and targets", () => {
    const a = { id: "a", type: "Group", title: "Group A" };
    expect(() => validateRelationNavigatorSpec(withRecords([a, a]))).toThrow("duplicate id: a");
    expect(() =>
      validateRelationNavigatorSpec(
        withRecords([
          {
            ...a,
            fields: [
              { id: "x", label: "X", value: "1" },
              { id: "x", label: "Y", value: "2" },
            ],
          },
        ]),
      ),
    ).toThrow("fields contains duplicate id: x");
    const b = { id: "b", type: "Item", title: "Item Beta" };
    expect(() =>
      validateRelationNavigatorSpec(
        withRecords([
          {
            ...a,
            relations: [
              { name: "Items", recordIds: ["b"] },
              { name: "Items", recordIds: ["b"] },
            ],
          },
          b,
        ]),
      ),
    ).toThrow("duplicate name: Items");
    expect(() =>
      validateRelationNavigatorSpec(
        withRecords([{ ...a, relations: [{ name: "Items", recordIds: ["b", "b"] }] }, b]),
      ),
    ).toThrow("recordIds contains duplicate id: b");
  });

  it("rejects unknown references, self links and an unknown root", () => {
    expect(() =>
      validateRelationNavigatorSpec(
        withRecords([
          { id: "a", type: "Group", title: "A", relations: [{ name: "Items", recordIds: ["z"] }] },
        ]),
      ),
    ).toThrow("references unknown record: z");
    expect(() =>
      validateRelationNavigatorSpec(
        withRecords([
          { id: "a", type: "Group", title: "A", relations: [{ name: "Self", recordIds: ["a"] }] },
        ]),
      ),
    ).toThrow("must not link record a to itself");
    expect(() => validateRelationNavigatorSpec({ ...graph, rootId: "missing" })).toThrow(
      "rootId references unknown record: missing",
    );
  });

  it("requires string types and scalar field values", () => {
    expect(() =>
      validateRelationNavigatorSpec(withRecords([{ id: "a", type: 4, title: "A" }])),
    ).toThrow("records[0].type must be a non-empty string");
    expect(() =>
      validateRelationNavigatorSpec(
        withRecords([
          { id: "a", type: "Group", title: "A", fields: [{ label: "X", value: { nested: 1 } }] },
        ]),
      ),
    ).toThrow("fields[0].value must be a string, number, or boolean");
  });

  it("accepts an initial path that follows relations and rejects one that does not", () => {
    expect(
      validateRelationNavigatorSpec({ ...graph, initialPath: ["group-a", "item-alpha", "tier-1"] })
        .initialPath,
    ).toEqual(["group-a", "item-alpha", "tier-1"]);
    expect(() => validateRelationNavigatorSpec({ ...graph, initialPath: ["item-alpha"] })).toThrow(
      "initialPath must start with rootId",
    );
    expect(() =>
      validateRelationNavigatorSpec({ ...graph, initialPath: ["group-a", "tier-1"] }),
    ).toThrow("step tier-1 is not related to group-a");
    expect(() =>
      validateRelationNavigatorSpec({
        ...graph,
        initialPath: ["group-a", "item-alpha", "group-a"],
      }),
    ).toThrow("initialPath repeats record: group-a");
  });

  it("caps records and applies the agent trust limits through the registry", () => {
    const many = Array.from({ length: 101 }, (_, index) => ({
      id: `r${index}`,
      type: "Item",
      title: `Item ${index}`,
    }));
    expect(() => validateRelationNavigatorSpec({ rootId: "r0", records: many })).toThrow(
      "at most 100 records",
    );

    const registry = new CompositionRegistry();
    registry.register({
      type: "relation_navigator",
      description: "test",
      validate: validateRelationNavigatorSpec,
      render: () => null,
    });
    const longTitle = "x".repeat(10_001);
    expect(() =>
      registry.render(
        {
          type: "relation_navigator",
          config: { rootId: "a", records: [{ id: "a", type: "Group", title: longTitle }] },
        },
        "agent",
      ),
    ).toThrow("maximum string length");
    const wideGroup = Array.from({ length: 101 }, (_, index) => `r${index}`);
    expect(() =>
      registry.render(
        {
          type: "relation_navigator",
          config: {
            rootId: "a",
            records: [
              {
                id: "a",
                type: "Group",
                title: "A",
                relations: [{ name: "All", recordIds: wideGroup }],
              },
            ],
          },
        },
        "agent",
      ),
    ).toThrow("maximum array length");
  });
});
