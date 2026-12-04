// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { FormModal } from "../../../components/FormModal";
import { DocumentCard, PdfDocumentPreview } from "../DocumentCard";
import { validateDocumentViewSpec } from "../DocumentView.validation";
import { MarkdownDocument } from "../MarkdownDocument";
import { RichTextEditor } from "../RichTextEditor";
import {
  isSafeDocumentUrl,
  normalizeDocumentMarkdown,
  validateDocumentMarkdown,
} from "../document-safety";

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

afterEach(cleanup);

describe("document safety", () => {
  it("allows useful links and rejects executable or ambiguous URLs", () => {
    expect(isSafeDocumentUrl("https://example.com/file")).toBe(true);
    expect(isSafeDocumentUrl("mailto:owner@example.com")).toBe(true);
    expect(isSafeDocumentUrl("/documents/item-alpha")).toBe(true);
    expect(isSafeDocumentUrl("?q=alpha")).toBe(true);
    expect(isSafeDocumentUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeDocumentUrl("//example.com/file")).toBe(false);
    expect(isSafeDocumentUrl("/\\example.com/file")).toBe(false);
    expect(isSafeDocumentUrl("https://example.com\\@elsewhere.test")).toBe(false);
  });

  it("limits PDF previews to browser document URLs", () => {
    render(<PdfDocumentPreview src="mailto:owner@example.com" title="Preview" />);

    expect(screen.getByRole("alert")).toHaveTextContent("not allowed");
  });

  it("escapes raw HTML and reports unsafe Markdown links", () => {
    const markdown = "<img src=x onerror=alert(1)> [bad](javascript:alert(1))";

    expect(normalizeDocumentMarkdown(markdown)).toContain("&lt;img");
    expect(validateDocumentMarkdown(markdown)).toEqual({
      valid: false,
      issues: [
        { code: "raw_html", message: "Raw HTML is displayed as text." },
        {
          code: "unsafe_link",
          message: "The link protocol is not allowed: javascript:alert(1",
        },
      ],
    });
  });

  it("escapes and reports raw HTML tags across line breaks", async () => {
    const markdown = "<img\nsrc=x\nonerror=alert(1)>";

    expect(normalizeDocumentMarkdown(markdown)).toBe("&lt;img\nsrc=x\nonerror=alert(1)>");
    expect(validateDocumentMarkdown(markdown)).toEqual({
      valid: false,
      issues: [{ code: "raw_html", message: "Raw HTML is displayed as text." }],
    });

    const { container } = render(<MarkdownDocument value={markdown} />);
    await screen.findByRole("document", { name: "Markdown document" });
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img");
    expect(container.textContent).toContain("onerror=alert(1)>");
  });
});

describe("RichTextEditor", () => {
  it("reports initial validation without an inline-callback render loop", async () => {
    const validationCalls = vi.fn();

    function Harness() {
      const [, setValidation] = useState<object | null>(null);
      return (
        <RichTextEditor
          value="Start"
          onValidationChange={(validation) => {
            validationCalls(validation);
            setValidation(validation);
          }}
        />
      );
    }

    render(<Harness />);
    await screen.findByRole("textbox", { name: "Document content" });
    await waitFor(() => expect(validationCalls).toHaveBeenCalled());
    expect(validationCalls.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("emits controlled Markdown and dirty state for edits", async () => {
    const changes: string[] = [];
    const dirtyChanges: boolean[] = [];

    function Harness() {
      const [value, setValue] = useState("Start");
      return (
        <RichTextEditor
          value={value}
          onChange={(next) => {
            changes.push(next);
            setValue(next);
          }}
          onDirtyChange={(dirty) => dirtyChanges.push(dirty)}
        />
      );
    }

    render(<Harness />);
    const editor = await screen.findByRole("textbox", { name: "Document content" });
    fireEvent.paste(editor, {
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? "More " : ""),
      },
    });

    await waitFor(() => expect(changes.at(-1)).toBe("More Start"));
    expect(dirtyChanges).toContain(true);
  });

  it("resets dirty state when the host advances the saved baseline", async () => {
    const dirtyChanges: boolean[] = [];

    function Harness() {
      const [value, setValue] = useState("Start");
      const [baseline, setBaseline] = useState("Start");
      return (
        <>
          <RichTextEditor
            value={value}
            baselineValue={baseline}
            onChange={setValue}
            onDirtyChange={(dirty) => dirtyChanges.push(dirty)}
          />
          <button type="button" onClick={() => setBaseline(value)}>
            Mark saved
          </button>
        </>
      );
    }

    render(<Harness />);
    const editor = await screen.findByRole("textbox", { name: "Document content" });
    fireEvent.paste(editor, {
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? "More " : ""),
      },
    });
    await waitFor(() => expect(dirtyChanges.at(-1)).toBe(true));
    await userEvent.click(screen.getByRole("button", { name: "Mark saved" }));
    await waitFor(() => expect(dirtyChanges.at(-1)).toBe(false));
  });

  it("keeps untouched alternative Markdown syntax clean against an equal baseline", async () => {
    const dirtyChanges: boolean[] = [];
    render(
      <RichTextEditor
        value="* Item"
        baselineValue="* Item"
        onChange={() => undefined}
        onDirtyChange={(dirty) => dirtyChanges.push(dirty)}
      />,
    );
    await screen.findByRole("textbox", { name: "Document content" });
    await waitFor(() => expect(dirtyChanges.length).toBeGreaterThan(0));
    expect(dirtyChanges).not.toContain(true);
    expect(dirtyChanges.at(-1)).toBe(false);
  });

  it("inserts pasted HTML-shaped text as plain text", async () => {
    render(<RichTextEditor value="" onChange={() => undefined} />);
    const editor = await screen.findByRole("textbox", { name: "Document content" });
    fireEvent.paste(editor, {
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? "<strong>Sample</strong>" : ""),
      },
    });

    expect(editor).toHaveTextContent("<strong>Sample</strong>");
    expect(editor.querySelector("strong")).toBeNull();
  });

  it("supports formatting controls and exposes their state", async () => {
    render(<RichTextEditor value="Sample" onChange={() => undefined} />);
    await screen.findByRole("textbox", { name: "Document content" });
    await userEvent.click(screen.getByRole("button", { name: "Bold" }));

    expect(screen.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");
  });

  it("exports a canonical heading after a block-style change", async () => {
    const onChange = vi.fn();
    render(<RichTextEditor value="Summary" onChange={onChange} />);
    await screen.findByRole("textbox", { name: "Document content" });

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Block style" }), "1");
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("# Summary"));
  });

  it("opens the link control with Mod-k and rejects an unsafe protocol", async () => {
    const onValidationChange = vi.fn();
    render(
      <RichTextEditor
        value="Sample"
        onChange={() => undefined}
        onValidationChange={onValidationChange}
      />,
    );
    const editor = await screen.findByRole("textbox", { name: "Document content" });
    fireEvent.keyDown(editor, { key: "k", ctrlKey: true });
    const input = screen.getByRole("textbox", { name: "Link URL" });
    await userEvent.type(input, "javascript:alert(1)");
    await userEvent.click(screen.getByRole("button", { name: "Apply link" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Enter a safe web");
    expect(onValidationChange).toHaveBeenLastCalledWith(expect.objectContaining({ valid: false }));

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onValidationChange).toHaveBeenLastCalledWith(expect.objectContaining({ valid: true }));

    await userEvent.click(screen.getByRole("button", { name: "Link" }));
    const reopenedInput = screen.getByRole("textbox", { name: "Link URL" });
    await userEvent.clear(reopenedInput);
    await userEvent.type(reopenedInput, "javascript:alert(1)");
    await userEvent.click(screen.getByRole("button", { name: "Apply link" }));
    expect(onValidationChange).toHaveBeenLastCalledWith(expect.objectContaining({ valid: false }));

    await userEvent.clear(reopenedInput);
    await userEvent.type(reopenedInput, "https://example.com");
    await userEvent.click(screen.getByRole("button", { name: "Apply link" }));
    expect(onValidationChange).toHaveBeenLastCalledWith(expect.objectContaining({ valid: true }));
  });

  it("moves focus into the link control and returns it on Escape", async () => {
    render(<RichTextEditor value="Sample" onChange={() => undefined} />);
    await screen.findByRole("textbox", { name: "Document content" });
    const linkButton = screen.getByRole("button", { name: "Link" });
    await userEvent.click(linkButton);
    const input = screen.getByRole("textbox", { name: "Link URL" });
    expect(input).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(linkButton).toHaveFocus());
  });

  it("consumes Enter and Escape in the link editor without submitting or dismissing FormModal", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const onClose = vi.fn();

    function ModalHarness() {
      const [value, setValue] = useState("Sample");
      const [dirty, setDirty] = useState(false);
      return (
        <FormModal open title="Edit document" dirty={dirty} onSubmit={onSubmit} onClose={onClose}>
          <RichTextEditor value={value} onChange={setValue} onDirtyChange={setDirty} />
        </FormModal>
      );
    }

    render(<ModalHarness />);
    const editor = await screen.findByRole("textbox", { name: "Document content" });
    fireEvent.paste(editor, {
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? "More " : ""),
      },
    });
    await waitFor(() => expect(editor).toHaveTextContent("More Sample"));

    await user.click(screen.getByRole("button", { name: "Link" }));
    const linkInput = screen.getByRole("textbox", { name: "Link URL" });
    await user.type(linkInput, "javascript:alert(1){Enter}");

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a safe web");
    expect(screen.getByRole("dialog", { name: "Edit document" })).toBeVisible();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "Link URL" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Edit document" })).toBeVisible();
    expect(screen.queryByText("Discard changes?")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    await waitFor(() => expect(screen.getByRole("button", { name: "Link" })).toHaveFocus());
    await user.keyboard("{Escape}");
    expect(screen.getByText("Discard changes?")).toBeVisible();
  });

  it("hides editing controls in read-only mode", async () => {
    render(<RichTextEditor value="# Summary" readOnly />);

    await screen.findByRole("document", { name: "Document content" });
    expect(screen.queryByRole("toolbar", { name: "Text formatting" })).toBeNull();
  });
});

describe("MarkdownDocument", () => {
  it("renders supported Markdown without creating raw HTML elements", async () => {
    const { container } = render(
      <MarkdownDocument
        value={"## Notes\n\n**Bold** and *italic*\n\n<strong>Literal</strong>\n\n- Item"}
      />,
    );

    expect(await screen.findByRole("heading", { name: "Notes" })).toBeVisible();
    expect(screen.getByText("<strong>Literal</strong>")).toBeVisible();
    expect(screen.getByText("Bold").closest("strong")).not.toBeNull();
    expect(screen.getByText("italic").closest("em")).not.toBeNull();
    expect(container.querySelector("strong")?.textContent).toBe("Bold");
    expect(screen.getByText("Item").closest("li")).not.toBeNull();
  });

  it("renders safe links as reader navigation", async () => {
    render(<MarkdownDocument value="[Open item](/documents/item-alpha)" />);

    const link = await screen.findByRole("link", { name: "Open item" });
    expect(link).toHaveAttribute("href", "/documents/item-alpha");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("preserves query-relative links accepted by validateDocumentViewSpec", async () => {
    const spec = validateDocumentViewSpec({
      title: "Search",
      body: "[Search](?q=alpha)",
    });
    render(<MarkdownDocument value={spec.body} />);

    const link = await screen.findByRole("link", { name: "Search" });
    expect(link).toHaveAttribute("href", "?q=alpha");
  });

  it("renders unsafe link labels without browser navigation", async () => {
    render(<MarkdownDocument value="[Unsafe](javascript:alert(1))" />);

    expect(await screen.findByText("Unsafe")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Unsafe" })).toBeNull();
  });

  it("treats unsupported table syntax as ordinary text", async () => {
    const { container } = render(<MarkdownDocument value={"| A | B |\n| - | - |\n| 1 | 2 |"} />);

    await screen.findByText(/A.*B/);
    expect(container.querySelector("table")).toBeNull();
  });

  it("matches RichTextEditor block and inline structure on the supported Markdown subset", async () => {
    const sample = [
      "# Title",
      "",
      "## Section",
      "",
      "Paragraph with **bold**, *italic*, ***[bold italic link](https://example.com/docs)***, and [**mixed** *link*](/documents/item-alpha).",
      "",
      "1. First step",
      "2. Second step",
      "",
      "- Bullet item",
    ].join("\n");

    const readView = render(<MarkdownDocument value={sample} ariaLabel="Read view" />);
    const readDoc = screen.getByRole("document", { name: "Read view" });

    const editView = render(<RichTextEditor value={sample} readOnly ariaLabel="Editor view" />);
    const editorDoc = await screen.findByRole("document", { name: "Editor view" });

    expect(readDoc.innerHTML).toBe(editorDoc.innerHTML);
    readView.unmount();
    editView.unmount();
  });
});

describe("DocumentCard", () => {
  it("uses the shared Surface appearance", () => {
    const { container } = render(
      <DocumentCard
        title="Item Alpha"
        type="PDF"
        date="2026-09-15"
        status="Ready"
        appearance="raised"
      />,
    );

    expect(container.querySelector("article")).toHaveClass("shadow-[var(--shadow-card-soft)]");
    expect(container.querySelector("article")).toHaveClass(
      "border-[var(--color-border-subtle)]",
      "rounded-[var(--radius-panel)]",
    );
  });

  it("reports open and download actions to the host", async () => {
    const onOpen = vi.fn();
    const onDownload = vi.fn();
    render(
      <DocumentCard
        title="Item Alpha"
        type="PDF"
        date="2026-09-15"
        status="Ready"
        onOpen={onOpen}
        onDownload={onDownload}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await userEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onDownload).toHaveBeenCalledOnce();
  });

  it("blocks an unsafe native preview URL", () => {
    render(<PdfDocumentPreview src="javascript:alert(1)" title="Preview" />);

    expect(screen.getByRole("alert")).toHaveTextContent("not allowed");
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("uses the browser PDF viewer and provides an open fallback", () => {
    render(<PdfDocumentPreview src="/files/item-alpha.pdf" title="Item Alpha preview" />);

    const preview = screen.getByTitle("Item Alpha preview");
    expect(preview).toHaveAttribute("src", "/files/item-alpha.pdf");
    expect(preview).toHaveAttribute("sandbox", "");
    expect(screen.getByRole("link", { name: "Open the PDF" })).toHaveAttribute(
      "href",
      "/files/item-alpha.pdf",
    );
  });
});
