import { describe, expect, it } from "vite-plus/test";

import { CompositionRegistry } from "../../spec";
import { isSafeSpecHref } from "../../validation-helpers";
import { validateDocumentGeneratorSpec } from "../DocumentGenerator.validation";
import { validateDocumentViewSpec } from "../DocumentView.validation";

const documentConfig = {
  title: "Services agreement",
  eyebrow: "Agreement",
  status: { label: "Draft", tone: "warning" },
  metadata: [
    { id: "client", label: "Client", value: "Acme" },
    { id: "term", label: "Term", value: 12 },
  ],
  body: "## Scope\n\nSee the [schedule](/documents/schedule) and [terms](https://example.com/terms).",
  signatures: [
    { id: "acme", role: "For Acme", name: "A. Example", signedOn: "2026-09-01" },
    { id: "beta", role: "For Beta Corp" },
  ],
};

const generatorConfig = {
  template: "Agreement between {{client_name}} and Beta Corp from {{start_date}}.",
  fields: [
    { id: "client_name", label: "Client name", type: "text", required: true, value: "Acme" },
    { id: "start_date", label: "Start date", type: "date", value: "2026-10-01" },
    { id: "fee", label: "Fee", type: "currency", currency: "EUR", fractionDigits: 0, value: 900 },
    {
      id: "tier",
      label: "Tier",
      type: "select",
      options: [{ value: "standard", label: "Standard" }],
      value: "standard",
    },
  ],
  document: { title: "Services agreement", signatures: [{ id: "acme", role: "For Acme" }] },
  actions: [
    { id: "generate", label: "Generate", intent: "primary" },
    { id: "copy", label: "Copy Markdown", requiresComplete: false },
  ],
  locale: "en-us",
};

describe("validateDocumentViewSpec", () => {
  it("accepts a document with metadata, status and signatures", () => {
    const spec = validateDocumentViewSpec(documentConfig);
    expect(spec.status).toEqual({ label: "Draft", tone: "warning" });
    expect(spec.metadata[1]).toEqual({ id: "term", label: "Term", value: "12" });
    expect(spec.signatures).toHaveLength(2);
  });

  it.each([
    ["a missing title", { ...documentConfig, title: "" }, /title must be a non-empty string/],
    ["a missing body", { ...documentConfig, body: undefined }, /body must be a non-empty string/],
    [
      "duplicate metadata ids",
      {
        ...documentConfig,
        metadata: [
          { id: "a", label: "A", value: "1" },
          { id: "a", label: "B", value: "2" },
        ],
      },
      /duplicate id: a/,
    ],
    [
      "duplicate signature ids",
      {
        ...documentConfig,
        signatures: [
          { id: "s", role: "One" },
          { id: "s", role: "Two" },
        ],
      },
      /duplicate id: s/,
    ],
    ["raw HTML", { ...documentConfig, body: "<script>alert(1)</script>" }, /raw HTML/],
    ["a script link", { ...documentConfig, body: "[x](javascript:alert(1))" }, /links must be/],
    ["an http link", { ...documentConfig, body: "[x](http://example.com)" }, /links must be/],
    ["a protocol-relative link", { ...documentConfig, body: "[x](//evil.test)" }, /links must be/],
    ["a mailto link", { ...documentConfig, body: "[x](mailto:a@example.com)" }, /links must be/],
    [
      "an unsafe reference link",
      { ...documentConfig, body: "[x][ref]\n\n[ref]: javascript:alert(1)" },
      /links must be/,
    ],
    [
      "a bad signature date",
      { ...documentConfig, signatures: [{ id: "s", role: "One", signedOn: "2026-02-30" }] },
      /YYYY-MM-DD/,
    ],
    ["an unknown tone", { ...documentConfig, status: { label: "X", tone: "pink" } }, /tone/],
    ["a bad locale", { ...documentConfig, locale: "not a locale" }, /BCP 47/],
  ])("rejects %s", (_name, config, message) => {
    expect(() => validateDocumentViewSpec(config)).toThrow(message);
  });
});

describe("isSafeSpecHref", () => {
  it("accepts relative and https targets only", () => {
    expect(isSafeSpecHref("/a")).toBe(true);
    expect(isSafeSpecHref("#section")).toBe(true);
    expect(isSafeSpecHref("?tab=terms")).toBe(true);
    expect(isSafeSpecHref("https://example.com")).toBe(true);
    expect(isSafeSpecHref("//example.com")).toBe(false);
    expect(isSafeSpecHref("/\\example.com")).toBe(false);
    expect(isSafeSpecHref("http://example.com")).toBe(false);
    expect(isSafeSpecHref("https://example.com\\@evil.test")).toBe(false);
    expect(isSafeSpecHref("relative/path")).toBe(false);
  });
});

describe("validateDocumentGeneratorSpec", () => {
  it("accepts typed fields, header and actions", () => {
    const spec = validateDocumentGeneratorSpec(generatorConfig);
    expect(spec.fields.map((field) => field.type)).toEqual(["text", "date", "currency", "select"]);
    expect(spec.actions).toEqual([
      { id: "generate", label: "Generate", intent: "primary", requiresComplete: true },
      { id: "copy", label: "Copy Markdown", intent: "secondary", requiresComplete: false },
    ]);
    expect(spec.locale).toBe("en-US");
  });

  const field = (overrides: Record<string, unknown>) => ({
    ...generatorConfig,
    fields: [
      ...generatorConfig.fields.filter((item) => item.id !== "client_name"),
      { id: "client_name", label: "Client name", type: "text", ...overrides },
    ],
  });

  it.each([
    [
      "an undeclared token",
      { ...generatorConfig, template: "Hello {{nobody}}" },
      /undeclared fields: nobody/,
    ],
    [
      "a token inside a link target",
      { ...generatorConfig, template: "[Portal](https://example.com/{{client_name}})" },
      /inside a link/,
    ],
    [
      "a token inside link text",
      { ...generatorConfig, template: "[{{client_name}}](/clients)" },
      /inside a link/,
    ],
    [
      "raw HTML in the template",
      { ...generatorConfig, template: "<b>{{client_name}}</b>" },
      /raw HTML/,
    ],
    [
      "duplicate field ids",
      {
        ...generatorConfig,
        fields: [...generatorConfig.fields, { id: "tier", label: "Again", type: "text" }],
      },
      /duplicate id: tier/,
    ],
    ["an unsafe field id", field({ id: "client-name" }), /must start with a letter/],
    ["an unknown field type", field({ type: "html" }), /type must be one of/],
    ["currency on a text field", field({ currency: "USD" }), /only valid for currency/],
    ["options on a text field", field({ options: [] }), /only valid for select/],
    ["a number value on a text field", field({ value: 3 }), /must be a string/],
    [
      "a string value on a currency field",
      field({ type: "currency", value: "900" }),
      /finite number/,
    ],
    ["a bad currency code", field({ type: "currency", currency: "usd" }), /ISO 4217/],
    ["a bad date value", field({ type: "date", value: "10/01/2026" }), /YYYY-MM-DD/],
    [
      "a select value outside the options",
      field({ type: "select", options: [{ value: "a", label: "A" }], value: "b" }),
      /configured select options/,
    ],
    [
      "duplicate action ids",
      {
        ...generatorConfig,
        actions: [
          { id: "go", label: "Go" },
          { id: "go", label: "Again" },
        ],
      },
      /duplicate id: go/,
    ],
    ["no fields", { ...generatorConfig, fields: [], template: "Plain." }, /must not be empty/],
    ["a missing document header", { ...generatorConfig, document: undefined }, /must be an object/],
  ])("rejects %s", (_name, config, message) => {
    expect(() => validateDocumentGeneratorSpec(config)).toThrow(message);
  });

  it("allows arbitrary action counts, multiple primary actions, and >6 signatures", () => {
    const signatures = Array.from({ length: 8 }, (_, index) => ({
      id: `sig_${index}`,
      role: `Signatory ${index}`,
    }));
    const actions = Array.from({ length: 5 }, (_, index) => ({
      id: `act_${index}`,
      label: `Action ${index}`,
      intent: index < 2 ? ("primary" as const) : ("secondary" as const),
    }));
    const spec = validateDocumentGeneratorSpec({
      ...generatorConfig,
      document: { title: "Multi-party agreement", signatures },
      actions,
    });
    expect(spec.document.signatures).toHaveLength(8);
    expect(spec.actions).toHaveLength(5);
    expect(spec.actions.filter((action) => action.intent === "primary")).toHaveLength(2);
  });
});

describe("agent trust limits", () => {
  it("rejects an oversized template before validation", () => {
    const registry = new CompositionRegistry();
    registry.register({
      type: "document_generator",
      description: "Document generator",
      validate: validateDocumentGeneratorSpec,
      render: () => null,
    });
    expect(() =>
      registry.render(
        {
          type: "document_generator",
          config: { ...generatorConfig, template: `${"x".repeat(10_001)}` },
        },
        "agent",
      ),
    ).toThrow(/maximum string length/);
  });
});
