import { Suspense } from "react";
import { notFound } from "next/navigation";
import { canvas, starterAccess } from "../../../data/canvas";
import { definition } from "../../../data/context";
import { RecordEntry } from "../../../../features/records/record-entry";
import { CanvasWorkspace } from "../../../workspace/canvas";
async function Workspace({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  const [session, viewer] = await Promise.all([canvas.sessions.get(sessionId), starterAccess()]);
  if (!session) notFound();
  return (
    <>
      {viewer.canDraft && (
        <RecordEntry
          key={String(viewer.canApprove)}
          canApplyDirectly={viewer.canApprove}
          models={definition.models.filter((model) => session.models.includes(model.id))}
          schemaModels={definition.models}
          initialDate={session.asOf}
        />
      )}
      <div className="canvas-shell">
        <CanvasWorkspace
          definition={definition}
          sessionId={sessionId}
          canApprove={viewer.canApprove}
          canDraft={viewer.canDraft}
        />
      </div>
    </>
  );
}
export default function Page(props: { params: Promise<{ sessionId: string }> }) {
  return (
    <Suspense fallback={<p>Loading canvas…</p>}>
      <Workspace {...props} />
    </Suspense>
  );
}
