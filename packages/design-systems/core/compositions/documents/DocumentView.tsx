"use client";

import { useId, type MouseEvent, type ReactNode } from "react";

import { Badge, type BadgeTone } from "../../components/Display";
import { DescriptionList } from "../../components/DescriptionList";
import { cx } from "../../components/utils";
import { MarkdownDocument } from "./MarkdownDocument";
import type { CompositionSpec } from "../spec";
import type { DocumentHeaderSpec, DocumentViewSpec } from "./DocumentView.validation";
import { formatMergeValue, mergeFieldIdFromHref } from "./merge-template";

export type DocumentStatus = { label: string; tone?: BadgeTone };

export type DocumentMetadataItem = {
  id: string;
  label: ReactNode;
  value: ReactNode;
};

export type DocumentSignature = {
  id: string;
  /** The party or capacity, such as "For Acme" or "Approver". */
  role: string;
  name?: string;
  title?: string;
  /** Host-formatted date text. An absent value shows the unsigned label. */
  signedOn?: string;
};

export type DocumentViewProps = {
  title: string;
  /** The document type above the title, such as "Services agreement". */
  eyebrow?: string;
  subtitle?: string;
  status?: DocumentStatus;
  metadata?: DocumentMetadataItem[];
  /** The supported Markdown subset. Raw HTML displays as text. */
  body: string;
  signatures?: DocumentSignature[];
  signaturesTitle?: string;
  dateLabel?: string;
  unsignedLabel?: string;
  /** Host controls, such as Download. The print stylesheet hides them. */
  actions?: ReactNode;
  /** The heading level of the title. Use h1 only when the document is the page. */
  titleAs?: "h1" | "h2" | "h3";
  /** Called when the reader activates a merge placeholder in the body. */
  onPlaceholderClick?: (fieldId: string) => void;
  className?: string;
};

/**
 * A read-only document laid out as a printed page: title block, metadata,
 * a Markdown body and optional signature blocks.
 */
export function DocumentView(props: DocumentViewProps) {
  const {
    title,
    eyebrow,
    subtitle,
    status,
    metadata = [],
    body,
    signatures = [],
    signaturesTitle = "Signatures",
    dateLabel = "Date",
    unsignedLabel = "Not signed",
    actions,
    titleAs: TitleTag = "h2",
    onPlaceholderClick,
    className,
  } = props;
  const SectionTag = TitleTag === "h1" ? "h2" : TitleTag === "h2" ? "h3" : "h4";
  const titleId = useId();
  const signaturesId = useId();

  function handleBodyClick(event: MouseEvent<HTMLDivElement>) {
    const target = event.target as Element | null;
    const anchor = target?.closest?.("a");
    const fieldId = mergeFieldIdFromHref(anchor?.getAttribute("href"));
    if (!fieldId) return;
    // A placeholder is a jump to the form, never a navigation.
    event.preventDefault();
    event.stopPropagation();
    onPlaceholderClick?.(fieldId);
  }

  return (
    <article
      data-document-view
      aria-labelledby={titleId}
      className={cx(
        "@container/document mx-auto w-full min-w-0 max-w-[calc(var(--size-document-measure)+2*var(--space-document-page-x))] rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] px-[var(--space-5)] py-[var(--space-6)] text-[length:var(--text-document-body)] leading-[var(--leading-document-body)] text-[var(--color-text-primary)] shadow-[var(--shadow-card-soft)] sm:px-[var(--space-document-page-x)] sm:py-[var(--space-document-page-y)]",
        className,
      )}
    >
      <header className="grid gap-[var(--space-5)] border-b border-[var(--color-border-subtle)] pb-[var(--space-6)]">
        <div className="flex flex-wrap items-start justify-between gap-[var(--space-3)]">
          <div className="grid min-w-0 flex-1 basis-full gap-[var(--space-1)] @xl/document:basis-0">
            {eyebrow ? (
              <p className="m-0 text-[length:var(--text-caption)] font-[var(--font-weight-medium)] leading-[var(--leading-caption)] text-[var(--color-text-muted)]">
                {eyebrow}
              </p>
            ) : null}
            <TitleTag
              id={titleId}
              className="m-0 break-words text-[length:var(--text-document-title)] font-[var(--font-weight-semibold)] leading-[var(--leading-document-title)] text-[var(--color-text-primary)]"
            >
              {title}
            </TitleTag>
            {subtitle ? (
              <p className="m-0 text-[length:var(--text-body)] leading-[var(--leading-body)] text-[var(--color-text-secondary)]">
                {subtitle}
              </p>
            ) : null}
          </div>
          {status || actions ? (
            <div className="flex flex-wrap items-center gap-[var(--space-2)]">
              {status ? <Badge tone={status.tone ?? "neutral"}>{status.label}</Badge> : null}
              {actions ? (
                <div data-print-hidden className="flex flex-wrap gap-[var(--space-2)]">
                  {actions}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        {metadata.length > 0 ? (
          <DescriptionList
            items={metadata}
            columns={metadata.length >= 3 ? 3 : metadata.length === 2 ? 2 : 1}
          />
        ) : null}
      </header>

      <div data-document-body className="pt-[var(--space-8)]" onClickCapture={handleBodyClick}>
        <MarkdownDocument value={body} ariaLabel={`${title} body`} />
      </div>

      {signatures.length > 0 ? (
        <section
          data-document-signatures
          aria-labelledby={signaturesId}
          className="mt-[var(--space-8)] border-t border-[var(--color-border-subtle)] pt-[var(--space-6)]"
        >
          <SectionTag
            id={signaturesId}
            className="m-0 text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] leading-[var(--leading-caption)] text-[var(--color-text-muted)]"
          >
            {signaturesTitle}
          </SectionTag>
          <ul className="m-0 mt-[var(--space-2)] grid list-none grid-cols-1 gap-x-[var(--space-8)] gap-y-[var(--space-6)] p-0 sm:grid-cols-2">
            {signatures.map((signature) => (
              <li key={signature.id} data-signature-block className="grid min-w-0 content-start">
                <p className="m-0 text-[length:var(--text-caption)] leading-[var(--leading-caption)] text-[var(--color-text-secondary)]">
                  {signature.role}
                </p>
                <div
                  aria-hidden="true"
                  className="h-[var(--size-document-signature-space)] border-b border-[var(--color-text-primary)]"
                />
                <p className="m-0 mt-[var(--space-2)] break-words font-[var(--font-weight-semibold)]">
                  {signature.name ?? "\u00a0"}
                </p>
                {signature.title ? (
                  <p className="m-0 break-words text-[length:var(--text-body)] leading-[var(--leading-body)] text-[var(--color-text-secondary)]">
                    {signature.title}
                  </p>
                ) : null}
                <p className="m-0 mt-[var(--space-1)] text-[length:var(--text-body)] leading-[var(--leading-body)] text-[var(--color-text-secondary)]">
                  {dateLabel}:{" "}
                  {signature.signedOn ? (
                    <span className="text-[var(--color-text-primary)]">{signature.signedOn}</span>
                  ) : (
                    <span className="text-[var(--color-text-muted)]">{unsignedLabel}</span>
                  )}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  );
}

/** Map a validated header spec to view props. Dates use the spec locale. */
export function documentHeaderProps(
  header: DocumentHeaderSpec,
  locale?: string,
): Omit<DocumentViewProps, "body"> {
  return {
    title: header.title,
    eyebrow: header.eyebrow,
    subtitle: header.subtitle,
    status: header.status,
    metadata: header.metadata,
    signatures: header.signatures.map((signature) => ({
      ...signature,
      signedOn: signature.signedOn
        ? (formatMergeValue(
            { id: "signed_on", label: "Signed on", type: "date" },
            signature.signedOn,
            locale,
          ) ?? undefined)
        : undefined,
    })),
  };
}

export function DocumentViewComposition(props: {
  spec: CompositionSpec<"document", DocumentViewSpec>;
  actions?: ReactNode;
}) {
  const { config } = props.spec;
  return (
    <DocumentView
      {...documentHeaderProps(config, config.locale)}
      body={config.body}
      actions={props.actions}
    />
  );
}
