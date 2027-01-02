# Retry a scheduled delivery

A successful update to employee E17 changes the record version even if the
employee number stays the same. Calling `importRecords()` again previews the
new version. Reusing the request ID alone can then return `idempotency_conflict`.

For retryable jobs, use two steps. First check the source columns against
the approved mapping and stop on drift. For each new submission,
prepare once in the job's trusted context and **persist before sending**.

```ts
import { previewMappedImport, applyRecordImport } from "arrusted/import/server";

const options = { mode: "mainline" as const, changeTypeId: "stock" };
// Explicitly ignored headers are present in mapping.columns with an empty target.
const descriptions = [mapping.recordIdColumn, mapping.effectiveStartColumn, mapping.changeLabelColumn, mapping.dateSourceColumn];
if (rows.some(row => Object.keys(row).some(key => !Object.hasOwn(mapping.columns, key) && !descriptions.includes(key)))) {
  throw new Error("Mapping review required");
}
const result = await previewMappedImport(definition, context, {
  ...options, asOf, mapping, rows, requestId,
});
if (!result.ok) throw new Error("Mapping review required");
if (!result.preview.count) return { status: "unchanged" };
const { input, schemaRevisionId } = result.preview;
const prepared = { input, options: { ...options, schemaRevisionId }, runId };
```

Save `prepared` as private JSON on the host's existing job record. Associate
one immutable batch with each request ID in the same app, tenant and actor.
Use `mode: "draft"` for review. Keep the original effective date, resolved
IDs, versions, change type and schema revision. Never acknowledge a delivery
before the host can recover it.

For **both the first send and every retry**, load that stored JSON and open
the same actor's context with `sourceRef` set to the stored run ID.

```ts
const receipt = await applyRecordImport(definition, context, saved.input, saved.options);
```

Record the returned change set ID. On a lost reply, retry this step only.
A confirmed stale refusal requires fresh review. A changed batch requires
a new request ID.
