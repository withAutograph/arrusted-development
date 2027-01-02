use super::RuntimeSqlFunction;

pub(super) fn functions() -> Vec<RuntimeSqlFunction> {
    vec![
        RuntimeSqlFunction {
            signature: "kernel_draft_runtime_helpers",
            sql: DRAFT_RUNTIME_HELPERS.to_string(),
        },
        RuntimeSqlFunction {
            signature: "kernel_list_draft_change_sets(jsonb)",
            sql: LIST_DRAFT_CHANGE_SETS.to_string(),
        },
        RuntimeSqlFunction {
            signature: "kernel_read_draft_change_set(jsonb)",
            sql: READ_DRAFT_CHANGE_SET.to_string(),
        },
        RuntimeSqlFunction {
            signature: "kernel_update_draft_notes(jsonb)",
            sql: UPDATE_DRAFT_NOTES.to_string(),
        },
        RuntimeSqlFunction {
            signature: "kernel_discard_draft_change_set(jsonb)",
            sql: DISCARD_DRAFT_CHANGE_SET.to_string(),
        },
        RuntimeSqlFunction {
            signature: "kernel_replace_draft_change_set(jsonb)",
            sql: REPLACE_DRAFT_CHANGE_SET.to_string(),
        },
        RuntimeSqlFunction {
            signature: "kernel_approve_draft_change_set(jsonb)",
            sql: APPROVE_DRAFT_CHANGE_SET.to_string(),
        },
        RuntimeSqlFunction {
            signature: "kernel_draft_threads(jsonb)",
            sql: DRAFT_THREADS.to_string(),
        },
        RuntimeSqlFunction {
            signature: "kernel_revert_change_set(jsonb)",
            sql: REVERT_CHANGE_SET.to_string(),
        },
    ]
}

const DRAFT_RUNTIME_HELPERS: &str = r#"
create or replace function kernel_draft_ok(data jsonb)
returns jsonb language sql immutable parallel safe
as $kernel$ select jsonb_build_object('ok', true, 'data', data) $kernel$;

create or replace function kernel_draft_error(code text, message text, details jsonb default '[]'::jsonb)
returns jsonb language sql immutable parallel safe
as $kernel$
  select jsonb_build_object(
    'ok', false,
    'error', jsonb_build_object('code', code, 'message', message, 'details', details)
  )
$kernel$;

create or replace function kernel_draft_fail(code text, message text, details jsonb default '[]'::jsonb)
returns void language plpgsql volatile
as $kernel$
begin
  raise exception using
    errcode = 'AR001',
    message = kernel_draft_error(code, message, details)::text;
end
$kernel$;

create or replace function kernel_draft_contract_error(path text, code text, message text)
returns jsonb language sql immutable parallel safe
as $kernel$
  select kernel_draft_error(
    'contract_validation_failed',
    'Contract validation failed',
    jsonb_build_array(jsonb_build_object('path', path, 'code', code, 'message', message))
  )
$kernel$;

create or replace function kernel_draft_require_scope(app_id text, customer_id text)
returns void language plpgsql volatile
as $kernel$
declare
  policy_snapshot jsonb;
begin
  if not kernel_principal_scope_authorized('runtime', app_id, customer_id, null) then
    perform kernel_draft_fail(
      'authorization_denied',
      'Tenant scope is not authorized',
      jsonb_build_array(jsonb_build_object(
        'path', 'scope',
        'code', 'tenant_scope_not_bound',
        'message', 'the authenticated database principal is not bound to the requested tenant and runtime capability'
      ))
    );
  end if;
  perform set_config('kernel.app_id', app_id, true);
  perform set_config('kernel.customer_id', customer_id, true);
  perform pg_advisory_xact_lock_shared(hashtext(
    'postgres-schema:' || current_schema() || ':materialize-tenant:' || app_id || ':' || customer_id || ':schema-activation'
  )::bigint);
  if not exists (
    select 1 from schema_revision
    where schema_revision.app_id = kernel_draft_require_scope.app_id
      and schema_revision.customer_id = kernel_draft_require_scope.customer_id
      and activated_at is not null
  ) then
    perform kernel_draft_fail(
      'active_schema_missing',
      'No active schema revision exists for this scope',
      jsonb_build_array(jsonb_build_object(
        'path', 'scope', 'code', 'active_schema_missing',
        'message', app_id || '/' || customer_id || ': materialize a schema before applying or reading records'
      ))
    );
  end if;
  policy_snapshot := kernel_policy_active_snapshot(app_id, customer_id);
  if coalesce((policy_snapshot->>'declared')::boolean, false) then
    begin
      perform kernel_policy_request_actor(app_id, customer_id);
    exception when raise_exception then
      if sqlerrm like 'authorization_denied:%' then
        perform kernel_draft_fail(
          'authorization_denied',
          btrim(substring(sqlerrm from position(':' in sqlerrm) + 1))
        );
      end if;
      raise;
    end;
  end if;
end
$kernel$;

create or replace function kernel_policy_redact_threads(
  threads_json jsonb,
  allow_actor_id boolean,
  allow_notes boolean
)
returns jsonb language sql immutable parallel safe
as $kernel$
  select case
    when threads_json is null or jsonb_typeof(threads_json) <> 'object' then coalesce(threads_json, '{}'::jsonb)
    when allow_actor_id and allow_notes then threads_json
    else coalesce((
      select jsonb_object_agg(
        thread_entry.key,
        jsonb_set(
          thread_entry.value,
          '{messages}',
          coalesce((
            select jsonb_agg(
              msg.value
              || case when allow_actor_id then '{}'::jsonb else jsonb_build_object('actor_id', null) end
              || case when allow_notes then '{}'::jsonb else jsonb_build_object('message', null) end
              order by msg.ordinal
            )
            from jsonb_array_elements(coalesce(thread_entry.value->'messages', '[]'::jsonb)) with ordinality msg(value, ordinal)
          ), '[]'::jsonb)
        )
      )
      from jsonb_each(threads_json) thread_entry(key, value)
    ), '{}'::jsonb)
  end
$kernel$;

create or replace function kernel_policy_project_row(
  policy jsonb,
  model jsonb,
  row_data jsonb,
  schema_json jsonb
)
returns jsonb language plpgsql stable parallel safe
as $kernel$
declare
  model_id text := model->>'id';
  record_values jsonb;
  projected_values jsonb := '{}'::jsonb;
  projected_custom jsonb := '[]'::jsonb;
  projected_metadata jsonb := '{}'::jsonb;
  projected_many jsonb := '{}'::jsonb;
  field_entry record;
  custom_item jsonb;
begin
  if coalesce((row_data->>'tombstones_record')::boolean, false) then
    return jsonb_build_object(
      'values', '{}'::jsonb,
      'custom_fields', '[]'::jsonb,
      'metadata', '{}'::jsonb,
      'many_relations', '{}'::jsonb
    );
  end if;
  record_values := kernel_policy_row_values(row_data, model);
  for field_entry in select key, value from jsonb_each(kernel_draft_record_values(model, row_data)) loop
    if kernel_policy_record_allowed(policy, model_id, 'read', jsonb_build_array(field_entry.key), record_values) then
      projected_values := projected_values || jsonb_build_object(field_entry.key, field_entry.value);
    end if;
  end loop;
  for custom_item in
    select value from jsonb_array_elements(
      kernel_read_custom_fields(schema_json, model_id, coalesce(row_data->'custom_fields', '[]'::jsonb))
    )
  loop
    if kernel_policy_record_allowed(policy, model_id, 'read', jsonb_build_array(custom_item->>'field_id'), record_values) then
      projected_custom := projected_custom || jsonb_build_array(custom_item);
    end if;
  end loop;
  if kernel_policy_record_allowed(policy, model_id, 'read', jsonb_build_array('$metadata'), record_values) then
    projected_metadata := coalesce(row_data->'metadata', '{}'::jsonb);
  end if;
  for field_entry in select key, value from jsonb_each(coalesce(row_data->'many_relations', '{}'::jsonb)) loop
    if kernel_policy_record_allowed(policy, model_id, 'read', jsonb_build_array(field_entry.key), record_values) then
      projected_many := projected_many || jsonb_build_object(field_entry.key, field_entry.value);
    end if;
  end loop;
  return jsonb_build_object(
    'values', projected_values,
    'custom_fields', projected_custom,
    'metadata', projected_metadata,
    'many_relations', projected_many
  );
end
$kernel$;

-- A published diff and its read authorization must see the same predecessor.
-- Null order means a live comparison (draft preview or a write decision).
create or replace function kernel_draft_visible_at_order(
  version_stage text, publication_status text, publication_order bigint, event_order bigint,
  publication_id bigint, publication_app text, publication_customer text
)
returns boolean language sql stable security invoker set search_path from current
as $kernel$
  select publication_status = 'mainline' and publication_order is not null
    and (event_order is null or publication_order <= event_order)
    and (version_stage = 'mainline' or (
      version_stage = 'reverted' and event_order is not null and exists (
        select 1 from change_set undo
        where undo.app_id = publication_app and undo.customer_id = publication_customer
          and undo.source_kind = 'revert' and undo.source_ref = publication_id::text
          and undo.status = 'mainline' and undo.applied_order > event_order
      )
    ))
$kernel$;

create or replace function kernel_policy_change_set_authorize(
  requested_app_id text,
  requested_customer_id text,
  target_change_set_id bigint,
  mode text,
  supplied_snapshot jsonb default null
)
returns jsonb language plpgsql volatile security invoker set search_path from current
as $kernel$
declare
  policy_snapshot jsonb;
  policy jsonb;
  request_actor text;
  cs change_set%rowtype;
  inspected_cs change_set%rowtype;
  inspected_id bigint := target_change_set_id;
  target_stage text;
  schema_json jsonb;
  model jsonb;
  model_id text;
  version_table text;
  version_filter text;
  row_data jsonb;
  version_guards jsonb;
  invalid_guard_date boolean;
  guard_version uuid;
  guard_row jsonb;
  guard_values jsonb;
  old_row jsonb;
  old_values jsonb;
  new_values jsonb;
  operation text;
  inverse_op text;
  touched_fields jsonb;
  inverse_fields jsonb;
  read_fields jsonb;
  written_mask jsonb;
  row_count bigint := 0;
  allow_actor_id boolean := true;
  allow_notes boolean := true;
  relation_target jsonb;
  target_model_json jsonb;
  target_version_table text;
  target_version_filter text;
  target_as_of date;
  target_row jsonb;
  created_in_draft boolean;
  denied jsonb := jsonb_build_object('allowed', false, 'allow_actor_id', false, 'allow_notes', false);
begin
  policy_snapshot := coalesce(supplied_snapshot, kernel_policy_active_snapshot(requested_app_id, requested_customer_id));
  if not coalesce((policy_snapshot->>'declared')::boolean, false) then
    return jsonb_build_object('allowed', true, 'allow_actor_id', true, 'allow_notes', true);
  end if;
  request_actor := kernel_policy_request_actor(requested_app_id, requested_customer_id);
  policy := kernel_policy_resolve_memberships(policy_snapshot->'policy');

  select *
  into cs
  from change_set
  where id = target_change_set_id
    and app_id = requested_app_id
    and customer_id = requested_customer_id;
  if not found then
    return denied;
  end if;

  if mode = 'manage' and cs.actor_id = request_actor then
    policy := policy || '{"draft_context":true}'::jsonb;
  end if;
  -- The approval entrypoint checks the exact delegated target. Its policy
  -- check still requires the authenticated person's current human membership.
  if (mode = 'approve' and kernel_actor_is_agent(requested_app_id, requested_customer_id, request_actor))
    or (mode = 'revert' and kernel_request_is_agent(requested_app_id, requested_customer_id, request_actor)) then
    return denied;
  end if;
  if mode = 'manage'
    and cs.actor_id is distinct from request_actor
    and kernel_request_is_agent(requested_app_id, requested_customer_id, request_actor)
  then
    return denied;
  end if;

  if mode = 'read' and cs.source_kind = 'revert' and cs.source_ref ~ '^[0-9]+$' then
    inspected_id := cs.source_ref::bigint;
    select *
    into inspected_cs
    from change_set
    where id = inspected_id
      and app_id = requested_app_id
      and customer_id = requested_customer_id;
    if not found then
      return denied;
    end if;
  else
    inspected_cs := cs;
  end if;

  target_stage := case inspected_cs.status
    when 'draft' then 'draft'
    when 'discarded' then 'discarded'
    when 'reverted' then 'reverted'
    else 'mainline'
  end;
  select schema into schema_json
  from schema_revision
  where id = inspected_cs.schema_revision_id
    and app_id = requested_app_id
    and customer_id = requested_customer_id;
  if schema_json is null then
    return denied;
  end if;

  -- Earlier rows in the draft can change ownership. Also check the original
  -- reviewed version wherever it differs from the composed predecessor.
  if position('"expected_version_id"' in inspected_cs.request_fingerprint) > 0 then
    select jsonb_object_agg((w->>'model_id') || '/' || (w#>>'{record_key,value}')::uuid::text ||
      '/' || coalesce(w->>'effective_start',''), w->>'expected_version_id'),
      bool_or(coalesce(w->>'effective_start','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
    into version_guards, invalid_guard_date
    from jsonb_array_elements(inspected_cs.request_fingerprint::jsonb->'writes') w
    where w->>'expected_version_id' is not null and w#>>'{record_key,type}' = 'record_id';
    -- Older drafts may predate the YYYY-MM-DD input check. Never guess a saved date.
    if invalid_guard_date then return denied; end if;
  end if;

  for model in select value from jsonb_array_elements(coalesce(schema_json->'models', '[]'::jsonb)) loop
    model_id := model->>'id';
    version_table := kernel_draft_version_table(model);
    version_filter := kernel_draft_model_filter(model, 'v');
    for row_data in execute format(
      'select to_jsonb(v) from %I v where v.app_id=$1 and v.customer_id=$2 and v.change_set_id=$3 and %s%s order by v.effective_start, v.tombstones_record, v.untombstones_record, v.id',
      version_table,
      case when target_stage = 'mainline' then 'v.stage in (''mainline'', ''reverted'')' else format('v.stage=%L', target_stage) end,
      version_filter
    ) using requested_app_id, requested_customer_id, inspected_id loop
      row_count := row_count + 1;
      execute format(
        'select to_jsonb(v) from %I v join change_set vcs on vcs.id=v.change_set_id and vcs.app_id=v.app_id and vcs.customer_id=v.customer_id ' ||
        'where v.record_id=$1 and v.app_id=$2 and v.customer_id=$3 and v.effective_start <= $4%s ' ||
        'and ((kernel_draft_visible_at_order(v.stage, vcs.status, vcs.applied_order, $9, vcs.id, vcs.app_id, vcs.customer_id) and v.change_set_id<>$6 and (v.effective_start < $4 or $5::bigint is null or vcs.applied_order < $5 or (vcs.applied_order = $5 and v.change_set_id < $6))) ' ||
        '  or ($8::boolean and v.change_set_id=$6 and %s and (v.effective_start < $4 or (v.effective_start = $4 and $7::boolean and not v.tombstones_record)))) ' ||
        'order by v.effective_start desc, v.tombstones_record desc, v.untombstones_record desc, case when v.change_set_id=$6 then 1 else 0 end desc, coalesce(vcs.applied_order, vcs.created_order) desc, v.id desc limit 1',
        version_table,
        version_filter,
        case when target_stage = 'mainline' then 'v.stage in (''mainline'', ''reverted'')' else format('v.stage=%L', target_stage) end
      ) using
        (row_data->>'record_id')::uuid,
        requested_app_id,
        requested_customer_id,
        (row_data->>'effective_start')::date,
        inspected_cs.applied_order,
        inspected_id,
        coalesce((row_data->>'tombstones_record')::boolean, false),
        mode <> 'revert' and cs.source_kind <> 'revert',
        case when mode = 'read' then cs.applied_order end
      into old_row;

      guard_values := null;
      if version_guards is not null then
        guard_version := (version_guards->>(model_id || '/' || (row_data->>'record_id') ||
          '/' || (row_data->>'effective_start')))::uuid;
        if guard_version is not null and guard_version is distinct from (old_row->>'id')::uuid then
          execute format('select to_jsonb(v) from %I v where v.id=$1 and v.record_id=$2 and v.app_id=$3 and v.customer_id=$4%s',
            version_table, version_filter)
          using guard_version, (row_data->>'record_id')::uuid, requested_app_id, requested_customer_id
          into guard_row;
          if guard_row is null then return denied; end if;
          -- This is an access check only. Never copy this image into a reversal.
          guard_values := kernel_policy_row_values(guard_row, model);
        end if;
      end if;

      old_values := case when old_row is null then null else kernel_policy_row_values(old_row, model) end;
      new_values := kernel_policy_row_values(row_data, model);

      if coalesce((row_data->>'tombstones_record')::boolean, false) then
        operation := 'delete';
        touched_fields := '[]'::jsonb;
      else
        if old_row is null then
          operation := case when guard_values is not null and mode <> 'revert' then 'update' else 'create' end;
        elsif (old_row->>'change_set_id')::bigint = inspected_id then
          execute format(
            'select not exists (select 1 from %I v join change_set vcs on vcs.id=v.change_set_id and vcs.app_id=v.app_id and vcs.customer_id=v.customer_id ' ||
            'where v.record_id=$1 and v.app_id=$2 and v.customer_id=$3 and v.stage=''mainline'' and vcs.status=''mainline'' and vcs.applied_order is not null and v.change_set_id<>$4%s)',
            version_table, version_filter
          ) using (row_data->>'record_id')::uuid, requested_app_id, requested_customer_id, inspected_id
          into created_in_draft;
          operation := case when created_in_draft then 'create' else 'update' end;
        else
          operation := 'update';
        end if;
        written_mask := case when mode <> 'revert' and cs.source_kind <> 'revert' and jsonb_typeof(inspected_cs.written_fields) = 'object'
          then inspected_cs.written_fields #> array[model_id, row_data->>'record_id', row_data->>'effective_start']
          else null end;
        if jsonb_typeof(written_mask) = 'array' then
          touched_fields := written_mask;
          if coalesce(row_data->'metadata', '{}'::jsonb) is distinct from coalesce(old_row->'metadata', '{}'::jsonb)
            and not (touched_fields ? '$metadata')
          then
            touched_fields := touched_fields || jsonb_build_array('$metadata');
          end if;
        elsif operation = 'create' then
          select coalesce(jsonb_agg(to_jsonb(key) order by key), '[]'::jsonb) into touched_fields
          from jsonb_each(coalesce(new_values, '{}'::jsonb))
          where key <> '$id' and value <> 'null'::jsonb
            and (key <> '$metadata' or (jsonb_typeof(row_data->'metadata') = 'object' and row_data->'metadata' <> '{}'::jsonb));
        else
          select coalesce(jsonb_agg(to_jsonb(k) order by k), '[]'::jsonb) into touched_fields
          from (
            select key as k from jsonb_each(coalesce(new_values, '{}'::jsonb))
            union
            select key as k from jsonb_each(coalesce(old_values, '{}'::jsonb))
          ) all_keys
          where k <> '$id'
            and coalesce(new_values->k, 'null'::jsonb) is distinct from coalesce(old_values->k, 'null'::jsonb);
        end if;
      end if;

      read_fields := kernel_policy_required_read_fields(operation, touched_fields, old_values, old_row->'metadata');
      if not kernel_policy_required_fields_allowed(policy, model_id, 'read', read_fields)
        or (old_row is not null and not kernel_policy_record_allowed(policy, model_id, 'read', read_fields, old_values))
        or (guard_values is not null and not kernel_policy_record_allowed(policy, model_id, 'read', read_fields, guard_values))
        or (operation <> 'delete' and not kernel_policy_record_allowed(policy, model_id, 'read', read_fields, new_values))
      then
        return denied;
      end if;

      if allow_actor_id and (
        not kernel_policy_required_fields_allowed(policy, model_id, 'history', '["$historyActorId"]'::jsonb)
        or (old_row is not null and not kernel_policy_record_allowed(policy, model_id, 'history', '["$historyActorId"]'::jsonb, old_values))
        or (guard_values is not null and not kernel_policy_record_allowed(policy, model_id, 'history', '["$historyActorId"]'::jsonb, guard_values))
        or (operation <> 'delete' and not kernel_policy_record_allowed(policy, model_id, 'history', '["$historyActorId"]'::jsonb, new_values))
      ) then
        allow_actor_id := false;
      end if;
      if allow_notes and (
        not kernel_policy_required_fields_allowed(policy, model_id, 'history', '["$historyNotes"]'::jsonb)
        or (old_row is not null and not kernel_policy_record_allowed(policy, model_id, 'history', '["$historyNotes"]'::jsonb, old_values))
        or (guard_values is not null and not kernel_policy_record_allowed(policy, model_id, 'history', '["$historyNotes"]'::jsonb, guard_values))
        or (operation <> 'delete' and not kernel_policy_record_allowed(policy, model_id, 'history', '["$historyNotes"]'::jsonb, new_values))
      ) then
        allow_notes := false;
      end if;

      if mode in ('manage', 'approve') then
        if not kernel_policy_required_fields_allowed(policy, model_id, operation, touched_fields)
          or (operation in ('update', 'delete') and not kernel_policy_record_allowed(policy, model_id, operation, touched_fields, coalesce(old_values, guard_values)))
          or (guard_values is not null and old_row is not null and not kernel_policy_record_allowed(policy, model_id, operation, touched_fields, guard_values))
          or (operation in ('create', 'update') and not kernel_policy_record_allowed(policy, model_id, operation, touched_fields, new_values))
        then
          return denied;
        end if;
        if mode = 'approve' and operation <> 'delete' then
          for relation_target in select value from jsonb_array_elements(kernel_draft_relation_targets(schema_json, model, row_data)) loop
            select value into target_model_json
            from jsonb_array_elements(coalesce(schema_json->'models', '[]'::jsonb)) item(value)
            where item.value->>'id' = relation_target->>'model_id';
            if target_model_json is null then return denied; end if;
            target_version_table := kernel_draft_version_table(target_model_json);
            target_version_filter := kernel_draft_model_filter(target_model_json, 'tv');
            execute format(
              'select exists (select 1 from %1$I tv where tv.app_id=$1 and tv.customer_id=$2 and tv.record_id=$3 and tv.change_set_id=$4 and tv.stage=%2$L and not tv.tombstones_record%3$s) ' ||
              'and not exists (select 1 from %1$I tm join change_set tmcs on tmcs.id=tm.change_set_id and tmcs.app_id=tm.app_id and tmcs.customer_id=tm.customer_id where tm.app_id=$1 and tm.customer_id=$2 and tm.record_id=$3 and tm.stage=''mainline'' and tmcs.status=''mainline'' and tmcs.applied_order is not null and tm.change_set_id<>$4%4$s)',
              target_version_table, target_stage, target_version_filter, replace(target_version_filter, 'tv.', 'tm.')
            ) using requested_app_id, requested_customer_id, (relation_target->>'record_id')::uuid, inspected_id
            into created_in_draft;
            if not created_in_draft then
              begin
                perform kernel_apply_authorize_existing_target(
                  policy, requested_app_id, requested_customer_id, schema_json,
                  relation_target->>'model_id', (relation_target->>'record_id')::uuid,
                  (row_data->>'effective_start')::date
                );
              exception when others then
                if sqlstate = 'AR001' or (sqlstate = 'P0001' and sqlerrm like 'kernel_apply:%') then
                  return denied;
                end if;
                raise;
              end;
            end if;
          end loop;
        end if;
      elsif mode = 'revert' then
        inverse_op := case operation when 'create' then 'delete' when 'delete' then 'create' else 'update' end;
        if inverse_op = 'delete' then
          inverse_fields := '[]'::jsonb;
          read_fields := kernel_policy_required_read_fields('delete', '[]'::jsonb, new_values, row_data->'metadata');
          if not kernel_policy_required_fields_allowed(policy, model_id, 'read', read_fields)
            or not kernel_policy_record_allowed(policy, model_id, 'read', read_fields, new_values)
          then
            return denied;
          end if;
        elsif inverse_op = 'create' then
          select coalesce(jsonb_agg(to_jsonb(key) order by key), '[]'::jsonb) into inverse_fields
          from jsonb_each(coalesce(old_values, '{}'::jsonb))
          where key <> '$id' and value <> 'null'::jsonb
            and (key <> '$metadata' or (jsonb_typeof(old_row->'metadata') = 'object' and old_row->'metadata' <> '{}'::jsonb));
        else
          inverse_fields := touched_fields;
        end if;
        if not kernel_policy_required_fields_allowed(policy, model_id, inverse_op, inverse_fields)
          or (inverse_op in ('update', 'delete') and not kernel_policy_record_allowed(policy, model_id, inverse_op, inverse_fields, new_values))
          or (inverse_op in ('create', 'update') and not kernel_policy_record_allowed(policy, model_id, inverse_op, inverse_fields, old_values))
        then
          return denied;
        end if;
        if old_row is not null and not coalesce((old_row->>'tombstones_record')::boolean, false) then
          for relation_target in select value from jsonb_array_elements(kernel_draft_relation_targets(schema_json, model, old_row)) loop
            select value into target_model_json
            from jsonb_array_elements(coalesce(schema_json->'models', '[]'::jsonb)) item(value)
            where item.value->>'id' = relation_target->>'model_id';
            if target_model_json is null then return denied; end if;
            target_version_table := kernel_draft_version_table(target_model_json);
            target_version_filter := kernel_draft_model_filter(target_model_json, 'tv');
            for target_as_of in
              select distinct d from unnest(array[(old_row->>'effective_start')::date, (row_data->>'effective_start')::date]) d
            loop
              execute format(
                'select to_jsonb(tv) from %I tv join change_set tcs on tcs.id=tv.change_set_id and tcs.app_id=tv.app_id and tcs.customer_id=tv.customer_id ' ||
                'where tv.app_id=$1 and tv.customer_id=$2 and tv.record_id=$3 and tv.stage=''mainline'' and tcs.status=''mainline'' and tcs.applied_order is not null ' ||
                'and tv.change_set_id<>$4 and tv.effective_start <= $5%s ' ||
                'order by tv.effective_start desc, tv.tombstones_record desc, tv.untombstones_record desc, tcs.applied_order desc, tv.id desc limit 1',
                target_version_table, target_version_filter
              ) using requested_app_id, requested_customer_id, (relation_target->>'record_id')::uuid, inspected_id, target_as_of
              into target_row;
              if target_row is null
                or coalesce((target_row->>'tombstones_record')::boolean, false)
                or not kernel_policy_required_fields_allowed(policy, relation_target->>'model_id', 'read', '["$id"]'::jsonb)
                or not kernel_policy_record_allowed(
                  policy, relation_target->>'model_id', 'read', '["$id"]'::jsonb,
                  kernel_policy_row_values(target_row, target_model_json)
                )
              then
                return denied;
              end if;
            end loop;
          end loop;
        end if;
      end if;
    end loop;
  end loop;

  if row_count = 0 then
    return denied;
  end if;
  return jsonb_build_object('allowed', true, 'allow_actor_id', allow_actor_id, 'allow_notes', allow_notes);
end
$kernel$;

create or replace function kernel_draft_normalize_identifier(value text)
returns text language sql immutable parallel safe
as $kernel$
  select trim(both '_' from regexp_replace(
    regexp_replace(lower(btrim(value)), '[_\-[:space:]]+', '_', 'g'),
    '[^a-z0-9_]', '', 'g'
  ))
$kernel$;

create or replace function kernel_draft_table(model_id text, suffix text)
returns text language sql immutable parallel safe
as $kernel$
  select kernel_physical_identifier(
    kernel_draft_normalize_identifier(model_id) || '_' || suffix
  )
$kernel$;

create or replace function kernel_draft_version_table(model jsonb)
returns text language sql immutable parallel safe
as $kernel$
  select case when model->>'kind' = 'lookup'
    then 'lookup_version'
    else kernel_draft_table(model->>'id', 'version')
  end
$kernel$;

create or replace function kernel_draft_record_table(model jsonb)
returns text language sql immutable parallel safe
as $kernel$
  select case when model->>'kind' = 'lookup'
    then 'lookup_record'
    else kernel_draft_table(model->>'id', 'record')
  end
$kernel$;

create or replace function kernel_draft_model_filter(model jsonb, table_alias text default '')
returns text language sql immutable parallel safe
as $kernel$
  select case when model->>'kind' = 'lookup' then
    ' and ' || case when table_alias = '' then '' else quote_ident(table_alias) || '.' end ||
    'model_id = ' || quote_literal(model->>'id')
  else '' end
$kernel$;

-- Staleness follows publication order across the whole record, regardless
-- of effective date. A reversal is a new event even if it restores the baseline.
create or replace function kernel_draft_record_events(
  model jsonb, app text, customer text, record_id uuid, draft_id bigint, draft_created_order bigint
)
returns table(event_kind text, event_id bigint, event_order bigint)
language plpgsql stable security invoker set search_path from current
as $kernel$
begin
  return query execute format($events$
    select 'updated'::text, c.id, c.applied_order
    from %1$I v join change_set c
      on c.app_id=v.app_id and c.customer_id=v.customer_id and c.id=v.change_set_id
    where v.record_id=$1 and v.app_id=$2 and v.customer_id=$3%2$s
      and v.stage='mainline' and v.change_set_id<>$4 and c.applied_order>$5
    union
    select 'reverted'::text, r.id, r.applied_order
    from %1$I v join change_set r
      on r.app_id=v.app_id and r.customer_id=v.customer_id
      and r.source_kind='revert' and r.source_ref=v.change_set_id::text
    where v.record_id=$1 and v.app_id=$2 and v.customer_id=$3%2$s
      and v.stage='reverted' and v.change_set_id<>$4 and r.status='mainline' and r.applied_order>$5
  $events$, kernel_draft_version_table(model), kernel_draft_model_filter(model,'v'))
  using record_id, app, customer, draft_id, draft_created_order;
end
$kernel$;

create or replace function kernel_draft_record_values(model jsonb, row_data jsonb)
returns jsonb language sql immutable parallel safe
as $kernel$
  select case when model->>'kind' = 'lookup'
    then kernel_read_lookup_values(model, coalesce(row_data->'values', '{}'::jsonb), '[]'::jsonb)
    else kernel_draft_field_values(model, row_data)
  end
$kernel$;

create or replace function kernel_draft_field_values(model jsonb, row_data jsonb)
returns jsonb language plpgsql immutable parallel safe
as $kernel$
declare
  field jsonb;
  field_id text;
  field_type text;
  amount text;
  currency text;
  period text;
  raw jsonb;
  values_json jsonb := '{}'::jsonb;
begin
  for field in select value from jsonb_array_elements(coalesce(model->'fields', '[]'::jsonb)) loop
    field_id := field->>'id';
    field_type := field->>'type';
    if field_type = 'money_rate' then
      amount := row_data->>(field_id || '_amount');
      currency := row_data->>(field_id || '_currency');
      period := row_data->>(field_id || '_period');
      if amount is not null and currency is not null and period is not null then
        values_json := values_json || jsonb_build_object(
          field_id,
          jsonb_build_object(
            'type', 'money_rate',
            'value', jsonb_build_object('amount', amount, 'currency', currency, 'period', period)
          )
        );
      end if;
      continue;
    end if;

    raw := row_data->field_id;
    if raw is null or raw = 'null'::jsonb then
      continue;
    end if;
    values_json := values_json || jsonb_build_object(
      field_id,
      case field_type
        when 'number' then jsonb_build_object('type', 'number', 'value', row_data->>field_id)
        when 'bool' then jsonb_build_object('type', 'bool', 'value', raw)
        when 'date' then jsonb_build_object('type', 'date', 'value', row_data->>field_id)
        when 'datetime' then jsonb_build_object('type', 'datetime', 'value', row_data->>field_id)
        when 'relation' then jsonb_build_object(
          'type', 'relation',
          'value', jsonb_build_object('type', 'record_id', 'value', row_data->>field_id)
        )
        when 'text_list' then jsonb_build_object('type', 'text_list', 'value', raw)
        when 'known_aliases' then jsonb_build_object('type', 'text_list', 'value', raw)
        when 'pdf' then jsonb_build_object('type', 'json', 'value', raw)
        when 'json' then jsonb_build_object('type', 'json', 'value', raw)
        when 'enum' then jsonb_build_object('type', 'enum', 'value', row_data->>field_id)
        else jsonb_build_object('type', 'text', 'value', row_data->>field_id)
      end
    );
  end loop;
  return values_json;
end
$kernel$;

create or replace function kernel_draft_revert_fingerprint(request jsonb, revision_id bigint)
returns text language sql immutable parallel safe
as $kernel$
  select kernel_canonical_json(jsonb_build_object(
    'app_id', request->'app_id',
    'customer_id', request->'customer_id',
    'schema_revision_id', to_jsonb(revision_id),
    'actor_id', coalesce(request->'actor_id', 'null'::jsonb),
    'source_kind', 'revert',
    'source_ref', (request->>'change_set_id'),
    'idempotency_key', coalesce(request->'idempotency_key', 'null'::jsonb),
    'change_type_id', null,
    'notes', coalesce(request->'notes', 'null'::jsonb),
    'mode', 'mainline',
    'revert_target_change_set_id', request->'change_set_id'
  ))
$kernel$;

create or replace function kernel_draft_active_schema(app_id text, customer_id text, revision_id bigint)
returns jsonb language plpgsql stable
as $kernel$
<<kernel_draft_api>>
declare
  result jsonb;
begin
  select schema into result
  from schema_revision
  where id = revision_id
    and schema_revision.app_id = kernel_draft_active_schema.app_id
    and schema_revision.customer_id = kernel_draft_active_schema.customer_id;
  if result is null then
    perform kernel_draft_fail(
      'active_schema_missing',
      'No active schema revision exists for this scope',
      jsonb_build_array(jsonb_build_object(
        'path', 'scope',
        'code', 'active_schema_missing',
        'message', app_id || '/' || customer_id || ': materialize a schema before applying or reading records'
      ))
    );
  end if;
  return result;
end
$kernel$;

create or replace function kernel_draft_visible_state(
  schema_json jsonb,
  target_model_id text,
  app_id text,
  customer_id text,
  record_id uuid,
  as_of date,
  draft_change_set_id bigint
)
returns integer language plpgsql stable
as $kernel$
declare
  target_model jsonb;
  version_table text;
  model_filter text;
  tombstone boolean;
  affected bigint;
begin
  select value into target_model
  from jsonb_array_elements(coalesce(schema_json->'models', '[]'::jsonb)) item(value)
  where value->>'id' = target_model_id;
  if target_model is null then return 0; end if;
  version_table := kernel_draft_version_table(target_model);
  model_filter := kernel_draft_model_filter(target_model, 'v');
  execute format(
    'select v.tombstones_record from %I v join change_set cs on cs.id = v.change_set_id and cs.app_id = v.app_id and cs.customer_id = v.customer_id where v.app_id = $1 and v.customer_id = $2 and v.record_id = $3%s and v.effective_start <= $4 and ((v.stage = ''mainline'' and cs.status = ''mainline'' and cs.applied_order is not null) or ($5::bigint is not null and v.change_set_id = $5 and v.stage = ''draft'' and cs.status = ''draft'' and cs.applied_order is null)) order by v.effective_start desc, case when v.tombstones_record then 2 when v.untombstones_record then 1 else 0 end desc, case when v.stage = ''draft'' then 1 else 0 end desc, case when v.stage = ''mainline'' then cs.applied_order else cs.created_order end desc, v.id desc limit 1',
    version_table, model_filter
  ) into tombstone using app_id, customer_id, record_id, as_of, draft_change_set_id;
  get diagnostics affected = row_count;
  if affected=0 then return 0; end if;
  if tombstone then return 2; end if;
  return 1;
end
$kernel$;

create or replace function kernel_draft_validate_relations(
  schema_json jsonb,
  model jsonb,
  row_data jsonb,
  app_id text,
  customer_id text,
  as_of date,
  draft_change_set_id bigint
)
returns void language plpgsql stable
as $kernel$
declare
  field jsonb;
  target_model text;
  target_id uuid;
  state integer;
  custom_entry jsonb;
  custom_definition jsonb;
begin
  for field in
    select value from jsonb_array_elements(coalesce(model->'fields', '[]'::jsonb))
    where value->>'type' = 'relation'
  loop
    target_id := (case when model->>'kind' = 'lookup'
      then row_data#>>array['values', field->>'id', 'value', 'value']
      else row_data->>kernel_physical_identifier(field->>'id')
    end)::uuid;
    if target_id is null then continue; end if;
    target_model := field->>'target_model';
    state := kernel_draft_visible_state(
      schema_json, target_model, app_id, customer_id, target_id, as_of,
      draft_change_set_id
    );
    if state = 2 then
      perform kernel_draft_fail('tombstoned_record', format('record `%s` is tombstoned as of %s', target_id, as_of));
    elsif state = 0 then
      perform kernel_draft_fail('record_target_missing', format('record `%s` is not visible as of %s', target_id, as_of));
    end if;
  end loop;

  if not coalesce((row_data->>'tombstones_record')::boolean, false) then
    for field in select value from jsonb_array_elements(coalesce(model->'many_relations','[]'::jsonb)) loop
      for custom_entry in
        select to_jsonb(value) from jsonb_array_elements_text(
          coalesce(row_data->'many_relations'->(field->>'id'),'[]'::jsonb)
        ) item(value)
      loop
        target_model := field->>'target_model';
        target_id := (custom_entry#>>'{}')::uuid;
        state := kernel_draft_visible_state(
          schema_json,target_model,app_id,customer_id,target_id,as_of,draft_change_set_id
        );
        if state=2 then
          perform kernel_draft_fail('tombstoned_record',format('record `%s` is tombstoned as of %s',target_id,as_of));
        elsif state=0 then
          perform kernel_draft_fail('record_target_missing',format('record `%s` is not visible as of %s',target_id,as_of));
        end if;
      end loop;
    end loop;
  end if;

  for custom_entry in select value from jsonb_array_elements(coalesce(row_data->'custom_fields', '[]'::jsonb)) loop
    if custom_entry->>'type' <> 'relation' then continue; end if;
    select value into custom_definition
    from jsonb_array_elements(coalesce(schema_json->'custom_fields', '[]'::jsonb))
    where value->>'model_id' = model->>'id'
      and value->>'field_id' = custom_entry->>'field_id'
      and coalesce(value->>'archived_at', '') = '';
    if custom_definition is null then
      perform kernel_draft_fail(
        'schema_drift',
        'Schema drift detected',
        jsonb_build_array(jsonb_build_object(
          'path', 'object', 'code', 'schema_drift',
          'message', (model->>'id') || '.' || (custom_entry->>'field_id') || ': restored custom relation definition is missing'
        ))
      );
    end if;
    target_model := custom_definition->>'target_model_id';
    target_id := (custom_entry#>>'{value,value}')::uuid;
    state := kernel_draft_visible_state(
      schema_json, target_model, app_id, customer_id, target_id, as_of,
      draft_change_set_id
    );
    if state = 2 then
      perform kernel_draft_fail('tombstoned_record', format('record `%s` is tombstoned as of %s', target_id, as_of));
    elsif state = 0 then
      perform kernel_draft_fail('record_target_missing', format('record `%s` is not visible as of %s', target_id, as_of));
    end if;
  end loop;
end
$kernel$;

create or replace function kernel_draft_relation_targets(
  schema_json jsonb,
  model jsonb,
  row_data jsonb
)
returns jsonb language plpgsql immutable parallel safe
as $kernel$
declare
  field jsonb;
  target_id text;
  custom_entry jsonb;
  custom_definition jsonb;
  targets jsonb := '[]'::jsonb;
begin
  for field in
    select value from jsonb_array_elements(coalesce(model->'fields', '[]'::jsonb))
    where value->>'type' = 'relation'
  loop
    target_id := case when model->>'kind' = 'lookup'
      then row_data#>>array['values', field->>'id', 'value', 'value']
      else row_data->>kernel_physical_identifier(field->>'id')
    end;
    if target_id is null then continue; end if;
    targets := targets || jsonb_build_array(jsonb_build_object(
      'model_id', field->>'target_model', 'record_id', target_id
    ));
  end loop;
  if not coalesce((row_data->>'tombstones_record')::boolean, false) then
    for field in select value from jsonb_array_elements(coalesce(model->'many_relations','[]'::jsonb)) loop
      for custom_entry in
        select to_jsonb(value) from jsonb_array_elements_text(
          coalesce(row_data->'many_relations'->(field->>'id'),'[]'::jsonb)
        ) item(value)
      loop
        targets := targets || jsonb_build_array(jsonb_build_object(
          'model_id',field->>'target_model','record_id',custom_entry#>>'{}'
        ));
      end loop;
    end loop;
  end if;
  for custom_entry in select value from jsonb_array_elements(coalesce(row_data->'custom_fields','[]'::jsonb)) loop
    if custom_entry->>'type'<>'relation' then continue; end if;
    select value into custom_definition
    from jsonb_array_elements(coalesce(schema_json->'custom_fields','[]'::jsonb))
    where value->>'model_id'=model->>'id'
      and value->>'field_id'=custom_entry->>'field_id'
      and coalesce(value->>'archived_at','')='';
    if custom_definition is not null then
      targets := targets || jsonb_build_array(jsonb_build_object(
        'model_id', custom_definition->>'target_model_id',
        'record_id', custom_entry#>>'{value,value}'
      ));
    end if;
  end loop;
  return targets;
end
$kernel$;

-- Composite unique sets read one comparable text value per member, in the
-- declared order, from a version row (entity columns or lookup values).
-- Null means some member is absent, so the row is not constrained.
create or replace function kernel_draft_unique_set_values(model jsonb, row_data jsonb, unique_set jsonb)
returns jsonb language sql immutable parallel safe
as $kernel$
  select case when count(*) filter (where member_value is null) > 0 then null
    else jsonb_agg(member_value order by ordinal) end
  from (
    select member.ordinal,
      case when model->>'kind'='lookup' and member_field.value->>'type'='relation'
        then row_data#>>array['values',member.field_id,'value','value']
        when model->>'kind'='lookup'
        then row_data#>>array['values',member.field_id,'value']
        else row_data->>kernel_physical_identifier(member.field_id)
      end as member_value
    from jsonb_array_elements_text(unique_set) with ordinality member(field_id, ordinal)
    left join jsonb_array_elements(coalesce(model->'fields','[]'::jsonb)) member_field(value)
      on member_field.value->>'id' = member.field_id
  ) members
$kernel$;

-- Same shape as the single-field conflict: model, then every member field,
-- then each value in declared order (omitted when policy denies unconditional field read).
create or replace function kernel_draft_unique_set_details(model jsonb, unique_set jsonb, set_values jsonb)
returns jsonb language sql stable security invoker set search_path from current
as $kernel$
  select kernel_policy_unique_conflict_details(
    current_setting('kernel.app_id', true),
    current_setting('kernel.customer_id', true),
    model->>'id',
    unique_set,
    set_values
  )
$kernel$;

-- Recheck only fields named by the proposal. In particular, setting an enum
-- to its prior value is still a write; inheriting it in a snapshot is not.
create or replace function kernel_draft_validate_fields(
  active_schema jsonb, model jsonb, row_data jsonb, written jsonb
)
returns void language plpgsql stable
as $kernel$
declare
  snapshot jsonb := kernel_policy_row_values(row_data, model);
  field_id text;
  definition jsonb;
  target_model_id text;
  is_custom boolean;
  issue text;
  problem text;
begin
  if jsonb_typeof(written) is distinct from 'array' then
    perform kernel_draft_fail('contract_validation_failed',
      'This draft lacks the field history needed to check the current schema. Replace or discard the draft.');
  end if;
  for field_id in select jsonb_array_elements_text(written) loop
    select value into definition
    from jsonb_array_elements((model->'fields') || coalesce(model->'many_relations','[]'::jsonb))
    where value->>'id' = field_id;
    is_custom := not found;
    if is_custom then
      select value into definition from jsonb_array_elements(active_schema->'custom_fields')
      where value->>'model_id' = model->>'id' and value->>'field_id' = field_id;
    end if;
    if definition is null or coalesce(definition->>'lifecycle','active') <> 'active' then
      issue := case when is_custom then 'archived_custom_field' else 'retired_write_field' end;
      problem := 'is no longer writable';
      exit;
    end if;
    if is_custom and coalesce(definition->'expression','null'::jsonb) <> 'null'::jsonb then
      issue := 'derived_field_read_only';
      problem := 'is now derived and read-only';
      exit;
    end if;
    -- A cleared collection is stored as an empty list, with no target to check.
    if not (snapshot ? field_id) or row_data->'many_relations'->field_id = '[]'::jsonb then
      continue;
    end if;
    target_model_id := coalesce(definition->>'target_model', definition->>'target_model_id');
    if target_model_id is not null and not exists (
      select 1 from jsonb_array_elements(active_schema->'models')
      where value->>'id'=target_model_id and coalesce(value->>'lifecycle','active')='active'
    ) then
      issue := 'retired_relation_target_model';
      problem := 'references a model that is no longer available';
      exit;
    end if;
    if definition->>'type' = 'enum' then
      issue := kernel_apply_field_value_issue('enum',definition->'option_set',snapshot->field_id);
      if issue is not null then
        if is_custom then issue := replace(issue, 'enum_option', 'custom_enum_option'); end if;
        problem := 'uses an option that is no longer available';
        exit;
      end if;
    end if;
  end loop;
  -- New required and unique rules apply to the complete proposed version,
  -- including unchanged fields carried forward from the predecessor.
  if issue is null then
    for definition in select value from jsonb_array_elements(model->'fields')
      where coalesce(value->>'lifecycle','active') = 'active'
    loop
      field_id := definition->>'id';
      if coalesce((definition->>'required')::boolean,false)
        and coalesce(snapshot->field_id,'null'::jsonb) = 'null'::jsonb then
        issue := 'required_field_missing';
        problem := 'is now required';
        exit;
      end if;
      if definition->>'type' = 'text' and btrim(snapshot->field_id->>'value') = ''
        and (coalesce((definition->>'is_unique')::boolean, false) or exists (
          select 1 from jsonb_array_elements(model->'unique_together') members where members ? field_id
        )) then
        issue := 'blank_unique_text_value';
        problem := 'cannot be blank under the current uniqueness rule';
        exit;
      end if;
    end loop;
  end if;
  if issue is not null then
    perform kernel_draft_fail('contract_validation_failed',
      format('Field %s.%s %s. Replace or discard this draft.',model->>'id',field_id,problem),
      jsonb_build_array(jsonb_build_object(
        'path',format('%s.%s.%s.%s',model->>'id',row_data->>'record_id',row_data->>'effective_start',field_id),
        'code',issue,'message',format('Field %s %s',field_id,problem))));
  end if;
end
$kernel$;

create or replace function kernel_draft_validate_unique(
  model jsonb,
  row_data jsonb,
  version_table text,
  app_id text,
  customer_id text,
  record_id uuid
)
returns void language plpgsql stable
as $kernel$
declare
  field jsonb;
  field_id text;
  field_type text;
  column_name text;
  value_text text;
  cast_type text;
  conflict_value text;
  unique_set jsonb;
  set_values jsonb;
  set_condition text;
  set_conflict boolean;
begin
  for field in
    select value from jsonb_array_elements(coalesce(model->'fields', '[]'::jsonb))
    where coalesce((value->>'is_unique')::boolean, false)
  loop
    field_id := field->>'id';
    field_type := field->>'type';
    column_name := kernel_physical_identifier(field_id);
    value_text := case
      when model->>'kind'='lookup' and field_type='relation' then row_data#>>array['values',field_id,'value','value']
      when model->>'kind'='lookup' then row_data#>>array['values',field_id,'value']
      else row_data->>column_name
    end;
    if value_text is null then continue; end if;
    cast_type := case field_type
      when 'number' then 'numeric'
      when 'bool' then 'boolean'
      when 'date' then 'date'
      when 'datetime' then 'timestamptz'
      when 'relation' then 'uuid'
      else 'text'
    end;
    if model->>'kind'='lookup' then
      select value_text into conflict_value from lookup_version v
      where v.app_id=kernel_draft_validate_unique.app_id and v.customer_id=kernel_draft_validate_unique.customer_id
        and v.model_id=model->>'id' and v.record_id<>kernel_draft_validate_unique.record_id
        and v.stage='mainline' and v.effective_end is null
        and kernel_unique_key(field_type, v.values->field_id->>'value')
          = kernel_unique_key(field_type, row_data->'values'->field_id->>'value')
      limit 1;
    else
      execute format(
        'select %I::text from %I where app_id=$1 and customer_id=$2 and record_id<>$3 and stage=''mainline'' and effective_end is null and %I = $4::%s limit 1',
        column_name, version_table, column_name, cast_type
      ) into conflict_value using app_id, customer_id, record_id, value_text;
    end if;
    if conflict_value is not null then
      perform kernel_draft_fail(
        'unique_field_conflict',
        'Unique field value already exists',
        kernel_policy_unique_conflict_details(app_id, customer_id, model->>'id', jsonb_build_array(field_id), jsonb_build_array(value_text))
      );
    end if;
  end loop;
  for unique_set in
    select value from jsonb_array_elements(coalesce(model->'unique_together', '[]'::jsonb))
  loop
    set_values := kernel_draft_unique_set_values(model, row_data, unique_set);
    if set_values is null then continue; end if;
    if model->>'kind'='lookup' then
      select exists(
        select 1 from lookup_version v
        where v.app_id=kernel_draft_validate_unique.app_id and v.customer_id=kernel_draft_validate_unique.customer_id
          and v.model_id=model->>'id' and v.record_id<>kernel_draft_validate_unique.record_id
          and v.stage='mainline' and v.effective_end is null
          and not exists(
            select 1 from jsonb_array_elements_text(unique_set) member(field_id)
            join jsonb_array_elements(coalesce(model->'fields','[]'::jsonb)) member_field(value) on member_field.value->>'id'=member.field_id
            where kernel_unique_key(member_field.value->>'type', v.values->member.field_id->>'value')
                is distinct from kernel_unique_key(member_field.value->>'type', row_data->'values'->member.field_id->>'value')
          )
      ) into set_conflict;
    else
      select string_agg(format('%I = ($4->>%s)::%s',
          kernel_physical_identifier(member.field_id), member.ordinal-1,
          case member_field.value->>'type' when 'number' then 'numeric' when 'bool' then 'boolean' when 'date' then 'date' when 'datetime' then 'timestamptz' when 'relation' then 'uuid' else 'text' end
        ), ' and ' order by member.ordinal)
      into set_condition
      from jsonb_array_elements_text(unique_set) with ordinality member(field_id, ordinal)
      join jsonb_array_elements(coalesce(model->'fields','[]'::jsonb)) member_field(value) on member_field.value->>'id'=member.field_id;
      execute format(
        'select exists(select 1 from %I where app_id=$1 and customer_id=$2 and record_id<>$3 and stage=''mainline'' and effective_end is null and %s)',
        version_table, set_condition
      ) into set_conflict using app_id, customer_id, record_id, set_values;
    end if;
    if set_conflict then
      perform kernel_draft_fail(
        'unique_field_conflict',
        'Unique field value already exists',
        kernel_draft_unique_set_details(model, unique_set, set_values)
      );
    end if;
  end loop;
end
$kernel$;

create or replace function kernel_draft_unique_error(
  model jsonb,
  row_data jsonb,
  error_constraint text
)
returns jsonb language plpgsql stable security invoker set search_path from current
as $kernel$
declare field jsonb; field_id text; column_name text; value_text text; unique_set jsonb; set_values jsonb;
begin
  if error_constraint = 'lookup_alias_projection_active_unique_idx' then
    return kernel_draft_error('database_error','Database operation failed');
  end if;
  if error_constraint is not null then
    select value into field
    from jsonb_array_elements(coalesce(model->'fields','[]'::jsonb))
    where coalesce((value->>'is_unique')::boolean,false)
      and case when model->>'kind'='lookup'
        then kernel_physical_identifier(
          (model->>'id') || '_version_' || (value->>'id') || '_live_unique_idx'
        ) = error_constraint
        else kernel_physical_identifier(
          kernel_physical_identifier(kernel_physical_identifier(model->>'id') || '_version')
          || '_' || kernel_physical_identifier(value->>'id') || '_live_unique_idx'
        ) = error_constraint
      end
    limit 1;
    if field is null then
      select item.value, kernel_draft_unique_set_values(model, row_data, item.value)
      into unique_set, set_values
      from jsonb_array_elements(coalesce(model->'unique_together','[]'::jsonb)) with ordinality item(value, ordinal)
      where kernel_physical_identifier(
        kernel_physical_identifier(kernel_physical_identifier(model->>'id') || '_version')
        || '_' || (
          select string_agg(kernel_physical_identifier(member.field_id), '_' order by member.ordinal)
          from jsonb_array_elements_text(item.value) with ordinality member(field_id, ordinal)
        ) || '_live_unique_set_idx'
      ) = error_constraint
      order by item.ordinal limit 1;
      if unique_set is not null and set_values is not null then
        return kernel_draft_error('unique_field_conflict','Unique field value already exists',
          kernel_draft_unique_set_details(model, unique_set, set_values));
      end if;
    end if;
  end if;
  if field is null and error_constraint is null then
    select value into field
    from jsonb_array_elements(coalesce(model->'fields','[]'::jsonb))
    where coalesce((value->>'is_unique')::boolean,false)
      and case when model->>'kind'='lookup'
        then row_data->'values' ? (value->>'id')
          and row_data->'values'->(value->>'id') <> 'null'::jsonb
          and case when value->>'type'='relation'
            then row_data#>>array['values',value->>'id','value','value'] is not null
            else row_data#>>array['values',value->>'id','value'] is not null
          end
        else row_data ? kernel_physical_identifier(value->>'id')
          and row_data->>kernel_physical_identifier(value->>'id') is not null
      end
    order by value->>'id' limit 1;
  end if;
  if field is null then
    if error_constraint is null then
      -- No constraint name available: report the first composite set whose
      -- members are all present on the row that raised the violation.
      select value, kernel_draft_unique_set_values(model, row_data, value)
      into unique_set, set_values
      from jsonb_array_elements(coalesce(model->'unique_together','[]'::jsonb)) with ordinality item(value, ordinal)
      where kernel_draft_unique_set_values(model, row_data, value) is not null
      order by ordinal limit 1;
      if unique_set is not null then
        return kernel_draft_error('unique_field_conflict','Unique field value already exists',
          kernel_draft_unique_set_details(model, unique_set, set_values));
      end if;
    end if;
    return kernel_draft_error('database_error','Database operation failed');
  end if;
  field_id:=field->>'id'; column_name:=kernel_physical_identifier(field_id);
  value_text:=case
    when model->>'kind'='lookup' and field->>'type'='relation' then row_data#>>array['values',field_id,'value','value']
    when model->>'kind'='lookup' then row_data#>>array['values',field_id,'value']
    else row_data->>column_name
  end;
  return kernel_draft_error(
    'unique_field_conflict','Unique field value already exists',
    kernel_policy_unique_conflict_details(
      current_setting('kernel.app_id', true),
      current_setting('kernel.customer_id', true),
      model->>'id',
      jsonb_build_array(field_id),
      jsonb_build_array(coalesce(value_text,'<unknown>'))
    )
  );
end
$kernel$;

create or replace function kernel_draft_unique_error(model jsonb, row_data jsonb)
returns jsonb language sql stable security invoker set search_path from current
as $kernel$
  select kernel_draft_unique_error(model, row_data, null)
$kernel$;
"#;

const LIST_DRAFT_CHANGE_SETS: &str = r#"
create or replace function kernel_list_draft_change_sets(request jsonb)
returns jsonb language plpgsql volatile security invoker set search_path from current
as $kernel$
<<kernel_draft_api>>
declare app_id text; customer_id text; listed_status text; policy_snapshot jsonb; result jsonb;
begin
  if request is null or jsonb_typeof(request) <> 'object' then
    return kernel_draft_contract_error('request', 'invalid_request', 'request must be a JSON object');
  end if;
  app_id := request->>'app_id'; customer_id := request->>'customer_id';
  if app_id is null or btrim(app_id) = '' then return kernel_draft_contract_error('app_id', 'required', 'app_id is required'); end if;
  if customer_id is null or btrim(customer_id) = '' then return kernel_draft_contract_error('customer_id', 'required', 'customer_id is required'); end if;
  -- Pending drafts by default; `discarded` lists rejected drafts, which keep
  -- their rows (stage `discarded`) and notes.
  listed_status := coalesce(request->>'status', 'draft');
  if listed_status not in ('draft', 'discarded') then
    return kernel_draft_contract_error('status', 'invalid', 'status must be draft or discarded');
  end if;
  perform kernel_draft_require_scope(app_id, customer_id);
  perform set_config('kernel.app_id', app_id, true);
  perform set_config('kernel.customer_id', customer_id, true);
  policy_snapshot := kernel_policy_record_snapshot(app_id, customer_id);
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', cs.id, 'schema_revision_id', cs.schema_revision_id,
    'actor_id', case when coalesce((access->>'allow_actor_id')::boolean, false) then cs.actor_id else null end,
    'source_kind', cs.source_kind, 'source_ref', cs.source_ref, 'change_type_id', cs.change_type_id,
    'notes', case when coalesce((access->>'allow_notes')::boolean, false) then cs.notes else null end,
    'discard_reason', case when coalesce((access->>'allow_notes')::boolean, false) then cs.discard_reason else null end,
    'replaced_by_change_set_id', cs.replaced_by_change_set_id,
    'entry_notes', case when coalesce((access->>'allow_notes')::boolean, false) then cs.entry_notes else '{}'::jsonb end,
    'created_at', cs.created_at
  ) order by cs.created_order desc, cs.id desc), '[]'::jsonb) into result
  from change_set cs
  cross join lateral kernel_policy_change_set_authorize(
    kernel_draft_api.app_id, kernel_draft_api.customer_id, cs.id, 'read', policy_snapshot
  ) access
  where cs.app_id = kernel_draft_api.app_id
    and cs.customer_id = kernel_draft_api.customer_id
    and cs.status = listed_status
    and coalesce((access->>'allowed')::boolean, false);
  return kernel_draft_ok(result);
exception when others then
  if sqlstate = 'AR001' then return sqlerrm::jsonb; end if;
  return kernel_draft_error('database_error', 'Database operation failed');
end
$kernel$;
"#;

const READ_DRAFT_CHANGE_SET: &str = r#"
create or replace function kernel_read_draft_change_set(request jsonb)
returns jsonb language plpgsql volatile security invoker set search_path from current
as $kernel$
<<kernel_draft_api>>
declare
  app_id text; customer_id text; change_set_id bigint; revision_id bigint; current_status text;
  schema_json jsonb; model jsonb; row_data jsonb; records jsonb := '[]'::jsonb;
  version_table text; record_table text; version_filter text; record_filter text;
  policy_snapshot jsonb; policy jsonb; policy_declared boolean := false; access jsonb; projected jsonb;
begin
  if request is null or jsonb_typeof(request) <> 'object' then return kernel_draft_contract_error('request', 'invalid_request', 'request must be a JSON object'); end if;
  app_id := request->>'app_id'; customer_id := request->>'customer_id';
  if app_id is null or btrim(app_id) = '' then return kernel_draft_contract_error('app_id', 'required', 'app_id is required'); end if;
  if customer_id is null or btrim(customer_id) = '' then return kernel_draft_contract_error('customer_id', 'required', 'customer_id is required'); end if;
  begin change_set_id := (request->>'change_set_id')::bigint; exception when others then return kernel_draft_contract_error('change_set_id', 'invalid', 'change_set_id must be an integer'); end;
  perform kernel_draft_require_scope(app_id, customer_id);
  perform set_config('kernel.app_id', app_id, true); perform set_config('kernel.customer_id', customer_id, true);
  select schema_revision_id, status into revision_id, current_status from change_set
  where id = change_set_id and change_set.app_id = kernel_draft_api.app_id and change_set.customer_id = kernel_draft_api.customer_id;
  if not found then perform kernel_draft_fail('record_target_missing', format('change_set `%s` did not resolve', change_set_id)); end if;
  policy_snapshot := kernel_policy_record_snapshot(app_id, customer_id);
  policy_declared := coalesce((policy_snapshot->>'declared')::boolean, false);
  if policy_declared then
    access := kernel_policy_change_set_authorize(app_id, customer_id, change_set_id, 'read', policy_snapshot);
    if not coalesce((access->>'allowed')::boolean, false) then
      perform kernel_draft_fail('authorization_denied', 'Draft change set is not authorized by the current policy');
    end if;
    policy := policy_snapshot->'policy';
  end if;
  if current_status <> 'draft' then perform kernel_draft_fail('draft_status_conflict', format('change_set `%s` has status `%s`, not `draft`', change_set_id, current_status)); end if;
  schema_json := kernel_draft_active_schema(app_id, customer_id, revision_id);
  for model in select value from jsonb_array_elements(schema_json->'models') loop
    version_table := kernel_draft_version_table(model); record_table := kernel_draft_record_table(model);
    version_filter := kernel_draft_model_filter(model,'v'); record_filter := kernel_draft_model_filter(model,'r');
    for row_data in execute format(
      'select to_jsonb(v) from %I v join %I r on r.id=v.record_id and r.app_id=v.app_id and r.customer_id=v.customer_id%s%s where v.app_id=$1 and v.customer_id=$2 and v.change_set_id=$3 and v.stage=''draft''%s order by v.effective_start, v.tombstones_record, v.untombstones_record, v.id',
      version_table, record_table,
      case when model->>'kind'='lookup' then ' and r.model_id=v.model_id' else '' end,
      record_filter, version_filter
    ) using app_id, customer_id, change_set_id loop
      if policy_declared then
        projected := kernel_policy_project_row(policy, model, row_data, schema_json);
      else
        projected := jsonb_build_object(
          'values', kernel_draft_record_values(model, row_data),
          'custom_fields', kernel_read_custom_fields(schema_json, model->>'id', coalesce(row_data->'custom_fields', '[]'::jsonb)),
          'metadata', coalesce(row_data->'metadata', '{}'::jsonb),
          'many_relations', coalesce(row_data->'many_relations', '{}'::jsonb)
        );
      end if;
      records := records || jsonb_build_array(jsonb_build_object(
        'change_set_id', change_set_id, 'model_id', model->>'id', 'record_id', row_data->'record_id',
        'effective_start', row_data->'effective_start',
        'effective_end', row_data->'effective_end', 'tombstones_record', row_data->'tombstones_record',
        'untombstones_record', row_data->'untombstones_record',
        'values', projected->'values',
        'custom_fields', projected->'custom_fields',
        'metadata', projected->'metadata',
        'many_relations', projected->'many_relations',
        'availability', case when model->>'kind'='lookup' then row_data->'availability' else null end
      ));
    end loop;
  end loop;
  return kernel_draft_ok(records);
exception when others then
  if sqlstate = 'AR001' then return sqlerrm::jsonb; end if;
  return kernel_draft_error('database_error', 'Database operation failed');
end
$kernel$;
"#;

const UPDATE_DRAFT_NOTES: &str = r#"
create or replace function kernel_update_draft_notes(request jsonb)
returns jsonb language plpgsql volatile security invoker set search_path from current
as $kernel$
<<kernel_draft_api>>
declare app_id text; customer_id text; change_set_id bigint; current_status text;
begin
  if kernel_request_marked_agent() then
    return kernel_installer_error('authorization_denied','Agent context cannot write canonical data','request','agent_canonical_write_forbidden','agents stage work-session changes; a human saves');
  end if;
  if request is null or jsonb_typeof(request) <> 'object' then return kernel_draft_contract_error('request', 'invalid_request', 'request must be a JSON object'); end if;
  app_id := request->>'app_id'; customer_id := request->>'customer_id';
  if app_id is null or btrim(app_id) = '' then return kernel_draft_contract_error('app_id', 'required', 'app_id is required'); end if;
  if customer_id is null or btrim(customer_id) = '' then return kernel_draft_contract_error('customer_id', 'required', 'customer_id is required'); end if;
  begin change_set_id := (request->>'change_set_id')::bigint; exception when others then return kernel_draft_contract_error('change_set_id', 'invalid', 'change_set_id must be an integer'); end;
  perform kernel_draft_require_scope(app_id, customer_id);
  perform set_config('kernel.app_id', app_id, true); perform set_config('kernel.customer_id', customer_id, true);
  select status into current_status from change_set where id=change_set_id and change_set.app_id=kernel_draft_api.app_id and change_set.customer_id=kernel_draft_api.customer_id for update;
  if not found then perform kernel_draft_fail('record_target_missing', format('change_set `%s` did not resolve', change_set_id)); end if;
  if current_status <> 'draft' then perform kernel_draft_fail('draft_status_conflict', format('cannot update notes for change_set `%s` with status `%s`', change_set_id, current_status)); end if;
  if not coalesce((kernel_policy_change_set_authorize(app_id, customer_id, change_set_id, 'manage')->>'allowed')::boolean, false) then
    perform kernel_draft_fail('authorization_denied', 'Updating draft notes is not authorized by the current policy');
  end if;
  update change_set set notes = case when request ? 'notes' and request->'notes' <> 'null'::jsonb then request->>'notes' else null end
  where id=change_set_id and change_set.app_id=kernel_draft_api.app_id and change_set.customer_id=kernel_draft_api.customer_id and status='draft';
  return kernel_draft_ok('null'::jsonb);
exception when others then
  if sqlstate = 'AR001' then return sqlerrm::jsonb; end if;
  return kernel_draft_error('database_error', 'Database operation failed');
end
$kernel$;
"#;

const DISCARD_DRAFT_CHANGE_SET: &str = r#"
-- After subject waits, stabilize all active roles before a directed
-- decision. An in-flight nonhuman binding may have no visible row to lock.
-- Roleless access is already locked by kernel_policy_request_actor.
create or replace function kernel_draft_lock_human(scope_app text, scope_customer text, actor text)
returns void language plpgsql volatile security invoker set search_path from current
as $kernel$
begin
  if not pg_try_advisory_xact_lock_shared(hashtextextended(jsonb_build_array(
      'actor-kind', current_schema(), session_user::name, scope_app, scope_customer, actor)::text, 0)) then
    perform kernel_draft_fail('authorization_denied', 'Actor classification is changing');
  end if;
  perform 1 from kernel_actor_membership m
  where m.principal_name=session_user::name and m.app_id=scope_app
    and m.customer_id=scope_customer and m.actor_id=actor
    and m.active order by m.role for share of m;
  if kernel_actor_is_agent(scope_app, scope_customer, actor) then
    perform kernel_draft_fail('authorization_denied', 'Draft decision requires human authority');
  end if;
end
$kernel$;

create or replace function kernel_draft_discard_locked(
  scope_app text,
  scope_customer text,
  draft_id bigint,
  revision_id bigint,
  reason text
)
returns void language plpgsql volatile security invoker set search_path from current
as $kernel$
declare schema_json jsonb; model jsonb; version_table text; version_filter text;
begin
  schema_json := kernel_draft_active_schema(scope_app, scope_customer, revision_id);
  for model in select value from jsonb_array_elements(schema_json->'models') loop
    version_table := kernel_draft_version_table(model);
    version_filter := kernel_draft_model_filter(model,'');
    execute format('update %I set stage=''discarded'' where change_set_id=$1 and app_id=$2 and customer_id=$3 and stage=''draft''%s', version_table, version_filter) using draft_id, scope_app, scope_customer;
  end loop;
  -- Keep the proposer intact. A tenant-only request can lack a bound reviewer.
  update change_set set status='discarded', discard_reason=reason,
    decision_outcome='discarded', decided_at=now(),
    decided_by_actor_id=nullif(current_setting('kernel.actor_id', true), '')
  where id=draft_id and change_set.app_id=scope_app and change_set.customer_id=scope_customer and status='draft';
  -- Open review surfaces re-read the scope's drafts; delivered on commit, no data.
  perform pg_notify('kernel_canonical', scope_app || ':' || scope_customer);
end
$kernel$;

create or replace function kernel_discard_draft_change_set(request jsonb)
returns jsonb language plpgsql volatile security invoker set search_path from current
as $kernel$
<<kernel_draft_api>>
declare app_id text; customer_id text; change_set_id bigint; revision_id bigint; current_status text; replacement_id bigint; reason text;
begin
  if kernel_request_marked_agent() then
    return kernel_installer_error('authorization_denied','Agent context cannot write canonical data','request','agent_canonical_write_forbidden','agents stage work-session changes; a human saves');
  end if;
  if request is null or jsonb_typeof(request) <> 'object' then return kernel_draft_contract_error('request', 'invalid_request', 'request must be a JSON object'); end if;
  app_id := request->>'app_id'; customer_id := request->>'customer_id';
  if app_id is null or btrim(app_id) = '' then return kernel_draft_contract_error('app_id', 'required', 'app_id is required'); end if;
  if customer_id is null or btrim(customer_id) = '' then return kernel_draft_contract_error('customer_id', 'required', 'customer_id is required'); end if;
  begin change_set_id := (request->>'change_set_id')::bigint; exception when others then return kernel_draft_contract_error('change_set_id', 'invalid', 'change_set_id must be an integer'); end;
  if request ? 'reason' and jsonb_typeof(request->'reason') not in ('string', 'null') then
    return kernel_draft_contract_error('reason', 'invalid', 'reason must be a string or null');
  end if;
  reason := request->>'reason';
  perform kernel_draft_require_scope(app_id, customer_id);
  perform set_config('kernel.app_id', app_id, true); perform set_config('kernel.customer_id', customer_id, true);
  select schema_revision_id, status, replaced_by_change_set_id into revision_id, current_status, replacement_id from change_set where id=change_set_id and change_set.app_id=kernel_draft_api.app_id and change_set.customer_id=kernel_draft_api.customer_id for update;
  if not found then perform kernel_draft_fail('record_target_missing', format('change_set `%s` did not resolve', change_set_id)); end if;
  if not coalesce((kernel_policy_change_set_authorize(app_id, customer_id, change_set_id, 'manage')->>'allowed')::boolean, false) then
    perform kernel_draft_fail('authorization_denied', 'Discarding draft is not authorized by the current policy');
  end if;
  if replacement_id is not null then
    perform kernel_draft_fail('draft_status_conflict', 'This draft was replaced. Refresh to review its replacement.');
  end if;
  if current_status = 'discarded' then return kernel_draft_ok(jsonb_build_object('id', change_set_id, 'schema_revision_id', revision_id)); end if;
  if current_status <> 'draft' then perform kernel_draft_fail('draft_status_conflict', format('cannot discard change_set `%s` with status `%s`', change_set_id, current_status)); end if;
  perform kernel_draft_discard_locked(app_id, customer_id, change_set_id, revision_id, reason);
  return kernel_draft_ok(jsonb_build_object('id', change_set_id, 'schema_revision_id', revision_id));
exception
  when serialization_failure then
    raise;
  when others then
    if sqlstate = 'AR001' then return sqlerrm::jsonb; end if;
    return kernel_draft_error('database_error', 'Database operation failed');
end
$kernel$;
"#;

const REPLACE_DRAFT_CHANGE_SET: &str = r#"
-- Check once for useful feedback and again after apply takes the combined
-- subject and relationship locks. Never lock a subset ahead of apply.
create or replace function kernel_check_correction_choices(scope_app text, scope_customer text, draft_id bigint, choices jsonb, schema_json jsonb)
returns void language plpgsql volatile security invoker set search_path from current
as $kernel$
declare
  original record; inputs jsonb;
  model jsonb; subject record; latest bigint; choice jsonb;
  conflicts jsonb := '[]'; resolved int := 0;
begin
  select * into strict original from change_set c
    where c.id=draft_id and c.app_id=scope_app and c.customer_id=scope_customer;
  inputs := original.request_fingerprint::jsonb->'writes';
  for subject in
    select w->>'model_id' as model_id, coalesce(w->>'new_record_id',w#>>'{record_key,value}')::uuid as rid,
      array_agg((w->>'effective_start')::date) filter (where w->>'new_record_id' is null
        and not coalesce((w->>'untombstones_record')::boolean,false)) as proposed_dates
    from jsonb_array_elements(inputs) w group by 1,2 order by 1,2
  loop
    select value into model from jsonb_array_elements(schema_json->'models') where value->>'id'=subject.model_id;
    -- Dropped records are absent from apply's lock set. On the final check
    -- protect them through commit without waiting out of lock order.
    if original.status='discarded' and exists (select 1 from jsonb_array_elements(choices) c
       where c->>'choice'='drop' and c->>'model_id'=subject.model_id and (c->>'record_id')::uuid=subject.rid) then
      begin
        execute format('select 1 from %I where app_id=$1 and customer_id=$2 and id=$3%s for update nowait',
          kernel_draft_record_table(model),kernel_draft_model_filter(model,''))
          using original.app_id,original.customer_id,subject.rid;
      exception when lock_not_available then
        perform kernel_draft_fail('stale_draft','A changed record is being updated. Retry your corrections.');
      end;
    end if;
    select max(event_order) into latest from kernel_draft_record_events(model,original.app_id,
      original.customer_id,subject.rid,original.id,original.created_order);
    if latest is not null then
      select value into choice from jsonb_array_elements(choices)
        where value->>'model_id'=subject.model_id and (value->>'record_id')::uuid=subject.rid;
      if choice->>'observed_order' is distinct from latest::text
         or coalesce(choice->>'choice','') not in ('keep','drop') then
        conflicts := conflicts || (jsonb_build_object('code','record_changed','message','Record changed after submission','model_id',subject.model_id,
          'record_id',subject.rid,'observed_order',latest)
          -- A future deletion does not prevent an earlier edit. Check the
          -- same dated baseline that apply will use, only on a conflict.
          || case when exists (
            select 1 from unnest(subject.proposed_dates) d
            where kernel_apply_read_baseline(scope_app,scope_customer,subject.model_id,
              subject.rid,d,model->>'kind'='lookup')->>'tombstones_record'='true'
          ) then '{"deleted":true}'::jsonb else '{}'::jsonb end);
      end if;
      resolved := resolved + 1;
    end if;
  end loop;
  if conflicts <> '[]'::jsonb then
    perform kernel_draft_fail('stale_draft','Review the records that changed before submitting corrections',conflicts);
  end if;
  if resolved<>jsonb_array_length(choices) then
    perform kernel_draft_fail('contract_validation_failed','Choose once for each changed record');
  end if;
end
$kernel$;

-- Rebuild from submitted inputs, never the display diff: that diff may omit
-- unchanged fields or an explicit clear. The caller holds the original set lock.
create or replace function kernel_correct_draft(scope_app text, scope_customer text, draft_id bigint, replacement jsonb)
returns jsonb language plpgsql volatile security invoker set search_path from current
as $kernel$
declare
  original record; inputs jsonb;
  patches jsonb := replacement->'corrections';
  choices jsonb := coalesce(replacement->'resolutions','[]'::jsonb);
  schema_json jsonb; model jsonb;
  patch jsonb; item jsonb; result jsonb := '[]';
  seen int := 0;
  key_id uuid; field text; proposed jsonb;
begin
  select * into strict original from change_set c
    where c.id=draft_id and c.app_id=scope_app and c.customer_id=scope_customer;
  inputs := original.request_fingerprint::jsonb->'writes';
  if replacement ? 'notes' or replacement ? 'change_type_id' then
    perform kernel_draft_fail('contract_validation_failed','Notes stay on the original proposal. Corrections retain the change type.');
  end if;
  if replacement ? 'writes' or jsonb_typeof(patches) is distinct from 'array'
     or jsonb_typeof(choices) is distinct from 'array'
     or nullif(replacement->>'idempotency_key','') is null then
    perform kernel_draft_fail('contract_validation_failed','Supply corrections, a retry key and optional conflict choices instead of writes');
  end if;
  if exists (select 1 from jsonb_array_elements(patches || choices) part
    where not pg_input_is_valid(coalesce(part->>'record_id',''),'uuid')) then
    perform kernel_draft_fail('contract_validation_failed','A correction or choice requires a record UUID');
  end if;
  if jsonb_typeof(inputs) is distinct from 'array' or jsonb_array_length(inputs)=0
     or exists (select 1 from jsonb_array_elements(inputs) w
       where (w->>'new_record_id' is null and (w#>>'{record_key,type}') is distinct from 'record_id')
          or coalesce(w->>'effective_start','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     ) or jsonb_path_exists(inputs || patches,'$.** ? (@.type == "lookup_or_create")') then
    perform kernel_draft_fail('draft_status_conflict','Corrections require explicit record IDs, fixed dates and resolved lookups. The draft is unchanged.');
  end if;
  if not coalesce((kernel_policy_change_set_authorize(original.app_id, original.customer_id, original.id, 'approve')->>'allowed')::boolean,false) then
    perform kernel_draft_fail('authorization_denied','Correcting this draft requires approval access');
  end if;

  -- Replay the exact guarded writes accepted on first submission. The apply
  -- fingerprint also compares the original corrections and conflict choices.
  replacement := replacement || jsonb_build_object('revision_input',replacement);
  if original.status='discarded' and original.replaced_by_change_set_id is not null then
    select c.request_fingerprint::jsonb->'writes' into result from change_set c
      where c.id=original.replaced_by_change_set_id and c.app_id=original.app_id and c.customer_id=original.customer_id;
    return (replacement - 'corrections' - 'resolutions') || jsonb_build_object(
      'writes',result,'change_type_id',original.change_type_id);
  end if;

  schema_json := kernel_draft_active_schema(original.app_id, original.customer_id, original.schema_revision_id);
  perform kernel_check_correction_choices(scope_app,scope_customer,draft_id,choices,schema_json);

  for item in select value from jsonb_array_elements(inputs) loop
    key_id := coalesce(item->>'new_record_id',item#>>'{record_key,value}')::uuid;
    if exists (select 1 from jsonb_array_elements(choices) c where c->>'model_id'=item->>'model_id'
      and (c->>'record_id')::uuid=key_id and c->>'choice'='drop') then continue; end if;
    -- A keep choice acknowledges the record's current history.
    -- Refresh its guard at the proposed date, preserving delete/restore checks.
    if item->>'expected_version_id' is not null and exists (
      select 1 from jsonb_array_elements(choices) c where c->>'model_id'=item->>'model_id'
        and (c->>'record_id')::uuid=key_id and c->>'choice'='keep') then
      select value into model from jsonb_array_elements(schema_json->'models') where value->>'id'=item->>'model_id';
      proposed := kernel_apply_read_baseline(original.app_id,original.customer_id,item->>'model_id',
        key_id,(item->>'effective_start')::date,model->>'kind'='lookup');
      if item->'before_first' = 'true'::jsonb then
        -- A concurrent opening may have turned this date into an ordinary update.
        if proposed->>'id' is not null then
          item := item - 'before_first';
        else
          proposed := kernel_apply_read_baseline(original.app_id,original.customer_id,item->>'model_id',
            key_id,null,model->>'kind'='lookup');
        end if;
      end if;
      if proposed->>'id' is null then
        perform kernel_draft_fail('stale_draft','The proposed record no longer has a version at this date');
      end if;
      item := jsonb_set(item,'{expected_version_id}',proposed->'id');
    end if;
    select value into patch from jsonb_array_elements(patches)
      where not coalesce((item->>'tombstones_record')::boolean,false)
        and value->>'model_id'=item->>'model_id' and (value->>'record_id')::uuid=key_id
        and value->>'effective_start'=item->>'effective_start';
    if found then
      if jsonb_typeof(patch->'values') is distinct from 'object' or patch->'values'='{}'::jsonb then
        perform kernel_draft_fail('contract_validation_failed','Supply a corrected field value');
      end if;
      for field,proposed in select * from jsonb_each(patch->'values') loop
        if not (coalesce(nullif(item->'values','null'::jsonb),'{}') ? field or coalesce(nullif(item->'clear_fields','null'::jsonb),'[]') ? field) then
          perform kernel_draft_fail('contract_validation_failed','Only fields in the original proposal can be corrected');
        end if;
        item := item || jsonb_build_object('values',coalesce(nullif(item->'values','null'::jsonb),'{}') - field,
          'clear_fields',coalesce(nullif(item->'clear_fields','null'::jsonb),'[]') - field);
        if proposed='null'::jsonb then
          item := jsonb_set(item,'{clear_fields}',(item->'clear_fields') || to_jsonb(field));
        else
          item := jsonb_set(item,array['values',field],proposed);
        end if;
      end loop;
      seen := seen + 1;
    end if;
    result := result || item;
  end loop;
  if seen<>jsonb_array_length(patches) or (seen=0 and choices='[]'::jsonb) or result='[]'::jsonb then
    perform kernel_draft_fail('contract_validation_failed','Match each correction once and keep at least one proposed change');
  end if;
  return (replacement - 'corrections' - 'resolutions') || jsonb_build_object(
    'writes',result,'change_type_id',original.change_type_id);
end
$kernel$;

create or replace function kernel_replace_draft_change_set(request jsonb)
returns jsonb language plpgsql volatile security invoker set search_path from current
as $kernel$
<<kernel_draft_api>>
declare
  app_id text;
  customer_id text;
  change_set_id bigint;
  reason text;
  replacement jsonb;
  original_revision_id bigint;
  current_status text;
  existing_discard_reason text;
  existing_replaced_by bigint;
  replay boolean := false;
  existing_decision_run text;
  prior_agent boolean;
  replacement_key text;
  apply_request jsonb;
  apply_result jsonb;
  replacement_id bigint;
  replacement_revision_id bigint;
  directed boolean := kernel_request_marked_agent();
  request_actor text;
  revision_run text;
  caught_state text;
  caught_message text;
  caught_constraint text;
  caught_table text;
begin
  if request is null or jsonb_typeof(request) <> 'object' then
    return kernel_draft_contract_error('request', 'invalid_request', 'request must be a JSON object');
  end if;
  app_id := request->>'app_id';
  customer_id := request->>'customer_id';
  if app_id is null or btrim(app_id) = '' then
    return kernel_draft_contract_error('app_id', 'required', 'app_id is required');
  end if;
  if customer_id is null or btrim(customer_id) = '' then
    return kernel_draft_contract_error('customer_id', 'required', 'customer_id is required');
  end if;
  begin
    change_set_id := (request->>'change_set_id')::bigint;
  exception when others then
    return kernel_draft_contract_error('change_set_id', 'invalid', 'change_set_id must be an integer');
  end;
  if request ? 'reason' and jsonb_typeof(request->'reason') not in ('string', 'null') then
    return kernel_draft_contract_error('reason', 'invalid', 'reason must be a string or null');
  end if;
  reason := request->>'reason';
  replacement := request->'replacement';
  if replacement is null or jsonb_typeof(replacement) <> 'object' then
    return kernel_draft_contract_error('replacement', 'required', 'replacement must be a JSON object');
  end if;
  if replacement ? 'mode' and replacement->>'mode' <> 'draft' then
    return kernel_draft_contract_error('replacement.mode', 'invalid', 'replacement mode must be draft');
  end if;
  replacement_key := replacement->>'idempotency_key';
  perform kernel_draft_require_scope(app_id, customer_id);
  perform set_config('kernel.app_id', app_id, true);
  perform set_config('kernel.customer_id', customer_id, true);
  -- A host instruction is bound to one exact proposal in this transaction,
  -- and may only apply corrections (never full replacement).
  if directed and (change_set_id is null
      or nullif(current_setting('kernel.agent_revise_draft_id', true), '') is distinct from change_set_id::text
      or nullif(current_setting('kernel.agent_grant_scope', true), '') is null
      or kernel_request_turn_id() is null
      or not (replacement ? 'corrections')
      or replacement ? 'writes') then
    return kernel_installer_error(
      'authorization_denied',
      'Revision requires direction for corrections to this draft',
      'request',
      'agent_canonical_write_forbidden',
      'the connection is not authorized to revise this proposal'
    );
  end if;
  if replacement_key is not null then
    perform pg_advisory_xact_lock(hashtext('idempotency:' || app_id || ':' || customer_id || ':' || replacement_key)::bigint);
  end if;
  -- Check the live actor after any wait for another decision on this draft.
  select schema_revision_id, status, discard_reason, replaced_by_change_set_id,
    decision_agent_run_id,
    source_kind = 'agent' or saved_contributions is not null
  into original_revision_id, current_status, existing_discard_reason, existing_replaced_by,
    existing_decision_run, prior_agent
  from change_set
  where id = change_set_id
    and change_set.app_id = kernel_draft_api.app_id
    and change_set.customer_id = kernel_draft_api.customer_id
  for update;
  if directed then
    begin
      request_actor := kernel_policy_request_actor(app_id, customer_id);
    exception when raise_exception then
      if sqlerrm like 'authorization_denied:%' then
        perform kernel_draft_fail('authorization_denied', 'A trusted actor binding is required');
      end if;
      raise;
    end;
    if nullif(replacement->>'actor_id', '') is distinct from request_actor
      or (request ? 'actor_id' and nullif(request->>'actor_id', '') is distinct from request_actor)
      or kernel_actor_is_agent(app_id, customer_id, request_actor) then
      perform kernel_draft_fail('authorization_denied', 'Draft revision requires human authority');
    end if;
    if replacement ? 'source_kind' and replacement->>'source_kind' is distinct from 'agent' then
      perform kernel_draft_fail('authorization_denied', 'Agent writes require agent-run provenance');
    end if;
    if replacement ? 'source_ref' and replacement->'source_ref' <> 'null'::jsonb then
      perform kernel_draft_fail('contract_validation_failed', 'Directed draft revision assigns its own agent run reference');
    end if;
  end if;
  if current_status is null then
    perform kernel_draft_fail('record_target_missing', format('change_set `%s` did not resolve', change_set_id));
  end if;
  if not coalesce((kernel_policy_change_set_authorize(
      app_id, customer_id, change_set_id, case when directed then 'approve' else 'manage' end
    )->>'allowed')::boolean, false) then
    perform kernel_draft_fail('authorization_denied', 'Replacing draft is not authorized by the current policy');
  end if;
  -- Only kernel_correct_draft can record validated correction choices.
  apply_request := (case when directed then replacement - 'source_ref' else replacement end) - 'revision_input' || jsonb_build_object(
    'app_id', app_id,
    'customer_id', customer_id,
    'mode', 'draft'
  ) || case when directed then jsonb_build_object('source_kind', 'agent') else '{}'::jsonb end;
  if replacement ? 'corrections' then
    apply_request := kernel_correct_draft(app_id,customer_id,change_set_id,apply_request);
  elsif replacement ? 'resolutions' then
    perform kernel_draft_fail('contract_validation_failed','Conflict choices require corrections');
  end if;
  -- A retry uses the original run and the same apply path. Never substitute
  -- the current connection for the one that submitted the replacement.
  if current_status = 'discarded' and existing_replaced_by is not null
     and replacement_key is not null and existing_discard_reason is not distinct from reason then
    replay := exists (
      select 1 from change_set r
      where r.id = existing_replaced_by and r.app_id = kernel_draft_api.app_id
        and r.customer_id = kernel_draft_api.customer_id and r.idempotency_key = replacement_key
    );
  end if;
  if replay then
    if directed and existing_decision_run is null then
      perform kernel_draft_fail('idempotency_conflict', 'This key belongs to another change set');
    end if;
    revision_run := existing_decision_run;
  elsif current_status <> 'draft' then
    perform kernel_draft_fail('draft_status_conflict', format('cannot replace change_set `%s` with status `%s`', change_set_id, current_status));
  elsif replacement_key is not null and exists (
    select 1 from change_set c where c.app_id = kernel_draft_api.app_id
      and c.customer_id = kernel_draft_api.customer_id and c.idempotency_key = replacement_key
  ) then
    perform kernel_draft_fail('idempotency_conflict', format('idempotency_key `%s` is already used by another change_set', replacement_key));
  else
    perform kernel_draft_discard_locked(app_id, customer_id, change_set_id, original_revision_id, reason);
    if directed then revision_run := gen_random_uuid()::text; end if;
  end if;

  if directed then
    apply_request := apply_request || jsonb_build_object(
      'source_kind', 'directed_revision',
      'source_ref', revision_run
    );
    begin
      apply_result := jsonb_build_object('ok', true, 'data',
        kernel_apply_execute_internal(apply_request, false, null, null, false));
    exception
      when serialization_failure or sqlstate 'AR001' then
        raise;
      when others then
        get stacked diagnostics caught_state = returned_sqlstate, caught_message = message_text,
          caught_constraint = constraint_name, caught_table = table_name;
        apply_result := jsonb_build_object('ok', false, 'error',
          kernel_apply_error_envelope_v2(caught_state, caught_message, caught_constraint, caught_table, apply_request));
    end;
  else
    apply_result := kernel_apply_change_set(apply_request);
  end if;
  if not coalesce((apply_result->>'ok')::boolean, false) then
    raise exception using errcode = 'AR001', message = apply_result::text;
  end if;
  replacement_id := (apply_result->'data'->>'id')::bigint;
  replacement_revision_id := (apply_result->'data'->>'schema_revision_id')::bigint;
  if replay and replacement_id is distinct from existing_replaced_by then
    perform kernel_draft_fail('draft_status_conflict', 'The replacement does not match the original decision');
  end if;
  if not replay and replacement ? 'corrections' then
    perform kernel_check_correction_choices(app_id,customer_id,change_set_id,coalesce(replacement->'resolutions','[]'::jsonb),
      kernel_draft_active_schema(app_id,customer_id,original_revision_id));
  end if;
  -- Match a human correction: approval rights on the original proposal,
  -- ordinary write checks on the reconstructed replacement during apply.
  if directed then
    -- A replay returns before apply takes its record and membership locks.
    if replay then perform kernel_draft_lock_human(app_id, customer_id, request_actor); end if;
    if not coalesce((kernel_policy_change_set_authorize(app_id, customer_id, change_set_id, 'approve')->>'allowed')::boolean, false) then
      perform kernel_draft_fail('authorization_denied', 'Replacing draft is not authorized by the current policy');
    end if;
  end if;
  if replay then
    return kernel_draft_ok(jsonb_build_object('id', replacement_id,
      'schema_revision_id', replacement_revision_id, 'discarded_change_set_id', change_set_id));
  end if;
  -- Revisions preserve history without claiming authorship of the new values.
  if prior_agent then
    update change_set set saved_contributions = '{"prior_agent":true}'::jsonb
    where id = replacement_id and change_set.app_id = kernel_draft_api.app_id
      and change_set.customer_id = kernel_draft_api.customer_id;
  end if;
  update change_set
  -- Discard already captured the reviewer and time in this transaction.
  set replaced_by_change_set_id = replacement_id,
      decision_outcome = 'replaced',
      decision_agent_run_id = case when directed then revision_run else decision_agent_run_id end
  where id = change_set_id
    and change_set.app_id = kernel_draft_api.app_id
    and change_set.customer_id = kernel_draft_api.customer_id;
  return kernel_draft_ok(jsonb_build_object(
    'id', replacement_id,
    'schema_revision_id', replacement_revision_id,
    'discarded_change_set_id', change_set_id
  ));
exception
  when serialization_failure then
    raise;
  when others then
    if sqlstate = 'AR001' then return sqlerrm::jsonb; end if;
    return kernel_draft_error('database_error', 'Database operation failed');
end
$kernel$;
"#;

// A draft's review threads, in the work-session thread shape
// ({id, anchor, resolved, messages}). Draft Save copies a session's open
// threads here. Anyone who may read the tenant's drafts reads, replies and
// resolves (an agent too; the host decides who may resolve a draft's threads). Threads stay with the change set whatever
// its status. Replies and resolutions are replay-safe by `request_id`. Only a
// session's owner lists the drafts it saved (`by_session`); the host decides
// who else may read a draft by id.
const DRAFT_THREADS: &str = r#"
-- A thread receipt is its actor's: another actor replaying a known request id
-- with the same body is a conflict, never the original answer. The protected
-- replay guard checks the same fingerprint.
create or replace function kernel_draft_thread_fingerprint(actor text, request jsonb)
returns text language sql immutable parallel safe
as $kernel$
  select encode(sha256(convert_to(kernel_canonical_json(
    jsonb_build_object('actor', actor, 'request', request)), 'UTF8')), 'hex')
$kernel$;

create or replace function kernel_draft_threads(request jsonb)
returns jsonb language plpgsql volatile security invoker set search_path from current
as $kernel$
<<kernel_draft_api>>
declare
  app_id text; customer_id text; op text; change_set_id bigint; session_key uuid;
  actor text; agent boolean; guard jsonb; fingerprint text; stored record;
  thread_key text; thread jsonb; thread_map jsonb; receipts jsonb; replay boolean := false; result jsonb;
  policy_snapshot jsonb; access jsonb;
begin
  if request is null or jsonb_typeof(request) <> 'object' then return kernel_draft_contract_error('request', 'invalid_request', 'request must be a JSON object'); end if;
  app_id := request->>'app_id'; customer_id := request->>'customer_id'; op := request->>'operation';
  if app_id is null or btrim(app_id) = '' then return kernel_draft_contract_error('app_id', 'required', 'app_id is required'); end if;
  if customer_id is null or btrim(customer_id) = '' then return kernel_draft_contract_error('customer_id', 'required', 'customer_id is required'); end if;
  if op is null or op not in ('get', 'by_session', 'reply', 'resolve') then
    return kernel_draft_contract_error('operation', 'invalid', 'operation must be get, by_session, reply or resolve');
  end if;
  perform kernel_draft_require_scope(app_id, customer_id);
  policy_snapshot := kernel_policy_record_snapshot(app_id, customer_id);
  if op = 'by_session' then
    -- The change sets a session saved (draft or mainline), newest first, each
    -- with its threads.
    session_key := kernel_work_uuid(request->>'session_id');
    if session_key is null then return kernel_draft_contract_error('session_id', 'invalid', 'session_id must be a lowercase UUID'); end if;
    -- A session is its owner's alone (as work-session get): only the owner
    -- lists the drafts it saved.
    actor := kernel_policy_request_actor(app_id, customer_id);
    if not exists (select 1 from work_session s where s.app_id = kernel_draft_api.app_id
        and s.customer_id = kernel_draft_api.customer_id and s.id = session_key and s.owner_id = actor) then
      perform kernel_draft_fail('authorization_denied', 'session is unavailable');
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'status', c.status,
      'replaced', c.replaced_by_change_set_id is not null,
      'notes', case when coalesce((a->>'allow_notes')::boolean, false) then c.notes else null end,
      'discard_reason', case when coalesce((a->>'allow_notes')::boolean, false) then c.discard_reason else null end,
      'entry_notes', case when coalesce((a->>'allow_notes')::boolean, false) then c.entry_notes else '{}'::jsonb end,
      'created_at', c.created_at,
      'threads', kernel_policy_redact_threads(c.threads, coalesce((a->>'allow_actor_id')::boolean, false), coalesce((a->>'allow_notes')::boolean, false))
    ) order by c.created_order desc, c.id desc), '[]'::jsonb)
    into result
    from change_set c
    cross join lateral kernel_policy_change_set_authorize(
      kernel_draft_api.app_id, kernel_draft_api.customer_id, c.id, 'read', policy_snapshot
    ) a
    where c.app_id = kernel_draft_api.app_id and c.customer_id = kernel_draft_api.customer_id
      and ((c.source_kind = 'work_session' and c.source_ref = session_key::text)
        or (c.source_kind = 'agent' and c.id in (
          select (r.value#>>'{change_set,id}')::bigint
          from work_session s cross join lateral jsonb_each(s.receipts) r
          where s.app_id = kernel_draft_api.app_id and s.customer_id = kernel_draft_api.customer_id
            and s.id = session_key and s.owner_id = actor and r.value ? 'submitted_by'
        )))
      and coalesce((a->>'allowed')::boolean, false);
    return kernel_draft_ok(result);
  end if;
  begin change_set_id := (request->>'change_set_id')::bigint; exception when others then return kernel_draft_contract_error('change_set_id', 'invalid', 'change_set_id must be an integer'); end;
  if change_set_id is null then return kernel_draft_contract_error('change_set_id', 'required', 'change_set_id is required'); end if;
  if op = 'get' then
    select c.id, c.status, c.actor_id, c.notes, c.discard_reason, c.entry_notes, c.created_at, c.source_kind, c.source_ref, c.threads, c.replaced_by_change_set_id,
      (select prior.id from change_set prior
       where prior.app_id = c.app_id and prior.customer_id = c.customer_id
         and prior.replaced_by_change_set_id = c.id) as replaces_change_set_id
    into stored
    from change_set c
    where c.id = change_set_id and c.app_id = kernel_draft_api.app_id and c.customer_id = kernel_draft_api.customer_id;
    if not found then perform kernel_draft_fail('record_target_missing', format('change_set `%s` did not resolve', change_set_id)); end if;
    access := kernel_policy_change_set_authorize(app_id, customer_id, change_set_id, 'read', policy_snapshot);
    if not coalesce((access->>'allowed')::boolean, false) then
      perform kernel_draft_fail('authorization_denied', 'Draft threads are not authorized by the current policy');
    end if;
    result := jsonb_build_object(
      'id', stored.id, 'status', stored.status,
      'actor_id', case when coalesce((access->>'allow_actor_id')::boolean, false) then stored.actor_id else null end,
      'notes', case when coalesce((access->>'allow_notes')::boolean, false) then stored.notes else null end,
      'discard_reason', case when coalesce((access->>'allow_notes')::boolean, false) then stored.discard_reason else null end,
      'entry_notes', case when coalesce((access->>'allow_notes')::boolean, false) then stored.entry_notes else '{}'::jsonb end,
      'created_at', stored.created_at,
      'source_kind', stored.source_kind, 'source_ref', stored.source_ref,
      'threads', kernel_policy_redact_threads(stored.threads, coalesce((access->>'allow_actor_id')::boolean, false), coalesce((access->>'allow_notes')::boolean, false))
    );
    -- Each neighbor can touch records or fields outside this proposal.
    if stored.replaces_change_set_id is not null then
      access := kernel_policy_change_set_authorize(app_id, customer_id, stored.replaces_change_set_id, 'read', policy_snapshot);
      if coalesce((access->>'allowed')::boolean, false) then
        result := result || jsonb_build_object('replaces_change_set_id', stored.replaces_change_set_id);
        -- Approval compares a proposal with published data. A revision instead
        -- compares the two sets of authored fields, including explicit no-ops.
        -- Both exact change sets passed the current read policy above.
        if request->'include_revision_changes' = 'true'::jsonb then
          <<compare_versions>>
          declare
            schema_json jsonb;
            model jsonb;
            changes jsonb := '[]';
            model_changes jsonb;
            masks jsonb;
            drop_choices jsonb;
            metadata_writes jsonb;
            event_id bigint;
            active_schema jsonb;
          begin
            select sr.schema, sr.id, active.schema, jsonb_build_array(p.written_fields, c.written_fields),
              case when jsonb_typeof(c.request_fingerprint::jsonb#>'{revision_input,corrections}')='array'
                and jsonb_typeof(c.request_fingerprint::jsonb#>'{revision_input,resolutions}')='array'
              then c.request_fingerprint::jsonb#>'{revision_input,resolutions}' else '[]'::jsonb end,
              jsonb_path_query_array(p.request_fingerprint::jsonb, '$.writes[*] ? (@.metadata_patch != null)')
              into schema_json, event_id, active_schema, masks, drop_choices, metadata_writes
            from change_set c
            join change_set p on p.app_id=c.app_id and p.customer_id=c.customer_id
              and p.id=stored.replaces_change_set_id and p.replaced_by_change_set_id=c.id
              and p.schema_revision_id=c.schema_revision_id
            join schema_revision sr on sr.id=c.schema_revision_id
              and sr.app_id=c.app_id and sr.customer_id=c.customer_id
            join schema_revision active on active.app_id=c.app_id and active.customer_id=c.customer_id
              and active.activated_at is not null
            where c.id=stored.id and c.app_id=kernel_draft_api.app_id and c.customer_id=kernel_draft_api.customer_id
              and jsonb_typeof(p.written_fields)='object' and jsonb_typeof(c.written_fields)='object';
            exit compare_versions when not found;
            for model in select value from jsonb_array_elements(schema_json->'models')
              where masks->0 ? (value->>'id') or masks->1 ? (value->>'id')
            loop
              exit compare_versions when model->>'kind'='lookup';
              execute format($compare$
                with versions as materialized (
                  select v.record_id, v.effective_start, v.change_set_id,
                    v.tombstones_record or v.untombstones_record as lifecycle,
                    v.custom_fields, v.many_relations, v.metadata,
                    $6 #> array[case when v.change_set_id=$3 then '0' else '1' end,
                      $5->>'id', v.record_id::text, to_char(v.effective_start,'YYYY-MM-DD')] as mask,
                    kernel_draft_record_values($5,to_jsonb(v)) as vals
                  from %I v where v.app_id=$1 and v.customer_id=$2 and v.change_set_id in ($3,$4)
                ), pairs as (
                  select record_id, effective_start, a.mask old_keys, b.mask new_keys, a.vals old_vals, b.vals new_vals,
                    a.lifecycle or coalesce(b.lifecycle,false) or a.mask is null or case
                      -- Only a validated Drop accounts for every missing date of a record.
                      when b.change_set_id is null and exists (
                        select from jsonb_array_elements($10) c
                        where c->>'choice'='drop' and c->>'model_id'=$5->>'id'
                          and case when pg_input_is_valid(c->>'record_id','uuid')
                            then (c->>'record_id')::uuid end=a.record_id
                      ) and not exists (
                        select from versions v where v.change_set_id=$4 and v.record_id=a.record_id
                      ) then exists (
                        -- The mask below catches authored custom and list fields.
                        -- Metadata patches are absent from it. Inherited values
                        -- alone must not suppress the other records' corrections.
                        select from jsonb_array_elements($11) w where w->>'model_id'=$5->>'id'
                          and coalesce(w->>'new_record_id',w#>>'{record_key,value}')::uuid=a.record_id
                      )
                      else b.mask is null
                        or a.custom_fields is distinct from b.custom_fields
                        or a.many_relations is distinct from b.many_relations
                        or a.metadata is distinct from b.metadata
                    end as unsupported
                  from (select * from versions where change_set_id=$3) a
                  full join (select * from versions where change_set_id=$4) b using(record_id,effective_start)
                ), edits as (
                  select record_id,effective_start,k,
                    (case when old_keys ? k then jsonb_build_object('before',old_vals->k) else '{}'::jsonb end)
                    || (case when new_keys ? k then jsonb_build_object('after',new_vals->k) else '{}'::jsonb end) as edit
                  from pairs cross join lateral (
                    select distinct k from jsonb_array_elements_text(
                      coalesce(old_keys,'[]'::jsonb) || coalesce(new_keys,'[]'::jsonb)
                    ) f(k)
                  ) fields
                  where not unsupported
                )
                select case when not exists(select from pairs where unsupported)
                  and not exists(select from edits where not exists (
                    -- Row snapshots collapse JSON null and a cleared SQL value.
                    select from jsonb_array_elements($5->'fields') f where f->>'id'=k and f->>'type'<>'json'
                  )) then coalesce(jsonb_agg(jsonb_build_object(
                    'model_id',$5->>'id','record_id',record_id,'effective_start',effective_start,'field_id',k
                  ) || edit
                  || case when edit->'before'->>'type'='enum' then jsonb_build_object('before_enum',
                    kernel_read_enum_audit_value($7,$8,$5->>'id',k,edit->'before',$9)) else '{}'::jsonb end
                  || case when edit->'after'->>'type'='enum' then jsonb_build_object('after_enum',
                    kernel_read_enum_audit_value($7,$8,$5->>'id',k,edit->'after',$9)) else '{}'::jsonb end
                  order by effective_start,record_id,k) filter (
                    where edit->'before' is distinct from edit->'after'
                  ), '[]'::jsonb) end from edits
              $compare$,kernel_draft_version_table(model))
              into model_changes using app_id, customer_id, stored.replaces_change_set_id, stored.id, model, masks,
                active_schema, schema_json, event_id, drop_choices, metadata_writes;
              exit compare_versions when model_changes is null;
              changes := changes || model_changes;
            end loop;
            result := result || jsonb_build_object('revision_changes',changes);
          end compare_versions;
        end if;
      end if;
    end if;
    if stored.replaced_by_change_set_id is not null then
      access := kernel_policy_change_set_authorize(app_id, customer_id, stored.replaced_by_change_set_id, 'read', policy_snapshot);
      if coalesce((access->>'allowed')::boolean, false) then
        result := result || jsonb_build_object('replaced_by_change_set_id', stored.replaced_by_change_set_id);
      end if;
    end if;
    return kernel_draft_ok(result);
  end if;
  if coalesce(btrim(request->>'request_id'), '') = '' then return kernel_draft_contract_error('request_id', 'required', 'request_id is required'); end if;
  thread_key := request->>'thread_id';
  if coalesce(thread_key, '') = '' then return kernel_draft_contract_error('thread_id', 'required', 'thread_id is required'); end if;
  if op = 'reply' and (jsonb_typeof(request->'message') is distinct from 'string' or btrim(request->>'message') = '') then
    return kernel_draft_contract_error('message', 'required', 'message must be nonempty text');
  end if;
  actor := kernel_policy_request_actor(app_id, customer_id);
  agent := kernel_request_is_agent(app_id, customer_id, actor);
  fingerprint := kernel_draft_thread_fingerprint(actor, request);
  select c.threads, c.thread_receipts into stored
  from change_set c
  where c.id = change_set_id and c.app_id = kernel_draft_api.app_id and c.customer_id = kernel_draft_api.customer_id
  for update;
  if not found then perform kernel_draft_fail('record_target_missing', format('change_set `%s` did not resolve', change_set_id)); end if;
  access := kernel_policy_change_set_authorize(app_id, customer_id, change_set_id, 'read', policy_snapshot);
  if not coalesce((access->>'allowed')::boolean, false) then
    perform kernel_draft_fail('authorization_denied', 'Draft threads are not authorized by the current policy');
  end if;
  if stored.thread_receipts ? (request->>'request_id') then
    -- A replay repeats no effect: it answers from the current thread.
    if stored.thread_receipts->(request->>'request_id')->>'fingerprint' is distinct from fingerprint then
      perform kernel_draft_fail('idempotency_conflict', 'request id was reused');
    end if;
    replay := true;
  end if;
  thread_map := stored.threads;
  thread := thread_map->thread_key;
  if thread is null then perform kernel_draft_fail('record_target_missing', 'thread unavailable'); end if;
  if not replay then
    if op = 'reply' then
      thread := jsonb_set(thread, '{messages}', coalesce(thread->'messages', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'id', request->>'request_id', 'actor_id', actor, 'author_kind', case when agent then 'agent' else 'human' end,
        'message', request->'message', 'created_at', clock_timestamp())));
    else
      thread := thread || jsonb_build_object('resolved', true);
    end if;
    thread_map := jsonb_set(thread_map, array[thread_key], thread);
    receipts := stored.thread_receipts || jsonb_build_object(request->>'request_id', jsonb_build_object('fingerprint', fingerprint));
    -- Receipts count toward the cap, so neither grows without bound.
    if octet_length(thread_map::text) + octet_length(receipts::text) > 8388608 then
      return kernel_draft_contract_error('threads', 'too_large', 'draft threads exceed 8 MiB');
    end if;
    update change_set c set threads = thread_map, thread_receipts = receipts
    where c.id = change_set_id and c.app_id = kernel_draft_api.app_id and c.customer_id = kernel_draft_api.customer_id;
    -- Open review cards and the author's Comments pane re-read; delivered on
    -- commit, no data. The scope's channel reaches both, whatever session
    -- each canvas has open.
    perform pg_notify('kernel_canonical', kernel_draft_api.app_id || ':' || kernel_draft_api.customer_id);
  end if;
  thread := (kernel_policy_redact_threads(
    jsonb_build_object(thread_key, thread),
    coalesce((access->>'allow_actor_id')::boolean, false),
    coalesce((access->>'allow_notes')::boolean, false)
  ))->thread_key;
  result := kernel_draft_ok(case when op = 'reply'
    then jsonb_build_object('message', (
      select m from jsonb_array_elements(thread->'messages') m where m->>'id' = request->>'request_id' limit 1))
    else jsonb_build_object('thread', thread) end);
  return result;
exception when serialization_failure then raise;
when others then
  if sqlstate = 'AR001' then return sqlerrm::jsonb; end if;
  if split_part(sqlerrm, ':', 1) = 'authorization_denied' then
    return kernel_draft_error('authorization_denied', btrim(substring(sqlerrm from position(':' in sqlerrm) + 1)));
  end if;
  return kernel_draft_error('database_error', 'Database operation failed');
end
$kernel$;
"#;

const APPROVE_DRAFT_CHANGE_SET: &str = r#"
create or replace function kernel_approve_draft_change_set(request jsonb)
returns jsonb language plpgsql volatile security invoker set search_path from current
as $kernel$
<<kernel_draft_api>>
declare
  app_id text; customer_id text; change_set_id bigint; revision_id bigint; current_status text; created_mode text;
  draft_created_order bigint; applied_order bigint; schema_json jsonb; model jsonb; row_data jsonb;
  version_table text; record_table text; version_filter text; record_filter text; lock_model jsonb;
  draft_rows jsonb := '[]'::jsonb; item jsonb; other jsonb; field jsonb; conflict_id bigint;
  conflict record; predecessor record; next_start date; other_next_start date; new_end date; stale_details text[] := '{}';
  stale_conflicts jsonb := '[]'::jsonb; stale_seen jsonb := '{}'::jsonb; latest_order bigint; subject_key text;
  lock_set jsonb := '[]'::jsonb; relation_target jsonb; column_name text; value_text text; affected bigint;
  unique_set jsonb; set_values jsonb;
  peer_model_id text; peer_groups_by_version jsonb; peer_groups text[];
  interval_scope jsonb; interval_violation jsonb; request_actor text; caught_constraint text;
  active_revision_id bigint; written_fields_by_record jsonb;
  current_active_schema jsonb; active_model jsonb;
  directed boolean := kernel_request_marked_agent();
  decision_run text;
begin
  if request is null or jsonb_typeof(request) <> 'object' then return kernel_draft_contract_error('request', 'invalid_request', 'request must be a JSON object'); end if;
  app_id := request->>'app_id'; customer_id := request->>'customer_id';
  if app_id is null or btrim(app_id) = '' then return kernel_draft_contract_error('app_id', 'required', 'app_id is required'); end if;
  if customer_id is null or btrim(customer_id) = '' then return kernel_draft_contract_error('customer_id', 'required', 'customer_id is required'); end if;
  begin change_set_id := (request->>'change_set_id')::bigint; exception when others then return kernel_draft_contract_error('change_set_id', 'invalid', 'change_set_id must be an integer'); end;
  perform kernel_draft_require_scope(app_id, customer_id);
  perform set_config('kernel.app_id', app_id, true); perform set_config('kernel.customer_id', customer_id, true);
  -- A host instruction is bound to one exact proposal in this transaction.
  -- Never follow a replacement or treat a connection alone as consent.
  if directed and (current_setting('kernel.agent_approve_draft_id',true) is distinct from change_set_id::text
      or nullif(current_setting('kernel.agent_grant_scope',true),'') is null
      or kernel_request_turn_id() is null) then
    return kernel_installer_error('authorization_denied','Approval requires direction for this draft','request','agent_canonical_write_forbidden','the connection is not authorized to approve this proposal');
  end if;
  -- Check the live actor after any wait for another decision on this draft.
  select schema_revision_id, status, created_with_mode, created_order, written_fields into revision_id, current_status, created_mode, draft_created_order, written_fields_by_record
  from change_set where id=change_set_id and change_set.app_id=kernel_draft_api.app_id and change_set.customer_id=kernel_draft_api.customer_id for update;
  if directed or coalesce((kernel_policy_active_snapshot(app_id, customer_id)->>'declared')::boolean, false) then
    begin
      request_actor := kernel_policy_request_actor(app_id, customer_id);
    exception when raise_exception then
      if sqlerrm like 'authorization_denied:%' then
        perform kernel_draft_fail('authorization_denied', 'A trusted actor binding is required');
      end if;
      raise;
    end;
    if nullif(request->>'actor_id', '') is distinct from request_actor
      or kernel_actor_is_agent(app_id, customer_id, request_actor) then
      perform kernel_draft_fail('authorization_denied', 'Draft approval requires human authority');
    end if;
  else
    request_actor := nullif(request->>'actor_id', '');
    if request_actor is not null and (
      exists (
        select 1 from kernel_actor_membership m
        where m.principal_name = session_user::name
          and m.app_id = kernel_draft_api.app_id
          and m.customer_id = kernel_draft_api.customer_id
          and m.actor_id = request_actor
          and m.active
          and m.actor_kind = 'agent'
      )
      or exists (
        select 1 from kernel_actor_access a
        where a.principal_name = session_user::name
          and a.app_id = kernel_draft_api.app_id
          and a.customer_id = kernel_draft_api.customer_id
          and a.actor_id = request_actor
          and a.active
          and a.actor_kind = 'agent'
      )
    ) then
      perform kernel_draft_fail('authorization_denied', 'Draft approval requires human authority');
    end if;
  end if;
  if current_status is null then perform kernel_draft_fail('record_target_missing', format('change_set `%s` did not resolve', change_set_id)); end if;
  if current_status='mainline' and created_mode='draft' then
    if not coalesce((kernel_policy_change_set_authorize(app_id, customer_id, change_set_id, 'approve')->>'allowed')::boolean, false) then
      perform kernel_draft_fail('authorization_denied', 'Draft approval is not authorized by the current policy');
    end if;
    return kernel_draft_ok(jsonb_build_object('id', change_set_id, 'schema_revision_id', revision_id));
  end if;
  if current_status <> 'draft' then perform kernel_draft_fail('draft_status_conflict', format('cannot approve change_set `%s` with status `%s`', change_set_id, current_status)); end if;
  schema_json := kernel_draft_active_schema(app_id, customer_id, revision_id);

  for model in select value from jsonb_array_elements(schema_json->'models') loop
    version_table := kernel_draft_version_table(model);
    version_filter := kernel_draft_model_filter(model,'v');
    for row_data in execute format('select to_jsonb(v) from %I v where app_id=$1 and customer_id=$2 and change_set_id=$3 and stage=''draft''%s order by effective_start, tombstones_record, untombstones_record, id for update', version_table, version_filter) using app_id, customer_id, change_set_id loop
      draft_rows := draft_rows || jsonb_build_array(jsonb_build_object('model', model, 'row', row_data, 'version_table', version_table));
      lock_set := lock_set || jsonb_build_array(jsonb_build_object('model_id',model->>'id','record_id',row_data->>'record_id'));
      for relation_target in select value from jsonb_array_elements(kernel_draft_relation_targets(schema_json,model,row_data)) loop
        lock_set := lock_set || jsonb_build_array(relation_target);
      end loop;
    end loop;
  end loop;
  if jsonb_array_length(draft_rows)=0 then perform kernel_draft_fail('draft_status_conflict', format('change_set `%s` has no draft version rows', change_set_id)); end if;
  select jsonb_object_agg(scoped.model_id, scoped.record_ids) into interval_scope
  from (
    select value->'model'->>'id' as model_id, jsonb_agg(distinct value->'row'->>'record_id') as record_ids
    from jsonb_array_elements(draft_rows) group by value->'model'->>'id'
  ) scoped;
  -- Cross-record constraint locks precede the canonical subject locks.
  interval_violation := coalesce(
    kernel_constraint_interval_isolation_error(app_id, customer_id, null, array(select jsonb_object_keys(interval_scope))),
    kernel_constraint_relation_path_isolation_error(app_id, customer_id, null, array(select jsonb_object_keys(interval_scope)))
  );
  if interval_violation is not null then perform kernel_draft_fail(interval_violation->>'code', interval_violation->>'message', interval_violation->'details'); end if;
  perform kernel_constraint_interval_lock(app_id, customer_id, null, array(select jsonb_object_keys(interval_scope)));
  perform kernel_constraint_relation_path_lock(app_id, customer_id, null, array(select jsonb_object_keys(interval_scope)));

  -- Canonical subject locks precede validation and causal-order allocation.
  for item in select value from (select distinct value from jsonb_array_elements(lock_set)) locks order by value->>'model_id', value->>'record_id' loop
    select value into lock_model from jsonb_array_elements(schema_json->'models') candidate(value)
    where value->>'id'=item->>'model_id';
    if lock_model is null then perform kernel_draft_fail('schema_drift','Schema drift detected'); end if;
    record_table := kernel_draft_record_table(lock_model); record_filter:=kernel_draft_model_filter(lock_model,'');
    execute format('select 1 from %I where id=$1 and app_id=$2 and customer_id=$3%s for update', record_table,record_filter)
      using (item->>'record_id')::uuid, app_id, customer_id;
  end loop;

  if directed then
    perform kernel_draft_lock_human(app_id, customer_id, request_actor);
  end if;

  if not coalesce((kernel_policy_change_set_authorize(app_id, customer_id, change_set_id, 'approve')->>'allowed')::boolean, false) then
    perform kernel_draft_fail('authorization_denied', 'Draft approval is not authorized by the current policy');
  end if;

  select id, schema into strict active_revision_id, current_active_schema
  from schema_revision
  where schema_revision.app_id = kernel_draft_api.app_id
    and schema_revision.customer_id = kernel_draft_api.customer_id
    and activated_at is not null;

  for item in select value from jsonb_array_elements(draft_rows) order by value->'model'->>'id', value->'row'->>'record_id', (value->'row'->>'effective_start')::date, value->'row'->>'id' loop
    model := item->'model'; row_data := item->'row'; version_table := item->>'version_table';
    version_filter:=kernel_draft_model_filter(model,'v');
    latest_order := null;
    for conflict in
      select distinct on (event_kind) event_kind, event_id, max(event_order) over () as max_order
      from kernel_draft_record_events(model, app_id, customer_id,
        (row_data->>'record_id')::uuid, change_set_id, draft_created_order)
      order by event_kind, event_order, event_id
    loop
      latest_order := conflict.max_order;
      stale_details := array_append(stale_details, format('%s:%s %s by change_set `%s`',
        model->>'id', row_data->>'record_id', conflict.event_kind, conflict.event_id));
    end loop;
    subject_key := (model->>'id') || ':' || (row_data->>'record_id');
    if latest_order is not null and not (stale_seen ? subject_key) then
      stale_seen := stale_seen || jsonb_build_object(subject_key, true);
      stale_conflicts := stale_conflicts || jsonb_build_array(
        jsonb_build_object(
          'code', 'record_changed',
          'message', 'Record changed after submission',
          'model_id', model->>'id',
          'record_id', (row_data->>'record_id')::uuid,
          'observed_order', latest_order
        ) || case when exists (
          select 1 from jsonb_array_elements(draft_rows) dr
          where dr->'model'->>'id' = model->>'id'
            and dr->'row'->>'record_id' = row_data->>'record_id'
            and not coalesce((dr->'row'->>'untombstones_record')::boolean, false)
            and kernel_apply_read_baseline(
              app_id, customer_id, model->>'id', (row_data->>'record_id')::uuid,
              (dr->'row'->>'effective_start')::date, model->>'kind' = 'lookup'
            )->>'tombstones_record' = 'true'
        ) then '{"deleted":true}'::jsonb else '{}'::jsonb end
      );
    end if;
    if (row_data->>'tombstones_record')::boolean and exists(
      select 1 from jsonb_array_elements(draft_rows) later where later->'model'->>'id'=model->>'id' and later->'row'->>'record_id'=row_data->>'record_id' and (later->'row'->>'effective_start')::date>(row_data->>'effective_start')::date
    ) then perform kernel_draft_fail('timeline_conflict', format('draft tombstone for `%s:%s` at %s would precede a later draft version', model->>'id', row_data->>'record_id', row_data->>'effective_start')); end if;
    if (row_data->>'tombstones_record')::boolean or (row_data->>'untombstones_record')::boolean then
      conflict_id := null;
      execute format('select change_set_id from %I v where record_id=$1 and app_id=$2 and customer_id=$3%s and stage=''mainline'' and effective_start=$4 and tombstones_record=$5 and untombstones_record=$6 limit 1', version_table,version_filter)
        into conflict_id using (row_data->>'record_id')::uuid, app_id, customer_id, (row_data->>'effective_start')::date, (row_data->>'tombstones_record')::boolean, (row_data->>'untombstones_record')::boolean;
      if conflict_id is not null then perform kernel_draft_fail('timeline_conflict', format('record `%s` already has a mainline version at %s', row_data->>'record_id', row_data->>'effective_start')); end if;
    end if;
    execute format('select effective_start from %I v where record_id=$1 and app_id=$2 and customer_id=$3%s and stage=''mainline'' and effective_start>$4 order by effective_start limit 1', version_table,version_filter)
      into next_start using (row_data->>'record_id')::uuid, app_id, customer_id, (row_data->>'effective_start')::date;
    if (row_data->>'tombstones_record')::boolean and next_start is not null then perform kernel_draft_fail('timeline_conflict', format('tombstone for record `%s` at %s would precede a later mainline version', row_data->>'record_id', row_data->>'effective_start')); end if;
    if active_revision_id <> revision_id then
      select value into active_model from jsonb_array_elements(current_active_schema->'models')
      where value->>'id' = model->>'id';
      if active_model is null or coalesce(active_model->>'lifecycle','active') <> 'active' then
        perform kernel_draft_fail('contract_validation_failed',
          format('Model %s is no longer writable. Replace or discard this draft.',model->>'id'));
      end if;
      model := active_model;
      if not (row_data->>'tombstones_record')::boolean then
        perform kernel_draft_validate_fields(current_active_schema, model, row_data,
          written_fields_by_record #> array[model->>'id',row_data->>'record_id',row_data->>'effective_start']);
      end if;
    end if;
    -- Use the pinned definitions for the resolved targets locked above.
    -- A carried-forward archived relation is not a newly authored link.
    perform kernel_draft_validate_relations(schema_json, item->'model', row_data, app_id, customer_id, (row_data->>'effective_start')::date, change_set_id);
    -- Only scan peers if the model used for approval has a unique key.
    if next_start is null and not (row_data->>'tombstones_record')::boolean
      and (jsonb_array_length(coalesce(model->'unique_together','[]'::jsonb)) > 0 or exists (
        select 1 from jsonb_array_elements(model->'fields') field_def
        where coalesce((field_def->>'is_unique')::boolean,false)
      )) then
      if not exists(select 1 from jsonb_array_elements(draft_rows) later where later->'model'->>'id'=model->>'id' and later->'row'->>'record_id'=row_data->>'record_id' and ((later->'row'->>'effective_start')::date>(row_data->>'effective_start')::date or ((later->'row'->>'effective_start')::date=(row_data->>'effective_start')::date and (later->'row'->>'tombstones_record')::boolean))) then
        perform kernel_draft_validate_unique(model, row_data, version_table, app_id, customer_id, (row_data->>'record_id')::uuid);
        -- Rows arrive grouped by model. Build key groups once per model and
        -- leave timeline eligibility and conflict reporting to the checks below.
        if peer_model_id is distinct from model->>'id' then
          peer_model_id := model->>'id';
          with versions as (
            select value->'row' as data
            from jsonb_array_elements(draft_rows)
            where value->'model'->>'id'=peer_model_id and not (value->'row'->>'tombstones_record')::boolean
          ), single_keys as (
            select data, jsonb_build_array(def->>'id') as members,
              nullif(case when model->>'kind'='lookup' then kernel_unique_key(def->>'type', data->'values'->(def->>'id')->>'value')
                else data->kernel_physical_identifier(def->>'id') end, 'null'::jsonb) as key_value
            from versions cross join jsonb_array_elements(model->'fields') fields(def)
            where coalesce((def->>'is_unique')::boolean,false)
          ), composite_keys as (
            select data, members, (
              select jsonb_agg(
                kernel_unique_key(member_field->>'type', member_value) order by ordinal
              )
              from jsonb_array_elements_text(kernel_draft_unique_set_values(model, data, members))
                with ordinality extracted(member_value, ordinal)
              join jsonb_array_elements(model->'fields') fields(member_field)
                on member_field->>'id' = members->>(ordinal::integer - 1)
            ) as key_value
            from versions cross join jsonb_array_elements(coalesce(model->'unique_together','[]'::jsonb)) sets(members)
          ), key_groups as (
            select data->>'id' as version_id,
              dense_rank() over (order by members, key_value)::text as key_group,
              min(data->>'record_id') over same_key <> max(data->>'record_id') over same_key as shared
            from (select * from single_keys union all select * from composite_keys) keys
            where key_value is not null
            window same_key as (partition by members, key_value)
          )
          select jsonb_object_agg(version_id, key_groups) into peer_groups_by_version
          from (
            select version_id, jsonb_agg(key_group) as key_groups
            from key_groups where shared group by version_id
          ) grouped_versions;
        end if;
        if peer_groups_by_version->(row_data->>'id') is null then continue; end if;
        select array_agg(value) into peer_groups
        from jsonb_array_elements_text(peer_groups_by_version->(row_data->>'id'));
        for other in select candidate
          from jsonb_array_elements(draft_rows) with ordinality as candidates(candidate, ordinal)
          where candidate->'model'->>'id'=model->>'id'
            and candidate->'row'->>'record_id'<>row_data->>'record_id'
            and not (candidate->'row'->>'tombstones_record')::boolean
            and (peer_groups_by_version->(candidate->'row'->>'id')) ?| peer_groups
            and not exists(select 1 from jsonb_array_elements(draft_rows) later where later->'model'->>'id'=model->>'id' and later->'row'->>'record_id'=candidate->'row'->>'record_id' and ((later->'row'->>'effective_start')::date>(candidate->'row'->>'effective_start')::date or ((later->'row'->>'effective_start')::date=(candidate->'row'->>'effective_start')::date and (later->'row'->>'tombstones_record')::boolean)))
          order by ordinal
        loop
          execute format('select effective_start from %I v where record_id=$1 and app_id=$2 and customer_id=$3%s and stage=''mainline'' and effective_start>$4 order by effective_start limit 1',version_table,version_filter)
            into other_next_start using (other->'row'->>'record_id')::uuid,app_id,customer_id,(other->'row'->>'effective_start')::date;
          if other_next_start is not null then continue; end if;
          for field in select value from jsonb_array_elements(coalesce(model->'fields','[]'::jsonb)) where coalesce((value->>'is_unique')::boolean,false) loop
            column_name:=kernel_physical_identifier(field->>'id');
            if (case when model->>'kind'='lookup' then
              kernel_unique_key(field->>'type', row_data->'values'->(field->>'id')->>'value')
                = kernel_unique_key(field->>'type', other->'row'->'values'->(field->>'id')->>'value')
            else nullif(row_data->column_name, 'null'::jsonb) = other->'row'->column_name end) then
              value_text:=case
                when model->>'kind'='lookup' and field->>'type'='relation' then row_data#>>array['values',field->>'id','value','value']
                when model->>'kind'='lookup' then row_data#>>array['values',field->>'id','value']
                else row_data->>column_name
              end;
              perform kernel_draft_fail(
                'unique_field_conflict',
                'Unique field value already exists',
                kernel_policy_unique_conflict_details(app_id, customer_id, model->>'id', jsonb_build_array(field->>'id'), jsonb_build_array(value_text))
              );
            end if;
          end loop;
          for unique_set in select value from jsonb_array_elements(coalesce(model->'unique_together','[]'::jsonb)) loop
            set_values := kernel_draft_unique_set_values(model, row_data, unique_set);
            if set_values is not null and exists(
              select 1 from (select kernel_draft_unique_set_values(model, other->'row', unique_set) as other_values) paired
              where paired.other_values is not null
                and not exists(
                  select 1 from jsonb_array_elements_text(unique_set) with ordinality member(field_id, ordinal)
                  join jsonb_array_elements(coalesce(model->'fields','[]'::jsonb)) member_field(value) on member_field.value->>'id'=member.field_id
                  where kernel_unique_key(member_field.value->>'type', set_values->>(member.ordinal::integer - 1))
                    is distinct from kernel_unique_key(member_field.value->>'type', paired.other_values->>(member.ordinal::integer - 1))
                )
            ) then
              perform kernel_draft_fail('unique_field_conflict','Unique field value already exists',
                kernel_draft_unique_set_details(model, unique_set, set_values));
            end if;
          end loop;
        end loop;
      end if;
    end if;
  end loop;
  if cardinality(stale_details)>0 then select array_agg(distinct value order by value) into stale_details from unnest(stale_details) value; perform kernel_draft_fail('stale_draft', array_to_string(stale_details, '; '), stale_conflicts); end if;

  -- Enforce the currently active schema's write-once (`mutable: false`) fields
  -- before promoting a draft staged under an earlier revision.
  <<validate_write_once>>
  declare
    immutable_baseline_row jsonb;
    immutable_violation_field text;
  begin
    exit validate_write_once when current_active_schema is null;
    for item in
      select value from jsonb_array_elements(draft_rows)
      order by value->'model'->>'id', value->'row'->>'record_id', (value->'row'->>'effective_start')::date, value->'row'->>'id'
    loop
      model := item->'model'; row_data := item->'row'; version_table := item->>'version_table';
      if (row_data->>'tombstones_record')::boolean then continue; end if;
      select value into active_model
      from jsonb_array_elements(coalesce(current_active_schema->'models', '[]'::jsonb)) candidate(value)
      where candidate.value->>'id' = model->>'id';
      if active_model is null or not exists (
        select 1 from jsonb_array_elements(coalesce(active_model->'fields', '[]'::jsonb)) f(value)
        where coalesce((f.value->>'mutable')::boolean, true) = false
          and coalesce(f.value->>'lifecycle', 'active') = 'active'
      ) then continue; end if;
      version_filter := kernel_draft_model_filter(model, 'v');
      immutable_baseline_row := null;
      execute format(
        'select to_jsonb(v) from %I v join change_set cs on cs.id=v.change_set_id and cs.app_id=v.app_id and cs.customer_id=v.customer_id where v.record_id=$1 and v.app_id=$2 and v.customer_id=$3%s and not v.tombstones_record and v.stage=''mainline'' and cs.status=''mainline'' and cs.applied_order is not null and v.effective_start<=$4 order by v.effective_start desc, cs.applied_order desc, v.id desc limit 1',
        version_table, version_filter
      ) into immutable_baseline_row using (row_data->>'record_id')::uuid, app_id, customer_id, (row_data->>'effective_start')::date;
      if immutable_baseline_row is null then
        execute format(
          'select to_jsonb(v) from %I v join change_set cs on cs.id=v.change_set_id and cs.app_id=v.app_id and cs.customer_id=v.customer_id where v.record_id=$1 and v.app_id=$2 and v.customer_id=$3%s and not v.tombstones_record and v.stage=''mainline'' and cs.status=''mainline'' and cs.applied_order is not null order by v.effective_start asc, cs.applied_order asc, v.id asc limit 1',
          version_table, version_filter
        ) into immutable_baseline_row using (row_data->>'record_id')::uuid, app_id, customer_id;
      end if;
      if immutable_baseline_row is null then
        execute format(
          'select to_jsonb(v) from %I v join change_set cs on cs.id=v.change_set_id and cs.app_id=v.app_id and cs.customer_id=v.customer_id where v.record_id=$1 and v.app_id=$2 and v.customer_id=$3%s and not v.tombstones_record and v.stage=''draft'' and cs.status=''draft'' and cs.applied_order is null and (cs.created_order, v.effective_start, v.id) < ($4, $5, $6) order by cs.created_order asc, v.effective_start asc, v.id asc limit 1',
          version_table, version_filter
        ) into immutable_baseline_row using (row_data->>'record_id')::uuid, app_id, customer_id, draft_created_order, (row_data->>'effective_start')::date, (row_data->>'id')::uuid;
      end if;
      if immutable_baseline_row is not null then
        immutable_violation_field := kernel_apply_immutable_field_violation(
          active_model,
          kernel_apply_snapshot(immutable_baseline_row, active_model),
          kernel_apply_snapshot(row_data, active_model)
        );
        if immutable_violation_field is not null then
          perform kernel_draft_fail(
            'immutable_field',
            'Field `' || immutable_violation_field || '` cannot be changed after creation',
            jsonb_build_array(
              jsonb_build_object('path', 'model', 'code', 'immutable_field', 'message', active_model->>'id'),
              jsonb_build_object('path', 'field', 'code', 'immutable_field', 'message', immutable_violation_field)
            )
          );
        end if;
      end if;
    end loop;
  end validate_write_once;

  applied_order := nextval('change_set_lifecycle_order_seq');
  -- The locked retry above returns before recording a second decision.
  if directed then
    decision_run := gen_random_uuid()::text;
    insert into agent_run(app_id, customer_id, run_id, status, schema_revision_id,
        actor_id, agent_identity_id, execution_profile_id, tool_calls)
    values(app_id, customer_id, decision_run, 'completed', active_revision_id,
        request_actor, current_setting('kernel.agent_grant_scope'), 'connected_work_session',
        jsonb_build_array(jsonb_build_object('operation','approve_draft',
          'change_set_id',change_set_id,'turn_id',kernel_request_turn_id())));
  end if;
  update change_set set status='mainline', applied_order=kernel_draft_api.applied_order, applied_at=now(),
    decision_outcome='approved', decided_at=now(), decision_agent_run_id=decision_run,
    decided_by_actor_id=nullif(current_setting('kernel.actor_id', true), '')
  where id=change_set_id and change_set.app_id=kernel_draft_api.app_id and change_set.customer_id=kernel_draft_api.customer_id and status='draft';
  if not found then perform kernel_draft_fail('draft_status_conflict', format('draft change_set `%s` changed during approval', change_set_id)); end if;
  perform pg_notify('kernel_canonical', kernel_draft_api.app_id || ':' || kernel_draft_api.customer_id);

  for item in select value from jsonb_array_elements(draft_rows) order by value->'model'->>'id', value->'row'->>'record_id', (value->'row'->>'effective_start')::date, (value->'row'->>'tombstones_record')::boolean, value->'row'->>'id' loop
    model:=item->'model'; row_data:=item->'row'; version_table:=item->>'version_table'; version_filter:=kernel_draft_model_filter(model,'v');
    execute format('select v.id, v.effective_start, v.effective_end, v.tombstones_record, v.untombstones_record from %I v join change_set cs on cs.id=v.change_set_id and cs.app_id=v.app_id and cs.customer_id=v.customer_id where v.record_id=$1 and v.app_id=$2 and v.customer_id=$3%s and v.stage=''mainline'' and v.id<>$4 and v.effective_start<=$5 order by v.effective_start desc, case when v.tombstones_record then 2 when v.untombstones_record then 1 else 0 end desc, cs.applied_order desc, v.id desc limit 1', version_table,version_filter)
      into predecessor using (row_data->>'record_id')::uuid, app_id, customer_id, (row_data->>'id')::uuid, (row_data->>'effective_start')::date;
    -- Bound the row before it enters a live unique index. A same-day
    -- deletion sorts last and closes the preceding value on that day.
    execute format('select min(effective_start) from %I v where record_id=$1 and app_id=$2 and customer_id=$3%s
      and (stage=''mainline'' or (stage=''draft'' and change_set_id=$4))
      and (effective_start>$5 or (stage=''draft'' and effective_start=$5 and tombstones_record and not $6))', version_table,version_filter)
      into next_start using (row_data->>'record_id')::uuid, app_id, customer_id, change_set_id, (row_data->>'effective_start')::date, (row_data->>'tombstones_record')::boolean;
    new_end := case when next_start=(row_data->>'effective_start')::date then next_start else next_start-1 end;
    if not (row_data->>'tombstones_record')::boolean
      and predecessor.id is not null and predecessor.effective_start=(row_data->>'effective_start')::date
      and not predecessor.tombstones_record and not predecessor.untombstones_record then
      new_end := least(new_end, predecessor.effective_end);
    end if;
    if predecessor.id is not null then
      execute format('update %I set effective_end=case when effective_start=$2 then $2 else $2-1 end where id=$1 and app_id=$3 and customer_id=$4 and stage=''mainline''%s', version_table, kernel_draft_model_filter(model,''))
        using predecessor.id, (row_data->>'effective_start')::date, app_id, customer_id;
    end if;
    execute format('update %I set stage=''mainline'', effective_end=$2, applied_at=now() where id=$1 and app_id=$3 and customer_id=$4 and stage=''draft''%s', version_table, kernel_draft_model_filter(model,''))
      using (row_data->>'id')::uuid, new_end, app_id, customer_id;
    get diagnostics affected = row_count;
    if affected<>1 then perform kernel_draft_fail('schema_drift', 'Schema drift detected', jsonb_build_array(jsonb_build_object('path','object','code','schema_drift','message',version_table || ': draft version changed during approval'))); end if;
    if model->>'kind'='lookup' then
      -- An open tombstone closes the old display entry without publishing
      -- a new one. Historical alias ownership stays with its version.
      if new_end is null and ((row_data->>'tombstones_record')::boolean or coalesce(row_data->>'availability','active')='active') then
        update lookup_alias_projection projection set is_current=false
        where projection.app_id=kernel_draft_api.app_id and projection.customer_id=kernel_draft_api.customer_id
          and projection.model_id=model->>'id' and projection.record_id=(row_data->>'record_id')::uuid and projection.is_current;
      end if;
      perform kernel_apply_project_lookup_version(
        (row_data->>'id')::uuid,app_id,customer_id,model->>'id',(row_data->>'record_id')::uuid,
        schema_json,model,coalesce(row_data->'values','{}'::jsonb),coalesce(row_data->'many_relations','{}'::jsonb),
        new_end is null and not (row_data->>'tombstones_record')::boolean and coalesce(row_data->>'availability','active')='active'
      );
    end if;
  end loop;
  interval_violation := coalesce(
    kernel_constraint_interval_violation(app_id, customer_id, null, interval_scope),
    kernel_constraint_relation_path_violation(app_id, customer_id, null, interval_scope)
  );
  if interval_violation is not null then perform kernel_draft_fail(interval_violation->>'code', interval_violation->>'message', interval_violation->'details'); end if;
  return kernel_draft_ok(jsonb_build_object('id', change_set_id, 'schema_revision_id', revision_id));
exception when unique_violation then
  get stacked diagnostics caught_constraint = constraint_name;
  perform set_config('kernel.app_id', app_id, true);
  perform set_config('kernel.customer_id', customer_id, true);
  return kernel_draft_unique_error(model,row_data,caught_constraint);
when serialization_failure then raise;
when others then
  if sqlstate='AR001' then return sqlerrm::jsonb; end if;
  return kernel_draft_error('database_error', 'Database operation failed');
end
$kernel$;
"#;

const REVERT_CHANGE_SET: &str = r#"
create or replace function kernel_revert_change_set(request jsonb)
returns jsonb language plpgsql volatile security invoker set search_path from current
as $kernel$
<<kernel_draft_api>>
declare
  app_id text; customer_id text; target_id bigint; revision_id bigint; target_status text; target_source text; target_order bigint;
  schema_json jsonb; model jsonb; lock_model jsonb; version_table text; record_table text;
  version_filter text; record_filter text; row_data jsonb; item jsonb;
  target_rows jsonb := '[]'::jsonb; target_subjects jsonb := '{}'::jsonb; timeline_row record;
  lock_set jsonb := '[]'::jsonb; relation_target jsonb; rechecked_rows jsonb := '[]'::jsonb;
  model_rows jsonb;
  version_snapshot_query constant text := $snapshot$
    select coalesce(
      jsonb_agg(
        jsonb_build_object('model', $4, 'row', to_jsonb(v), 'version_table', $5)
        order by v.effective_start, v.tombstones_record, v.untombstones_record, v.id
      ),
      '[]'::jsonb
    )
    from %I v
    where v.app_id=$1 and v.customer_id=$2 and v.change_set_id=$3
      and v.stage='mainline'%s
  $snapshot$;
  conflict_start date; conflict_change_set_id bigint;
  idempotency_key_value text; existing record; fingerprint text; revert_id bigint; lifecycle integer; created_order bigint; affected bigint;
  interval_scope jsonb; interval_violation jsonb; request_actor text; caught_constraint text;
begin
  if request is null or jsonb_typeof(request) <> 'object' then return kernel_draft_contract_error('request', 'invalid_request', 'request must be a JSON object'); end if;
  app_id:=request->>'app_id'; customer_id:=request->>'customer_id'; idempotency_key_value:=request->>'idempotency_key';
  if app_id is null or btrim(app_id)='' then return kernel_draft_contract_error('app_id','required','app_id is required'); end if;
  if customer_id is null or btrim(customer_id)='' then return kernel_draft_contract_error('customer_id','required','customer_id is required'); end if;
  begin target_id:=(request->>'change_set_id')::bigint; exception when others then return kernel_draft_contract_error('change_set_id','invalid','change_set_id must be an integer'); end;
  perform kernel_draft_require_scope(app_id, customer_id);
  perform set_config('kernel.app_id', app_id, true); perform set_config('kernel.customer_id', customer_id, true);
  -- A context marked as agent never reverts, on any app.
  if kernel_request_marked_agent() then
    return kernel_installer_error('authorization_denied','Agent context cannot write canonical data','request','agent_canonical_write_forbidden','agents stage work-session changes; a human saves');
  end if;
  -- Only scopes that declare an authorization policy bind the actor here
  -- (binding every app's writers is follow-up ad.51.5).
  if coalesce((kernel_policy_active_snapshot(app_id, customer_id)->>'declared')::boolean, false) then
    begin
      request_actor := kernel_policy_request_actor(app_id, customer_id);
    exception when raise_exception then
      if sqlerrm like 'authorization_denied:%' then
        perform kernel_draft_fail('authorization_denied', 'A trusted actor binding is required');
      end if;
      raise;
    end;
    if nullif(request->>'actor_id', '') is distinct from request_actor
      or kernel_request_is_agent(app_id, customer_id, request_actor) then
      perform kernel_draft_fail('authorization_denied', 'Revert requires human authority');
    end if;
  else
    request_actor := nullif(request->>'actor_id', '');
    if request_actor is not null and (
      exists (
        select 1 from kernel_actor_membership m
        where m.principal_name = session_user::name
          and m.app_id = kernel_draft_api.app_id
          and m.customer_id = kernel_draft_api.customer_id
          and m.actor_id = request_actor
          and m.active
          and m.actor_kind = 'agent'
      )
      or exists (
        select 1 from kernel_actor_access a
        where a.principal_name = session_user::name
          and a.app_id = kernel_draft_api.app_id
          and a.customer_id = kernel_draft_api.customer_id
          and a.actor_id = request_actor
          and a.active
          and a.actor_kind = 'agent'
      )
    ) then
      perform kernel_draft_fail('authorization_denied', 'Revert requires human authority');
    end if;
  end if;

  if idempotency_key_value is not null then
    perform pg_advisory_xact_lock(hashtextextended(app_id || E'\x1f' || customer_id || E'\x1f' || idempotency_key_value, 0));
    select id, schema_revision_id, request_fingerprint into existing from change_set where change_set.app_id=kernel_draft_api.app_id and change_set.customer_id=kernel_draft_api.customer_id and idempotency_key=idempotency_key_value;
    if found then
      fingerprint:=kernel_draft_revert_fingerprint(request, existing.schema_revision_id);
      if existing.request_fingerprint is distinct from fingerprint then
        perform kernel_draft_fail('idempotency_conflict','Idempotency key was reused for a different request',jsonb_build_array(jsonb_build_object('path','idempotency_key','code','idempotency_conflict','message',format('Key `%s` was reused. To retry, replay the exact original request with the same key. If the prior outcome is uncertain, check the persisted outcome before submitting another operation. Use a new idempotency key only for a genuinely new operation.',idempotency_key_value))));
      end if;
      if not coalesce((kernel_policy_change_set_authorize(app_id, customer_id, target_id, 'revert')->>'allowed')::boolean, false) then
        perform kernel_draft_fail('authorization_denied', 'Revert is not authorized by the current policy');
      end if;
      return kernel_draft_ok(jsonb_build_object('id',existing.id,'schema_revision_id',existing.schema_revision_id));
    end if;
  end if;
  select schema_revision_id,status,source_kind,applied_order into revision_id,target_status,target_source,target_order from change_set
  where id=target_id and change_set.app_id=kernel_draft_api.app_id and change_set.customer_id=kernel_draft_api.customer_id for update;
  if not found then perform kernel_draft_fail('record_target_missing',format('change_set `%s` did not resolve',target_id)); end if;
  if target_status<>'mainline' then perform kernel_draft_fail('revert_conflict',format('change_set `%s` has status `%s`, not `mainline`',target_id,target_status)); end if;
  if target_source='revert' then perform kernel_draft_fail('revert_conflict',format('change_set `%s` is itself a revert',target_id)); end if;
  if target_order is null then perform kernel_draft_fail('schema_drift','Schema drift detected',jsonb_build_array(jsonb_build_object('path','object','code','schema_drift','message',format('change_set.applied_order: mainline change_set `%s` has no applied_order',target_id)))); end if;
  schema_json:=kernel_draft_active_schema(app_id,customer_id,revision_id);
  for model in select value from jsonb_array_elements(schema_json->'models') loop
    version_table:=kernel_draft_version_table(model); version_filter:=kernel_draft_model_filter(model,'v');
    execute format(version_snapshot_query,version_table,version_filter) into model_rows
      using app_id,customer_id,target_id,model,version_table;
    target_rows:=target_rows || model_rows;
    for row_data in select value->'row' from jsonb_array_elements(model_rows) loop
      target_subjects:=target_subjects || jsonb_build_object((model->>'id') || ':' || (row_data->>'record_id'), jsonb_build_object('model',model,'record_id',row_data->'record_id','version_table',version_table));
      lock_set:=lock_set || jsonb_build_array(jsonb_build_object('model_id',model->>'id','record_id',row_data->>'record_id'));
    end loop;
  end loop;
  if jsonb_array_length(target_rows)=0 then perform kernel_draft_fail('already_reverted',format('change_set `%s` has no mainline version rows to revert',target_id)); end if;
  select jsonb_object_agg(scoped.model_id, scoped.record_ids) into interval_scope
  from (
    select value->'model'->>'id' as model_id, jsonb_agg(distinct value->>'record_id') as record_ids
    from jsonb_each(target_subjects) subject(key, value) group by value->'model'->>'id'
  ) scoped;
  -- Cross-record constraint locks precede the canonical subject locks.
  interval_violation := coalesce(
    kernel_constraint_interval_isolation_error(app_id, customer_id, null, array(select jsonb_object_keys(interval_scope))),
    kernel_constraint_relation_path_isolation_error(app_id, customer_id, null, array(select jsonb_object_keys(interval_scope)))
  );
  if interval_violation is not null then perform kernel_draft_fail(interval_violation->>'code', interval_violation->>'message', interval_violation->'details'); end if;
  perform kernel_constraint_interval_lock(app_id, customer_id, null, array(select jsonb_object_keys(interval_scope)));
  perform kernel_constraint_relation_path_lock(app_id, customer_id, null, array(select jsonb_object_keys(interval_scope)));

  for item in select value from jsonb_each(target_subjects) order by key loop
    model:=item->'model'; version_table:=item->>'version_table'; version_filter:=kernel_draft_model_filter(model,'v');
    for row_data in execute format('select row_data from (select to_jsonb(v) row_data,v.effective_start,lead(v.effective_start) over(order by v.effective_start,case when v.tombstones_record then 2 when v.untombstones_record then 1 else 0 end,cs.applied_order,v.id) next_start from %I v join change_set cs on cs.id=v.change_set_id and cs.app_id=v.app_id and cs.customer_id=v.customer_id where v.record_id=$1 and v.app_id=$2 and v.customer_id=$3%s and v.stage=''mainline'' and v.change_set_id<>$4 and cs.status=''mainline'' and cs.applied_order is not null) timeline where next_start is null or next_start<>effective_start order by effective_start',version_table,version_filter) using (item->>'record_id')::uuid,app_id,customer_id,target_id loop
      for relation_target in select value from jsonb_array_elements(kernel_draft_relation_targets(schema_json,model,row_data)) loop
        lock_set:=lock_set || jsonb_build_array(relation_target);
      end loop;
    end loop;
  end loop;
  for item in select value from (select distinct value from jsonb_array_elements(lock_set)) locks order by value->>'model_id',value->>'record_id' loop
    select value into lock_model from jsonb_array_elements(schema_json->'models') candidate(value)
    where value->>'id'=item->>'model_id';
    if lock_model is null then perform kernel_draft_fail('schema_drift','Schema drift detected'); end if;
    record_table:=kernel_draft_record_table(lock_model); record_filter:=kernel_draft_model_filter(lock_model,'');
    execute format('select 1 from %I where id=$1 and app_id=$2 and customer_id=$3%s for update',record_table,record_filter) using (item->>'record_id')::uuid,app_id,customer_id;
  end loop;
  for model in select value from jsonb_array_elements(schema_json->'models') loop
    version_table:=kernel_draft_version_table(model); version_filter:=kernel_draft_model_filter(model,'v');
    execute format(version_snapshot_query,version_table,version_filter) into model_rows
      using app_id,customer_id,target_id,model,version_table;
    rechecked_rows:=rechecked_rows || model_rows;
  end loop;
  if rechecked_rows<>target_rows then
    perform kernel_draft_fail('database_error','Database operation failed');
  end if;
  if not coalesce((kernel_policy_change_set_authorize(app_id, customer_id, target_id, 'revert')->>'allowed')::boolean, false) then
    perform kernel_draft_fail('authorization_denied', 'Revert is not authorized by the current policy');
  end if;
  for item in select value from jsonb_array_elements(target_rows) loop
    model:=item->'model'; row_data:=item->'row'; version_table:=item->>'version_table'; version_filter:=kernel_draft_model_filter(model,'v'); lifecycle:=case when (row_data->>'tombstones_record')::boolean then 2 when (row_data->>'untombstones_record')::boolean then 1 else 0 end;
    conflict_start := null; conflict_change_set_id := null;
    execute format('select v.effective_start,v.change_set_id from %I v join change_set cs on cs.id=v.change_set_id and cs.app_id=v.app_id and cs.customer_id=v.customer_id and cs.status=''mainline'' and cs.applied_order is not null where v.record_id=$1 and v.app_id=$2 and v.customer_id=$3%s and v.stage=''mainline'' and v.change_set_id<>$4 and (v.effective_start>$5 or (v.effective_start=$5 and (case when v.tombstones_record then 2 when v.untombstones_record then 1 else 0 end>$6 or (case when v.tombstones_record then 2 when v.untombstones_record then 1 else 0 end=$6 and cs.applied_order>$7)))) order by v.effective_start, v.tombstones_record desc, v.untombstones_record desc, cs.applied_order, v.id limit 1',version_table,version_filter)
      into conflict_start, conflict_change_set_id using (row_data->>'record_id')::uuid,app_id,customer_id,target_id,(row_data->>'effective_start')::date,lifecycle,target_order;
    if conflict_change_set_id is not null then perform kernel_draft_fail('revert_conflict',format('record `%s` has a later mainline version at %s from change_set `%s`',row_data->>'record_id',conflict_start,conflict_change_set_id)); end if;
  end loop;

  fingerprint:=kernel_draft_revert_fingerprint(request,revision_id); created_order:=nextval('change_set_lifecycle_order_seq');
  insert into change_set(app_id,customer_id,schema_revision_id,created_with_mode,status,actor_id,source_kind,source_ref,idempotency_key,request_fingerprint,change_type_id,notes,created_order,applied_order,applied_at)
  values(app_id,customer_id,revision_id,'mainline','mainline',request->>'actor_id','revert',target_id::text,idempotency_key_value,fingerprint,null,request->>'notes',created_order,created_order,now()) returning id into revert_id;
  perform pg_notify('kernel_canonical', app_id || ':' || customer_id);
  for item in select value from jsonb_array_elements(target_rows) loop
    model:=item->'model'; row_data:=item->'row'; version_table:=item->>'version_table';
    execute format('update %I set stage=''reverted'',applied_at=null where id=$1 and app_id=$2 and customer_id=$3 and stage=''mainline''%s',version_table,kernel_draft_model_filter(model,'')) using (row_data->>'id')::uuid,app_id,customer_id;
    get diagnostics affected = row_count;
    if affected<>1 then perform kernel_draft_fail('schema_drift','Schema drift detected',jsonb_build_array(jsonb_build_object('path','object','code','schema_drift','message',format('%s: revert target version `%s` was not a live mainline row',version_table,row_data->>'id')))); end if;
    if model->>'kind'='lookup' then
      update lookup_alias_projection projection set is_current=false
      where projection.app_id=kernel_draft_api.app_id and projection.customer_id=kernel_draft_api.customer_id
        and projection.model_id=model->>'id' and projection.version_id=(row_data->>'id')::uuid;
    end if;
  end loop;
  for item in select value from jsonb_each(target_subjects) order by key loop
    model:=item->'model'; version_table:=item->>'version_table'; version_filter:=kernel_draft_model_filter(model,'v');
    for timeline_row in execute format('select v.id,to_jsonb(v) row_data,v.effective_start,lead(v.effective_start) over(order by v.effective_start,case when v.tombstones_record then 2 when v.untombstones_record then 1 else 0 end,cs.applied_order,v.id) next_start from %I v join change_set cs on cs.id=v.change_set_id and cs.app_id=v.app_id and cs.customer_id=v.customer_id where v.record_id=$1 and v.app_id=$2 and v.customer_id=$3%s and v.stage=''mainline'' and cs.status=''mainline'' and cs.applied_order is not null order by v.effective_start,case when v.tombstones_record then 2 when v.untombstones_record then 1 else 0 end,cs.applied_order,v.id',version_table,version_filter) using (item->>'record_id')::uuid,app_id,customer_id loop
      row_data:=timeline_row.row_data;
      execute format('update %I set effective_end=$2 where id=$1 and app_id=$3 and customer_id=$4 and stage=''mainline''%s',version_table,kernel_draft_model_filter(model,''))
        using timeline_row.id,case when timeline_row.next_start is null then null when timeline_row.next_start=timeline_row.effective_start then timeline_row.effective_start else timeline_row.next_start-1 end,app_id,customer_id;
    end loop;
    for row_data in execute format('select row_data from (select to_jsonb(v) row_data, v.effective_start, lead(v.effective_start) over(order by v.effective_start,case when v.tombstones_record then 2 when v.untombstones_record then 1 else 0 end,cs.applied_order,v.id) next_start from %I v join change_set cs on cs.id=v.change_set_id and cs.app_id=v.app_id and cs.customer_id=v.customer_id where v.record_id=$1 and v.app_id=$2 and v.customer_id=$3%s and v.stage=''mainline'' and cs.status=''mainline'' and cs.applied_order is not null) timeline where next_start is null or next_start<>effective_start order by effective_start',version_table,version_filter) using (item->>'record_id')::uuid,app_id,customer_id loop
      perform kernel_draft_validate_relations(schema_json,model,row_data,app_id,customer_id,(row_data->>'effective_start')::date,null);
    end loop;
    execute format('select to_jsonb(v) from %I v join change_set cs on cs.id=v.change_set_id and cs.app_id=v.app_id and cs.customer_id=v.customer_id where v.record_id=$1 and v.app_id=$2 and v.customer_id=$3%s and v.stage=''mainline'' and cs.status=''mainline'' and cs.applied_order is not null order by v.effective_start desc,case when v.tombstones_record then 2 when v.untombstones_record then 1 else 0 end desc,cs.applied_order desc,v.id desc limit 1',version_table,version_filter) into row_data using (item->>'record_id')::uuid,app_id,customer_id;
    if row_data is not null and not (row_data->>'tombstones_record')::boolean then
      perform kernel_draft_validate_unique(model,row_data,version_table,app_id,customer_id,(item->>'record_id')::uuid);
    end if;
    if model->>'kind'='lookup' and row_data is not null then
      update lookup_alias_projection projection set is_current=false
      where projection.app_id=kernel_draft_api.app_id and projection.customer_id=kernel_draft_api.customer_id
        and projection.model_id=model->>'id' and projection.record_id=(item->>'record_id')::uuid and projection.is_current;
      perform kernel_apply_project_lookup_version(
        (row_data->>'id')::uuid,app_id,customer_id,model->>'id',(item->>'record_id')::uuid,
        schema_json,model,coalesce(row_data->'values','{}'::jsonb),coalesce(row_data->'many_relations','{}'::jsonb),
        not (row_data->>'tombstones_record')::boolean and coalesce(row_data->>'availability','active')='active'
      );
    end if;
  end loop;
  interval_violation := coalesce(
    kernel_constraint_interval_violation(app_id, customer_id, null, interval_scope),
    kernel_constraint_relation_path_violation(app_id, customer_id, null, interval_scope)
  );
  if interval_violation is not null then perform kernel_draft_fail(interval_violation->>'code', interval_violation->>'message', interval_violation->'details'); end if;
  return kernel_draft_ok(jsonb_build_object('id',revert_id,'schema_revision_id',revision_id));
exception when unique_violation then
  get stacked diagnostics caught_constraint = constraint_name;
  perform set_config('kernel.app_id', app_id, true);
  perform set_config('kernel.customer_id', customer_id, true);
  return kernel_draft_unique_error(model,row_data,caught_constraint);
when others then
  if sqlstate='AR001' then return sqlerrm::jsonb; end if;
  return kernel_draft_error('database_error','Database operation failed');
end
$kernel$;
"#;
