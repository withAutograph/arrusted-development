"use client";
import { useMemo } from "react";
import { useRouter } from "next/navigation";
import { Canvas, CopySessionButton } from "arrusted/canvas";
import { createCanvasClient } from "arrusted/canvas/client";
import type { DataDefinition } from "arrusted/data";
import * as mutations from "../data/actions";
export function CanvasWorkspace({
  definition,
  sessionId,
  canApprove,
  canDraft,
}: {
  definition: DataDefinition;
  sessionId: string;
  canApprove: boolean;
  canDraft: boolean;
}) {
  const router = useRouter();
  const client = useMemo(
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
  return (
    <Canvas
      client={client}
      headerActions={<CopySessionButton sessionId={sessionId} />}
      sessionId={sessionId}
    />
  );
}
