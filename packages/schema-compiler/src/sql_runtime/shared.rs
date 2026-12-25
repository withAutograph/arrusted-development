use super::RuntimeSqlFunction;

pub(super) fn functions() -> Vec<RuntimeSqlFunction> {
    vec![
        RuntimeSqlFunction {
            signature: "kernel_unique_key(text,text)",
            sql: KERNEL_UNIQUE_KEY.trim().to_string(),
        },
        RuntimeSqlFunction {
            signature: "kernel_canonical_json(jsonb)",
            sql: KERNEL_CANONICAL_JSON.trim().to_string(),
        },
        RuntimeSqlFunction {
            signature: "kernel_physical_identifier(text)",
            sql: KERNEL_PHYSICAL_IDENTIFIER.trim().to_string(),
        },
        RuntimeSqlFunction {
            signature: "kernel_shared_lookup_values_bootstrap(jsonb,jsonb,jsonb)",
            sql: KERNEL_SHARED_LOOKUP_VALUES_BOOTSTRAP.trim().to_string(),
        },
        RuntimeSqlFunction {
            signature: "kernel_shared_draft_field_values_bootstrap(jsonb,jsonb)",
            sql: KERNEL_SHARED_DRAFT_FIELD_VALUES_BOOTSTRAP
                .trim()
                .to_string(),
        },
        RuntimeSqlFunction {
            signature: "kernel_policy_reject_unsupported_capability(text,text,text)",
            sql: KERNEL_POLICY_REJECT_UNSUPPORTED_CAPABILITY
                .trim()
                .to_string(),
        },
    ]
}

// Lookup snapshots preserve submitted spellings. Match the typed columns
// used by entities without rewriting stored values or conflict details.
const KERNEL_UNIQUE_KEY: &str = r#"
create or replace function kernel_unique_key(kind text, scalar text)
returns jsonb language sql immutable strict parallel safe security invoker
set search_path = pg_catalog
as $kernel$
  select case kind
    when 'number' then to_jsonb(scalar::numeric)
    -- Only parse the explicit-offset ISO form accepted by apply. Relative
    -- inputs such as 'now' must never enter an immutable index expression.
    when 'datetime' then case
      when scalar ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
        then to_jsonb(extract(epoch from scalar::timestamptz))
      else to_jsonb(scalar) end
    else to_jsonb(scalar)
  end
$kernel$;
"#;

const KERNEL_CANONICAL_JSON: &str = r#"
create or replace function kernel_canonical_json(value jsonb)
returns text
language plpgsql
immutable
strict
parallel safe
security invoker
set search_path from current
as $kernel$
declare
  kind text := jsonb_typeof(value);
  result text;
begin
  if kind = 'object' then
    select '{' || coalesce(string_agg(
      to_json(entry.key)::text || ':' || case
        when jsonb_typeof(entry.value) in ('object', 'array') then kernel_canonical_json(entry.value)
        else entry.value::text
      end,
      ',' order by entry.key
    ), '') || '}'
    into result
    from jsonb_each(value) as entry(key, value);
    return result;
  elsif kind = 'array' then
    select '[' || coalesce(string_agg(
      case
        when jsonb_typeof(entry.value) in ('object', 'array') then kernel_canonical_json(entry.value)
        else entry.value::text
      end,
      ',' order by entry.ordinality
    ), '') || ']'
    into result
    from jsonb_array_elements(value) with ordinality as entry(value, ordinality);
    return result;
  else
    return value::text;
  end if;
end;
$kernel$;
"#;

// Compatibility endpoints that return raw records cannot preserve the
// compiled authorization contract. Policy-absent issued releases retain them.
const KERNEL_POLICY_REJECT_UNSUPPORTED_CAPABILITY: &str = r#"
create or replace function kernel_policy_reject_unsupported_capability(
  app_id text,
  customer_id text,
  capability text
)
returns void
language plpgsql
volatile
security invoker
set search_path from current
as $kernel$
declare
  snapshot jsonb;
begin
  if app_id is null or btrim(app_id) = ''
     or customer_id is null or btrim(customer_id) = '' then
    return;
  end if;
  perform set_config('kernel.app_id', app_id, true);
  perform set_config('kernel.customer_id', customer_id, true);
  if not exists (
    select 1
    from schema_revision revision
    where revision.app_id = $1
      and revision.customer_id = $2
      and revision.activated_at is not null
  ) then
    return;
  end if;
  snapshot := kernel_policy_active_snapshot(app_id, customer_id);
  if coalesce((snapshot->>'declared')::boolean, false) then
    perform kernel_policy_request_actor(app_id, customer_id);
    raise exception 'unsupported_capability: %', capability;
  end if;
end;
$kernel$
"#;

const KERNEL_PHYSICAL_IDENTIFIER: &str = r#"
create or replace function kernel_fnv1a64_hex(value text)
returns text
language plpgsql
immutable
strict
parallel safe
security invoker
set search_path from current
as $kernel$
declare
  bytes bytea := convert_to(value, 'UTF8');
  hash bigint := -3750763034362895579;
  unsigned_hash numeric;
  position integer;
begin
  if octet_length(bytes) > 0 then
    for position in 0..octet_length(bytes) - 1 loop
      hash := hash # get_byte(bytes, position)::bigint;
      unsigned_hash := case
        when hash < 0 then hash::numeric + 18446744073709551616
        else hash::numeric
      end;
      unsigned_hash := mod(unsigned_hash * 1099511628211, 18446744073709551616);
      hash := case
        when unsigned_hash >= 9223372036854775808
          then (unsigned_hash - 18446744073709551616)::bigint
        else unsigned_hash::bigint
      end;
    end loop;
  end if;
  return lpad(to_hex(hash), 16, '0');
end
$kernel$;

create or replace function kernel_physical_identifier(value text)
returns text
language plpgsql
immutable
strict
parallel safe
security invoker
set search_path from current
as $kernel$
declare
  normalized text;
begin
  normalized := trim(both '_' from regexp_replace(
    regexp_replace(lower(btrim(value)), '[_\-[:space:]]+', '_', 'g'),
    '[^a-z0-9_]', '', 'g'
  ));
  if octet_length(normalized) <= 63 then
    return normalized;
  end if;
  return left(normalized, 46) || '_' || kernel_fnv1a64_hex(normalized);
end
$kernel$;
"#;

// Draft and lookup functions are installed before the richer read helpers. This
// declaration provides their parse-time dependency; reads.rs replaces it in the
// same transactional bundle before the API becomes visible.
const KERNEL_SHARED_LOOKUP_VALUES_BOOTSTRAP: &str = r#"
create or replace function kernel_read_lookup_values(
  model jsonb,
  stored_values jsonb,
  projection jsonb
)
returns jsonb
language sql
stable
security invoker
set search_path from current
as $kernel$
  select coalesce(stored_values, '{}'::jsonb)
$kernel$;
"#;

const KERNEL_SHARED_DRAFT_FIELD_VALUES_BOOTSTRAP: &str = r#"
create or replace function kernel_draft_field_values(model jsonb, row_data jsonb)
returns jsonb
language sql
immutable
parallel safe
security invoker
set search_path from current
as $kernel$
  select '{}'::jsonb
$kernel$;
"#;
