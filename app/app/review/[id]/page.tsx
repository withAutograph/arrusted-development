import { Suspense } from "react";
import { SectionShell } from "../../workspace/section-shell";
import { notFound } from "next/navigation";
import { starterAccess } from "../../data/canvas";
import { definition } from "../../data/context";
import { ProposalWorkspace } from "../../workspace/canvas";

type Props = { params: Promise<{ id: string }> };

export default function Page({ params }: Props) {
  return (
    <Suspense fallback={<p>Loading proposal…</p>}>
      <ReviewLink params={params} />
    </Suspense>
  );
}

async function ReviewLink({ params }: Props) {
  const { id } = await params;
  if (!/^[1-9][0-9]*$/.test(id) || !Number.isSafeInteger(Number(id))) notFound();
  return (
    <SectionShell reviewId={Number(id)}>
      <Proposal id={Number(id)} />
    </SectionShell>
  );
}

async function Proposal({ id }: { id: number }) {
  const { canApprove, canDraft } = await starterAccess();
  return (
    <main className="canvas-shell">
      <ProposalWorkspace
        definition={definition}
        id={id}
        canApprove={canApprove}
        canDraft={canDraft}
      />
    </main>
  );
}
