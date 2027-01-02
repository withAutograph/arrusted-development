"use client";

import { useId, useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { isPdfValue, type PdfValue } from "../../../../generated-app-runtime/pdf";
import { Button, buttonClassName } from "../../components/Button";
import { Disclosure } from "../../components/Disclosure";
import { cx } from "../../components/utils";
import { PdfDocumentPreview } from "./DocumentCard";
import { isSafePdfUrl } from "./document-safety";

export type PdfAttachmentInputProps = {
  label?: string;
  value: PdfValue | null;
  onChange: (value: PdfValue | null) => void;
  /** Verify and store an immutable file reference using the app's own storage. */
  onUpload: (file: File, signal: AbortSignal) => Promise<PdfValue>;
  /** Authorized preview URL for the current value. */
  previewUrl?: string;
  /** Authorized download URL for the current value. */
  downloadUrl?: string;
  disabled?: boolean;
  className?: string;
};

type UploadStatus = {
  revision: string;
  error?: string;
};

export function PdfAttachmentInput({
  label = "PDF attachment",
  value,
  onChange,
  onUpload,
  previewUrl,
  downloadUrl,
  disabled = false,
  className,
}: PdfAttachmentInputProps) {
  const labelId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<AbortController | null>(null);
  const onChangeRef = useRef(onChange);
  const [status, setStatus] = useState<UploadStatus | null>(null);
  const revision = JSON.stringify([
    value?.key,
    value?.filename,
    value?.sizeBytes,
    value?.sha256,
    disabled,
  ]);
  const currentStatus = status?.revision === revision ? status : null;
  const uploading = currentStatus !== null && currentStatus.error === undefined;
  const selectLabel = value ? "Replace PDF" : "Select PDF";

  if (status && !currentStatus) setStatus(null);

  useLayoutEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useLayoutEffect(() => {
    return () => {
      uploadRef.current?.abort();
      uploadRef.current = null;
    };
  }, [revision]);

  async function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || disabled || uploadRef.current) return;

    const controller = new AbortController();
    const { signal } = controller;
    uploadRef.current = controller;
    setStatus({ revision });

    let nextValue: PdfValue;
    try {
      const header = await file.slice(0, 5).text();
      if (signal.aborted) return;
      if (header !== "%PDF-") {
        setStatus({ revision, error: "Choose a PDF file." });
        return;
      }
      nextValue = await onUpload(file, signal);
      if (signal.aborted) return;
      if (!isPdfValue(nextValue)) throw new Error("Invalid PDF reference");
    } catch {
      if (!signal.aborted)
        setStatus({ revision, error: "The PDF could not be uploaded. Try again." });
      return;
    } finally {
      if (uploadRef.current === controller) uploadRef.current = null;
    }

    setStatus(null);
    onChangeRef.current(nextValue);
  }

  function removeFile() {
    uploadRef.current?.abort();
    uploadRef.current = null;
    setStatus(null);
    onChange(null);
  }

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className={cx("grid min-w-0 gap-[var(--space-2)]", className)}
    >
      <span id={labelId} className="font-[var(--font-weight-medium)]">
        {label}
      </span>
      {value ? <span className="break-words">{value.filename}</span> : null}
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        aria-label={selectLabel}
        disabled={disabled || uploading}
        hidden
        onChange={selectFile}
      />
      <div className="flex flex-wrap items-center gap-[var(--space-2)]">
        <Button
          size="sm"
          disabled={disabled}
          loading={uploading}
          onClick={() => inputRef.current?.click()}
        >
          {selectLabel}
        </Button>
        {value && downloadUrl && isSafePdfUrl(downloadUrl) ? (
          <a
            className={buttonClassName({ size: "sm" })}
            href={downloadUrl}
            download={value.filename}
          >
            Download PDF
          </a>
        ) : null}
        {value ? (
          <Button intent="danger" size="sm" disabled={disabled} onClick={removeFile}>
            Remove PDF
          </Button>
        ) : null}
      </div>
      {currentStatus?.error ? (
        <p role="alert" className="m-0 text-[var(--color-status-danger-ink)]">
          {currentStatus.error}
        </p>
      ) : null}
      {value && previewUrl ? (
        <Disclosure key={value.key} summary="Preview PDF" summaryClassName="w-fit">
          <PdfDocumentPreview src={previewUrl} title={`${value.filename} preview`} />
        </Disclosure>
      ) : null}
    </div>
  );
}
