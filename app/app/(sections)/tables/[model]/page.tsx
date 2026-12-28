import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { SchemaAuthorizationGrant } from "arrusted";
import artifact from "../../../../.generated/release/app-artifact.json";
import { starterAccess } from "../../../data/canvas";
import { definition, publishedContext, tableLabel } from "../../../data/context";
import { displayValue } from "../../../../features/explore/display-value";
import { calendarDate } from "../../../../features/explore/navigation";
import { tablePreview } from "../../../../features/explore/preview";
import { RecordEntry } from "../../../../features/records/record-entry";
import { OpenToday } from "../../../workspace/local-day";
import { NewSession } from "../../../workspace/new-session";

type Props = { params: Promise<{ model: string }>; searchParams: Promise<{ date?: string }> };

async function Table({ params, searchParams }: Props) {
  const { model: modelId } = await params;
  const model = definition.models.find((item) => item.id === modelId);
  if (!model) notFound();
  const { date } = await searchParams;
  const asOf = calendarDate(date);
  if (!asOf)
    return <OpenToday timeZone={definition.defaultTimeZone} invalid={date !== undefined} />;
  const { authorization_policy } = artifact.extras as {
    authorization_policy?: { grants?: SchemaAuthorizationGrant[] };
  };
  const [viewer, context] = await Promise.all([starterAccess(), publishedContext()]);
  const { fields, rows, more } = await tablePreview(
    definition,
    context,
    model,
    asOf,
    authorization_policy?.grants,
  );
  return (
    <main key={asOf} className="page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1>{tableLabel(model)}</h1>
        <NewSession title={tableLabel(model)} models={[model.id]} asOf={asOf} />
      </div>
      <p>
        Published as of {asOf}.{" "}
        <Link className="underline" href={`/tables/${model.id}`}>
          Today
        </Link>{" "}
        {more && `Showing ${rows.length} records. `}
        {viewer.canDraft
          ? "Open Canvas to browse and edit."
          : "Open Canvas to browse in read-only mode."}
      </p>
      {!rows.length ? (
        <p>No published records to show.</p>
      ) : fields.length ? (
        <div className="record-preview">
          <table aria-label="Published records">
            <thead>
              <tr>
                {fields.map((field) => (
                  <th key={field.id} scope="col">
                    {String(field.label ?? field.name)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  {fields.map((field) => (
                    <td key={field.id} className="max-w-xs truncate">
                      {Object.hasOwn(row.values, field.name)
                        ? displayValue(field, row.values[field.name])
                        : "Unavailable"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>No readable fields to show.</p>
      )}
      {viewer.canDraft && (
        <RecordEntry
          key={String(viewer.canApprove)}
          canApplyDirectly={viewer.canApprove}
          models={[model]}
          schemaModels={definition.models}
          initialDate={asOf}
        />
      )}
    </main>
  );
}
export default function Page(props: Props) {
  return (
    <Suspense fallback={<p>Loading table…</p>}>
      <Table {...props} />
    </Suspense>
  );
}
