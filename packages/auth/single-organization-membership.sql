-- Same-database projection of Better Auth membership into the kernel's actor
-- classification. Auth is the authority; there is no grant endpoint or fence.
do $$ begin
  if to_regclass('public.member') is not null then
    create unique index if not exists arrusted_member_identity
      on public.member ("organizationId", "userId");
  end if;
end $$;

-- Keep this Auth-owned function outside kernel_*. The kernel installer
-- manages ownership and execution permissions for its own functions.
create or replace function public.arrusted_sync_member()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public
as $membership$
declare
  actor text;
  assigned_actor text;
  explicit_roles jsonb;
  assigned_roles text[];
  selected_roles text[];
  declared_roles jsonb;
  previous_app text;
  previous_customer text;
begin
  if (tg_table_schema <> 'public' and tg_table_schema not like 'auth\_%' escape '\')
    or tg_table_name <> 'member'
    or tg_nargs not in (3, 4) then
    raise exception 'Invalid membership trigger binding';
  end if;
  if tg_op <> 'DELETE' then
    -- Other installations sharing this function may not have the column yet.
    explicit_roles := nullif(to_jsonb(new)->'arrusted_roles', 'null'::jsonb);
    if new."organizationId" = tg_argv[2] then
      assigned_actor := new."userId";
    elsif explicit_roles is not null then
      raise exception 'Cannot assign data roles outside the configured organization';
    end if;
  end if;
  if explicit_roles is null then
    assigned_roles := array[case when tg_nargs = 4 then tg_argv[3] else 'member' end];
  else
    assigned_roles := array(select jsonb_array_elements_text(explicit_roles));
    -- Use the bound tenant solely to validate the selected role IDs. An
    -- exception rolls these local settings back with the member statement.
    previous_app := current_setting('kernel.app_id', true);
    previous_customer := current_setting('kernel.customer_id', true);
    perform set_config('kernel.app_id', tg_argv[1], true);
    perform set_config('kernel.customer_id', tg_argv[2], true);
    declared_roles := public.kernel_policy_active_snapshot(tg_argv[1], tg_argv[2])#>'{policy,roles}';
    perform set_config('kernel.app_id', coalesce(previous_app, ''), true);
    perform set_config('kernel.customer_id', coalesce(previous_customer, ''), true);
    if cardinality(assigned_roles) = 0 or exists (
      select from unnest(assigned_roles) requested(id)
      where not exists (
        select from jsonb_array_elements(declared_roles) declared
        where declared->>'id' = requested.id
      )
    ) then
      raise exception 'Choose data roles declared in the active application schema. Member % has roles %. Before retiring a role, declare both roles and reassign members with people set-role.', assigned_actor, assigned_roles;
    end if;
  end if;
  -- A moved membership revokes the previous actor and projects the new one.
  for actor in select distinct value from unnest(array[
    case when tg_op <> 'INSERT' and old."organizationId" = tg_argv[2] then old."userId" end,
    assigned_actor
  ]) value where value is not null loop
    selected_roles := case when actor = assigned_actor then assigned_roles else '{}'::text[] end;
    update public.kernel_actor_membership k set active = false, bound_at = now()
      where k.principal_name = tg_argv[0]::name and k.app_id = tg_argv[1] and k.customer_id = tg_argv[2]
        and k.actor_id = actor and k.actor_kind = 'human' and k.fence_generation = 0
        and k.active and k.role <> all(selected_roles);
    insert into public.kernel_actor_membership
      (principal_name, app_id, customer_id, actor_id, role, actor_kind, active, fence_generation)
    select distinct tg_argv[0]::name, tg_argv[1], tg_argv[2], actor, requested, 'human', true, 0
      from unnest(selected_roles) requested
    on conflict (principal_name, app_id, customer_id, actor_id, role) do update
      set active = excluded.active, actor_kind = excluded.actor_kind, bound_at = now()
      where public.kernel_actor_membership.fence_generation = 0
        and public.kernel_actor_membership.actor_kind = 'human';
  end loop;
  -- Check after the upsert, which may have waited for another owner to commit.
  if explicit_roles is not null and exists (
    select from public.kernel_actor_membership k
    where k.principal_name = tg_argv[0]::name and k.app_id = tg_argv[1] and k.customer_id = tg_argv[2]
      and k.actor_id = assigned_actor and (k.actor_kind <> 'human' or k.fence_generation > 0)
      and (k.active or k.role = any(assigned_roles))
  ) then
    raise exception 'Member % has conflicting externally managed roles. Reconcile them before replacing data roles.', assigned_actor;
  end if;
  return null;
end
$membership$;
revoke all on function public.arrusted_sync_member() from public;
