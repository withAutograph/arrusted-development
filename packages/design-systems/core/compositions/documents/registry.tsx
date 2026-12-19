// Registry adapter for the `document` and `document_generator` composition types.
//
// Core's default `compositionRegistry` stays free of TipTap/ProseMirror so
// importing `arrusted/ui` does not bundle rich-text dependencies. An app that
// renders document compositions through `compositionRegistry` registers them
// once at its root:
//
//   import { compositionRegistry } from "arrusted/ui";
//   import { registerDocumentCompositions } from "arrusted/ui/documents";
//   registerDocumentCompositions(compositionRegistry);

import type { CompositionDefinition, CompositionRegistry, CompositionSpec } from "../spec";
import { DocumentGeneratorComposition } from "./DocumentGenerator";
import {
  validateDocumentGeneratorSpec,
  type DocumentGeneratorSpec,
} from "./DocumentGenerator.validation";
import { DocumentViewComposition } from "./DocumentView";
import { validateDocumentViewSpec, type DocumentViewSpec } from "./DocumentView.validation";

export const DOCUMENT_COMPOSITION_TYPE = "document";
export const DOCUMENT_GENERATOR_COMPOSITION_TYPE = "document_generator";

export const documentCompositionDefinition: CompositionDefinition<DocumentViewSpec> = {
  type: DOCUMENT_COMPOSITION_TYPE,
  description:
    "A read-only document page with a title block, metadata, a Markdown body and signatures.",
  validate: validateDocumentViewSpec,
  render: ({ spec }) => (
    <DocumentViewComposition spec={spec as CompositionSpec<"document", DocumentViewSpec>} />
  ),
  capabilities: {
    importName: "DocumentViewComposition",
    importPath: "arrusted/ui/documents",
    description:
      "Write the body in the supported Markdown subset: headings, paragraphs, lists, bold, italic and links. Raw HTML shows as text. Links accept relative paths and https URLs only.",
    interactions: ["link", "print"],
    example: {
      type: DOCUMENT_COMPOSITION_TYPE,
      config: validateDocumentViewSpec({
        title: "Services agreement",
        eyebrow: "Acme",
        status: { label: "Draft", tone: "warning" },
        metadata: [
          { id: "party", label: "Counterparty", value: "Beta Corp" },
          { id: "start", label: "Start date", value: "2026-10-01" },
        ],
        body: "## Scope\n\nAcme provides the services listed in the order form.\n\n## Term\n\nThe agreement runs for **12 months**.",
        signatures: [
          { id: "acme", role: "For Acme" },
          { id: "beta", role: "For Beta Corp" },
        ],
      }),
    },
  },
};

export const documentGeneratorCompositionDefinition: CompositionDefinition<DocumentGeneratorSpec> =
  {
    type: DOCUMENT_GENERATOR_COMPOSITION_TYPE,
    description: "A field form beside a live document preview that fills {{field_id}} tokens.",
    validate: validateDocumentGeneratorSpec,
    render: ({ spec }) => (
      <DocumentGeneratorComposition
        spec={spec as CompositionSpec<"document_generator", DocumentGeneratorSpec>}
      />
    ),
    capabilities: {
      importName: "DocumentGeneratorComposition",
      importPath: "arrusted/ui/documents",
      description:
        "Write the template in the supported Markdown subset with {{field_id}} tokens. Every token names a field. Merged values are escaped, so a value cannot add a link or a heading. Actions render only when the host handles them.",
      interactions: ["edit", "preview"],
      example: {
        type: DOCUMENT_GENERATOR_COMPOSITION_TYPE,
        config: validateDocumentGeneratorSpec({
          template:
            "Dear {{contact_name}},\n\nAcme will provide the services from **{{start_date}}** for a monthly fee of {{monthly_fee}}.",
          fields: [
            { id: "contact_name", label: "Contact name", type: "text", required: true },
            { id: "start_date", label: "Start date", type: "date", required: true },
            { id: "monthly_fee", label: "Monthly fee", type: "currency", currency: "USD" },
          ],
          document: { title: "Services letter", metadata: [], signatures: [] },
          actions: [],
        }),
      },
    },
  };

/**
 * Registers `document` and `document_generator` on `registry` once.
 * Subsequent calls (such as after HMR) are no-ops.
 */
export function registerDocumentCompositions(registry: CompositionRegistry): void {
  const existing = new Set(registry.list().map((entry) => entry.type));
  if (!existing.has(DOCUMENT_COMPOSITION_TYPE)) {
    registry.register(documentCompositionDefinition);
  }
  if (!existing.has(DOCUMENT_GENERATOR_COMPOSITION_TYPE)) {
    registry.register(documentGeneratorCompositionDefinition);
  }
}
