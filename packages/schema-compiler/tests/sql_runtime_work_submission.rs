#[path = "support/work_sessions.rs"]
mod support;
use serde_json::{json, Value};
use support::*;

fn connect(f: &mut Fixture, scope: &str) {
    f.actor("human");
    f.client.execute("select set_config('kernel.actor_kind','agent',false),set_config('kernel.turn_id',$1,false),set_config('kernel.agent_grant_scope',$2,false),set_config('kernel.agent_submit_draft','true',false)",&[&uuid::Uuid::new_v4().to_string(),&scope]).unwrap();
}
fn stage(f: &mut Fixture, value: &str) {
    assert_ok(&f.work(json!({"operation":"stage","changes":[{"model_id":"item","record_id":RECORD,"field_id":"score","value":{"type":"number","value":value}}]})));
}
fn submit(revision: i64) -> Value {
    json!({"operation":"submit_draft","request_id":"stable-request","expected_revision":revision})
}

fn diff(f: &mut Fixture, change_set_id: i64, include_decision: bool) -> Value {
    let response = f.call(
        "kernel_change_set_diff",
        json!({"app_id":APP,"customer_id":CUSTOMER,"change_set_id":change_set_id,"include_decision":include_decision,"include_agent_involvement":true}),
    );
    assert_ok(&response);
    serde_json::from_value::<kernel::ChangeSetDiff>(response["data"].clone())
        .expect("strict diff shape");
    response["data"].clone()
}

#[test]
fn reconnect_replays_only_the_original_submission_and_leaves_new_edits_alone() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    connect(&mut f, "first");
    stage(&mut f, "15");
    f.client
        .batch_execute("reset kernel.agent_submit_draft")
        .unwrap();
    let mut untrusted = submit(2);
    untrusted["canSubmitDraft"] = json!(true);
    assert_error(&f.work(untrusted), "authorization_denied");
    connect(&mut f, "first");
    let submitted = f.work(submit(2));
    assert_ok(&submitted);
    assert!(submitted["data"]["change_set_id"].is_number());
    assert_eq!(submitted["data"]["submitted_revision"], 3);
    f.client
        .batch_execute("reset kernel.agent_submit_draft")
        .unwrap();
    assert_error(&f.work(submit(2)), "authorization_denied");
    assert_error(&outcome(&mut f), "authorization_denied");
    connect(&mut f, "first");
    stage(&mut f, "20");
    let again = f.work(submit(2));
    assert_ok(&again);
    assert_eq!(
        again["data"]["change_set_id"],
        submitted["data"]["change_set_id"]
    );
    assert_eq!(again["data"]["submitted_revision"], 3);
    assert_eq!(again["data"]["revision"], 4);
    assert_eq!(
        f.work(json!({"operation":"get"}))["data"]["overlay"][0]["value"]["value"],
        "20"
    );
    connect(&mut f, "second");
    assert_error(&f.work(submit(2)), "authorization_denied");
    let mut other = submit(4);
    other["request_id"] = json!("other");
    assert_error(&f.work(other), "authorization_denied");
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let count: i64 = f
        .client
        .query_one("select count(*) from change_set where status='draft'", &[])
        .unwrap()
        .get(0);
    assert_eq!(count, 1);
}

#[test]
fn human_work_including_overwritten_values_requires_human_save() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    stage(&mut f, "12");
    assert_error(&f.work(submit(2)), "authorization_denied");
    connect(&mut f, "first");
    assert_error(&f.work(submit(2)), "authorization_denied");
    stage(&mut f, "15");
    assert_error(&f.work(submit(3)), "authorization_denied");
    let read = f.work(json!({"operation":"get"}));
    assert_eq!(read["data"]["revision"], 3);
    assert_eq!(
        read["data"]["overlay"][0]["replaced"]["value"]["value"],
        "12"
    );
}

#[test]
fn submission_rechecks_policy_even_on_replay() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    connect(&mut f, "first");
    stage(&mut f, "15");
    let role = |f: &mut Fixture, role: &str| {
        f.client
            .batch_execute("reset session authorization")
            .unwrap();
        f.client.execute("update kernel_actor_membership set role=$1 where principal_name=$2::text::name and actor_id='human'", &[&role,&f.principal]).unwrap();
        connect(f, "first");
    };
    role(&mut f, "reader");
    assert_error(&f.work(submit(2)), "authorization_denied");
    role(&mut f, "drafter");
    let saved = f.work(submit(2));
    assert_ok(&saved);
    let id = saved["data"]["change_set_id"].as_i64().unwrap();
    let hidden = diff(&mut f, id, false);
    assert_eq!(hidden["records"].as_array().unwrap().len(), 1);
    assert!(hidden.get("agent_involvement").is_none(), "{hidden}");
    role(&mut f, "reader");
    assert_error(&f.work(submit(2)), "authorization_denied");
    assert_error(&outcome(&mut f), "authorization_denied");
    role(&mut f, "drafter");
    assert_ok(&outcome(&mut f));
    assert_eq!(f.work(submit(2)), saved);
}

#[test]
fn linked_work_is_one_draft_without_copying_the_private_conversation() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    assert_ok(&f.work(json!({"operation":"thread_open","thread_id":"t","anchor":{},"expected_revision":1,"request_id":"open"})));
    connect(&mut f, "first");
    let new = uuid::Uuid::new_v4().to_string();
    assert_ok(&f.work(
        json!({"operation":"stage_create","model_id":"item","record_id":new,
        "values":{"owner":{"type":"text","value":"human"},"score":{"type":"number","value":"7"}},"request_id":"new","expected_revision":2}),
    ));
    assert_ok(&f.work(json!({"operation":"stage","note":"Link new item","changes":[{"model_id":"item","record_id":RECORD,
        "field_id":"parent","value":{"type":"relation","value":{"type":"record_id","value":new}}}]})));
    connect(&mut f, "second");
    assert_ok(&f.work(json!({"operation":"stage_delete","model_id":"item","record_id":OTHER_RECORD,"expected_revision":4,"request_id":"del"})));
    assert_error(&f.work(submit(5)), "authorization_denied");
    connect(&mut f, "first");
    assert_error(&f.work(submit(5)), "authorization_denied");
    connect(&mut f, "second");
    assert_ok(&f.work(json!({"operation":"unstage_delete","model_id":"item","record_id":OTHER_RECORD,"expected_revision":5,"request_id":"undo"})));
    connect(&mut f, "first");
    assert_ok(&f.work(json!({"operation":"stage_delete","model_id":"item","record_id":OTHER_RECORD,"expected_revision":6,"request_id":"del2"})));
    let saved = f.work(submit(7));
    assert_ok(&saved);
    let id = saved["data"]["change_set_id"].as_i64().unwrap();
    assert_error(
        &f.call(
            "kernel_approve_draft_change_set",
            json!({"app_id":APP,"customer_id":CUSTOMER,"change_set_id":id}),
        ),
        "authorization_denied",
    );
    f.client.batch_execute("reset session authorization; reset kernel.actor_kind; reset kernel.turn_id; reset kernel.agent_grant_scope").unwrap();
    let result:Value=f.client.query_one("select jsonb_build_array(status,actor_id,threads,entry_notes,(select count(*) from item_version where change_set_id=$1)) from change_set where id=$1",&[&id]).unwrap().get(0);
    assert_eq!(
        result,
        json!(["draft", "human", {}, {format!("item:{RECORD}:parent"):"Link new item"}, 3])
    );
    f.actor("human");
    assert_ok(&f.call(
        "kernel_approve_draft_change_set",
        json!({"app_id":APP,"customer_id":CUSTOMER,"change_set_id":id}),
    ));
    assert_submission_run(&mut f, id);
}

fn assert_submission_run(f: &mut Fixture, id: i64) {
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let row: Value = f.client.query_one(
        "select jsonb_build_array(c.source_kind, c.actor_id, r.actor_id, r.agent_identity_id,
             r.execution_profile_id, r.status, r.tool_calls->0->>'operation', r.schema_revision_id=c.schema_revision_id)
         from change_set c join agent_run r on (c.app_id,c.customer_id,c.source_ref)=(r.app_id,r.customer_id,r.run_id)
         where c.id=$1", &[&id]).unwrap().get(0);
    assert_eq!(
        row,
        json!([
            "agent",
            "human",
            "human",
            "first",
            "connected_work_session",
            "completed",
            "submit_draft",
            true
        ])
    );
}

fn outcome(f: &mut Fixture) -> Value {
    f.work(json!({"operation":"submission_outcome","request_id":"stable-request"}))
}

#[test]
fn outcome_follows_the_reviewed_replacement_without_reissuing_the_original_write() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    connect(&mut f, "first");
    assert_error(&outcome(&mut f), "authorization_denied");
    stage(&mut f, "15");
    let saved = f.work(submit(2));
    assert_ok(&saved);
    let id = saved["data"]["change_set_id"].as_i64().unwrap();
    let listed = f.call("kernel_draft_threads", json!({"app_id":APP,"customer_id":CUSTOMER,"operation":"by_session","session_id":f.session_id}));
    assert_ok(&listed);
    assert_eq!(listed["data"][0]["id"], id);
    let pending = outcome(&mut f);
    assert_ok(&pending);
    assert_eq!(
        pending["data"],
        json!({"change_set_id":id,"current_change_set_id":id,"submitted_revision":3,"status":"draft","decision_outcome":null,"decided_at":null})
    );
    connect(&mut f, "second");
    assert_error(&outcome(&mut f), "authorization_denied");
    f.client
        .batch_execute(
            "reset kernel.actor_kind;reset kernel.turn_id; reset kernel.agent_grant_scope",
        )
        .unwrap();
    let replacement=f.call("kernel_replace_draft_change_set",json!({"app_id":APP,"customer_id":CUSTOMER,"change_set_id":id,"reason":"correct score","replacement":{
        "actor_id":"human","source_kind":"human","idempotency_key":"revised","writes":[{"model_id":"item","record_key":{"type":"record_id","value":RECORD},"effective_start":"2026-01-01","values":{"score":{"type":"number","value":"17"}}}]}}));
    assert_ok(&replacement);
    let revised = replacement["data"]["id"].as_i64().unwrap();
    assert_ok(&f.call(
        "kernel_approve_draft_change_set",
        json!({"app_id":APP,"customer_id":CUSTOMER,"change_set_id":revised}),
    ));
    connect(&mut f, "first");
    let approved = outcome(&mut f);
    assert_ok(&approved);
    assert_eq!(approved["data"]["current_change_set_id"], revised);
    assert_eq!(approved["data"]["change_set_id"], id);
    assert_eq!(approved["data"]["decision_outcome"], "approved");
    assert!(approved["data"]["decided_at"].is_string());
    assert_submission_run(&mut f, id);
    connect(&mut f, "first");
    assert_eq!(f.work(submit(2)), saved);
}

#[test]
fn a_discard_is_a_decision_and_never_an_invitation_to_resubmit() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    connect(&mut f, "first");
    stage(&mut f, "15");
    let saved = f.work(submit(2));
    assert_ok(&saved);
    f.client
        .batch_execute(
            "reset kernel.actor_kind;reset kernel.turn_id; reset kernel.agent_grant_scope",
        )
        .unwrap();
    assert_ok(&f.call("kernel_discard_draft_change_set",json!({"app_id":APP,"customer_id":CUSTOMER,"change_set_id":saved["data"]["change_set_id"],"reason":"private reason"})));
    connect(&mut f, "first");
    let discarded = outcome(&mut f);
    assert_ok(&discarded);
    assert_eq!(discarded["data"]["decision_outcome"], "discarded");
    assert!(!discarded.to_string().contains("private reason"));
    assert_eq!(f.work(submit(2)), saved);
}

#[test]
fn submission_requires_a_bound_connection_and_cannot_confirm_stale_work() {
    for deleted in [false, true] {
        let Some(mut f) = Fixture::without_policy() else {
            return;
        };
        assert_ok(&f.create());
        connect(&mut f, "first");
        stage(&mut f, "15");
        assert_error(&f.work(submit(1)), "revision_conflict");
        connect(&mut f, "");
        assert_error(&f.work(submit(2)), "authorization_denied");
        f.client
            .batch_execute("reset kernel.actor_kind; reset kernel.turn_id")
            .unwrap();
        let canonical = if deleted {
            f.call("kernel_apply_change_set",json!({"app_id":APP,"customer_id":CUSTOMER,"actor_id":"human","source_kind":"fixture","mode":"mainline","writes":[{"model_id":"item","record_key":{"type":"record_id","value":RECORD},"effective_start":"2026-01-01","tombstones_record":true}]}))
        } else {
            f.call("kernel_apply_change_set",json!({"app_id":APP,"customer_id":CUSTOMER,"actor_id":"human","source_kind":"fixture","mode":"mainline","writes":[{"model_id":"item","record_key":{"type":"record_id","value":RECORD},"effective_start":"2026-01-01","values":{"score":{"type":"number","value":"11"}}}]}))
        };
        assert_ok(&canonical);
        connect(&mut f, "first");
        assert_error(&f.work(submit(2)), "stale_base");
        let mut confirmation = submit(2);
        confirmation["confirmed_stale"] = json!([]);
        assert_error(&f.work(confirmation), "contract_validation_failed");
        let session = f.work(json!({"operation":"get"}));
        assert_eq!(session["data"]["revision"], 2);
        assert_eq!(session["data"]["overlay"][0]["value"]["value"], "15");
    }
}

#[test]
fn a_visible_original_does_not_disclose_a_hidden_replacement() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    connect(&mut f, "first");
    stage(&mut f, "15");
    let saved = f.work(submit(2));
    assert_ok(&saved);
    let id = saved["data"]["change_set_id"].as_i64().unwrap();
    f.client
        .batch_execute(
            "reset kernel.actor_kind; reset kernel.turn_id; reset kernel.agent_grant_scope",
        )
        .unwrap();
    let revised=f.call("kernel_replace_draft_change_set",json!({"app_id":APP,"customer_id":CUSTOMER,"change_set_id":id,"reason":"correct field","replacement":{
        "actor_id":"human","source_kind":"human","idempotency_key":"different-field","writes":[{"model_id":"item","record_key":{"type":"record_id","value":RECORD},"effective_start":"2026-01-01","values":{"rate":{"type":"money_rate","value":{"amount":"200","currency":"USD","period":"annual"}}}}]}}));
    assert_ok(&revised);
    connect(&mut f, "first");
    assert_ok(&outcome(&mut f));
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client.execute("update kernel_actor_membership set role='drafter' where principal_name=$1::text::name and actor_id='human'", &[&f.principal]).unwrap();
    connect(&mut f, "first");
    assert_ok(&f.work(submit(2)));
    assert_error(&outcome(&mut f), "authorization_denied");
}

#[test]
fn instructed_submission_preserves_each_contributor_and_binds_the_receipt_to_scope() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    let new = stage_mixed_contributions(&mut f);
    let mut directed = submit(4);
    directed["whole_session"] = json!(true);
    assert_error(&f.work(directed.clone()), "authorization_denied");
    f.client
        .batch_execute("set kernel.agent_submit_whole_session='true'")
        .unwrap();
    assert_error(&f.work(submit(4)), "authorization_denied");
    let mut stale = directed.clone();
    stale["expected_revision"] = json!(3);
    assert_error(&f.work(stale), "revision_conflict");
    let saved = f.work(directed.clone());
    assert_ok(&saved);
    let id = saved["data"]["change_set_id"].as_i64().unwrap();
    let legacy = f.call(
        "kernel_change_set_diff",
        json!({"app_id":APP,"customer_id":CUSTOMER,"change_set_id":id}),
    );
    assert_ok(&legacy);
    assert!(legacy["data"].get("agent_involvement").is_none());
    let pending = diff(&mut f, id, false);
    assert_eq!(pending["agent_involvement"], "submitted", "{pending}");
    assert!(pending.get("decision").is_none());
    assert_error(&f.work(submit(4)), "idempotency_conflict");
    stage(&mut f, "20");
    let retry = f.work(directed);
    assert_ok(&retry);
    assert_eq!(retry["data"]["change_set_id"], id);
    assert_eq!(retry["data"]["revision"], 6);
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let entries: Value = f
        .client
        .query_one(
            "select r.source_artifacts from change_set c join agent_run r
         on (c.app_id,c.customer_id,c.source_ref)=(r.app_id,r.customer_id,r.run_id)
         where c.id=$1 and r.agent_identity_id='second' and r.actor_id='human'",
            &[&id],
        )
        .unwrap()
        .get(0);
    assert_contributions(entries, &new);
    f.client
        .batch_execute("reset kernel.actor_kind; reset kernel.turn_id; reset kernel.agent_grant_scope; reset kernel.agent_submit_draft; reset kernel.agent_submit_whole_session")
        .unwrap();
    f.actor("other");
    assert_ok(&f.call(
        "kernel_approve_draft_change_set",
        json!({"app_id":APP,"customer_id":CUSTOMER,"change_set_id":id}),
    ));
    let approved = diff(&mut f, id, true);
    assert_eq!(approved["agent_involvement"], "submitted", "{approved}");
    assert_eq!(approved["decision"]["outcome"], "approved");
    assert_eq!(approved["decision"]["actor_id"], "other");
    assert!(approved["decision"].get("agent_run_id").is_none());
}

fn stage_mixed_contributions(f: &mut Fixture) -> String {
    stage(f, "12");
    connect(f, "first");
    let new = uuid::Uuid::new_v4().to_string();
    assert_ok(&f.work(json!({"operation":"stage_create","model_id":"item","record_id":new,
        "values":{"owner":{"type":"text","value":"human"},"score":{"type":"number","value":"7"}},"request_id":"new","expected_revision":2})));
    connect(f, "second");
    assert_ok(&f.work(json!({"operation":"stage_delete","model_id":"item","record_id":OTHER_RECORD,"expected_revision":3,"request_id":"del"})));
    new
}

fn assert_contributions(entries: Value, new: &str) {
    let list = entries.as_array().unwrap();
    assert!(list.iter().any(|e| e["record_id"] == RECORD
        && e["author_kind"] == "human"
        && e["actor_id"] == "human"
        && e["agent_identity_id"].is_null()));
    assert!(list.iter().any(|e| e["operation"] == "create"
        && e["record_id"] == new
        && e["agent_identity_id"] == "first"));
    assert!(list
        .iter()
        .any(|e| e["operation"] == "delete" && e["agent_identity_id"] == "second"));
    assert!(list
        .iter()
        .all(|e| e.get("value").is_none() && e.get("author_principal").is_none()));
}

#[test]
fn human_save_retains_agent_work_after_retry_and_approval() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    let new = stage_mixed_contributions(&mut f);
    f.client.batch_execute("reset kernel.actor_kind; reset kernel.turn_id; reset kernel.agent_grant_scope; reset kernel.agent_submit_draft").unwrap();
    let save = json!({"operation":"save","request_id":"review","expected_revision":4,
        "include_creations":true,"include_deletions":true,"expected_change_count":5});
    let saved = f.work(save.clone());
    assert_ok(&saved);
    let id = saved["data"]["change_set"]["id"].as_i64().unwrap();
    assert!(saved["data"]["change_set"]
        .get("saved_contributions")
        .is_none());
    assert_eq!(f.work(save)["data"]["change_set"]["id"], id);
    let pending = diff(&mut f, id, false);
    assert_eq!(pending["agent_involvement"], "contributed", "{pending}");
    assert!(pending.get("decision").is_none());
    assert_ok(&f.call(
        "kernel_approve_draft_change_set",
        json!({"app_id":APP,"customer_id":CUSTOMER,"change_set_id":id}),
    ));
    let approved = diff(&mut f, id, true);
    assert_eq!(approved["agent_involvement"], "contributed", "{approved}");
    assert_eq!(approved["decision"]["outcome"], "approved");
    assert_eq!(approved["decision"]["actor_id"], "human");
    assert!(approved["decision"].get("agent_run_id").is_none());
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let entries: Value = f
        .client
        .query_one(
            "select saved_contributions from change_set where id=$1
         and actor_id='human' and source_kind='work_session' and decision_outcome='approved'
         and decision_agent_run_id is null and not exists (select from agent_run)",
            &[&id],
        )
        .unwrap()
        .get(0);
    assert_contributions(entries, &new);
}

#[test]
fn direct_agent_publication_has_no_proposal_involvement() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    let run_id = "direct-run";
    assert_ok(&f.call(
        "kernel_record_agent_run",
        json!({"app_id":APP,"customer_id":CUSTOMER,"run_id":run_id,"actor_id":"human",
            "agent_identity_id":"fixture","execution_profile_id":"fixture","status":"completed"}),
    ));
    let applied = f.call(
        "kernel_apply_change_set",
        json!({"app_id":APP,"customer_id":CUSTOMER,"mode":"mainline","actor_id":"human",
            "source_kind":"agent","source_ref":run_id,"idempotency_key":"direct-agent",
            "writes":[{"model_id":"item","record_key":{"type":"record_id","value":RECORD},
                "effective_start":"2026-01-01","values":{"score":{"type":"number","value":"12"}}}]}),
    );
    assert_ok(&applied);
    let published = diff(&mut f, applied["data"]["id"].as_i64().unwrap(), true);
    assert!(published.get("agent_involvement").is_none(), "{published}");
    assert!(published.get("decision").is_none(), "{published}");
}

#[test]
fn human_replacement_retains_agent_credit_for_unchanged_work_through_approval() {
    assert_agent_credit_after_human_replacement("12", "22", Some(json!("contributed")));
}

#[test]
fn human_replacement_removes_agent_credit_when_its_only_edit_is_corrected() {
    assert_agent_credit_after_human_replacement("13", "21", None);
}

fn assert_agent_credit_after_human_replacement(
    agent_record_score: &str,
    human_record_score: &str,
    expected_involvement: Option<Value>,
) {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    connect(&mut f, "first");
    stage(&mut f, "12");
    f.client
        .batch_execute(concat!(
            "reset kernel.actor_kind; reset kernel.turn_id; ",
            "reset kernel.agent_grant_scope; reset kernel.agent_submit_draft"
        ))
        .unwrap();
    assert_ok(&f.work(json!({
        "operation": "stage",
        "changes": [{
            "model_id": "item",
            "record_id": OTHER_RECORD,
            "field_id": "score",
            "value": {"type": "number", "value": "21"}
        }]
    })));
    let saved = f.work(json!({
        "operation": "save",
        "request_id": "review",
        "expected_revision": 3,
        "expected_change_count": 2
    }));
    assert_ok(&saved);
    let original = saved["data"]["change_set"]["id"].as_i64().unwrap();
    let saved_diff = diff(&mut f, original, false);
    assert_eq!(
        saved_diff["agent_involvement"], "contributed",
        "{saved_diff}"
    );

    let replacement = f.call(
        "kernel_replace_draft_change_set",
        human_score_revision(original, "revised", agent_record_score, human_record_score),
    );
    assert_ok(&replacement);
    let successor = replacement["data"]["id"].as_i64().unwrap();
    assert_ne!(original, successor);
    let pending = diff(&mut f, successor, false);
    assert_eq!(
        pending.get("agent_involvement"),
        expected_involvement.as_ref(),
        "{pending}"
    );

    assert_ok(&f.call(
        "kernel_approve_draft_change_set",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": successor}),
    ));
    let approved = diff(&mut f, successor, true);
    assert_eq!(approved["decision"]["outcome"], "approved", "{approved}");
    assert_eq!(
        approved.get("agent_involvement"),
        expected_involvement.as_ref(),
        "{approved}"
    );
}

#[test]
fn human_revision_retains_connected_agent_credit_across_replacements_and_retry() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    let submitted = submit_agent_score_for_human_revision(&mut f);
    let original = submitted["data"]["change_set_id"].as_i64().unwrap();
    let first_request = human_score_revision(original, "revise-first", "15", "901");
    let first = f.call("kernel_replace_draft_change_set", first_request.clone());
    assert_ok(&first);
    let first_id = first["data"]["id"].as_i64().unwrap();
    assert_ne!(first_id, original);
    let first_diff = diff(&mut f, first_id, false);
    assert_eq!(
        first_diff["agent_involvement"], "contributed",
        "{first_diff}"
    );

    let second_request = human_score_revision(first_id, "revise-second", "15", "902");
    let second = f.call("kernel_replace_draft_change_set", second_request.clone());
    assert_ok(&second);
    let second_id = second["data"]["id"].as_i64().unwrap();
    assert_ne!(second_id, first_id);
    assert_ne!(second_id, original);
    assert_eq!(
        f.call("kernel_replace_draft_change_set", first_request),
        first
    );
    assert_eq!(
        f.call("kernel_replace_draft_change_set", second_request),
        second
    );
    let pending = diff(&mut f, second_id, false);
    assert_eq!(pending["agent_involvement"], "contributed", "{pending}");

    assert_ok(&f.call(
        "kernel_approve_draft_change_set",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": second_id}),
    ));
    let approved = diff(&mut f, second_id, true);
    assert_eq!(approved["decision"]["outcome"], "approved", "{approved}");
    assert_eq!(approved["agent_involvement"], "contributed", "{approved}");
    let replaced = diff(&mut f, original, true);
    assert_eq!(replaced["decision"]["outcome"], "replaced", "{replaced}");
    assert_eq!(replaced["agent_involvement"], "submitted", "{replaced}");

    connect(&mut f, "first");
    assert_eq!(f.work(submit(2)), submitted);
    let receipt = outcome(&mut f);
    assert_ok(&receipt);
    assert_eq!(receipt["data"]["change_set_id"], original);
    assert_eq!(receipt["data"]["current_change_set_id"], second_id);
    assert_eq!(receipt["data"]["decision_outcome"], "approved");
}

#[test]
fn human_revision_drops_connected_agent_credit_when_the_agent_score_changes() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    let submitted = submit_agent_score_for_human_revision(&mut f);
    let original = submitted["data"]["change_set_id"].as_i64().unwrap();
    let replaced = f.call(
        "kernel_replace_draft_change_set",
        human_score_revision(original, "revise-score", "17", "901"),
    );
    assert_ok(&replaced);
    let successor = replaced["data"]["id"].as_i64().unwrap();
    assert_ne!(successor, original);
    let pending = diff(&mut f, successor, false);
    assert!(pending.get("agent_involvement").is_none(), "{pending}");

    assert_ok(&f.call(
        "kernel_approve_draft_change_set",
        json!({"app_id": APP, "customer_id": CUSTOMER, "change_set_id": successor}),
    ));
    let approved = diff(&mut f, successor, true);
    assert_eq!(approved["decision"]["outcome"], "approved", "{approved}");
    assert!(approved.get("agent_involvement").is_none(), "{approved}");
}

fn submit_agent_score_for_human_revision(f: &mut Fixture) -> Value {
    assert_ok(&f.create());
    connect(f, "first");
    stage(f, "15");
    let submitted = f.work(submit(2));
    assert_ok(&submitted);
    f.client
        .batch_execute(concat!(
            "reset kernel.actor_kind; reset kernel.turn_id; ",
            "reset kernel.agent_grant_scope; reset kernel.agent_submit_draft"
        ))
        .unwrap();
    let original = submitted["data"]["change_set_id"].as_i64().unwrap();
    let original_diff = diff(f, original, false);
    assert_eq!(
        original_diff["agent_involvement"], "submitted",
        "{original_diff}"
    );
    submitted
}

fn human_score_revision(
    change_set_id: i64,
    idempotency_key: &str,
    agent_record_score: &str,
    other_record_score: &str,
) -> Value {
    let write = |record_id, score| {
        json!({
            "model_id": "item",
            "record_key": {"type": "record_id", "value": record_id},
            "effective_start": "2026-01-01",
            "values": {"score": {"type": "number", "value": score}}
        })
    };
    json!({
        "app_id": APP,
        "customer_id": CUSTOMER,
        "change_set_id": change_set_id,
        "reason": "Revise proposal scores",
        "replacement": {
            "actor_id": "human",
            "source_kind": "human",
            "idempotency_key": idempotency_key,
            "writes": [write(RECORD, agent_record_score), write(OTHER_RECORD, other_record_score)]
        }
    })
}

#[test]
fn revised_mixed_submission_keeps_the_creation_and_deletion_but_not_corrected_fields() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    let new = stage_mixed_contributions(&mut f);
    f.client
        .batch_execute("set kernel.agent_submit_whole_session='true'")
        .unwrap();
    let mut directed = submit(4);
    directed["whole_session"] = json!(true);
    let saved = f.work(directed);
    assert_ok(&saved);
    f.client.batch_execute("reset kernel.actor_kind; reset kernel.turn_id; reset kernel.agent_grant_scope; reset kernel.agent_submit_draft; reset kernel.agent_submit_whole_session").unwrap();
    let id = saved["data"]["change_set_id"].as_i64().unwrap();
    let mut revision = human_score_revision(id, "mixed-corrected", "12", "20");
    let writes = revision["replacement"]["writes"].as_array_mut().unwrap();
    writes[1].as_object_mut().unwrap().remove("values");
    writes[1]["tombstones_record"] = json!(true);
    writes.push(
        json!({"model_id":"item","new_record_id":new,"effective_start":"2026-01-01",
        "values":{"owner":{"type":"text","value":"human"},"score":{"type":"number","value":"8"}}}),
    );
    let revised = f.call("kernel_replace_draft_change_set", revision);
    assert_ok(&revised);
    let successor = revised["data"]["id"].as_i64().unwrap();
    assert_eq!(
        diff(&mut f, successor, false)["agent_involvement"],
        "contributed"
    );
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let entries: Value = f
        .client
        .query_one(
            "select saved_contributions from change_set where id=$1",
            &[&successor],
        )
        .unwrap()
        .get(0);
    let list = entries.as_array().unwrap();
    assert!(list
        .iter()
        .any(|e| e["operation"] == "create" && e["agent_identity_id"] == "first"));
    assert!(list
        .iter()
        .any(|e| e["operation"] == "delete" && e["agent_identity_id"] == "second"));
    assert!(!list.iter().any(|e| e["field_id"] == "score"));
}

#[test]
fn a_different_effective_date_does_not_inherit_agent_credit() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    let submitted = submit_agent_score_for_human_revision(&mut f);
    let original = submitted["data"]["change_set_id"].as_i64().unwrap();
    let mut request = human_score_revision(original, "moved", "15", "21");
    request["replacement"]["writes"][0]["effective_start"] = json!("2026-02-01");
    let revised = f.call("kernel_replace_draft_change_set", request);
    assert_ok(&revised);
    let id = revised["data"]["id"].as_i64().unwrap();
    assert!(diff(&mut f, id, false).get("agent_involvement").is_none());
}

#[test]
fn a_revision_distinguishes_kept_clears_and_ordered_links_from_omissions_and_reordering() {
    let Some(mut f) = Fixture::with_peers() else {
        return;
    };
    assert_ok(&f.create());
    connect(&mut f, "first");
    let mut peers = json!({"type":"relation_list","value":[{"type":"record_id","value":RECORD},{"type":"record_id","value":OTHER_RECORD}]});
    assert_ok(&f.work(json!({"operation":"stage","changes":[
        {"model_id":"item","record_id":RECORD,"field_id":"score","value":null},
        {"model_id":"item","record_id":RECORD,"field_id":"peers","value":peers}
    ]})));
    let saved = f.work(submit(2));
    assert_ok(&saved);
    f.client.batch_execute("reset kernel.actor_kind;reset kernel.turn_id;reset kernel.agent_grant_scope;reset kernel.agent_submit_draft").unwrap();
    let mut id = saved["data"]["change_set_id"].as_i64().unwrap();
    for (key, clear, reorder, credited) in [
        ("both", true, false, true),
        ("only-clear", true, true, true),
        ("omit", false, true, false),
    ] {
        if reorder {
            peers["value"].as_array_mut().unwrap().reverse();
        }
        let mut request = human_score_revision(id, key, "15", "901");
        let write = &mut request["replacement"]["writes"][0];
        write["values"] = json!({"peers":peers});
        if clear {
            write["clear_fields"] = json!(["score"]);
        }
        let replacement = f.call("kernel_replace_draft_change_set", request);
        assert_ok(&replacement);
        id = replacement["data"]["id"].as_i64().unwrap();
        let result = diff(&mut f, id, false);
        assert_eq!(
            result["agent_involvement"] == "contributed",
            credited,
            "{key}: {result}"
        );
    }
}
