"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { Button } from "../../components/Button";
import { FieldFrame, Select, TextArea, TextField } from "../../components/FormControls";
import { InlineBanner } from "../../components/InlineBanner";
import { SegmentedControl } from "../../components/SegmentedControl";
import { cx, focusRing } from "../../components/utils";
import type { CompositionSpec } from "../spec";
import { DocumentView, documentHeaderProps, type DocumentViewProps } from "./DocumentView";
import type { DocumentGeneratorSpec } from "./DocumentGenerator.validation";
import {
  mergeTemplate,
  type MergeFieldSpec,
  type MergeTemplateResult,
  type MergeValue,
  type MergeValues,
} from "./merge-template";

/** What the host receives: the filled Markdown and the merge report. */
export type DocumentGeneratorResult = MergeTemplateResult;

export type DocumentGeneratorPanel = "form" | "preview";

export type DocumentGeneratorProps = {
  /** Markdown subset with `{{field_id}}` merge tokens. */
  template: string;
  fields: MergeFieldSpec[];
  /** Controlled values. Omit them to let the generator own its values. */
  values?: MergeValues;
  defaultValues?: MergeValues;
  onValuesChange?: (values: Record<string, MergeValue>) => void;
  /**
   * Called with the filled Markdown and the merge report whenever either
   * changes. Unfilled fields appear as escaped `[Label]` text.
   */
  onChange?: (result: DocumentGeneratorResult) => void;
  /** Title block, metadata and signatures for the preview page. */
  document: Omit<DocumentViewProps, "body" | "onPlaceholderClick" | "titleAs">;
  /** Host-owned actions, such as Generate, Copy and Download. */
  actions?: ReactNode | ((result: DocumentGeneratorResult) => ReactNode);
  formTitle?: string;
  previewLabel?: string;
  formLabel?: string;
  /** Defaults to en-US. */
  locale?: string;
  /** The panel a narrow layout shows first. */
  defaultPanel?: DocumentGeneratorPanel;
  className?: string;
};

/**
 * A field form beside a live document preview. The preview highlights each
 * unfilled field; activating a highlight moves focus to its form control.
 * On a narrow container a Form and Preview switch replaces the two columns.
 */
export function DocumentGenerator(props: DocumentGeneratorProps) {
  const {
    template,
    fields,
    values: controlledValues,
    defaultValues,
    onValuesChange,
    onChange,
    document,
    actions,
    formTitle = "Details",
    previewLabel = "Preview",
    formLabel = "Form",
    locale,
    defaultPanel = "form",
    className,
  } = props;
  const [ownValues, setOwnValues] = useState<Record<string, MergeValue>>(() =>
    toRecord(defaultValues),
  );
  const values = controlledValues ?? ownValues;
  const [panel, setPanel] = useState<DocumentGeneratorPanel>(defaultPanel);
  const [focusRequest, setFocusRequest] = useState<{ id: string; seq: number } | null>(null);
  const controlIdPrefix = useId();
  const formHeadingId = useId();
  const previewHeadingId = useId();
  const formPanelId = useId();
  const previewPanelId = useId();

  const result = useMemo(
    () => mergeTemplate(template, fields, values, { locale }),
    [template, fields, values, locale],
  );
  const preview = useMemo(
    () => mergeTemplate(template, fields, values, { locale, placeholders: "link" }),
    [template, fields, values, locale],
  );

  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  const resultKey = JSON.stringify([
    result.markdown,
    result.missing,
    result.missingRequired,
    result.invalid,
    result.complete,
    result.used,
    result.unknown,
  ]);
  const lastKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (lastKeyRef.current === resultKey) return;
    lastKeyRef.current = resultKey;
    onChangeRef.current?.(result);
  }, [result, resultKey]);

  function updateValue(fieldId: string, value: MergeValue) {
    const next: Record<string, MergeValue> = {
      ...toRecord(values),
      [fieldId]: value,
    };
    if (controlledValues === undefined) setOwnValues(next);
    onValuesChange?.(next);
  }

  function focusField(fieldId: string) {
    setPanel("form");
    setFocusRequest((current) => ({ id: fieldId, seq: (current?.seq ?? 0) + 1 }));
  }

  useEffect(() => {
    if (!focusRequest || !fields.some((field) => field.id === focusRequest.id)) return;
    globalThis.document.getElementById(`${controlIdPrefix}-${focusRequest.id}`)?.focus();
  }, [controlIdPrefix, focusRequest, fields]);

  const fieldLabel = (id: string) => fields.find((field) => field.id === id)?.label ?? id;
  const attention = [
    ...result.missingRequired,
    ...result.invalid.filter((id) => !result.missingRequired.includes(id)),
  ];
  const renderedActions = typeof actions === "function" ? actions(result) : actions;

  return (
    <div data-document-generator className={cx("@container min-w-0", className)}>
      <div data-generator-switch className="mb-[var(--space-4)] @4xl:hidden">
        <SegmentedControl<DocumentGeneratorPanel>
          ariaLabel="Document generator view"
          intent="neutral"
          value={panel}
          onChange={setPanel}
          options={[
            { value: "form", label: formLabel },
            {
              value: "preview",
              label:
                result.missing.length > 0
                  ? `${previewLabel} (${result.missing.length})`
                  : previewLabel,
              ariaLabel:
                result.missing.length > 0
                  ? `${previewLabel}, ${result.missing.length} unfilled`
                  : undefined,
            },
          ]}
        />
      </div>
      <div className="grid min-w-0 items-start gap-[var(--space-6)] @4xl:grid-cols-[minmax(0,var(--size-document-form-column))_minmax(0,1fr)]">
        <section
          id={formPanelId}
          data-generator-form
          aria-labelledby={formHeadingId}
          className={cx(
            "min-w-0 rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] p-[var(--space-5)] @4xl:sticky @4xl:top-[var(--space-4)] @4xl:block",
            panel === "form" ? "block" : "hidden",
          )}
        >
          <h2
            id={formHeadingId}
            className="m-0 mb-[var(--space-4)] text-[length:var(--text-title)] font-[var(--font-weight-semibold)] leading-[var(--leading-title)] text-[var(--color-text-primary)]"
          >
            {formTitle}
          </h2>
          <div className="grid gap-[var(--space-4)]">
            {fields.map((field) => {
              const controlId = `${controlIdPrefix}-${field.id}`;
              const messageId = `${controlId}-message`;
              const rawValue = Object.hasOwn(values, field.id) ? values[field.id] : undefined;
              const helper = field.helper ?? defaultHelper(field);
              const error = result.invalid.includes(field.id) ? invalidMessage(field) : undefined;
              const describedBy = helper || error ? messageId : undefined;
              return (
                <FieldFrame
                  key={field.id}
                  htmlFor={controlId}
                  messageId={messageId}
                  label={field.label}
                  helper={helper}
                  error={error}
                  required={field.required}
                >
                  {renderGeneratorControl({
                    field,
                    controlId,
                    rawValue,
                    hasError: Boolean(error),
                    describedBy,
                    onChange: (next) => updateValue(field.id, next),
                  })}
                </FieldFrame>
              );
            })}
          </div>
          <div
            data-generator-footer
            className="mt-[var(--space-5)] grid gap-[var(--space-3)] border-t border-[var(--color-border-subtle)] pt-[var(--space-4)]"
          >
            {attention.length > 0 ? (
              <InlineBanner
                tone="warning"
                title={
                  attention.length === 1
                    ? "1 field needs a value"
                    : `${attention.length} fields need a value`
                }
                description={
                  <ul
                    aria-label="Fields that need a value"
                    className="m-0 mt-[var(--space-1)] flex list-none flex-wrap gap-x-[var(--space-3)] gap-y-[var(--space-1)] p-0"
                  >
                    {attention.map((id) => (
                      <li key={id}>
                        <button
                          type="button"
                          onClick={() => focusField(id)}
                          className={cx(
                            "rounded-[var(--radius-ui-xs)] text-left underline decoration-dotted underline-offset-2",
                            focusRing,
                          )}
                        >
                          {fieldLabel(id)}
                        </button>
                      </li>
                    ))}
                  </ul>
                }
              />
            ) : (
              <InlineBanner tone="success" title="All required fields have values." />
            )}
            {renderedActions ? (
              <div className="flex flex-wrap items-center gap-[var(--space-2)]">
                {renderedActions}
              </div>
            ) : null}
          </div>
        </section>
        <section
          id={previewPanelId}
          data-generator-preview
          aria-labelledby={previewHeadingId}
          className={cx("min-w-0 @4xl:block", panel === "preview" ? "block" : "hidden")}
        >
          <h2 id={previewHeadingId} className="sr-only">
            {previewLabel}
          </h2>
          <DocumentView
            {...document}
            titleAs="h3"
            body={preview.markdown}
            onPlaceholderClick={focusField}
          />
        </section>
      </div>
    </div>
  );
}

function renderGeneratorControl(args: {
  field: MergeFieldSpec;
  controlId: string;
  rawValue: MergeValue | undefined;
  hasError: boolean;
  describedBy: string | undefined;
  onChange: (value: MergeValue) => void;
}) {
  const { field, controlId, rawValue, hasError, describedBy, onChange } = args;
  const shared = {
    id: controlId,
    "aria-invalid": hasError || undefined,
    "aria-describedby": describedBy,
  };
  if (field.type === "textarea") {
    return (
      <TextArea
        {...shared}
        placeholder={field.placeholder}
        value={typeof rawValue === "string" ? rawValue : ""}
        onValueChange={onChange}
      />
    );
  }
  if (field.type === "select") {
    return (
      <Select
        {...shared}
        value={typeof rawValue === "string" ? rawValue : ""}
        options={[{ value: "", label: field.placeholder ?? "Select..." }, ...(field.options ?? [])]}
        onValueChange={(value) => onChange(value === "" ? null : value)}
      />
    );
  }
  const isNumeric =
    field.type === "number" || field.type === "currency" || field.type === "percent";
  return (
    <TextField
      {...shared}
      placeholder={field.placeholder}
      type={isNumeric ? "number" : field.type === "date" ? "date" : "text"}
      value={typeof rawValue === "string" || typeof rawValue === "number" ? rawValue : ""}
      onValueChange={(value) => {
        if (value === "" && (isNumeric || field.type === "date")) {
          onChange(null);
          return;
        }
        if (!isNumeric) {
          onChange(value);
          return;
        }
        const parsed = Number(value);
        onChange(Number.isFinite(parsed) ? parsed : value);
      }}
    />
  );
}

function toRecord(values: MergeValues | undefined): Record<string, MergeValue> {
  const record: Record<string, MergeValue> = {};
  for (const [key, value] of Object.entries(values ?? {})) {
    if (value !== undefined) record[key] = value;
  }
  return record;
}

function defaultHelper(field: MergeFieldSpec): string | undefined {
  if (field.type === "currency") return `Amount in ${field.currency ?? "USD"}.`;
  if (field.type === "percent") return "Enter 5 for 5%.";
  return undefined;
}

function invalidMessage(field: MergeFieldSpec): string {
  if (field.type === "date") return "Enter a valid date.";
  if (field.type === "select") return "Choose one of the options.";
  return "Enter a number.";
}

export type DocumentGeneratorCompositionProps = {
  spec: CompositionSpec<"document_generator", DocumentGeneratorSpec>;
  /** Called when the user activates a spec action. The host owns the effect. */
  onAction?: (actionId: string, result: DocumentGeneratorResult) => void;
  onChange?: (result: DocumentGeneratorResult) => void;
  onValuesChange?: (values: Record<string, MergeValue>) => void;
};

/**
 * Spec-driven generator. Field values in the spec seed the form. Spec actions
 * render only when the host passes `onAction`, so an action never does nothing.
 */
export function DocumentGeneratorComposition(props: DocumentGeneratorCompositionProps) {
  const { config } = props.spec;
  const { onAction } = props;
  const defaultValues = useMemo(() => {
    const values: Record<string, MergeValue> = {};
    for (const field of config.fields) {
      if (field.value !== undefined) values[field.id] = field.value;
    }
    return values;
  }, [config.fields]);

  return (
    <DocumentGenerator
      template={config.template}
      fields={config.fields}
      defaultValues={defaultValues}
      onChange={props.onChange}
      onValuesChange={props.onValuesChange}
      document={documentHeaderProps(config.document, config.locale)}
      formTitle={config.formTitle}
      locale={config.locale}
      actions={
        onAction && config.actions.length > 0
          ? (result) =>
              config.actions.map((action) => (
                <Button
                  key={action.id}
                  intent={action.intent}
                  disabled={action.requiresComplete && !result.complete}
                  onClick={() => onAction(action.id, result)}
                >
                  {action.label}
                </Button>
              ))
          : undefined
      }
    />
  );
}
