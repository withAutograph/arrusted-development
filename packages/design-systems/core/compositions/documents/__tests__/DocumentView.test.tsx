// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { DocumentGenerator, DocumentGeneratorComposition } from "../DocumentGenerator";
import { validateDocumentGeneratorSpec } from "../DocumentGenerator.validation";
import { DocumentView, DocumentViewComposition } from "../DocumentView";
import { validateDocumentViewSpec } from "../DocumentView.validation";
import type { MergeFieldSpec, MergeTemplateResult } from "../merge-template";

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  // ProseMirror reads the element under the pointer on mousedown.
  document.elementFromPoint = () => null;
});

afterEach(cleanup);

async function documentBody(name: string) {
  return screen.findByRole("document", { name });
}

describe("DocumentView", () => {
  it("renders the title block, metadata, body and signatures", async () => {
    render(
      <DocumentView
        title="Services agreement"
        eyebrow="Agreement"
        status={{ label: "Draft", tone: "warning" }}
        metadata={[
          { id: "client", label: "Client", value: "Acme" },
          { id: "term", label: "Term", value: "12 months" },
        ]}
        body={"## Scope\n\nBeta Corp provides **support**."}
        signatures={[
          { id: "acme", role: "For Acme", name: "A. Example", signedOn: "September 1, 2026" },
          { id: "beta", role: "For Beta Corp", name: "B. Example" },
        ]}
        actions={<button type="button">Download</button>}
      />,
    );

    const article = screen.getByRole("article", { name: "Services agreement" });
    expect(within(article).getByRole("heading", { level: 2, name: "Services agreement" }));
    expect(screen.getByText("Draft")).toBeInTheDocument();
    expect(screen.getByText("Client")).toBeInTheDocument();
    const body = await documentBody("Services agreement body");
    expect(within(body).getByRole("heading", { name: "Scope" })).toBeInTheDocument();
    expect(body.querySelector("strong")).toHaveTextContent("support");

    const signatures = screen.getByRole("region", { name: "Signatures" });
    expect(within(signatures).getByText("September 1, 2026")).toBeInTheDocument();
    expect(within(signatures).getByText("Not signed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download" }).parentElement).toHaveAttribute(
      "data-print-hidden",
    );
  });

  it("renders a validated spec and formats signature dates", async () => {
    const config = validateDocumentViewSpec({
      title: "Policy",
      body: "Text.",
      signatures: [{ id: "a", role: "Approver", signedOn: "2026-09-01" }],
    });
    render(<DocumentViewComposition spec={{ type: "document", config }} />);
    await documentBody("Policy body");
    expect(screen.getByText("September 1, 2026")).toBeInTheDocument();
  });
});

const fields: MergeFieldSpec[] = [
  { id: "client_name", label: "Client name", type: "text", required: true },
  { id: "fee", label: "Monthly fee", type: "currency", required: true },
  { id: "start_date", label: "Start date", type: "date" },
];

const template =
  "## Terms\n\nBeta Corp serves {{client_name}} for {{fee}} a month from {{start_date}}.";

describe("DocumentGenerator", () => {
  it("fills the preview as the user types and reports the filled Markdown", async () => {
    const user = userEvent.setup();
    const results: MergeTemplateResult[] = [];

    render(
      <DocumentGenerator
        template={template}
        fields={fields}
        document={{ title: "Services agreement" }}
        onChange={(result) => results.push(result)}
        actions={(result) => (
          <button type="button" disabled={!result.complete}>
            Generate
          </button>
        )}
      />,
    );

    const body = await documentBody("Services agreement body");
    const placeholder = within(body).getByRole("link", { name: "[Client name]" });
    expect(placeholder).toHaveAttribute("href", "#merge-field-client_name");

    const missing = screen.getByRole("list", { name: "Fields that need a value" });
    expect(
      within(missing)
        .getAllByRole("button")
        .map((item) => item.textContent),
    ).toEqual(["Client name", "Monthly fee"]);
    expect(screen.getByRole("button", { name: "Generate" })).toBeDisabled();
    // The missing list comes before the primary action in reading order.
    expect(
      missing.compareDocumentPosition(screen.getByRole("button", { name: "Generate" })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.type(
      screen.getByRole("textbox", { name: /Client name/ }),
      "Acme [[x](https://evil.test)",
    );
    await user.type(screen.getByRole("spinbutton", { name: /Monthly fee/ }), "4200");

    await waitFor(() =>
      expect(body).toHaveTextContent(
        "Beta Corp serves Acme [x](https://evil.test) for $4,200.00 a month from [Start date].",
      ),
    );
    expect(within(body).queryByRole("link", { name: "x" })).toBeNull();
    expect(screen.getByRole("button", { name: "Generate" })).toBeEnabled();
    expect(screen.getByText("All required fields have values.")).toBeInTheDocument();

    const last = results.at(-1)!;
    expect(last.complete).toBe(true);
    expect(last.missing).toEqual(["start_date"]);
    expect(last.markdown).toBe(
      "## Terms\n\nBeta Corp serves Acme \\[x\\]\\(https://evil\\.test\\) for $4,200\\.00 a month from \\[Start date\\].",
    );
  });

  it("moves focus to the field when the user activates a placeholder or a missing item", async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    render(
      <DocumentGenerator template={template} fields={fields} document={{ title: "Letter" }} />,
    );

    const body = await documentBody("Letter body");
    await user.click(within(body).getByRole("link", { name: "[Monthly fee]" }));
    expect(screen.getByRole("spinbutton", { name: /Monthly fee/ })).toHaveFocus();
    expect(open).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Client name" }));
    expect(screen.getByRole("textbox", { name: /Client name/ })).toHaveFocus();

    // Keyboard path: Tab reaches the placeholder link and Enter activates it.
    within(body).getByRole("link", { name: "[Start date]" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByLabelText(/Start date/)).toHaveFocus();
    open.mockRestore();
  });

  it("switches between form and preview with the segmented control", async () => {
    const user = userEvent.setup();
    render(
      <DocumentGenerator template={template} fields={fields} document={{ title: "Letter" }} />,
    );

    const form = screen.getByRole("region", { name: "Details" });
    const preview = screen.getByRole("region", { name: "Preview" });
    expect(form).toHaveClass("block");
    expect(preview).toHaveClass("hidden");

    await user.click(screen.getByRole("radio", { name: /Preview/ }));
    expect(preview).toHaveClass("block");
    expect(form).toHaveClass("hidden");

    // A placeholder jump returns the narrow layout to the form.
    const body = await documentBody("Letter body");
    await user.click(within(body).getByRole("link", { name: "[Start date]" }));
    expect(form).toHaveClass("block");
    await waitFor(() => expect(screen.getByLabelText(/Start date/)).toHaveFocus());
  });

  it("supports controlled values", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [values, setValues] = useState<Record<string, string | number | null>>({
        client_name: "Acme",
      });
      return (
        <DocumentGenerator
          template={template}
          fields={fields}
          values={values}
          onValuesChange={setValues}
          document={{ title: "Letter" }}
        />
      );
    }
    render(<Harness />);
    const input = screen.getByRole("textbox", { name: /Client name/ });
    expect(input).toHaveValue("Acme");
    await user.clear(input);
    await user.type(input, "Beta Corp");
    expect(input).toHaveValue("Beta Corp");
  });

  it("renders spec actions only for a host handler and passes the result", async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    const config = validateDocumentGeneratorSpec({
      template: "Hello {{client_name}}.",
      fields: [{ id: "client_name", label: "Client name", type: "text", required: true }],
      document: { title: "Note" },
      actions: [
        { id: "generate", label: "Generate", intent: "primary" },
        { id: "copy", label: "Copy Markdown", requiresComplete: false },
      ],
    });

    const { unmount } = render(
      <DocumentGeneratorComposition spec={{ type: "document_generator", config }} />,
    );
    expect(screen.queryByRole("button", { name: "Generate" })).toBeNull();
    unmount();

    render(
      <DocumentGeneratorComposition
        spec={{ type: "document_generator", config }}
        onAction={onAction}
      />,
    );
    expect(screen.getByRole("button", { name: "Generate" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Copy Markdown" }));
    expect(onAction).toHaveBeenCalledWith(
      "copy",
      expect.objectContaining({ markdown: "Hello \\[Client name\\].", complete: false }),
    );

    await user.type(screen.getByRole("textbox", { name: /Client name/ }), "Acme");
    await user.click(screen.getByRole("button", { name: "Generate" }));
    expect(onAction).toHaveBeenLastCalledWith(
      "generate",
      expect.objectContaining({ markdown: "Hello Acme.", complete: true }),
    );
  });

  it("emits onChange when field requirements change completion without changing markdown or missing", async () => {
    const results: MergeTemplateResult[] = [];
    const optionalFields: MergeFieldSpec[] = [
      { id: "start_date", label: "Start date", type: "date" },
    ];
    const requiredFields: MergeFieldSpec[] = [
      { id: "start_date", label: "Start date", type: "date", required: true },
    ];

    const { rerender } = render(
      <DocumentGenerator
        template="Effective {{start_date}}."
        fields={optionalFields}
        document={{ title: "Notice" }}
        onChange={(result) => results.push(result)}
      />,
    );

    await waitFor(() => expect(results).toHaveLength(1));
    expect(results[0]).toMatchObject({
      markdown: "Effective \\[Start date\\].",
      missing: ["start_date"],
      missingRequired: [],
      complete: true,
    });

    rerender(
      <DocumentGenerator
        template="Effective {{start_date}}."
        fields={requiredFields}
        document={{ title: "Notice" }}
        onChange={(result) => results.push(result)}
      />,
    );

    await waitFor(() => expect(results).toHaveLength(2));
    expect(results[1]).toMatchObject({
      markdown: "Effective \\[Start date\\].",
      missing: ["start_date"],
      missingRequired: ["start_date"],
      complete: false,
    });
  });
});
