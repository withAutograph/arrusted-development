#[path = "support/work_sessions.rs"]
mod support;
use serde_json::{json, Value};
use support::*;

fn stage_delete(f: &mut Fixture, revision: i64, request_id: &str) {
    assert_ok(&f.work(json!({"operation":"stage_delete","model_id":"item",
        "record_id":OTHER_RECORD,"note":"Superseded row","expected_revision":revision,"request_id":request_id})));
}

fn stage_score(f: &mut Fixture, score: &str) {
    assert_ok(&f.work(json!({"operation":"stage","changes":[{
        "model_id":"item","record_id":RECORD,"field_id":"score",
        "value":{"type":"number","value":score}
    }]})));
}

fn save_request(revision: i64) -> Value {
    json!({"operation":"save","expected_revision":revision,"request_id":"save",
        "include_deletions":true})
}

fn assert_cleared(f: &mut Fixture, revision: i64) {
    let state = f.work(json!({"operation":"get"}));
    assert_ok(&state);
    assert_eq!(state["data"]["revision"], revision);
    assert_eq!(state["data"]["overlay"], json!([]));
    assert!(state["data"]
        .get("deletions")
        .is_none_or(|deletions| deletions == &json!([])));
}

#[test]
fn save_can_create_a_draft_containing_only_a_deletion() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    let mainline = f.query(json!({"kind":"list"}));
    assert_ok(&mainline);
    stage_delete(&mut f, 1, "delete");

    let saved = f.work(save_request(2));
    assert_ok(&saved);
    assert_eq!(saved["data"]["revision"], 3);
    assert_eq!(saved["data"]["cleared"], true);
    assert_cleared(&mut f, 3);
    let read = f.call(
        "kernel_draft_threads",
        json!({"app_id":APP,"customer_id":CUSTOMER,
        "operation":"get","change_set_id":saved["data"]["change_set"]["id"]}),
    );
    assert_ok(&read);
    assert_eq!(
        read["data"]["entry_notes"][format!("item:{OTHER_RECORD}")],
        "Superseded row"
    );
    assert_eq!(f.query(json!({"kind":"list"})), mainline);
    let pending = f.query(json!({"kind":"list","include_pending_drafts":true}));
    assert_ok(&pending);
    let rows = pending["data"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["record_id"], RECORD);
    assert_eq!(rows[0]["values"]["score"]["value"], "10");
}

#[test]
fn save_combines_edits_and_deletions_in_one_draft_and_replay_preserves_new_work() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    let mainline = f.query(json!({"kind":"list"}));
    assert_ok(&mainline);
    stage_score(&mut f, "11");
    stage_delete(&mut f, 2, "delete");
    let reviewed = f.work(json!({"operation":"get"}));
    assert_ok(&reviewed);

    let request = save_request(3);
    let mut older_client = request.clone();
    older_client
        .as_object_mut()
        .unwrap()
        .remove("include_deletions");
    assert_error(&f.work(older_client), "revision_conflict");
    assert_eq!(f.work(json!({"operation":"get"})), reviewed);

    let saved = f.work(request.clone());
    assert_ok(&saved);
    assert_eq!(saved["data"]["revision"], 4);
    assert_eq!(saved["data"]["cleared"], true);
    assert_cleared(&mut f, 4);
    assert_eq!(f.work(request.clone()), saved);
    assert_eq!(f.query(json!({"kind":"list"})), mainline);

    stage_score(&mut f, "12");
    stage_delete(&mut f, 5, "delete-again");
    let fresh = f.work(json!({"operation":"get"}));
    assert_ok(&fresh);
    assert_eq!(fresh["data"]["revision"], 6);
    assert_eq!(fresh["data"]["overlay"][0]["value"]["value"], "12");
    assert_eq!(fresh["data"]["deletions"][0]["record_id"], OTHER_RECORD);
    let replay = f.work(request);
    assert_ok(&replay);
    assert_eq!(replay["data"]["revision"], 6);
    assert_eq!(replay["data"]["change_set"], saved["data"]["change_set"]);
    assert_eq!(f.work(json!({"operation":"get"})), fresh);

    // Approving the returned draft publishes both operations together.
    f.approve_saved(&saved);
    let approved = f.query(json!({"kind":"list"}));
    assert_ok(&approved);
    let rows = approved["data"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["record_id"], RECORD);
    assert_eq!(rows[0]["values"]["score"]["value"], "11");
}

#[test]
fn stale_deletion_rejects_the_whole_save_until_undone_and_restaged() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    stage_score(&mut f, "11");
    stage_delete(&mut f, 2, "delete");
    assert_ok(&f.call(
        "kernel_apply_change_set",
        json!({"app_id":APP,"customer_id":CUSTOMER,"actor_id":"human",
        "source_kind":"fixture","mode":"mainline","writes":[{
            "model_id":"item","record_key":{"type":"record_id","value":OTHER_RECORD},
            "effective_start":"2026-01-01","values":{"score":{"type":"number","value":"901"}}
        }]}),
    ));
    let reviewed = f.work(json!({"operation":"get"}));
    assert_ok(&reviewed);
    assert_eq!(reviewed["data"]["revision"], 3);
    assert_eq!(reviewed["data"]["deletions"][0]["stale"], true);
    let pending_before = f.query(json!({"kind":"list","include_pending_drafts":true}));
    assert_ok(&pending_before);
    let request = save_request(3);
    assert_error(&f.work(request.clone()), "stale_base");
    assert_error(&f.work(request), "stale_base");
    assert_eq!(f.work(json!({"operation":"get"})), reviewed);
    assert_eq!(
        f.query(json!({"kind":"list","include_pending_drafts":true})),
        pending_before
    );

    assert_ok(
        &f.work(json!({"operation":"unstage_delete","model_id":"item",
        "record_id":OTHER_RECORD,"expected_revision":3,"request_id":"undo"})),
    );
    stage_delete(&mut f, 4, "delete-after-review");
    let restaged = f.work(json!({"operation":"get"}));
    assert_ok(&restaged);
    assert_eq!(restaged["data"]["deletions"][0]["stale"], false);
    assert_eq!(restaged["data"]["overlay"], reviewed["data"]["overlay"]);
    let saved = f.work(save_request(5));
    assert_ok(&saved);
    assert_cleared(&mut f, 6);
}
