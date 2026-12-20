import { Suspense } from "react";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { definition, starterAccess, tableLabel } from "../../../data/canvas";
import { RecordEntry } from "../../../../features/records/record-entry";
import { NewSession } from "../../../workspace/new-session";
async function Table({ params }: { params: Promise<{ model: string }> }) {
  const { model: modelId } = await params;
  const model = definition.models.find((item) => item.id === modelId);
  if (!model) notFound();
  await connection();
  const viewer = await starterAccess();
  return (
    <main className="page">
      <h1>{tableLabel(model)}</h1>
      <p>
        {viewer.canDraft
          ? "Open a Canvas session to view and edit this table, import CSV, and review changes before saving."
          : "You have read-only access. Open a Canvas session to view this table."}
      </p>
      <NewSession title={tableLabel(model)} models={[model.id]} />
      {viewer.canDraft && (
        <RecordEntry
          key={String(viewer.canApprove)}
          canApplyDirectly={viewer.canApprove}
          models={[model]}
          schemaModels={definition.models}
          initialDate={new Date().toISOString().slice(0, 10)}
        />
      )}
    </main>
  );
}
export default function Page(props: { params: Promise<{ model: string }> }) {
  return (
    <Suspense fallback={<p>Loading table…</p>}>
      <Table {...props} />
    </Suspense>
  );
}
