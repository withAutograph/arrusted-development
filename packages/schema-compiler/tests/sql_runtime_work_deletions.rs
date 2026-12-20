#[path = "support/work_sessions.rs"]
mod support;
use serde_json::{json, Value};
use support::*;

fn deletion(operation: &str, revision: i64, request: &str) -> Value {
    json!({"operation":operation,"model_id":"item","record_id":RECORD,
           "expected_revision":revision,"request_id":request})
}

#[test]
fn pending_deletion_keeps_its_observed_version_and_undo_preserves_an_unrelated_edit() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    assert_ok(&f.work(json!({"operation":"stage","changes":[{
        "model_id":"item","record_id":OTHER_RECORD,"field_id":"score",
        "value":{"type":"number","value":"901"}
    }]})));
    let mut request = deletion("stage_delete", 2, "delete-with-note");
    request["note"] = json!(" Obsolete item ");
    let staged = f.work(request);
    assert_ok(&staged);
    assert_eq!(staged["data"]["revision"], 3);
    let before = f.work(json!({"operation":"get"}));
    assert_ok(&before);
    let deleted = before["data"]["deletions"].as_array().unwrap();
    assert_eq!(deleted.len(), 1);
    let pending = &deleted[0];
    assert_eq!(pending["model_id"], "item");
    assert_eq!(pending["record_id"], RECORD);
    assert_eq!(pending["as_of"], "2026-01-01");
    assert_eq!(pending["note"], "Obsolete item");
    assert_eq!(pending["author_kind"], "human");
    assert_eq!(
        pending["base_version"],
        "00000000-0000-0000-0000-000000000011"
    );
    assert_eq!(pending["current_version"], pending["base_version"]);
    assert_eq!(pending["stale"], false);

    assert_error(
        &f.work(json!({"operation":"stage","changes":[{
            "model_id":"item","record_id":RECORD,"field_id":"score",
            "value":{"type":"number","value":"42"}
        }]})),
        "revision_conflict",
    );
    assert_ok(&f.call(
        "kernel_apply_change_set",
        json!({"app_id":APP,"customer_id":CUSTOMER,"actor_id":"human",
        "source_kind":"fixture","mode":"mainline","writes":[{
            "model_id":"item","record_key":{"type":"record_id","value":RECORD},
            "effective_start":"2026-01-01","values":{"score":{"type":"number","value":"11"}}
        }]}),
    ));

    let changed = f.work(json!({"operation":"get"}));
    assert_ok(&changed);
    assert_eq!(changed["data"]["revision"], 3);
    let pending_after_write = &changed["data"]["deletions"][0];
    assert_eq!(pending_after_write["base_version"], pending["base_version"]);
    assert_eq!(pending_after_write["note"], pending["note"]);
    assert_eq!(pending_after_write["stale"], true);
    assert!(pending_after_write["current_version"]
        .as_str()
        .is_some_and(|version| uuid::Uuid::parse_str(version).is_ok()));
    assert_ne!(
        pending_after_write["current_version"],
        pending["base_version"]
    );
    assert_eq!(changed["data"]["overlay"], before["data"]["overlay"]);

    let undone = f.work(deletion("unstage_delete", 3, "undo-stale-delete"));
    assert_ok(&undone);
    assert_eq!(undone["data"]["revision"], 4);
    let after = f.work(json!({"operation":"get"}));
    assert_ok(&after);
    assert!(after["data"]
        .get("deletions")
        .is_none_or(|deletions| deletions == &json!([])));
    assert_eq!(after["data"]["overlay"], before["data"]["overlay"]);
    assert_eq!(after["data"]["overlay"][0]["record_id"], OTHER_RECORD);
    assert_eq!(after["data"]["overlay"][0]["value"]["value"], "901");
}

#[test]
fn private_deletion_preserves_live_data_and_cannot_be_saved_by_an_older_client() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    let before = f.query(json!({"kind":"list"}));
    assert_ok(&before);
    let request = deletion("stage_delete", 1, "delete");
    let staged = f.work(request.clone());
    assert_ok(&staged);
    assert_eq!(staged["data"]["revision"], 2);
    assert_eq!(f.work(request)["data"]["revision"], 2);
    assert_eq!(f.query(json!({"kind":"list"})), before);
    let changed_date = f.work(json!({"operation":"update","patch":{"as_of":"2026-02-01"}}));
    assert_eq!(changed_date["ok"], false, "{changed_date}");
    let duplicate = f.work(json!({"operation":"duplicate","session_id":uuid::Uuid::new_v4(),
        "source_session_id":f.session_id,"expected_revision":0,"request_id":"copy","title":"Scenario"}));
    assert_eq!(duplicate["ok"], false, "{duplicate}");
    let save = f.work(json!({"operation":"save","expected_revision":2,"request_id":"old-save"}));
    assert_eq!(save["ok"], false, "{save}");
    assert_error(
        &f.work(deletion("unstage_delete", 1, "stale")),
        "revision_conflict",
    );
    let undone = f.work(deletion("unstage_delete", 2, "undo"));
    assert_ok(&undone);
    assert_eq!(undone["data"]["revision"], 3);
    assert_eq!(f.work(deletion("unstage_delete", 2, "undo")), undone);
    let restaged = f.work(deletion("stage_delete", 3, "restage"));
    assert_ok(&restaged);
    let retry = f.work(deletion("unstage_delete", 2, "undo"));
    assert_ok(&retry);
    assert_eq!(retry["data"], json!({"revision":4,"removed":[]}));
    assert_eq!(f.work(deletion("stage_delete", 3, "restage")), restaged);
    assert_eq!(f.query(json!({"kind":"list"})), before);
}

#[test]
fn staging_a_delete_cannot_overwrite_a_pending_field_edit() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    assert_ok(&f.work(json!({"operation":"stage","changes":[{
        "model_id":"item","record_id":RECORD,"field_id":"score","value":{"type":"number","value":"42"}
    }]})));
    let refused = f.work(deletion("stage_delete", 2, "delete"));
    assert_eq!(refused["ok"], false, "{refused}");
    let state = f.work(json!({"operation":"get"}));
    assert_ok(&state);
    assert_eq!(state["data"]["overlay"][0]["value"]["value"], "42");
    assert_ok(&f.work(
        json!({"operation":"unstage","model_id":"item","record_id":RECORD,"field_id":"score"}),
    ));
    assert_ok(&f.work(deletion("stage_delete", 3, "after-undo")));
}

#[test]
fn editing_a_field_does_not_confer_permission_to_delete_the_record() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    assert_error(
        &f.work(deletion("stage_delete", 1, "delete")),
        "authorization_denied",
    );
    let state = f.work(json!({"operation":"get"}));
    assert_ok(&state);
    assert_eq!(state["data"]["revision"], 1);
    assert!(state["data"]
        .get("deletions")
        .is_none_or(|deletions| deletions == &json!([])));
    assert_ok(&f.work(json!({"operation":"stage","changes":[{
        "model_id":"item","record_id":RECORD,"field_id":"score","value":{"type":"number","value":"42"}
    }]})));
}

#[test]
fn a_draft_only_delete_grant_can_stage_but_cannot_delete_live_data() {
    check_delete_grant(true);
}

#[test]
fn a_delete_grant_cannot_stage_the_removal_of_hidden_values() {
    check_delete_grant(false);
}

fn delete_fixture(all_fields: bool) -> Option<Fixture> {
    let mut f = Fixture::new()?;
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let mut policy: Value = f
        .client
        .query_one("select policy from schema_authorization_policy_source", &[])
        .unwrap()
        .get(0);
    let grant = policy["grants"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|grant| grant["role"] == "drafter" && grant["draft_only"] == true)
        .expect("the work fixture declares a draft-only grant for item");
    grant["operations"]
        .as_array_mut()
        .unwrap()
        .push(json!("delete"));
    if all_fields {
        grant["read_fields"] = json!([
            "$id",
            "$version",
            "owner",
            "score",
            "secret",
            "rate",
            "parent",
            "custom_score"
        ]);
    }
    // Keep the isolated fixture's policy artifacts consistent when extending its grant.
    let hash: String = f
        .client
        .query_one(
            "select kernel_admin_sha256(kernel_canonical_json($1::jsonb))",
            &[&policy],
        )
        .unwrap()
        .get(0);
    f.client
        .execute(
            "update schema_authorization_policy_source set policy = $1, policy_hash = $2",
            &[&policy, &hash],
        )
        .unwrap();
    f.client
        .execute(
            "update schema_authorization_policy_expectation set policy_hash = $1",
            &[&hash],
        )
        .unwrap();
    f.client
        .execute(
            "update schema_authorization_policy_snapshot set policy = $1, policy_hash = $2",
            &[&policy, &hash],
        )
        .unwrap();
    assert_ok(&f.call(
        "kernel_bind_actor_membership",
        json!({
            "principal_name":f.principal,"app_id":APP,"customer_id":CUSTOMER,
            "actor_id":"draft-deleter","actor_kind":"human","role":"drafter"
        }),
    ));
    f.actor("draft-deleter");
    assert_ok(&f.create());
    Some(f)
}

#[test]
fn deletion_save_carries_only_discussion_about_the_saved_record_under_policy() {
    let Some(mut f) = delete_fixture(true) else {
        return;
    };
    for (revision, id, record) in [(1, "saved", RECORD), (2, "other", OTHER_RECORD)] {
        assert_ok(&f.work(
            json!({"operation":"thread_open","expected_revision":revision,
            "thread_id":id,"request_id":id,"anchor":{"model_id":"item","record_id":record}}),
        ));
    }
    assert_ok(&f.work(json!({"operation":"thread_open","expected_revision":3,
        "thread_id":"score","request_id":"score","anchor":{"model_id":"item","record_id":RECORD,"field_id":"score"}})));
    let mut staged = deletion("stage_delete", 4, "delete");
    staged["note"] = json!("Superseded row");
    assert_ok(&f.work(staged));
    let saved = f.work(json!({"operation":"save","include_deletions":true,
        "expected_revision":5,"request_id":"save"}));
    assert_ok(&saved);
    let read = f.call(
        "kernel_draft_threads",
        json!({"app_id":APP,"customer_id":CUSTOMER,
        "operation":"get","change_set_id":saved["data"]["change_set"]["id"]}),
    );
    assert_ok(&read);
    let threads = &read["data"]["threads"];
    assert_eq!(threads["saved"]["anchor"]["record_id"], RECORD, "{read}");
    assert_eq!(threads["score"]["anchor"]["field_id"], "score", "{read}");
    assert!(threads.get("other").is_none());
    assert_eq!(
        read["data"]["entry_notes"],
        json!({}),
        "no history note grant"
    );
}

fn check_delete_grant(all_fields: bool) {
    let Some(mut f) = delete_fixture(all_fields) else {
        return;
    };
    let before = f.query(json!({"kind":"list"}));
    assert_ok(&before);
    assert_error(
        &f.call(
            "kernel_apply_change_set",
            json!({"app_id":APP,"customer_id":CUSTOMER,"actor_id":"draft-deleter",
            "source_kind":"fixture","mode":"mainline","writes":[{
                "model_id":"item","record_key":{"type":"record_id","value":RECORD},
                "effective_start":"2026-01-01","tombstones_record":true
            }]}),
        ),
        "authorization_denied",
    );
    let staged = f.work(deletion("stage_delete", 1, "draft-only-delete"));
    if !all_fields {
        assert_error(&staged, "authorization_denied");
        assert_eq!(f.work(json!({"operation":"get"}))["data"]["revision"], 1);
        return;
    }
    assert_ok(&staged);
    let state = f.work(json!({"operation":"get"}));
    assert_ok(&state);
    assert_eq!(state["data"]["deletions"][0]["record_id"], RECORD);
    assert_eq!(f.query(json!({"kind":"list"})), before);

    // Narrow read access to the other item while this session is closed.
    assert_ok(&f.work(json!({"operation":"stage","changes":[{
        "model_id":"item","record_id":OTHER_RECORD,"field_id":"score",
        "value":{"type":"number","value":"901"}
    }]})));
    f.client
        .batch_execute(&format!(
            "reset session authorization;
      update item_version set owner='draft-deleter' where record_id='{OTHER_RECORD}';
      update kernel_actor_membership set role='editor' where actor_id='draft-deleter'"
        ))
        .unwrap();
    f.actor("draft-deleter");
    assert_error(&f.work(json!({"operation":"get"})), "authorization_denied");
    let header = f.work(json!({"operation":"get","overlay":false}));
    assert_ok(&header);
    assert_error(
        &f.work(
            json!({"operation":"save","include_deletions":true,"request_id":"denied",
            "expected_revision":header["data"]["revision"]}),
        ),
        "authorization_denied",
    );
    let discard = f.work(
        json!({"operation":"discard_deletions","request_id":"recover",
        "expected_revision":header["data"]["revision"]}),
    );
    assert_ok(&discard);
    assert_eq!(discard["data"], json!({"revision":4}));
    let recovered = f.work(json!({"operation":"get"}));
    assert_ok(&recovered);
    assert_eq!(recovered["data"]["overlay"][0]["record_id"], OTHER_RECORD);
    assert!(recovered["data"].get("deletions").is_none());
}
