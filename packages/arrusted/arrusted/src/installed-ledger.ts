import type { ClientBase } from "pg";

export const conflictingLedgers =
  "Found two migration ledgers. Resolve the conflicting histories before continuing.";

/** A migration or restore must have one authoritative history. */
export async function installedLedger(client: ClientBase) {
  const { rows } = await client.query<{ current: boolean; legacy: boolean }>(
    `select to_regclass('public.kernel_applied_schema') is not null as current,
            to_regclass('public.autograph_applied_schema') is not null as legacy`,
  );
  const { current, legacy } = rows[0]!;
  if (current && legacy) throw new Error(conflictingLedgers);
  if (legacy) return "autograph_applied_schema" as const;
  if (current) return "kernel_applied_schema" as const;
  return null;
}
