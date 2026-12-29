mod support;
use std::env;
use support::connect_postgres;

use schema_compiler::{
    compile_manifest_json, compile_sql_artifact_manifest, render_sql_artifact_bundle,
};
use serde_json::{json, Value};
use support::GeneratedSqlFunction;
use uuid::Uuid;

const APP_ID: &str = "policy_history_fixture";
const CUSTOMER_ID: &str = "tenant_a";
const VERSION: &str = "policy-history-v1";

struct AuthorizationFixtureCleanup {
    database_url: String,
    schema: String,
    principal: String,
    /// A role this fixture granted to the session user, revoked on cleanup.
    granted_role: Option<String>,
    complete: bool,
}

impl AuthorizationFixtureCleanup {
    fn new(database_url: &str, schema: &str, principal: &str) -> Self {
        Self {
            database_url: database_url.to_owned(),
            schema: schema.to_owned(),
            principal: principal.to_owned(),
            granted_role: None,
            complete: false,
        }
    }

    /// Grants `role` to the session user, remembering to revoke it on
    /// cleanup only when this fixture added the membership.
    fn grant_to_session_user(
        &mut self,
        client: &mut postgres::Client,
        role: &str,
    ) -> Result<(), String> {
        let existed: bool = client
            .query_one(
                "select exists (select 1 from pg_auth_members membership \
                 join pg_roles granted on granted.oid = membership.roleid \
                 join pg_roles member on member.oid = membership.member \
                 where granted.rolname = $1 and member.rolname = session_user)",
                &[&role],
            )
            .map_err(|error| format!("read session role membership: {error}"))?
            .get(0);
        client
            .batch_execute(&format!("grant \"{role}\" to session_user"))
            .map_err(|error| format!("grant {role} to session user: {error}"))?;
        if !existed {
            self.granted_role = Some(role.to_owned());
        }
        Ok(())
    }

    fn finish(&mut self) -> Result<(), String> {
        if self.complete {
            return Ok(());
        }
        let mut cleanup = connect_postgres(&self.database_url)
            .map_err(|error| format!("connect cleanup PostgreSQL: {error}"))?;
        cleanup
            .batch_execute(&format!(
                r#"
                rollback;
                reset role;
                reset session authorization;
                set search_path to public;
                {}
                drop schema if exists "{}" cascade;
                drop role if exists "{}";
                "#,
                self.granted_role
                    .as_ref()
                    .map(|role| format!("revoke \"{role}\" from session_user;"))
                    .unwrap_or_default(),
                self.schema,
                self.principal,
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
fn policy_enabled_history_requires_history_grant_and_current_membership_for_every_temporal_image() {
    let Some(database_url) = test_database_url() else {
        return;
    };
    let compiled =
        compile_manifest_json(&policy_manifest().to_string()).expect("compile policy manifest");
    let manifest = compile_sql_artifact_manifest(&compiled).expect("compile SQL policy bundle");
    let mut client = connect_postgres(&database_url).expect("connect PostgreSQL");
    let schema = format!("kernel_policy_query_{}", Uuid::new_v4().simple());
    let principal = format!("policy_runtime_{}", Uuid::new_v4().simple());
    client
        .batch_execute(&format!(
            "create schema \"{schema}\"; set search_path to \"{schema}\""
        ))
        .expect("create isolated policy schema");

    let mut cleanup = AuthorizationFixtureCleanup::new(&database_url, &schema, &principal);

    let result = (|| -> Result<(), String> {
        client
            .batch_execute(&render_sql_artifact_bundle(&manifest))
            .map_err(|error| format!("install policy bundle: {error}"))?;
        let installer_runtime_role = scalar(
            &mut client,
            "select kernel_installer_capability_role('runtime')",
        )?;
        cleanup.grant_to_session_user(&mut client, &installer_runtime_role)?;

        let mut schema_json = serde_json::to_value(&compiled.schema).expect("serialize schema");
        // A tenant custom field no grant names: unqualified history omits it.
        schema_json["custom_fields"] = json!([{
            "id":"work_item_priority","model_id":"work_item","field_id":"priority",
            "label":"Priority","type":"text","target_model_id":null,"option_set":[],
            "archived_at":null,"origin":"tenant","management":"tenant_managed","lifecycle":"active"
        }]);
        let revision_id: i64 = client
            .query_one(
                "insert into schema_revision (app_id,customer_id,version,base_schema,customer_overlay,schema,activated_at) values ($1,$2,$3,$4,'{}'::jsonb,$4,now()) returning id",
                &[&APP_ID, &CUSTOMER_ID, &VERSION, &schema_json],
            )
            .map_err(|error| format!("insert active policy revision: {error}"))?
        .get(0);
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
                  actor_id, source_kind, source_ref, notes, created_order, applied_order, applied_at
                ) values ('{APP_ID}', '{CUSTOMER_ID}', {revision_id}, 'mainline', 'mainline',
                  'importer', 'fixture', 'seed.csv', 'private note', 1, 1, now());
                insert into work_item_record (id,app_id,customer_id) values
                  ('00000000-0000-0000-0000-000000000001','{APP_ID}','{CUSTOMER_ID}'),
                  ('00000000-0000-0000-0000-000000000002','{APP_ID}','{CUSTOMER_ID}');
                insert into work_item_version (
                  id,record_id,app_id,customer_id,stage,effective_start,change_set_id,applied_at,owner,summary,custom_fields
                ) values
                  ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001','{APP_ID}','{CUSTOMER_ID}','mainline','2026-01-01',1,now(),'actor_a','mine',
                   '[{{"field_id":"priority","type":"text","value":"high"}}]'::jsonb);
                "#
            ))
            .map_err(|error| format!("seed policy query records: {error}"))?;

        let runtime_role = scalar(
            &mut client,
            "select kernel_installer_capability_role('runtime')",
        )?;
        client
            .batch_execute(&format!(
                r#"create role "{principal}" nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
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
            json!({"actor_kind":"human","principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","role":"reviewer"}),
        )?);

        client
            .batch_execute(&format!(
                r#"set session authorization "{principal}";
                   set kernel.actor_id = 'actor_a'"#
            ))
            .map_err(|error| format!("assume restricted policy principal: {error}"))?;
        for (function, request) in [
            (
                "kernel_read_visible_records",
                json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"model_id":"work_item","as_of":"2026-01-01","fields":["summary"]}),
            ),
            (
                "kernel_lookup_list",
                json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"model_id":"work_item"}),
            ),
        ] {
            let rejected = call(&mut client, function, request)?;
            assert_eq!(rejected["ok"], false, "{function}: {rejected}");
            assert_eq!(
                rejected["error"]["code"], "unsupported_capability",
                "{function}: {rejected}"
            );
        }

        let initial_history = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":"00000000-0000-0000-0000-000000000001","field_id":"summary"}),
        )?;
        assert_ok(&initial_history);
        assert_eq!(initial_history["data"].as_array().map(Vec::len), Some(1));
        let attributed = &initial_history["data"][0];
        assert_eq!(attributed["source_kind"], "fixture", "{attributed}");
        assert_eq!(attributed["source_ref"], "seed.csv", "{attributed}");
        assert!(attributed["applied_at"].is_string(), "{attributed}");
        assert_eq!(attributed["tombstones_record"], false, "{attributed}");
        assert_eq!(
            attributed["actor_id"],
            Value::Null,
            "a declared policy withholds the actor: {attributed}"
        );
        assert_eq!(
            attributed["notes"],
            Value::Null,
            "a declared policy withholds notes: {attributed}"
        );

        let changes_request = json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"model_id":"work_item",
            "record_id":"00000000-0000-0000-0000-000000000001","field_id":"summary","changes_only":true,"limit":1});
        let changes = call(&mut client, "kernel_field_history", changes_request.clone())?;
        assert_ok(&changes);
        let origin = &changes["data"]["origin"];
        assert_eq!(origin["source_ref"], "seed.csv");
        assert_eq!(origin["actor_id"], Value::Null);
        assert_eq!(origin["notes"], Value::Null);
        assert_eq!(changes["data"]["changes"], json!([origin]));

        let draft_history = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":"00000000-0000-0000-0000-000000000001","field_id":"summary","stages":["draft"]}),
        )?;
        assert_eq!(
            draft_history["error"]["code"], "unsupported_capability",
            "{draft_history}"
        );
        let whole_history = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":"00000000-0000-0000-0000-000000000001"}),
        )?;
        assert_ok(&whole_history);
        let whole_fields: Vec<_> = whole_history["data"]
            .as_array()
            .expect("whole history entries")
            .iter()
            .map(|entry| entry["field_id"].as_str().unwrap_or_default().to_string())
            .collect();
        assert_eq!(
            whole_fields,
            vec!["summary".to_string()],
            "unqualified history leaves out ungranted declared and custom fields: {whole_history}"
        );

        let field_grant_denied = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":"00000000-0000-0000-0000-000000000001","field_id":"owner"}),
        )?;
        assert_eq!(field_grant_denied["ok"], false, "{field_grant_denied}");
        assert_eq!(field_grant_denied["error"]["code"], "authorization_denied");
        // A bound actor missing a field grant is told so, not that its tenant
        // binding failed.
        assert_eq!(
            field_grant_denied["error"]["details"][0]["code"], "grant_not_authorized",
            "{field_grant_denied}"
        );

        client
            .batch_execute("reset session authorization")
            .map_err(|error| error.to_string())?;
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"actor_kind":"human","principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","role":"owner_reader"}),
        )?);
        client
            .batch_execute(&format!(
                "set session authorization \"{principal}\"; set kernel.actor_id='actor_a'"
            ))
            .map_err(|error| error.to_string())?;
        let whole_history_allowed = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":"00000000-0000-0000-0000-000000000001"}),
        )?;
        assert_ok(&whole_history_allowed);
        assert_eq!(
            whole_history_allowed["data"].as_array().map(Vec::len),
            Some(2),
            "per-row matching grants jointly authorize both declared fields"
        );
        let custom_denied = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":"00000000-0000-0000-0000-000000000001","field_id":"priority"}),
        )?;
        assert_eq!(
            custom_denied["error"]["code"], "authorization_denied",
            "an explicit ungranted custom field still fails: {custom_denied}"
        );

        client.batch_execute(&format!(
            r#"
            reset session authorization;
            update work_item_version
            set effective_end='2026-01-31'
            where id='00000000-0000-0000-0000-000000000011';
            insert into change_set (
              app_id, customer_id, schema_revision_id, created_with_mode, status,
              source_kind, created_order, applied_order, applied_at
            ) values ('{APP_ID}', '{CUSTOMER_ID}', {revision_id}, 'mainline', 'mainline', 'fixture', 2, 2, now());
            insert into work_item_version (
              id,record_id,app_id,customer_id,stage,effective_start,change_set_id,applied_at,owner,summary
            ) values (
              '00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000001',
              '{APP_ID}','{CUSTOMER_ID}','mainline','2026-02-01',2,now(),'actor_b','transferred'
            );
            set session authorization "{principal}";
            set kernel.actor_id = 'actor_a';
            "#
        )).map_err(|error| format!("seed transferred history image: {error}"))?;
        let mixed_history = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":"00000000-0000-0000-0000-000000000001","field_id":"summary"}),
        )?;
        assert_eq!(mixed_history["ok"], false, "{mixed_history}");
        assert_eq!(mixed_history["error"]["code"], "authorization_denied");
        assert!(mixed_history.get("data").is_none(), "{mixed_history}");
        let denied_changes = call(&mut client, "kernel_field_history", changes_request)?;
        assert_eq!(denied_changes["error"]["code"], "authorization_denied");
        assert!(denied_changes.get("data").is_none());
        let mixed_whole_history = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":"00000000-0000-0000-0000-000000000001"}),
        )?;
        assert_eq!(
            mixed_whole_history["error"]["code"], "authorization_denied",
            "field omission never hides a snapshot no record grant covers: {mixed_whole_history}"
        );

        client.batch_execute(&format!(
            r#"reset session authorization;
               update kernel_actor_membership set active=false
               where principal_name='{principal}'::name and app_id='{APP_ID}' and customer_id='{CUSTOMER_ID}' and actor_id='actor_a';
               set session authorization "{principal}";
               set kernel.actor_id = 'actor_a'"#
        )).map_err(|error| format!("revoke current history membership: {error}"))?;
        let revoked_history = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":"00000000-0000-0000-0000-000000000001","field_id":"summary"}),
        )?;
        assert_eq!(revoked_history["ok"], false, "{revoked_history}");
        assert_eq!(revoked_history["error"]["code"], "authorization_denied");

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
fn unqualified_policy_history_marks_unreadable_fields_withheld_and_keeps_every_snapshot() {
    let Some(database_url) = test_database_url() else {
        return;
    };
    let app_id = "withheld_history_fixture";
    let version = "withheld-history-v1";
    // A model-wide history grant that reads no field, plus an owner-conditioned
    // grant that reads salary: only the owner's snapshots reveal salary.
    let authored = json!({
      "app_id":app_id,"customer_id":CUSTOMER_ID,"version":version,
      "models":[{"id":"pay_record","kind":"entity","label":"Pay record","fields":[
        {"id":"owner","label":"Owner","type":"text","required":true},
        {"id":"salary","label":"Salary","type":"text"}
      ]}],
      "authorization":{"roles":[{"id":"viewer"}],"grants":[{
        "role":"viewer","model":"pay_record","operations":["history"],
        "read_fields":[],
        "record":{"kind":"all"}
      },{
        "role":"viewer","model":"pay_record","operations":["history"],
        "read_fields":["salary"],
        "record":{"kind":"actor_equals_field","field":"owner"}
      }]}
    });
    let compiled = compile_manifest_json(&authored.to_string()).expect("compile withheld manifest");
    let manifest = compile_sql_artifact_manifest(&compiled).expect("compile withheld bundle");
    let mut client = connect_postgres(&database_url).expect("connect PostgreSQL");
    let schema = format!("kernel_withheld_history_{}", Uuid::new_v4().simple());
    let principal = format!("withheld_runtime_{}", Uuid::new_v4().simple());
    client
        .batch_execute(&format!(
            "create schema \"{schema}\"; set search_path to \"{schema}\""
        ))
        .expect("create isolated withheld schema");
    let mut cleanup = AuthorizationFixtureCleanup::new(&database_url, &schema, &principal);

    let result = (|| -> Result<(), String> {
        client
            .batch_execute(&render_sql_artifact_bundle(&manifest))
            .map_err(|error| format!("install withheld bundle: {error}"))?;
        let runtime_role = scalar(
            &mut client,
            "select kernel_installer_capability_role('runtime')",
        )?;
        cleanup.grant_to_session_user(&mut client, &runtime_role)?;
        let schema_json = serde_json::to_value(&compiled.schema).expect("serialize schema");
        let revision_id: i64 = client
            .query_one(
                "insert into schema_revision (app_id,customer_id,version,base_schema,customer_overlay,schema,activated_at) values ($1,$2,$3,$4,'{}'::jsonb,$4,now()) returning id",
                &[&app_id, &CUSTOMER_ID, &version, &schema_json],
            )
            .map_err(|error| format!("insert active revision: {error}"))?
            .get(0);
        client
            .execute(
                "select kernel_sync_schema_authorization_policy(id) from schema_revision where app_id=$1 and customer_id=$2 and version=$3",
                &[&app_id, &CUSTOMER_ID, &version],
            )
            .map_err(|error| format!("snapshot policy: {error}"))?;
        client
            .batch_execute(&format!(
                r#"
                insert into change_set (
                  app_id, customer_id, schema_revision_id, created_with_mode, status,
                  actor_id, source_kind, notes, created_order, applied_order, applied_at
                ) values
                  ('{app_id}', '{CUSTOMER_ID}', {revision_id}, 'mainline', 'mainline', 'hr', 'import', 'jan', 1, 1, now()),
                  ('{app_id}', '{CUSTOMER_ID}', {revision_id}, 'mainline', 'mainline', 'hr', 'import', 'feb', 2, 2, now()),
                  ('{app_id}', '{CUSTOMER_ID}', {revision_id}, 'mainline', 'mainline', 'hr', 'import', 'mar', 3, 3, now());
                insert into pay_record_record (id,app_id,customer_id) values
                  ('20000000-0000-0000-0000-000000000001','{app_id}','{CUSTOMER_ID}');
                insert into pay_record_version (
                  id,record_id,app_id,customer_id,stage,effective_start,effective_end,change_set_id,applied_at,owner,salary
                ) select ('20000000-0000-0000-0000-00000000001' || n)::uuid, '20000000-0000-0000-0000-000000000001'::uuid,
                    '{app_id}', '{CUSTOMER_ID}', 'mainline', start_date, end_date, cs.id, now(), owner, salary
                  from (values
                    (1, date '2026-01-01', date '2026-01-31', 'actor_a', '100'),
                    (2, date '2026-02-01', date '2026-02-28', 'actor_b', '200'),
                    (3, date '2026-03-01', null::date, 'actor_a', '300')
                  ) snapshot(n, start_date, end_date, owner, salary)
                  join change_set cs on cs.app_id = '{app_id}' and cs.applied_order = snapshot.n;
                "#
            ))
            .map_err(|error| format!("seed withheld history: {error}"))?;
        client
            .batch_execute(&format!(
                r#"create role "{principal}" nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
                   grant "{runtime_role}" to "{principal}";
                   grant usage on schema "{schema}" to "{principal}""#
            ))
            .map_err(|error| format!("create restricted role: {error}"))?;
        assert_ok(&call(
            &mut client,
            "kernel_bind_principal_scope",
            json!({"principal_name":principal,"capability":"runtime","app_id":app_id,"customer_id":CUSTOMER_ID}),
        )?);
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"actor_kind":"human","principal_name":principal,"app_id":app_id,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","role":"viewer"}),
        )?);
        client
            .batch_execute(&format!(
                "set session authorization \"{principal}\"; set kernel.actor_id = 'actor_a'"
            ))
            .map_err(|error| format!("assume restricted principal: {error}"))?;

        let history = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":app_id,"customer_id":CUSTOMER_ID,"model_id":"pay_record","record_id":"20000000-0000-0000-0000-000000000001"}),
        )?;
        assert_ok(&history);
        let entries = history["data"].as_array().expect("history entries");
        let observed: Vec<_> = entries
            .iter()
            .map(|entry| {
                (
                    entry["effective_start"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string(),
                    entry["field_id"].as_str().unwrap_or_default().to_string(),
                    entry["withheld"].clone(),
                    entry["value"].clone(),
                )
            })
            .collect();
        assert_eq!(
            observed,
            vec![
                (
                    "2026-01-01".into(),
                    "salary".into(),
                    json!(false),
                    json!({"type":"text","value":"100"})
                ),
                (
                    "2026-02-01".into(),
                    "salary".into(),
                    json!(true),
                    Value::Null
                ),
                (
                    "2026-03-01".into(),
                    "salary".into(),
                    json!(false),
                    json!({"type":"text","value":"300"})
                ),
            ],
            "the February boundary stays, with salary withheld and no value: {history}"
        );
        let february = &entries[1];
        assert!(february.get("enum_value").is_none(), "{february}");
        assert_eq!(february["source_kind"], "import", "{february}");
        assert_eq!(february["notes"], Value::Null, "{february}");
        assert!(
            !history.to_string().contains("\"200\""),
            "a withheld value never leaves the database: {history}"
        );

        // An explicit request for the field still fails on the unreadable snapshot.
        let explicit = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":app_id,"customer_id":CUSTOMER_ID,"model_id":"pay_record","record_id":"20000000-0000-0000-0000-000000000001","field_id":"salary"}),
        )?;
        assert_eq!(
            explicit["error"]["code"], "authorization_denied",
            "{explicit}"
        );
        Ok(())
    })();

    match result {
        Ok(()) => cleanup.finish().expect("remove withheld fixture"),
        Err(error) => {
            if let Err(cleanup_error) = cleanup.finish() {
                eprintln!("withheld fixture cleanup after test failure: {cleanup_error}");
            }
            panic!("withheld history behavior: {error}");
        }
    }
}

#[test]
fn history_metadata_grants_disclose_actor_id_and_notes_independently_per_snapshot() {
    let Some(database_url) = test_database_url() else {
        return;
    };
    let app_id = "history_metadata_fixture";
    let version = "history-metadata-v1";
    let record_id = "30000000-0000-0000-0000-000000000001";
    let authored = json!({
      "app_id": app_id, "customer_id": CUSTOMER_ID, "version": version,
      "models": [{
        "id": "work_item", "kind": "entity", "label": "Work item",
        "extensions": {
          "record_metadata": {
            "max_bytes": 1024, "max_depth": 4, "max_keys": 16,
            "max_key_bytes": 64, "max_scalar_bytes": 256, "max_array_items": 16
          }
        },
        "fields": [
          {"id": "owner", "label": "Owner", "type": "text", "required": true},
          {"id": "summary", "label": "Summary", "type": "text"}
        ]
      }],
      "authorization": {
        "roles": [
          {"id": "base_history"},
          {"id": "actor_all"},
          {"id": "notes_all"},
          {"id": "actor_owned"},
          {"id": "notes_owned"},
          {"id": "diff_reader"},
          {"id": "combined_read_history"}
        ],
        "grants": [
          {
            "role": "base_history", "model": "work_item", "operations": ["history"],
            "read_fields": ["summary", "$metadata"],
            "record": {"kind": "all"}
          },
          {
            "role": "actor_all", "model": "work_item", "operations": ["history"],
            "read_fields": ["$historyActorId"],
            "record": {"kind": "all"}
          },
          {
            "role": "notes_all", "model": "work_item", "operations": ["history"],
            "read_fields": ["$historyNotes"],
            "record": {"kind": "all"}
          },
          {
            "role": "actor_owned", "model": "work_item", "operations": ["history"],
            "read_fields": ["$historyActorId"],
            "record": {"kind": "actor_equals_field", "field": "owner"}
          },
          {
            "role": "notes_owned", "model": "work_item", "operations": ["history"],
            "read_fields": ["$historyNotes"],
            "record": {"kind": "actor_equals_field", "field": "owner"}
          },
          {
            "role": "diff_reader", "model": "work_item", "operations": ["read"],
            "read_fields": ["$id", "owner", "summary", "$metadata"],
            "record": {"kind": "all"}
          },
          {
            "role": "combined_read_history", "model": "work_item", "operations": ["read", "history"],
            "read_fields": ["$id", "owner", "summary", "$metadata", "$historyActorId", "$historyNotes"],
            "record": {"kind": "all"}
          }
        ]
      }
    });
    let compiled = compile_manifest_json(&authored.to_string()).expect("compile metadata manifest");
    let manifest = compile_sql_artifact_manifest(&compiled).expect("compile metadata bundle");
    let mut client = connect_postgres(&database_url).expect("connect PostgreSQL");
    let schema = format!("kernel_history_meta_{}", Uuid::new_v4().simple());
    let principal = format!("history_meta_runtime_{}", Uuid::new_v4().simple());
    client
        .batch_execute(&format!(
            "create schema \"{schema}\"; set search_path to \"{schema}\""
        ))
        .expect("create isolated history metadata schema");
    let mut cleanup = AuthorizationFixtureCleanup::new(&database_url, &schema, &principal);

    let result = (|| -> Result<(), String> {
        client
            .batch_execute(&render_sql_artifact_bundle(&manifest))
            .map_err(|error| format!("install history metadata bundle: {error}"))?;
        let runtime_role = scalar(
            &mut client,
            "select kernel_installer_capability_role('runtime')",
        )?;
        cleanup.grant_to_session_user(&mut client, &runtime_role)?;
        let schema_json = serde_json::to_value(&compiled.schema).expect("serialize schema");
        let revision_id: i64 = client
            .query_one(
                "insert into schema_revision (app_id,customer_id,version,base_schema,customer_overlay,schema,activated_at) values ($1,$2,$3,$4,'{}'::jsonb,$4,now()) returning id",
                &[&app_id, &CUSTOMER_ID, &version, &schema_json],
            )
            .map_err(|error| format!("insert active revision: {error}"))?
            .get(0);
        client
            .execute(
                "select kernel_sync_schema_authorization_policy(id) from schema_revision where app_id=$1 and customer_id=$2 and version=$3",
                &[&app_id, &CUSTOMER_ID, &version],
            )
            .map_err(|error| format!("snapshot policy: {error}"))?;
        client
            .batch_execute(&format!(
                r#"
                insert into change_set (
                  app_id, customer_id, schema_revision_id, created_with_mode, status,
                  actor_id, source_kind, source_ref, notes, created_order, applied_order, applied_at
                ) values
                  ('{app_id}', '{CUSTOMER_ID}', {revision_id}, 'mainline', 'mainline',
                   'original_author_1', 'ui', 'batch-1', 'whole changeset note 1', 1, 1, now()),
                  ('{app_id}', '{CUSTOMER_ID}', {revision_id}, 'mainline', 'mainline',
                   'original_author_2', 'import', 'batch-2.csv', 'whole changeset note 2', 2, 2, now()),
                  ('{app_id}', '{CUSTOMER_ID}', {revision_id}, 'mainline', 'mainline',
                   'original_author_3', 'ui', 'batch-3', 'reverted original note', 3, 3, now());
                insert into agent_run (
                  app_id, customer_id, run_id, schema_revision_id, actor_id, agent_identity_id, execution_profile_id
                ) values ('{app_id}', '{CUSTOMER_ID}', 'run:review-1', {revision_id}, 'bound_reviewer', 'review-agent', 'test');
                update change_set
                set created_with_mode = 'draft', decision_outcome = 'approved', decided_at = '2026-02-01T00:00:00Z',
                    decided_by_actor_id = 'bound_reviewer', decision_agent_run_id = 'run:review-1'
                where app_id = '{app_id}' and applied_order = 2;
                insert into change_set (
                  app_id, customer_id, schema_revision_id, created_with_mode, status,
                  actor_id, source_kind, source_ref, notes, created_order, applied_order, applied_at
                ) select '{app_id}', '{CUSTOMER_ID}', {revision_id}, 'mainline', 'mainline',
                  'reverter_approver', 'revert', cs.id::text, 'revert reason', 4, 4, now()
                  from change_set cs where cs.app_id = '{app_id}' and cs.applied_order = 3;
                insert into work_item_record (id,app_id,customer_id) values
                  ('{record_id}','{app_id}','{CUSTOMER_ID}');
                insert into work_item_version (
                  id,record_id,app_id,customer_id,stage,effective_start,effective_end,change_set_id,applied_at,owner,summary,metadata
                ) select ('30000000-0000-0000-0000-00000000001' || n)::uuid, '{record_id}'::uuid,
                    '{app_id}', '{CUSTOMER_ID}', stage, start_date, end_date, cs.id,
                    case when stage = 'mainline' then now() else null end, owner, summary, meta::jsonb
                  from (values
                    (1, 'mainline', date '2026-01-01', date '2026-01-31', 'actor_a', 'first', '{{"tag":"v1"}}'),
                    (2, 'mainline', date '2026-02-01', date '2026-02-28', 'actor_b', 'second', '{{"tag":"v2"}}'),
                    (3, 'reverted', date '2026-03-01', null::date, 'actor_a', 'third', '{{"tag":"v3"}}')
                  ) snapshot(n, stage, start_date, end_date, owner, summary, meta)
                  join change_set cs on cs.app_id = '{app_id}' and cs.applied_order = snapshot.n;
                create role "{principal}" nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
                grant "{runtime_role}" to "{principal}";
                grant usage on schema "{schema}" to "{principal}";
                "#
            ))
            .map_err(|error| format!("seed history metadata fixture: {error}"))?;
        let revert_cs_id: i64 = client
            .query_one(
                "select id from change_set where app_id = $1 and applied_order = 4",
                &[&app_id],
            )
            .map_err(|error| format!("read revert change set id: {error}"))?
            .get(0);
        let approved_id: i64 = client
            .query_one(
                "select id from change_set where app_id = $1 and applied_order = 2",
                &[&app_id],
            )
            .map_err(|error| format!("read approved change set id: {error}"))?
            .get(0);
        assert_ok(&call(
            &mut client,
            "kernel_bind_principal_scope",
            json!({"principal_name":principal,"capability":"runtime","app_id":app_id,"customer_id":CUSTOMER_ID}),
        )?);

        let bind_role = |client: &mut postgres::Client,
                         actor_id: &str,
                         role: &str,
                         active: bool|
         -> Result<(), String> {
            client
                .batch_execute("reset session authorization")
                .map_err(|error| error.to_string())?;
            assert_ok(&call(
                client,
                "kernel_bind_actor_membership",
                json!({
                    "actor_kind": "human", "principal_name": principal,
                    "app_id": app_id, "customer_id": CUSTOMER_ID,
                    "actor_id": actor_id, "role": role, "active": active
                }),
            )?);
            Ok(())
        };
        let assume_actor = |client: &mut postgres::Client, actor_id: &str| -> Result<(), String> {
            client
                .batch_execute(&format!(
                    "set session authorization \"{principal}\"; set kernel.actor_id = '{actor_id}'"
                ))
                .map_err(|error| error.to_string())
        };
        let project_attribution = |response: &Value| -> Vec<(String, Value, Value, Value)> {
            response["data"]
                .as_array()
                .expect("history entries")
                .iter()
                .map(|entry| {
                    (
                        entry["effective_start"]
                            .as_str()
                            .unwrap_or_default()
                            .to_string(),
                        entry["actor_id"].clone(),
                        entry["notes"].clone(),
                        entry["reverted_by"].clone(),
                    )
                })
                .collect()
        };

        // 1. Base history grant without $historyActorId or $historyNotes keeps both withheld.
        bind_role(&mut client, "actor_base", "base_history", true)?;
        assume_actor(&mut client, "actor_base")?;
        for request in [
            json!({"app_id":app_id,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":record_id}),
            json!({"app_id":app_id,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":record_id,"field_id":"summary"}),
            json!({"app_id":app_id,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":record_id,"field_id":"__record_metadata"}),
        ] {
            let response = call(&mut client, "kernel_field_history", request)?;
            assert_ok(&response);
            assert_eq!(
                project_attribution(&response),
                vec![
                    ("2026-01-01".into(), Value::Null, Value::Null, Value::Null),
                    ("2026-02-01".into(), Value::Null, Value::Null, Value::Null),
                    (
                        "2026-03-01".into(),
                        Value::Null,
                        Value::Null,
                        json!(revert_cs_id)
                    ),
                ],
                "undeclared grants withhold actor_id and notes: {response}"
            );
            assert_eq!(response["data"][0]["source_kind"], "ui");
            assert_eq!(response["data"][0]["source_ref"], "batch-1");
        }

        // 2. Opting into $historyActorId alone discloses original author only; notes remain null.
        bind_role(&mut client, "actor_id_only", "base_history", true)?;
        bind_role(&mut client, "actor_id_only", "actor_all", true)?;
        assume_actor(&mut client, "actor_id_only")?;
        for request in [
            json!({"app_id":app_id,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":record_id}),
            json!({"app_id":app_id,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":record_id,"field_id":"__record_metadata"}),
        ] {
            let response = call(&mut client, "kernel_field_history", request)?;
            assert_ok(&response);
            assert_eq!(
                project_attribution(&response),
                vec![
                    ("2026-01-01".into(), json!("original_author_1"), Value::Null, Value::Null),
                    ("2026-02-01".into(), json!("original_author_2"), Value::Null, Value::Null),
                    ("2026-03-01".into(), json!("original_author_3"), Value::Null, json!(revert_cs_id)),
                ],
                "$historyActorId discloses original author (not reverter/approver) while notes stay withheld: {response}"
            );
            assert!(!response.to_string().contains("reverter_approver"));
            assert!(!response.to_string().contains("whole changeset note"));
        }

        // 3. Opting into $historyNotes alone discloses whole change-set notes only; actor_id remains null.
        bind_role(&mut client, "notes_only", "base_history", true)?;
        bind_role(&mut client, "notes_only", "notes_all", true)?;
        assume_actor(&mut client, "notes_only")?;
        let notes_response = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":app_id,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":record_id}),
        )?;
        assert_ok(&notes_response);
        assert_eq!(
            project_attribution(&notes_response),
            vec![
                ("2026-01-01".into(), Value::Null, json!("whole changeset note 1"), Value::Null),
                ("2026-02-01".into(), Value::Null, json!("whole changeset note 2"), Value::Null),
                ("2026-03-01".into(), Value::Null, json!("reverted original note"), json!(revert_cs_id)),
            ],
            "$historyNotes discloses whole change-set notes while actor_id stays withheld: {notes_response}"
        );
        assert!(!notes_response.to_string().contains("original_author_"));
        assert!(!notes_response.to_string().contains("revert reason"));

        // 4. Both capabilities compose across roles, and revoking one immediately withholds only that capability.
        bind_role(&mut client, "actor_id_only", "notes_all", true)?;
        assume_actor(&mut client, "actor_id_only")?;
        let both_response = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":app_id,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":record_id}),
        )?;
        assert_ok(&both_response);
        assert_eq!(
            project_attribution(&both_response),
            vec![
                (
                    "2026-01-01".into(),
                    json!("original_author_1"),
                    json!("whole changeset note 1"),
                    Value::Null
                ),
                (
                    "2026-02-01".into(),
                    json!("original_author_2"),
                    json!("whole changeset note 2"),
                    Value::Null
                ),
                (
                    "2026-03-01".into(),
                    json!("original_author_3"),
                    json!("reverted original note"),
                    json!(revert_cs_id)
                ),
            ],
            "holding both grants discloses both actor_id and notes: {both_response}"
        );
        bind_role(&mut client, "actor_id_only", "notes_all", false)?;
        assume_actor(&mut client, "actor_id_only")?;
        let after_revoke = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":app_id,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":record_id}),
        )?;
        assert_ok(&after_revoke);
        assert_eq!(
            project_attribution(&after_revoke),
            vec![
                ("2026-01-01".into(), json!("original_author_1"), Value::Null, Value::Null),
                ("2026-02-01".into(), json!("original_author_2"), Value::Null, Value::Null),
                ("2026-03-01".into(), json!("original_author_3"), Value::Null, json!(revert_cs_id)),
            ],
            "revoking notes_all immediately re-withholds notes while preserving actor_id: {after_revoke}"
        );

        // 5. Record predicates (actor_equals_field) scope $historyActorId and $historyNotes per snapshot.
        bind_role(&mut client, "actor_a", "base_history", true)?;
        bind_role(&mut client, "actor_a", "actor_owned", true)?;
        bind_role(&mut client, "actor_a", "notes_owned", true)?;
        assume_actor(&mut client, "actor_a")?;
        let owned_response = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":app_id,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":record_id}),
        )?;
        assert_ok(&owned_response);
        assert_eq!(
            project_attribution(&owned_response),
            vec![
                ("2026-01-01".into(), json!("original_author_1"), json!("whole changeset note 1"), Value::Null),
                ("2026-02-01".into(), Value::Null, Value::Null, Value::Null),
                ("2026-03-01".into(), json!("original_author_3"), json!("reverted original note"), json!(revert_cs_id)),
            ],
            "owner-scoped history metadata grants disclose only on snapshots matching actor_equals_field: {owned_response}"
        );

        // Mixing all-snapshot $historyActorId with owner-scoped $historyNotes evaluates each independently per snapshot.
        bind_role(&mut client, "actor_a", "actor_all", true)?;
        assume_actor(&mut client, "actor_a")?;
        let mixed_scope_response = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":app_id,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":record_id}),
        )?;
        assert_ok(&mixed_scope_response);
        assert_eq!(
            project_attribution(&mixed_scope_response),
            vec![
                ("2026-01-01".into(), json!("original_author_1"), json!("whole changeset note 1"), Value::Null),
                ("2026-02-01".into(), json!("original_author_2"), Value::Null, Value::Null),
                ("2026-03-01".into(), json!("original_author_3"), json!("reverted original note"), json!(revert_cs_id)),
            ],
            "all-snapshot actor_id and owner-scoped notes combine independently per snapshot: {mixed_scope_response}"
        );

        // A backfill with no earlier effective version is an update. A reader
        // without history must not infer a creation or learn the hidden history.
        client
            .batch_execute("reset session authorization")
            .map_err(|e| e.to_string())?;
        let backfill: i64 = client.query_one(&format!(r#"
            with draft as (
              insert into change_set (app_id,customer_id,schema_revision_id,created_with_mode,status,source_kind,created_order)
              values ('{app_id}','{CUSTOMER_ID}',{revision_id},'draft','draft','ui',5) returning id
            )
            insert into work_item_version (id,record_id,app_id,customer_id,stage,effective_start,change_set_id,owner,summary)
            select gen_random_uuid(),'{record_id}','{app_id}','{CUSTOMER_ID}','draft','2025-12-01',id,'actor_a','earlier' from draft
            returning change_set_id"#), &[]).map_err(|e|e.to_string())?.get(0);
        client.batch_execute(&format!(r#"
            with created as (
              insert into work_item_record (id,app_id,customer_id) values
                (gen_random_uuid(),'{app_id}','{CUSTOMER_ID}') returning id
            )
            insert into work_item_version (id,record_id,app_id,customer_id,stage,effective_start,change_set_id,owner,summary)
            select gen_random_uuid(),id,'{app_id}','{CUSTOMER_ID}','draft','2025-12-01',{backfill},'actor_a','new'
            from created"#)).map_err(|e|e.to_string())?;
        let review = json!({"app_id":app_id,"customer_id":CUSTOMER_ID,"change_set_id":backfill,"include_record_effect":true});

        // A decision run follows the visibility of the decision actor.
        let mut decision_diff_req = json!({"app_id": app_id, "customer_id": CUSTOMER_ID, "change_set_id": approved_id, "include_decision": true, "include_agent_involvement": true});
        bind_role(&mut client, "diff_reader", "diff_reader", true)?;
        assume_actor(&mut client, "diff_reader")?;
        let limited = call(&mut client, "kernel_change_set_diff", review.clone())?;
        assert_ok(&limited);
        let records = limited["data"]["records"].as_array().unwrap();
        assert_eq!(records.len(), 2);
        assert!(records.iter().all(|row| row.get("record_effect").is_none()));
        let redacted = call(
            &mut client,
            "kernel_change_set_diff",
            decision_diff_req.clone(),
        )?;
        assert_ok(&redacted);
        assert_eq!(redacted["data"]["decision"]["outcome"], "approved");
        assert_eq!(redacted["data"]["decision"]["actor_id"], Value::Null);
        assert!(redacted["data"]["decision"].get("agent_run_id").is_none());

        // 6. Combined read+history grant keeps data queries working and rejects metadata tokens as selectable fields.
        bind_role(&mut client, "actor_combined", "combined_read_history", true)?;
        assume_actor(&mut client, "actor_combined")?;
        let full = call(&mut client, "kernel_change_set_diff", review)?;
        assert_ok(&full);
        let records = full["data"]["records"].as_array().unwrap();
        assert_eq!(records.len(), 2);
        for row in records {
            let effect = if row["record_id"] == record_id {
                "update"
            } else {
                "create"
            };
            assert_eq!(row["record_effect"], effect);
        }
        let diff = call(
            &mut client,
            "kernel_change_set_diff",
            decision_diff_req.clone(),
        )?;
        assert_ok(&diff);
        assert!(
            diff["data"].get("agent_involvement").is_none(),
            "an agent-assisted decision alone does not imply agent proposal work: {diff}"
        );
        let decision = serde_json::from_value::<kernel::ChangeSetDiff>(diff["data"].clone())
            .expect("strict diff shape")
            .decision
            .expect("recorded decision");
        assert_eq!(decision.outcome, kernel::ChangeSetDecisionOutcome::Approved);
        assert_eq!(decision.actor_id.as_deref(), Some("bound_reviewer"));
        assert_eq!(decision.agent_run_id.as_deref(), Some("run:review-1"));
        decision_diff_req
            .as_object_mut()
            .unwrap()
            .remove("include_decision");
        let ordinary = call(&mut client, "kernel_change_set_diff", decision_diff_req)?;
        assert_ok(&ordinary);
        assert!(ordinary["data"].get("decision").is_none());
        assert!(ordinary["data"].get("agent_involvement").is_none());
        let data_query_ok = call(
            &mut client,
            "kernel_data_query",
            json!({
                "app_id": app_id, "customer_id": CUSTOMER_ID, "schema_version": version,
                "model_id": "work_item", "as_of": "2026-01-15", "kind": "list",
                "select": ["$id", "summary"]
            }),
        )?;
        assert_ok(&data_query_ok);
        assert_eq!(data_query_ok["data"].as_array().map(Vec::len), Some(1));
        for metadata_id in ["$historyActorId", "$historyNotes"] {
            let rejected_select = call(
                &mut client,
                "kernel_data_query",
                json!({
                    "app_id": app_id, "customer_id": CUSTOMER_ID, "schema_version": version,
                    "model_id": "work_item", "as_of": "2026-01-15", "kind": "list",
                    "select": ["$id", metadata_id]
                }),
            )?;
            assert_eq!(
                rejected_select["error"]["code"], "contract_validation_failed",
                "history metadata token {metadata_id} is never selectable in data_query: {rejected_select}"
            );
            let rejected_field = call(
                &mut client,
                "kernel_field_history",
                json!({
                    "app_id": app_id, "customer_id": CUSTOMER_ID,
                    "model_id": "work_item", "record_id": record_id, "field_id": metadata_id
                }),
            )?;
            assert_eq!(
                rejected_field["error"]["code"], "record_target_missing",
                "history metadata token {metadata_id} is not a field_id: {rejected_field}"
            );
        }

        Ok(())
    })();

    match result {
        Ok(()) => cleanup.finish().expect("remove history metadata fixture"),
        Err(error) => {
            if let Err(cleanup_error) = cleanup.finish() {
                eprintln!("history metadata fixture cleanup after test failure: {cleanup_error}");
            }
            panic!("history metadata behavior: {error}");
        }
    }
}

#[test]
fn host_bound_actor_authorizes_generated_top_level_reads_under_declared_policy() {
    let Some(database_url) = test_database_url() else {
        return;
    };
    let compiled =
        compile_manifest_json(&policy_manifest().to_string()).expect("compile policy manifest");
    let manifest = compile_sql_artifact_manifest(&compiled).expect("compile SQL policy bundle");
    let mut client = connect_postgres(&database_url).expect("connect PostgreSQL");
    let schema = format!("kernel_policy_host_actor_{}", Uuid::new_v4().simple());
    let principal = format!("policy_runtime_{}", Uuid::new_v4().simple());
    client
        .batch_execute(&format!(
            "create schema \"{schema}\"; set search_path to \"{schema}\""
        ))
        .expect("create isolated policy schema");

    let mut cleanup = AuthorizationFixtureCleanup::new(&database_url, &schema, &principal);

    let result = (|| -> Result<(), String> {
        client
            .batch_execute(&render_sql_artifact_bundle(&manifest))
            .map_err(|error| format!("install policy bundle: {error}"))?;
        let runtime_role = scalar(
            &mut client,
            "select kernel_installer_capability_role('runtime')",
        )?;
        client
            .batch_execute(&format!("grant \"{runtime_role}\" to session_user"))
            .map_err(|error| format!("grant runtime capability to installer: {error}"))?;
        let schema_json = serde_json::to_value(&compiled.schema).expect("serialize schema");
        let revision_id: i64 = client
            .query_one(
                "insert into schema_revision (app_id,customer_id,version,base_schema,customer_overlay,schema,activated_at) values ($1,$2,$3,$4,'{}'::jsonb,$4,now()) returning id",
                &[&APP_ID, &CUSTOMER_ID, &VERSION, &schema_json],
            )
            .map_err(|error| format!("insert active policy revision: {error}"))?
            .get(0);
        client
            .execute(
                "select kernel_sync_schema_authorization_policy(id) from schema_revision where app_id=$1 and customer_id=$2 and version=$3",
                &[&APP_ID, &CUSTOMER_ID, &VERSION],
            )
            .map_err(|error| format!("snapshot compiler policy: {error}"))?;
        let change_set_id: i64 = client
            .query_one(
                "insert into change_set (app_id, customer_id, schema_revision_id, created_with_mode, status, source_kind, created_order, applied_order, applied_at) values ($1, $2, $3, 'mainline', 'mainline', 'fixture', 1, 1, now()) returning id",
                &[&APP_ID, &CUSTOMER_ID, &revision_id],
            )
            .map_err(|error| format!("seed policy change set: {error}"))?
            .get(0);
        client
            .batch_execute(&format!(
                r#"
                insert into work_item_record (id,app_id,customer_id) values
                  ('00000000-0000-0000-0000-000000000001','{APP_ID}','{CUSTOMER_ID}');
                insert into work_item_version (
                  id,record_id,app_id,customer_id,stage,effective_start,change_set_id,applied_at,owner,summary
                ) values
                  ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001','{APP_ID}','{CUSTOMER_ID}','mainline','2026-01-01',{change_set_id},now(),'actor_a','mine');
                create role "{principal}" nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
                grant "{runtime_role}" to "{principal}";
                grant usage on schema "{schema}" to "{principal}";
                "#
            ))
            .map_err(|error| format!("seed policy history fixture: {error}"))?;
        assert_ok(&call(
            &mut client,
            "kernel_bind_principal_scope",
            json!({"principal_name":principal,"capability":"runtime","app_id":APP_ID,"customer_id":CUSTOMER_ID}),
        )?);
        assert_ok(&call(
            &mut client,
            "kernel_bind_actor_membership",
            json!({"actor_kind":"human","principal_name":principal,"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"actor_a","role":"reviewer"}),
        )?);
        client
            .batch_execute(&format!(
                "set session authorization \"{principal}\"; reset kernel.actor_id"
            ))
            .map_err(|error| format!("assume restricted policy principal: {error}"))?;

        let history_request = json!({
            "app_id":APP_ID,"customer_id":CUSTOMER_ID,"model_id":"work_item",
            "record_id":"00000000-0000-0000-0000-000000000001","field_id":"summary"
        });
        let error_code = |error: kernel::KernelError| error.into_envelope().code;

        let unbound = GeneratedSqlFunction::FieldHistory
            .call_top_level::<Value>(&mut client, &history_request)
            .expect_err("a declared policy requires a host-bound actor");
        assert_eq!(error_code(unbound), "authorization_denied");

        let authorized = GeneratedSqlFunction::FieldHistory
            .call_top_level_as_actor::<Value>(&mut client, "actor_a", &history_request)
            .map_err(|error| format!("authorized actor history: {error}"))?;
        assert_eq!(authorized.as_array().map(Vec::len), Some(1), "{authorized}");
        assert_eq!(authorized[0]["value"]["value"], "mine", "{authorized}");

        let leaked_actor = scalar(
            &mut client,
            "select coalesce(current_setting('kernel.actor_id', true), '')",
        )?;
        assert_eq!(leaked_actor, "", "actor binding is transaction-local");

        let unauthorized = GeneratedSqlFunction::FieldHistory
            .call_top_level_as_actor::<Value>(
                &mut client,
                "actor_without_membership",
                &history_request,
            )
            .expect_err("an actor without membership is refused");
        assert_eq!(error_code(unauthorized), "authorization_denied");

        let raw_diff = GeneratedSqlFunction::ChangeSetDiff
            .call_top_level_as_actor::<Value>(
                &mut client,
                "actor_a",
                &json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"change_set_id":change_set_id}),
            )
            .expect_err("diff containing unreadable fields or other actors' records is denied");
        assert_eq!(error_code(raw_diff), "authorization_denied");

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
            panic!("host-bound actor behavior: {error}");
        }
    }
}

#[test]
fn policy_absent_compiled_releases_preserve_legacy_field_history() {
    let Some(database_url) = test_database_url() else {
        return;
    };
    let app_id = "legacy_history_fixture";
    let version = "legacy-history-v1";
    let mut authored = policy_manifest();
    authored["app_id"] = json!(app_id);
    authored["version"] = json!(version);
    authored
        .as_object_mut()
        .expect("manifest object")
        .remove("authorization");
    let compiled = compile_manifest_json(&authored.to_string()).expect("compile legacy manifest");
    let manifest = compile_sql_artifact_manifest(&compiled).expect("compile legacy SQL bundle");
    let mut client = connect_postgres(&database_url).expect("connect PostgreSQL");
    let schema = format!("kernel_legacy_history_{}", Uuid::new_v4().simple());
    client
        .batch_execute(&format!(
            "create schema \"{schema}\"; set search_path to \"{schema}\""
        ))
        .expect("create isolated legacy schema");

    let result = (|| -> Result<(), String> {
        client
            .batch_execute(&render_sql_artifact_bundle(&manifest))
            .map_err(|error| format!("install legacy bundle: {error}"))?;
        let runtime_role = scalar(
            &mut client,
            "select kernel_installer_capability_role('runtime')",
        )?;
        client
            .batch_execute(&format!("grant \"{runtime_role}\" to session_user"))
            .map_err(|error| format!("grant runtime capability: {error}"))?;
        let schema_json = serde_json::to_value(&compiled.schema).expect("serialize legacy schema");
        let revision_id: i64 = client
            .query_one(
                "insert into schema_revision (app_id,customer_id,version,base_schema,customer_overlay,schema,activated_at) values ($1,$2,$3,$4,'{}'::jsonb,$4,now()) returning id",
                &[&app_id, &CUSTOMER_ID, &version, &schema_json],
            )
            .map_err(|error| format!("insert active legacy revision: {error}"))?
        .get(0);
        client
            .execute(
                "select kernel_sync_schema_authorization_policy(id) from schema_revision where app_id=$1 and customer_id=$2 and version=$3",
                &[&app_id, &CUSTOMER_ID, &version],
            )
            .map_err(|error| format!("snapshot explicit legacy policy absence: {error}"))?;
        let principal = scalar(&mut client, "select session_user")?;
        assert_ok(&call(
            &mut client,
            "kernel_bind_principal_scope",
            json!({"principal_name":principal,"capability":"runtime","app_id":app_id,"customer_id":CUSTOMER_ID}),
        )?);
        client
            .batch_execute(&format!(
                r#"
                insert into change_set (
                  app_id, customer_id, schema_revision_id, created_with_mode, status,
                  source_kind, created_order, applied_order, applied_at
                ) values ('{app_id}', '{CUSTOMER_ID}', {revision_id}, 'mainline', 'mainline', 'fixture', 1, 1, now());
                insert into work_item_record (id,app_id,customer_id) values
                  ('10000000-0000-0000-0000-000000000001','{app_id}','{CUSTOMER_ID}');
                insert into work_item_version (
                  id,record_id,app_id,customer_id,stage,effective_start,change_set_id,applied_at,owner,summary
                ) values
                  ('10000000-0000-0000-0000-000000000011','10000000-0000-0000-0000-000000000001','{app_id}','{CUSTOMER_ID}','mainline','2026-01-01',1,now(),'legacy-owner','legacy history');
                "#
            ))
            .map_err(|error| format!("seed legacy history: {error}"))?;
        let history = call(
            &mut client,
            "kernel_field_history",
            json!({"app_id":app_id,"customer_id":CUSTOMER_ID,"model_id":"work_item","record_id":"10000000-0000-0000-0000-000000000001","field_id":"summary"}),
        )?;
        assert_ok(&history);
        assert_eq!(history["data"].as_array().map(Vec::len), Some(1));
        Ok(())
    })();

    let mut cleanup = connect_postgres(&database_url).expect("connect legacy cleanup client");
    cleanup
        .batch_execute(&format!("drop schema \"{schema}\" cascade"))
        .expect("drop isolated legacy schema");
    result.expect("legacy field history behavior");
}

fn policy_manifest() -> Value {
    json!({
      "app_id":APP_ID,"customer_id":CUSTOMER_ID,"version":VERSION,
      "models":[{"id":"work_item","kind":"entity","label":"Work item","fields":[
        {"id":"owner","label":"Owner","type":"text","required":true},
        {"id":"summary","label":"Summary","type":"text"}
      ]}],
      "authorization":{"roles":[{"id":"reviewer"},{"id":"owner_reader"}],"grants":[{
        "role":"reviewer","model":"work_item","operations":["history"],
        "read_fields":["summary"],
        "record":{"kind":"actor_equals_field","field":"owner"}
      },{
        "role":"owner_reader","model":"work_item","operations":["history"],
        "read_fields":["owner"],
        "record":{"kind":"actor_equals_field","field":"owner"}
      }]}
    })
}

fn call(client: &mut postgres::Client, function: &str, request: Value) -> Result<Value, String> {
    client
        .query_one(&format!("select {function}($1::jsonb)"), &[&request])
        .map(|row| row.get(0))
        .map_err(|error| format!("{function}: {error}"))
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
