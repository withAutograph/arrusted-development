use std::env;
use std::sync::{Arc, Barrier};
use std::thread;
use std::time::Duration;

use postgres::Client;
use schema_compiler::{
    compile_manifest_json, compile_sql_artifact_manifest, render_sql_artifact_bundle,
};
use serde_json::{json, Value};
use support::connect_postgres;
use support::trusted_human;
use uuid::Uuid;

mod support;

const APP_ID: &str = "rpe_app";
const TENANT_A: &str = "tenant_a";

fn relation_paths_manifest_json(paths: Value, message: Option<&str>) -> String {
    let mut constraint = json!({
        "id": "link_same_account",
        "label": "Link order and batch share account",
        "model": "link",
        "authority": "authoritative",
        "expression": {
            "type": "relation_paths_equal",
            "paths": paths
        }
    });
    if let Some(msg) = message {
        constraint["message"] = json!(msg);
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
                    { "id": "account", "label": "Account", "type": "relation", "target_model": "account", "required": true },
                    { "id": "code", "label": "Code", "type": "text", "required": false }
                ]
            },
            {
                "id": "batch",
                "label": "Batch",
                "kind": "entity",
                "fields": [
                    { "id": "account", "label": "Account", "type": "relation", "target_model": "account", "required": true },
                    { "id": "label", "label": "Label", "type": "text", "required": false }
                ]
            },
            {
                "id": "link",
                "label": "Link",
                "kind": "entity",
                "fields": [
                    { "id": "purchase", "label": "Purchase", "type": "relation", "target_model": "purchase", "required": true },
                    { "id": "batch", "label": "Batch", "type": "relation", "target_model": "batch", "required": false }
                ]
            }
        ],
        "constraints": [constraint]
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
fn compiler_validates_relation_paths_equal_and_emits_catalog_entry() {
    let valid_json = relation_paths_manifest_json(
        json!([["purchase", "account"], ["batch", "account"]]),
        Some("A purchase and a batch on one link must belong to the same account"),
    );
    let compiled = compile_manifest_json(&valid_json).expect("valid relation_paths_equal compiles");
    let sql_manifest = compile_sql_artifact_manifest(&compiled).expect("compile SQL artifacts");
    let bundle = render_sql_artifact_bundle(&sql_manifest);
    assert!(bundle.contains(r#""kind":"relation_paths_equal""#));
    assert!(bundle.contains(r#""watched_models":["batch","link","purchase"]"#));

    // Reject < 2 paths.
    let too_few = relation_paths_manifest_json(json!([["purchase", "account"]]), None);
    assert!(compile_manifest_json(&too_few).is_err());

    // Reject duplicate paths.
    let dup = relation_paths_manifest_json(
        json!([["purchase", "account"], ["purchase", "account"]]),
        None,
    );
    assert!(compile_manifest_json(&dup).is_err());

    // Reject leaf type mismatch (`account` relation vs `code` text).
    let mismatch =
        relation_paths_manifest_json(json!([["purchase", "code"], ["batch", "account"]]), None);
    assert!(compile_manifest_json(&mismatch).is_err());

    // Reject non-relation intermediate hop.
    let bad_hop = relation_paths_manifest_json(
        json!([["purchase", "code", "name"], ["batch", "account"]]),
        None,
    );
    assert!(compile_manifest_json(&bad_hop).is_err());

    // Reject nested relation_paths_equal inside `and`.
    let mut nested: Value = serde_json::from_str(&valid_json).unwrap();
    nested["constraints"][0]["expression"] = json!({
        "type": "and",
        "expressions": [{
            "type": "relation_paths_equal",
            "paths": [["purchase", "account"], ["batch", "account"]]
        }]
    });
    assert!(compile_manifest_json(&nested.to_string()).is_err());

    // Reject retired field in path.
    let mut retired_field: Value = serde_json::from_str(&valid_json).unwrap();
    retired_field["models"][2]["fields"][0]["lifecycle"] = json!("retired");
    assert!(compile_manifest_json(&retired_field.to_string()).is_err());
}

#[test]
fn kernel_enforces_relation_paths_equal_across_apply_draft_revert_and_concurrency() {
    let database_url = match env::var("KERNEL_TEST_DATABASE_URL") {
        Ok(url) => url,
        Err(env::VarError::NotPresent) => {
            eprintln!(
                "skipping relation_paths_equal runtime test: KERNEL_TEST_DATABASE_URL is absent"
            );
            return;
        }
        Err(error) => panic!("KERNEL_TEST_DATABASE_URL is invalid: {error}"),
    };

    let msg = "A purchase and a batch on one link must belong to the same account";
    let compiled = compile_manifest_json(&relation_paths_manifest_json(
        json!([["purchase", "account"], ["batch", "account"]]),
        Some(msg),
    ))
    .expect("compile manifest");
    let sql_manifest = compile_sql_artifact_manifest(&compiled).expect("compile SQL artifacts");

    let mut client = connect_postgres(&database_url).expect("connect to PostgreSQL");
    let schema_name = format!("kernel_rpe_{}", Uuid::new_v4().simple());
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
            .get(0);
        // Bind the revision's constraint catalog from schema_constraint_identity_source.
        client.execute(
            r#"
            insert into schema_constraint_identity (schema_revision_id, app_id, customer_id, catalog)
            select $1, $2, $3, catalog
            from schema_constraint_identity_source
            where app_id = $2 and schema_version = $4
            "#,
            &[&revision_id, &APP_ID, &TENANT_A, &compiled.schema.version.as_str()],
        )?;

        let acc1 = Uuid::new_v4();
        let acc2 = Uuid::new_v4();
        let p1 = Uuid::new_v4();
        let b1 = Uuid::new_v4();
        let b2 = Uuid::new_v4();
        let seed = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-seed-1",
                "writes": [
                    { "model_id": "account", "new_record_id": acc1, "effective_start": "2026-01-01", "values": { "name": { "type": "text", "value": "Acc 1" } } },
                    { "model_id": "account", "new_record_id": acc2, "effective_start": "2026-01-01", "values": { "name": { "type": "text", "value": "Acc 2" } } },
                    { "model_id": "purchase", "new_record_id": p1, "effective_start": "2026-01-01", "values": { "account": { "type": "relation", "value": { "type": "record_id", "value": acc1 } }, "code": { "type": "text", "value": "P1" } } },
                    { "model_id": "batch", "new_record_id": b1, "effective_start": "2026-01-01", "values": { "account": { "type": "relation", "value": { "type": "record_id", "value": acc1 } }, "label": { "type": "text", "value": "B1" } } },
                    { "model_id": "batch", "new_record_id": b2, "effective_start": "2026-01-01", "values": { "account": { "type": "relation", "value": { "type": "record_id", "value": acc2 } }, "label": { "type": "text", "value": "B2" } } }
                ]
            }),
        );
        assert_eq!(seed["ok"], true, "{seed:#}");

        // 1. Mismatched link create is refused with constraint_violation and declared message.
        let bad_link = Uuid::new_v4();
        let bad_create = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-bad-link",
                "writes": [{
                    "model_id": "link",
                    "new_record_id": bad_link,
                    "effective_start": "2026-01-02",
                    "values": {
                        "purchase": { "type": "relation", "value": { "type": "record_id", "value": p1 } },
                        "batch": { "type": "relation", "value": { "type": "record_id", "value": b2 } }
                    }
                }]
            }),
        );
        assert_eq!(bad_create["ok"], false, "{bad_create:#}");
        assert_eq!(bad_create["error"]["code"], "constraint_violation");
        assert_eq!(bad_create["error"]["message"], msg);
        assert_eq!(
            bad_create["error"]["details"],
            json!([
                { "path": "model", "code": "constraint_violation", "message": "link" },
                { "path": "constraint", "code": "constraint_violation", "message": "link_same_account" },
                { "path": "field", "code": "constraint_violation", "message": "purchase" },
                { "path": "field", "code": "constraint_violation", "message": "batch" },
                { "path": "record", "code": "constraint_violation", "message": bad_link.to_string() }
            ])
        );

        // 2. Optional path (batch omitted/null) passes.
        let null_link = Uuid::new_v4();
        let null_create = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-null-link",
                "writes": [{
                    "model_id": "link",
                    "new_record_id": null_link,
                    "effective_start": "2026-01-02",
                    "values": {
                        "purchase": { "type": "relation", "value": { "type": "record_id", "value": p1 } }
                    }
                }]
            }),
        );
        assert_eq!(null_create["ok"], true, "{null_create:#}");

        // 3. Matching link create succeeds.
        let good_link = Uuid::new_v4();
        let good_create = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-good-link",
                "writes": [{
                    "model_id": "link",
                    "new_record_id": good_link,
                    "effective_start": "2026-01-02",
                    "values": {
                        "purchase": { "type": "relation", "value": { "type": "record_id", "value": p1 } },
                        "batch": { "type": "relation", "value": { "type": "record_id", "value": b1 } }
                    }
                }]
            }),
        );
        assert_eq!(good_create["ok"], true, "{good_create:#}");

        // 4. Moving either batch.account or purchase.account alone while link exists is refused.
        let move_batch = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-move-batch",
                "writes": [{
                    "model_id": "batch",
                    "record_key": { "type": "record_id", "value": b1 },
                    "effective_start": "2026-01-03",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": acc2 } }
                    }
                }]
            }),
        );
        assert_eq!(move_batch["ok"], false, "{move_batch:#}");
        assert_eq!(move_batch["error"]["code"], "constraint_violation");

        let move_purchase = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-move-purchase",
                "writes": [{
                    "model_id": "purchase",
                    "record_key": { "type": "record_id", "value": p1 },
                    "effective_start": "2026-01-03",
                    "values": {
                        "account": { "type": "relation", "value": { "type": "record_id", "value": acc2 } }
                    }
                }]
            }),
        );
        assert_eq!(move_purchase["ok"], false, "{move_purchase:#}");
        assert_eq!(move_purchase["error"]["code"], "constraint_violation");

        // 5. Moving BOTH purchase.account and batch.account in one change set passes.
        let move_both = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-move-both",
                "writes": [
                    {
                        "model_id": "purchase",
                        "record_key": { "type": "record_id", "value": p1 },
                        "effective_start": "2026-01-04",
                        "values": { "account": { "type": "relation", "value": { "type": "record_id", "value": acc2 } } }
                    },
                    {
                        "model_id": "batch",
                        "record_key": { "type": "record_id", "value": b1 },
                        "effective_start": "2026-01-04",
                        "values": { "account": { "type": "relation", "value": { "type": "record_id", "value": acc2 } } }
                    }
                ]
            }),
        );
        assert_eq!(move_both["ok"], true, "{move_both:#}");

        // 6. Mismatched drafts may be staged (matching interval/unique rules)
        // and are refused on approval.
        let p3 = Uuid::new_v4();
        let b3 = Uuid::new_v4();
        let seed3 = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-seed-3",
                "writes": [
                    { "model_id": "purchase", "new_record_id": p3, "effective_start": "2026-01-05", "values": { "account": { "type": "relation", "value": { "type": "record_id", "value": acc1 } } } },
                    { "model_id": "batch", "new_record_id": b3, "effective_start": "2026-01-05", "values": { "account": { "type": "relation", "value": { "type": "record_id", "value": acc1 } } } }
                ]
            }),
        );
        assert_eq!(seed3["ok"], true, "{seed3:#}");

        let mismatch_draft = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "draft",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-mismatch-draft",
                "writes": [{
                    "model_id": "link",
                    "new_record_id": Uuid::new_v4(),
                    "effective_start": "2026-01-06",
                    "values": {
                        "purchase": { "type": "relation", "value": { "type": "record_id", "value": p3 } },
                        "batch": { "type": "relation", "value": { "type": "record_id", "value": b2 } }
                    }
                }]
            }),
        );
        assert_eq!(mismatch_draft["ok"], true, "{mismatch_draft:#}");
        let mismatch_draft_id = mismatch_draft["data"]["id"].as_i64().unwrap();
        let mismatch_approve = call_sql(
            &mut client,
            "kernel_approve_draft_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "change_set_id": mismatch_draft_id
            }),
        );
        assert_eq!(mismatch_approve["ok"], false, "{mismatch_approve:#}");
        assert_eq!(mismatch_approve["error"]["code"], "constraint_violation");

        // 7. Draft valid when saved (p3 & b3 both on acc1), then mainline moves b3
        // to acc2 (no live link yet!), then approving the draft is refused!
        let valid_draft = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "draft",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-valid-draft",
                "writes": [{
                    "model_id": "link",
                    "new_record_id": Uuid::new_v4(),
                    "effective_start": "2026-01-06",
                    "values": {
                        "purchase": { "type": "relation", "value": { "type": "record_id", "value": p3 } },
                        "batch": { "type": "relation", "value": { "type": "record_id", "value": b3 } }
                    }
                }]
            }),
        );
        assert_eq!(valid_draft["ok"], true, "{valid_draft:#}");
        let valid_draft_id = valid_draft["data"]["id"].as_i64().unwrap();

        let move_b3 = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-move-b3",
                "writes": [{
                    "model_id": "batch",
                    "record_key": { "type": "record_id", "value": b3 },
                    "effective_start": "2026-01-06",
                    "values": { "account": { "type": "relation", "value": { "type": "record_id", "value": acc2 } } }
                }]
            }),
        );
        assert_eq!(move_b3["ok"], true, "{move_b3:#}");

        let approve_conflict = call_sql(
            &mut client,
            "kernel_approve_draft_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "change_set_id": valid_draft_id
            }),
        );
        assert_eq!(approve_conflict["ok"], false, "{approve_conflict:#}");
        assert_eq!(approve_conflict["error"]["code"], "constraint_violation");

        // 8. Concurrent writers racing on link creation vs batch.account move cannot
        // both succeed: the advisory lock serializes them cleanly.
        let p4 = Uuid::new_v4();
        let b4 = Uuid::new_v4();
        let seed4 = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-seed-4",
                "writes": [
                    { "model_id": "purchase", "new_record_id": p4, "effective_start": "2026-01-07", "values": { "account": { "type": "relation", "value": { "type": "record_id", "value": acc1 } } } },
                    { "model_id": "batch", "new_record_id": b4, "effective_start": "2026-01-07", "values": { "account": { "type": "relation", "value": { "type": "record_id", "value": acc1 } } } }
                ]
            }),
        );
        assert_eq!(seed4["ok"], true, "{seed4:#}");

        let barrier = Arc::new(Barrier::new(2));
        let url_a = database_url.clone();
        let schema_a = schema_name.clone();
        let barrier_a = Arc::clone(&barrier);
        let t_link = thread::spawn(move || -> Value {
            let mut c = connect_postgres(&url_a).expect("connect A");
            c.batch_execute(&format!("set search_path to \"{schema_a}\""))
                .unwrap();
            let mut tx = c.transaction().unwrap();
            let resp: Value = tx
                .query_one(
                    "select kernel_apply_change_set($1::jsonb)",
                    &[&json!({
                        "app_id": APP_ID,
                        "customer_id": TENANT_A,
                        "schema_revision_id": revision_id,
                        "mode": "mainline",
                        "actor_id": "tester",
                        "source_kind": "user",
                        "idempotency_key": "rpe-race-link",
                        "writes": [{
                            "model_id": "link",
                            "new_record_id": Uuid::new_v4(),
                            "effective_start": "2026-01-08",
                            "values": {
                                "purchase": { "type": "relation", "value": { "type": "record_id", "value": p4 } },
                                "batch": { "type": "relation", "value": { "type": "record_id", "value": b4 } }
                            }
                        }]
                    })],
                )
                .unwrap()
                .get(0);
            // Hold the advisory lock briefly so thread B blocks on it before we commit.
            barrier_a.wait();
            thread::sleep(Duration::from_millis(80));
            tx.commit().unwrap();
            resp
        });

        let url_b = database_url.clone();
        let schema_b = schema_name.clone();
        let barrier_b = Arc::clone(&barrier);
        let t_move = thread::spawn(move || -> Value {
            let mut c = connect_postgres(&url_b).expect("connect B");
            c.batch_execute(&format!("set search_path to \"{schema_b}\""))
                .unwrap();
            barrier_b.wait();
            call_sql(
                &mut c,
                "kernel_apply_change_set",
                json!({
                    "app_id": APP_ID,
                    "customer_id": TENANT_A,
                    "schema_revision_id": revision_id,
                    "mode": "mainline",
                    "actor_id": "tester",
                    "source_kind": "user",
                    "idempotency_key": "rpe-race-move",
                    "writes": [{
                        "model_id": "batch",
                        "record_key": { "type": "record_id", "value": b4 },
                        "effective_start": "2026-01-08",
                        "values": {
                            "account": { "type": "relation", "value": { "type": "record_id", "value": acc2 } }
                        }
                    }]
                }),
            )
        });

        let res_link = t_link.join().unwrap();
        let res_move = t_move.join().unwrap();
        assert_eq!(res_link["ok"], true, "{res_link:#}");
        assert_eq!(res_move["ok"], false, "{res_move:#}");
        assert_eq!(res_move["error"]["code"], "constraint_violation");

        // 9. Non-READ COMMITTED isolation fails closed on watched models.
        {
            let mut rr_tx = client
                .build_transaction()
                .isolation_level(postgres::IsolationLevel::RepeatableRead)
                .start()?;
            let rr_resp: Value = rr_tx
                .query_one(
                    "select kernel_apply_change_set($1::jsonb)",
                    &[&json!({
                        "app_id": APP_ID,
                        "customer_id": TENANT_A,
                        "schema_revision_id": revision_id,
                        "mode": "mainline",
                        "actor_id": "tester",
                        "source_kind": "user",
                        "idempotency_key": "rpe-rr-reject",
                        "writes": [{
                            "model_id": "batch",
                            "record_key": { "type": "record_id", "value": b4 },
                            "effective_start": "2026-01-09",
                            "values": { "label": { "type": "text", "value": "RR" } }
                        }]
                    })],
                )?
                .get(0);
            rr_tx.rollback()?;
            assert_eq!(rr_resp["ok"], false, "{rr_resp:#}");
            assert_eq!(rr_resp["error"]["code"], "contract_validation_failed");
            assert_eq!(
                rr_resp["error"]["details"][0]["code"],
                "relation_path_rule_requires_read_committed"
            );
        }

        // 10. Revert that would leave a live link mismatched is refused.
        let p5 = Uuid::new_v4();
        let b5 = Uuid::new_v4();
        let seed5 = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-seed-5",
                "writes": [
                    { "model_id": "purchase", "new_record_id": p5, "effective_start": "2026-01-10", "values": { "account": { "type": "relation", "value": { "type": "record_id", "value": acc1 } } } },
                    { "model_id": "batch", "new_record_id": b5, "effective_start": "2026-01-10", "values": { "account": { "type": "relation", "value": { "type": "record_id", "value": acc2 } } } }
                ]
            }),
        );
        assert_eq!(seed5["ok"], true, "{seed5:#}");
        // Move b5 to acc1, then create link(p5, b5); reverting the b5 move must fail.
        let align_b5 = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-align-b5",
                "writes": [{
                    "model_id": "batch",
                    "record_key": { "type": "record_id", "value": b5 },
                    "effective_start": "2026-01-11",
                    "values": { "account": { "type": "relation", "value": { "type": "record_id", "value": acc1 } } }
                }]
            }),
        );
        assert_eq!(align_b5["ok"], true, "{align_b5:#}");
        let align_b5_cs_id = align_b5["data"]["id"].as_i64().unwrap();
        let link5 = call_sql(
            &mut client,
            "kernel_apply_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "tester",
                "source_kind": "user",
                "idempotency_key": "rpe-link-5",
                "writes": [{
                    "model_id": "link",
                    "new_record_id": Uuid::new_v4(),
                    "effective_start": "2026-01-11",
                    "values": {
                        "purchase": { "type": "relation", "value": { "type": "record_id", "value": p5 } },
                        "batch": { "type": "relation", "value": { "type": "record_id", "value": b5 } }
                    }
                }]
            }),
        );
        assert_eq!(link5["ok"], true, "{link5:#}");
        let revert_align = call_sql(
            &mut client,
            "kernel_revert_change_set",
            json!({
                "app_id": APP_ID,
                "customer_id": TENANT_A,
                "change_set_id": align_b5_cs_id,
                "idempotency_key": "rpe-revert-b5"
            }),
        );
        assert_eq!(revert_align["ok"], false, "{revert_align:#}");
        assert_eq!(revert_align["error"]["code"], "constraint_violation");

        Ok(())
    })();

    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .expect("drop fixture");
    result.unwrap();
}
