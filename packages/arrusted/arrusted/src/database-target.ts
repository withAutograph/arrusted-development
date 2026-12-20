import { createHash } from "node:crypto";
import type { PoolClient } from "pg";

export type DatabaseTarget = {
  environment: "local" | "preview" | "production";
  hostname: string;
  port: number;
  database: string;
  schema: "public";
  runtimeRole: string;
  migratorRole: string;
};
type ConnectionPurpose = "migrator" | "runtime";
const identityMismatch = "protected_installer_identity_mismatch";
const reject = (reason: string): never => {
  throw new Error(`${identityMismatch}: ${reason}`);
};

/** Validate a direct connection before pg can apply query-string endpoint overrides. */
export function assertProtectedConnection(
  urlInput: string,
  resource: DatabaseTarget,
  purpose: ConnectionPurpose,
): void {
  const url = new URL(urlInput);
  if (!["postgres:", "postgresql:"].includes(url.protocol))
    reject("Use a PostgreSQL connection URL.");
  if (url.hostname !== resource.hostname || url.hostname.includes("-pooler."))
    reject("Use the direct PostgreSQL hostname for the configured target.");
  if (Number(url.port || 5432) !== resource.port)
    reject("Use the PostgreSQL port configured for this target.");
  if (decodeURIComponent(url.pathname.slice(1)) !== resource.database)
    reject("Select the configured database in the URL path.");
  if (
    decodeURIComponent(url.username) !==
    (purpose === "migrator" ? resource.migratorRole : resource.runtimeRole)
  )
    reject(`Use the configured ${purpose} login in the PostgreSQL URL.`);
  if (
    url.hash ||
    [...url.searchParams.keys()].some((key) => !["sslmode", "channel_binding"].includes(key)) ||
    url.searchParams.getAll("sslmode").length !== 1 ||
    url.searchParams.getAll("channel_binding").length > 1 ||
    (url.searchParams.has("channel_binding") &&
      url.searchParams.get("channel_binding") !== "require")
  )
    reject(
      "Remove URL fragments and supply only one sslmode and optional channel_binding=require.",
    );
  if (resource.environment === "local") {
    if (resource.hostname !== "127.0.0.1" || url.searchParams.get("sslmode") !== "disable")
      reject("Use 127.0.0.1 with sslmode=disable for the local database.");
  } else if (
    url.searchParams.get("sslmode") !== "verify-full" ||
    ["127.0.0.1", "localhost"].includes(resource.hostname)
  )
    reject("Use a remote database host with sslmode=verify-full.");
}

/** Read-only actual role/schema preflight; provider resource IDs still require provider readback. */
export async function verifyDatabaseConnection(
  client: PoolClient,
  resource: DatabaseTarget,
  purpose: ConnectionPurpose,
): Promise<void> {
  const { rows } = await client.query(
    "select current_database() as database, current_schema() as schema, current_user as role, session_user as login",
  );
  const expected = purpose === "migrator" ? resource.migratorRole : resource.runtimeRole;
  const connected = rows[0];
  if (connected?.database !== resource.database)
    reject("The connected database differs from the target. Check the database name in the URL.");
  if (connected.schema !== resource.schema)
    reject("The active schema must be public. Check the login’s search_path for this database.");
  if (connected.login !== expected) reject(`Connect directly as the configured ${purpose} login.`);
  if (connected.role !== expected)
    reject(
      "The active role differs from the login. Remove any session override or persistent role default for this login or database, then reconnect.",
    );
  if (purpose === "migrator") {
    // USAGE requires inherited privileges, but reports true for any superuser.
    const owner = await client.query(
      `select d.datdba = r.oid or
         (not r.rolsuper and pg_catalog.pg_has_role(r.oid, d.datdba, 'USAGE')) as owns_database
       from pg_catalog.pg_database d cross join pg_catalog.pg_roles r
       where d.datname = pg_catalog.current_database() and r.rolname = current_user`,
    );
    if (owner.rows[0]?.owns_database !== true) {
      throw new Error(
        `${identityMismatch}: The connected migration login must own the database or inherit the database owner's privileges. Superusers must own the database directly.`,
      );
    }
  }
}

/** Run the same least-privilege check from a trusted migrator before any protected write. */
export async function verifyRuntimeRolePrivileges(
  client: PoolClient,
  resource: DatabaseTarget,
): Promise<void> {
  const executionOwner = workerCapabilityRole(resource, "execution_owner");
  const privileges = await client.query(
    `select
    exists(select 1 from pg_roles r where pg_has_role($1,r.oid,'MEMBER') and
      (r.rolsuper or r.rolcreatedb or r.rolcreaterole or r.rolreplication or r.rolbypassrls or r.rolname in
      ('neon_superuser','pg_write_all_data','pg_read_all_data','pg_execute_server_program','pg_read_server_files','pg_write_server_files'))) as elevated,
    exists(select 1 from pg_roles r where pg_has_role($1,r.oid,'MEMBER') and has_database_privilege(r.oid,current_database(),'CREATE')) as database_create,
    exists(select 1 from pg_namespace n cross join pg_roles r where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and pg_has_role($1,r.oid,'MEMBER') and has_schema_privilege(r.oid,n.oid,'CREATE')) as schema_create,
    exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and pg_has_role($1,c.relowner,'MEMBER')) as owns_objects,
    pg_has_role($1,$2,'MEMBER') as migrator_member,
    exists(select 1 from pg_roles r where r.rolname=$3 and pg_has_role($1,r.oid,'MEMBER')) as execution_owner_member`,
    [resource.runtimeRole, resource.migratorRole, executionOwner],
  );
  const row = privileges.rows[0];
  if (row?.elevated)
    reject("The application login has elevated privileges. Use a restricted PostgreSQL login.");
  if (row?.database_create || row?.schema_create)
    reject(
      "The application login can create database objects. Use a login without CREATE privileges.",
    );
  if (row?.owns_objects)
    reject("The application login owns objects in public. Use a separate non-owner login.");
  if (row?.migrator_member || row?.execution_owner_member)
    reject(
      "The application login belongs to a migration or execution owner role. Use a separate login.",
    );
  if (!row || Object.values(row).some((value) => value !== false))
    reject(
      "Could not confirm application login privileges. Check the runtime and Auth login settings.",
    );
}

function workerCapabilityRole(resource: DatabaseTarget, capability: "execution_owner"): string {
  const normalized = `${resource.database}__${resource.schema}__kernel_${capability}`
    .toLowerCase()
    .replace(/[_\s-]+/gu, "_")
    .replace(/[^a-z0-9_]/gu, "")
    .replace(/^_+|_+$/gu, "");
  if (Buffer.byteLength(normalized) <= 63) return normalized;
  return `${normalized.slice(0, 46)}_${createHash("md5").update(normalized).digest("hex").slice(0, 16)}`;
}
