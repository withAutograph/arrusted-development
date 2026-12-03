import { spawnSync } from "node:child_process";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { DocumentGenerator } from "../DocumentGenerator";
import { DocumentView } from "../DocumentView";
import { MarkdownDocument } from "../MarkdownDocument";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MarkdownDocument static SSR", () => {
  it("renders supported Markdown to semantic HTML without window or document globals", () => {
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("document", undefined);
    expect(typeof window).toBe("undefined");
    expect(typeof document).toBe("undefined");

    const html = renderToStaticMarkup(
      <MarkdownDocument
        ariaLabel="Agreement body"
        value={[
          "# Overview",
          "",
          "## Scope",
          "",
          "### Milestones",
          "",
          "Delivery includes **bold**, *italic*, and [**mixed** *link*](/documents/item-alpha).",
          "",
          "3. Phase three",
          "4. Phase four",
          "",
          "- Checklist item",
        ].join("\n")}
      />,
    );

    expect(html).toContain('role="document"');
    expect(html).toContain('aria-label="Agreement body"');
    expect(html).toContain("<h1>Overview</h1>");
    expect(html).toContain("<h2>Scope</h2>");
    expect(html).toContain("<h3>Milestones</h3>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain(
      '<a target="_blank" rel="noopener noreferrer" href="/documents/item-alpha"><strong>mixed</strong> <em>link</em></a>',
    );
    expect(html).toContain(
      '<ol start="3"><li><p>Phase three</p></li><li><p>Phase four</p></li></ol>',
    );
    expect(html).toContain("<ul><li><p>Checklist item</p></li></ul>");
  });

  it("escapes raw HTML, strips unsafe links, and preserves GFM table text during SSR", () => {
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("document", undefined);

    const html = renderToStaticMarkup(
      <MarkdownDocument
        value={[
          "<img src=x onerror=alert(1)>",
          "",
          "[Unsafe](javascript:alert(1)) and [Search](?q=alpha)",
          "",
          "| Col A | Col B |",
          "| - | - |",
          "| 1 | 2 |",
        ].join("\n")}
      />,
    );

    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("javascript:alert(1)");
    expect(html).toContain("Unsafe");
    expect(html).toContain(
      '<a target="_blank" rel="noopener noreferrer" href="?q=alpha">Search</a>',
    );
    expect(html).not.toContain("<table");
  });

  it("renders DocumentView bodies and DocumentGenerator merge placeholders in SSR", () => {
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("document", undefined);

    const viewHtml = renderToStaticMarkup(
      <DocumentView
        title="Services agreement"
        body={"## Terms\n\nAcme provides **priority** support."}
        signatures={[{ id: "acme", role: "For Acme", name: "Casey" }]}
      />,
    );
    expect(viewHtml).toContain("<h2>Terms</h2>");
    expect(viewHtml).toContain("<strong>priority</strong>");
    expect(viewHtml).toContain("For Acme");

    const generatorHtml = renderToStaticMarkup(
      <DocumentGenerator
        template="## Summary\n\nPrepared for {{account_name}} starting {{start_date}}."
        fields={[
          { id: "account_name", label: "Account name", type: "text", required: true },
          { id: "start_date", label: "Start date", type: "date" },
        ]}
        defaultValues={{ account_name: "Acme" }}
        document={{ title: "Order form" }}
      />,
    );
    expect(generatorHtml).toContain("Prepared for Acme starting ");
    expect(generatorHtml).toContain('href="#merge-field-start_date"');
    expect(generatorHtml).toContain("[Start date]");
  });

  it("imports and server-renders in a cold runtime process with no DOM globals ever defined", () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../../../../..");
    const probe = [
      'if (typeof window !== "undefined" || typeof document !== "undefined") process.exit(2);',
      'import React from "react";',
      'import { renderToStaticMarkup } from "react-dom/server";',
      'import { MarkdownDocument } from "./packages/design-systems/core/compositions/documents/MarkdownDocument.tsx";',
      'const html = renderToStaticMarkup(React.createElement(MarkdownDocument, { value: "## Cold SSR\\n\\n**[Safe](/docs)**" }));',
      "process.stdout.write(html);",
    ].join("\n");

    const result = spawnSync("bun", ["-e", probe], {
      cwd: repoRoot,
      encoding: "utf8",
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("<h2>Cold SSR</h2>");
    expect(result.stdout).toContain(
      '<a target="_blank" rel="noopener noreferrer" href="/docs"><strong>Safe</strong></a>',
    );
  });
});
