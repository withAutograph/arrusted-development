use std::env;

use postgres::Client;
use schema_compiler::{
    compile_manifest_json, compile_schema_transition_contract, compile_sql_artifact_manifest,
    render_sql_artifact_bundle,
};
use serde_json::{json, Value};
use support::connect_postgres;
use support::trusted_human;
use uuid::Uuid;

mod support;

const APP_ID: &str = "write_once_app";
const TENANT_A: &str = "tenant_a";

fn write_once_manifest_json(customer_id: &str, mutable_order_account: bool) -> String {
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
        "customer_id": customer_id,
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
    let before =
        compile_manifest_json(&write_once_manifest_json(TENANT_A, true)).expect("compile before");
    let after =
        compile_manifest_json(&write_once_manifest_json(TENANT_A, false)).expect("compile after");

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

    // Derived fields are read-only formulas and reject `mutable` at compile time.
    let mut derived_manifest: Value =
        serde_json::from_str(&write_once_manifest_json(TENANT_A, false)).unwrap();
    derived_manifest["models"][1]["derived_fields"] = json!([{
        "id": "code_copy",
        "label": "Code Copy",
        "type": "text",
        "expression": { "type": "field", "field": "code" }
    }]);
    compile_manifest_json(&derived_manifest.to_string())
        .expect("baseline derived field without `mutable` must compile");
    derived_manifest["models"][1]["derived_fields"][0]["mutable"] = json!(false);
    let err = compile_manifest_json(&derived_manifest.to_string())
        .expect_err("derived fields must reject `mutable: false` at compile time");
    assert!(
        err.to_string().contains("mutable"),
        "expected error mentioning `mutable`, got: {err}"
    );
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

    let compiled = compile_manifest_json(&write_once_manifest_json(TENANT_A, false))
        .expect("compile manifest");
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

        // 6. Draft create + cross-change-set protection + approval.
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

        // 6a. A separate mainline or draft change set targeting the draft-created
        // subject with a different write-once value is refused with `immutable_field`.
        let cross_cs_mainline = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-cross-mainline",
                "writes": [{
                    "model_id": "purchase",
                    "record_key": { "type": "record_id", "value": draft_order_id },
                    "effective_start": "2026-01-15",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": acc2 } },
                        "code": { "type": "text", "value": "ORD-HIJACK" }
                    }
                }]
            }),
        );
        assert_eq!(cross_cs_mainline["ok"], false, "{cross_cs_mainline:#}");
        assert_eq!(cross_cs_mainline["error"]["code"], "immutable_field");

        let cross_cs_draft = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "draft",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-cross-draft",
                "writes": [{
                    "model_id": "purchase",
                    "record_key": { "type": "record_id", "value": draft_order_id },
                    "effective_start": "2026-01-15",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": acc2 } },
                        "code": { "type": "text", "value": "ORD-HIJACK-2" }
                    }
                }]
            }),
        );
        assert_eq!(cross_cs_draft["ok"], false, "{cross_cs_draft:#}");
        assert_eq!(cross_cs_draft["error"]["code"], "immutable_field");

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

        // 7. Pending draft staged before an additive `mutable: false` migration
        // cannot bypass write-once enforcement when approved under the new revision.
        let tenant_mig = "tenant_wo_mig";
        let v1_compiled =
            compile_manifest_json(&write_once_manifest_json(tenant_mig, true)).expect("compile v1");
        let v2_compiled = compile_manifest_json(&write_once_manifest_json(tenant_mig, false))
            .expect("compile v2");
        let v1_json = serde_json::to_value(&v1_compiled.schema)?;
        let v2_json = serde_json::to_value(&v2_compiled.schema)?;

        // Activate v1 (`account` mutable) for a fresh tenant so we can stage a legal
        // draft change to `account`, then activate v2 (`account` `mutable: false`) and try approving.
        trusted_human::bind(&mut client, APP_ID, tenant_mig, "tester");
        let v1_rev_id: i64 = client
            .query_one(
                r#"
                insert into schema_revision (
                  app_id, customer_id, version, base_schema, customer_overlay,
                  schema, schema_hash, activated_at, materialized_at
                ) values ($1, $2, $3, $4, '{}'::jsonb, $4, repeat('b', 64), now(), now())
                returning id
                "#,
                &[
                    &APP_ID,
                    &tenant_mig,
                    &v1_compiled.schema.version.as_str(),
                    &v1_json,
                ],
            )?
            .get(0);

        let mig_acc1 = Uuid::new_v4();
        let mig_acc2 = Uuid::new_v4();
        let mig_order = Uuid::new_v4();
        let seed_mig = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": tenant_mig,
                "schema_revision_id": v1_rev_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-mig-seed",
                "writes": [
                    {
                        "model_id": "account",
                        "new_record_id": mig_acc1,
                        "effective_start": "2026-01-01",
                        "values": { "name": { "type": "text", "value": "MigCo 1" } }
                    },
                    {
                        "model_id": "account",
                        "new_record_id": mig_acc2,
                        "effective_start": "2026-01-01",
                        "values": { "name": { "type": "text", "value": "MigCo 2" } }
                    },
                    {
                        "model_id": "purchase",
                        "new_record_id": mig_order,
                        "effective_start": "2026-01-10",
                        "values": {
                            "account": { "type": "relation", "value": { "type": "record_id", "value": mig_acc1 } },
                            "code": { "type": "text", "value": "MIG-1" },
                            "notes": { "type": "text", "value": "initial" }
                        }
                    }
                ]
            }),
        );
        assert_eq!(seed_mig["ok"], true, "{seed_mig:#}");

        // Under v1 (`account` mutable), stage a draft that changes `account`, plus a second
        // draft that only changes `notes` while keeping `account` equal.
        let mig_bad_draft = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": tenant_mig,
                "schema_revision_id": v1_rev_id,
                "mode": "draft",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-mig-bad-draft",
                "writes": [{
                    "model_id": "purchase",
                    "record_key": { "type": "record_id", "value": mig_order },
                    "effective_start": "2026-01-11",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": mig_acc2 } }
                    }
                }]
            }),
        );
        assert_eq!(mig_bad_draft["ok"], true, "{mig_bad_draft:#}");
        let mig_bad_cs_id = mig_bad_draft["data"]["id"].as_i64().unwrap();

        let mig_ok_draft = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": tenant_mig,
                "schema_revision_id": v1_rev_id,
                "mode": "draft",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-mig-ok-draft",
                "writes": [{
                    "model_id": "purchase",
                    "record_key": { "type": "record_id", "value": mig_order },
                    "effective_start": "2026-01-11",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": mig_acc1 } },
                        "notes": { "type": "text", "value": "updated" }
                    }
                }]
            }),
        );
        assert_eq!(mig_ok_draft["ok"], true, "{mig_ok_draft:#}");
        let mig_ok_cs_id = mig_ok_draft["data"]["id"].as_i64().unwrap();

        // Also under v1 (`account` mutable), create a draft-only record in draft A
        // with `account = mig_acc1`, then stage draft B targeting that same record
        // with `account = mig_acc2`. After v2 activates `mutable: false`, approving
        // draft B first must be refused with `immutable_field`, while approving draft A
        // (the original creator) must still succeed.
        let mig_draft_order = Uuid::new_v4();
        let mig_draft_a = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": tenant_mig,
                "schema_revision_id": v1_rev_id,
                "mode": "draft",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-mig-draft-a",
                "writes": [{
                    "model_id": "purchase",
                    "new_record_id": mig_draft_order,
                    "effective_start": "2026-01-12",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": mig_acc1 } },
                        "code": { "type": "text", "value": "MIG-DRAFT" }
                    }
                }]
            }),
        );
        assert_eq!(mig_draft_a["ok"], true, "{mig_draft_a:#}");
        let mig_draft_a_id = mig_draft_a["data"]["id"].as_i64().unwrap();

        let mig_draft_b = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": tenant_mig,
                "schema_revision_id": v1_rev_id,
                "mode": "draft",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-mig-draft-b",
                "writes": [{
                    "model_id": "purchase",
                    "record_key": { "type": "record_id", "value": mig_draft_order },
                    "effective_start": "2026-01-13",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": mig_acc2 } },
                        "code": { "type": "text", "value": "MIG-DRAFT" }
                    }
                }]
            }),
        );
        assert_eq!(mig_draft_b["ok"], true, "{mig_draft_b:#}");
        let mig_draft_b_id = mig_draft_b["data"]["id"].as_i64().unwrap();

        // Also stage a backdated cross-draft update under v1 (draft A1 at 2026-01-10
        // with `mig_acc1`, draft B1 backdated to 2026-01-05 with `mig_acc2`) so we
        // verify direct mainline apply after v2 selects A1's creation baseline rather
        // than B1's earlier effective_start.
        let mig_backdate_order = Uuid::new_v4();
        let mig_backdate_a = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": tenant_mig,
                "schema_revision_id": v1_rev_id,
                "mode": "draft",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-mig-bd-a",
                "writes": [{
                    "model_id": "purchase",
                    "new_record_id": mig_backdate_order,
                    "effective_start": "2026-01-10",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": mig_acc1 } },
                        "code": { "type": "text", "value": "MIG-BD" }
                    }
                }]
            }),
        );
        assert_eq!(mig_backdate_a["ok"], true, "{mig_backdate_a:#}");

        let mig_backdate_b = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": tenant_mig,
                "schema_revision_id": v1_rev_id,
                "mode": "draft",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-mig-bd-b",
                "writes": [{
                    "model_id": "purchase",
                    "record_key": { "type": "record_id", "value": mig_backdate_order },
                    "effective_start": "2026-01-05",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": mig_acc2 } },
                        "code": { "type": "text", "value": "MIG-BD" }
                    }
                }]
            }),
        );
        assert_eq!(mig_backdate_b["ok"], true, "{mig_backdate_b:#}");

        // Activate v2 (`account` is now `mutable: false`).
        client.execute(
            "update schema_revision set activated_at = null where id = $1",
            &[&v1_rev_id],
        )?;
        let v2_rev_id: i64 = client
            .query_one(
                r#"
                insert into schema_revision (
                  app_id, customer_id, version, base_schema, customer_overlay,
                  schema, schema_hash, activated_at, materialized_at
                ) values ($1, $2, $3, $4, '{}'::jsonb, $4, repeat('c', 64), now(), now())
                returning id
                "#,
                &[&APP_ID, &tenant_mig, &"0.2.1", &v2_json],
            )?
            .get(0);

        let mig_bad_approve = call_sql(
            &mut client,
            "kernel_approve_draft_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": tenant_mig,
                "change_set_id": mig_bad_cs_id
            }),
        );
        assert_eq!(mig_bad_approve["ok"], false, "{mig_bad_approve:#}");
        assert_eq!(mig_bad_approve["error"]["code"], "immutable_field");
        assert_eq!(
            mig_bad_approve["error"]["details"],
            json!([
                { "path": "model", "code": "immutable_field", "message": "purchase" },
                { "path": "field", "code": "immutable_field", "message": "account" }
            ])
        );

        let mig_ok_approve = call_sql(
            &mut client,
            "kernel_approve_draft_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": tenant_mig,
                "change_set_id": mig_ok_cs_id
            }),
        );
        assert_eq!(mig_ok_approve["ok"], true, "{mig_ok_approve:#}");

        let mig_draft_b_approve = call_sql(
            &mut client,
            "kernel_approve_draft_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": tenant_mig,
                "change_set_id": mig_draft_b_id
            }),
        );
        assert_eq!(mig_draft_b_approve["ok"], false, "{mig_draft_b_approve:#}");
        assert_eq!(mig_draft_b_approve["error"]["code"], "immutable_field");

        let mig_draft_a_approve = call_sql(
            &mut client,
            "kernel_approve_draft_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": tenant_mig,
                "change_set_id": mig_draft_a_id
            }),
        );
        assert_eq!(mig_draft_a_approve["ok"], true, "{mig_draft_a_approve:#}");

        // Direct mainline apply against `mig_backdate_order` using draft B1's
        // backdated value (`mig_acc2`) must be refused because draft A1 created
        // the record with `mig_acc1`.
        let mig_bd_mainline = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": tenant_mig,
                "schema_revision_id": v2_rev_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "wo-mig-bd-mainline",
                "writes": [{
                    "model_id": "purchase",
                    "record_key": { "type": "record_id", "value": mig_backdate_order },
                    "effective_start": "2026-01-06",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": mig_acc2 } },
                        "code": { "type": "text", "value": "MIG-BD" }
                    }
                }]
            }),
        );
        assert_eq!(mig_bd_mainline["ok"], false, "{mig_bd_mainline:#}");
        assert_eq!(mig_bd_mainline["error"]["code"], "immutable_field");

        Ok(())
    })();

    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .expect("drop fixture");
    result.unwrap();
}
