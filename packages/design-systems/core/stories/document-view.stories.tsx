import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { Button } from "../components";
import {
  DocumentGenerator,
  DocumentGeneratorComposition,
  DocumentView,
  mergeTemplate,
  validateDocumentGeneratorSpec,
  type DocumentGeneratorResult,
  type MergeFieldSpec,
} from "../compositions/documents";

const meta = {
  title: "Design System/Compositions/Document",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-[var(--color-bg-page)] px-[var(--space-4)] py-[var(--space-6)] text-[var(--color-text-primary)] sm:px-[var(--space-6)]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const agreementTemplate = `## 1. Services

Beta Corp will provide support services at the {{service_tier}} tier to {{client_name}} (the Client) from {{start_date}}. [Schedule A](#schedule-a) describes the services in detail.

## 2. Fees

The Client will pay {{monthly_fee}} each month. Beta Corp will invoice on the first business day of each month. Payment is due within {{payment_days}} days of the invoice date.

## 3. Term

This agreement runs for {{term_months}} months. It renews for the same term unless either party gives written notice 30 days before the end of the term.

## 4. Service levels

- Beta Corp will answer priority requests within four business hours.
- Monthly uptime will stay at or above {{uptime_target}}.
- Beta Corp will send a service report each quarter.

## 5. Contacts

The Client names {{client_contact}} as the contact for this agreement.`;

const agreementFields: MergeFieldSpec[] = [
  { id: "client_name", label: "Client name", type: "text", required: true },
  { id: "client_contact", label: "Client contact", type: "text", required: true },
  {
    id: "service_tier",
    label: "Service tier",
    type: "select",
    required: true,
    options: [
      { value: "standard", label: "Standard" },
      { value: "priority", label: "Priority" },
    ],
  },
  { id: "start_date", label: "Start date", type: "date", required: true },
  { id: "monthly_fee", label: "Monthly fee", type: "currency", currency: "USD", required: true },
  { id: "payment_days", label: "Payment terms (days)", type: "number" },
  { id: "term_months", label: "Term (months)", type: "number", required: true },
  { id: "uptime_target", label: "Uptime target", type: "percent" },
];

const agreementValues = {
  client_name: "Acme",
  client_contact: "A. Example",
  service_tier: "priority",
  start_date: "2026-10-01",
  monthly_fee: 4200,
  payment_days: 30,
  term_months: 12,
  uptime_target: 99.9,
};

const agreementHeader = {
  eyebrow: "Services agreement",
  title: "Support services for Acme",
  subtitle: "Between Beta Corp and Acme",
  metadata: [
    { id: "reference", label: "Reference", value: "SA-2026-014" },
    { id: "effective", label: "Effective date", value: "October 1, 2026" },
    { id: "owner", label: "Owner", value: "Group A" },
  ],
};

export const ReadOnlyDocument: Story = {
  render: () => {
    const { markdown } = mergeTemplate(agreementTemplate, agreementFields, agreementValues);
    return (
      <DocumentView
        {...agreementHeader}
        titleAs="h1"
        status={{ label: "Signed", tone: "success" }}
        body={markdown}
        actions={
          <>
            <Button size="sm" intent="secondary" onClick={() => window.print()}>
              Print
            </Button>
            <Button size="sm" intent="secondary">
              Download
            </Button>
          </>
        }
        signatures={[
          {
            id: "beta",
            role: "For Beta Corp",
            name: "B. Example",
            title: "Head of Services",
            signedOn: "September 18, 2026",
          },
          {
            id: "acme",
            role: "For Acme",
            name: "A. Example",
            title: "Operations Lead",
            signedOn: "September 19, 2026",
          },
        ]}
      />
    );
  },
};

const generatorSpec = validateDocumentGeneratorSpec({
  template: agreementTemplate,
  fields: agreementFields.map((field) => ({
    ...field,
    value:
      field.id === "client_name"
        ? "Acme"
        : field.id === "service_tier"
          ? "priority"
          : field.id === "payment_days"
            ? 30
            : undefined,
  })),
  document: {
    eyebrow: "Services agreement",
    title: "Support services",
    subtitle: "Between Beta Corp and the Client",
    status: { label: "Draft", tone: "warning" },
    metadata: [
      { id: "reference", label: "Reference", value: "SA-2026-015" },
      { id: "owner", label: "Owner", value: "Group A" },
    ],
    signatures: [
      { id: "beta", role: "For Beta Corp", name: "B. Example", title: "Head of Services" },
      { id: "client", role: "For the Client" },
    ],
  },
  actions: [
    { id: "generate", label: "Generate document", intent: "primary" },
    { id: "copy", label: "Copy Markdown", requiresComplete: false },
  ],
  formTitle: "Agreement details",
});

function GeneratorHarness() {
  const [lastAction, setLastAction] = useState("No action yet.");
  return (
    <div className="mx-auto grid max-w-[1200px] gap-[var(--space-3)]">
      <DocumentGeneratorComposition
        spec={{ type: "document_generator", config: generatorSpec }}
        onAction={(actionId, result) =>
          setLastAction(
            `${actionId}: ${result.markdown.length} characters, ${result.missing.length} unfilled`,
          )
        }
      />
      <p
        role="status"
        className="m-0 text-[length:var(--text-caption)] text-[var(--color-text-muted)]"
      >
        {lastAction}
      </p>
    </div>
  );
}

export const Generator: Story = {
  render: () => <GeneratorHarness />,
};

export const GeneratorNarrow: Story = {
  render: () => (
    <div className="mx-auto max-w-[390px]">
      <GeneratorHarness />
    </div>
  ),
};

const offerTemplate = `Dear {{recipient_name}},

We are pleased to confirm the role of **{{role_title}}** in {{group_name}} at Acme. Your start date will be {{start_date}}, reporting to {{lead_name}}.

## Terms

- Annual amount: {{annual_amount}}, paid twice a month.
- Target rate: {{target_rate}} of the annual amount, based on group and individual results.
- Coverage: standard group coverage from your first day.

## Next steps

Please sign and return this letter by {{respond_by}}.

We look forward to working with you.`;

const offerFields: MergeFieldSpec[] = [
  { id: "recipient_name", label: "Recipient name", type: "text", required: true },
  { id: "role_title", label: "Role title", type: "text", required: true },
  {
    id: "group_name",
    label: "Group",
    type: "select",
    required: true,
    options: [
      { value: "group-a", label: "Group A" },
      { value: "group-b", label: "Group B" },
      { value: "segment-1", label: "Segment 1" },
    ],
  },
  { id: "lead_name", label: "Lead name", type: "text", required: true },
  { id: "start_date", label: "Start date", type: "date", required: true },
  {
    id: "annual_amount",
    label: "Annual amount",
    type: "currency",
    currency: "USD",
    fractionDigits: 0,
    required: true,
  },
  { id: "target_rate", label: "Target rate", type: "percent", required: true },
  { id: "respond_by", label: "Respond by", type: "date", required: true },
];

function LetterGeneratorHarness() {
  const [result, setResult] = useState<DocumentGeneratorResult | null>(null);
  const [copied, setCopied] = useState(false);
  return (
    <div className="mx-auto max-w-[1200px]">
      <DocumentGenerator
        template={offerTemplate}
        fields={offerFields}
        defaultValues={{
          recipient_name: "Jordan Rivera",
          role_title: "Senior Lead",
          group_name: "group-a",
          lead_name: "Sam Lee",
          annual_amount: 118000,
        }}
        formTitle="Letter details"
        onChange={(next) => {
          setResult(next);
          setCopied(false);
        }}
        document={{
          eyebrow: "Confirmation letter",
          title: "Role confirmation",
          subtitle: "Acme, 100 Example Street, Springfield",
          status: { label: "Draft", tone: "warning" },
          metadata: [
            { id: "reference", label: "Reference", value: "REF-2291" },
            { id: "level", label: "Level", value: "Level 3" },
            { id: "location", label: "Location", value: "Springfield" },
          ],
          signatures: [
            { id: "acme", role: "For Acme", name: "Sam Lee", title: "Group A Lead" },
            { id: "recipient", role: "Accepted by", name: "Jordan Rivera" },
          ],
        }}
        actions={(current) => (
          <>
            <Button intent="primary" disabled={!current.complete}>
              Send for signature
            </Button>
            <Button
              intent="secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(current.markdown);
                setCopied(true);
              }}
            >
              {copied ? "Copied" : "Copy Markdown"}
            </Button>
          </>
        )}
      />
      <p className="sr-only" role="status">
        {result?.complete ? "The letter is complete." : ""}
      </p>
    </div>
  );
}

export const LetterGenerator: Story = {
  name: "Letter generator",
  render: () => <LetterGeneratorHarness />,
};
