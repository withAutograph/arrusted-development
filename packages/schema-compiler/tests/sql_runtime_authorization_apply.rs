mod support;
use std::env;

use postgres::{Config, NoTls};
use schema_compiler::{
    compile_manifest_json, compile_sql_artifact_manifest, render_sql_artifact_bundle,
};
use serde_json::{json, Value};
use std::str::FromStr;
use support::connect_postgres;
use uuid::Uuid;

const APP_ID: &str = "policy_apply_fixture";
const CUSTOMER_ID: &str = "tenant_a";
const VERSION: &str = "policy-apply-v1";
const HISTORICAL_HC_RELEASE_BUNDLE: &str =
    include_str!("fixtures/historical-sql/2026-09-26.runtime-observability-v52.sql");

struct AuthorizationFixtureCleanup {
    database_url: String,
    schema: String,
    principal: String,
    extra_roles: Vec<String>,
    complete: bool,
}

impl AuthorizationFixtureCleanup {
    fn new(database_url: &str, schema: &str, principal: &str) -> Self {
        Self {
            database_url: database_url.to_owned(),
            schema: schema.to_owned(),
            principal: principal.to_owned(),
            extra_roles: Vec::new(),
            complete: false,
        }
    }

    fn track_role(&mut self, role: &str) {
        self.extra_roles.push(role.to_owned());
    }

    fn finish(&mut self) -> Result<(), String> {
        if self.complete {
            return Ok(());
        }
        let mut cleanup = connect_postgres(&self.database_url)
            .map_err(|error| format!("connect cleanup PostgreSQL: {error}"))?;
        let extra_role_drops = self
            .extra_roles
            .iter()
            .map(|role| {
                format!(
                    "do $drop_role$ begin \
                       if exists (select 1 from pg_roles where rolname = '{role}') then \
                         execute format('drop owned by %I cascade', '{role}'); \
                         execute format('drop role %I', '{role}'); \
                       end if; \
                     end; $drop_role$;"
                )
            })
            .collect::<Vec<_>>()
            .join("\n                ");
        cleanup
            .batch_execute(&format!(
                r#"
                rollback;
                reset role;
                reset session authorization;
                set search_path to public;
                drop schema if exists "{}" cascade;
                drop role if exists "{}";
                {extra_role_drops}
                "#,
                self.schema, self.principal,
            ))
            .map_err(|error| format!("remove isolated authorization fixture: {error}"))?;
        self.complete = true;
        Ok(())
    }
}

impl Drop for AuthorizationFixtureCleanup {
    fn drop(&mut self) {
        if let Err(error) = self.finish() {
            eprintln!("authorization fixture cleanup after panic: {error}");
        }
    }
}

#[test]
fn historical_release_replay_cannot_bypass_actor_membership_fence() {
    let Some(database_url) = test_database_url() else {
        return;
    };
    let compiled = compile_manifest_json(&policy_manifest().to_string())
        .expect("compile test-owned policy manifest");
    let manifest = compile_sql_artifact_manifest(&compiled).expect("compile policy SQL bundle");
    let current_bundle = render_sql_artifact_bundle(&manifest);
    let mut client = connect_postgres(&database_url).expect("connect PostgreSQL");
    let schema = format!("kernel_fence_replay_{}", Uuid::new_v4().simple());
    let principal = format!("fence_replay_runtime_{}", Uuid::new_v4().simple());
    client
        .batch_execute(&format!(
            "create schema \"{schema}\"; set search_path to \"{schema}\""
        ))
        .expect("create isolated fence replay schema");
    let mut cleanup = AuthorizationFixtureCleanup::new(&database_url, &schema, &principal);

    let result = (|| -> Result<(), String> {
        client
            .batch_execute(HISTORICAL_HC_RELEASE_BUNDLE)
            .map_err(|error| format!("install historical HC release bundle baseline: {error}"))?;
        client
            .batch_execute(&current_bundle)
            .map_err(|error| format!("install current policy fixture bundle: {error}"))?;
        let fence_guard_installed: bool = client
            .query_one(
                "select exists (select 1 from pg_trigger where tgrelid='kernel_actor_membership'::regclass and tgname='kernel_actor_membership_fence_guard' and not tgisinternal)",
                &[],
            )
            .map_err(|error| format!("check membership fence trigger: {error}"))?
            .get(0);
        assert!(
            fence_guard_installed,
            "current policy fixture bundle installs the row fence guard"
        );
        let runtime_role = scalar(
            &mut client,
            "select kernel_installer_capability_role('runtime')",
        )?;
        client
            .batch_execute(&format!(
                "create role \"{principal}\" nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls; grant \"{runtime_role}\" to \"{principal}\""
            ))
            .map_err(|error| format!("create protected runtime principal: {error}"))?;

        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":"hc","customer_id":"hc","actor_id":"actor-a","actor_kind":"human","role":"reviewer","active":true,"fence_generation":1}),
        )?);
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":"hc","customer_id":"hc","actor_id":"actor-a","actor_kind":"human","role":"reviewer","active":false,"fence_generation":2}),
        )?);

        client
            .batch_execute(HISTORICAL_HC_RELEASE_BUNDLE)
            .map_err(|error| format!("replay historical HC release bundle: {error}"))?;
        let delayed_legacy_grant = call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":"hc","customer_id":"hc","actor_id":"actor-a","role":"reviewer","active":true}),
        )
        .expect_err("historical function must not reopen a fenced membership");
        assert!(
            delayed_legacy_grant
                .contains("changing fenced actor membership requires a higher generation"),
            "unexpected historical replay rejection: {delayed_legacy_grant}"
        );
        let after_replay = client
            .query_one(
                "select active, fence_generation from kernel_actor_membership where principal_name=$1 and app_id='hc' and customer_id='hc' and actor_id='actor-a' and role='reviewer'",
                &[&principal],
            )
            .map_err(|error| format!("read fenced membership after historical replay: {error}"))?;
        assert!(!after_replay.get::<_, bool>("active"));
        assert_eq!(after_replay.get::<_, i64>("fence_generation"), 2);

        client.batch_execute(&current_bundle).map_err(|error| {
            format!("restore current policy fixture bundle after replay: {error}")
        })?;
        // Verify upgrading from the historical v52 bundle drops all retired 0.2.x RPCs and tables.
        let leftover_retired_procs: Vec<String> = client
            .query(
                "select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' \
                 from pg_proc p join pg_namespace n on n.oid = p.pronamespace \
                 where n.nspname = current_schema() \
                   and (p.proname like 'kernel_http_%' \
                     or p.proname like 'kernel_admit_http_%' \
                     or p.proname like 'kernel_finish_http_%' \
                     or p.proname like 'kernel_prune_expired_http_%' \
                     or p.proname like '%visible_query%' \
                     or p.proname like '%visible_sql%' \
                     or p.proname like '%lookup_migration%' \
                     or p.proname like '%lookup_storage_authority%' \
                     or p.proname = 'kernel_lookup_has_typed_history') \
                 order by 1",
                &[],
            )
            .map_err(|error| format!("query retired pg_proc entries: {error}"))?
            .into_iter()
            .map(|row| row.get(0))
            .collect();
        assert!(
            leftover_retired_procs.is_empty(),
            "retired functions remained after upgrade: {leftover_retired_procs:?}"
        );
        let leftover_retired_tables: Vec<String> = client
            .query(
                "select tablename from pg_tables \
                 where schemaname = current_schema() \
                   and tablename in (\
                     'kernel_http_operation_receipt', \
                     'kernel_http_request_consumption', \
                     'kernel_http_operation_admission', \
                     'kernel_http_request_admission', \
                     'lookup_migration_phase', \
                     'lookup_migration_revision', \
                     'lookup_storage_authority'\
                   ) \
                 order by 1",
                &[],
            )
            .map_err(|error| format!("query retired pg_tables entries: {error}"))?
            .into_iter()
            .map(|row| row.get(0))
            .collect();
        assert!(
            leftover_retired_tables.is_empty(),
            "retired tables remained after upgrade: {leftover_retired_tables:?}"
        );
        // Verify the fail-closed upgrade guard refuses non-generic lookup_storage_authority rows
        // even under a NOSUPERUSER NOBYPASSRLS owner with FORCE ROW LEVEL SECURITY + deny-all.
        let upgrade_owner = format!("upgrade_owner_{}", Uuid::new_v4().simple());
        cleanup.track_role(&upgrade_owner);
        let guard_check = (|| -> Result<(), String> {
            client
                .batch_execute(&format!(
                    "create role \"{upgrade_owner}\" login nosuperuser nobypassrls nocreatedb createrole; \
                     create table lookup_storage_authority (\
                       app_id text not null, customer_id text not null, model_id text not null, \
                       authority text not null\
                     ); \
                     insert into lookup_storage_authority(app_id, customer_id, model_id, authority) \
                     values ('hc', 'hc', 'department', 'typed'); \
                     alter table lookup_storage_authority enable row level security; \
                     alter table lookup_storage_authority force row level security; \
                     create policy deny_all on lookup_storage_authority using (false); \
                     do $own$ \
                     declare r record; \
                     begin \
                       execute format('alter schema %I owner to %I', '{schema}', '{upgrade_owner}'); \
                       for r in select tablename from pg_tables where schemaname = '{schema}' loop \
                         execute format('alter table %I.%I owner to %I', '{schema}', r.tablename, '{upgrade_owner}'); \
                       end loop; \
                       for r in select sequencename from pg_sequences where schemaname = '{schema}' loop \
                         execute format('alter sequence %I.%I owner to %I', '{schema}', r.sequencename, '{upgrade_owner}'); \
                       end loop; \
                       for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = '{schema}' loop \
                         execute format('alter function %s owner to %I', r.sig, '{upgrade_owner}'); \
                       end loop; \
                       for r in select unnest(array['runtime','schema_admin','execution_owner','query','seed','migration']) as cap loop \
                         if exists (select 1 from pg_roles where rolname = kernel_installer_capability_role(r.cap)) then \
                           execute format('grant %I to %I with admin option', kernel_installer_capability_role(r.cap), '{upgrade_owner}'); \
                         end if; \
                       end loop; \
                     end; \
                     $own$;"
                ))
                .map_err(|error| format!("seed typed lookup_storage_authority fixture: {error}"))?;
            client
                .batch_execute(&format!("set session authorization \"{upgrade_owner}\";"))
                .map_err(|error| format!("assume non-BYPASSRLS upgrade owner: {error}"))?;
            let hidden_count: i64 = client
                .query_one("select count(*) from lookup_storage_authority", &[])
                .map_err(|error| format!("verify RLS hides typed authority row: {error}"))?
                .get(0);
            assert_eq!(
                hidden_count, 0,
                "FORCE RLS deny-all must hide lookup_storage_authority rows from non-BYPASSRLS owner before upgrade"
            );
            let typed_upgrade_err = client
                .batch_execute("begin; select kernel_install_runtime_privileges(); commit;")
                .expect_err(
                    "upgrade must fail closed when lookup_storage_authority contains typed rows",
                );
            let typed_upgrade_error = typed_upgrade_err
                .as_db_error()
                .map(|db| db.message().to_string())
                .unwrap_or_else(|| typed_upgrade_err.to_string());
            assert!(
                typed_upgrade_error.contains("lookup_storage_authority contains non-generic rows"),
                "unexpected typed upgrade error: {typed_upgrade_error}"
            );
            let _ = client.batch_execute("rollback");
            let rls_still_forced: bool = client
                .query_one(
                    "select relrowsecurity and relforcerowsecurity \
                     from pg_class \
                     where relnamespace = current_schema()::regnamespace \
                       and relname = 'lookup_storage_authority'",
                    &[],
                )
                .map_err(|error| format!("check lookup_storage_authority RLS rollback: {error}"))?
                .get(0);
            assert!(
                rls_still_forced,
                "failed upgrade must roll back temporary RLS relaxation on lookup_storage_authority"
            );

            // Verify a migrated DB with generic authority succeeds on initial 0.3 upgrade
            // and on repeat idempotent 0.3 installation after lookup_storage_authority is dropped.
            client
                .batch_execute("reset session authorization;")
                .map_err(|error| {
                    format!("reset session auth for generic repeat fixture: {error}")
                })?;
            client
                .batch_execute(
                    "update lookup_storage_authority set authority = 'generic' where model_id = 'department';",
                )
                .map_err(|error| format!("seed generic migrated lookup fixture: {error}"))?;
            client
                .batch_execute(&format!("set session authorization \"{upgrade_owner}\";"))
                .map_err(|error| format!("assume upgrade owner for repeat install: {error}"))?;
            client
                .batch_execute("begin; select kernel_install_runtime_privileges(); commit;")
                .map_err(|error| {
                    format!("first 0.3 install with generic authority failed: {error}")
                })?;
            client
                .batch_execute("begin; select kernel_install_runtime_privileges(); commit;")
                .map_err(|error| format!("repeat 0.3 install after retirement failed: {error}"))?;

            // Verify restrictive function drops abort rather than CASCADE-deleting a
            // consumer-owned view that depends on a retired function.
            client
                .batch_execute("reset session authorization;")
                .map_err(|error| {
                    format!("reset session auth for dependent view fixture: {error}")
                })?;
            client
                .batch_execute(&format!(
                    "create function kernel_query_visible_sql(jsonb) returns jsonb language sql immutable as $fn$ select $1 $fn$; \
                     alter function kernel_query_visible_sql(jsonb) owner to \"{upgrade_owner}\"; \
                     create view consumer_dependent_view as select kernel_query_visible_sql('{{}}'::jsonb) as payload; \
                     alter view consumer_dependent_view owner to \"{upgrade_owner}\";"
                ))
                .map_err(|error| format!("seed consumer dependent view fixture: {error}"))?;
            client
                .batch_execute(&format!("set session authorization \"{upgrade_owner}\";"))
                .map_err(|error| {
                    format!("assume upgrade owner for dependent view check: {error}")
                })?;
            let dep_err = client
                .batch_execute("begin; select kernel_install_runtime_privileges(); commit;")
                .expect_err("restrictive drop must abort when a consumer view depends on a retired function");
            let dep_msg = dep_err
                .as_db_error()
                .map(|db| db.message().to_string())
                .unwrap_or_else(|| dep_err.to_string());
            assert!(
                dep_msg.contains("cannot drop function") || dep_msg.contains("depends on"),
                "unexpected dependent-view drop error: {dep_msg}"
            );
            let _ = client.batch_execute("rollback");
            let view_preserved: bool = client
                .query_one(
                    "select to_regclass(format('%I.consumer_dependent_view', current_schema())) is not null",
                    &[],
                )
                .map_err(|error| format!("verify consumer view preserved: {error}"))?
                .get(0);
            assert!(
                view_preserved,
                "consumer-owned dependent view must be preserved when upgrade aborts"
            );

            // Also verify a consumer-created trigger with a colliding trigger/table name
            // (`lookup_migration_write_block` on `consumer_audit_record`) referencing a retired
            // trigger function is NOT dropped and aborts the upgrade instead.
            client
                .batch_execute("reset session authorization;")
                .map_err(|error| {
                    format!("reset session auth for consumer trigger fixture: {error}")
                })?;
            client
                .batch_execute(&format!(
                    "drop view consumer_dependent_view; \
                     drop function kernel_query_visible_sql(jsonb); \
                     create table consumer_audit_record (id int); \
                     alter table consumer_audit_record owner to \"{upgrade_owner}\"; \
                     create function kernel_lookup_migration_block_legacy_write() returns trigger language plpgsql as $fn$ begin return new; end; $fn$; \
                     alter function kernel_lookup_migration_block_legacy_write() owner to \"{upgrade_owner}\"; \
                     create trigger lookup_migration_write_block before insert on consumer_audit_record for each row execute function kernel_lookup_migration_block_legacy_write();"
                ))
                .map_err(|error| format!("seed consumer dependent trigger fixture: {error}"))?;
            client
                .batch_execute(&format!("set session authorization \"{upgrade_owner}\";"))
                .map_err(|error| {
                    format!("assume upgrade owner for consumer trigger check: {error}")
                })?;
            let trig_err = client
                .batch_execute("begin; select kernel_install_runtime_privileges(); commit;")
                .expect_err("restrictive drop must abort when a consumer trigger depends on a retired trigger function");
            let trig_msg = trig_err
                .as_db_error()
                .map(|db| db.message().to_string())
                .unwrap_or_else(|| trig_err.to_string());
            assert!(
                trig_msg.contains("cannot drop function") || trig_msg.contains("depends on"),
                "unexpected consumer-trigger drop error: {trig_msg}"
            );
            let _ = client.batch_execute("rollback");
            let trigger_preserved: bool = client
                .query_one(
                    "select exists(\
                       select 1 from pg_trigger t \
                       join pg_class c on c.oid = t.tgrelid \
                       where c.relnamespace = current_schema()::regnamespace \
                         and c.relname = 'consumer_audit_record' \
                         and t.tgname = 'lookup_migration_write_block'\
                     )",
                    &[],
                )
                .map_err(|error| format!("verify consumer trigger preserved: {error}"))?
                .get(0);
            assert!(
                trigger_preserved,
                "consumer-owned trigger must be preserved when upgrade aborts"
            );
            Ok(())
        })();
        let _ = client.batch_execute("rollback");
        let _ = client.batch_execute("reset session authorization");
        let _ = client.batch_execute(&format!(
            "drop table if exists consumer_audit_record; \
             drop function if exists kernel_lookup_migration_block_legacy_write(); \
             drop view if exists consumer_dependent_view; \
             drop function if exists kernel_query_visible_sql(jsonb); \
             drop table if exists lookup_storage_authority; \
             do $own$ \
             declare r record; \
             begin \
               for r in select tablename from pg_tables where schemaname = '{schema}' loop \
                 execute format('alter table %I.%I owner to %I', '{schema}', r.tablename, current_user); \
               end loop; \
               for r in select sequencename from pg_sequences where schemaname = '{schema}' loop \
                 execute format('alter sequence %I.%I owner to %I', '{schema}', r.sequencename, current_user); \
               end loop; \
               for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = '{schema}' loop \
                 execute format('alter function %s owner to %I', r.sig, current_user); \
               end loop; \
               execute format('alter schema %I owner to %I', '{schema}', current_user); \
             end; \
             $own$; \
             drop role if exists \"{upgrade_owner}\";"
        ));
        guard_check?;
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":"hc","customer_id":"hc","actor_id":"actor-a","actor_kind":"human","role":"reviewer","active":false,"fence_generation":2}),
        )?);
        Ok(())
    })();

    match result {
        Ok(()) => cleanup
            .finish()
            .expect("remove isolated fence replay fixture"),
        Err(error) => {
            if let Err(cleanup_error) = cleanup.finish() {
                eprintln!("fence replay fixture cleanup after test failure: {cleanup_error}");
            }
            panic!("historical release replay fence behavior: {error}");
        }
    }
}

#[test]
fn policy_enabled_apply_uses_current_membership_and_checks_old_and_new_owner_images() {
    let Some(database_url) = test_database_url() else {
        return;
    };
    let compiled =
        compile_manifest_json(&policy_manifest().to_string()).expect("compile policy manifest");
    let manifest = compile_sql_artifact_manifest(&compiled).expect("compile SQL policy bundle");
    let mut client = connect_postgres(&database_url).expect("connect PostgreSQL");
    let schema = format!("kernel_policy_apply_{}", Uuid::new_v4().simple());
    let principal = format!("policy_apply_runtime_{}", Uuid::new_v4().simple());
    let password = format!("policy-apply-runtime-test-{}", Uuid::new_v4().simple());
    client
        .batch_execute(&format!(
            "create schema \"{schema}\"; set search_path to \"{schema}\""
        ))
        .expect("create isolated policy schema");

    let mut cleanup = AuthorizationFixtureCleanup::new(&database_url, &schema, &principal);

    let result = (|| -> Result<(), String> {
        // Start with the pre-fence table shape: compiling/installing the current trusted catalog
        // must upgrade existing rows with generation zero before the current function is used.
        client
            .batch_execute(
                "create table kernel_actor_membership (principal_name name not null, app_id text not null, customer_id text not null, actor_id text not null, role text not null, active boolean not null default true, bound_at timestamptz not null default now(), primary key (principal_name,app_id,customer_id,actor_id,role)); insert into kernel_actor_membership (principal_name,app_id,customer_id,actor_id,role,active) values ('legacy_member','legacy-app','legacy-tenant','legacy-actor','legacy-role',false)",
            )
            .map_err(|error| format!("create pre-fence membership table: {error}"))?;
        client
            .batch_execute(&render_sql_artifact_bundle(&manifest))
            .map_err(|error| format!("install policy bundle: {error}"))?;
        let legacy_membership = client
            .query_one(
                "select active, fence_generation from kernel_actor_membership where principal_name='legacy_member'",
                &[],
            )
            .map_err(|error| format!("read upgraded legacy membership: {error}"))?;
        assert!(!legacy_membership.get::<_, bool>("active"));
        assert_eq!(legacy_membership.get::<_, i64>("fence_generation"), 0);
        let installer_runtime_role = scalar(
            &mut client,
            "select kernel_installer_capability_role('runtime')",
        )?;
        client
            .batch_execute(&format!(
                "grant \"{}\" to session_user",
                installer_runtime_role
            ))
            .map_err(|error| format!("grant runtime capability to installer: {error}"))?;

        let schema_json = serde_json::to_value(&compiled.schema).expect("serialize schema");
        client
            .execute(
                "insert into schema_revision (app_id,customer_id,version,base_schema,customer_overlay,schema,activated_at) values ($1,$2,$3,$4,'{}'::jsonb,$4,now())",
                &[&APP_ID, &CUSTOMER_ID, &VERSION, &schema_json],
            )
            .map_err(|error| format!("insert active policy revision: {error}"))?;
        client
            .execute(
                "select kernel_sync_schema_authorization_policy(id) from schema_revision where app_id=$1 and customer_id=$2 and version=$3",
                &[&APP_ID, &CUSTOMER_ID, &VERSION],
            )
            .map_err(|error| format!("snapshot compiler policy: {error}"))?;

        client
            .batch_execute(&format!(
                r#"
                insert into change_set (
                  app_id, customer_id, schema_revision_id, created_with_mode, status,
                  source_kind, created_order, applied_order, applied_at
                ) values ('{APP_ID}', '{CUSTOMER_ID}', 1, 'mainline', 'mainline', 'fixture', 1, 1, now());
                insert into work_item_record (id,app_id,customer_id) values
                  ('00000000-0000-0000-0000-000000000001','{APP_ID}','{CUSTOMER_ID}'),
                  ('00000000-0000-0000-0000-000000000002','{APP_ID}','{CUSTOMER_ID}');
                insert into work_item_version (
                  id,record_id,app_id,customer_id,stage,effective_start,change_set_id,applied_at,owner,summary
                ) values
                  ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001','{APP_ID}','{CUSTOMER_ID}','mainline','2026-01-01',1,now(),'actor_a','mine'),
                  ('00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000002','{APP_ID}','{CUSTOMER_ID}','mainline','2026-01-01',1,now(),'actor_b','other');
                "#
            ))
            .map_err(|error| format!("seed policy query records: {error}"))?;

        let runtime_role = scalar(
            &mut client,
            "select kernel_installer_capability_role('runtime')",
        )?;
        client
            .batch_execute(&format!(
                r#"create role "{principal}" login password '{password}' nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
                   grant "{runtime_role}" to "{principal}";
                   grant usage on schema "{schema}" to "{principal}""#
            ))
            .map_err(|error| format!("create restricted policy role: {error}"))?;
        assert_ok(&call(
            &mut client,
            "kernel_bind_principal_scope",
            json!({"principal_name":principal,"capability":"runtime","app_id":APP_ID,"customer_id":CUSTOMER_ID}),
        )?);
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"reviewer"}),
        )?);

        // Protected retries are fenced by the trusted journal generation. Legacy zero remains
        // compatible only until a positive protected operation has advanced this membership.
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"reviewer","active":false,"fence_generation":2}),
        )?);
        for stale_or_conflicting in [
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"reviewer","active":true,"fence_generation":1}),
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"reviewer","active":true,"fence_generation":2}),
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"reviewer","active":true}),
        ] {
            let rejected = call(
                &mut client,
                "kernel_bind_actor_membership",
                stale_or_conflicting,
            )?;
            assert_eq!(rejected["ok"], false, "{rejected}");
        }
        let revoked = client
            .query_one(
                "select active, fence_generation from kernel_actor_membership where principal_name=$1 and app_id=$2 and customer_id=$3 and actor_id=$4 and role=$5",
                &[&principal, &APP_ID, &CUSTOMER_ID, &"actor_a", &"reviewer"],
            )
            .map_err(|error| format!("read fenced membership after stale writes: {error}"))?;
        assert!(!revoked.get::<_, bool>("active"));
        assert_eq!(revoked.get::<_, i64>("fence_generation"), 2);
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"reviewer","active":false,"fence_generation":2}),
        )?);
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"reviewer","active":true,"fence_generation":3}),
        )?);
        let conflicting_retry = call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"reviewer","active":false,"fence_generation":3}),
        )?;
        assert_eq!(conflicting_retry["ok"], false, "{conflicting_retry}");

        let mut runtime_config = Config::from_str(&database_url)
            .map_err(|error| format!("parse restricted runtime URL: {error}"))?;
        runtime_config.user(&principal).password(password);
        let mut runtime = runtime_config
            .connect(NoTls)
            .map_err(|error| format!("connect restricted LOGIN principal: {error}"))?;
        runtime
            .batch_execute(&format!(
                "set search_path to \"{schema}\"; set kernel.actor_id = 'actor_a'"
            ))
            .map_err(|error| format!("bind trusted actor for restricted principal: {error}"))?;
        let bound_actor: String = runtime
            .query_one("select current_setting('kernel.actor_id', true)", &[])
            .map_err(|error| error.to_string())?
            .get(0);
        assert_eq!(bound_actor, "actor_a");

        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"reviewer","active":false,"fence_generation":4}),
        )?);
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"create_only","active":true}),
        )?);
        let backdated_existing = json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"schema_revision_id":"1","actor_id":"actor_a","source_kind":"fixture","idempotency_key":"backdated-existing-create-only","mode":"mainline","writes":[{"model_id":"work_item","record_key":{"type":"record_id","value":"00000000-0000-0000-0000-000000000002"},"effective_start":"2025-12-31","values":{"owner":{"type":"text","value":"actor_a"},"summary":{"type":"text","value":"must remain update"}}}]});
        runtime
            .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
            .map_err(|error| error.to_string())?;
        let create_only_backdate =
            call(&mut runtime, "kernel_apply_change_set", backdated_existing)?;
        runtime
            .batch_execute("commit")
            .map_err(|error| error.to_string())?;
        assert_eq!(create_only_backdate["ok"], false, "{create_only_backdate}");
        assert_eq!(
            create_only_backdate["error"]["code"], "authorization_denied",
            "{create_only_backdate}"
        );

        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"create_only","active":false}),
        )?);
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"update_all","active":true}),
        )?);
        let update_all_backdate = json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"schema_revision_id":"1","actor_id":"actor_a","source_kind":"fixture","idempotency_key":"backdated-existing-update-all","mode":"mainline","writes":[{"model_id":"work_item","record_key":{"type":"record_id","value":"00000000-0000-0000-0000-000000000002"},"effective_start":"2025-12-31","values":{"owner":{"type":"text","value":"actor_a"},"summary":{"type":"text","value":"authorized update"}}}]});
        runtime
            .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
            .map_err(|error| error.to_string())?;
        let update_all_result = call(&mut runtime, "kernel_apply_change_set", update_all_backdate)?;
        runtime
            .batch_execute("commit")
            .map_err(|error| error.to_string())?;
        assert_ok(&update_all_result);
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"update_all","active":false}),
        )?);
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"reviewer","active":true,"fence_generation":5}),
        )?);

        let created = "00000000-0000-0000-0000-000000000101";
        let create = json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"schema_revision_id":"1","actor_id":"actor_a","source_kind":"fixture","idempotency_key":"create-a","mode":"mainline","writes":[{"model_id":"work_item","new_record_id":created,"effective_start":"2026-01-02","values":{"owner":{"type":"text","value":"actor_a"},"summary":{"type":"text","value":"created"}}}]});
        runtime
            .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
            .map_err(|error| error.to_string())?;
        let created_result = call(&mut runtime, "kernel_apply_change_set", create.clone())?;
        runtime
            .batch_execute("commit")
            .map_err(|error| error.to_string())?;
        assert_eq!(
            created_result["ok"], true,
            "create must authorize: {created_result}"
        );
        let owner_transfer_with_stale_version = json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"schema_revision_id":"1","actor_id":"actor_a","source_kind":"fixture","idempotency_key":"owner-transfer","mode":"mainline","writes":[{"model_id":"work_item","record_key":{"type":"record_id","value":created},"effective_start":"2026-01-03","expected_version_id":"00000000-0000-0000-0000-000000000000","values":{"owner":{"type":"text","value":"actor_b"}}}]});
        for mode in ["mainline", "draft"] {
            let mut transfer = owner_transfer_with_stale_version.clone();
            transfer["mode"] = json!(mode);
            runtime
                .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
                .map_err(|error| error.to_string())?;
            let denied_transfer = call(&mut runtime, "kernel_apply_change_set", transfer)?;
            runtime
                .batch_execute("commit")
                .map_err(|error| error.to_string())?;
            assert_eq!(
                denied_transfer["error"]["code"], "authorization_denied",
                "new owner denial must precede {mode} version guard: {denied_transfer}"
            );
        }
        runtime
            .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
            .map_err(|error| error.to_string())?;
        let replay = call(&mut runtime, "kernel_apply_change_set", create.clone())?;
        runtime
            .batch_execute("commit")
            .map_err(|error| error.to_string())?;
        assert_eq!(replay["ok"], true, "replay must authorize: {replay}");
        assert_eq!(replay["data"], created_result["data"]);

        let anonymous_with_lookup = json!({
            "app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a",
            "source_kind":"fixture","idempotency_key":"anonymous-with-lookup","mode":"draft",
            "writes":[
                {"model_id":"work_item","record_key":null,"effective_start":"2026-01-03","values":{
                    "owner":{"type":"text","value":"actor_a"},
                    "tag":{"type":"relation","value":{"type":"lookup_or_create","value":{"label":"New tag"}}}
                }},
                {"model_id":"work_item","effective_start":"2026-01-03","values":{
                    "owner":{"type":"text","value":"actor_a"},"summary":{"type":"text","value":"Second item"}
                }}
            ]
        });
        runtime
            .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
            .map_err(|error| error.to_string())?;
        let anonymous_receipt = call(
            &mut runtime,
            "kernel_apply_change_set",
            anonymous_with_lookup.clone(),
        )?;
        assert_ok(&anonymous_receipt);
        assert_eq!(
            call(
                &mut runtime,
                "kernel_apply_change_set",
                anonymous_with_lookup.clone()
            )?,
            anonymous_receipt,
        );
        let mut changed_anonymous = anonymous_with_lookup.clone();
        changed_anonymous["writes"][1]["values"]["summary"]["value"] = json!("Changed");
        assert_eq!(
            call(&mut runtime, "kernel_apply_change_set", changed_anonymous)?["error"]["code"],
            "idempotency_conflict",
        );
        runtime
            .batch_execute("commit")
            .map_err(|error| error.to_string())?;
        let anonymous_change_set = anonymous_receipt["data"]["id"].as_i64().unwrap();
        let anonymous_versions: i64 = client
            .query_one(
                "select count(*) from work_item_version where change_set_id=$1",
                &[&anonymous_change_set],
            )
            .map_err(|error| error.to_string())?
            .get(0);
        assert_eq!(anonymous_versions, 2);
        let lookup_versions: i64 = client.query_one(
            "select count(*) from lookup_version where change_set_id=$1 and model_id='work_tag'",
            &[&anonymous_change_set],
        ).map_err(|error| error.to_string())?.get(0);
        assert_eq!(lookup_versions, 1);

        let visible_version: Uuid = client
            .query_one(
                "select id from work_item_version where record_id=$1 and stage='mainline'",
                &[&Uuid::parse_str(created).unwrap()],
            )
            .map_err(|error| error.to_string())?
            .get(0);
        let guarded_edit = json!({
            "app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a",
            "source_kind":"fixture","idempotency_key":"edit-deleted","mode":"draft",
            "writes":[{"model_id":"work_item","record_key":{"type":"record_id","value":created},
                "effective_start":"2026-01-04","expected_version_id":visible_version,
                "values":{"summary":{"type":"text","value":"Edited from the old version"}}}]
        });
        let delete = json!({
            "app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a",
            "source_kind":"fixture","idempotency_key":"delete-created","mode":"mainline",
            "writes":[{"model_id":"work_item","record_key":{"type":"record_id","value":created},
                "effective_start":"2026-01-04","tombstones_record":true}]
        });
        runtime
            .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
            .map_err(|error| error.to_string())?;
        assert_ok(&call(&mut runtime, "kernel_apply_change_set", delete)?);
        runtime
            .batch_execute("commit")
            .map_err(|error| error.to_string())?;
        let tombstone_version: Uuid = client
            .query_one(
                "select id from work_item_version where record_id=$1 and stage='mainline' and tombstones_record",
                &[&Uuid::parse_str(created).unwrap()],
            )
            .map_err(|error| error.to_string())?
            .get(0);
        let mut unknown_record = guarded_edit.clone();
        unknown_record["writes"][0]["record_key"]["value"] = json!(Uuid::new_v4());
        runtime
            .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
            .map_err(|error| error.to_string())?;
        let unknown_under_predicate = call(
            &mut runtime,
            "kernel_apply_change_set",
            unknown_record.clone(),
        )?;
        assert_eq!(
            unknown_under_predicate["error"]["code"],
            "authorization_denied"
        );
        for mode in ["draft", "mainline"] {
            for mut request in [guarded_edit.clone(), unknown_record.clone()] {
                request["mode"] = json!(mode);
                assert_eq!(
                    call(&mut runtime, "kernel_apply_change_set", request)?,
                    unknown_under_predicate,
                    "{mode}"
                );
            }
        }
        // Source permission must be checked before resolving incoming relations.
        let mut linked_edit = guarded_edit.clone();
        linked_edit["writes"][0]["values"] = json!({
            "tag":{"type":"relation","value":{"type":"record_id","value":Uuid::new_v4()}}
        });
        let mut first = linked_edit["writes"][0].clone();
        first["record_key"]["value"] = json!("00000000-0000-0000-0000-000000000001");
        first["expected_version_id"] = json!("00000000-0000-0000-0000-000000000011");
        let mut first_error = None;
        for source_id in [
            json!(Uuid::new_v4()),
            json!("00000000-0000-0000-0000-000000000002"),
            json!(created),
        ] {
            linked_edit["writes"][0]["record_key"]["value"] = source_id;
            for mode in ["draft", "mainline"] {
                let mut request = linked_edit.clone();
                request["mode"] = json!(mode);
                let result = call(&mut runtime, "kernel_apply_change_set", request)?;
                assert_eq!(result, unknown_under_predicate, "{mode}");
            }

            // Source and relation discovery run in the same per-write loop.
            // A later subject cannot affect the first authorized write's error.
            let mut batch = linked_edit.clone();
            batch["writes"] = json!([first, linked_edit["writes"][0]]);
            let result = call(&mut runtime, "kernel_apply_change_set", batch)?;
            assert_eq!(result["error"]["code"], "record_target_missing", "{result}");
            assert_eq!(first_error.get_or_insert_with(|| result.clone()), &result);
        }
        runtime
            .batch_execute("commit")
            .map_err(|error| error.to_string())?;
        let update_owned = json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"schema_revision_id":"1","actor_id":"actor_a","source_kind":"fixture","idempotency_key":"update-owned","mode":"mainline","writes":[{"model_id":"work_item","record_key":{"type":"record_id","value":"00000000-0000-0000-0000-000000000001"},"effective_start":"2026-01-02","values":{"summary":{"type":"text","value":"updated"}}}]});
        let clear_owned = json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"schema_revision_id":"1","actor_id":"actor_a","source_kind":"fixture","idempotency_key":"clear-owned","mode":"mainline","writes":[{"model_id":"work_item","record_key":{"type":"record_id","value":"00000000-0000-0000-0000-000000000001"},"effective_start":"2026-01-03","clear_fields":["summary"]}]});
        let delete_owned = json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"schema_revision_id":"1","actor_id":"actor_a","source_kind":"fixture","idempotency_key":"delete-owned","mode":"mainline","writes":[{"model_id":"work_item","record_key":{"type":"record_id","value":"00000000-0000-0000-0000-000000000001"},"effective_start":"2026-01-04","tombstones_record":true}]});
        for request in [update_owned, clear_owned, delete_owned] {
            runtime
                .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
                .map_err(|error| error.to_string())?;
            let result = call(&mut runtime, "kernel_apply_change_set", request)?;
            runtime
                .batch_execute("commit")
                .map_err(|error| error.to_string())?;
            assert_ok(&result);
        }

        let mixed_record = "00000000-0000-0000-0000-000000000102";
        let mixed = json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"schema_revision_id":"1","actor_id":"actor_a","source_kind":"fixture","idempotency_key":"mixed-rollback","mode":"mainline","writes":[
          {"model_id":"work_item","new_record_id":mixed_record,"effective_start":"2026-01-05","values":{"owner":{"type":"text","value":"actor_a"},"summary":{"type":"text","value":"must rollback"}}},
          {"model_id":"work_item","record_key":{"type":"record_id","value":"00000000-0000-0000-0000-000000000002"},"effective_start":"2026-01-05","values":{"summary":{"type":"text","value":"forbidden"}}}
        ]});
        runtime
            .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
            .map_err(|error| error.to_string())?;
        let mixed_result = call(&mut runtime, "kernel_apply_change_set", mixed)?;
        runtime
            .batch_execute("commit")
            .map_err(|error| error.to_string())?;
        assert_eq!(mixed_result["ok"], false, "{mixed_result}");
        let mixed_record_id = Uuid::parse_str(mixed_record).map_err(|error| error.to_string())?;
        let mixed_rows: i64 = client
            .query_one(
                "select count(*) from work_item_record where id=$1::uuid",
                &[&mixed_record_id],
            )
            .map_err(|error| error.to_string())?
            .get(0);
        assert_eq!(mixed_rows, 0, "unauthorized mixed batch must roll back");

        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"reviewer","active":false,"fence_generation":6}),
        )?);
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"update_all","active":true}),
        )?);
        runtime
            .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
            .map_err(|error| error.to_string())?;
        let version_conflict = json!({
            "code":"version_conflict","message":"This record has changed. Reload and try again.","details":[]
        });
        for mode in ["draft", "mainline"] {
            let mut unknown_record = unknown_record.clone();
            unknown_record["mode"] = json!(mode);
            assert_eq!(
                call(&mut runtime, "kernel_apply_change_set", unknown_record)?,
                unknown_under_predicate,
                "{mode}: an all-record grant still requires a subject"
            );
            let mut deleted = guarded_edit.clone();
            deleted["mode"] = json!(mode);
            let mut backdated = deleted.clone();
            backdated["writes"][0]["effective_start"] = json!("2026-01-01");
            let mut delete_again = deleted.clone();
            delete_again["writes"][0]
                .as_object_mut()
                .unwrap()
                .remove("values");
            delete_again["writes"][0]["tombstones_record"] = json!(true);
            delete_again["writes"][0]["expected_version_id"] = json!(tombstone_version);
            for request in [deleted, backdated, delete_again] {
                let result = call(&mut runtime, "kernel_apply_change_set", request)?;
                assert_eq!(result["error"], version_conflict, "{mode}: {result}");
            }
        }
        // A prior draft deletion changes the composed predecessor. The guard
        // still refers to the same deleted mainline version as a single edit.
        let mut repeated_delete = json!({
            "app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a",
            "source_kind":"fixture","idempotency_key":"repeat-delete","mode":"draft",
            "writes":[{"model_id":"work_item","record_key":{"type":"record_id","value":created},
                "effective_start":"2026-01-05","tombstones_record":true}]
        });
        let mut guarded_delete = repeated_delete["writes"][0].clone();
        guarded_delete["effective_start"] = json!("2026-01-06");
        guarded_delete["expected_version_id"] = json!(visible_version);
        repeated_delete["writes"]
            .as_array_mut()
            .unwrap()
            .push(guarded_delete);
        let repeated = call(&mut runtime, "kernel_apply_change_set", repeated_delete)?;
        runtime
            .batch_execute("commit")
            .map_err(|error| error.to_string())?;
        assert_eq!(repeated["error"], version_conflict, "{repeated}");
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"update_all","active":false}),
        )?);
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"create_only","active":true}),
        )?);
        runtime
            .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
            .map_err(|error| error.to_string())?;
        let denied_lookup = call(
            &mut runtime,
            "kernel_apply_change_set",
            anonymous_with_lookup.clone(),
        )?;
        runtime
            .batch_execute("commit")
            .map_err(|error| error.to_string())?;
        assert_eq!(
            denied_lookup["error"]["code"], "authorization_denied",
            "{denied_lookup}"
        );
        assert_eq!(
            denied_lookup["error"]["details"][0]["message"], "work_tag",
            "{denied_lookup}"
        );
        // Old receipts have no identity bindings. Leave them fail-closed even
        // when the stored payload is retried by an otherwise authorized actor.
        client
            .execute(
                "update change_set set replay_subjects=null where id=$1",
                &[&anonymous_change_set],
            )
            .map_err(|error| error.to_string())?;
        runtime
            .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
            .map_err(|error| error.to_string())?;
        let no_binding = call(
            &mut runtime,
            "kernel_apply_change_set",
            anonymous_with_lookup,
        )?;
        runtime
            .batch_execute("commit")
            .map_err(|error| error.to_string())?;
        assert_eq!(no_binding["error"]["code"], "schema_drift", "{no_binding}");
        assert_eq!(
            no_binding["error"]["details"][0]["code"], "replay_request_subject_missing",
            "{no_binding}"
        );
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"create_only","active":false}),
        )?);
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"summary_only","active":true}),
        )?);
        runtime
            .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
            .map_err(|error| error.to_string())?;
        let changed_role_replay = call(&mut runtime, "kernel_apply_change_set", create.clone())?;
        runtime
            .batch_execute("commit")
            .map_err(|error| error.to_string())?;
        assert_eq!(changed_role_replay["ok"], false, "{changed_role_replay}");
        assert_eq!(
            changed_role_replay["error"]["code"], "authorization_denied",
            "{changed_role_replay}"
        );

        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"summary_only","active":false}),
        )?);
        runtime
            .batch_execute("begin; select set_config('kernel.actor_id', 'actor_a', true)")
            .map_err(|error| error.to_string())?;
        let revoked_replay = call(&mut runtime, "kernel_apply_change_set", create)?;
        runtime
            .batch_execute("commit")
            .map_err(|error| error.to_string())?;
        assert_eq!(revoked_replay["ok"], false, "{revoked_replay}");
        assert_eq!(
            revoked_replay["error"]["code"], "authorization_denied",
            "{revoked_replay}"
        );

        // Protected scopes require the exact Gateway-observed role and journal fence
        // inside the real runtime operation transaction, even if another role is active.
        assert_ok(&call(
            &mut client,
            "kernel_bind_principal_scope",
            json!({
                "principal_name": principal, "capability":"runtime", "app_id":APP_ID,
                "customer_id":CUSTOMER_ID, "actor_binding_required":true
            }),
        )?);
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({
                "principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,
                "actor_id":"actor_a","actor_kind":"human","role":"reviewer","active":true,"fence_generation":7
            }),
        )?);
        let locking_catalog = client.query("select proname,provolatile::text,proparallel::text from pg_proc where pronamespace=current_schema()::regnamespace and proname in ('kernel_principal_scope_authorized','kernel_authorize_scope','kernel_policy_request_actor') order by proname", &[]).map_err(|e|e.to_string())?;
        assert_eq!(locking_catalog.len(), 3);
        for function in locking_catalog {
            assert_eq!(function.get::<_, String>("provolatile"), "v");
            assert_eq!(function.get::<_, String>("proparallel"), "u");
        }
        let binding_request = json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","role":"reviewer"});
        let binding = call(
            &mut runtime,
            "kernel_read_actor_binding",
            binding_request.clone(),
        )?;
        assert_eq!(
            binding["data"],
            json!({"appId":APP_ID,"organizationId":CUSTOMER_ID,"actorId":"actor_a","role":"reviewer","active":true,"fenceGeneration":7})
        );
        let unknown = call(
            &mut runtime,
            "kernel_read_actor_binding",
            json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"unknown","role":"reviewer"}),
        )?;
        assert!(unknown["data"].is_null());
        for request in [
            json!({"app_id":"different_app","customer_id":CUSTOMER_ID,"actor_id":"actor_a","role":"reviewer"}),
            json!({"app_id":APP_ID,"customer_id":"different_org","actor_id":"actor_a","role":"reviewer"}),
        ] {
            assert_eq!(
                call(&mut runtime, "kernel_read_actor_binding", request)?["ok"],
                false
            );
        }
        runtime.batch_execute("set kernel.actor_id='actor_a'; reset kernel.actor_role; reset kernel.actor_fence_generation").map_err(|e|e.to_string())?;
        let read_request = json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"schema_version":VERSION,"model_id":"work_item","as_of":"2026-01-01","select":["summary"]});
        for settings in [
            "reset kernel.actor_role; reset kernel.actor_fence_generation",
            "set kernel.actor_role='reviewer'; set kernel.actor_fence_generation='6'",
            "set kernel.actor_role='summary_only'; set kernel.actor_fence_generation='7'",
        ] {
            runtime.batch_execute(settings).map_err(|e| e.to_string())?;
            let denied = call(&mut runtime, "kernel_data_query", read_request.clone())?;
            assert_eq!(denied["error"]["code"], "authorization_denied", "{denied}");
            // This entrypoint uses shared principal scope without evaluating model policy.
            let denied_without_policy = call(
                &mut runtime,
                "kernel_read_runtime_release_observability",
                json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID}),
            )?;
            assert_eq!(
                denied_without_policy["error"]["code"], "authorization_denied",
                "{denied_without_policy}"
            );
            let denied_write = call(
                &mut runtime,
                "kernel_apply_change_set",
                json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"schema_revision_id":"1","actor_id":"actor_a","source_kind":"fixture","idempotency_key":"stale-fence-write","mode":"mainline","writes":[{"model_id":"work_item","record_key":{"type":"record_id","value":"00000000-0000-0000-0000-000000000001"},"effective_start":"2026-01-02","values":{"summary":{"type":"text","value":"denied"}}}]}),
            )?;
            assert_eq!(
                denied_write["error"]["code"], "authorization_denied",
                "{denied_write}"
            );
        }
        // A null requested actor must not widen a principal bound to another actor.
        assert_ok(&call(
            &mut client,
            "kernel_bind_principal_scope",
            json!({"principal_name":principal,"capability":"runtime","app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"bound_other_actor","actor_binding_required":true}),
        )?);
        runtime.batch_execute("set kernel.actor_id='actor_a'; set kernel.actor_role='reviewer'; set kernel.actor_fence_generation='7'").map_err(|e|e.to_string())?;
        let wrong_bound_actor = call(
            &mut runtime,
            "kernel_read_runtime_release_observability",
            json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID}),
        )?;
        assert_eq!(
            wrong_bound_actor["error"]["code"], "authorization_denied",
            "{wrong_bound_actor}"
        );
        assert_ok(&call(
            &mut client,
            "kernel_bind_principal_scope",
            json!({"principal_name":principal,"capability":"runtime","app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":null,"actor_binding_required":true}),
        )?);
        runtime
            .batch_execute(
                "set kernel.actor_role='reviewer'; set kernel.actor_fence_generation='7'",
            )
            .map_err(|e| e.to_string())?;
        assert_ok(&call(
            &mut runtime,
            "kernel_data_query",
            read_request.clone(),
        )?);
        assert!(runtime
            .batch_execute("update kernel_actor_membership set active=true,fence_generation=99")
            .is_err());
        assert!(runtime
            .batch_execute("update kernel_principal_scope set actor_binding_required=false")
            .is_err());
        assert!(call(&mut runtime,"kernel_bind_actor_membership",json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"reviewer","active":true,"fence_generation":99})).is_err());
        runtime.batch_execute("begin").map_err(|e| e.to_string())?;
        let accepted_write = call(
            &mut runtime,
            "kernel_apply_change_set",
            json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"schema_revision_id":"1","actor_id":"actor_a","source_kind":"fixture","idempotency_key":"binding-locked-commit","mode":"mainline","writes":[{"model_id":"work_item","record_key":{"type":"record_id","value":"00000000-0000-0000-0000-000000000001"},"effective_start":"2026-01-02","values":{"summary":{"type":"text","value":"before revoke"}}}]}),
        )?;
        assert_ok(&accepted_write);
        let revoke_url = database_url.clone();
        let revoke_schema = schema.clone();
        let revoke_principal = principal.clone();
        let application_name = format!("binding_revoke_{}", Uuid::new_v4().simple());
        let revoke_application = application_name.clone();
        let revoker = std::thread::spawn(move || -> Result<Value, String> {
            let mut connection = connect_postgres(&revoke_url).map_err(|e| e.to_string())?;
            connection
                .batch_execute(&format!(
                    "set search_path to \"{revoke_schema}\"; set lock_timeout='5000ms'"
                ))
                .map_err(|e| e.to_string())?;
            connection
                .execute(
                    "select set_config('application_name',$1,false)",
                    &[&revoke_application],
                )
                .map_err(|e| e.to_string())?;
            call(
                &mut connection,
                "kernel_bind_actor_membership",
                json!({"principal_name":revoke_principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","actor_kind":"human","role":"reviewer","active":false,"fence_generation":8}),
            )
        });
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        let mut blocked = false;
        while std::time::Instant::now() < deadline {
            blocked = client.query_one("select exists(select 1 from pg_stat_activity where application_name=$1 and wait_event_type='Lock')", &[&application_name]).map_err(|e|e.to_string())?.get(0);
            if blocked {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        runtime.batch_execute("commit").map_err(|e| e.to_string())?;
        let revoked = revoker
            .join()
            .map_err(|_| "revocation thread panicked".to_string())??;
        assert!(
            blocked,
            "accepted mutation must hold its binding row until commit"
        );
        assert_ok(&revoked);
        let inactive = call(&mut runtime, "kernel_read_actor_binding", binding_request)?;
        assert_eq!(inactive["data"]["active"], false);
        assert_eq!(inactive["data"]["fenceGeneration"], 8);
        let denied = call(&mut runtime, "kernel_data_query", read_request)?;
        assert_eq!(denied["error"]["code"], "authorization_denied", "{denied}");

        runtime
            .batch_execute("reset kernel.actor_id")
            .map_err(|error| format!("clear actor binding: {error}"))?;
        let membership_denied = call(
            &mut runtime,
            "kernel_data_query",
            json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"schema_version":VERSION,"model_id":"work_item","as_of":"2026-01-01","select":["summary"]}),
        )?;
        assert_eq!(membership_denied["ok"], false, "{membership_denied}");
        assert_eq!(
            membership_denied["error"]["code"], "authorization_denied",
            "{membership_denied}"
        );

        Ok(())
    })();

    match result {
        Ok(()) => cleanup
            .finish()
            .expect("remove isolated authorization fixture"),
        Err(error) => {
            if let Err(cleanup_error) = cleanup.finish() {
                eprintln!("authorization fixture cleanup after test failure: {cleanup_error}");
            }
            panic!("policy query behavior: {error}");
        }
    }
}

#[test]
fn unique_field_conflict_omits_values_when_policy_denies_field_read() {
    let Some(database_url) = test_database_url() else {
        return;
    };
    let manifest_json = json!({
      "app_id": APP_ID,
      "customer_id": CUSTOMER_ID,
      "version": VERSION,
      "models": [{
        "id": "deal_link",
        "kind": "entity",
        "label": "Deal Link",
        "fields": [
          {"id": "owner", "label": "Owner", "type": "text", "required": true},
          {"id": "code", "label": "Code", "type": "text", "is_unique": true},
          {"id": "ioi", "label": "IOI", "type": "text"},
          {"id": "deal", "label": "Deal", "type": "text"}
        ],
        "unique_together": [["ioi", "deal"]]
      }],
      "authorization": {
        "roles": [{"id": "full_reader"}, {"id": "blind_writer"}, {"id": "partial_reader"}, {"id": "owner_reader"}],
        "grants": [
          {
            "role": "full_reader",
            "model": "deal_link",
            "operations": ["read", "create", "update", "delete"],
            "write_fields": ["owner", "code", "ioi", "deal"],
            "read_fields": ["owner", "code", "ioi", "deal", "$id"],
            "record": {"kind": "all"}
          },
          {
            "role": "blind_writer",
            "model": "deal_link",
            "operations": ["create", "update"],
            "write_fields": ["owner", "code", "ioi", "deal"],
            "record": {"kind": "all"}
          },
          {
            "role": "partial_reader",
            "model": "deal_link",
            "operations": ["read", "create", "update"],
            "write_fields": ["owner", "code", "ioi", "deal"],
            "read_fields": ["ioi", "$id"],
            "record": {"kind": "all"}
          },
          {
            "role": "owner_reader",
            "model": "deal_link",
            "operations": ["read"],
            "read_fields": ["owner", "code", "ioi", "deal", "$id"],
            "record": {"kind": "actor_equals_field", "field": "owner"}
          },
          {
            "role": "owner_reader",
            "model": "deal_link",
            "operations": ["update"],
            "write_fields": ["ioi"],
            "record": {"kind": "all"}
          }
        ]
      }
    });
    let compiled = compile_manifest_json(&manifest_json.to_string())
        .expect("compile unique redaction policy manifest");
    let manifest = compile_sql_artifact_manifest(&compiled).expect("compile policy SQL bundle");
    let bundle = render_sql_artifact_bundle(&manifest);
    let mut client = connect_postgres(&database_url).expect("connect PostgreSQL");
    let schema = format!("kernel_unique_redact_{}", Uuid::new_v4().simple());
    let principal = format!("unique_redact_runtime_{}", Uuid::new_v4().simple());
    client
        .batch_execute(&format!(
            "create schema \"{schema}\"; set search_path to \"{schema}\""
        ))
        .expect("create isolated unique redaction schema");
    let mut cleanup = AuthorizationFixtureCleanup::new(&database_url, &schema, &principal);

    let result = (|| -> Result<(), String> {
        client
            .batch_execute(&bundle)
            .map_err(|error| format!("install bundle: {error}"))?;
        let runtime_role = scalar(
            &mut client,
            "select kernel_installer_capability_role('runtime')",
        )?;
        let schema_json = serde_json::to_value(&compiled.schema).expect("serialize schema");
        client
            .execute(
                "insert into schema_revision (app_id,customer_id,version,base_schema,customer_overlay,schema,activated_at) values ($1,$2,$3,$4,'{}'::jsonb,$4,now())",
                &[&APP_ID, &CUSTOMER_ID, &VERSION, &schema_json],
            )
            .map_err(|error| format!("insert active policy revision: {error}"))?;
        client
            .execute(
                "select kernel_sync_schema_authorization_policy(id) from schema_revision where app_id=$1 and customer_id=$2 and version=$3",
                &[&APP_ID, &CUSTOMER_ID, &VERSION],
            )
            .map_err(|error| format!("snapshot compiler policy: {error}"))?;
        let password = "policy_unique_redact_pw";
        client
            .batch_execute(&format!(
                "create role \"{principal}\" login password '{password}' nosuperuser nocreatedb nocreaterole noreplication nobypassrls; grant \"{runtime_role}\" to \"{principal}\"; grant usage on schema \"{schema}\" to \"{principal}\""
            ))
            .map_err(|error| format!("create runtime principal: {error}"))?;
        assert_ok(&call(
            &mut client,
            "kernel_bind_principal_scope",
            json!({
                "principal_name": principal,
                "capability": "runtime",
                "app_id": APP_ID,
                "customer_id": CUSTOMER_ID
            }),
        )?);
        for (actor, role) in [
            ("reader", "full_reader"),
            ("writer", "blind_writer"),
            ("partial", "partial_reader"),
            ("owner_only", "owner_reader"),
        ] {
            assert_ok(&call(
                &mut client,
                "kernel_bind_actor_membership",
                json!({
                    "principal_name": principal,
                    "app_id": APP_ID,
                    "customer_id": CUSTOMER_ID,
                    "actor_id": actor,
                    "actor_kind": "human",
                    "role": role,
                    "active": true
                }),
            )?);
        }

        let mut runtime_config = Config::from_str(&database_url)
            .map_err(|error| format!("parse restricted runtime URL: {error}"))?;
        runtime_config.user(&principal).password(password);
        let mut runtime = runtime_config
            .connect(NoTls)
            .map_err(|error| format!("connect restricted LOGIN principal: {error}"))?;
        runtime
            .batch_execute(&format!("set search_path to \"{schema}\";"))
            .map_err(|error| format!("set search_path on runtime: {error}"))?;

        let set_actor = |conn: &mut postgres::Client, actor: &str| -> Result<(), String> {
            conn.execute("select set_config('kernel.actor_id', $1, false)", &[&actor])
                .map(|_| ())
                .map_err(|error| format!("set actor_id: {error}"))
        };

        // Seed two initial mainline records as reader (second one owned by someone else,
        // with the same `deal` so an update changing only `ioi` merges an unreadable `deal`).
        set_actor(&mut runtime, "reader")?;
        let second_record_id = Uuid::new_v4().to_string();
        let seed = call(
            &mut runtime,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": CUSTOMER_ID,
                "schema_revision_id": "1",
                "mode": "mainline",
                "source_kind": "user",
                "actor_id": "reader",
                "idempotency_key": "seed-1",
                "writes": [{
                    "model_id": "deal_link",
                    "new_record_id": Uuid::new_v4().to_string(),
                    "effective_start": "2026-02-01",
                    "values": {
                        "owner": {"type": "text", "value": "someone_else"},
                        "code": {"type": "text", "value": "SECRET-CODE"},
                        "ioi": {"type": "text", "value": "IOI-1"},
                        "deal": {"type": "text", "value": "SECRET-DEAL"}
                    }
                }, {
                    "model_id": "deal_link",
                    "new_record_id": second_record_id,
                    "effective_start": "2026-02-01",
                    "values": {
                        "owner": {"type": "text", "value": "someone_else"},
                        "code": {"type": "text", "value": "SECOND-CODE"},
                        "ioi": {"type": "text", "value": "IOI-OTHER"},
                        "deal": {"type": "text", "value": "SECRET-DEAL"}
                    }
                }]
            }),
        )?;
        assert_ok(&seed);

        // 1) Direct mainline apply: blind_writer gets NO value details for is_unique or unique_together.
        set_actor(&mut runtime, "writer")?;
        let single_blind = call(
            &mut runtime,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": CUSTOMER_ID,
                "schema_revision_id": "1",
                "mode": "mainline",
                "source_kind": "user",
                "actor_id": "writer",
                "idempotency_key": "blind-single",
                "writes": [{
                    "model_id": "deal_link",
                    "new_record_id": Uuid::new_v4().to_string(),
                    "effective_start": "2026-02-01",
                    "values": {
                        "owner": {"type": "text", "value": "writer"},
                        "code": {"type": "text", "value": "SECRET-CODE"},
                        "ioi": {"type": "text", "value": "IOI-2"},
                        "deal": {"type": "text", "value": "DEAL-2"}
                    }
                }]
            }),
        )?;
        assert_eq!(single_blind["ok"], false, "{single_blind}");
        assert_eq!(
            single_blind["error"]["code"], "authorization_denied",
            "{single_blind}"
        );

        let set_blind = call(
            &mut runtime,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": CUSTOMER_ID,
                "schema_revision_id": "1",
                "mode": "mainline",
                "source_kind": "user",
                "actor_id": "writer",
                "idempotency_key": "blind-set",
                "writes": [{
                    "model_id": "deal_link",
                    "new_record_id": Uuid::new_v4().to_string(),
                    "effective_start": "2026-02-01",
                    "values": {
                        "owner": {"type": "text", "value": "writer"},
                        "code": {"type": "text", "value": "OTHER-CODE"},
                        "ioi": {"type": "text", "value": "IOI-1"},
                        "deal": {"type": "text", "value": "SECRET-DEAL"}
                    }
                }]
            }),
        )?;
        assert_eq!(set_blind["ok"], false, "{set_blind}");
        assert_eq!(
            set_blind["error"]["code"], "authorization_denied",
            "{set_blind}"
        );

        // 2) partial_reader can read `ioi` but NOT `deal` -> write ⊆ read denies before unique check.
        set_actor(&mut runtime, "partial")?;
        let set_partial = call(
            &mut runtime,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": CUSTOMER_ID,
                "schema_revision_id": "1",
                "mode": "mainline",
                "source_kind": "user",
                "actor_id": "partial",
                "idempotency_key": "partial-set",
                "writes": [{
                    "model_id": "deal_link",
                    "new_record_id": Uuid::new_v4().to_string(),
                    "effective_start": "2026-02-01",
                    "values": {
                        "owner": {"type": "text", "value": "partial"},
                        "code": {"type": "text", "value": "OTHER-CODE-2"},
                        "ioi": {"type": "text", "value": "IOI-1"},
                        "deal": {"type": "text", "value": "SECRET-DEAL"}
                    }
                }]
            }),
        )?;
        assert_eq!(set_partial["ok"], false, "{set_partial}");
        assert_eq!(
            set_partial["error"]["code"], "authorization_denied",
            "{set_partial}"
        );

        // 2b) owner_reader has `update` on record.kind=all, and `read` ONLY on actor_equals_field(owner).
        // Under write ⊆ read, updating another actor's record is refused upfront with authorization_denied.
        set_actor(&mut runtime, "owner_only")?;
        let update_owner_only = call(
            &mut runtime,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": CUSTOMER_ID,
                "schema_revision_id": "1",
                "mode": "mainline",
                "source_kind": "user",
                "actor_id": "owner_only",
                "idempotency_key": "owner-only-update-set",
                "writes": [{
                    "model_id": "deal_link",
                    "record_key": {"type": "record_id", "value": second_record_id},
                    "effective_start": "2026-02-02",
                    "values": {
                        "ioi": {"type": "text", "value": "IOI-1"}
                    }
                }]
            }),
        )?;
        assert_eq!(update_owner_only["ok"], false, "{update_owner_only}");
        assert_eq!(
            update_owner_only["error"]["code"], "authorization_denied",
            "{update_owner_only}"
        );

        // 3) full_reader still receives the full value details.
        set_actor(&mut runtime, "reader")?;
        let set_reader = call(
            &mut runtime,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": CUSTOMER_ID,
                "schema_revision_id": "1",
                "mode": "mainline",
                "source_kind": "user",
                "actor_id": "reader",
                "idempotency_key": "reader-set",
                "writes": [{
                    "model_id": "deal_link",
                    "new_record_id": Uuid::new_v4().to_string(),
                    "effective_start": "2026-02-01",
                    "values": {
                        "owner": {"type": "text", "value": "reader"},
                        "code": {"type": "text", "value": "OTHER-CODE-3"},
                        "ioi": {"type": "text", "value": "IOI-1"},
                        "deal": {"type": "text", "value": "SECRET-DEAL"}
                    }
                }]
            }),
        )?;
        assert_eq!(
            set_reader["error"],
            json!({
                "code": "unique_field_conflict",
                "message": "Unique field value already exists",
                "details": [
                    {"path": "model", "code": "unique_field_conflict", "message": "deal_link"},
                    {"path": "field", "code": "unique_field_conflict", "message": "ioi"},
                    {"path": "field", "code": "unique_field_conflict", "message": "deal"},
                    {"path": "value", "code": "unique_field_conflict", "message": "IOI-1"},
                    {"path": "value", "code": "unique_field_conflict", "message": "SECRET-DEAL"}
                ]
            })
        );

        // 4) Race-path kernel_apply_error_envelope_v2 omits values for blind_writer and keeps them for full_reader.
        // Mirror the real security-definer boundary (owner current_user, restricted session_user).
        client
            .batch_execute(&format!(
                r#"
                create function test_race_envelope(c text, req jsonb) returns jsonb
                language sql security definer set search_path from current as $$
                  select kernel_apply_error_envelope_v2('23505', 'duplicate key', c, 'deal_link_version', req)
                $$;
                create function test_draft_unique_error(m jsonb, r jsonb, c text) returns jsonb
                language sql security definer set search_path from current as $$
                  select kernel_draft_unique_error(m, r, c)
                $$;
                grant execute on function test_race_envelope(text, jsonb), test_draft_unique_error(jsonb, jsonb, text) to "{principal}";
                "#
            ))
            .map_err(|e| format!("create test wrappers: {e}"))?;
        let race_request = json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "writes": [{
                "model_id": "deal_link",
                "values": {
                    "code": {"type": "text", "value": "SECRET-CODE"},
                    "ioi": {"type": "text", "value": "IOI-1"},
                    "deal": {"type": "text", "value": "SECRET-DEAL"}
                }
            }]
        });
        let expected_single_redacted = json!([
            {"path": "model", "code": "unique_field_conflict", "message": "deal_link"},
            {"path": "field", "code": "unique_field_conflict", "message": "code"}
        ]);
        let expected_set_redacted = json!([
            {"path": "model", "code": "unique_field_conflict", "message": "deal_link"},
            {"path": "field", "code": "unique_field_conflict", "message": "ioi"},
            {"path": "field", "code": "unique_field_conflict", "message": "deal"}
        ]);
        set_actor(&mut runtime, "writer")?;
        let race_single: Value = runtime
            .query_one(
                "select test_race_envelope('deal_link_version_code_live_unique_idx', $1::jsonb)",
                &[&race_request],
            )
            .map_err(|e| format!("race_single: {e:?}"))?
            .get(0);
        assert_eq!(race_single["details"], expected_single_redacted);

        let race_set: Value = runtime
            .query_one(
                "select test_race_envelope('deal_link_version_ioi_deal_live_unique_set_idx', $1::jsonb)",
                &[&race_request],
            )
            .map_err(|e| format!("race_set: {e}"))?
            .get(0);
        assert_eq!(race_set["details"], expected_set_redacted);

        set_actor(&mut runtime, "reader")?;
        let race_set_reader: Value = runtime
            .query_one(
                "select test_race_envelope('deal_link_version_ioi_deal_live_unique_set_idx', $1::jsonb)",
                &[&race_request],
            )
            .map_err(|e| format!("race_set_reader: {e}"))?
            .get(0);
        assert_eq!(race_set_reader["details"], set_reader["error"]["details"]);

        // 5) Draft-path kernel_draft_unique_error omits values for blind_writer and keeps them for full_reader.
        let model_json = &schema_json["models"][0];
        let row_data = json!({
            "code": "SECRET-CODE",
            "ioi": "IOI-1",
            "deal": "SECRET-DEAL"
        });
        runtime
            .execute(
                "select set_config('kernel.app_id', $1, false), set_config('kernel.customer_id', $2, false)",
                &[&APP_ID, &CUSTOMER_ID],
            )
            .map_err(|e| format!("set scope GUCs: {e}"))?;
        set_actor(&mut runtime, "writer")?;
        let draft_single_blind: Value = runtime
            .query_one(
                "select test_draft_unique_error($1::jsonb, $2::jsonb, 'deal_link_version_code_live_unique_idx')",
                &[model_json, &row_data],
            )
            .map_err(|e| format!("draft_single_blind: {e}"))?
            .get(0);
        assert_eq!(
            draft_single_blind["error"]["details"],
            expected_single_redacted
        );

        let draft_set_blind: Value = runtime
            .query_one(
                "select test_draft_unique_error($1::jsonb, $2::jsonb, 'deal_link_version_ioi_deal_live_unique_set_idx')",
                &[model_json, &row_data],
            )
            .map_err(|e| format!("draft_set_blind: {e}"))?
            .get(0);
        assert_eq!(draft_set_blind["error"]["details"], expected_set_redacted);

        set_actor(&mut runtime, "reader")?;
        let draft_set_reader: Value = runtime
            .query_one(
                "select test_draft_unique_error($1::jsonb, $2::jsonb, 'deal_link_version_ioi_deal_live_unique_set_idx')",
                &[model_json, &row_data],
            )
            .map_err(|e| format!("draft_set_reader: {e}"))?
            .get(0);
        assert_eq!(
            draft_set_reader["error"]["details"],
            set_reader["error"]["details"]
        );

        drop(runtime);
        Ok(())
    })();

    match result {
        Ok(()) => cleanup
            .finish()
            .expect("remove isolated unique redaction fixture"),
        Err(error) => {
            if let Err(cleanup_error) = cleanup.finish() {
                eprintln!("unique redaction fixture cleanup after test failure: {cleanup_error}");
            }
            panic!("unique redaction behavior: {error}");
        }
    }
}

#[test]
fn draft_only_grants_gate_all_models_and_use_current_authority_on_replay() {
    let Some(database_url) = test_database_url() else {
        return;
    };
    let mut authored = policy_manifest();
    authored["authorization"] = json!({
        "roles":[{"id":"drafter"},{"id":"publisher"}],
        "grants":[
            {"role":"drafter","model":"work_item","operations":["read"],
             "read_fields":["$id","owner","summary"],"record":{"kind":"all"}},
            {"role":"drafter","model":"work_item","operations":["create","update","delete"],
             "write_fields":["owner","summary"],"record":{"kind":"all"},"draft_only":true},
            {"role":"publisher","model":"work_item","operations":["create","update","delete"],
             "write_fields":["owner","summary"],"record":{"kind":"all"}},
            {"role":"drafter","model":"work_tag","operations":["read","create"],
             "read_fields":["$id","name"],"write_fields":["name"],"record":{"kind":"all"}}
        ]
    });
    let compiled = compile_manifest_json(&authored.to_string()).expect("compile draft-only policy");
    let manifest = compile_sql_artifact_manifest(&compiled).expect("compile SQL policy bundle");
    let mut client = connect_postgres(&database_url).expect("connect PostgreSQL");
    let schema = format!("kernel_draft_only_{}", Uuid::new_v4().simple());
    let principal = format!("draft_only_runtime_{}", Uuid::new_v4().simple());
    client
        .batch_execute(&format!(
            "create schema \"{schema}\"; set search_path to \"{schema}\""
        ))
        .unwrap();
    let mut cleanup = AuthorizationFixtureCleanup::new(&database_url, &schema, &principal);
    client
        .batch_execute(&render_sql_artifact_bundle(&manifest))
        .unwrap();
    let schema_json = serde_json::to_value(&compiled.schema).unwrap();
    client.execute(
        "insert into schema_revision (app_id,customer_id,version,base_schema,customer_overlay,schema,activated_at)
         values ($1,$2,$3,$4,'{}'::jsonb,$4,now())",
        &[&APP_ID, &CUSTOMER_ID, &VERSION, &schema_json],
    ).unwrap();
    client
        .query_one(
            "select kernel_sync_schema_authorization_policy(id) from schema_revision",
            &[],
        )
        .unwrap();
    let runtime_role = scalar(
        &mut client,
        "select kernel_installer_capability_role('runtime')",
    )
    .unwrap();
    client
        .batch_execute(&format!(
            "create role \"{principal}\" nologin;
         grant \"{runtime_role}\" to \"{principal}\";
         grant usage on schema \"{schema}\" to \"{principal}\""
        ))
        .unwrap();
    assert_ok(&call(
        &mut client,
        "kernel_bind_principal_scope",
        json!({"principal_name":principal,"capability":"runtime","app_id":APP_ID,"customer_id":CUSTOMER_ID}),
    ).unwrap());
    let bind = |client: &mut postgres::Client, actor, role, active| {
        client.batch_execute("reset session authorization").unwrap();
        assert_ok(
            &call(
                client,
                "kernel_bind_actor_membership",
                json!({"principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,
                   "actor_id":actor,"actor_kind":"human","role":role,"active":active}),
            )
            .unwrap(),
        );
    };
    let assume = |client: &mut postgres::Client, actor| {
        client.batch_execute(&format!(
            "reset session authorization; set session authorization \"{principal}\"; set kernel.actor_id='{actor}'"
        )).unwrap();
    };
    bind(&mut client, "actor_a", "drafter", true);
    bind(&mut client, "actor_b", "drafter", true);
    assume(&mut client, "actor_a");
    let run =
        |client: &mut postgres::Client, function, request| call(client, function, request).unwrap();
    let denied = |response: Value| {
        assert_eq!(
            response["error"]["code"], "authorization_denied",
            "{response}"
        )
    };
    let item_id = "00000000-0000-0000-0000-000000000101";
    let item = json!({
        "model_id":"work_item","new_record_id":item_id,"effective_start":"2026-01-02",
        "values":{"owner":{"type":"text","value":"actor_a"}}
    });
    let tag = json!({
        "model_id":"work_tag","effective_start":"2026-01-02",
        "values":{"name":{"type":"text","value":"Mixed tag"}}
    });
    let request = |key, mode, writes| {
        json!({
            "app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a",
            "source_kind":"fixture","idempotency_key":key,"mode":mode,"writes":writes
        })
    };
    let mixed = json!([tag.clone(), item]);

    // The unrestricted write is first, so a later denial must roll back the whole apply.
    denied(run(
        &mut client,
        "kernel_apply_change_set",
        request("mixed-direct", "mainline", mixed.clone()),
    ));
    client.batch_execute("reset session authorization").unwrap();
    assert_eq!(
        scalar(&mut client, "select (select count(*) from lookup_version)::text || '/' || (select count(*) from work_item_version)::text").unwrap(),
        "0/0"
    );
    assume(&mut client, "actor_a");
    let draft_request = request("mixed-draft", "draft", mixed);
    let draft = run(
        &mut client,
        "kernel_apply_change_set",
        draft_request.clone(),
    );
    assert_ok(&draft);
    assert_eq!(
        run(
            &mut client,
            "kernel_apply_change_set",
            draft_request.clone()
        ),
        draft
    );
    let draft_id = draft["data"]["id"].as_i64().unwrap();
    let decision = |actor| {
        json!({
            "app_id":APP_ID,"customer_id":CUSTOMER_ID,"change_set_id":draft_id,"actor_id":actor,
            "reason":"Review complete"
        })
    };
    denied(run(
        &mut client,
        "kernel_approve_draft_change_set",
        decision("actor_a"),
    ));
    assume(&mut client, "actor_b");
    denied(run(
        &mut client,
        "kernel_discard_draft_change_set",
        decision("actor_b"),
    ));
    denied(run(
        &mut client,
        "kernel_replace_draft_change_set",
        json!({
            "app_id":APP_ID,"customer_id":CUSTOMER_ID,"change_set_id":draft_id,
            "replacement":{"actor_id":"actor_b","source_kind":"fixture","idempotency_key":"replace-other",
                           "writes":[tag.clone()]}
        }),
    ));
    client.batch_execute("reset session authorization").unwrap();
    let stages: Value = client
        .query_one(
            "select jsonb_build_array(
            (select status from change_set where id=$1),
            (select stage from lookup_version where change_set_id=$1),
            (select stage from work_item_version where change_set_id=$1)
        )",
            &[&draft_id],
        )
        .unwrap()
        .get(0);
    assert_eq!(stages, json!(["draft", "draft", "draft"]));

    bind(&mut client, "actor_a", "publisher", true);
    assume(&mut client, "actor_a");
    assert_ok(&run(
        &mut client,
        "kernel_approve_draft_change_set",
        decision("actor_a"),
    ));
    let mut item_direct = item.clone();
    item_direct["new_record_id"] = json!("00000000-0000-0000-0000-000000000102");
    let item_direct = request("item-direct", "mainline", json!([item_direct]));
    let published_item = run(&mut client, "kernel_apply_change_set", item_direct.clone());
    assert_ok(&published_item);

    // An agent retry from a later run must pass the same live grant check.
    for run_id in ["initial", "resumed"] {
        assert_ok(&run(
            &mut client,
            "kernel_record_agent_run",
            json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a",
                   "run_id":run_id,"agent_identity_id":"sync","execution_profile_id":"batch"}),
        ));
    }
    let mut sync = item_direct.clone();
    sync["writes"][0]["new_record_id"] = json!("00000000-0000-0000-0000-000000000103");
    sync["idempotency_key"] = json!("sync-item");
    sync["source_kind"] = json!("agent");
    sync["source_ref"] = json!("initial");
    let receipt = run(&mut client, "kernel_apply_change_set", sync.clone());
    assert_ok(&receipt);
    sync["source_ref"] = json!("resumed");
    assert_eq!(
        run(&mut client, "kernel_apply_change_set", sync.clone()),
        receipt
    );

    bind(&mut client, "actor_a", "publisher", false);
    assume(&mut client, "actor_a");
    let mut direct_tag = tag;
    direct_tag["values"]["name"]["value"] = json!("Direct tag");
    let direct = request("tag-direct", "mainline", json!([direct_tag]));
    let published = run(&mut client, "kernel_apply_change_set", direct.clone());
    assert_ok(&published);
    assert_eq!(
        run(&mut client, "kernel_apply_change_set", direct),
        published
    );
    denied(run(&mut client, "kernel_apply_change_set", item_direct));
    denied(run(&mut client, "kernel_apply_change_set", sync));
    denied(run(
        &mut client,
        "kernel_approve_draft_change_set",
        decision("actor_a"),
    ));
    let mut revert = decision("actor_a");
    // Isolate the restricted model, then retry this exact revert after re-grant.
    revert["change_set_id"] = published_item["data"]["id"].clone();
    revert["idempotency_key"] = json!("item-revert");
    denied(run(&mut client, "kernel_revert_change_set", revert.clone()));
    assert_eq!(
        run(&mut client, "kernel_apply_change_set", draft_request),
        draft
    );

    for (key, change) in [
        (
            "update",
            json!({"values":{"summary":{"type":"text","value":"Proposed update"}}}),
        ),
        ("delete", json!({"tombstones_record":true})),
    ] {
        let mut write = json!({
            "model_id":"work_item","record_key":{"type":"record_id","value":item_id},
            "effective_start":"2026-01-03"
        });
        write
            .as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());
        let mut draft_request = request(key, "mainline", json!([write]));
        denied(run(
            &mut client,
            "kernel_apply_change_set",
            draft_request.clone(),
        ));
        draft_request["mode"] = json!("draft");
        let staged = run(
            &mut client,
            "kernel_apply_change_set",
            draft_request.clone(),
        );
        assert_ok(&staged);
        let staged_id = staged["data"]["id"].as_i64().unwrap();
        assert_ok(&run(
            &mut client,
            "kernel_update_draft_notes",
            json!({
                "app_id":APP_ID,"customer_id":CUSTOMER_ID,"change_set_id":staged_id,"notes":"My draft"
            }),
        ));
        draft_request["idempotency_key"] = json!(format!("replace-{key}"));
        let replace = json!({
            "app_id":APP_ID,"customer_id":CUSTOMER_ID,"change_set_id":staged_id,
            "replacement":draft_request
        });
        let replaced = run(
            &mut client,
            "kernel_replace_draft_change_set",
            replace.clone(),
        );
        assert_ok(&replaced);
        assert_eq!(
            run(&mut client, "kernel_replace_draft_change_set", replace),
            replaced
        );
        assert_ok(&run(
            &mut client,
            "kernel_discard_draft_change_set",
            json!({
                "app_id":APP_ID,"customer_id":CUSTOMER_ID,"change_set_id":replaced["data"]["id"]
            }),
        ));
    }
    bind(&mut client, "actor_a", "publisher", true);
    assume(&mut client, "actor_a");
    assert_ok(&run(&mut client, "kernel_revert_change_set", revert));
    client.batch_execute("reset session authorization").unwrap();
    cleanup
        .finish()
        .expect("remove isolated draft-only fixture");
}

fn policy_manifest() -> Value {
    json!({
      "app_id":APP_ID,"customer_id":CUSTOMER_ID,"version":VERSION,
      "models":[{"id":"work_item","kind":"entity","label":"Work item","fields":[
        {"id":"owner","label":"Owner","type":"text","required":true},
        {"id":"summary","label":"Summary","type":"text"},
        {"id":"tag","label":"Tag","type":"relation","target_model":"work_tag"}
      ]},{"id":"work_tag","kind":"lookup","label":"Work tag","display_field_id":"name","fields":[
        {"id":"name","label":"Name","type":"text","required":true}
      ]}],
      "authorization":{"roles":[{"id":"reviewer"},{"id":"summary_only"},{"id":"create_only"},{"id":"update_all"}],"grants":[{
        "role":"reviewer","model":"work_item","operations":["read","create","update","delete"],
        "write_fields":["owner","summary","tag"],
        "read_fields":["owner","summary","tag","$id","$version","$effectiveStart","$effectiveEnd","$metadata"],
        "record":{"kind":"actor_equals_field","field":"owner"}
      },{
        "role":"reviewer","model":"work_tag","operations":["read","create"],
        "read_fields":["$id","name"],
        "write_fields":["name"],
        "record":{"kind":"all"}
      },{
        "role":"summary_only","model":"work_item","operations":["read","create"],
        "read_fields":["$id","summary"],
        "write_fields":["summary"],
        "record":{"kind":"actor_equals_field","field":"owner"}
      },{
        "role":"create_only","model":"work_item","operations":["read","create"],
        "read_fields":["$id","owner","summary","tag"],
        "write_fields":["owner","summary","tag"],
        "record":{"kind":"actor_equals_field","field":"owner"}
      },{
        "role":"update_all","model":"work_item","operations":["read","update","delete"],
        "read_fields":["$id","owner","summary"],
        "write_fields":["owner","summary"],
        "record":{"kind":"all"}
      }]}
    })
}

fn call(client: &mut postgres::Client, function: &str, request: Value) -> Result<Value, String> {
    client
        .query_one(&format!("select {function}($1::jsonb)"), &[&request])
        .map(|row| row.get(0))
        .map_err(|error| format!("{function}: {error:?}"))
}

fn scalar(client: &mut postgres::Client, sql: &str) -> Result<String, String> {
    client
        .query_one(sql, &[])
        .map(|row| row.get(0))
        .map_err(|error| error.to_string())
}

fn assert_ok(value: &Value) {
    assert_eq!(value["ok"], true, "{value}");
}

fn test_database_url() -> Option<String> {
    match env::var("KERNEL_TEST_DATABASE_URL") {
        Ok(database_url) => Some(database_url),
        Err(env::VarError::NotPresent) => {
            eprintln!("skipping PostgreSQL test: KERNEL_TEST_DATABASE_URL is absent");
            None
        }
        Err(error) => panic!("read KERNEL_TEST_DATABASE_URL: {error}"),
    }
}
