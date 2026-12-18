mod support;
use std::{env, str::FromStr};
use support::connect_postgres;

use kernel::{
    validate_schema, AppId, CustomerId, Field, FieldId, FieldType, Model, ModelId, ModelKind,
    Schema, SchemaVersion,
};
use postgres::{Config, NoTls};
use schema_compiler::{
    compile_manifest_json, compile_sql_artifact_manifest, render_sql_artifact_bundle,
};
use serde_json::{json, Value};
use uuid::Uuid;

const APP_ID: &str = "entity_many_rel_fixture";
const CUSTOMER_ID: &str = "tenant_a";
const VERSION: &str = "entity-many-rel-v1";

fn test_database_url() -> Option<String> {
    env::var("KERNEL_TEST_DATABASE_URL")
        .ok()
        .or_else(|| env::var("PLATFORM_TEST_DATABASE_URL").ok())
        .filter(|value| !value.trim().is_empty())
}

fn entity_many_manifest(with_policy: bool) -> Value {
    let mut manifest = json!({
        "app_id": APP_ID,
        "customer_id": CUSTOMER_ID,
        "version": VERSION,
        "label": "Entity Many Relations Fixture",
        "models": [
            {
                "id": "tag",
                "kind": "lookup",
                "label": "Tag",
                "display_field_id": "name",
                "fields": [
                    { "id": "name", "label": "Name", "type": "text", "required": true }
                ]
            },
            {
                "id": "deal",
                "kind": "entity",
                "label": "Deal",
                "fields": [
                    { "id": "name", "label": "Name", "type": "text", "required": true }
                ]
            },
            {
                "id": "note",
                "kind": "entity",
                "label": "Note",
                "fields": [
                    { "id": "title", "label": "Title", "type": "text", "required": true }
                ],
                "many_relations": [
                    { "id": "deals", "label": "Deals", "target_model": "deal" },
                    { "id": "tags", "label": "Tags", "target_model": "tag" }
                ]
            }
        ]
    });

    if with_policy {
        manifest["authorization"] = json!({
            "roles": [
                { "id": "editor" },
                { "id": "limited" }
            ],
            "grants": [
                {
                    "role": "editor",
                    "model": "tag",
                    "operations": ["create", "read", "update"],
                    "read_fields": ["$id", "name"],
                    "write_fields": ["name"],
                    "record": { "kind": "all" }
                },
                {
                    "role": "editor",
                    "model": "deal",
                    "operations": ["create", "read", "update"],
                    "read_fields": ["$id", "name"],
                    "write_fields": ["name"],
                    "record": { "kind": "all" }
                },
                {
                    "role": "editor",
                    "model": "note",
                    "operations": ["create", "read", "update"],
                    "read_fields": ["$id", "title", "deals", "tags"],
                    "write_fields": ["title", "deals", "tags"],
                    "record": { "kind": "all" }
                },
                {
                    "role": "limited",
                    "model": "note",
                    "operations": ["create", "read", "update"],
                    "read_fields": ["$id", "title"],
                    "write_fields": ["title"],
                    "record": { "kind": "all" }
                }
            ]
        });
    }
    manifest
}

fn call_jsonb(client: &mut postgres::Client, function: &str, request: &Value) -> Value {
    client
        .query_one(&format!("select {function}($1::jsonb)"), &[request])
        .unwrap_or_else(|error| panic!("{function} failed: {error}"))
        .get::<_, Value>(0)
}

#[test]
fn validation_reserves_many_relations_system_column_name() {
    let schema = Schema {
        app_id: AppId::from("reserve_test"),
        customer_id: CustomerId::from("tenant_a"),
        version: SchemaVersion::from("v1"),
        models: vec![Model {
            id: ModelId::from("note"),
            kind: ModelKind::Entity,
            label: "Note".to_string(),
            fields: vec![Field {
                id: FieldId::from("many_relations"),
                label: "Many Relations".to_string(),
                field_type: FieldType::Text,
                ..Field::default()
            }],
            ..Model::default()
        }],
        custom_fields: vec![],
        change_types: vec![],
        agent_writes: None,
    };
    let issues = validate_schema(&schema).expect_err("expected system_column_collision error");
    assert!(
        issues
            .issues
            .iter()
            .any(|issue| issue.code == "system_column_collision"),
        "expected system_column_collision issue, got: {issues:?}"
    );
}

#[test]
fn entity_many_relations_mainline_drafts_reads_diff_history_and_where_contains() {
    let Some(database_url) = test_database_url() else {
        return;
    };
    let compiled =
        compile_manifest_json(&entity_many_manifest(false).to_string()).expect("compile manifest");
    let manifest = compile_sql_artifact_manifest(&compiled).expect("compile SQL bundle");
    let bundle = render_sql_artifact_bundle(&manifest);
    let mut client = connect_postgres(&database_url).expect("connect PG");
    let schema = format!("kernel_entity_many_{}", Uuid::new_v4().simple());

    client
        .batch_execute(&format!(
            "create schema \"{schema}\"; set search_path to \"{schema}\", public;"
        ))
        .expect("create schema");
    client.batch_execute(&bundle).expect("install bundle");

    let schema_json = serde_json::to_value(&compiled.schema).expect("serialize schema");
    client
        .execute(
            "insert into schema_revision (app_id,customer_id,version,base_schema,customer_overlay,schema,activated_at) values ($1,$2,$3,$4,'{}'::jsonb,$4,now())",
            &[&APP_ID, &CUSTOMER_ID, &VERSION, &schema_json],
        )
        .expect("insert active schema revision");
    client
        .execute(
            "insert into lookup_storage_authority (app_id,customer_id,model_id,schema_hash,authority,legacy_record_table,legacy_version_table,activated_at) values ($1,$2,'tag',repeat('a',64),'generic','tag_record','tag_version',now())",
            &[&APP_ID, &CUSTOMER_ID],
        )
        .expect("insert lookup storage authority");
    client
        .batch_execute(&format!(
            "select set_config('kernel.app_id','{APP_ID}',false), set_config('kernel.customer_id','{CUSTOMER_ID}',false);"
        ))
        .expect("set tenant scope");

    let t1 = "00000000-0000-0000-0000-000000000101";
    let t2 = "00000000-0000-0000-0000-000000000102";
    let d1 = "00000000-0000-0000-0000-000000000201";
    let d2 = "00000000-0000-0000-0000-000000000202";
    let n1 = "00000000-0000-0000-0000-000000000301";
    let n2 = "00000000-0000-0000-0000-000000000302";

    // Seed targets (lookups + entities)
    let seed = call_jsonb(
        &mut client,
        "kernel_apply_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "idempotency_key": "seed_targets_01",
            "source_kind": "test",
            "mode": "mainline",
            "writes": [
                {
                    "model_id": "tag",
                    "new_record_id": t1,
                    "effective_start": "2026-01-01",
                    "values": { "name": { "type": "text", "value": "urgent" } }
                },
                {
                    "model_id": "tag",
                    "new_record_id": t2,
                    "effective_start": "2026-01-01",
                    "values": { "name": { "type": "text", "value": "followup" } }
                },
                {
                    "model_id": "deal",
                    "new_record_id": d1,
                    "effective_start": "2026-01-01",
                    "values": { "name": { "type": "text", "value": "Alpha" } }
                },
                {
                    "model_id": "deal",
                    "new_record_id": d2,
                    "effective_start": "2026-01-01",
                    "values": { "name": { "type": "text", "value": "Beta" } }
                }
            ]
        }),
    );
    assert_eq!(seed["ok"], true, "seed failed: {seed}");

    // Duplicate targets in relation_list rejected
    let dup = call_jsonb(
        &mut client,
        "kernel_apply_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "idempotency_key": "dup_note_01",
            "source_kind": "test",
            "mode": "mainline",
            "writes": [{
                "model_id": "note",
                "new_record_id": n1,
                "effective_start": "2026-01-02",
                "values": {
                    "title": { "type": "text", "value": "Dup" },
                    "deals": {
                        "type": "relation_list",
                        "value": [
                            { "type": "record_id", "value": d1 },
                            { "type": "record_id", "value": d1 }
                        ]
                    }
                }
            }]
        }),
    );
    assert_eq!(dup["ok"], false, "expected duplicate rejection: {dup}");

    // Create note n1 with both entity and lookup many_relations
    let create_req = json!({
        "app_id": APP_ID,
        "customer_id": CUSTOMER_ID,
        "schema_version": VERSION,
        "idempotency_key": "create_note_01",
        "source_kind": "test",
        "mode": "mainline",
        "writes": [{
            "model_id": "note",
            "new_record_id": n1,
            "effective_start": "2026-01-02",
            "values": {
                "title": { "type": "text", "value": "Initial" },
                "deals": {
                    "type": "relation_list",
                    "value": [
                        { "type": "record_id", "value": d1 },
                        { "type": "record_id", "value": d2 }
                    ]
                },
                "tags": {
                    "type": "relation_list",
                    "value": [{ "type": "record_id", "value": t1 }]
                }
            }
        }]
    });
    let created = call_jsonb(&mut client, "kernel_apply_change_set", &create_req);
    assert_eq!(created["ok"], true, "create note failed: {created}");

    // Idempotent replay succeeds with same change_set_id
    let replayed = call_jsonb(&mut client, "kernel_apply_change_set", &create_req);
    assert_eq!(replayed["ok"], true, "replay failed: {replayed}");
    assert_eq!(replayed["data"]["id"], created["data"]["id"]);

    // kernel_read_visible_records returns entity many_relations
    let read_rec = call_jsonb(
        &mut client,
        "kernel_read_visible_records",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "model_id": "note",
            "as_of": "2026-01-02"
        }),
    );
    assert_eq!(read_rec["ok"], true, "read_rec: {read_rec}");
    assert_eq!(
        read_rec["data"][0]["many_relations"]["deals"],
        json!([d1, d2])
    );
    assert_eq!(read_rec["data"][0]["many_relations"]["tags"], json!([t1]));

    // Lookup reference count sees entity many_relations pointing at lookup tag
    let ref_t1 = call_jsonb(
        &mut client,
        "kernel_lookup_reference_count",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "model_id": "tag",
            "record_id": t1,
            "as_of": "2026-01-02"
        }),
    );
    assert_eq!(ref_t1["ok"], true, "ref_t1: {ref_t1}");
    assert_eq!(ref_t1["data"]["count"], json!(1), "ref_t1: {ref_t1}");

    // Partial scalar-only update MUST carry forward existing many_relations
    let partial = call_jsonb(
        &mut client,
        "kernel_apply_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "idempotency_key": "partial_note_01",
            "source_kind": "test",
            "mode": "mainline",
            "writes": [{
                "model_id": "note",
                "record_key": { "type": "record_id", "value": n1 },
                "effective_start": "2026-01-03",
                "values": { "title": { "type": "text", "value": "Renamed" } }
            }]
        }),
    );
    assert_eq!(partial["ok"], true, "partial update failed: {partial}");
    let after_partial = call_jsonb(
        &mut client,
        "kernel_read_visible_records",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "model_id": "note",
            "as_of": "2026-01-03"
        }),
    );
    assert_eq!(
        after_partial["data"][0]["many_relations"]["deals"],
        json!([d1, d2])
    );
    assert_eq!(
        after_partial["data"][0]["many_relations"]["tags"],
        json!([t1])
    );

    // Replace deals and clear tags
    let updated = call_jsonb(
        &mut client,
        "kernel_apply_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "idempotency_key": "replace_clear_note_01",
            "source_kind": "test",
            "mode": "mainline",
            "writes": [{
                "model_id": "note",
                "record_key": { "type": "record_id", "value": n1 },
                "effective_start": "2026-01-04",
                "values": {
                    "deals": {
                        "type": "relation_list",
                        "value": [{ "type": "record_id", "value": d2 }]
                    }
                },
                "clear_fields": ["tags"]
            }]
        }),
    );
    assert_eq!(updated["ok"], true, "replace/clear failed: {updated}");
    let updated_cs_id = updated["data"]["id"].clone();

    // Lookup reference count drops to 0 after clear
    let ref_t1_after = call_jsonb(
        &mut client,
        "kernel_lookup_reference_count",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "model_id": "tag",
            "record_id": t1,
            "as_of": "2026-01-04"
        }),
    );
    assert_eq!(ref_t1_after["data"]["count"], json!(0));

    // kernel_change_set_diff includes entity many_relations changes
    let diff = call_jsonb(
        &mut client,
        "kernel_change_set_diff",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "change_set_id": updated_cs_id
        }),
    );
    assert_eq!(diff["ok"], true, "diff failed: {diff}");
    let changes = diff["data"]["records"][0]["fields"].as_array().unwrap();
    assert!(
        changes.iter().any(|c| c["field_id"] == "deals"
            && c["after"]["value"] == json!([{ "type": "record_id", "value": d2 }])),
        "expected deals diff, got: {changes:?}"
    );
    assert!(
        changes
            .iter()
            .any(|c| c["field_id"] == "tags" && c["after"]["value"] == json!([])),
        "expected tags clear diff, got: {changes:?}"
    );

    // kernel_field_history returns entity many_relations history
    let history = call_jsonb(
        &mut client,
        "kernel_field_history",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "model_id": "note",
            "record_id": n1,
            "field_id": "deals"
        }),
    );
    assert_eq!(history["ok"], true, "history failed: {history}");
    let entries = history["data"].as_array().unwrap();
    assert!(
        entries.len() >= 2,
        "expected at least 2 deals history entries: {entries:?}"
    );

    // kernel_data_query where contains on relation_list (including when field is omitted from select)
    let q_match = call_jsonb(
        &mut client,
        "kernel_data_query",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "model_id": "note",
            "as_of": "2026-01-04",
            "kind": "list",
            "select": ["$id", "title"],
            "where": [{ "field": "deals", "op": "contains", "value": d2 }]
        }),
    );
    assert_eq!(q_match["ok"], true, "where contains failed: {q_match}");
    assert_eq!(q_match["data"].as_array().unwrap().len(), 1);
    assert_eq!(q_match["data"][0]["record_id"], n1);

    let q_miss = call_jsonb(
        &mut client,
        "kernel_data_query",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "model_id": "note",
            "as_of": "2026-01-04",
            "kind": "list",
            "where": [{ "field": "deals", "op": "contains", "value": d1 }]
        }),
    );
    assert_eq!(q_miss["ok"], true);
    assert_eq!(q_miss["data"].as_array().unwrap().len(), 0);

    // Unsupported op (isNull / eq) on relation_list is rejected
    let bad_op = call_jsonb(
        &mut client,
        "kernel_data_query",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "model_id": "note",
            "as_of": "2026-01-04",
            "kind": "list",
            "where": [{ "field": "deals", "op": "isNull" }]
        }),
    );
    assert_eq!(bad_op["ok"], false, "expected isNull rejection: {bad_op}");

    // Draft creation + pending draft overlay + where contains + concurrent target tombstone on approve
    let draft = call_jsonb(
        &mut client,
        "kernel_apply_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "idempotency_key": "draft_note_02",
            "source_kind": "test",
            "mode": "draft",
            "writes": [{
                "model_id": "note",
                "new_record_id": n2,
                "effective_start": "2026-01-05",
                "values": {
                    "title": { "type": "text", "value": "Draft Note" },
                    "deals": {
                        "type": "relation_list",
                        "value": [{ "type": "record_id", "value": d1 }]
                    },
                    "tags": {
                        "type": "relation_list",
                        "value": [{ "type": "record_id", "value": t2 }]
                    }
                }
            }]
        }),
    );
    assert_eq!(draft["ok"], true, "draft create failed: {draft}");
    let draft_cs_id = draft["data"]["id"].clone();

    // Pending-draft overlay + where contains finds n2
    let q_draft = call_jsonb(
        &mut client,
        "kernel_data_query",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "model_id": "note",
            "as_of": "2026-01-05",
            "kind": "list",
            "include_pending_drafts": true,
            "where": [{ "field": "deals", "op": "contains", "value": d1 }]
        }),
    );
    assert_eq!(q_draft["ok"], true, "draft overlay query failed: {q_draft}");
    assert_eq!(q_draft["data"].as_array().unwrap().len(), 1);
    assert_eq!(q_draft["data"][0]["record_id"], n2);
    assert_eq!(q_draft["data"][0]["many_relations"]["deals"], json!([d1]));
    assert_eq!(q_draft["data"][0]["many_relations"]["tags"], json!([t2]));

    // Tombstone d1 on mainline, then approving draft referencing d1 must fail
    let tomb_d1 = call_jsonb(
        &mut client,
        "kernel_apply_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "idempotency_key": "tombstone_d1_01",
            "source_kind": "test",
            "mode": "mainline",
            "writes": [{
                "model_id": "deal",
                "record_key": { "type": "record_id", "value": d1 },
                "effective_start": "2026-01-05",
                "tombstones_record": true
            }]
        }),
    );
    assert_eq!(tomb_d1["ok"], true);

    let approve_fail = call_jsonb(
        &mut client,
        "kernel_approve_draft_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "change_set_id": draft_cs_id
        }),
    );
    assert_eq!(
        approve_fail["ok"], false,
        "approving draft with tombstoned entity many-relation target must fail: {approve_fail}"
    );
    assert_eq!(approve_fail["error"]["code"], "tombstoned_record");

    // Forward-referenced new_record_id in the same mainline batch (source before target)
    let d3 = "00000000-0000-0000-0000-000000000203";
    let n3 = "00000000-0000-0000-0000-000000000303";
    let forward_batch = call_jsonb(
        &mut client,
        "kernel_apply_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "idempotency_key": "forward_ref_note_before_deal_01",
            "source_kind": "test",
            "mode": "mainline",
            "writes": [
                {
                    "model_id": "note",
                    "new_record_id": n3,
                    "effective_start": "2026-01-06",
                    "values": {
                        "title": { "type": "text", "value": "Forward Note" },
                        "deals": {
                            "type": "relation_list",
                            "value": [{ "type": "record_id", "value": d3 }]
                        }
                    }
                },
                {
                    "model_id": "deal",
                    "new_record_id": d3,
                    "effective_start": "2026-01-06",
                    "values": { "name": { "type": "text", "value": "Gamma" } }
                }
            ]
        }),
    );
    assert_eq!(
        forward_batch["ok"], true,
        "source-before-target entity many_relations batch failed: {forward_batch}"
    );
    let q_forward = call_jsonb(
        &mut client,
        "kernel_data_query",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "model_id": "note",
            "as_of": "2026-01-06",
            "kind": "list",
            "where": [{ "field": "deals", "op": "contains", "value": d3 }]
        }),
    );
    assert_eq!(q_forward["ok"], true);
    assert_eq!(q_forward["data"].as_array().unwrap().len(), 1);
    assert_eq!(q_forward["data"][0]["record_id"], n3);

    // Positive draft approval and revert of entity many_relations
    let good_draft = call_jsonb(
        &mut client,
        "kernel_apply_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "idempotency_key": "approve_revert_draft_01",
            "source_kind": "test",
            "mode": "draft",
            "writes": [{
                "model_id": "note",
                "record_key": { "type": "record_id", "value": n3 },
                "effective_start": "2026-01-07",
                "values": {
                    "deals": {
                        "type": "relation_list",
                        "value": [
                            { "type": "record_id", "value": d2 },
                            { "type": "record_id", "value": d3 }
                        ]
                    }
                }
            }]
        }),
    );
    assert_eq!(good_draft["ok"], true, "good draft failed: {good_draft}");
    let good_draft_cs = good_draft["data"]["id"].clone();
    let approved = call_jsonb(
        &mut client,
        "kernel_approve_draft_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "change_set_id": good_draft_cs
        }),
    );
    assert_eq!(approved["ok"], true, "approve draft failed: {approved}");
    let after_approve = call_jsonb(
        &mut client,
        "kernel_read_visible_records",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "model_id": "note",
            "record_ids": [n3],
            "as_of": "2026-01-07"
        }),
    );
    assert_eq!(
        after_approve["data"][0]["many_relations"]["deals"],
        json!([d2, d3])
    );

    let reverted = call_jsonb(
        &mut client,
        "kernel_revert_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "change_set_id": good_draft_cs,
            "idempotency_key": "revert_entity_many_01",
            "source_kind": "test"
        }),
    );
    assert_eq!(reverted["ok"], true, "revert failed: {reverted}");
    let after_revert = call_jsonb(
        &mut client,
        "kernel_read_visible_records",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "model_id": "note",
            "record_ids": [n3],
            "as_of": "2026-01-07"
        }),
    );
    assert_eq!(
        after_revert["data"][0]["many_relations"]["deals"],
        json!([d3])
    );

    // Backdated planned target update must NOT mask a later persisted tombstone (d1 tombstoned 2026-01-05)
    let n4 = "00000000-0000-0000-0000-000000000304";
    let masked_tombstone = call_jsonb(
        &mut client,
        "kernel_apply_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "idempotency_key": "masked_tombstone_many_rel_01",
            "source_kind": "test",
            "mode": "mainline",
            "writes": [
                {
                    "model_id": "deal",
                    "record_key": { "type": "record_id", "value": d1 },
                    "effective_start": "2026-01-02",
                    "values": { "name": { "type": "text", "value": "Alpha Backdated" } }
                },
                {
                    "model_id": "note",
                    "new_record_id": n4,
                    "effective_start": "2026-01-06",
                    "values": {
                        "title": { "type": "text", "value": "Should Fail" },
                        "deals": {
                            "type": "relation_list",
                            "value": [{ "type": "record_id", "value": d1 }]
                        }
                    }
                }
            ]
        }),
    );
    assert_eq!(
        masked_tombstone["ok"], false,
        "backdated target update must not mask later persisted tombstone: {masked_tombstone}"
    );
    assert_eq!(masked_tombstone["error"]["code"], "record_target_missing");

    // Draft tombstone of a note carrying a stale link to a deleted deal (d3) must still approve
    let tomb_d3 = call_jsonb(
        &mut client,
        "kernel_apply_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "idempotency_key": "tombstone_d3_for_stale_link_01",
            "source_kind": "test",
            "mode": "mainline",
            "writes": [{
                "model_id": "deal",
                "record_key": { "type": "record_id", "value": d3 },
                "effective_start": "2026-01-08",
                "tombstones_record": true
            }]
        }),
    );
    assert_eq!(tomb_d3["ok"], true, "tombstone d3 failed: {tomb_d3}");
    let draft_tomb_n3 = call_jsonb(
        &mut client,
        "kernel_apply_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "idempotency_key": "draft_tombstone_n3_stale_01",
            "source_kind": "test",
            "mode": "draft",
            "writes": [{
                "model_id": "note",
                "record_key": { "type": "record_id", "value": n3 },
                "effective_start": "2026-01-08",
                "tombstones_record": true
            }]
        }),
    );
    assert_eq!(
        draft_tomb_n3["ok"], true,
        "draft tombstone n3 failed: {draft_tomb_n3}"
    );
    let approve_tomb_n3 = call_jsonb(
        &mut client,
        "kernel_approve_draft_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "change_set_id": draft_tomb_n3["data"]["id"].clone()
        }),
    );
    assert_eq!(
        approve_tomb_n3["ok"], true,
        "approving draft tombstone with stale many_relations must succeed: {approve_tomb_n3}"
    );

    let _ = client.batch_execute(&format!(
        "set search_path to public; drop schema if exists \"{schema}\" cascade;"
    ));
}

#[test]
fn entity_many_relations_enforce_declared_authorization_policy() {
    let Some(database_url) = test_database_url() else {
        return;
    };
    let compiled = compile_manifest_json(&entity_many_manifest(true).to_string())
        .expect("compile policy manifest with entity many_relations");
    let manifest = compile_sql_artifact_manifest(&compiled).expect("compile SQL policy bundle");
    let bundle = render_sql_artifact_bundle(&manifest);
    let mut admin = connect_postgres(&database_url).expect("connect admin PG");
    let schema = format!("kernel_entity_many_policy_{}", Uuid::new_v4().simple());
    let principal = format!("entity_many_runtime_{}", Uuid::new_v4().simple());
    let password = format!("entity-many-runtime-test-{}", Uuid::new_v4().simple());

    admin
        .batch_execute(&format!(
            "create schema \"{schema}\"; set search_path to \"{schema}\", public;"
        ))
        .expect("create schema");
    admin.batch_execute(&bundle).expect("install policy bundle");

    let runtime_role: String = admin
        .query_one("select kernel_installer_capability_role('runtime')", &[])
        .expect("runtime role")
        .get(0);
    admin
        .batch_execute(&format!("grant \"{runtime_role}\" to session_user"))
        .expect("grant runtime role");

    let schema_json = serde_json::to_value(&compiled.schema).expect("serialize schema");
    admin
        .execute(
            "insert into schema_revision (app_id,customer_id,version,base_schema,customer_overlay,schema,activated_at) values ($1,$2,$3,$4,'{}'::jsonb,$4,now())",
            &[&APP_ID, &CUSTOMER_ID, &VERSION, &schema_json],
        )
        .expect("insert active policy revision");
    admin
        .execute(
            "select kernel_sync_schema_authorization_policy(id) from schema_revision where app_id=$1 and customer_id=$2 and version=$3",
            &[&APP_ID, &CUSTOMER_ID, &VERSION],
        )
        .expect("sync policy");

    admin
        .batch_execute(&format!(
            r#"
            create role "{principal}" login password '{password}' nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
            grant "{runtime_role}" to "{principal}";
            grant usage on schema "{schema}" to "{principal}";
            "#
        ))
        .expect("create runtime role");

    assert_eq!(
        call_jsonb(
            &mut admin,
            "kernel_bind_principal_scope",
            &json!({"principal_name": principal, "capability": "runtime", "app_id": APP_ID, "customer_id": CUSTOMER_ID}),
        )["ok"],
        true
    );
    assert_eq!(
        call_jsonb(
            &mut admin,
            "kernel_bind_actor_membership",
            &json!({"actor_kind": "human", "principal_name": principal, "app_id": APP_ID, "customer_id": CUSTOMER_ID, "actor_id": "actor_editor", "role": "editor", "active": true}),
        )["ok"],
        true
    );
    assert_eq!(
        call_jsonb(
            &mut admin,
            "kernel_bind_actor_membership",
            &json!({"actor_kind": "human", "principal_name": principal, "app_id": APP_ID, "customer_id": CUSTOMER_ID, "actor_id": "actor_limited", "role": "limited", "active": true}),
        )["ok"],
        true
    );

    let mut cfg = Config::from_str(&database_url).expect("parse database url");
    cfg.user(&principal).password(&password);
    let mut runtime = cfg.connect(NoTls).expect("connect as runtime principal");
    runtime
        .batch_execute(&format!("set search_path to \"{schema}\", public;"))
        .expect("set runtime search_path");

    let d1 = "00000000-0000-0000-0000-000000000401";
    let n1 = "00000000-0000-0000-0000-000000000402";
    let n2 = "00000000-0000-0000-0000-000000000403";

    // Editor creates deal + note referencing deal via many_relations
    runtime
        .batch_execute("set kernel.actor_id = 'actor_editor'")
        .expect("set editor actor");
    let created = call_jsonb(
        &mut runtime,
        "kernel_apply_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "actor_id": "actor_editor",
            "idempotency_key": "policy_editor_create_01",
            "source_kind": "test",
            "mode": "mainline",
            "writes": [
                {
                    "model_id": "deal",
                    "new_record_id": d1,
                    "effective_start": "2026-01-01",
                    "values": { "name": { "type": "text", "value": "Secured Deal" } }
                },
                {
                    "model_id": "note",
                    "new_record_id": n1,
                    "effective_start": "2026-01-01",
                    "values": {
                        "title": { "type": "text", "value": "Editor Note" },
                        "deals": {
                            "type": "relation_list",
                            "value": [{ "type": "record_id", "value": d1 }]
                        }
                    }
                }
            ]
        }),
    );
    assert_eq!(created["ok"], true, "editor apply failed: {created}");

    // Editor can filter note by deals contains d1
    let queried = call_jsonb(
        &mut runtime,
        "kernel_data_query",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "model_id": "note",
            "as_of": "2026-01-01",
            "kind": "list",
            "select": ["$id", "title", "deals"],
            "where": [{ "field": "deals", "op": "contains", "value": d1 }]
        }),
    );
    assert_eq!(queried["ok"], true, "editor query failed: {queried}");
    assert_eq!(queried["data"].as_array().unwrap().len(), 1);

    // Limited actor (no write/read grant on deals) is denied both write and where-contains
    runtime
        .batch_execute("set kernel.actor_id = 'actor_limited'")
        .expect("set limited actor");
    let denied_write = call_jsonb(
        &mut runtime,
        "kernel_apply_change_set",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "actor_id": "actor_limited",
            "idempotency_key": "policy_limited_create_01",
            "source_kind": "test",
            "mode": "mainline",
            "writes": [{
                "model_id": "note",
                "new_record_id": n2,
                "effective_start": "2026-01-01",
                "values": {
                    "title": { "type": "text", "value": "Blocked" },
                    "deals": {
                        "type": "relation_list",
                        "value": [{ "type": "record_id", "value": d1 }]
                    }
                }
            }]
        }),
    );
    assert_eq!(
        denied_write["ok"], false,
        "expected limited write denial: {denied_write}"
    );
    assert_eq!(denied_write["error"]["code"], "authorization_denied");

    let denied_query = call_jsonb(
        &mut runtime,
        "kernel_data_query",
        &json!({
            "app_id": APP_ID,
            "customer_id": CUSTOMER_ID,
            "schema_version": VERSION,
            "model_id": "note",
            "as_of": "2026-01-01",
            "kind": "list",
            "select": ["$id", "title", "deals"],
            "where": [{ "field": "deals", "op": "contains", "value": d1 }]
        }),
    );
    assert_eq!(
        denied_query["ok"], false,
        "expected limited query denial: {denied_query}"
    );
    assert_eq!(denied_query["error"]["code"], "authorization_denied");

    drop(runtime);
    let _ = admin.batch_execute(&format!(
        r#"
        set search_path to public;
        drop schema if exists "{schema}" cascade;
        drop role if exists "{principal}";
        "#
    ));
}
