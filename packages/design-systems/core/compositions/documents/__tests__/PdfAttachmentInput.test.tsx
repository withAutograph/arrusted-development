import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { isPdfValue, type PdfValue } from "../../../../../generated-app-runtime/pdf";
import { PdfAttachmentInput } from "../PdfAttachmentInput";

const original: PdfValue = {
  key: "original",
  filename: "Invoice.pdf",
  sizeBytes: 12,
  sha256: "a".repeat(64),
};
const replacement: PdfValue = {
  key: "replacement",
  filename: "New invoice.pdf",
  sizeBytes: 12,
  sha256: "b".repeat(64),
};

afterEach(cleanup);

function select(label: string, content = "%PDF-1.7\nPDF") {
  const file = new File([content], replacement.filename, { type: "application/pdf" });
  fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
  return file;
}

describe("isPdfValue", () => {
  it("accepts an exact PDF reference", () => {
    expect(isPdfValue(original)).toBe(true);
  });

  it.each([
    null,
    {},
    { ...original, url: "/file.pdf" },
    { ...original, key: " " },
    { ...original, filename: "" },
    { ...original, sizeBytes: 0 },
    { ...original, sizeBytes: 1.5 },
    { ...original, sizeBytes: Number.MAX_SAFE_INTEGER + 1 },
    { ...original, sha256: "A".repeat(64) },
    { ...original, sha256: "a".repeat(63) },
  ])("rejects an invalid PDF reference (%j)", (value) => {
    expect(isPdfValue(value)).toBe(false);
  });
});

describe("PdfAttachmentInput", () => {
  it("uploads the selected PDF and leaves the attachment value controlled by the app", async () => {
    const onUpload = vi.fn().mockResolvedValue(replacement);
    const onChange = vi.fn();
    render(<PdfAttachmentInput value={null} onChange={onChange} onUpload={onUpload} />);

    const fileInput = screen.getByLabelText("Select PDF");
    const open = vi.spyOn(fileInput, "click");
    fireEvent.click(screen.getByRole("button", { name: "Select PDF" }));
    expect(open).toHaveBeenCalledOnce();
    const file = select("Select PDF");

    await waitFor(() => expect(onChange).toHaveBeenCalledWith(replacement));
    expect(onUpload).toHaveBeenCalledWith(file, expect.any(AbortSignal));
    expect(screen.queryByText(replacement.filename)).not.toBeInTheDocument();
  });

  it("previews and downloads the current PDF while a failed replacement preserves it", async () => {
    const onUpload = vi.fn().mockRejectedValueOnce(new Error("Upload failed"));
    onUpload.mockResolvedValueOnce(replacement);
    const onChange = vi.fn();
    render(
      <PdfAttachmentInput
        value={original}
        onChange={onChange}
        onUpload={onUpload}
        previewUrl="/attachment/preview"
        downloadUrl="/attachment/download"
      />,
    );

    fireEvent.click(screen.getByText("Preview PDF"));
    expect(screen.getByTitle(`${original.filename} preview`)).toHaveAttribute(
      "src",
      "/attachment/preview",
    );
    expect(screen.getByRole("link", { name: "Download PDF" })).toHaveAttribute(
      "href",
      "/attachment/download",
    );
    expect(screen.getByRole("link", { name: "Download PDF" })).toHaveAttribute(
      "download",
      original.filename,
    );

    const file = select("Replace PDF");
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be uploaded");
    expect(screen.getByText(original.filename)).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Replace PDF"), { target: { files: [file] } });
    await waitFor(() => expect(onChange).toHaveBeenCalledExactlyOnceWith(replacement));
  });

  it("checks the PDF header and validates the stored reference before emitting a value", async () => {
    const onUpload = vi.fn().mockResolvedValue({ ...replacement, url: "/unexpected.pdf" });
    const onChange = vi.fn();
    render(<PdfAttachmentInput value={null} onChange={onChange} onUpload={onUpload} />);

    select("Select PDF", "not a PDF");
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose a PDF file");
    expect(onUpload).not.toHaveBeenCalled();

    select("Select PDF");
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be uploaded");
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each(["remove", "value change", "disable", "unmount"])(
    "ignores an in-flight replacement after %s",
    async (action) => {
      const pending = Promise.withResolvers<PdfValue>();
      const onUpload = vi.fn<(file: File, signal: AbortSignal) => Promise<PdfValue>>(
        () => pending.promise,
      );
      const onChange = vi.fn();
      const props = { value: original, onChange, onUpload };
      const { rerender, unmount } = render(<PdfAttachmentInput {...props} />);

      select("Replace PDF");
      await waitFor(() => expect(onUpload).toHaveBeenCalledOnce());
      const signal = onUpload.mock.calls[0]?.[1];
      if (action === "remove") fireEvent.click(screen.getByRole("button", { name: "Remove PDF" }));
      if (action === "value change") rerender(<PdfAttachmentInput {...props} value={null} />);
      if (action === "disable") rerender(<PdfAttachmentInput {...props} disabled />);
      if (action === "unmount") unmount();
      await act(async () => pending.resolve(replacement));

      expect(signal?.aborted).toBe(true);
      expect(onChange.mock.calls).toEqual(action === "remove" ? [[null]] : []);
    },
  );
});
