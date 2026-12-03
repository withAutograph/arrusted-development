import { describe, expect, it } from "vite-plus/test";

import {
  escapeMarkdownText,
  findMergeTokens,
  formatMergeValue,
  mergeFieldIdFromHref,
  mergeTemplate,
  type MergeFieldSpec,
} from "../merge-template";

const fields: MergeFieldSpec[] = [
  { id: "client_name", label: "Client name", type: "text", required: true },
  { id: "fee", label: "Monthly fee", type: "currency", currency: "USD", required: true },
  { id: "hours", label: "Hours", type: "number" },
  { id: "discount", label: "Discount", type: "percent" },
  { id: "start_date", label: "Start date", type: "date", required: true },
  {
    id: "tier",
    label: "Service tier",
    type: "select",
    options: [
      { value: "standard", label: "Standard" },
      { value: "priority", label: "Priority" },
    ],
  },
  { id: "notes", label: "Notes", type: "textarea" },
];

describe("findMergeTokens", () => {
  it("returns unique ids in first-use order and tolerates inner spaces", () => {
    expect(findMergeTokens("{{ b }} and {{a}} then {{b}} and {{ not valid }}")).toEqual(["b", "a"]);
  });
});

describe("formatMergeValue", () => {
  it("formats numbers, currency, percent and dates", () => {
    expect(formatMergeValue(fields[1]!, 12500)).toBe("$12,500.00");
    expect(formatMergeValue({ ...fields[1]!, currency: "EUR" }, 12500, "de-DE")).toBe(
      "12.500,00\u00a0€",
    );
    expect(formatMergeValue({ ...fields[1]!, fractionDigits: 0 }, 12500.4)).toBe("$12,500");
    expect(formatMergeValue(fields[2]!, 1234.567)).toBe("1,234.57");
    expect(formatMergeValue(fields[3]!, 7.5)).toBe("7.5%");
    expect(formatMergeValue(fields[4]!, "2026-10-01")).toBe("October 1, 2026");
    expect(formatMergeValue(fields[5]!, "priority")).toBe("Priority");
  });

  it("returns null for values that do not fit the type", () => {
    expect(formatMergeValue(fields[1]!, "lots")).toBeNull();
    expect(formatMergeValue(fields[4]!, "2026-02-30")).toBeNull();
    expect(formatMergeValue(fields[4]!, "next week")).toBeNull();
    expect(formatMergeValue(fields[5]!, "gold")).toBeNull();
    expect(formatMergeValue(fields[0]!, "   ")).toBeNull();
    expect(formatMergeValue(fields[2]!, Number.NaN)).toBeNull();
  });
});

describe("mergeTemplate", () => {
  const template = [
    "## Agreement with {{client_name}}",
    "",
    "The fee is {{fee}} a month from {{start_date}}, with a {{discount}} discount.",
    "",
    "Tier: {{tier}}. Reference {{reference}}.",
  ].join("\n");

  it("fills tokens and reports unknown and missing fields", () => {
    const result = mergeTemplate(template, fields, {
      client_name: "Acme",
      fee: 4200,
      discount: 5,
    });

    expect(result.markdown).toBe(
      [
        "## Agreement with Acme",
        "",
        "The fee is $4,200\\.00 a month from \\[Start date\\], with a 5% discount.",
        "",
        "Tier: \\[Service tier\\]. Reference \\{\\{reference\\}\\}.",
      ].join("\n"),
    );
    expect(result.used).toEqual(["client_name", "fee", "start_date", "discount", "tier"]);
    expect(result.unknown).toEqual(["reference"]);
    expect(result.missing).toEqual(["start_date", "tier"]);
    expect(result.missingRequired).toEqual(["start_date"]);
    expect(result.invalid).toEqual([]);
    expect(result.complete).toBe(false);
  });

  it("lists a required field as missing even when the template does not use it", () => {
    const result = mergeTemplate("No tokens here.", fields, {});
    expect(result.missing).toEqual(["client_name", "fee", "start_date"]);
    expect(result.missingRequired).toEqual(["client_name", "fee", "start_date"]);
  });

  it("reports values that do not fit the field type as invalid", () => {
    const result = mergeTemplate("{{fee}} {{start_date}}", fields, {
      client_name: "Acme",
      fee: "a lot",
      start_date: "2026-13-01",
    });
    expect(result.invalid).toEqual(["fee", "start_date"]);
    expect(result.complete).toBe(false);
  });

  it("is complete when every required field has a valid value", () => {
    const result = mergeTemplate(template, fields, {
      client_name: "Beta Corp",
      fee: 900,
      start_date: "2026-11-15",
    });
    expect(result.complete).toBe(true);
    expect(result.missingRequired).toEqual([]);
  });

  it("writes placeholder links in link mode", () => {
    const result = mergeTemplate("Dear {{client_name}},", fields, {}, { placeholders: "link" });
    expect(result.markdown).toBe("Dear [\\[Client name\\]](#merge-field-client_name),");
  });

  it("does not merge tokens that appear inside a value", () => {
    const result = mergeTemplate("{{client_name}} / {{hours}}", fields, {
      client_name: "{{hours}}",
      hours: 3,
    });
    expect(result.markdown).toBe("\\{\\{hours\\}\\} / 3");
  });

  it("ignores inherited Object.prototype keys such as constructor", () => {
    const protoFields: MergeFieldSpec[] = [
      { id: "constructor", label: "Builder", type: "text", required: true },
    ];
    const result = mergeTemplate("Built by {{constructor}}.", protoFields, {});
    expect(result.markdown).toBe("Built by \\[Builder\\].");
    expect(result.missingRequired).toEqual(["constructor"]);
    expect(result.complete).toBe(false);
  });

  it("treats values that sanitize to empty as missing and incomplete", () => {
    const result = mergeTemplate("Dear {{client_name}},", [fields[0]!], {
      client_name: "\u0001\u0002",
    });
    expect(result.markdown).toBe("Dear \\[Client name\\],");
    expect(result.missing).toEqual(["client_name"]);
    expect(result.missingRequired).toEqual(["client_name"]);
    expect(result.invalid).toEqual([]);
    expect(result.complete).toBe(false);
  });
});

describe("escapeMarkdownText", () => {
  // Each attempt must survive as literal text: no new block, link, mark or tag.
  const attempts: Array<[string, string]> = [
    ["[click](https://evil.test)", "\\[click\\]\\(https://evil\\.test\\)"],
    ["![pixel](https://evil.test/p.png)", "\\!\\[pixel\\]\\(https://evil\\.test/p\\.png\\)"],
    ["# Heading", "\\# Heading"],
    ["1. First", "1\\. First"],
    ["- Item", "\\- Item"],
    ["+ Item", "\\+ Item"],
    ["> Quote", "\\> Quote"],
    ["**bold** _italic_ `code`", "\\*\\*bold\\*\\* \\_italic\\_ \\`code\\`"],
    ["<img src=x onerror=alert(1)>", "&lt;img src\\=x onerror\\=alert\\(1\\)\\>"],
    ["<https://evil.test>", "&lt;https://evil\\.test\\>"],
    ["&#106;avascript", "&amp;\\#106;avascript"],
    ["===", "\\=\\=\\="],
    ["a\\b", "a\\\\b"],
    ["line one\n\n## two\r\n- three", "line one \\#\\# two \\- three"],
    ["tab\there\u0007bell", "tab herebell"],
    ["  padded   value  ", "padded value"],
  ];

  it.each(attempts)("escapes %j", (input, expected) => {
    expect(escapeMarkdownText(input)).toBe(expected);
  });

  it("never lets a merged value open a link or heading", () => {
    const result = mergeTemplate("{{client_name}}", fields, {
      client_name: "Acme\n\n# Owned [x](javascript:alert(1))",
    });
    expect(result.markdown).not.toMatch(/^#/m);
    expect(result.markdown).not.toMatch(/(?<!\\)\]\(/);
    expect(result.markdown.split("\n")).toHaveLength(1);
  });
});

describe("mergeFieldIdFromHref", () => {
  it("reads placeholder hrefs and ignores other links", () => {
    expect(mergeFieldIdFromHref("#merge-field-client_name")).toBe("client_name");
    expect(mergeFieldIdFromHref("#merge-field-bad id")).toBeNull();
    expect(mergeFieldIdFromHref("https://example.com")).toBeNull();
    expect(mergeFieldIdFromHref(null)).toBeNull();
  });
});
