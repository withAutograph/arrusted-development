"use client";
import { useMemo } from "react";
import { useRouter } from "next/navigation";
import { Canvas, CopySessionButton, ProposalReview } from "arrusted/canvas";
import { createCanvasClient } from "arrusted/canvas/client";
import type { DataDefinition } from "arrusted/data";
import * as mutations from "../data/actions";
type Access = { definition: DataDefinition; canApprove: boolean; canDraft: boolean };
function useClient({ definition, canApprove, canDraft }: Access) {
  const router = useRouter();
  return useMemo(
    () =>
      createCanvasClient(
        { mutations, readUrl: "/api/canvas/read", eventsUrl: "/api/canvas/events" },
        definition,
        {
          canApprove,
          canDraft,
          authors: false,
          sessions: {
            home: "/",
            href: (id) => `/starter/${id}`,
            navigate: (href) => router.push(href),
          },
        },
      ),
    [definition, canApprove, canDraft, router],
  );
}
export function ProposalWorkspace({ id, ...access }: Access & { id: number }) {
  const client = useClient(access);
  return <ProposalReview client={client} id={id} href={(target) => `/review/${target}`} />;
}

export function CanvasWorkspace({ sessionId, ...access }: Access & { sessionId: string }) {
  const client = useClient(access);
  return (
    <Canvas
      client={client}
      headerActions={<CopySessionButton sessionId={sessionId} />}
      sessionId={sessionId}
    />
  );
}
