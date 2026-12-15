use std::collections::BTreeMap;
use std::env;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use chrono::NaiveDate;
use kernel::testing::{call_generated_sql, materialize_schema, DbError, GeneratedSqlFunction};
use kernel::{
    connect_postgres, AppId, AppliedChangeSet, ApplyChangeSet, ApplyMode, CustomerId, ErrorDetail,
    ErrorEnvelope, Field, FieldId, FieldType, FieldValue, KernelError, Model, ModelId, ModelKind,
    RecordId, RecordKey, RowVersionWrite, Schema, SchemaVersion,
};
use postgres::Client;
use schema_compiler::{
    compile_sql_artifact_manifest, render_sql_artifact_bundle, CompiledManifest,
    NormalizedManifestExtras,
};
use serde_json::{json, Value};
use support::trusted_human;
use uuid::Uuid;

mod support;

const APP_ID: &str = "unique_rel_app";
const TENANT_A: &str = "tenant_a";
const TENANT_B: &str = "tenant_b";

struct Fixture {
    client: Client,
    database_url: String,
    schema_name: String,
}

impl Fixture {
    fn connect(schema: &Schema) -> Option<Self> {
        let database_url = match env::var("KERNEL_TEST_DATABASE_URL") {
            Ok(url) => url,
            Err(env::VarError::NotPresent) => {
                eprintln!(
                    "skipping unique relation runtime test: KERNEL_TEST_DATABASE_URL is absent"
                );
                return None;
            }
            Err(error) => panic!("KERNEL_TEST_DATABASE_URL is invalid: {error}"),
        };
        let mut client = connect_postgres(&database_url).expect("connect to PostgreSQL");
        let schema_name = format!("kernel_unique_rel_{}", Uuid::new_v4().simple());
        client
            .batch_execute(&format!(
                "create schema \"{schema_name}\"; set search_path to \"{schema_name}\""
            ))
            .expect("create isolated schema");
        let mut fixture = Self {
            client,
            database_url,
            schema_name,
        };
        let compiled = compiled_manifest(schema.clone());
        let manifest = compile_sql_artifact_manifest(&compiled).expect("compile SQL artifacts");
        trusted_human::before_install(&mut fixture.client);
        fixture
            .client
            .batch_execute(&render_sql_artifact_bundle(&manifest))
            .expect("install generated SQL bundle");
        fixture.activate_schema(schema);
        Some(fixture)
    }

    fn activate_schema(&mut self, schema: &Schema) {
        trusted_human::bind(
            &mut self.client,
            schema.app_id.as_str(),
            schema.customer_id.as_str(),
            "tester",
        );
        self.client
            .execute(
                "update schema_revision set activated_at = null where app_id = $1 and customer_id = $2 and activated_at is not null",
                &[&schema.app_id.as_str(), &schema.customer_id.as_str()],
            )
            .expect("deactivate prior revision");
        let revision_id: i64 = self
            .client
            .query_one(
                r#"
                insert into schema_revision (
                  app_id, customer_id, version, base_schema, customer_overlay,
                  schema, schema_hash, activated_at, materialized_at
                ) values ($1, $2, $3, $4, '{}'::jsonb, $4, repeat('a', 64), now(), now())
                returning id
                "#,
                &[
                    &schema.app_id.as_str(),
                    &schema.customer_id.as_str(),
                    &schema.version.as_str(),
                    &serde_json::to_value(schema).expect("serialize schema"),
                ],
            )
            .expect("activate schema revision")
            .get("id");
        self.client
            .execute(
                r#"
                insert into schema_constraint_identity (
                  schema_revision_id, app_id, customer_id, catalog
                ) values ($1, $2, $3, '[]'::jsonb)
                on conflict do nothing
                "#,
                &[
                    &revision_id,
                    &schema.app_id.as_str(),
                    &schema.customer_id.as_str(),
                ],
            )
            .expect("record empty constraint identity catalog");
        for model in &schema.models {
            if model.kind == ModelKind::Lookup {
                let record_table = format!("{}_record", model.id);
                let version_table = format!("{}_version", model.id);
                self.client
                    .execute(
                        r#"
                        insert into lookup_storage_authority (
                          app_id, customer_id, model_id, schema_hash, authority,
                          legacy_record_table, legacy_version_table, activated_at
                        ) values ($1, $2, $3, repeat('a', 64), 'generic', $4, $5, now())
                        on conflict (app_id, customer_id, model_id) do nothing
                        "#,
                        &[
                            &schema.app_id.as_str(),
                            &schema.customer_id.as_str(),
                            &model.id.as_str(),
                            &record_table,
                            &version_table,
                        ],
                    )
                    .expect("register generic lookup authority");
            }
        }
    }

    fn apply(&mut self, request: &ApplyChangeSet) -> Result<AppliedChangeSet, KernelError> {
        call_generated_sql(
            &mut self.client,
            GeneratedSqlFunction::ApplyChangeSet,
            request,
        )
    }

    fn approve(
        &mut self,
        customer_id: &str,
        change_set_id: i64,
    ) -> Result<AppliedChangeSet, KernelError> {
        GeneratedSqlFunction::ApproveDraftChangeSet.call_top_level(
            &mut self.client,
            &json!({
                "app_id": APP_ID,
                "customer_id": customer_id,
                "change_set_id": change_set_id,
            }),
        )
    }

    fn revert(
        &mut self,
        customer_id: &str,
        change_set_id: i64,
        key: &str,
    ) -> Result<AppliedChangeSet, KernelError> {
        GeneratedSqlFunction::RevertChangeSet.call_top_level(
            &mut self.client,
            &json!({
                "app_id": APP_ID,
                "customer_id": customer_id,
                "change_set_id": change_set_id,
                "actor_id": "tester",
                "idempotency_key": key,
            }),
        )
    }

    fn record_id(&mut self, customer_id: &str, model_id: &str, label: &str) -> RecordId {
        fixture_record_id(customer_id, model_id, label)
    }

    fn lookup_record_id(&mut self, customer_id: &str, model_id: &str, label: &str) -> RecordId {
        fixture_record_id(customer_id, model_id, label)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        support::drop_generated_sql_fixture(&mut self.client, &self.schema_name);
    }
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

fn field(id: &str, field_type: FieldType, required: bool, is_unique: bool) -> Field {
    Field {
        id: FieldId::from(id),
        label: id.to_string(),
        field_type,
        required,
        is_unique,
        target_model: None,
        option_set: vec![],
        ..Default::default()
    }
}

fn relation_field(id: &str, target_model: &str, is_unique: bool) -> Field {
    Field {
        target_model: Some(ModelId::from(target_model)),
        ..field(id, FieldType::Relation, false, is_unique)
    }
}

fn controlled_schema(customer_id: &str, version: &str, primary_owner_unique: bool) -> Schema {
    Schema {
        app_id: AppId::from(APP_ID),
        customer_id: CustomerId::from(customer_id),
        version: SchemaVersion::from(version),
        models: vec![
            Model {
                id: ModelId::from("owner"),
                kind: ModelKind::Entity,
                label: "Owner".to_string(),
                fields: vec![field("name", FieldType::Text, true, false)],
                ..Default::default()
            },
            Model {
                id: ModelId::from("category"),
                kind: ModelKind::Lookup,
                label: "Category".to_string(),
                display_field_id: Some(FieldId::from("name")),
                fields: vec![field("name", FieldType::Text, true, false)],
                ..Default::default()
            },
            Model {
                id: ModelId::from("child"),
                kind: ModelKind::Entity,
                label: "Child".to_string(),
                fields: vec![
                    field("code", FieldType::Text, false, true),
                    field("name", FieldType::Text, true, false),
                    relation_field("primary_owner", "owner", primary_owner_unique),
                    relation_field("secondary_owner", "owner", false),
                    relation_field("primary_category", "category", primary_owner_unique),
                ],
                ..Default::default()
            },
        ],
        custom_fields: vec![],
        change_types: vec![],
        agent_writes: None,
    }
}

fn lookup_unique_relation_schema(customer_id: &str) -> Schema {
    Schema {
        app_id: AppId::from(APP_ID),
        customer_id: CustomerId::from(customer_id),
        version: SchemaVersion::from("2026-08-05.lookup-unique-rel"),
        models: vec![
            Model {
                id: ModelId::from("owner"),
                kind: ModelKind::Entity,
                label: "Owner".to_string(),
                fields: vec![field("name", FieldType::Text, true, false)],
                ..Default::default()
            },
            Model {
                id: ModelId::from("slot"),
                kind: ModelKind::Lookup,
                label: "Slot".to_string(),
                display_field_id: Some(FieldId::from("name")),
                fields: vec![
                    field("name", FieldType::Text, true, false),
                    relation_field("owner", "owner", true),
                ],
                ..Default::default()
            },
        ],
        custom_fields: vec![],
        change_types: vec![],
        agent_writes: None,
    }
}

fn date(value: &str) -> NaiveDate {
    NaiveDate::parse_from_str(value, "%Y-%m-%d").expect("valid date")
}

fn apply_request(
    customer_id: &str,
    mode: ApplyMode,
    key: &str,
    writes: Vec<RowVersionWrite>,
) -> ApplyChangeSet {
    ApplyChangeSet {
        app_id: AppId::from(APP_ID),
        customer_id: CustomerId::from(customer_id),
        schema_revision_id: None,
        actor_id: Some("tester".to_string()),
        source_kind: "test".to_string(),
        source_ref: None,
        idempotency_key: Some(key.to_string()),
        change_type_id: None,
        notes: None,
        mode,
        writes,
    }
}

fn fixture_record_id(customer_id: &str, model_id: &str, label: &str) -> RecordId {
    {
        use sha2::{Digest, Sha256};
        let digest =
            Sha256::digest((format!("{APP_ID}:{customer_id}:{model_id}:{label}")).as_bytes());
        let mut bytes = [0u8; 16];
        bytes.copy_from_slice(&digest[..16]);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        Uuid::from_bytes(bytes)
    }
}

fn write_new(
    customer_id: &str,
    model_id: &str,
    label: &str,
    effective_start: &str,
    values: Option<BTreeMap<FieldId, FieldValue>>,
    tombstones_record: bool,
) -> RowVersionWrite {
    RowVersionWrite {
        model_id: ModelId::from(model_id),
        new_record_id: Some(fixture_record_id(customer_id, model_id, label)),
        record_key: None,
        effective_start: date(effective_start),
        values,
        clear_fields: vec![],
        custom_fields: None,
        clear_custom_fields: vec![],
        tombstones_record,
        provenance: None,
        ..Default::default()
    }
}

fn write_existing(
    customer_id: &str,
    model_id: &str,
    label: &str,
    effective_start: &str,
    values: Option<BTreeMap<FieldId, FieldValue>>,
    tombstones_record: bool,
) -> RowVersionWrite {
    RowVersionWrite {
        model_id: ModelId::from(model_id),
        new_record_id: None,
        record_key: Some(RecordKey::RecordId(fixture_record_id(
            customer_id,
            model_id,
            label,
        ))),
        effective_start: date(effective_start),
        values,
        clear_fields: vec![],
        custom_fields: None,
        clear_custom_fields: vec![],
        tombstones_record,
        provenance: None,
        ..Default::default()
    }
}

fn owner_values(name: &str) -> BTreeMap<FieldId, FieldValue> {
    BTreeMap::from([(FieldId::from("name"), FieldValue::Text(name.to_string()))])
}

fn child_values(
    name: &str,
    code: Option<&str>,
    primary_owner: Option<RecordKey>,
    secondary_owner: Option<RecordKey>,
    primary_category: Option<RecordKey>,
) -> BTreeMap<FieldId, FieldValue> {
    let mut values = BTreeMap::from([(FieldId::from("name"), FieldValue::Text(name.to_string()))]);
    if let Some(code) = code {
        values.insert(FieldId::from("code"), FieldValue::Text(code.to_string()));
    }
    if let Some(owner) = primary_owner {
        values.insert(FieldId::from("primary_owner"), FieldValue::Relation(owner));
    }
    if let Some(owner) = secondary_owner {
        values.insert(
            FieldId::from("secondary_owner"),
            FieldValue::Relation(owner),
        );
    }
    if let Some(category) = primary_category {
        values.insert(
            FieldId::from("primary_category"),
            FieldValue::Relation(category),
        );
    }
    values
}

fn unique_conflict_envelope(model: &str, field: &str, value: &str) -> ErrorEnvelope {
    ErrorEnvelope {
        code: "unique_field_conflict".to_string(),
        message: "Unique field value already exists".to_string(),
        details: vec![
            ErrorDetail {
                path: "model".to_string(),
                code: "unique_field_conflict".to_string(),
                message: model.to_string(),
            },
            ErrorDetail {
                path: "field".to_string(),
                code: "unique_field_conflict".to_string(),
                message: field.to_string(),
            },
            ErrorDetail {
                path: "value".to_string(),
                code: "unique_field_conflict".to_string(),
                message: value.to_string(),
            },
        ],
    }
}

#[test]
fn unique_relation_materializes_partial_index_and_enforces_canonical_target_identity() {
    let schema = controlled_schema(TENANT_A, "2026-08-05.v1", true);
    let Some(mut fixture) = Fixture::connect(&schema) else {
        return;
    };

    let indexes = fixture
        .client
        .query(
            r#"
            select i.relname, ix.indisunique, pg_get_expr(ix.indpred, ix.indrelid) as predicate
            from pg_index ix
            join pg_class i on i.oid = ix.indexrelid
            where ix.indrelid = 'child_version'::regclass
              and i.relname like 'child_version_%_live_unique_idx'
            order by i.relname
            "#,
            &[],
        )
        .expect("query live unique indexes");
    let index_names: Vec<String> = indexes.iter().map(|row| row.get("relname")).collect();
    assert_eq!(
        index_names,
        vec![
            "child_version_code_live_unique_idx",
            "child_version_primary_category_live_unique_idx",
            "child_version_primary_owner_live_unique_idx",
        ]
    );
    let owner_idx = indexes
        .iter()
        .find(|row| {
            row.get::<_, String>("relname") == "child_version_primary_owner_live_unique_idx"
        })
        .unwrap();
    assert!(owner_idx.get::<_, bool>("indisunique"));
    assert_eq!(
        owner_idx.get::<_, String>("predicate"),
        "((stage = 'mainline'::text) AND (effective_end IS NULL) AND (primary_owner IS NOT NULL))"
    );

    let catalog_check: Value = fixture
        .client
        .query_one(
            "select kernel_validate_materialized_schema_revision($1::jsonb)",
            &[&json!({"schema": schema, "expected_schema_hash": "a".repeat(64)})],
        )
        .expect("validate installer catalog")
        .get(0);
    assert_eq!(catalog_check["ok"], true, "{catalog_check:#}");

    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "seed-targets",
            vec![
                write_new(
                    TENANT_A,
                    "owner",
                    "owner-1",
                    "2026-01-01",
                    Some(owner_values("Owner 1")),
                    false,
                ),
                write_new(
                    TENANT_A,
                    "owner",
                    "owner-2",
                    "2026-01-01",
                    Some(owner_values("Owner 2")),
                    false,
                ),
                write_new(
                    TENANT_A,
                    "category",
                    "cat-1",
                    "2026-01-01",
                    Some(owner_values("Category 1")),
                    false,
                ),
            ],
        ))
        .expect("seed targets");
    let owner_1_id = fixture.record_id(TENANT_A, "owner", "owner-1");
    let owner_2_id = fixture.record_id(TENANT_A, "owner", "owner-2");
    let cat_1_id = fixture.lookup_record_id(TENANT_A, "category", "cat-1");

    // Child A claims owner-1 via record_id and cat-1 via record_id.
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "child-a-create",
            vec![write_new(
                TENANT_A,
                "child",
                "child-a",
                "2026-01-01",
                Some(child_values(
                    "Child A",
                    Some("C-1"),
                    Some(RecordKey::RecordId(fixture_record_id(
                        TENANT_A, "owner", "owner-1",
                    ))),
                    Some(RecordKey::RecordId(fixture_record_id(
                        TENANT_A, "owner", "owner-1",
                    ))),
                    Some(RecordKey::RecordId(cat_1_id)),
                )),
                false,
            )],
        ))
        .expect("create first child for owner-1");

    // Child B addressing the SAME canonical owner-1 via record_id is rejected with canonical UUID.
    let conflict_by_id = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "child-b-conflict-id",
            vec![write_new(
                TENANT_A,
                "child",
                "child-b",
                "2026-01-01",
                Some(child_values(
                    "Child B",
                    Some("C-2"),
                    Some(RecordKey::RecordId(owner_1_id)),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect_err("reject second live child for same canonical owner via record_id");
    assert_eq!(
        conflict_by_id.into_envelope(),
        unique_conflict_envelope("child", "primary_owner", &owner_1_id.to_string())
    );

    // Child B addressing the SAME canonical cat-1 lookup via record_id is rejected with canonical UUID.
    let conflict_lookup = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "child-b-conflict-cat",
            vec![write_new(
                TENANT_A,
                "child",
                "child-b",
                "2026-01-01",
                Some(child_values(
                    "Child B",
                    Some("C-2"),
                    Some(RecordKey::RecordId(owner_2_id)),
                    None,
                    Some(RecordKey::RecordId(cat_1_id)),
                )),
                false,
            )],
        ))
        .expect_err("reject second live child for same canonical lookup target");
    assert_eq!(
        conflict_lookup.into_envelope(),
        unique_conflict_envelope("child", "primary_category", &cat_1_id.to_string())
    );

    // Ordinary undeclared relation (secondary_owner) allows multiple live children for owner-1.
    // Also Child B claims owner-2 via record_id, then Child C via record_id is rejected.
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "child-b-ok",
            vec![write_new(
                TENANT_A,
                "child",
                "child-b",
                "2026-01-01",
                Some(child_values(
                    "Child B",
                    Some("C-2"),
                    Some(RecordKey::RecordId(owner_2_id)),
                    Some(RecordKey::RecordId(fixture_record_id(
                        TENANT_A, "owner", "owner-1",
                    ))),
                    None,
                )),
                false,
            )],
        ))
        .expect("allow shared non-unique secondary_owner and distinct unique primary_owner");

    let conflict_by_ext = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "child-c-conflict-ext",
            vec![write_new(
                TENANT_A,
                "child",
                "child-c",
                "2026-01-01",
                Some(child_values(
                    "Child C",
                    Some("C-3"),
                    Some(RecordKey::RecordId(fixture_record_id(
                        TENANT_A, "owner", "owner-2",
                    ))),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect_err("reject second live child for same canonical owner via record_id");
    assert_eq!(
        conflict_by_ext.into_envelope(),
        unique_conflict_envelope("child", "primary_owner", &owner_2_id.to_string())
    );

    // Updating the same record while keeping its own unique relation succeeds (same-day and later).
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "child-a-same-day-update",
            vec![write_existing(
                TENANT_A,
                "child",
                "child-a",
                "2026-01-01",
                Some(child_values(
                    "Child A Renamed",
                    Some("C-1"),
                    Some(RecordKey::RecordId(owner_1_id)),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect("allow same-record same-day update keeping unique relation");

    // Two distinct children claiming the same owner in one batch fail atomically.
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "seed-owner-3",
            vec![write_new(
                TENANT_A,
                "owner",
                "owner-3",
                "2026-01-01",
                Some(owner_values("Owner 3")),
                false,
            )],
        ))
        .expect("seed owner-3");
    let owner_3_id = fixture.record_id(TENANT_A, "owner", "owner-3");
    let same_batch_conflict = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "same-batch-dup",
            vec![
                write_new(
                    TENANT_A,
                    "child",
                    "child-d",
                    "2026-01-01",
                    Some(child_values(
                        "Child D",
                        None,
                        Some(RecordKey::RecordId(fixture_record_id(
                            TENANT_A, "owner", "owner-3",
                        ))),
                        None,
                        None,
                    )),
                    false,
                ),
                write_new(
                    TENANT_A,
                    "child",
                    "child-e",
                    "2026-01-01",
                    Some(child_values(
                        "Child E",
                        None,
                        Some(RecordKey::RecordId(owner_3_id)),
                        None,
                        None,
                    )),
                    false,
                ),
            ],
        ))
        .expect_err("reject duplicate unique relation within one change set");
    assert_eq!(
        same_batch_conflict.into_envelope(),
        unique_conflict_envelope("child", "primary_owner", &owner_3_id.to_string())
    );
}

#[test]
fn unique_relation_supports_nulls_tenants_reparenting_clear_tombstone_and_revert_conflict() {
    let schema_a = controlled_schema(TENANT_A, "2026-08-05.v1", true);
    let schema_b = controlled_schema(TENANT_B, "2026-08-05.v1", true);
    let Some(mut fixture) = Fixture::connect(&schema_a) else {
        return;
    };
    fixture.activate_schema(&schema_b);

    // Seed owners in both tenants with identical external keys.
    for (tenant, key) in [(TENANT_A, "seed-a"), (TENANT_B, "seed-b")] {
        fixture
            .apply(&apply_request(
                tenant,
                ApplyMode::Mainline,
                key,
                vec![
                    write_new(
                        tenant,
                        "owner",
                        "owner-1",
                        "2026-01-01",
                        Some(owner_values("Owner 1")),
                        false,
                    ),
                    write_new(
                        tenant,
                        "owner",
                        "owner-2",
                        "2026-01-01",
                        Some(owner_values("Owner 2")),
                        false,
                    ),
                ],
            ))
            .expect("seed tenant owners");
    }
    let owner_1_a = fixture.record_id(TENANT_A, "owner", "owner-1");
    let owner_2_a = fixture.record_id(TENANT_A, "owner", "owner-2");

    // Multiple null/omitted unique relations coexist.
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "null-children",
            vec![
                write_new(
                    TENANT_A,
                    "child",
                    "null-1",
                    "2026-01-01",
                    Some(child_values("Null 1", None, None, None, None)),
                    false,
                ),
                write_new(
                    TENANT_A,
                    "child",
                    "null-2",
                    "2026-01-01",
                    Some(child_values("Null 2", None, None, None, None)),
                    false,
                ),
            ],
        ))
        .expect("allow multiple omitted unique relations");

    // Tenant A claims owner-1; Tenant B claims its own owner-1 independently.
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "ta-child-1",
            vec![write_new(
                TENANT_A,
                "child",
                "child-1",
                "2026-01-01",
                Some(child_values(
                    "Child 1",
                    Some("CODE-1"),
                    Some(RecordKey::RecordId(owner_1_a)),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect("tenant A claims owner-1");
    fixture
        .apply(&apply_request(
            TENANT_B,
            ApplyMode::Mainline,
            "tb-child-1",
            vec![write_new(
                TENANT_B,
                "child",
                "child-1",
                "2026-01-01",
                Some(child_values(
                    "Child 1B",
                    Some("CODE-1"),
                    Some(RecordKey::RecordId(fixture_record_id(
                        TENANT_B, "owner", "owner-1",
                    ))),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect("tenant B isolated from tenant A");

    // Reparent child-1 from owner-1 to owner-2, freeing owner-1 for child-2.
    let reparent_cs = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "reparent-child-1",
            vec![write_existing(
                TENANT_A,
                "child",
                "child-1",
                "2026-02-01",
                Some(child_values(
                    "Child 1 Moved",
                    Some("CODE-1"),
                    Some(RecordKey::RecordId(owner_2_a)),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect("reparent child-1 to owner-2");

    // Closed historical row for child-1 at 2026-01-01 does NOT block child-2 from claiming owner-1.
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "child-2-claims-owner-1",
            vec![write_new(
                TENANT_A,
                "child",
                "child-2",
                "2026-02-01",
                Some(child_values(
                    "Child 2",
                    Some("CODE-2"),
                    Some(RecordKey::RecordId(owner_1_a)),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect("reuse owner-1 after reparenting");

    // Reverting child-1's reparenting would reopen owner-1 on child-1 while child-2 holds it.
    // Even though child-1 also has unique field `code` (alphabetically before `primary_owner`),
    // the conflict must blame `primary_owner` with owner-1's canonical UUID.
    let revert_err = fixture
        .revert(TENANT_A, reparent_cs.id, "revert-reparent")
        .expect_err("reject revert reopen that violates unique relation");
    assert_eq!(
        revert_err.into_envelope(),
        unique_conflict_envelope("child", "primary_owner", &owner_1_a.to_string())
    );

    // Clearing primary_owner on child-2 frees owner-1 for child-3.
    let mut clear_write = write_existing(TENANT_A, "child", "child-2", "2026-03-01", None, false);
    clear_write.clear_fields = vec![FieldId::from("primary_owner")];
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "clear-child-2",
            vec![clear_write],
        ))
        .expect("clear unique relation on child-2");
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "child-3-claims-owner-1",
            vec![write_new(
                TENANT_A,
                "child",
                "child-3",
                "2026-03-01",
                Some(child_values(
                    "Child 3",
                    Some("CODE-3"),
                    Some(RecordKey::RecordId(owner_1_a)),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect("reuse owner-1 after clear");

    // Tombstoning child-3 frees owner-1 for child-4.
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "tombstone-child-3",
            vec![write_existing(
                TENANT_A,
                "child",
                "child-3",
                "2026-04-01",
                None,
                true,
            )],
        ))
        .expect("tombstone child-3");
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "child-4-claims-owner-1",
            vec![write_new(
                TENANT_A,
                "child",
                "child-4",
                "2026-04-01",
                Some(child_values(
                    "Child 4",
                    Some("CODE-4"),
                    Some(RecordKey::RecordId(owner_1_a)),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect("reuse owner-1 after tombstone");

    // Sequential handoff: clear child-4 off owner-1, then assign child-5 to owner-1.
    let mut clear_child_4 = write_existing(TENANT_A, "child", "child-4", "2026-05-01", None, false);
    clear_child_4.clear_fields = vec![FieldId::from("primary_owner")];
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "handoff-clear-child-4",
            vec![clear_child_4],
        ))
        .expect("clear child-4 before reassigning owner-1");
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "handoff-claim-child-5",
            vec![write_new(
                TENANT_A,
                "child",
                "child-5",
                "2026-05-01",
                Some(child_values(
                    "Child 5",
                    Some("CODE-5"),
                    Some(RecordKey::RecordId(owner_1_a)),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect("reuse owner-1 on child-5 after clearing child-4");
}

#[test]
fn unique_relation_drafts_coexist_and_conflict_at_approval() {
    let schema = controlled_schema(TENANT_A, "2026-08-05.v1", true);
    let Some(mut fixture) = Fixture::connect(&schema) else {
        return;
    };
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "seed-owners",
            vec![
                write_new(
                    TENANT_A,
                    "owner",
                    "owner-1",
                    "2026-01-01",
                    Some(owner_values("Owner 1")),
                    false,
                ),
                write_new(
                    TENANT_A,
                    "owner",
                    "owner-2",
                    "2026-01-01",
                    Some(owner_values("Owner 2")),
                    false,
                ),
            ],
        ))
        .expect("seed owners");
    let owner_1_id = fixture.record_id(TENANT_A, "owner", "owner-1");
    let owner_2_id = fixture.record_id(TENANT_A, "owner", "owner-2");

    // Two drafts targeting the same canonical owner (both by record_id) coexist.
    let draft_1 = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Draft,
            "draft-1",
            vec![write_new(
                TENANT_A,
                "child",
                "draft-child-1",
                "2026-01-01",
                Some(child_values(
                    "Draft Child 1",
                    None,
                    Some(RecordKey::RecordId(fixture_record_id(
                        TENANT_A, "owner", "owner-1",
                    ))),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect("save first conflicting draft");
    let draft_2 = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Draft,
            "draft-2",
            vec![write_new(
                TENANT_A,
                "child",
                "draft-child-2",
                "2026-01-01",
                Some(child_values(
                    "Draft Child 2",
                    None,
                    Some(RecordKey::RecordId(owner_1_id)),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect("save second conflicting draft");

    fixture
        .approve(TENANT_A, draft_1.id)
        .expect("approve first draft");
    let err = fixture
        .approve(TENANT_A, draft_2.id)
        .expect_err("reject second draft at approval");
    assert_eq!(
        err.into_envelope(),
        unique_conflict_envelope("child", "primary_owner", &owner_1_id.to_string())
    );
    let draft_2_status: String = fixture
        .client
        .query_one(
            "select status from change_set where id = $1",
            &[&draft_2.id],
        )
        .unwrap()
        .get(0);
    assert_eq!(draft_2_status, "draft");

    // One draft containing two children claiming the same owner fails at approval.
    let internal_dup_draft = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Draft,
            "draft-internal-dup",
            vec![
                write_new(
                    TENANT_A,
                    "child",
                    "internal-a",
                    "2026-01-01",
                    Some(child_values(
                        "Internal A",
                        None,
                        Some(RecordKey::RecordId(fixture_record_id(
                            TENANT_A, "owner", "owner-2",
                        ))),
                        None,
                        None,
                    )),
                    false,
                ),
                write_new(
                    TENANT_A,
                    "child",
                    "internal-b",
                    "2026-01-01",
                    Some(child_values(
                        "Internal B",
                        None,
                        Some(RecordKey::RecordId(owner_2_id)),
                        None,
                        None,
                    )),
                    false,
                ),
            ],
        ))
        .expect("save internal-dup draft");
    let internal_err = fixture
        .approve(TENANT_A, internal_dup_draft.id)
        .expect_err("reject internal duplicate unique relation at draft approval");
    assert_eq!(
        internal_err.into_envelope(),
        unique_conflict_envelope("child", "primary_owner", &owner_2_id.to_string())
    );

    // One draft containing two children with NULL unique relations MUST succeed at approval.
    let null_draft = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Draft,
            "draft-two-nulls",
            vec![
                write_new(
                    TENANT_A,
                    "child",
                    "null-draft-a",
                    "2026-01-01",
                    Some(child_values("Null Draft A", None, None, None, None)),
                    false,
                ),
                write_new(
                    TENANT_A,
                    "child",
                    "null-draft-b",
                    "2026-01-01",
                    Some(child_values("Null Draft B", None, None, None, None)),
                    false,
                ),
            ],
        ))
        .expect("save two-null draft");
    fixture
        .approve(TENANT_A, null_draft.id)
        .expect("approve draft containing multiple null unique relations");
}

#[test]
fn unique_relation_concurrent_writes_and_concurrent_draft_approvals_conflict_cleanly() {
    let schema = controlled_schema(TENANT_A, "2026-08-05.v1", true);
    let Some(mut fixture) = Fixture::connect(&schema) else {
        return;
    };
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "seed-owners",
            vec![
                write_new(
                    TENANT_A,
                    "owner",
                    "owner-1",
                    "2026-01-01",
                    Some(owner_values("Owner 1")),
                    false,
                ),
                write_new(
                    TENANT_A,
                    "owner",
                    "owner-2",
                    "2026-01-01",
                    Some(owner_values("Owner 2")),
                    false,
                ),
            ],
        ))
        .expect("seed owners");
    let owner_1_id = fixture.record_id(TENANT_A, "owner", "owner-1");
    let owner_2_id = fixture.record_id(TENANT_A, "owner", "owner-2");

    // 1. Concurrent mainline writes (TX1 and TX2 both use record_id).
    let req_1 = serde_json::to_value(apply_request(
        TENANT_A,
        ApplyMode::Mainline,
        "race-mainline-1",
        vec![write_new(
            TENANT_A,
            "child",
            "race-child-1",
            "2026-01-01",
            Some(child_values(
                "Race 1",
                None,
                Some(RecordKey::RecordId(owner_1_id)),
                None,
                None,
            )),
            false,
        )],
    ))
    .unwrap();
    let req_2 = serde_json::to_value(apply_request(
        TENANT_A,
        ApplyMode::Mainline,
        "race-mainline-2",
        vec![write_new(
            TENANT_A,
            "child",
            "race-child-2",
            "2026-01-01",
            Some(child_values(
                "Race 2",
                None,
                Some(RecordKey::RecordId(fixture_record_id(
                    TENANT_A, "owner", "owner-1",
                ))),
                None,
                None,
            )),
            false,
        )],
    ))
    .unwrap();

    let mut tx = fixture.client.transaction().unwrap();
    let first_resp: Value = tx
        .query_one("select kernel_apply_change_set($1::jsonb)", &[&req_1])
        .unwrap()
        .get(0);
    assert_eq!(first_resp["ok"], true, "{first_resp:#}");

    let db_url = fixture.database_url.clone();
    let schema_name = fixture.schema_name.clone();
    let (started_tx, started_rx) = mpsc::channel();
    let (result_tx, result_rx) = mpsc::channel();
    let contender = thread::spawn(move || {
        let mut client = connect_postgres(&db_url).unwrap();
        client
            .batch_execute(&format!("set search_path to \"{schema_name}\""))
            .unwrap();
        trusted_human::select(&mut client, "tester");
        started_tx.send(()).unwrap();
        let resp: Value = client
            .query_one("select kernel_apply_change_set($1::jsonb)", &[&req_2])
            .unwrap()
            .get(0);
        result_tx.send(resp).unwrap();
    });
    started_rx.recv().unwrap();
    assert!(result_rx.recv_timeout(Duration::from_millis(100)).is_err());
    tx.commit().unwrap();
    let raced_resp = result_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    contender.join().unwrap();
    assert_eq!(raced_resp["ok"], false, "{raced_resp:#}");
    assert_eq!(
        raced_resp["error"],
        serde_json::to_value(unique_conflict_envelope(
            "child",
            "primary_owner",
            &owner_1_id.to_string()
        ))
        .unwrap()
    );

    // 2. Concurrent draft approvals for owner-2.
    let draft_a = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Draft,
            "race-draft-a",
            vec![write_new(
                TENANT_A,
                "child",
                "race-draft-child-a",
                "2026-01-01",
                Some(child_values(
                    "Race Draft A",
                    None,
                    Some(RecordKey::RecordId(fixture_record_id(
                        TENANT_A, "owner", "owner-2",
                    ))),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect("create draft A");
    let draft_b = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Draft,
            "race-draft-b",
            vec![write_new(
                TENANT_A,
                "child",
                "race-draft-child-b",
                "2026-01-01",
                Some(child_values(
                    "Race Draft B",
                    None,
                    Some(RecordKey::RecordId(owner_2_id)),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect("create draft B");

    let approve_a = json!({"app_id": APP_ID, "customer_id": TENANT_A, "change_set_id": draft_a.id});
    let approve_b = json!({"app_id": APP_ID, "customer_id": TENANT_A, "change_set_id": draft_b.id});

    let mut tx = fixture.client.transaction().unwrap();
    let approved_a: Value = tx
        .query_one(
            "select kernel_approve_draft_change_set($1::jsonb)",
            &[&approve_a],
        )
        .unwrap()
        .get(0);
    assert_eq!(approved_a["ok"], true, "{approved_a:#}");

    let db_url = fixture.database_url.clone();
    let schema_name = fixture.schema_name.clone();
    let (started_tx, started_rx) = mpsc::channel();
    let (result_tx, result_rx) = mpsc::channel();
    let contender = thread::spawn(move || {
        let mut client = connect_postgres(&db_url).unwrap();
        client
            .batch_execute(&format!("set search_path to \"{schema_name}\""))
            .unwrap();
        trusted_human::select(&mut client, "tester");
        started_tx.send(()).unwrap();
        let resp: Value = client
            .query_one(
                "select kernel_approve_draft_change_set($1::jsonb)",
                &[&approve_b],
            )
            .unwrap()
            .get(0);
        result_tx.send(resp).unwrap();
    });
    started_rx.recv().unwrap();
    assert!(result_rx.recv_timeout(Duration::from_millis(100)).is_err());
    tx.commit().unwrap();
    let raced_approval = result_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    contender.join().unwrap();
    assert_eq!(raced_approval["ok"], false, "{raced_approval:#}");
    assert_eq!(
        raced_approval["error"],
        serde_json::to_value(unique_conflict_envelope(
            "child",
            "primary_owner",
            &owner_2_id.to_string()
        ))
        .unwrap()
    );

    // 3. Direct DB-level 23505 on unique relation index maps to canonical UUID with record_id input.
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "seed-owner-3",
            vec![write_new(
                TENANT_A,
                "owner",
                "owner-3",
                "2026-01-01",
                Some(owner_values("Owner 3")),
                false,
            )],
        ))
        .expect("seed owner-3");
    let owner_3_id = fixture.record_id(TENANT_A, "owner", "owner-3");
    fixture
        .client
        .batch_execute(
            r#"
            create function simulate_unique_relation_23505()
            returns trigger language plpgsql as $$
            begin
              raise exception using
                errcode = '23505',
                message = 'simulated concurrent unique relation violation',
                constraint = 'child_version_primary_owner_live_unique_idx';
            end
            $$;
            create trigger simulate_unique_relation_23505
            before insert on child_version
            for each row execute function simulate_unique_relation_23505();
            "#,
        )
        .expect("install 23505 trigger");
    let db_23505_err = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "trigger-23505-ext",
            vec![write_new(
                TENANT_A,
                "child",
                "child-trigger",
                "2026-01-01",
                Some(child_values(
                    "Trigger Child",
                    None,
                    Some(RecordKey::RecordId(fixture_record_id(
                        TENANT_A, "owner", "owner-3",
                    ))),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect_err("23505 trigger returns canonical unique_field_conflict");
    assert_eq!(
        db_23505_err.into_envelope(),
        unique_conflict_envelope("child", "primary_owner", &owner_3_id.to_string())
    );
}

#[test]
fn unique_relation_schema_install_detects_preexisting_live_duplicates() {
    let mut schema_v1 = controlled_schema(TENANT_A, "2026-08-05.v1", false);
    let mut schema_v2 = controlled_schema(TENANT_A, "2026-08-05.v2", true);
    // Keep required checks out of this mixed SQL-bundle + Rust materialize_schema
    // duplicate-detection test (schema-compiler scopes required checks to open mainline).
    for schema in [&mut schema_v1, &mut schema_v2] {
        for model in &mut schema.models {
            if model.kind == ModelKind::Entity {
                for field in &mut model.fields {
                    field.required = false;
                }
            }
        }
    }
    let Some(mut fixture) = Fixture::connect(&schema_v1) else {
        return;
    };

    // Under v1 (non-unique), two live children can share owner-1.
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "v1-seed",
            vec![
                write_new(
                    TENANT_A,
                    "owner",
                    "owner-1",
                    "2026-01-01",
                    Some(owner_values("Owner 1")),
                    false,
                ),
                write_new(
                    TENANT_A,
                    "child",
                    "child-a",
                    "2026-01-01",
                    Some(child_values(
                        "Child A",
                        None,
                        Some(RecordKey::RecordId(fixture_record_id(
                            TENANT_A, "owner", "owner-1",
                        ))),
                        None,
                        None,
                    )),
                    false,
                ),
                write_new(
                    TENANT_A,
                    "child",
                    "child-b",
                    "2026-01-01",
                    Some(child_values(
                        "Child B",
                        None,
                        Some(RecordKey::RecordId(fixture_record_id(
                            TENANT_A, "owner", "owner-1",
                        ))),
                        None,
                        None,
                    )),
                    false,
                ),
            ],
        ))
        .expect("allow duplicate relation while non-unique");
    let owner_1_id = fixture.record_id(TENANT_A, "owner", "owner-1");

    // Installing v2 SQL bundle MUST fail loudly due to preexisting live duplicate.
    let v2_manifest =
        compile_sql_artifact_manifest(&compiled_manifest(schema_v2.clone())).expect("compile v2");
    let v2_bundle = render_sql_artifact_bundle(&v2_manifest);
    let install_err = fixture
        .client
        .batch_execute(&v2_bundle)
        .expect_err("reject v2 SQL bundle install over preexisting duplicate live relation");
    let db_err = install_err
        .as_db_error()
        .expect("PostgreSQL unique violation error");
    assert_eq!(db_err.code(), &postgres::error::SqlState::RAISE_EXCEPTION);
    assert!(
        db_err
            .message()
            .contains("Cannot make child.primary_owner unique."),
        "unexpected error message: {}",
        db_err.message()
    );
    fixture
        .client
        .batch_execute("rollback")
        .expect("rollback failed v2 bundle transaction");

    // Rust materialize_schema ALSO rejects preexisting live duplicates with SchemaDrift.
    let mut rust_v2 = schema_v2.clone();
    rust_v2.models.retain(|m| m.kind == ModelKind::Entity);
    rust_v2
        .models
        .iter_mut()
        .find(|m| m.id == ModelId::from("child"))
        .unwrap()
        .fields
        .retain(|f| f.id != FieldId::from("primary_category"));
    let drift_err = materialize_schema(&mut fixture.client, &rust_v2)
        .expect_err("reject Rust materialize_schema over preexisting duplicate live relation");
    assert!(
        matches!(
            &drift_err,
            DbError::SchemaDrift { object, details }
                if object == "child_version.child_version_primary_owner_live_unique_idx"
                    && details.contains(&owner_1_id.to_string())
        ),
        "unexpected drift error: {drift_err:?}"
    );

    // Tombstone child-b (historical closed duplicate row remains, but only one live head remains).
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "dedup-tombstone-child-b",
            vec![write_existing(
                TENANT_A,
                "child",
                "child-b",
                "2026-02-01",
                None,
                true,
            )],
        ))
        .expect("deduplicate live head via tombstone");

    // Installing v2 SQL bundle now succeeds and enforces uniqueness on subsequent writes.
    fixture
        .client
        .batch_execute(&v2_bundle)
        .expect("install v2 SQL bundle after deduplicating live heads");
    fixture.activate_schema(&schema_v2);

    let post_upgrade_conflict = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "post-v2-dup",
            vec![write_new(
                TENANT_A,
                "child",
                "child-c",
                "2026-03-01",
                Some(child_values(
                    "Child C",
                    None,
                    Some(RecordKey::RecordId(owner_1_id)),
                    None,
                    None,
                )),
                false,
            )],
        ))
        .expect_err("enforce unique relation after v2 install");
    assert_eq!(
        post_upgrade_conflict.into_envelope(),
        unique_conflict_envelope("child", "primary_owner", &owner_1_id.to_string())
    );
}

#[test]
fn unique_relation_on_lookup_model_enforces_canonical_uuid_across_apply_draft_and_revert() {
    let schema = lookup_unique_relation_schema(TENANT_A);
    let Some(mut fixture) = Fixture::connect(&schema) else {
        return;
    };
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "seed-owners",
            vec![
                write_new(
                    TENANT_A,
                    "owner",
                    "owner-1",
                    "2026-01-01",
                    Some(owner_values("Owner 1")),
                    false,
                ),
                write_new(
                    TENANT_A,
                    "owner",
                    "owner-2",
                    "2026-01-01",
                    Some(owner_values("Owner 2")),
                    false,
                ),
            ],
        ))
        .expect("seed owners");
    let owner_1_id = fixture.record_id(TENANT_A, "owner", "owner-1");
    let owner_2_id = fixture.record_id(TENANT_A, "owner", "owner-2");

    let slot_values = |name: &str, owner: RecordKey| {
        BTreeMap::from([
            (FieldId::from("name"), FieldValue::Text(name.to_string())),
            (FieldId::from("owner"), FieldValue::Relation(owner)),
        ])
    };

    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "slot-1-create",
            vec![write_new(
                TENANT_A,
                "slot",
                "slot-1",
                "2026-01-01",
                Some(slot_values(
                    "Slot 1",
                    RecordKey::RecordId(fixture_record_id(TENANT_A, "owner", "owner-1")),
                )),
                false,
            )],
        ))
        .expect("create lookup slot-1");

    let dup_apply = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "slot-2-dup",
            vec![write_new(
                TENANT_A,
                "slot",
                "slot-2",
                "2026-01-01",
                Some(slot_values("Slot 2", RecordKey::RecordId(owner_1_id))),
                false,
            )],
        ))
        .expect_err("reject duplicate lookup unique relation on apply");
    assert_eq!(
        dup_apply.into_envelope(),
        unique_conflict_envelope("slot", "owner", &owner_1_id.to_string())
    );

    let draft_dup = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Draft,
            "slot-2-draft",
            vec![write_new(
                TENANT_A,
                "slot",
                "slot-2",
                "2026-01-01",
                Some(slot_values("Slot 2", RecordKey::RecordId(owner_1_id))),
                false,
            )],
        ))
        .expect("allow conflicting lookup draft");
    let dup_approve = fixture
        .approve(TENANT_A, draft_dup.id)
        .expect_err("reject conflicting lookup unique relation on draft approval");
    assert_eq!(
        dup_approve.into_envelope(),
        unique_conflict_envelope("slot", "owner", &owner_1_id.to_string())
    );

    let reparent = fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "slot-1-reparent",
            vec![write_existing(
                TENANT_A,
                "slot",
                "slot-1",
                "2026-02-01",
                Some(slot_values("Slot 1", RecordKey::RecordId(owner_2_id))),
                false,
            )],
        ))
        .expect("reparent lookup slot-1");
    fixture
        .apply(&apply_request(
            TENANT_A,
            ApplyMode::Mainline,
            "slot-3-claim",
            vec![write_new(
                TENANT_A,
                "slot",
                "slot-3",
                "2026-02-01",
                Some(slot_values("Slot 3", RecordKey::RecordId(owner_1_id))),
                false,
            )],
        ))
        .expect("reuse owner-1 on lookup slot-3");
    let dup_revert = fixture
        .revert(TENANT_A, reparent.id, "slot-1-revert")
        .expect_err("reject lookup revert reopen conflict");
    assert_eq!(
        dup_revert.into_envelope(),
        unique_conflict_envelope("slot", "owner", &owner_1_id.to_string())
    );
}
