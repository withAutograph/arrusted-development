import { CANVAS_GRANT_SCOPE, type GrantKind } from "./agent-grant-policy";

/**
 * The consent `referenceId` of one grant: the app and the organization,
 * encoded unambiguously. One consent row per user, client and reference, so
 * granting a second app never touches the first.
 */
export function agentGrantReference(appId: string, organizationId: string): string {
  return JSON.stringify([appId, organizationId]);
}

/**
 * The consent `referenceId` of a canvas grant: the person's canvas for the
 * app and organization. Its shape never parses as an agent reference.
 */
export function canvasGrantReference(appId: string, organizationId: string): string {
  return JSON.stringify([CANVAS_GRANT_SCOPE, appId, organizationId]);
}

/** The app and organization of a canvas consent `referenceId`, or null. */
export function parseCanvasGrantReference(
  referenceId: string | null | undefined,
): { appId: string; organizationId: string } | null {
  if (typeof referenceId !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(referenceId);
    if (
      Array.isArray(parsed) &&
      parsed.length === 3 &&
      parsed[0] === CANVAS_GRANT_SCOPE &&
      typeof parsed[1] === "string" &&
      typeof parsed[2] === "string" &&
      parsed[1].length > 0 &&
      parsed[2].length > 0 &&
      canvasGrantReference(parsed[1], parsed[2]) === referenceId
    )
      return { appId: parsed[1], organizationId: parsed[2] };
  } catch {
    // Not a canvas reference.
  }
  return null;
}

/** The consent `referenceId` of a grant of one kind. */
export function grantReference(kind: GrantKind, appId: string, organizationId: string): string {
  return kind === "canvas"
    ? canvasGrantReference(appId, organizationId)
    : agentGrantReference(appId, organizationId);
}

/** The app and organization of a consent `referenceId`, or null. */
export function parseAgentGrantReference(
  referenceId: string | null | undefined,
): { appId: string; organizationId: string } | null {
  if (typeof referenceId !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(referenceId);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string" &&
      parsed[0].length > 0 &&
      parsed[1].length > 0 &&
      agentGrantReference(parsed[0], parsed[1]) === referenceId
    )
      return { appId: parsed[0], organizationId: parsed[1] };
  } catch {
    // Not a grant reference.
  }
  return null;
}
