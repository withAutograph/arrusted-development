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
  role_name text;
  selected_roles text[];
  declared_roles jsonb;
begin
  if (tg_table_schema <> 'public' and tg_table_schema not like 'auth\_%' escape '\')
    or tg_table_name <> 'member'
    or tg_nargs not in (3, 4) then
    raise exception 'Invalid membership trigger binding';
  end if;
  if tg_op <> 'DELETE' and new."organizationId" is distinct from tg_argv[2]
    and to_jsonb(new)->>'arrusted_roles' is not null then
    raise exception 'Cannot assign data roles outside the configured organization';
  end if;
  role_name := case when tg_nargs = 4 then tg_argv[3] else 'member' end;
  for actor in select distinct value from unnest(array[
    case when tg_op <> 'INSERT' and old."organizationId" = tg_argv[2] then old."userId" end,
    case when tg_op <> 'DELETE' and new."organizationId" = tg_argv[2] then new."userId" end
  ]) value where value is not null loop
    -- Each actor has at most one membership here. An update may move the
    -- membership, so revoke the old actor as well as projecting the new one.
    selected_roles := '{}';
    if tg_op <> 'DELETE' and new."organizationId" = tg_argv[2] and new."userId" = actor then
      if to_jsonb(new)->>'arrusted_roles' is null then
        selected_roles := array[role_name];
      else
        selected_roles := array(select jsonb_array_elements_text(to_jsonb(new)->'arrusted_roles'));
        declared_roles := public.kernel_policy_active_snapshot(tg_argv[1], tg_argv[2])#>'{policy,roles}';
        if cardinality(selected_roles) = 0 or exists (
          select from unnest(selected_roles) requested(id)
          where not exists (
            select from jsonb_array_elements(declared_roles) declared
            where declared->>'id' = requested.id
          )
        ) then
          raise exception 'Choose data roles declared in the active application schema. Member % has roles %. Before retiring a role, declare both roles and reassign members with people set-role.', actor, selected_roles;
        end if;
      end if;
    end if;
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
      where public.kernel_actor_membership.fence_generation = 0;
    -- Existing kernel guards still refuse changing any fenced membership.
  end loop;
  return null;
end
$membership$;
revoke all on function public.arrusted_sync_member() from public;
