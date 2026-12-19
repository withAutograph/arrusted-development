use std::env;
use support::connect_postgres;

use kernel::{
    AppId, ChangeType, CustomerId, Field, FieldId, FieldType, Model, ModelId, ModelKind, Schema,
    SchemaVersion,
};
use postgres::error::SqlState;
use postgres::Client;
use schema_compiler::{
    compile_sql_artifact_manifest, render_sql_artifact_bundle, CompiledManifest,
    NormalizedManifestExtras,
};
use serde_json::json;
use uuid::Uuid;

mod support;

const APP_ID: &str = "rls_app";

struct TestDatabase {
    client: Client,
    schema_name: String,
    role_name: String,
}

impl TestDatabase {
    fn connect(session_role_is_tenant_owner: bool) -> Option<Self> {
        let database_url = match env::var("KERNEL_TEST_DATABASE_URL") {
            Ok(url) => url,
            Err(env::VarError::NotPresent) => {
                eprintln!(
                    "skipping generated SQL RLS parity test: KERNEL_TEST_DATABASE_URL is absent"
                );
                return None;
            }
            Err(error) => panic!("KERNEL_TEST_DATABASE_URL is invalid: {error}"),
        };
        let mut client = connect_postgres(&database_url).expect("connect generated SQL RLS test");
        let suffix = Uuid::new_v4().simple();
        let schema_name = format!("kernel_rls_{suffix}");
        let role_name = format!("kernel_rls_caller_{suffix}");
        client
            .batch_execute(&format!(
                r#"
                create role "{role_name}" nologin {} nobypassrls;
                grant "{role_name}" to current_user;
                create schema "{schema_name}"{};
                set search_path to "{schema_name}";
                {}
                "#,
                if session_role_is_tenant_owner {
                    "createrole"
                } else {
                    "nocreaterole"
                },
                if session_role_is_tenant_owner {
                    format!(" authorization \"{role_name}\"")
                } else {
                    String::new()
                },
                if session_role_is_tenant_owner {
                    format!("set role \"{role_name}\";")
                } else {
                    String::new()
                },
            ))
            .expect("provision generated SQL RLS roles and schema");
        support::trusted_human::before_install(&mut client);

        let schema = test_schema("tenant_a");
        let manifest = compile_sql_artifact_manifest(&compiled_manifest(schema.clone()))
            .expect("compile generated SQL RLS bundle");
        client
            .batch_execute(&render_sql_artifact_bundle(&manifest))
            .unwrap_or_else(|error| panic!("install generated SQL RLS bundle: {error:?}"));
        let query_role: String = client
            .query_one("select kernel_installer_capability_role('query')", &[])
            .expect("read generated query capability role")
            .get(0);
        client
            .batch_execute(&format!(
                "grant \"{}\" to \"{role_name}\"",
                query_role.replace('"', "\"\""),
            ))
            .expect("grant generated query role to test caller");
        seed_schema_revisions(&mut client, &schema);

        if !session_role_is_tenant_owner {
            client
                .batch_execute(&format!(
                    r#"
                    grant usage on schema "{schema_name}" to "{role_name}";
                    grant select, insert, update, delete on all tables in schema "{schema_name}" to "{role_name}";
                    grant usage, select on all sequences in schema "{schema_name}" to "{role_name}";
                    "#
                ))
                .expect("grant direct RLS test role privileges");
        }

        Some(Self {
            client,
            schema_name,
            role_name,
        })
    }

    fn set_scope(&mut self, customer_id: &str) {
        self.client
            .execute(
                "select set_config('kernel.app_id', $1, false), set_config('kernel.customer_id', $2, false)",
                &[&APP_ID, &customer_id],
            )
            .expect("set generated SQL tenant scope");
    }
}

impl Drop for TestDatabase {
    fn drop(&mut self) {
        let _ = self.client.batch_execute("reset role; reset search_path");
        support::drop_generated_sql_fixture(&mut self.client, &self.schema_name);
        let _ = self.client.batch_execute("discard temp");
        let _ = self.client.batch_execute(&format!(
            r#"
            revoke "{}" from current_user;
            drop role if exists "{}";
            "#,
            self.role_name.replace('"', "\"\""),
            self.role_name
        ));
    }
}

#[test]
fn rls_hides_and_blocks_cross_customer_rows_for_non_owner_role() {
    let Some(mut database) = TestDatabase::connect(false) else {
        return;
    };
    seed_tenant_rows(&mut database);

    let mut transaction = database.client.transaction().expect("begin RLS assertion");
    transaction
        .batch_execute(&format!(
            r#"
            set local role "{}";
            select set_config('kernel.app_id', 'rls_app', true);
            select set_config('kernel.customer_id', 'tenant_a', true);
            "#,
            database.role_name
        ))
        .expect("bind non-owner tenant role");
    for table in [
        "schema_revision",
        "change_set",
        "company_record",
        "employee_record",
        "employee_version",
    ] {
        let visible: i64 = transaction
            .query_one(&format!("select count(*) from {table}"), &[])
            .unwrap_or_else(|error| panic!("read {table} under RLS: {error:?}"))
            .get(0);
        assert_eq!(visible, 1, "{table} should expose only the tenant row");
    }
    assert_eq!(
        transaction
            .execute(
                "update company_record set created_at = now() where customer_id = 'tenant_b'",
                &[],
            )
            .expect("cross-tenant update is hidden"),
        0
    );
    assert_eq!(
        transaction
            .execute(
                "delete from employee_version where customer_id = 'tenant_b'",
                &[],
            )
            .expect("cross-tenant delete is hidden"),
        0
    );
    let blocked = transaction
        .execute(
            "insert into company_record (id, app_id, customer_id) values ('00000000-0000-0000-0000-000000000099', 'rls_app', 'tenant_b')",
            &[],
        )
        .expect_err("RLS blocks a cross-tenant insert");
    assert_eq!(blocked.code(), Some(&SqlState::INSUFFICIENT_PRIVILEGE));
    transaction.rollback().expect("rollback RLS assertion");
}

#[test]
fn tenant_scoped_foreign_keys_reject_cross_customer_links() {
    let Some(mut database) = TestDatabase::connect(false) else {
        return;
    };
    database.set_scope("tenant_b");
    database
        .client
        .execute(
            "insert into company_record (id, app_id, customer_id) values ('00000000-0000-0000-0000-000000000002', $1, 'tenant_b')",
            &[&APP_ID],
        )
        .expect("seed tenant B company");
    database.set_scope("tenant_a");
    database
        .client
        .batch_execute(
            r#"
            insert into employee_record (id, app_id, customer_id)
            values ('00000000-0000-0000-0000-000000000011', 'rls_app', 'tenant_a');
            insert into change_set (
              id, app_id, customer_id, schema_revision_id, created_with_mode, status,
              source_kind, created_order, applied_order, applied_at
            ) values (11, 'rls_app', 'tenant_a', 1, 'mainline', 'mainline', 'test', 1, 1, now());
            "#,
        )
        .expect("seed tenant A relation source");
    let blocked = database
        .client
        .execute(
            r#"
            insert into employee_version (
              id, record_id, employer, app_id, customer_id, stage,
              effective_start, change_set_id, applied_at, name
            ) values (
              '00000000-0000-0000-0000-000000000010',
              '00000000-0000-0000-0000-000000000011',
              '00000000-0000-0000-0000-000000000002',
              'rls_app', 'tenant_a', 'mainline', '2026-08-04', 11, now(), 'Alice'
            )
            "#,
            &[],
        )
        .expect_err("tenant-composite relation FK blocks cross-tenant target");
    assert_eq!(blocked.code(), Some(&SqlState::FOREIGN_KEY_VIOLATION));
}

fn compiled_manifest(schema: Schema) -> CompiledManifest {
    CompiledManifest {
        schema,
        extras: NormalizedManifestExtras {
            model_metadata: vec![],
            field_metadata: vec![],
            inverse_relations: vec![],
            many_relations: vec![],
            constraints: vec![],
            derived_fields: vec![],
            authorization_policy: None,
            seed_change_sets: vec![],
        },
    }
}

fn test_schema(customer_id: &str) -> Schema {
    Schema {
        app_id: AppId::from(APP_ID),
        customer_id: CustomerId::from(customer_id),
        version: SchemaVersion::from("2026-08-04"),
        models: vec![
            Model {
                id: ModelId::from("company"),
                kind: ModelKind::Entity,
                label: "Company".to_string(),
                fields: vec![Field {
                    id: FieldId::from("name"),
                    label: "Name".to_string(),
                    field_type: FieldType::Text,
                    required: true,
                    is_unique: false,
                    target_model: None,
                    option_set: vec![],
                    ..Default::default()
                }],
                ..Default::default()
            },
            Model {
                id: ModelId::from("employee"),
                kind: ModelKind::Entity,
                label: "Employee".to_string(),
                fields: vec![
                    Field {
                        id: FieldId::from("name"),
                        label: "Name".to_string(),
                        field_type: FieldType::Text,
                        required: true,
                        is_unique: false,
                        target_model: None,
                        option_set: vec![],
                        ..Default::default()
                    },
                    Field {
                        id: FieldId::from("employer"),
                        label: "Employer".to_string(),
                        field_type: FieldType::Relation,
                        required: false,
                        is_unique: false,
                        target_model: Some(ModelId::from("company")),
                        option_set: vec![],
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
        ],
        custom_fields: vec![],
        change_types: Vec::<ChangeType>::new(),
        agent_writes: None,
    }
}

fn seed_schema_revisions(client: &mut Client, schema: &Schema) {
    let tenant_a = serde_json::to_value(schema).expect("serialize tenant A schema");
    let mut tenant_b = tenant_a.clone();
    tenant_b["customer_id"] = json!("tenant_b");
    for (id, customer_id, schema_json) in
        [(1_i64, "tenant_a", tenant_a), (2_i64, "tenant_b", tenant_b)]
    {
        client
            .execute(
                "select set_config('kernel.app_id', $1, false), set_config('kernel.customer_id', $2, false)",
                &[&APP_ID, &customer_id],
            )
            .expect("set schema revision tenant scope");
        client
            .execute(
                r#"
                insert into schema_revision (
                  id, app_id, customer_id, version, base_schema, customer_overlay,
                  schema, activated_at, materialized_at
                ) values ($1, $2, $3, '2026-08-04', $4, '{}', $4, now(), now())
                "#,
                &[&id, &APP_ID, &customer_id, &schema_json],
            )
            .expect("seed active generated schema revision");
    }
}

fn seed_tenant_rows(database: &mut TestDatabase) {
    for (customer_id, _suffix, order) in [("tenant_a", "a", 1_i64), ("tenant_b", "b", 2_i64)] {
        database.set_scope(customer_id);
        let company_id = format!("00000000-0000-0000-0000-00000000000{}", order);
        let employee_id = format!("00000000-0000-0000-0000-00000000001{}", order);
        let version_id = format!("00000000-0000-0000-0000-00000000002{}", order);
        let change_set_id = 10 + order;
        database
            .client
            .execute(
                "insert into company_record (id, app_id, customer_id) values ($1::text::uuid, $2, $3)",
                &[&company_id, &APP_ID, &customer_id],
            )
            .expect("seed tenant company");
        database
            .client
            .execute(
                "insert into employee_record (id, app_id, customer_id) values ($1::text::uuid, $2, $3)",
                &[&employee_id, &APP_ID, &customer_id],
            )
            .expect("seed tenant employee");
        database
            .client
            .execute(
                r#"
                insert into change_set (
                  id, app_id, customer_id, schema_revision_id, created_with_mode, status,
                  source_kind, created_order, applied_order, applied_at
                ) values ($1, $2, $3, $4, 'mainline', 'mainline', 'test', $5, $5, now())
                "#,
                &[&change_set_id, &APP_ID, &customer_id, &order, &order],
            )
            .expect("seed tenant change set");
        database
            .client
            .execute(
                r#"
                insert into employee_version (
                  id, record_id, app_id, customer_id, stage, effective_start,
                  change_set_id, applied_at, name
                ) values ($1::text::uuid, $2::text::uuid, $3, $4, 'mainline', '2026-08-04', $5, now(), $4)
                "#,
                &[
                    &version_id,
                    &employee_id,
                    &APP_ID,
                    &customer_id,
                    &change_set_id,
                ],
            )
            .expect("seed tenant employee version");
    }
}
