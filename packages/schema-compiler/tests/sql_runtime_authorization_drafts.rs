#[path = "support/work_sessions.rs"]
mod support;

use serde_json::{json, Value};
use support::*;

fn run_policy_draft_fixture() -> Option<Fixture> {
    // Use owner_scoped_updates=false, which grants `editor` read/create/update on own records
    // (owner, score, rate, custom_score, parent — NOT `secret`) and `reader` read-only without score.
    Fixture::new()
}

fn bind_role(f: &mut Fixture, actor: &str, role: &str, kind: &str) {
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let principal = if kind == "agent" {
        &f.agent_principal
    } else {
        &f.principal
    };
    let res = f.call(
        "kernel_bind_actor_membership",
        json!({
            "principal_name": principal,
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": actor,
            "role": role,
            "actor_kind": kind,
        }),
    );
    assert_ok(&res);
}

#[test]
fn policy_draft_stage_replay_read_list_notes_discard_approve_and_revert() {
    let Some(mut f) = run_policy_draft_fixture() else {
        return;
    };

    // 1. Authorized human stages a draft update on their own record (`RECORD`, owner='human')
    f.actor("human");
    let draft_req = json!({
        "app_id": APP,
        "customer_id": CUSTOMER,
        "actor_id": "human",
        "source_kind": "human",
        "idempotency_key": "policy-draft-1",
        "notes": "Sensitive draft note",
        "mode": "draft",
        "writes": [{
            "model_id": "item",
            "record_key": {"type": "record_id", "value": RECORD},
            "effective_start": "2026-01-01",
            "values": {"score": {"type": "number", "value": "42"}}
        }]
    });
    let staged = f.call("kernel_apply_change_set", draft_req.clone());
    assert_ok(&staged);
    let draft_id = staged["data"]["id"].as_i64().expect("draft id");

    // Idempotent replay of a policy-enabled draft succeeds with the same receipt
    let replayed = f.call("kernel_apply_change_set", draft_req);
    assert_ok(&replayed);
    assert_eq!(replayed["data"]["id"], json!(draft_id));

    // Unauthorized field (`secret`) in draft mode fails closed with authorization_denied
    let bad_field_draft = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "idempotency_key": "policy-draft-bad-field",
            "mode": "draft",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": RECORD},
                "effective_start": "2026-01-01",
                "values": {"secret": {"type": "number", "value": "999"}}
            }]
        }),
    );
    assert_error(&bad_field_draft, "authorization_denied");

    // Unauthorized record (`OTHER_RECORD`, owner='other') in draft mode fails closed
    let bad_record_draft = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "idempotency_key": "policy-draft-bad-record",
            "mode": "draft",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": OTHER_RECORD},
                "effective_start": "2026-01-01",
                "values": {"score": {"type": "number", "value": "77"}}
            }]
        }),
    );
    assert_error(&bad_record_draft, "authorization_denied");

    // 2. Draft visibility: `other` cannot see `human`'s draft in list_drafts or read_draft
    f.actor("other");
    let other_list = f.call(
        "kernel_list_draft_change_sets",
        json!({"app_id": APP, "customer_id": CUSTOMER}),
    );
    assert_ok(&other_list);
    assert_eq!(other_list["data"], json!([]));

    let other_read = f.call(
        "kernel_read_draft_change_set",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id}),
    );
    assert_error(&other_read, "authorization_denied");

    // `other` cannot update notes, discard, approve, or view diff of `human`'s draft
    assert_error(
        &f.call(
            "kernel_update_draft_notes",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "notes": "hijack"}),
        ),
        "authorization_denied",
    );
    assert_error(
        &f.call(
            "kernel_discard_draft_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id}),
        ),
        "authorization_denied",
    );
    assert_error(
        &f.call(
            "kernel_approve_draft_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "actor_id": "other"}),
        ),
        "authorization_denied",
    );
    assert_error(
        &f.call(
            "kernel_change_set_diff",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id}),
        ),
        "authorization_denied",
    );

    // 3. `human` can update notes on their own draft, and `agent` cannot approve it
    f.actor("human");
    assert_ok(&f.call(
        "kernel_update_draft_notes",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "notes": "Updated note"}),
    ));

    // Agent bound as `human` cannot approve the draft (human authority required)
    f.actor("agent");
    assert_error(
        &f.call(
            "kernel_approve_draft_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "actor_id": "human"}),
        ),
        "authorization_denied",
    );

    // 4. `human` approves the draft (and can idempotently replay approve even though RECORD has unreadable `secret=123`)
    f.actor("human");
    let approve_req = json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "actor_id": "human"});
    let approved = f.call("kernel_approve_draft_change_set", approve_req.clone());
    assert_ok(&approved);
    assert_ok(&f.call("kernel_approve_draft_change_set", approve_req));

    // `other` cannot replay approve or revert `human`'s approved change set
    f.actor("other");
    assert_error(
        &f.call(
            "kernel_approve_draft_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "actor_id": "other"}),
        ),
        "authorization_denied",
    );
    assert_error(
        &f.call(
            "kernel_revert_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "actor_id": "other", "idempotency_key": "other-revert"}),
        ),
        "authorization_denied",
    );

    // `human` can revert their own approved update and idempotently replay the revert
    f.actor("human");
    let revert_req = json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "actor_id": "human", "idempotency_key": "human-revert"});
    let reverted = f.call("kernel_revert_change_set", revert_req.clone());
    assert_ok(&reverted);
    assert_ok(&f.call("kernel_revert_change_set", revert_req));

    // 5. `human` can stage a second draft and discard it; `other` cannot replay discard on the already-discarded draft
    let discardable = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "idempotency_key": "policy-draft-discard",
            "mode": "draft",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": RECORD},
                "effective_start": "2026-01-01",
                "values": {"score": {"type": "number", "value": "55"}}
            }]
        }),
    );
    assert_ok(&discardable);
    let discard_id = discardable["data"]["id"]
        .as_i64()
        .expect("discard draft id");
    assert_ok(&f.call(
        "kernel_discard_draft_change_set",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": discard_id, "reason": "no longer needed"}),
    ));
    f.actor("other");
    assert_error(
        &f.call(
            "kernel_discard_draft_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": discard_id}),
        ),
        "authorization_denied",
    );
}

#[test]
fn policy_agent_run_recording_and_status_enforces_actor_ownership_and_blocks_turn_marked_agent() {
    let Some(mut f) = run_policy_draft_fixture() else {
        return;
    };

    // Bound human actor can record an agent run for its own actor_id and complete it
    f.actor("human");
    let recorded = f.call(
        "kernel_record_agent_run",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "run_id": "policy-run-1",
            "actor_id": "human",
            "agent_identity_id": "crm-assistant",
            "execution_profile_id": "default",
        }),
    );
    assert_ok(&recorded);

    // Recording with mismatched actor_id fails with authorization_denied
    let mismatched = f.call(
        "kernel_record_agent_run",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "run_id": "policy-run-mismatch",
            "actor_id": "other",
            "agent_identity_id": "crm-assistant",
            "execution_profile_id": "default",
        }),
    );
    assert_error(&mismatched, "authorization_denied");

    // Different actor (`other`) cannot probe or overwrite `human`'s existing run_id (returns authorization_denied, not schema_mismatch/conflict)
    f.actor("other");
    let cross_actor_probe = f.call(
        "kernel_record_agent_run",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "run_id": "policy-run-1",
            "actor_id": "other",
            "schema_revision_id": 999,
            "agent_identity_id": "other-agent",
            "execution_profile_id": "default",
        }),
    );
    assert_error(&cross_actor_probe, "authorization_denied");

    // Different actor (`other`) cannot update `human`'s agent run status
    let other_update = f.call(
        "kernel_update_agent_run_status",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "run_id": "policy-run-1",
            "status": "completed",
        }),
    );
    assert_error(&other_update, "authorization_denied");

    // Turn-marked canvas agent (`kernel.actor_kind = 'agent'`) is blocked even with matching actor_id
    f.actor("human");
    f.client
        .batch_execute("set kernel.actor_kind = 'agent'")
        .unwrap();
    let marked_record = f.call(
        "kernel_record_agent_run",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "run_id": "policy-run-marked",
            "actor_id": "human",
            "agent_identity_id": "crm-assistant",
            "execution_profile_id": "default",
        }),
    );
    assert_error(&marked_record, "authorization_denied");
    let marked_update = f.call(
        "kernel_update_agent_run_status",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "run_id": "policy-run-1",
            "status": "completed",
        }),
    );
    assert_error(&marked_update, "authorization_denied");

    // Clearing the canvas turn mark lets the recording actor complete the run
    f.client.batch_execute("reset kernel.actor_kind").unwrap();
    let completed = f.call(
        "kernel_update_agent_run_status",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "run_id": "policy-run-1",
            "status": "completed",
        }),
    );
    assert_ok(&completed);

    // Non-turn-marked bound agent membership can also record & update its own runs
    bind_role(&mut f, "bot_actor", "editor", "agent");
    f.client
        .batch_execute(&format!(
            "set session authorization {}; set kernel.actor_id = 'bot_actor'",
            f.agent_principal
        ))
        .unwrap();
    let bot_recorded = f.call(
        "kernel_record_agent_run",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "run_id": "policy-bot-run",
            "actor_id": "bot_actor",
            "agent_identity_id": "sync-bot",
            "execution_profile_id": "cron",
        }),
    );
    assert_ok(&bot_recorded);
    let bot_completed = f.call(
        "kernel_update_agent_run_status",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "run_id": "policy-bot-run",
            "status": "completed",
        }),
    );
    assert_ok(&bot_completed);
}

#[test]
fn policy_recent_activity_and_diff_filter_unauthorized_and_withhold_metadata() {
    let Some(mut f) = run_policy_draft_fixture() else {
        return;
    };

    // `human` stages a draft editing `score` on `RECORD` (which carries an untouched restricted
    // `secret=123` column). Under written-fields read visibility + `approve ⊂ write ⊆ read`,
    // `human` CAN see their own draft in `list_drafts`, `read_draft`, `change_set_diff`, and
    // `recent_activity`, while untouched `secret` is projected out of `read_draft` and omitted
    // from `change_set_diff`.
    f.actor("human");
    let staged = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "notes": "Active collaboration note",
            "mode": "draft",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": RECORD},
                "effective_start": "2026-01-01",
                "values": {"score": {"type": "number", "value": "88"}}
            }]
        }),
    );
    assert_ok(&staged);
    let draft_id = staged["data"]["id"].as_i64().expect("draft id");

    // `read_draft` succeeds and projects out untouched unreadable `secret` (never leaking it).
    let draft_read = f.call(
        "kernel_read_draft_change_set",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id}),
    );
    assert_ok(&draft_read);
    let draft_values = &draft_read["data"][0]["values"];
    assert_eq!(draft_values["score"]["value"], json!("88"));
    assert!(
        draft_values.get("secret").is_none(),
        "read_draft must omit untouched unreadable fields: {draft_read}"
    );

    // `change_set_diff` succeeds and emits only the readable changed field `score`.
    let diff = f.call(
        "kernel_change_set_diff",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id}),
    );
    assert_ok(&diff);
    assert_eq!(
        diff["data"]["records"][0]["fields"]
            .as_array()
            .map(Vec::len),
        Some(1)
    );
    assert_eq!(
        diff["data"]["records"][0]["fields"][0]["field_id"],
        json!("score")
    );

    // Active pending draft exposes collaboration metadata (`actor_id`, `notes`) to authorized draft collaborators.
    let list = f.call(
        "kernel_list_draft_change_sets",
        json!({"app_id": APP, "customer_id": CUSTOMER}),
    );
    assert_ok(&list);
    assert_eq!(list["data"].as_array().map(Vec::len), Some(1));
    assert_eq!(list["data"][0]["id"], json!(draft_id));
    assert_eq!(list["data"][0]["actor_id"], json!("human"));
    assert_eq!(list["data"][0]["notes"], json!("Active collaboration note"));

    // `other` cannot see `human`'s draft in list, activity, read, or diff.
    f.actor("other");
    assert_eq!(
        f.call(
            "kernel_list_draft_change_sets",
            json!({"app_id": APP, "customer_id": CUSTOMER}),
        )["data"],
        json!([])
    );
    assert_eq!(
        f.call(
            "kernel_recent_activity",
            json!({"app_id": APP, "customer_id": CUSTOMER}),
        )["data"],
        json!([])
    );
    assert_error(
        &f.call(
            "kernel_change_set_diff",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id}),
        ),
        "authorization_denied",
    );

    // Once approved (committed to mainline), historical `recent_activity` withholds `actor_id`
    // and `notes` when `$historyActorId` / `$historyNotes` are not granted.
    f.actor("human");
    assert_ok(&f.call(
        "kernel_approve_draft_change_set",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "actor_id": "human"}),
    ));
    let activity_after = f.call(
        "kernel_recent_activity",
        json!({"app_id": APP, "customer_id": CUSTOMER}),
    );
    assert_ok(&activity_after);
    let committed_entry = activity_after["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["change_set_id"] == json!(draft_id))
        .expect("approved draft should appear in recent_activity");
    assert_eq!(committed_entry["actor_id"], Value::Null);
    assert_eq!(committed_entry["notes"], Value::Null);

    // Discarded drafts also gate `actor_id`, `notes`, `discard_reason`, and `entry_notes` on history grants.
    let discard_draft = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "notes": "Private discarded note",
            "mode": "draft",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": RECORD},
                "effective_start": "2026-01-01",
                "values": {"score": {"type": "number", "value": "91"}}
            }]
        }),
    );
    assert_ok(&discard_draft);
    let discard_draft_id = discard_draft["data"]["id"].as_i64().unwrap();
    assert_ok(&f.call(
        "kernel_discard_draft_change_set",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": discard_draft_id, "reason": "Private discard reason"}),
    ));
    let discarded_list = f.call(
        "kernel_list_draft_change_sets",
        json!({"app_id": APP, "customer_id": CUSTOMER, "status": "discarded"}),
    );
    assert_ok(&discarded_list);
    assert_eq!(discarded_list["data"][0]["id"], json!(discard_draft_id));
    assert_eq!(discarded_list["data"][0]["actor_id"], Value::Null);
    assert_eq!(discarded_list["data"][0]["notes"], Value::Null);
    assert_eq!(discarded_list["data"][0]["discard_reason"], Value::Null);
    assert_eq!(discarded_list["data"][0]["entry_notes"], json!({}));
}

#[test]
fn policy_approve_reauthorizes_relation_targets_and_backdated_updates() {
    let Some(mut f) = run_policy_draft_fixture() else {
        return;
    };

    // 1. Create a target record owned by `human` on mainline, then stage a draft referencing it.
    f.actor("human");
    let target_id = "00000000-0000-0000-0000-000000000071";
    let child_id = "00000000-0000-0000-0000-000000000072";
    assert_ok(&f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "mode": "mainline",
            "writes": [{
                "model_id": "item",
                "new_record_id": target_id,
                "effective_start": "2026-01-01",
                "values": {
                    "owner": {"type": "text", "value": "human"},
                    "score": {"type": "number", "value": "10"}
                }
            }]
        }),
    ));
    let linked_draft = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "mode": "draft",
            "writes": [{
                "model_id": "item",
                "new_record_id": child_id,
                "effective_start": "2026-01-01",
                "values": {
                    "owner": {"type": "text", "value": "human"},
                    "score": {"type": "number", "value": "20"},
                    "parent": {"type": "relation", "value": {"type": "record_id", "value": target_id}}
                }
            }]
        }),
    );
    assert_ok(&linked_draft);
    let linked_draft_id = linked_draft["data"]["id"]
        .as_i64()
        .expect("linked draft id");

    // Reassign `target_id` to `other` directly on mainline (simulating ownership/policy change after staging).
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client
        .execute(
            "update item_version set owner = 'other' where record_id = $1::text::uuid and stage = 'mainline'",
            &[&target_id],
        )
        .unwrap();

    // Now `human` no longer has `read` permission on `target_id`, so approval MUST fail closed!
    f.actor("human");
    assert_error(
        &f.call(
            "kernel_approve_draft_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": linked_draft_id, "actor_id": "human"}),
        ),
        "authorization_denied",
    );

    // 2. Stage a forward-dated draft update (2026-02-01) as `human`, then reassign RECORD's
    //    mainline owner to `other` before approval. Approval must re-check `update` grants
    //    against the current mainline owner and deny `human`!
    let backdated_draft = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "mode": "draft",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": RECORD},
                "effective_start": "2026-02-01",
                "values": {
                    "owner": {"type": "text", "value": "human"},
                    "score": {"type": "number", "value": "5"}
                }
            }]
        }),
    );
    assert_ok(&backdated_draft);
    let backdated_draft_id = backdated_draft["data"]["id"]
        .as_i64()
        .expect("backdated draft id");

    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client
        .execute(
            "update item_version set owner = 'other' where record_id = $1::text::uuid and stage = 'mainline'",
            &[&RECORD],
        )
        .unwrap();

    f.actor("human");
    assert_error(
        &f.call(
            "kernel_approve_draft_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": backdated_draft_id, "actor_id": "human"}),
        ),
        "authorization_denied",
    );

    // 3. Exercise the true backdated-update fallback branch (`effective_start = 2025-12-01`
    //    earlier than `RECORD`'s earliest mainline `2026-01-01` row, after a same-date mainline
    //    reassignment to `other` at `2026-01-01`). Approval must resolve the winning mainline row
    //    at `2026-01-01` (`owner = 'other'`), classify the draft as `update` (NOT `create`), and
    //    deny `human`!
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let backdated_cs_id: i64 = f
        .client
        .query_one(
            "insert into change_set(app_id, customer_id, schema_revision_id, actor_id, source_kind, created_with_mode, status, created_order, written_fields) \
             values($1, $2, 1, 'human', 'human', 'draft', 'draft', nextval('change_set_lifecycle_order_seq'), $3::text::jsonb) returning id",
            &[
                &APP,
                &CUSTOMER,
                &json!({"item": {RECORD: {"2025-12-01": ["owner", "score"]}}}).to_string(),
            ],
        )
        .unwrap()
        .get(0);
    f.client
        .execute(
            "insert into item_version(id, record_id, app_id, customer_id, stage, effective_start, change_set_id, owner, score) \
             values('00000000-0000-0000-0000-000000000079'::uuid, $1::text::uuid, $2, $3, 'draft', '2025-12-01', $4, 'human', 5)",
            &[&RECORD, &APP, &CUSTOMER, &backdated_cs_id],
        )
        .unwrap();

    f.actor("human");
    assert_error(
        &f.call(
            "kernel_approve_draft_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": backdated_cs_id, "actor_id": "human"}),
        ),
        "authorization_denied",
    );

    // 4. Reverting a mainline change set when a later-applied backdated mainline version owned by
    //    `other` exists at an earlier effective_start must resolve that restored predecessor and
    //    deny `human` instead of skipping it via `applied_order < target.applied_order`.
    const REVERT_RECORD: &str = "00000000-0000-0000-0000-000000000081";
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client
        .execute(
            "insert into item_record(id, app_id, customer_id) values($1::text::uuid, $2, $3)",
            &[&REVERT_RECORD, &APP, &CUSTOMER],
        )
        .unwrap();
    // Seed an earlier 2026-01-01 `human`-owned baseline version so that skipping the later-applied
    // 2026-02-01 `other`-owned row would resolve back to `human` and mistakenly allow the revert.
    let baseline_order: i64 = f
        .client
        .query_one("select nextval('change_set_lifecycle_order_seq')", &[])
        .unwrap()
        .get(0);
    let baseline_cs_id: i64 = f
        .client
        .query_one(
            "insert into change_set(app_id, customer_id, schema_revision_id, actor_id, source_kind, created_with_mode, status, created_order, applied_order, applied_at, written_fields) \
             values($1, $2, 1, 'human', 'human', 'mainline', 'mainline', $3, $3, now(), $4::text::jsonb) returning id",
            &[
                &APP,
                &CUSTOMER,
                &baseline_order,
                &json!({"item": {REVERT_RECORD: {"2026-01-01": ["owner", "score"]}}}).to_string(),
            ],
        )
        .unwrap()
        .get(0);
    f.client
        .execute(
            "insert into item_version(id, record_id, app_id, customer_id, stage, effective_start, change_set_id, applied_at, owner, score) \
             values('00000000-0000-0000-0000-000000000084'::uuid, $1::text::uuid, $2, $3, 'mainline', '2026-01-01', $4, now(), 'human', 1)",
            &[&REVERT_RECORD, &APP, &CUSTOMER, &baseline_cs_id],
        )
        .unwrap();
    let revert_target_order: i64 = f
        .client
        .query_one("select nextval('change_set_lifecycle_order_seq')", &[])
        .unwrap()
        .get(0);
    let revert_target_id: i64 = f
        .client
        .query_one(
            "insert into change_set(app_id, customer_id, schema_revision_id, actor_id, source_kind, created_with_mode, status, created_order, applied_order, applied_at, written_fields) \
             values($1, $2, 1, 'human', 'human', 'mainline', 'mainline', $3, $3, now(), $4::text::jsonb) returning id",
            &[
                &APP,
                &CUSTOMER,
                &revert_target_order,
                &json!({"item": {REVERT_RECORD: {"2026-03-01": ["owner", "score"]}}}).to_string(),
            ],
        )
        .unwrap()
        .get(0);
    f.client
        .execute(
            "insert into item_version(id, record_id, app_id, customer_id, stage, effective_start, change_set_id, applied_at, owner, score) \
             values('00000000-0000-0000-0000-000000000083'::uuid, $1::text::uuid, $2, $3, 'mainline', '2026-03-01', $4, now(), 'human', 10)",
            &[&REVERT_RECORD, &APP, &CUSTOMER, &revert_target_id],
        )
        .unwrap();

    let later_backdated_order: i64 = f
        .client
        .query_one("select nextval('change_set_lifecycle_order_seq')", &[])
        .unwrap()
        .get(0);
    let later_backdated_cs_id: i64 = f
        .client
        .query_one(
            "insert into change_set(app_id, customer_id, schema_revision_id, actor_id, source_kind, created_with_mode, status, created_order, applied_order, applied_at, written_fields) \
             values($1, $2, 1, 'other', 'human', 'mainline', 'mainline', $3, $3, now(), $4::text::jsonb) returning id",
            &[
                &APP,
                &CUSTOMER,
                &later_backdated_order,
                &json!({"item": {REVERT_RECORD: {"2026-02-01": ["owner", "score"]}}}).to_string(),
            ],
        )
        .unwrap()
        .get(0);
    f.client
        .execute(
            "insert into item_version(id, record_id, app_id, customer_id, stage, effective_start, change_set_id, applied_at, owner, score) \
             values('00000000-0000-0000-0000-000000000082'::uuid, $1::text::uuid, $2, $3, 'mainline', '2026-02-01', $4, now(), 'other', 99)",
            &[&REVERT_RECORD, &APP, &CUSTOMER, &later_backdated_cs_id],
        )
        .unwrap();

    f.actor("human");
    assert_error(
        &f.call(
            "kernel_revert_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": revert_target_id, "actor_id": "human"}),
        ),
        "authorization_denied",
    );

    // 5. Revoked author (ownership moved away) cannot manage (update_notes / discard) their own draft!
    assert_error(
        &f.call(
            "kernel_update_draft_notes",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": backdated_draft_id, "notes": "Revoked author edit"}),
        ),
        "authorization_denied",
    );
    assert_error(
        &f.call(
            "kernel_discard_draft_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": backdated_draft_id}),
        ),
        "authorization_denied",
    );

    // 6. Reverting an update that would restore a relation target (`target` field) no longer readable
    //    by `human` must fail closed with `authorization_denied` (Qodo #2).
    const REL_OWNER_REC: &str = "00000000-0000-0000-0000-000000000088";
    const REL_TARGET_REC: &str = "00000000-0000-0000-0000-000000000089";
    f.actor("human");
    assert_ok(&f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "mode": "mainline",
            "writes": [{
                "model_id": "item",
                "new_record_id": REL_TARGET_REC,
                "effective_start": "2026-01-01",
                "values": {
                    "owner": {"type": "text", "value": "human"},
                    "score": {"type": "number", "value": "1"}
                }
            }, {
                "model_id": "item",
                "new_record_id": REL_OWNER_REC,
                "effective_start": "2026-01-01",
                "values": {
                    "owner": {"type": "text", "value": "human"},
                    "score": {"type": "number", "value": "2"},
                    "parent": {"type": "relation", "value": {"type": "record_id", "value": REL_TARGET_REC}}
                }
            }]
        }),
    ));
    let clear_rel = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "mode": "mainline",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": REL_OWNER_REC},
                "effective_start": "2026-02-01",
                "values": {"score": {"type": "number", "value": "3"}},
                "clear_fields": ["parent"]
            }]
        }),
    );
    assert_ok(&clear_rel);
    let clear_rel_id = clear_rel["data"]["id"].as_i64().unwrap();

    // Transfer REL_TARGET_REC to `other` via a normal versioned 2026-02-01 mainline update (leaving
    // the historical 2026-01-01 version owned by `human`), then try to revert `clear_rel` at 2026-02-01.
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let transfer_order: i64 = f
        .client
        .query_one("select nextval('change_set_lifecycle_order_seq')", &[])
        .unwrap()
        .get(0);
    let transfer_cs_id: i64 = f
        .client
        .query_one(
            "insert into change_set(app_id, customer_id, schema_revision_id, actor_id, source_kind, created_with_mode, status, created_order, applied_order, applied_at, written_fields) \
             values($1, $2, 1, 'other', 'human', 'mainline', 'mainline', $3, $3, now(), $4::text::jsonb) returning id",
            &[
                &APP,
                &CUSTOMER,
                &transfer_order,
                &json!({"item": {REL_TARGET_REC: {"2026-02-01": ["owner", "score"]}}}).to_string(),
            ],
        )
        .unwrap()
        .get(0);
    f.client
        .execute(
            "update item_version set effective_end = '2026-02-01' where record_id = $1::text::uuid and stage = 'mainline' and effective_start = '2026-01-01'",
            &[&REL_TARGET_REC],
        )
        .unwrap();
    f.client
        .execute(
            "insert into item_version(id, record_id, app_id, customer_id, stage, effective_start, change_set_id, applied_at, owner, score) \
             values('00000000-0000-0000-0000-00000000008a'::uuid, $1::text::uuid, $2, $3, 'mainline', '2026-02-01', $4, now(), 'other', 1)",
            &[&REL_TARGET_REC, &APP, &CUSTOMER, &transfer_cs_id],
        )
        .unwrap();
    f.actor("human");
    assert_error(
        &f.call(
            "kernel_revert_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": clear_rel_id, "actor_id": "human"}),
        ),
        "authorization_denied",
    );

    // 7. A later-applied backdated mainline write (Feb score=2) must NOT replace the original
    //    Jan (score=1) predecessor in a March (score=3) committed diff or a historical revert diff.
    const HIST_REC: &str = "00000000-0000-0000-0000-000000000091";
    assert_ok(&f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "mode": "mainline",
            "writes": [{
                "model_id": "item",
                "new_record_id": HIST_REC,
                "effective_start": "2026-01-01",
                "values": {
                    "owner": {"type": "text", "value": "human"},
                    "score": {"type": "number", "value": "1"}
                }
            }]
        }),
    ));
    let march_apply = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "mode": "mainline",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": HIST_REC},
                "effective_start": "2026-03-01",
                "values": {"score": {"type": "number", "value": "3"}}
            }]
        }),
    );
    assert_ok(&march_apply);
    let march_cs_id = march_apply["data"]["id"].as_i64().unwrap();
    let march_revert_req = json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": march_cs_id, "actor_id": "human", "idempotency_key": "hist-revert-1"});
    let march_revert = f.call("kernel_revert_change_set", march_revert_req.clone());
    assert_ok(&march_revert);
    let march_revert_id = march_revert["data"]["id"].as_i64().unwrap();

    // Now backdate a Feb score=2 mainline write owned by `other` AFTER both March apply and March revert.
    // Without `revert_receipt_applied_order` / `requested_applied_order`, both the revert diff and
    // idempotent revert replay would resolve `other`'s Feb row and fail with `authorization_denied`.
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let feb_order: i64 = f
        .client
        .query_one("select nextval('change_set_lifecycle_order_seq')", &[])
        .unwrap()
        .get(0);
    let feb_cs_id: i64 = f
        .client
        .query_one(
            "insert into change_set(app_id, customer_id, schema_revision_id, actor_id, source_kind, created_with_mode, status, created_order, applied_order, applied_at, written_fields) \
             values($1, $2, 1, 'other', 'human', 'mainline', 'mainline', $3, $3, now(), $4::text::jsonb) returning id",
            &[
                &APP,
                &CUSTOMER,
                &feb_order,
                &json!({"item": {HIST_REC: {"2026-02-01": ["owner", "score"]}}}).to_string(),
            ],
        )
        .unwrap()
        .get(0);
    f.client
        .execute(
            "insert into item_version(id, record_id, app_id, customer_id, stage, effective_start, change_set_id, applied_at, owner, score) \
             values('00000000-0000-0000-0000-000000000092'::uuid, $1::text::uuid, $2, $3, 'mainline', '2026-02-01', $4, now(), 'other', 2)",
            &[&HIST_REC, &APP, &CUSTOMER, &feb_cs_id],
        )
        .unwrap();
    f.actor("human");

    let march_diff = f.call(
        "kernel_change_set_diff",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": march_cs_id}),
    );
    assert_ok(&march_diff);
    assert_eq!(
        march_diff["data"]["records"][0]["fields"][0]["before"]["value"],
        json!("1"),
        "committed diff must retain original Jan predecessor (1), not later-applied Feb (2): {march_diff}"
    );
    let revert_diff = f.call(
        "kernel_change_set_diff",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": march_revert_id}),
    );
    assert_ok(&revert_diff);
    assert_eq!(
        revert_diff["data"]["records"][0]["fields"][0]["after"]["value"],
        json!("1"),
        "historical revert diff must retain restored Jan predecessor (1), not later-applied Feb (2): {revert_diff}"
    );
    // Idempotent revert replay must also succeed despite the later-applied `other`-owned Feb row.
    assert_ok(&f.call("kernel_revert_change_set", march_revert_req));

    // 8. Work-session Save copies open threads anchored to saved entries (and unanchored threads)
    //    while excluding threads anchored to unsaved records.
    let session_id = "00000000-0000-0000-0000-000000000095";
    assert_ok(&f.work(json!({
        "operation": "create",
        "session_id": session_id,
        "expected_revision": 0,
        "title": "Thread scope test",
        "as_of": "2026-01-01",
        "request_id": "ws-create-1"
    })));
    assert_ok(&f.work(json!({
        "operation": "thread_open",
        "session_id": session_id,
        "expected_revision": 1,
        "thread_id": "t-saved",
        "anchor": {"model_id": "item", "record_id": HIST_REC, "field_id": "score"},
        "request_id": "ws-t-saved"
    })));
    assert_ok(&f.work(json!({
        "operation": "thread_open",
        "session_id": session_id,
        "expected_revision": 2,
        "thread_id": "t-unsaved",
        "anchor": {"model_id": "item", "record_id": REL_OWNER_REC, "field_id": "score"},
        "request_id": "ws-t-unsaved"
    })));
    assert_ok(&f.work(json!({
        "operation": "stage",
        "session_id": session_id,
        "changes": [{
            "model_id": "item",
            "record_id": HIST_REC,
            "field_id": "score",
            "value": {"type": "number", "value": "7"}
        }]
    })));
    let ws_save = f.work(json!({
        "operation": "save",
        "session_id": session_id,
        "expected_revision": 4,
        "request_id": "ws-save-1"
    }));
    assert_ok(&ws_save);
    let saved_cs_id = ws_save["data"]["change_set"]["id"].as_i64().unwrap();
    let saved_threads = f.call(
        "kernel_draft_threads",
        json!({
            "operation": "get",
            "app_id": APP,
            "customer_id": CUSTOMER,
            "change_set_id": saved_cs_id
        }),
    );
    assert_ok(&saved_threads);
    assert!(
        saved_threads["data"]["threads"].get("t-saved").is_some(),
        "thread anchored to saved entry must be copied: {saved_threads}"
    );
    assert!(
        saved_threads["data"]["threads"].get("t-unsaved").is_none(),
        "thread anchored to unsaved record must be excluded on Save: {saved_threads}"
    );

    // 9. Consecutive reverts (Jan=1 -> Feb=2 -> Mar=3 -> revert Mar -> revert Feb):
    //    the historical March revert diff must still reconstruct its restored Feb=2 predecessor
    //    even after Feb is subsequently reverted.
    const CONSEC_REC: &str = "00000000-0000-0000-0000-000000000096";
    assert_ok(&f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP, "customer_id": CUSTOMER, "actor_id": "human", "source_kind": "human", "mode": "mainline",
            "writes": [{
                "model_id": "item", "new_record_id": CONSEC_REC, "effective_start": "2026-01-01",
                "values": {"owner": {"type": "text", "value": "human"}, "score": {"type": "number", "value": "1"}}
            }]
        }),
    ));
    let consec_feb = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP, "customer_id": CUSTOMER, "actor_id": "human", "source_kind": "human", "mode": "mainline",
            "writes": [{
                "model_id": "item", "record_key": {"type": "record_id", "value": CONSEC_REC}, "effective_start": "2026-02-01",
                "values": {"score": {"type": "number", "value": "2"}}
            }]
        }),
    );
    assert_ok(&consec_feb);
    let consec_feb_id = consec_feb["data"]["id"].as_i64().unwrap();
    let consec_mar = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP, "customer_id": CUSTOMER, "actor_id": "human", "source_kind": "human", "mode": "mainline",
            "writes": [{
                "model_id": "item", "record_key": {"type": "record_id", "value": CONSEC_REC}, "effective_start": "2026-03-01",
                "values": {"score": {"type": "number", "value": "3"}}
            }]
        }),
    );
    assert_ok(&consec_mar);
    let consec_mar_id = consec_mar["data"]["id"].as_i64().unwrap();
    let consec_rev_mar = f.call(
        "kernel_revert_change_set",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": consec_mar_id, "actor_id": "human"}),
    );
    assert_ok(&consec_rev_mar);
    let consec_rev_mar_id = consec_rev_mar["data"]["id"].as_i64().unwrap();
    assert_ok(&f.call(
        "kernel_revert_change_set",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": consec_feb_id, "actor_id": "human"}),
    ));
    let consec_rev_mar_diff = f.call(
        "kernel_change_set_diff",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": consec_rev_mar_id}),
    );
    assert_ok(&consec_rev_mar_diff);
    assert_eq!(
        consec_rev_mar_diff["data"]["records"][0]["fields"][0]["after"]["value"],
        json!("2"),
        "historical March revert diff must retain Feb=2 predecessor after Feb is later reverted: {consec_rev_mar_diff}"
    );
}
