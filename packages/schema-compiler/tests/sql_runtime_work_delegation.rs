#[path = "support/work_sessions.rs"]
mod support;
use serde_json::{json, Value};
use support::*;

fn draft(f: &mut Fixture) -> i64 {
    assert_ok(&f.create());
    assert_ok(&f.work(json!({"operation":"stage","changes":[{"model_id":"item","record_id":RECORD,"field_id":"score","value":{"type":"number","value":"15"}}]})));
    let saved = f.work(json!({"operation":"save","request_id":"save","expected_revision":2}));
    assert_ok(&saved);
    saved["data"]["change_set"]["id"].as_i64().unwrap()
}

fn direct(f: &mut Fixture, target: i64, scope: &str) {
    f.client.execute("select set_config('kernel.actor_kind','agent',false),set_config('kernel.turn_id',$1,false),set_config('kernel.agent_grant_scope',$2,false),set_config('kernel.agent_approve_draft_id',$3,false)",&[&uuid::Uuid::new_v4().to_string(),&scope,&target.to_string()]).unwrap();
}
fn approve(f: &mut Fixture, id: i64) -> Value {
    f.call(
        "kernel_approve_draft_change_set",
        json!({"app_id":APP,"customer_id":CUSTOMER,"actor_id":"human","change_set_id":id}),
    )
}

#[test]
fn directed_approval_is_exact_and_first_decision_keeps_both_identities() {
    for declared in [false, true] {
        let Some(mut f) = (if declared {
            Fixture::new()
        } else {
            Fixture::without_policy()
        }) else {
            return;
        };
        let id = draft(&mut f);
        direct(&mut f, id + 1, "one");
        assert_error(&approve(&mut f, id), "authorization_denied");
        direct(&mut f, id, "");
        assert_error(&approve(&mut f, id), "authorization_denied");
        f.actor("agent");
        direct(&mut f, id, "one");
        assert_error(&approve(&mut f, id), "authorization_denied");
        f.actor("human");
        direct(&mut f, id, "one");
        assert_ok(&approve(&mut f, id));
        direct(&mut f, id, "two");
        assert_ok(&approve(&mut f, id));
        f.client
            .batch_execute("reset session authorization")
            .unwrap();
        let result:Value=f.client.query_one("select jsonb_build_array(c.source_kind,c.actor_id,c.decided_by_actor_id,c.decision_outcome,r.actor_id,r.agent_identity_id,r.status,r.tool_calls->0->>'operation',(select count(*) from agent_run)) from change_set c join agent_run r on (r.app_id,r.customer_id,r.run_id)=(c.app_id,c.customer_id,c.decision_agent_run_id) where c.id=$1",&[&id]).unwrap().get(0);
        assert_eq!(
            result,
            json!([
                "work_session",
                "human",
                "human",
                "approved",
                "human",
                "one",
                "completed",
                "approve_draft",
                1
            ])
        );
    }
}

#[test]
fn directed_approval_rechecks_current_human_authority() {
    let Some(mut f) = Fixture::new() else { return };
    let id = draft(&mut f);
    direct(&mut f, id, "one");
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client.execute("update kernel_actor_membership set role='drafter' where principal_name=$1::text::name and actor_id='human'", &[&f.principal]).unwrap();
    f.actor("human");
    assert_error(&approve(&mut f, id), "authorization_denied");
}

#[test]
fn human_approval_cannot_be_reattributed_to_an_agent_on_retry() {
    let Some(mut f) = Fixture::new() else { return };
    let id = draft(&mut f);
    assert_ok(&approve(&mut f, id));
    direct(&mut f, id, "one");
    assert_ok(&approve(&mut f, id));
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let unchanged:bool=f.client.query_one("select decided_by_actor_id='human' and decision_agent_run_id is null and not exists(select from agent_run) from change_set where id=$1",&[&id]).unwrap().get(0);
    assert!(unchanged);
    let error = f
        .client
        .execute(
            "update change_set set decision_agent_run_id='missing' where id=$1",
            &[&id],
        )
        .unwrap_err();
    assert_eq!(
        error.as_db_error().unwrap().constraint(),
        Some("change_set_decision_agent_run_fk")
    );
}

#[test]
fn connected_proposal_and_approval_have_separate_runs_and_recheck_on_retry() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    direct(&mut f, 0, "proposing-connection");
    f.client
        .batch_execute("set kernel.agent_submit_draft='true'")
        .unwrap();
    assert_ok(&f.work(json!({"operation":"stage","changes":[{"model_id":"item","record_id":RECORD,"field_id":"score","value":{"type":"number","value":"15"}}]})));
    let saved =
        f.work(json!({"operation":"submit_draft","request_id":"submit","expected_revision":2}));
    assert_ok(&saved);
    let id = saved["data"]["change_set_id"].as_i64().unwrap();
    direct(&mut f, id, "approving-connection");
    assert_ok(&approve(&mut f, id));
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let identities:Value=f.client.query_one(
        "select jsonb_build_array(p.agent_identity_id,d.agent_identity_id,c.actor_id,c.decided_by_actor_id)
         from change_set c
         join agent_run p on (c.app_id,c.customer_id,c.source_ref)=(p.app_id,p.customer_id,p.run_id)
         join agent_run d on (c.app_id,c.customer_id,c.decision_agent_run_id)=(d.app_id,d.customer_id,d.run_id)
         where c.id=$1", &[&id]).unwrap().get(0);
    assert_eq!(
        identities,
        json!([
            "proposing-connection",
            "approving-connection",
            "human",
            "human"
        ])
    );
    f.client.execute("update kernel_actor_membership set role='drafter' where principal_name=$1::text::name and actor_id='human'", &[&f.principal]).unwrap();
    f.actor("human");
    assert_error(&approve(&mut f, id), "authorization_denied");
}

#[test]
fn approval_never_redirects_an_instruction_to_a_replacement() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    let id = draft(&mut f);
    let replacement=f.call("kernel_replace_draft_change_set",json!({"app_id":APP,"customer_id":CUSTOMER,"change_set_id":id,"reason":"correct score","replacement":{
        "actor_id":"human","source_kind":"human","idempotency_key":"revised","writes":[{"model_id":"item","record_key":{"type":"record_id","value":RECORD},"effective_start":"2026-01-01","values":{"score":{"type":"number","value":"17"}}}]}}));
    assert_ok(&replacement);
    let revised = replacement["data"]["id"].as_i64().unwrap();
    direct(&mut f, id, "one");
    assert_error(&approve(&mut f, id), "draft_status_conflict");
    assert_error(&approve(&mut f, revised), "authorization_denied");
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let unchanged: bool = f.client.query_one("select status='draft' and not exists(select from agent_run) from change_set where id=$1",&[&revised]).unwrap().get(0);
    assert!(unchanged);
}

#[test]
fn directed_approval_checks_membership_after_waiting_for_the_draft() {
    check_authority_during_wait(WaitCase::Draft);
}

#[test]
fn directed_approval_checks_membership_after_waiting_for_the_record() {
    check_authority_during_wait(WaitCase::Record);
}

#[test]
fn directed_approval_rechecks_all_roles_after_waiting_for_the_record() {
    check_authority_during_wait(WaitCase::RoleChange);
}

enum WaitCase {
    Draft,
    Record,
    RoleChange,
}

fn check_authority_during_wait(case: WaitCase) {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    let id = draft(&mut f);
    direct(&mut f, id, "one");
    let mut admin = connect_postgres(&std::env::var("KERNEL_TEST_DATABASE_URL").unwrap()).unwrap();
    admin
        .batch_execute(&format!("set search_path to {}", f.schema))
        .unwrap();
    if matches!(case, WaitCase::RoleChange) {
        admin.execute(
            "insert into kernel_actor_membership
             (principal_name,app_id,customer_id,actor_id,role,active,actor_kind,fence_generation,bound_at)
             select principal_name,app_id,customer_id,actor_id,'other_role',true,'human',0,now()
             from kernel_actor_membership where principal_name=$1::text::name and actor_id='human'",
            &[&f.principal],
        ).unwrap();
    }
    let mut tx = admin.transaction().unwrap();
    if !matches!(case, WaitCase::Draft) {
        tx.query_one(
            "select 1 from item_record where id=$1::text::uuid for update",
            &[&RECORD],
        )
        .unwrap();
    } else {
        tx.query_one("select id from change_set where id=$1 for update", &[&id])
            .unwrap();
    }
    let pid: i32 = f
        .client
        .query_one("select pg_backend_pid()", &[])
        .unwrap()
        .get(0);
    let principal = f.principal.clone();
    f.client
        .batch_execute("set statement_timeout='10s'")
        .unwrap();
    std::thread::scope(|s| {
        let result = s.spawn(|| approve(&mut f, id));
        let start = std::time::Instant::now();
        while !tx
            .query_one("select pg_backend_pid()=any(pg_blocking_pids($1))", &[&pid])
            .unwrap()
            .get::<_, bool>(0)
        {
            assert!(start.elapsed() < std::time::Duration::from_secs(5));
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let change = match case {
            WaitCase::RoleChange => {
                "update kernel_actor_membership set actor_kind='agent'
                where principal_name=$1::text::name and actor_id='human' and role='other_role'"
            }
            _ => {
                "update kernel_actor_membership set active=false
                where principal_name=$1::text::name and actor_id='human'"
            }
        };
        assert_eq!(tx.execute(change, &[&principal]).unwrap(), 1);
        tx.commit().unwrap();
        assert_error(&result.join().unwrap(), "authorization_denied");
    });
    let intact:bool = admin.query_one("select status='draft' and decision_agent_run_id is null and not exists(select from agent_run) from change_set where id=$1",&[&id]).unwrap().get(0);
    assert!(intact);
}

#[test]
fn new_nonhuman_role_waits_for_the_directed_decision_to_commit() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    let id = draft(&mut f);
    direct(&mut f, id, "one");
    let mut admin = connect_postgres(&std::env::var("KERNEL_TEST_DATABASE_URL").unwrap()).unwrap();
    admin
        .batch_execute(&format!(
            "set search_path to {}; set lock_timeout='500ms'",
            f.schema
        ))
        .unwrap();
    let bind = "select kernel_bind_actor_membership($1::jsonb)";
    let request = json!({"principal_name":f.principal,"app_id":APP,"customer_id":CUSTOMER,
        "actor_id":"human","role":"additional","actor_kind":"agent"});
    f.client.batch_execute("begin").unwrap();
    assert_ok(&approve(&mut f, id));
    let conflict = admin.query_one(bind, &[&request]).unwrap_err();
    assert_eq!(
        conflict.code(),
        Some(&postgres::error::SqlState::LOCK_NOT_AVAILABLE)
    );
    f.client.batch_execute("commit").unwrap();
    assert_ok(&admin.query_one(bind, &[&request]).unwrap().get(0));
    assert_error(&approve(&mut f, id), "authorization_denied");
}

#[test]
fn pending_nonhuman_binding_precedes_the_first_visible_human_role() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    let id = draft(&mut f);
    let admin = || {
        let mut c = connect_postgres(&std::env::var("KERNEL_TEST_DATABASE_URL").unwrap()).unwrap();
        c.batch_execute(&format!(
            "set search_path to {}; set statement_timeout='5s'",
            f.schema
        ))
        .unwrap();
        c
    };
    let mut writer = admin();
    let mut person = admin();
    let principal = f.principal.clone();
    person.execute("delete from kernel_actor_membership where principal_name=$1::text::name and actor_id='human'", &[&principal]).unwrap();
    let bind = "select kernel_bind_actor_membership($1::jsonb)";
    let request = |role: &str, kind: &str| {
        json!({"principal_name":principal,"app_id":APP,"customer_id":CUSTOMER,
        "actor_id":"human","role":role,"actor_kind":kind})
    };
    let mut tx = writer.transaction().unwrap();
    assert_ok(
        &tx.query_one(bind, &[&request("additional", "agent")])
            .unwrap()
            .get(0),
    );
    assert_ok(
        &person
            .query_one(bind, &[&request("editor", "human")])
            .unwrap()
            .get(0),
    );
    direct(&mut f, id, "one");
    assert_error(&approve(&mut f, id), "authorization_denied");
    tx.rollback().unwrap();
    assert_ok(&approve(&mut f, id));
}

fn direct_revise(f: &mut Fixture, target: i64, scope: &str) {
    f.client
        .execute(
            "select set_config('kernel.actor_kind','agent',false),\
                    set_config('kernel.turn_id',$1,false),\
                    set_config('kernel.agent_grant_scope',$2,false),\
                    set_config('kernel.agent_approve_draft_id','',false),\
                    set_config('kernel.agent_revise_draft_id',$3,false)",
            &[
                &uuid::Uuid::new_v4().to_string(),
                &scope,
                &target.to_string(),
            ],
        )
        .unwrap();
}

fn clear_agent_context(f: &mut Fixture) {
    f.client
        .batch_execute(
            "reset kernel.actor_kind; reset kernel.turn_id; reset kernel.agent_grant_scope; \
             reset kernel.agent_submit_draft; reset kernel.agent_approve_draft_id; \
             reset kernel.agent_revise_draft_id",
        )
        .unwrap();
}

fn revise_correction(f: &mut Fixture, id: i64, key: &str, score: &str) -> Value {
    f.call(
        "kernel_replace_draft_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "change_set_id": id,
            "reason": "Correct score on instruction",
            "replacement": {
                "actor_id": "human",
                "source_kind": "agent",
                "idempotency_key": key,
                "corrections": [{
                    "model_id": "item",
                    "record_id": RECORD,
                    "effective_start": "2026-01-01",
                    "values": {"score": {"type": "number", "value": score}}
                }]
            }
        }),
    )
}

fn diff(f: &mut Fixture, id: i64, include_decision: bool) -> Value {
    let response = f.call(
        "kernel_change_set_diff",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "change_set_id": id,
            "include_decision": include_decision,
            "include_agent_involvement": true
        }),
    );
    assert_ok(&response);
    response["data"].clone()
}

#[test]
fn directed_revision_is_exact_preserves_provenance_and_never_publishes() {
    for declared in [false, true] {
        let Some(mut f) = (if declared {
            Fixture::new()
        } else {
            Fixture::without_policy()
        }) else {
            return;
        };
        let id = draft(&mut f);
        assert_ok(&f.call(
            "kernel_update_draft_notes",
            json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": id, "notes": "private original note"}),
        ));
        // An approval grant never authorizes revision.
        direct(&mut f, id, "one");
        assert_error(
            &revise_correction(&mut f, id, "rev-1", "18"),
            "authorization_denied",
        );
        // Different target and empty connection scope are denied.
        direct_revise(&mut f, id + 1, "one");
        assert_error(
            &revise_correction(&mut f, id, "rev-1", "18"),
            "authorization_denied",
        );
        direct_revise(&mut f, id, "");
        assert_error(
            &revise_correction(&mut f, id, "rev-1", "18"),
            "authorization_denied",
        );
        // Non-human membership cannot execute directed revision even with the grant.
        f.actor("agent");
        direct_revise(&mut f, id, "one");
        assert_error(
            &revise_correction(&mut f, id, "rev-1", "18"),
            "authorization_denied",
        );

        f.actor("human");
        direct_revise(&mut f, id, "one");
        // Revision grant never authorizes approval, discard or full replacement.
        assert_error(&approve(&mut f, id), "authorization_denied");
        assert_error(
            &f.call(
                "kernel_discard_draft_change_set",
                json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": id, "reason": "no"}),
            ),
            "authorization_denied",
        );
        let full_replacement = f.call(
            "kernel_replace_draft_change_set",
            json!({
                "app_id": APP,
                "customer_id": CUSTOMER,
                "change_set_id": id,
                "reason": "Full replace attempt",
                "replacement": {
                    "actor_id": "human",
                    "source_kind": "agent",
                    "idempotency_key": "full-1",
                    "writes": [{
                        "model_id": "item",
                        "record_key": {"type": "record_id", "value": RECORD},
                        "effective_start": "2026-01-01",
                        "values": {"score": {"type": "number", "value": "18"}}
                    }]
                }
            }),
        );
        assert_error(&full_replacement, "authorization_denied");
        let mixed_writes = f.call(
            "kernel_replace_draft_change_set",
            json!({
                "app_id": APP,
                "customer_id": CUSTOMER,
                "change_set_id": id,
                "reason": "Mixed replace attempt",
                "replacement": {
                    "actor_id": "human",
                    "source_kind": "agent",
                    "idempotency_key": "mixed-1",
                    "corrections": [{
                        "model_id": "item",
                        "record_id": RECORD,
                        "effective_start": "2026-01-01",
                        "values": {"score": {"type": "number", "value": "18"}}
                    }],
                    "writes": [{
                        "model_id": "item",
                        "record_key": {"type": "record_id", "value": RECORD},
                        "effective_start": "2026-01-01",
                        "values": {"score": {"type": "number", "value": "18"}}
                    }]
                }
            }),
        );
        assert_error(&mixed_writes, "authorization_denied");
        // Directed revision rejects forged human source provenance or caller-chosen run IDs.
        let spoofed_kind = f.call(
            "kernel_replace_draft_change_set",
            json!({
                "app_id": APP,
                "customer_id": CUSTOMER,
                "change_set_id": id,
                "replacement": {
                    "actor_id": "human",
                    "source_kind": "human",
                    "idempotency_key": "spoof-kind",
                    "corrections": [{
                        "model_id": "item",
                        "record_id": RECORD,
                        "effective_start": "2026-01-01",
                        "values": {"score": {"type": "number", "value": "18"}}
                    }]
                }
            }),
        );
        assert_error(&spoofed_kind, "authorization_denied");
        let spoofed_ref = f.call(
            "kernel_replace_draft_change_set",
            json!({
                "app_id": APP,
                "customer_id": CUSTOMER,
                "change_set_id": id,
                "replacement": {
                    "actor_id": "human",
                    "source_kind": "agent",
                    "source_ref": "forged-run",
                    "idempotency_key": "spoof-ref",
                    "corrections": [{
                        "model_id": "item",
                        "record_id": RECORD,
                        "effective_start": "2026-01-01",
                        "values": {"score": {"type": "number", "value": "18"}}
                    }]
                }
            }),
        );
        assert_error(&spoofed_ref, "contract_validation_failed");

        // Exact directed correction succeeds and stays a draft (unpublished).
        let revised = revise_correction(&mut f, id, "rev-1", "18");
        assert_ok(&revised);
        let revised_id = revised["data"]["id"].as_i64().unwrap();
        assert_ne!(revised_id, id);
        assert_eq!(revised["data"]["discarded_change_set_id"], id);

        // Exact retry succeeds without creating a second run or reattributing the decision.
        direct_revise(&mut f, id, "two");
        assert_eq!(revise_correction(&mut f, id, "rev-1", "18"), revised);
        assert_error(
            &revise_correction(&mut f, id, "rev-1", "19"),
            "idempotency_conflict",
        );
        // Never redirects the instruction to the newly created replacement.
        assert_error(
            &revise_correction(&mut f, revised_id, "rev-2", "19"),
            "authorization_denied",
        );

        let original_diff = diff(&mut f, id, true);
        let revised_diff = diff(&mut f, revised_id, true);
        assert_eq!(original_diff["decision"]["outcome"], "replaced");
        // The declared policy has no grant to read actor IDs. The audit rows
        // below still record both identities in either fixture.
        if declared {
            assert!(original_diff["decision"]["actor_id"].is_null());
            assert!(original_diff["decision"].get("agent_run_id").is_none());
            assert!(revised_diff.get("agent_involvement").is_none());
        } else {
            assert_eq!(original_diff["decision"]["actor_id"], "human");
            assert!(original_diff["decision"]["agent_run_id"].is_string());
            assert_eq!(revised_diff["agent_involvement"], "submitted");
        }
        assert!(original_diff.get("agent_involvement").is_none());
        assert!(revised_diff.get("decision").is_none());

        f.client
            .batch_execute("reset session authorization")
            .unwrap();
        let state: Value = f
            .client
            .query_one(
                "select jsonb_build_array(
                    orig.status, orig.decision_outcome, orig.decided_by_actor_id,
                    orig.replaced_by_change_set_id, orig.notes,
                    rep.status, rep.created_with_mode, rep.actor_id, rep.source_kind,
                    rep.source_ref = orig.decision_agent_run_id,
                    rep.source_ref <> $3,
                    rep.notes is null and rep.entry_notes is null and rep.threads = '{}'::jsonb,
                    r.actor_id, r.agent_identity_id, r.execution_profile_id, r.status,
                    r.tool_calls->0->>'operation', (r.tool_calls->0->>'change_set_id')::bigint,
                    (select count(*) from agent_run),
                    (select score::text from item_version where record_id = $4::text::uuid and stage = 'mainline' order by effective_start desc limit 1),
                    (select score::text from item_version where change_set_id = $2 and stage = 'draft')
                 )
                 from change_set orig
                 join change_set rep on rep.id = $2
                 join agent_run r on (r.app_id, r.customer_id, r.run_id) = (orig.app_id, orig.customer_id, orig.decision_agent_run_id)
                 where orig.id = $1",
                &[&id, &revised_id, &f.session_id, &RECORD],
            )
            .unwrap()
            .get(0);
        assert_eq!(
            state,
            json!([
                "discarded",
                "replaced",
                "human",
                revised_id,
                "private original note",
                "draft",
                "draft",
                "human",
                "agent",
                true,
                true,
                true,
                "human",
                "one",
                "connected_work_session",
                "completed",
                "revise_draft",
                id,
                1,
                "10",
                "18"
            ])
        );

        // Publication still requires a separate approval action for the replacement.
        f.actor("human");
        direct_revise(&mut f, revised_id, "one");
        assert_error(&approve(&mut f, revised_id), "authorization_denied");
        direct(&mut f, revised_id, "approver-connection");
        assert_ok(&approve(&mut f, revised_id));
        f.client
            .batch_execute("reset session authorization")
            .unwrap();
        let published: Value = f
            .client
            .query_one(
                "select jsonb_build_array(
                    rep.status,
                    p.agent_identity_id, p.tool_calls->0->>'operation',
                    d.agent_identity_id, d.tool_calls->0->>'operation',
                    (select count(*) from agent_run),
                    (select v.score::text from item_version v join change_set cs on cs.id = v.change_set_id where v.record_id = $2::text::uuid and v.stage = 'mainline' order by v.effective_start desc, cs.applied_order desc limit 1)
                 )
                 from change_set rep
                 join agent_run p on (rep.app_id, rep.customer_id, rep.source_ref) = (p.app_id, p.customer_id, p.run_id)
                 join agent_run d on (rep.app_id, rep.customer_id, rep.decision_agent_run_id) = (d.app_id, d.customer_id, d.run_id)
                 where rep.id = $1",
                &[&revised_id, &RECORD],
            )
            .unwrap()
            .get(0);
        assert_eq!(
            published,
            json!([
                "mainline",
                "one",
                "revise_draft",
                "approver-connection",
                "approve_draft",
                2,
                "18"
            ])
        );
    }
}

#[test]
fn directed_revision_preserves_prior_contributions_and_human_follow_up() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    f.make_other_record_visible();
    assert_ok(&f.create());
    // Agent stages one change, human stages another and saves -> mixed contribution draft.
    f.client
        .execute(
            "select set_config('kernel.actor_kind','agent',false),\
                    set_config('kernel.turn_id',$1,false),\
                    set_config('kernel.agent_grant_scope','staging-connection',false)",
            &[&uuid::Uuid::new_v4().to_string()],
        )
        .unwrap();
    assert_ok(&f.work(json!({
        "operation": "stage",
        "changes": [{"model_id": "item", "record_id": RECORD, "field_id": "score", "value": {"type": "number", "value": "15"}}]
    })));
    clear_agent_context(&mut f);
    assert_ok(&f.work(json!({
        "operation": "stage",
        "changes": [{"model_id": "item", "record_id": OTHER_RECORD, "field_id": "score", "value": {"type": "number", "value": "21"}}]
    })));
    let saved = f.work(json!({
        "operation": "save",
        "request_id": "save-mixed",
        "expected_revision": 3,
        "expected_change_count": 2
    }));
    assert_ok(&saved);
    let original = saved["data"]["change_set"]["id"].as_i64().unwrap();
    assert_eq!(
        diff(&mut f, original, false)["agent_involvement"],
        "contributed"
    );

    direct_revise(&mut f, original, "revising-connection");
    let revised = revise_correction(&mut f, original, "rev-mixed", "19");
    assert_ok(&revised);
    let revised_id = revised["data"]["id"].as_i64().unwrap();

    let original_diff = diff(&mut f, original, true);
    assert_eq!(original_diff["agent_involvement"], "contributed");
    assert_eq!(original_diff["decision"]["outcome"], "replaced");
    assert_eq!(original_diff["decision"]["actor_id"], "human");
    assert!(original_diff["decision"]["agent_run_id"].is_string());

    let revised_diff = diff(&mut f, revised_id, false);
    assert_eq!(revised_diff["agent_involvement"], "submitted");

    // A later human revision still carries prior agent involvement without agent decision attribution.
    clear_agent_context(&mut f);
    let human_follow_up = f.call(
        "kernel_replace_draft_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "change_set_id": revised_id,
            "reason": "Human follow-up correction",
            "replacement": {
                "actor_id": "human",
                "source_kind": "human",
                "idempotency_key": "human-follow-up",
                "corrections": [{
                    "model_id": "item",
                    "record_id": RECORD,
                    "effective_start": "2026-01-01",
                    "values": {"score": {"type": "number", "value": "22"}}
                }]
            }
        }),
    );
    assert_ok(&human_follow_up);
    let third_id = human_follow_up["data"]["id"].as_i64().unwrap();
    let revised_after = diff(&mut f, revised_id, true);
    assert_eq!(revised_after["decision"]["outcome"], "replaced");
    assert_eq!(revised_after["decision"]["actor_id"], "human");
    assert!(revised_after["decision"].get("agent_run_id").is_none());
    let third_diff = diff(&mut f, third_id, false);
    assert_eq!(third_diff["agent_involvement"], "prior");

    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let preserved: Value = f
        .client
        .query_one(
            "select jsonb_build_array(
                jsonb_typeof(orig.saved_contributions),
                rep.saved_contributions,
                third.saved_contributions
             )
             from change_set orig
             join change_set rep on rep.id = $2
             join change_set third on third.id = $3
             where orig.id = $1",
            &[&original, &revised_id, &third_id],
        )
        .unwrap()
        .get(0);
    assert_eq!(
        preserved,
        json!(["array", {"prior_agent": true}, {"prior_agent": true}])
    );
}

#[test]
fn directed_revision_enforces_live_roles_scoped_authority_and_background_policy() {
    let Some(mut f) = Fixture::new() else { return };

    // Out-of-scope record: `human` cannot revise a draft owned by `other`.
    f.actor("other");
    let other_draft = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "other",
            "source_kind": "human",
            "mode": "draft",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": OTHER_RECORD},
                "effective_start": "2026-01-01",
                "values": {"score": {"type": "number", "value": "905"}}
            }]
        }),
    );
    assert_ok(&other_draft);
    let other_draft_id = other_draft["data"]["id"].as_i64().unwrap();
    f.actor("human");
    direct_revise(&mut f, other_draft_id, "one");
    let denied_scope = f.call(
        "kernel_replace_draft_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "change_set_id": other_draft_id,
            "replacement": {
                "actor_id": "human",
                "source_kind": "agent",
                "idempotency_key": "other-scope",
                "corrections": [{
                    "model_id": "item",
                    "record_id": OTHER_RECORD,
                    "effective_start": "2026-01-01",
                    "values": {"score": {"type": "number", "value": "906"}}
                }]
            }
        }),
    );
    assert_error(&denied_scope, "authorization_denied");

    // In-scope draft authored by another actor (`other` as `drafter`) can be revised by `human` (`editor`).
    clear_agent_context(&mut f);
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    assert_ok(&f.call(
        "kernel_bind_actor_membership",
        json!({
            "principal_name": f.principal,
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "other",
            "role": "drafter",
            "actor_kind": "human"
        }),
    ));
    f.actor("other");
    let other_authored = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "other",
            "source_kind": "human",
            "mode": "draft",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": RECORD},
                "effective_start": "2026-01-01",
                "values": {"score": {"type": "number", "value": "14"}}
            }]
        }),
    );
    assert_ok(&other_authored);
    let other_authored_id = other_authored["data"]["id"].as_i64().unwrap();

    // Role loss before revision: `drafter` lacks approval rights so directed revision is denied.
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client
        .execute(
            "update kernel_actor_membership set role='drafter' where principal_name=$1::text::name and actor_id='human'",
            &[&f.principal],
        )
        .unwrap();
    f.actor("human");
    direct_revise(&mut f, other_authored_id, "one");
    assert_error(
        &revise_correction(&mut f, other_authored_id, "rev-role", "16"),
        "authorization_denied",
    );

    // Restore `editor`: directed revision succeeds on `other`'s draft.
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client
        .execute(
            "update kernel_actor_membership set role='editor' where principal_name=$1::text::name and actor_id='human'",
            &[&f.principal],
        )
        .unwrap();
    f.actor("human");
    direct_revise(&mut f, other_authored_id, "one");
    let revised = revise_correction(&mut f, other_authored_id, "rev-role", "16");
    assert_ok(&revised);

    // Role loss before exact retry: losing approval rights rejects even the exact retry.
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client
        .execute(
            "update kernel_actor_membership set role='drafter' where principal_name=$1::text::name and actor_id='human'",
            &[&f.principal],
        )
        .unwrap();
    f.actor("human");
    direct_revise(&mut f, other_authored_id, "one");
    assert_error(
        &revise_correction(&mut f, other_authored_id, "rev-role", "16"),
        "authorization_denied",
    );

    // Independent background agent stays under existing policy: cannot run corrections or replace
    // another actor's draft, while keeping its own full-replacement path intact.
    clear_agent_context(&mut f);
    f.actor("agent");
    for run_id in ["bg-run-1", "bg-run-2"] {
        assert_ok(&f.call(
            "kernel_record_agent_run",
            json!({
                "app_id": APP,
                "customer_id": CUSTOMER,
                "run_id": run_id,
                "actor_id": "human",
                "agent_identity_id": "background-worker",
                "execution_profile_id": "background",
                "status": "completed"
            }),
        ));
    }
    let bg_draft = f.call(
        "kernel_apply_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "actor_id": "human",
            "source_kind": "agent",
            "source_ref": "bg-run-1",
            "mode": "draft",
            "writes": [{
                "model_id": "item",
                "record_key": {"type": "record_id", "value": RECORD},
                "effective_start": "2026-01-01",
                "values": {"score": {"type": "number", "value": "30"}}
            }]
        }),
    );
    assert_ok(&bg_draft);
    let bg_draft_id = bg_draft["data"]["id"].as_i64().unwrap();
    assert_error(
        &f.call(
            "kernel_replace_draft_change_set",
            json!({
                "app_id": APP,
                "customer_id": CUSTOMER,
                "change_set_id": bg_draft_id,
                "replacement": {
                    "actor_id": "human",
                    "source_kind": "agent",
                    "source_ref": "bg-run-2",
                    "idempotency_key": "bg-corr",
                    "corrections": [{
                        "model_id": "item",
                        "record_id": RECORD,
                        "effective_start": "2026-01-01",
                        "values": {"score": {"type": "number", "value": "31"}}
                    }]
                }
            }),
        ),
        "authorization_denied",
    );
    let bg_replace = f.call(
        "kernel_replace_draft_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "change_set_id": bg_draft_id,
            "replacement": {
                "actor_id": "human",
                "source_kind": "agent",
                "source_ref": "bg-run-2",
                "idempotency_key": "bg-full",
                "writes": [{
                    "model_id": "item",
                    "record_key": {"type": "record_id", "value": RECORD},
                    "effective_start": "2026-01-01",
                    "values": {"score": {"type": "number", "value": "31"}}
                }]
            }
        }),
    );
    assert_ok(&bg_replace);
    assert_error(
        &f.call(
            "kernel_replace_draft_change_set",
            json!({
                "app_id": APP,
                "customer_id": CUSTOMER,
                "change_set_id": other_draft_id,
                "replacement": {
                    "actor_id": "human",
                    "source_kind": "agent",
                    "source_ref": "bg-run-2",
                    "idempotency_key": "bg-other",
                    "writes": [{
                        "model_id": "item",
                        "record_key": {"type": "record_id", "value": OTHER_RECORD},
                        "effective_start": "2026-01-01",
                        "values": {"score": {"type": "number", "value": "907"}}
                    }]
                }
            }),
        ),
        "authorization_denied",
    );
}

#[test]
fn human_revision_cannot_be_reattributed_to_an_agent_on_retry_or_redirected() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    let id = draft(&mut f);
    let human_rev = f.call(
        "kernel_replace_draft_change_set",
        json!({
            "app_id": APP,
            "customer_id": CUSTOMER,
            "change_set_id": id,
            "reason": "Correct score on instruction",
            "replacement": {
                "actor_id": "human",
                "source_kind": "human",
                "idempotency_key": "shared-key",
                "corrections": [{
                    "model_id": "item",
                    "record_id": RECORD,
                    "effective_start": "2026-01-01",
                    "values": {"score": {"type": "number", "value": "18"}}
                }]
            }
        }),
    );
    assert_ok(&human_rev);
    let revised_id = human_rev["data"]["id"].as_i64().unwrap();

    direct_revise(&mut f, id, "one");
    assert_error(
        &revise_correction(&mut f, id, "shared-key", "18"),
        "idempotency_conflict",
    );
    assert_error(
        &revise_correction(&mut f, id, "fresh-key", "18"),
        "draft_status_conflict",
    );
    assert_error(
        &revise_correction(&mut f, revised_id, "fresh-key", "19"),
        "authorization_denied",
    );

    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let intact: bool = f
        .client
        .query_one(
            "select orig.decision_agent_run_id is null
                and rep.status = 'draft'
                and rep.source_kind = 'human'
                and not exists (select 1 from agent_run)
             from change_set orig
             join change_set rep on rep.id = $2
             where orig.id = $1",
            &[&id, &revised_id],
        )
        .unwrap()
        .get(0);
    assert!(intact);
}

#[test]
fn directed_revision_rechecks_membership_after_waiting_for_the_record() {
    for role_change in [false, true] {
        let Some(mut f) = Fixture::without_policy() else {
            return;
        };
        let id = draft(&mut f);
        direct_revise(&mut f, id, "one");
        let mut admin =
            connect_postgres(&std::env::var("KERNEL_TEST_DATABASE_URL").unwrap()).unwrap();
        admin
            .batch_execute(&format!("set search_path to {}", f.schema))
            .unwrap();
        if role_change {
            admin
                .execute(
                    "insert into kernel_actor_membership
                     (principal_name,app_id,customer_id,actor_id,role,active,actor_kind,fence_generation,bound_at)
                     select principal_name,app_id,customer_id,actor_id,'other_role',true,'human',0,now()
                     from kernel_actor_membership where principal_name=$1::text::name and actor_id='human'",
                    &[&f.principal],
                )
                .unwrap();
        }
        let mut tx = admin.transaction().unwrap();
        tx.query_one(
            "select 1 from item_record where id=$1::text::uuid for update",
            &[&RECORD],
        )
        .unwrap();
        let pid: i32 = f
            .client
            .query_one("select pg_backend_pid()", &[])
            .unwrap()
            .get(0);
        let principal = f.principal.clone();
        f.client
            .batch_execute("set statement_timeout='10s'")
            .unwrap();
        std::thread::scope(|s| {
            let result = s.spawn(|| revise_correction(&mut f, id, "wait-rev", "18"));
            let start = std::time::Instant::now();
            while !tx
                .query_one("select pg_backend_pid()=any(pg_blocking_pids($1))", &[&pid])
                .unwrap()
                .get::<_, bool>(0)
            {
                assert!(start.elapsed() < std::time::Duration::from_secs(5));
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            let change = if role_change {
                "update kernel_actor_membership set actor_kind='agent'
                 where principal_name=$1::text::name and actor_id='human' and role='other_role'"
            } else {
                "update kernel_actor_membership set active=false
                 where principal_name=$1::text::name and actor_id='human'"
            };
            assert_eq!(tx.execute(change, &[&principal]).unwrap(), 1);
            tx.commit().unwrap();
            assert_error(&result.join().unwrap(), "authorization_denied");
        });
        let intact: bool = admin
            .query_one(
                "select status='draft' and replaced_by_change_set_id is null
                    and decision_agent_run_id is null
                    and not exists(select 1 from agent_run)
                 from change_set where id=$1",
                &[&id],
            )
            .unwrap()
            .get(0);
        assert!(intact);
    }
}
