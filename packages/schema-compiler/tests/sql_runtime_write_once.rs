use std::env;

use kernel::connect_postgres;
use postgres::Client;
use schema_compiler::{
    compile_manifest_json, compile_schema_transition_contract, compile_sql_artifact_manifest,
    render_sql_artifact_bundle,
};
use serde_json::{json, Value};
use support::trusted_human;
use uuid::Uuid;

mod support;

const APP_ID: &str = "write_once_app";
const TENANT_A: &str = "tenant_a";

fn write_once_manifest_json(mutable_order_account: bool) -> String {
    let mut account_field = json!({
        "id": "account",
        "label": "Account",
        "type": "relation",
        "target_model": "account",
        "required": true,
    });
    if !mutable_order_account {
        account_field["mutable"] = json!(false);
    }
    json!({
        "app_id": APP_ID,
        "customer_id": TENANT_A,
        "version": "0.2.0",
        "models": [
            {
                "id": "account",
                "label": "Account",
                "kind": "entity",
                "fields": [
                    { "id": "name", "label": "Name", "type": "text", "required": true }
                ]
            },
            {
                "id": "purchase",
                "label": "Purchase",
                "kind": "entity",
                "fields": [
                    account_field,
                    { "id": "code", "label": "Code", "type": "text", "required": false, "mutable": false },
                    { "id": "quantity", "label": "Quantity", "type": "number", "required": false, "mutable": false },
                    { "id": "notes", "label": "Notes", "type": "text", "required": false }
                ]
            }
        ]
    })
    .to_string()
}

fn call_sql(client: &mut Client, function: &str, request: Value) -> Value {
    client
        .query_one(&format!("select {function}($1::jsonb)"), &[&request])
        .expect("call generated SQL function")
        .get(0)
}

#[test]
fn manifest_compiles_mutable_false_and_allows_migration_enabling_write_once() {
    let before = compile_manifest_json(&write_once_manifest_json(true)).expect("compile before");
    let after = compile_manifest_json(&write_once_manifest_json(false)).expect("compile after");

    let order_before = before
        .schema
        .models
        .iter()
        .find(|m| m.id.as_str() == "purchase")
        .unwrap();
    let account_before = order_before
        .fields
        .iter()
        .find(|f| f.id.as_str() == "account")
        .unwrap();
    assert!(account_before.mutable);
    // Default mutable: true is omitted from persisted JSON so existing hashes do not churn.
    let before_json = serde_json::to_value(account_before).unwrap();
    assert!(before_json.get("mutable").is_none());

    let order_after = after
        .schema
        .models
        .iter()
        .find(|m| m.id.as_str() == "purchase")
        .unwrap();
    let account_after = order_after
        .fields
        .iter()
        .find(|f| f.id.as_str() == "account")
        .unwrap();
    assert!(!account_after.mutable);
    let after_json = serde_json::to_value(account_after).unwrap();
    assert_eq!(after_json["mutable"], json!(false));

    // Turning `mutable: false` on for an existing field compiles cleanly with no destructive migration.
    let transition = compile_schema_transition_contract(&[before], &after)
        .expect("transition enabling mutable: false");
    assert_eq!(transition.version, "0.2.0");
}

#[test]
fn kernel_enforces_write_once_fields_across_mainline_draft_clear_and_backdate() {
    let database_url = match env::var("KERNEL_TEST_DATABASE_URL") {
        Ok(url) => url,
        Err(env::VarError::NotPresent) => {
            eprintln!("skipping write-once runtime test: KERNEL_TEST_DATABASE_URL is absent");
            return;
        }
        Err(error) => panic!("KERNEL_TEST_DATABASE_URL is invalid: {error}"),
    };

    let compiled =
        compile_manifest_json(&write_once_manifest_json(false)).expect("compile manifest");
    let sql_manifest = compile_sql_artifact_manifest(&compiled).expect("compile SQL artifacts");

    let mut client = connect_postgres(&database_url).expect("connect to PostgreSQL");
    let schema_name = format!("kernel_write_once_{}", Uuid::new_v4().simple());
    client
        .batch_execute(&format!(
            "create schema \"{schema_name}\"; set search_path to \"{schema_name}\""
        ))
        .expect("create isolated schema");

    let result = (|| -> Result<(), Box<dyn std::error::Error>> {
        trusted_human::before_install(&mut client);
        client.batch_execute(&render_sql_artifact_bundle(&sql_manifest))?;
        trusted_human::bind(&mut client, APP_ID, TENANT_A, "tester");

        let revision_id: i64 = client
            .query_one(
                r#"
                insert into schema_revision (
                  app_id, customer_id, version, base_schema, customer_overlay,
                  schema, schema_hash, activated_at, materialized_at
                ) values ($1, $2, $3, $4, '{}'::jsonb, $4, repeat('a', 64), now(), now())
                returning id
                "#,
                &[
                    &APP_ID,
                    &TENANT_A,
                    &compiled.schema.version.as_str(),
                    &serde_json::to_value(&compiled.schema)?,
                ],
            )?
            .get("id");

        // Active schema exposes `mutable: false` on write-once fields.
        let active = call_sql(
            &mut client,
            "kernel_read_active_schema_revision",
            json!({ "app_id": APP_ID, "customer_id": TENANT_A }),
        );
        assert_eq!(active["ok"], true, "{active:#}");
        let order_fields = active["data"]["schema"]["models"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["id"] == "purchase")
            .unwrap()["fields"]
            .as_array()
            .unwrap();
        assert_eq!(
            order_fields.iter().find(|f| f["id"] == "account").unwrap()["mutable"],
            json!(false)
        );
        assert!(order_fields
            .iter()
            .find(|f| f["id"] == "notes")
            .unwrap()
            .get("mutable")
            .is_none());

        // Create two accounts and an order on mainline.
        let acc1 = Uuid::new_v4();
        let acc2 = Uuid::new_v4();
        let order_id = Uuid::new_v4();
        let created = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-create-1",
                "writes": [
                    {
                        "model_id": "account",
                        "new_record_id": acc1,
                        "effective_start": "2026-01-01",
                        "values": { "name": { "type": "text", "value": "Acme" } }
                    },
                    {
                        "model_id": "account",
                        "new_record_id": acc2,
                        "effective_start": "2026-01-01",
                        "values": { "name": { "type": "text", "value": "Globex" } }
                    },
                    {
                        "model_id": "purchase",
                        "new_record_id": order_id,
                        "effective_start": "2026-01-10",
                        "values": {
                            "account": { "type": "relation", "value": { "type": "record_id", "value": acc1 } },
                            "code": { "type": "text", "value": "ORD-1" },
                            "quantity": { "type": "number", "value": "10" },
                            "notes": { "type": "text", "value": "initial" }
                        }
                    }
                ]
            }),
        );
        assert_eq!(created["ok"], true, "{created:#}");

        // 1. Re-sending the exact same immutable values (including 10.00 == 10) while updating a mutable field succeeds.
        let same_value = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-same-1",
                "writes": [{
                    "model_id": "purchase",
                    "record_key": { "type": "record_id", "value": order_id },
                    "effective_start": "2026-01-11",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": acc1 } },
                        "code": { "type": "text", "value": "ORD-1" },
                        "quantity": { "type": "number", "value": "10.00" },
                        "notes": { "type": "text", "value": "updated" }
                    }
                }]
            }),
        );
        assert_eq!(same_value["ok"], true, "{same_value:#}");

        // 2. Mainline update changing relation `account` is refused with `immutable_field`.
        let change_rel = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-change-rel",
                "writes": [{
                    "model_id": "purchase",
                    "record_key": { "type": "record_id", "value": order_id },
                    "effective_start": "2026-01-12",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": acc2 } }
                    }
                }]
            }),
        );
        assert_eq!(change_rel["ok"], false, "{change_rel:#}");
        assert_eq!(change_rel["error"]["code"], "immutable_field");
        assert_eq!(
            change_rel["error"]["details"],
            json!([
                { "path": "model", "code": "immutable_field", "message": "purchase" },
                { "path": "field", "code": "immutable_field", "message": "account" }
            ])
        );

        // 3. Clearing an optional write-once field (`code`) is refused with `immutable_field`.
        let clear_code = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-clear-code",
                "writes": [{
                    "model_id": "purchase",
                    "record_key": { "type": "record_id", "value": order_id },
                    "effective_start": "2026-01-12",
                    "clear_fields": ["code"]
                }]
            }),
        );
        assert_eq!(clear_code["ok"], false, "{clear_code:#}");
        assert_eq!(clear_code["error"]["code"], "immutable_field");
        assert_eq!(clear_code["error"]["details"][1]["message"], "code");

        // 4. Backdated update before creation date changing a write-once field is refused.
        let backdate_change = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-backdate",
                "writes": [{
                    "model_id": "purchase",
                    "record_key": { "type": "record_id", "value": order_id },
                    "effective_start": "2026-01-05",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": acc2 } },
                        "code": { "type": "text", "value": "ORD-999" }
                    }
                }]
            }),
        );
        assert_eq!(backdate_change["ok"], false, "{backdate_change:#}");
        assert_eq!(backdate_change["error"]["code"], "immutable_field");

        // 5. Draft update changing a write-once field is refused at draft staging.
        let draft_change = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "draft",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-draft-change",
                "writes": [{
                    "model_id": "purchase",
                    "record_key": { "type": "record_id", "value": order_id },
                    "effective_start": "2026-01-13",
                    "values": { "code": { "type": "text", "value": "ORD-2" } }
                }]
            }),
        );
        assert_eq!(draft_change["ok"], false, "{draft_change:#}");
        assert_eq!(draft_change["error"]["code"], "immutable_field");

        // 6. Draft create + approval succeeds with write-once fields set.
        let draft_order_id = Uuid::new_v4();
        let draft_create = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "draft",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-draft-create",
                "writes": [{
                    "model_id": "purchase",
                    "new_record_id": draft_order_id,
                    "effective_start": "2026-01-14",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": acc2 } },
                        "code": { "type": "text", "value": "ORD-DRAFT" }
                    }
                }]
            }),
        );
        assert_eq!(draft_create["ok"], true, "{draft_create:#}");
        let draft_cs_id = draft_create["data"]["id"].as_i64().unwrap();
        let approved = call_sql(
            &mut client,
            "kernel_approve_draft_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "change_set_id": draft_cs_id
            }),
        );
        assert_eq!(approved["ok"], true, "{approved:#}");

        Ok(())
    })();

    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .expect("drop fixture");
    result.unwrap();
}
