"use client";

import { Badge, type BadgeTone } from "../../components/Display";
import { Button } from "../../components/Button";
import { Disclosure } from "../../components/Disclosure";
import { Surface, type SurfaceAppearance } from "../../components/Surface";
import { cx } from "../../components/utils";
import { isSafePdfUrl } from "./document-safety";

export type DocumentCardProps = {
  title: string;
  type: string;
  date: string;
  status: string;
  statusTone?: BadgeTone;
  onOpen?: () => void;
  onDownload?: () => void;
  pdfPreviewUrl?: string;
  previewTitle?: string;
  metadata?: PdfDocumentMetadata;
  appearance?: SurfaceAppearance;
  className?: string;
};

export type PdfDocumentMetadata = {
  author?: string;
  subject?: string;
  pageCount?: number;
  fileSizeBytes?: number;
  createdAt?: string;
  modifiedAt?: string;
};

export function DocumentCard(props: DocumentCardProps) {
  const {
    title,
    type,
    date,
    status,
    statusTone = "neutral",
    onOpen,
    onDownload,
    pdfPreviewUrl,
    previewTitle,
    metadata,
    appearance = "outlined",
    className,
  } = props;

  return (
    <Surface as="article" appearance={appearance} className={cx("overflow-hidden", className)}>
      <div className="flex flex-wrap items-start justify-between gap-[var(--space-3)] p-[var(--space-4)]">
        <div className="grid min-w-0 max-w-full gap-[var(--space-1)]">
          <h3 className="m-0 break-words text-[length:var(--text-title)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
            {title}
          </h3>
          <p className="m-0 text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
            {type} · {date}
          </p>
          <div>
            <Badge tone={statusTone}>{status}</Badge>
          </div>
          {metadata ? <DocumentMetadata metadata={metadata} /> : null}
        </div>
        {onOpen || onDownload ? (
          <div className="flex flex-wrap gap-[var(--space-2)]">
            {onOpen ? (
              <Button size="sm" intent="secondary" onClick={onOpen}>
                Open
              </Button>
            ) : null}
            {onDownload ? (
              <Button size="sm" intent="secondary" onClick={onDownload}>
                Download
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {pdfPreviewUrl ? (
        <PdfDocumentPreview
          src={pdfPreviewUrl}
          title={previewTitle ?? `${title} preview`}
          className="border-t border-[var(--color-border-subtle)]"
        />
      ) : null}
    </Surface>
  );
}

type MetadataItem = {
  label: string;
  value: string;
};

function DocumentMetadata({ metadata }: { metadata: PdfDocumentMetadata }) {
  const pageCount = formatPageCount(metadata.pageCount);
  const fileSize = formatFileSize(metadata.fileSizeBytes);
  const facts = [
    pageCount ? { label: "Pages", value: pageCount } : null,
    fileSize ? { label: "File size", value: fileSize } : null,
  ].filter((item): item is MetadataItem => item !== null);
  const details = [
    textItem("Author", metadata.author),
    textItem("Subject", metadata.subject),
    textItem("Created", metadata.createdAt),
    textItem("Modified", metadata.modifiedAt),
  ].filter((item): item is MetadataItem => item !== null);

  if (facts.length === 0 && details.length === 0) return null;

  return (
    <div className="grid min-w-0 gap-[var(--space-2)] pt-[var(--space-1)]">
      {facts.length > 0 ? (
        <dl className="m-0 flex flex-wrap gap-x-[var(--space-3)] gap-y-[var(--space-1)] text-[length:var(--text-caption)] text-[var(--color-text-secondary)]">
          {facts.map((item) => (
            <div key={item.label} className="flex gap-[var(--space-1)]">
              <dt className="font-[var(--font-weight-semibold)]">{item.label}</dt>
              <dd className="m-0">{item.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {details.length > 0 ? (
        <Disclosure
          summary="Details"
          className="min-w-0 text-[length:var(--text-caption)]"
          summaryClassName="w-fit text-[var(--color-text-secondary)]"
        >
          <dl className="m-0 mt-[var(--space-2)] grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] gap-x-[var(--space-3)] gap-y-[var(--space-1)] text-[var(--color-text-secondary)]">
            {details.map((item) => (
              <div key={item.label} className="contents">
                <dt className="font-[var(--font-weight-semibold)]">{item.label}</dt>
                <dd className="m-0 min-w-0 break-words">{item.value}</dd>
              </div>
            ))}
          </dl>
        </Disclosure>
      ) : null}
    </div>
  );
}

function textItem(label: string, value: string | undefined): MetadataItem | null {
  const normalized = value?.trim();
  return normalized ? { label, value: normalized } : null;
}

function formatPageCount(value: number | undefined): string | null {
  if (value === undefined || !Number.isSafeInteger(value) || value <= 0) return null;
  return String(value);
}

function formatFileSize(value: number | undefined): string | null {
  if (value === undefined || !Number.isSafeInteger(value) || value < 0) return null;
  if (value < 1_000) return `${value} B`;

  const units = ["KB", "MB", "GB", "TB"];
  let size = value;
  let unitIndex = -1;
  do {
    size /= 1_000;
    unitIndex += 1;
  } while (size >= 1_000 && unitIndex < units.length - 1);

  const precision = size >= 10 ? 0 : 1;
  return `${size.toFixed(precision)} ${units[unitIndex]}`;
}

export type PdfDocumentPreviewProps = {
  src: string;
  title: string;
  className?: string;
};

export function PdfDocumentPreview(props: PdfDocumentPreviewProps) {
  if (!isSafePdfUrl(props.src)) {
    return (
      <div
        role="alert"
        className={cx(
          "bg-[var(--color-status-danger-bg)] p-[var(--space-4)] text-[length:var(--text-body)] text-[var(--color-status-danger-ink)]",
          props.className,
        )}
      >
        The PDF preview URL is not allowed.
      </div>
    );
  }

  return (
    <div className={props.className}>
      <iframe
        src={props.src}
        title={props.title}
        loading="lazy"
        sandbox=""
        className="h-[480px] w-full border-0 bg-[var(--color-bg-subtle)]"
      />
      <p className="m-0 border-t border-[var(--color-border-subtle)] p-[var(--space-3)] text-[length:var(--text-caption)] text-[var(--color-text-secondary)]">
        If the preview is unavailable,{" "}
        <a
          href={props.src}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[var(--color-link)] underline hover:text-[var(--color-link-hover)]"
        >
          Open the PDF
        </a>
        .
      </p>
    </div>
  );
}
