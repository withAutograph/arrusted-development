#[path = "support/work_sessions.rs"]
mod support;

use serde_json::{json, Value};
use support::{assert_error, assert_ok, Fixture, APP, CUSTOMER, OTHER_RECORD, RECORD};

#[test]
fn policy_draft_lifecycle_enforces_write_subset_read_management_and_projection() {
    let Some(mut f) = Fixture::new() else { return };

    // Seed a secret value on RECORD (unreadable to `editor` role) via superuser/seed.
    f.client
        .batch_execute(&format!(
            "reset session authorization;
             update item_version set secret = 999 where record_id = '{RECORD}'::uuid;"
        ))
        .unwrap();

    // 1. Draft staging enforces record-scoped CRUD + write ⊆ read.
    f.actor("human");
    let draft_req = json!({
        "app_id": APP,
        "customer_id": CUSTOMER,
        "actor_id": "human",
        "source_kind": "human",
        "idempotency_key": "policy-draft-1",
        "notes": "Draft note",
        "mode": "draft",
        "writes": [{
            "model_id": "item",
            "record_key": {"type": "record_id", "value": RECORD},
            "effective_start": "2026-01-02",
            "values": {"score": {"type": "number", "value": "42"}}
        }]
    });
    let staged = f.call("kernel_apply_change_set", draft_req.clone());
    assert_ok(&staged);
    let draft_id = staged["data"]["id"].as_i64().unwrap();

    // Idempotent replay of draft apply succeeds for authorized actor.
    assert_ok(&f.call("kernel_apply_change_set", draft_req));

    // Staging a draft touching another actor's record fails authorization_denied.
    let bad_record = f.call(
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
                "effective_start": "2026-01-02",
                "values": {"score": {"type": "number", "value": "77"}}
            }]
        }),
    );
    assert_error(&bad_record, "authorization_denied");

    // 2. Visibility, uniform metadata gating, and per-field projection.
    // `human` sees their draft in list_drafts, with actor_id and notes uniformly null
    // because Fixture's `editor` role has no `$historyActorId` / `$historyNotes` grants.
    let human_list = f.call(
        "kernel_list_draft_change_sets",
        json!({"app_id": APP, "customer_id": CUSTOMER}),
    );
    assert_ok(&human_list);
    let drafts = human_list["data"].as_array().unwrap();
    assert_eq!(drafts.len(), 1);
    assert_eq!(drafts[0]["id"], draft_id);
    assert_eq!(drafts[0]["actor_id"], Value::Null);
    assert_eq!(drafts[0]["notes"], Value::Null);

    // `read_draft` succeeds for `human` and projects out unreadable `secret`.
    let human_read = f.call(
        "kernel_read_draft_change_set",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id}),
    );
    assert_ok(&human_read);
    let values = &human_read["data"][0]["values"];
    assert_eq!(values["score"]["value"], "42");
    assert!(
        values.get("secret").is_none(),
        "read_draft must omit unreadable fields: {values}"
    );

    // `other` cannot see `human`'s draft in list_drafts, read_draft, diff, or manage it.
    f.actor("other");
    let other_list = f.call(
        "kernel_list_draft_change_sets",
        json!({"app_id": APP, "customer_id": CUSTOMER}),
    );
    assert_ok(&other_list);
    assert_eq!(other_list["data"], json!([]));
    assert_error(
        &f.call(
            "kernel_read_draft_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id}),
        ),
        "authorization_denied",
    );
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

    // 3. Draft management: author with current grants can update_notes; agent cannot approve.
    f.actor("human");
    assert_ok(&f.call(
        "kernel_update_draft_notes",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "notes": "Updated note"}),
    ));

    // Agent bound as `human` cannot approve (human authority required).
    f.actor("agent");
    assert_error(
        &f.call(
            "kernel_approve_draft_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "actor_id": "human"}),
        ),
        "authorization_denied",
    );

    // 4. Human approves and can idempotently replay approve; `other` cannot replay approve or revert.
    f.actor("human");
    let approve_req = json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "actor_id": "human"});
    let approved = f.call("kernel_approve_draft_change_set", approve_req.clone());
    assert_ok(&approved);
    assert_eq!(
        f.call("kernel_approve_draft_change_set", approve_req),
        approved
    );

    let diff_request = json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "include_decision": true});
    let redacted_diff = f.call("kernel_change_set_diff", diff_request.clone());
    assert_ok(&redacted_diff);
    let decision = serde_json::from_value::<kernel::ChangeSetDiff>(redacted_diff["data"].clone())
        .expect("strict diff shape")
        .decision
        .expect("recorded decision");
    assert_eq!(decision.outcome, kernel::ChangeSetDecisionOutcome::Approved);
    assert_eq!(decision.actor_id, None);

    let activity = f.call(
        "kernel_recent_activity",
        json!({"app_id": APP, "customer_id": CUSTOMER}),
    );
    assert_ok(&activity);
    let approved_entry = activity["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["change_set_id"].as_i64() == Some(draft_id))
        .expect("approved change set in recent activity");
    assert_eq!(approved_entry["actor_id"], Value::Null);
    assert_eq!(approved_entry["notes"], Value::Null);
    for column in ["decided_by_actor_id", "decision_outcome", "decided_at"] {
        assert!(approved_entry.get(column).is_none(), "{approved_entry}");
    }

    f.actor("other");
    let denied_diff = f.call("kernel_change_set_diff", diff_request);
    assert_error(&denied_diff, "authorization_denied");
    assert!(denied_diff.get("data").is_none(), "{denied_diff}");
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

    // 5. Agent cannot revert; human reverts and can idempotently replay revert.
    f.actor("agent");
    assert_error(
        &f.call(
            "kernel_revert_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "actor_id": "human", "idempotency_key": "agent-revert"}),
        ),
        "authorization_denied",
    );

    f.actor("human");
    let revert_req = json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": draft_id, "actor_id": "human", "idempotency_key": "human-revert"});
    assert_ok(&f.call("kernel_revert_change_set", revert_req.clone()));
    assert_ok(&f.call("kernel_revert_change_set", revert_req));

    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let approved_storage: Value = f
        .client
        .query_one(
            "select jsonb_build_array(actor_id, decided_by_actor_id, decision_outcome, decided_at is not null) from change_set where id = $1",
            &[&draft_id],
        )
        .unwrap()
        .get(0);
    assert_eq!(
        approved_storage,
        json!(["human", "human", "approved", true])
    );
    f.actor("human");

    // 6. Replace & discard flow: authorized human can replace and discard a pending draft;
    // revoked author cannot manage their own draft.
    let second_draft = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "idempotency_key": "policy-draft-2",
            "mode": "draft",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": RECORD},
                "effective_start": "2026-01-03",
                "values": {"score": {"type": "number", "value": "55"}}
            }]
        }),
    );
    assert_ok(&second_draft);
    let second_id = second_draft["data"]["id"].as_i64().unwrap();

    let original = json!({"app_id": APP, "customer_id": CUSTOMER, "operation":"get", "change_set_id":second_id});
    let pending = f.call("kernel_draft_threads", original.clone());
    assert_ok(&pending);
    assert_eq!(pending["data"].get("actor_id"), Some(&Value::Null));
    assert!(pending["data"].get("replaced_by_change_set_id").is_none());

    let replaced = f.call(
        "kernel_replace_draft_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "change_set_id": second_id,
            "reason": "updated score",
            "replacement": {
                "actor_id": "human",
                "source_kind": "human",
                "idempotency_key": "policy-draft-2-replacement",
                "writes": [{
                    "model_id": "item",
                    "record_key": {"type": "record_id", "value": RECORD},
                    "effective_start": "2026-01-03",
                    "values": {"rate": {"type":"money_rate","value":{"amount":"200","currency":"USD","period":"annual"}}}
                }]
            }
        }),
    );
    assert_ok(&replaced);
    let replacement_id = replaced["data"]["id"].as_i64().unwrap();

    let linked = f.call("kernel_draft_threads", original.clone());
    assert_ok(&linked);
    assert_eq!(linked["data"]["replaced_by_change_set_id"], replacement_id);

    let mut revision = json!({"app_id":APP,"customer_id":CUSTOMER,"operation":"get","change_set_id":replacement_id});
    let back = f.call("kernel_draft_threads", revision.clone());
    assert_ok(&back);
    assert_eq!(back["data"]["replaces_change_set_id"], second_id);
    assert!(back["data"].get("revision_changes").is_none());

    revision["include_revision_changes"] = json!(true);
    let comparison = f.call("kernel_draft_threads", revision.clone());
    assert_ok(&comparison);
    let changes = comparison["data"]["revision_changes"].as_array().unwrap();
    assert_eq!(changes.len(), 2, "{comparison}");
    assert!(changes.contains(&json!({
        "model_id": "item", "record_id": RECORD, "effective_start": "2026-01-03",
        "field_id": "score", "before": {"type": "number", "value": "55"}
    })));
    assert!(changes.contains(&json!({
        "model_id": "item", "record_id": RECORD, "effective_start": "2026-01-03",
        "field_id": "rate", "after": {"type":"money_rate","value":{"amount":"200","currency":"USD","period":"annual"}}
    })));

    // Reader can see the new rate but cannot read the original score.
    f.client.batch_execute("reset session authorization; update kernel_actor_membership set role='reader' where actor_id='human'").unwrap();
    f.actor("human");
    let limited = f.call("kernel_draft_threads", revision.clone());
    assert_ok(&limited);
    assert!(limited["data"].get("replaces_change_set_id").is_none());
    assert!(limited["data"].get("revision_changes").is_none());
    assert_error(
        &f.call("kernel_draft_threads", original.clone()),
        "authorization_denied",
    );

    // Creator can still read the original score, but not its replacement rate.
    f.client.batch_execute("reset session authorization; update kernel_actor_membership set role='creator' where actor_id='human'").unwrap();
    f.actor("human");
    let restricted = f.call("kernel_draft_threads", original);
    assert_ok(&restricted);
    assert_eq!(restricted["data"]["status"], "discarded");
    assert!(restricted["data"]
        .get("replaced_by_change_set_id")
        .is_none());
    assert_error(
        &f.call("kernel_draft_threads", revision),
        "authorization_denied",
    );

    // Revoke `human`'s membership -> cannot discard their own draft.
    f.client
        .batch_execute(
            "reset session authorization;
             update kernel_actor_membership set role = 'editor', active = false where actor_id = 'human';",
        )
        .unwrap();
    f.actor("human");
    assert_error(
        &f.call(
            "kernel_replace_draft_change_set",
            json!({
                "app_id": APP, "customer_id": CUSTOMER, "change_set_id": replacement_id,
                "reason": "correct rate", "replacement": {
                    "actor_id": "human", "source_kind": "human",
                    "idempotency_key": "revoked-correction",
                    "corrections": [{
                        "model_id": "item", "record_id": RECORD,
                        "effective_start": "2026-01-03", "values": {"rate": null}
                    }]
                }
            }),
        ),
        "authorization_denied",
    );
    assert_error(
        &f.call(
            "kernel_discard_draft_change_set",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": replacement_id}),
        ),
        "authorization_denied",
    );
}

#[test]
fn policy_recent_activity_and_diff_filter_unauthorized_and_withhold_metadata() {
    let Some(mut f) = Fixture::new() else { return };

    f.actor("human");
    let human_cs = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "idempotency_key": "activity-human",
            "source_ref": "audit-scope",
            "notes": "Human private note",
            "mode": "mainline",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": RECORD},
                "effective_start": "2026-01-02",
                "values": {"score": {"type": "number", "value": "99"}}
            }]
        }),
    );
    assert_ok(&human_cs);
    let human_cs_id = human_cs["data"]["id"].as_i64().unwrap();

    // `other` cannot diff `human`'s change set and does not see it in recent_activity.
    f.actor("other");
    assert_error(
        &f.call(
            "kernel_change_set_diff",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": human_cs_id}),
        ),
        "authorization_denied",
    );
    let other_activity = f.call(
        "kernel_recent_activity",
        json!({"app_id": APP, "customer_id": CUSTOMER}),
    );
    assert_ok(&other_activity);
    assert!(
        !other_activity["data"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["change_set_id"].as_i64() == Some(human_cs_id)),
        "unauthorized change set leaked into recent_activity: {other_activity}"
    );

    let hidden = f.call(
        "kernel_recent_activity",
        json!({"app_id": APP, "customer_id": CUSTOMER, "source_ref": "audit-scope"}),
    );
    assert_ok(&hidden);
    assert_eq!(hidden["data"], json!([]));

    let other_scoped_activity = f.call(
        "kernel_recent_activity",
        json!({"app_id": APP, "customer_id": CUSTOMER, "model_id": "item"}),
    );
    assert_eq!(other_scoped_activity, other_activity);

    let other_cs = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "other",
            "source_kind": "human",
            "idempotency_key": "activity-other",
            "mode": "mainline",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": OTHER_RECORD},
                "effective_start": "2026-01-02",
                "values": {"score": {"type": "number", "value": "52"}}
            }]
        }),
    );
    assert_ok(&other_cs);

    // A newer matching change outside the caller's policy must not fill the page.
    // The older visible change keeps the same metadata redaction.
    f.actor("human");
    let diff = f.call(
        "kernel_change_set_diff",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": human_cs_id}),
    );
    assert_ok(&diff);
    assert_eq!(diff["data"]["records"].as_array().unwrap().len(), 1);
    assert_eq!(diff["data"]["records"][0]["fields"][0]["field_id"], "score");

    let human_activity = f.call(
        "kernel_recent_activity",
        json!({"app_id": APP, "customer_id": CUSTOMER}),
    );
    assert_ok(&human_activity);
    let entry = human_activity["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["change_set_id"].as_i64() == Some(human_cs_id))
        .expect("human change set should appear in recent_activity");
    assert_eq!(entry["actor_id"], Value::Null);
    assert_eq!(entry["notes"], Value::Null);

    let human_scoped_activity = f.call(
        "kernel_recent_activity",
        json!({"app_id": APP, "customer_id": CUSTOMER, "model_id": "item", "limit": 1}),
    );
    assert_ok(&human_scoped_activity);
    assert_eq!(human_scoped_activity["data"], json!([entry]));

    let authorized = f.call(
        "kernel_recent_activity",
        json!({"app_id": APP, "customer_id": CUSTOMER, "source_ref": "audit-scope"}),
    );
    assert_ok(&authorized);
    assert_eq!(authorized["data"], json!([entry]));
    for invalid in [json!(null), json!(12), json!(" ")] {
        assert_error(
            &f.call(
                "kernel_recent_activity",
                json!({"app_id": APP, "customer_id": CUSTOMER, "source_ref": invalid}),
            ),
            "contract_validation_failed",
        );
    }
}

#[test]
fn policy_agent_run_recording_and_status_enforces_actor_ownership_and_blocks_turn_marked_agent() {
    let Some(mut f) = Fixture::new() else { return };

    // Human can record their own agent run and update its status.
    f.actor("human");
    let record_req = json!({
        "app_id": APP,
        "customer_id": CUSTOMER,
        "run_id": "policy-run-1",
        "actor_id": "human",
        "agent_identity_id": "assistant",
        "execution_profile_id": "default"
    });
    assert_ok(&f.call("kernel_record_agent_run", record_req.clone()));
    assert_ok(&f.call("kernel_record_agent_run", record_req));

    // Spoofing another actor_id is rejected.
    assert_error(
        &f.call(
            "kernel_record_agent_run",
            json!({
                "app_id": APP,
                "customer_id": CUSTOMER,
                "run_id": "policy-run-spoof",
                "actor_id": "other",
                "agent_identity_id": "assistant",
                "execution_profile_id": "default"
            }),
        ),
        "authorization_denied",
    );

    // Another actor cannot update `human`'s agent run.
    f.actor("other");
    assert_error(
        &f.call(
            "kernel_update_agent_run_status",
            json!({
                "app_id": APP,
                "customer_id": CUSTOMER,
                "run_id": "policy-run-1",
                "status": "completed"
            }),
        ),
        "authorization_denied",
    );

    // Turn-marked agent cannot record or update agent runs.
    f.actor("human");
    f.client
        .batch_execute("set kernel.actor_kind = 'agent'")
        .unwrap();
    assert_error(
        &f.call(
            "kernel_record_agent_run",
            json!({
                "app_id": APP,
                "customer_id": CUSTOMER,
                "run_id": "policy-run-turn-agent",
                "actor_id": "human",
                "agent_identity_id": "assistant",
                "execution_profile_id": "default"
            }),
        ),
        "authorization_denied",
    );
    assert_error(
        &f.call(
            "kernel_update_agent_run_status",
            json!({
                "app_id": APP,
                "customer_id": CUSTOMER,
                "run_id": "policy-run-1",
                "status": "completed"
            }),
        ),
        "authorization_denied",
    );

    // Resetting turn mark lets `human` complete their own run.
    f.client.batch_execute("reset kernel.actor_kind").unwrap();
    assert_ok(&f.call(
        "kernel_update_agent_run_status",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "run_id": "policy-run-1",
            "status": "completed"
        }),
    ));
}

#[test]
fn policy_revert_authorizes_backdated_surviving_predecessor_and_save_scopes_thread_anchors() {
    let Some(mut f) = Fixture::new() else { return };

    // F1: Apply a Feb update as `human`, then backdate a Jan row owned by `other`.
    // Reverting Feb would restore the Jan row owned by `other` and must be denied.
    f.actor("human");
    let feb = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "idempotency_key": "f1-feb-update",
            "mode": "mainline",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": RECORD},
                "effective_start": "2026-02-01",
                "values": {"score": {"type": "number", "value": "20"}}
            }]
        }),
    );
    assert_ok(&feb);
    let feb_id = feb["data"]["id"].as_i64().unwrap();

    f.client
        .batch_execute(&format!(
            "reset session authorization;
             with cs as (
               insert into change_set(app_id, customer_id, schema_revision_id, created_with_mode, status, actor_id, source_kind, created_order, applied_order, applied_at)
               values('{APP}', '{CUSTOMER}', 1, 'mainline', 'mainline', 'other', 'fixture', nextval('change_set_lifecycle_order_seq'), currval('change_set_lifecycle_order_seq'), now())
               returning id
             )
             insert into item_version(id, record_id, app_id, customer_id, stage, effective_start, change_set_id, applied_at, owner, score)
             select '00000000-0000-0000-0000-0000000000f1'::uuid, '{RECORD}'::uuid, '{APP}', '{CUSTOMER}', 'mainline', '2026-01-15', cs.id, now(), 'other', 15
             from cs;"
        ))
        .unwrap();

    f.actor("human");
    // Read the original comparison under today's policy. The later backfill
    // belongs to someone else. Restoring it now still requires authorization.
    let receipt = f.call(
        "kernel_change_set_diff",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": feb_id}),
    );
    assert_ok(&receipt);
    let score = &receipt["data"]["records"][0]["fields"][0];
    assert_eq!(score["field_id"], "score");
    assert_eq!(score["before"]["value"], "10");
    assert_eq!(score["after"]["value"], "20");
    assert_error(
        &f.call(
            "kernel_revert_change_set",
            json!({
                "app_id": APP,
                "customer_id": CUSTOMER,
                "change_set_id": feb_id,
                "actor_id": "human",
                "idempotency_key": "f1-revert-feb"
            }),
        ),
        "authorization_denied",
    );

    // F3: Multi-date `new_record_id` draft create stays classified as `create` on manage & approve
    // even for a create+read-only role (`creator`, which has no `update` grant).
    f.client
        .batch_execute(
            "reset session authorization;
             update kernel_actor_membership set role = 'creator' where actor_id = 'human';",
        )
        .unwrap();
    f.actor("human");
    let new_rec = "00000000-0000-0000-0000-0000000000f3";
    let multi_date_create = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "idempotency_key": "f3-multi-date-create",
            "mode": "draft",
            "writes": [
                {
                    "model_id": "item",
                    "new_record_id": new_rec,
                    "effective_start": "2026-01-01",
                    "values": {
                        "owner": {"type": "text", "value": "human"},
                        "score": {"type": "number", "value": "1"}
                    }
                },
                {
                    "model_id": "item",
                    "new_record_id": new_rec,
                    "effective_start": "2026-02-01",
                    "values": {
                        "owner": {"type": "text", "value": "human"},
                        "score": {"type": "number", "value": "2"}
                    }
                }
            ]
        }),
    );
    assert_ok(&multi_date_create);
    let multi_id = multi_date_create["data"]["id"].as_i64().unwrap();
    assert_ok(&f.call(
        "kernel_update_draft_notes",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": multi_id, "notes": "multi-date create ok"}),
    ));
    assert_ok(&f.call(
        "kernel_approve_draft_change_set",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": multi_id, "actor_id": "human"}),
    ));
    f.client
        .batch_execute(
            "reset session authorization;
             update kernel_actor_membership set role = 'editor' where actor_id = 'human';",
        )
        .unwrap();

    // F4: Under a declared policy, work-session Save copies only unanchored threads or
    // threads anchored to saved entries (dropping threads anchored to unrelated records).
    f.actor("human");
    assert_ok(&f.create());
    assert_ok(&f.work(json!({
        "operation": "stage",
        "changes": [{"model_id": "item", "record_id": new_rec, "field_id": "score", "value": {"type": "number", "value": "88"}}]
    })));
    assert_ok(&f.work(json!({
        "operation": "thread_open",
        "expected_revision": 2,
        "request_id": "t-saved",
        "thread_id": "t-saved",
        "anchor": {"model_id": "item", "record_id": new_rec, "field_id": "score"},
        "message": "saved record note"
    })));
    assert_ok(&f.work(json!({
        "operation": "thread_open",
        "expected_revision": 3,
        "request_id": "t-other",
        "thread_id": "t-other",
        "anchor": {"model_id": "item", "record_id": RECORD, "field_id": "score"},
        "message": "unrelated record note"
    })));
    assert_ok(&f.work(json!({
        "operation": "thread_open",
        "expected_revision": 4,
        "request_id": "t-unanchored",
        "thread_id": "t-unanchored",
        "anchor": {},
        "message": "general workspace note"
    })));
    let saved = f.work(json!({
        "operation": "save",
        "expected_revision": 5,
        "request_id": "f4-save"
    }));
    assert_ok(&saved);
    let saved_cs_id = saved["data"]["change_set"]["id"].as_i64().unwrap();
    let threads_res = f.call(
        "kernel_draft_threads",
        json!({"app_id": APP, "customer_id": CUSTOMER, "operation": "get", "change_set_id": saved_cs_id}),
    );
    assert_ok(&threads_res);
    let threads = threads_res["data"]["threads"].as_object().unwrap();
    assert!(
        threads.contains_key("t-saved"),
        "saved-entry thread should be copied: {threads:?}"
    );
    assert!(
        threads.contains_key("t-unanchored"),
        "unanchored thread should be copied: {threads:?}"
    );
    assert!(
        !threads.contains_key("t-other"),
        "unrelated-record thread must be excluded under policy: {threads:?}"
    );

    // Qodo #1: Reverting a write that cleared a relation to a now-unreadable target is denied.
    f.client
        .batch_execute(&format!(
            "reset session authorization;
             update item_version set parent = '{OTHER_RECORD}'::uuid where record_id = '{new_rec}'::uuid and effective_start = '2026-02-01';"
        ))
        .unwrap();
    f.actor("human");
    let clear_parent = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "human",
            "idempotency_key": "clear-parent",
            "mode": "mainline",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": new_rec},
                "effective_start": "2026-03-01",
                "clear_fields": ["parent"]
            }]
        }),
    );
    assert_ok(&clear_parent);
    let clear_parent_id = clear_parent["data"]["id"].as_i64().unwrap();
    assert_error(
        &f.call(
            "kernel_revert_change_set",
            json!({
                "app_id": APP,
                "customer_id": CUSTOMER,
                "change_set_id": clear_parent_id,
                "actor_id": "human",
                "idempotency_key": "revert-clear-parent"
            }),
        ),
        "authorization_denied",
    );
}
