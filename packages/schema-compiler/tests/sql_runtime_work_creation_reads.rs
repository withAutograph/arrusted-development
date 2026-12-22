#[path = "support/work_sessions.rs"]
mod support;
use serde_json::{json, Value};
use support::*;

const NEW: &str = "00000000-0000-0000-0000-0000000000a1";
const HIDDEN: &str = "00000000-0000-0000-0000-0000000000a2";

fn seed_creation(f: &mut Fixture, record: &str, fields: Value) {
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client
        .execute(
            "insert into work_session_creation (app_id,customer_id,session_id,model_id,record_id,
            as_of,source,actor_id,author_principal,author_kind,created_at)
         select app_id,customer_id,id,'item',$4::text::uuid,as_of,'user',owner_id,$5,'human',now()
         from work_session where app_id=$1 and customer_id=$2 and id=$3::text::uuid",
            &[&APP, &CUSTOMER, &f.session_id, &record, &f.principal],
        )
        .unwrap();
    f.client
        .execute(
            "insert into work_session_record (app_id,customer_id,session_id,model_id,record_id,
            field_id,value,baseline,base_version,source,actor_id,author_principal,author_kind,
            created_at,updated_at)
         select app_id,customer_id,session_id,model_id,record_id,key,value,'null'::jsonb,null,
            source,actor_id,author_principal,author_kind,created_at,created_at
         from work_session_creation cross join jsonb_each($5::jsonb)
         where app_id=$1 and customer_id=$2 and session_id=$3::text::uuid
           and model_id='item' and record_id=$4::text::uuid",
            &[&APP, &CUSTOMER, &f.session_id, &record, &fields],
        )
        .unwrap();
    f.actor("human");
}

/// A draft-version fixture for the policy-backed model, whose ordinary apply disallows drafts.
fn seed_draft(f: &mut Fixture, record: &str) {
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let id: i64 = f.client.query_one(
        "insert into change_set(app_id,customer_id,schema_revision_id,created_with_mode,status,
            source_kind,created_order,written_fields)
         values($1,$2,1,'draft','draft','fixture',2,
            jsonb_build_object('item',jsonb_build_object($3::text,'{\"2026-01-01\":[\"owner\",\"score\"]}'::jsonb)))
         returning id",
        &[&APP, &CUSTOMER, &record],
    ).unwrap().get(0);
    f.client.execute(
        "insert into item_record(id,app_id,customer_id) values($1::text::uuid,$2,$3) on conflict do nothing",
        &[&record, &APP, &CUSTOMER],
    ).unwrap();
    f.client.execute(
        "insert into item_version(id,record_id,app_id,customer_id,stage,effective_start,change_set_id,owner,score,custom_fields)
         values(gen_random_uuid(),$1::text::uuid,$2,$3,'draft','2026-01-01',$4,'human',40,'[]')",
        &[&record, &APP, &CUSTOMER, &id],
    ).unwrap();
    f.actor("human");
}

fn fields(owner: &str, score: &str) -> Value {
    json!({"owner":{"type":"text","value":owner},"score":{"type":"number","value":score}})
}

fn data(f: &mut Fixture, input: Value) -> Value {
    let result = f.query(input);
    assert_ok(&result);
    result["data"].clone()
}

fn derived<'a>(row: &'a Value, field: &str) -> Option<&'a Value> {
    row["custom_fields"]
        .as_array()?
        .iter()
        .find(|entry| entry["field_id"] == field)
        .map(|entry| &entry["value"])
}

#[test]
fn private_creations_flow_through_pages_totals_and_derived_lookups() {
    let Some(mut f) = Fixture::with_derived() else {
        return;
    };
    assert_ok(&f.create());
    let work = f.work_ref();
    assert_ok(&f.work(json!({"operation":"stage","changes":[{
        "model_id":"item","record_id":RECORD,"field_id":"parent",
        "value":{"type":"relation","value":{"type":"record_id","value":NEW}}
    }]})));
    let mut candidate = fields("human", "7");
    candidate["parent"] = json!({"type":"relation","value":{"type":"record_id","value":RECORD}});
    seed_creation(&mut f, NEW, candidate);
    seed_creation(&mut f, HIDDEN, fields("other", "999"));
    seed_draft(&mut f, RECORD);

    for (drafts, existing_score, sum) in [(false, "10", "17"), (true, "40", "47")] {
        let select = json!(["$id", "$version", "score", "double_score", "parent_score"]);
        let page = |f: &mut Fixture, offset| {
            data(
                f,
                json!({"work":work,"include_pending_drafts":drafts,"select":select,
                "order_by":[{"field":"score","direction":"asc"}],"limit":1,"offset":offset}),
            )
        };
        let first = page(&mut f, 0);
        let new = &first[0];
        assert_eq!(new["record_id"], NEW, "{first}");
        assert_eq!(new["values"]["score"]["value"], "7");
        assert_eq!(new.get("version_id"), Some(&Value::Null), "{new}");
        assert!(new.get("pending_draft").is_none(), "{new}");
        assert_eq!(derived(new, "double_score"), Some(&json!("14")), "{new}");
        assert_eq!(
            derived(new, "parent_score"),
            Some(&json!(existing_score)),
            "{new}"
        );
        let second = page(&mut f, 1);
        assert_eq!(second[0]["record_id"], RECORD, "{second}");
        assert_eq!(
            derived(&second[0], "parent_score"),
            Some(&json!("7")),
            "{second}"
        );
        assert_eq!(page(&mut f, 2), json!([]));

        assert_error(
            &f.query(
                json!({"work":work,"include_pending_drafts":drafts,"select":["$id"],
                "relation_source":{"model_id":"item","relation_id":"children","record_id":HIDDEN}}),
            ),
            "authorization_denied",
        );
        for (parent, child) in [(NEW, RECORD), (RECORD, NEW)] {
            let children = data(
                &mut f,
                json!({"work":work,"include_pending_drafts":drafts,"select":["$id"],
                   "relation_source":{"model_id":"item","relation_id":"children","record_id":parent}}),
            );
            assert_eq!(children, json!([{"record_id":child}]));
        }

        let named = data(
            &mut f,
            json!({"work":work,"include_pending_drafts":drafts,
            "select":["$id","owner"],"where":[{"field":"$id","op":"eq","value":NEW},
                {"field":"parent","op":"eq","value":RECORD}]}),
        );
        assert_eq!(named.as_array().unwrap().len(), 1, "{named}");
        assert_eq!(named[0]["values"]["owner"]["value"], "human");

        let totals = data(
            &mut f,
            json!({"work":work,"include_pending_drafts":drafts,
            "kind":"aggregate","group_by":["owner"],"metrics":[{"fn":"count"},{"fn":"sum","field":"score"}]}),
        );
        assert_eq!(totals["total"]["metrics"], json!(["2", sum]), "{totals}");
        assert_eq!(totals["groups"].as_array().unwrap().len(), 1, "{totals}");
        assert_eq!(totals["groups"][0]["key"], json!(["human"]));
        assert_eq!(totals["groups"][0]["metrics"], json!(["2", sum]));
    }
}

#[test]
fn private_creation_reads_check_candidate_policy_session_owner_and_date() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    let work = f.work_ref();
    seed_creation(&mut f, NEW, fields("human", "7"));
    seed_creation(&mut f, HIDDEN, fields("other", "999"));
    let first_session = std::mem::replace(&mut f.session_id, uuid::Uuid::new_v4().to_string());
    assert_ok(&f.create());
    let other_work = f.work_ref();
    f.session_id = first_session;

    for drafts in [false, true] {
        let filter = json!([{"field":"$id","op":"in","value":[NEW,HIDDEN]}]);
        let visible = data(
            &mut f,
            json!({"work":work,"include_pending_drafts":drafts,"where":filter}),
        );
        assert_eq!(visible.as_array().unwrap().len(), 1, "{visible}");
        assert_eq!(visible[0]["record_id"], NEW);
        assert_eq!(
            data(
                &mut f,
                json!({"include_pending_drafts":drafts,"where":filter})
            ),
            json!([])
        );
        assert_eq!(
            data(
                &mut f,
                json!({"work":other_work,"include_pending_drafts":drafts,"where":filter})
            ),
            json!([])
        );
        let totals = data(
            &mut f,
            json!({"work":work,"include_pending_drafts":drafts,
            "kind":"aggregate","metrics":[{"fn":"count"},{"fn":"sum","field":"score"}]}),
        );
        assert_eq!(totals["total"]["metrics"], json!(["2", "17"]), "{totals}");
    }
    assert_error(
        &f.query(json!({"work":work,"as_of":"2025-12-31"})),
        "contract_validation_failed",
    );
    f.actor("other");
    assert_error(&f.query(json!({"work":work})), "authorization_denied");
}

#[test]
fn colliding_creations_do_not_supply_fields_to_mainline_or_pending_drafts() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    let work = f.work_ref();
    seed_creation(&mut f, RECORD, fields("human", "77"));
    seed_creation(&mut f, NEW, fields("other", "88"));
    seed_draft(&mut f, NEW);

    for (drafts, expected_count) in [(false, 1), (true, 2)] {
        let ordered = json!([{"field":"score","direction":"asc"}]);
        let ordinary = data(
            &mut f,
            json!({"include_pending_drafts":drafts,"order_by":ordered}),
        );
        assert_eq!(
            ordinary.as_array().unwrap().len(),
            expected_count,
            "{ordinary}"
        );
        assert_eq!(ordinary[0]["values"]["score"]["value"], "10");
        if drafts {
            assert_eq!(ordinary[1]["record_id"], NEW);
            assert_eq!(ordinary[1]["values"]["score"]["value"], "40");
        }
        assert_eq!(
            data(
                &mut f,
                json!({"work":work,"include_pending_drafts":drafts,"order_by":ordered})
            ),
            ordinary
        );
    }
}

#[test]
fn private_creation_fields_match_between_full_and_paged_session_reads() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    let mut candidate = fields("human", "7");
    candidate["custom_score"] = json!({"type":"number","value":"8"});
    seed_creation(&mut f, NEW, candidate.clone());

    let full = f.work(json!({"operation":"get"}));
    assert_ok(&full);
    let page = f.work(json!({"operation":"entries","model_id":"item","source":"user"}));
    assert_ok(&page);
    assert_eq!(page["data"]["entries"], full["data"]["overlay"]);
    assert_eq!(page["data"]["revision"], full["data"]["revision"]);
    assert_eq!(page["data"]["has_more"], false);
    assert_eq!(page["data"].get("next"), Some(&Value::Null));

    let entries = page["data"]["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 3, "{page}");
    for (entry, field) in entries.iter().zip(["custom_score", "owner", "score"]) {
        assert_eq!(entry["record_id"], NEW);
        assert_eq!(entry["field_id"], field);
        assert_eq!(entry["value"], candidate[field]);
        assert_eq!(entry.get("baseline"), Some(&Value::Null));
        assert_eq!(entry.get("base_version"), Some(&Value::Null));
        assert_eq!(entry.get("current_value"), Some(&Value::Null));
        assert_eq!(entry.get("current_version"), Some(&Value::Null));
        assert_eq!(entry["stale"], false);
        assert!(entry.get("gone").is_none(), "{entry}");
    }
}

#[test]
fn pending_creations_survive_empty_field_lists_and_follow_the_session_revision() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(NEW, json!({}), 1, "empty-row")));
    let header = json!({"operation":"get","overlay":false,"include_creations":true});
    let plain = f.work(json!({"operation":"get","overlay":false}));
    assert_ok(&plain);
    assert!(plain["data"].get("creations").is_none());
    let full = f.work(json!({"operation":"get"}));
    assert_ok(&full);
    assert_eq!(full["data"]["overlay"], json!([]));
    let read = f.work(header.clone());
    assert_ok(&read);
    assert!(read["data"].get("overlay").is_none());
    assert_eq!(read["data"]["revision"], 2);
    let rows = &read["data"]["creations"];
    assert_eq!(rows, &full["data"]["creations"]);
    assert_eq!(rows.as_array().unwrap().len(), 1);
    let row = &rows[0];
    assert_eq!(row["record_id"], NEW);
    assert_eq!(row["model_id"], "item");
    assert_eq!(row["author_kind"], "human");
    assert_eq!(row["author_principal"], f.principal);
    assert!(row.get("value").is_none());
    assert!(row.get("field_id").is_none());
    let page = f.work(json!({"operation":"entries","limit":1}));
    assert_ok(&page);
    assert_eq!(page["data"]["entries"], json!([]));
    assert_ok(&stage_creation_fields(
        &mut f,
        &[creation_score_change(NEW, "8")],
    ));
    let edited = f.work(header.clone());
    assert_ok(&edited);
    assert_eq!(edited["data"]["revision"], 3);
    assert_eq!(edited["data"]["creations"], *rows);
    assert_ok(&f.work(undo_creation_request(NEW, 3, "undo-blank")));
    let cleared = f.work(header);
    assert_ok(&cleared);
    assert_eq!(cleared["data"]["revision"], 4);
    assert!(cleared["data"].get("creations").is_none());
    assert_error(
        &f.work(json!({"operation":"get","include_creations":"true"})),
        "contract_validation_failed",
    );
}

#[test]
fn creation_headers_skip_missing_models() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(NEW, json!({}), 1, "blank")));
    f.client
        .batch_execute(
            "reset session authorization;
             update schema_revision set schema = jsonb_set(schema, '{models}', '[]')",
        )
        .unwrap();
    f.actor("human");
    for request in [
        json!({"operation":"get"}),
        json!({"operation":"get","overlay":false,"include_creations":true}),
    ] {
        let result = f.work(request);
        assert_ok(&result);
        assert!(result["data"].get("creations").is_none());
        assert_eq!(result["data"]["revision"], 2);
    }
}

#[test]
fn creation_headers_use_current_record_grants_and_do_not_borrow_published_visibility() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    seed_creation(&mut f, HIDDEN, fields("other", "8"));
    seed_creation(&mut f, RECORD, fields("human", "9"));
    let header = json!({"operation":"get","overlay":false,"include_creations":true});
    let visible = f.work(header.clone());
    assert_ok(&visible);
    let rows = visible["data"]["creations"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["record_id"], NEW);
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client.execute("update work_session_record set value='{\"type\":\"text\",\"value\":\"other\"}' where record_id=$1::text::uuid and field_id='owner'", &[&NEW]).unwrap();
    f.actor("human");
    let hidden = f.work(header.clone());
    assert_ok(&hidden);
    assert!(hidden["data"].get("creations").is_none());
    assert_eq!(hidden["data"]["has_unavailable_creations"], true);
    f.actor("agent");
    let connected = f.work(header.clone());
    assert_ok(&connected);
    assert!(connected["data"].get("has_unavailable_creations").is_none());
    f.actor("other");
    assert_error(&f.work(header), "authorization_denied");
}

#[test]
fn private_entry_pages_skip_hidden_records_and_fields_before_choosing_cursors() {
    const LATER: &str = "00000000-0000-0000-0000-0000000000a3";
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    let mut candidate = fields("human", "7");
    candidate["secret"] = json!({"type":"number","value":"888"});
    seed_creation(&mut f, NEW, candidate);
    seed_creation(&mut f, HIDDEN, fields("other", "999"));
    seed_creation(
        &mut f,
        LATER,
        json!({"owner":{"type":"text","value":"human"}}),
    );

    let mut request = json!({"operation":"entries","limit":1});
    for (record, field, has_more) in [
        (NEW, "owner", true),
        (NEW, "score", true),
        (LATER, "owner", false),
    ] {
        let page = f.work(request);
        assert_ok(&page);
        let entries = page["data"]["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1, "{page}");
        assert_eq!(entries[0]["record_id"], record, "{page}");
        assert_eq!(entries[0]["field_id"], field, "{page}");
        assert_eq!(page["data"]["has_more"], has_more, "{page}");
        if has_more {
            assert_eq!(
                page["data"]["next"],
                json!({"model_id":"item","record_id":record,"field_id":field}),
                "{page}"
            );
        } else {
            assert_eq!(page["data"].get("next"), Some(&Value::Null), "{page}");
        }
        request = json!({"operation":"entries","limit":1,"after":page["data"]["next"]});
    }
    assert_error(&f.work(json!({"operation":"get"})), "authorization_denied");
    assert_ok(&f.work(json!({"operation":"get","overlay":false})));
    f.actor("other");
    assert_error(
        &f.work(json!({"operation":"entries"})),
        "authorization_denied",
    );
}

#[test]
fn colliding_private_entries_do_not_borrow_published_record_visibility() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    assert_ok(&f.work(json!({"operation":"stage","changes":[{
        "model_id":"item","record_id":RECORD,"field_id":"score",
        "value":{"type":"number","value":"12"}
    }]})));
    seed_creation(
        &mut f,
        RECORD,
        json!({"owner":{"type":"text","value":"human"}}),
    );

    let page = f.work(json!({"operation":"entries"}));
    assert_ok(&page);
    let entries = page["data"]["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 1, "{page}");
    let entry = &entries[0];
    assert_eq!(entry["record_id"], RECORD);
    assert_eq!(entry["field_id"], "score");
    assert_eq!(entry["value"]["value"], "12");
    assert_eq!(entry["current_value"]["value"], "10");
    assert!(entry["current_version"].is_string(), "{entry}");
    assert_eq!(entry["current_version"], entry["base_version"]);
    assert_eq!(entry["stale"], false);
    assert_eq!(page["data"]["has_more"], false);
    assert_eq!(page["data"].get("next"), Some(&Value::Null));
    assert_error(&f.work(json!({"operation":"get"})), "authorization_denied");
}

#[test]
fn full_working_rows_have_explicit_open_end_and_no_published_version() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    let work = f.work_ref();
    seed_creation(&mut f, NEW, fields("human", "7"));
    // Bypass Fixture::query's default select to cover the full wire response.
    let response = f.call(
        "kernel_data_query",
        json!({
            "app_id":APP,"customer_id":CUSTOMER,"schema_version":VERSION,
            "model_id":"item","as_of":"2026-01-01","work":work,
            "where":[{"field":"$id","op":"eq","value":NEW}]
        }),
    );
    assert_ok(&response);
    let row = &response["data"][0];
    assert_eq!(row["record_id"], NEW, "{response}");
    assert_eq!(row["effective_start"], "2026-01-01");
    assert_eq!(row.get("effective_end"), Some(&Value::Null), "{row}");
    assert_eq!(row.get("version_id"), Some(&Value::Null), "{row}");
    assert_eq!(row["values"]["score"]["value"], "7");
    assert_eq!(row["custom_fields"], json!([]));
    assert_eq!(row["metadata"], json!({}));
    assert_eq!(row["many_relations"], json!({}));
}

fn stored_work(f: &mut Fixture) -> Value {
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let snapshot = f
        .client
        .query_one(
            "select jsonb_build_object(
                'sessions', (select jsonb_agg(to_jsonb(s) order by id) from work_session s),
                'creations', (select jsonb_agg(to_jsonb(c) order by session_id,model_id,record_id)
                    from work_session_creation c),
                'deletions', (select jsonb_agg(to_jsonb(d) order by session_id,model_id,record_id)
                    from work_session_deletion d),
                'entries', (select jsonb_agg(to_jsonb(e) order by session_id,model_id,record_id,field_id)
                    from work_session_record e),
                'changes', (select jsonb_agg(id order by id) from change_set)
            )",
            &[],
        )
        .unwrap()
        .get(0);
    f.actor("human");
    snapshot
}

fn undo_creation_request(record: &str, expected_revision: i64, request_id: &str) -> Value {
    json!({
        "operation": "unstage_create",
        "model_id": "item",
        "record_id": record,
        "expected_revision": expected_revision,
        "request_id": request_id
    })
}

#[test]
fn undo_creation_is_revision_guarded_and_replay_preserves_a_recreated_record() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, json!({}));
    let before = stored_work(&mut f);
    assert_error(
        &f.work(undo_creation_request(NEW, 0, "stale")),
        "revision_conflict",
    );
    assert_eq!(stored_work(&mut f), before);

    let undo = undo_creation_request(NEW, 1, "undo-creation");
    let removed = f.work(undo.clone());
    assert_ok(&removed);
    assert_eq!(removed["data"], json!({"revision": 2}));
    let empty = stored_work(&mut f);
    assert!(empty["creations"].is_null());
    assert!(empty["entries"].is_null());
    assert_eq!(empty["changes"], before["changes"]);

    seed_creation(&mut f, NEW, fields("human", "7"));
    assert_ok(&stage_creation_fields(
        &mut f,
        &[creation_score_change(NEW, "8")],
    ));
    let recreated = stored_work(&mut f);
    let replay = f.work(undo);
    assert_ok(&replay);
    assert_eq!(replay["data"], json!({"revision": 3}));
    assert_error(
        &f.work(undo_creation_request(NEW, 3, "undo-creation")),
        "idempotency_conflict",
    );
    assert_eq!(stored_work(&mut f), recreated);
}

#[test]
fn undo_creation_removes_only_its_private_fields_on_a_published_id_collision() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    assert_ok(&stage_creation_fields(
        &mut f,
        &[creation_score_change(RECORD, "12")],
    ));
    let published = stored_work(&mut f);
    seed_creation(
        &mut f,
        RECORD,
        json!({"owner": {"type": "text", "value": "private"}}),
    );

    assert_ok(&f.work(undo_creation_request(RECORD, 2, "undo-collision")));
    let after = stored_work(&mut f);
    assert!(after["creations"].is_null());
    assert_eq!(after["entries"], published["entries"]);
    assert_eq!(after["changes"], published["changes"]);
    let state = f.work(json!({"operation": "get", "include_deletions": true}));
    assert_ok(&state);
    assert!(state["data"].get("deletions").is_none());
    let work = f.work_ref();
    let rows = data(
        &mut f,
        json!({"work": work, "where": [{"field": "$id", "op": "eq", "value": RECORD}]}),
    );
    assert_eq!(rows[0]["record_id"], RECORD);
    assert_eq!(rows[0]["values"]["score"]["value"], "12");
    assert!(rows[0]["version_id"].is_string());
}

fn creation_link(record: &str) -> Value {
    json!({"type": "relation", "value": {"type": "record_id", "value": record}})
}

#[test]
fn undo_creation_refuses_current_and_restorable_incoming_links() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    let mut candidate = fields("human", "7");
    candidate["parent"] = creation_link(NEW);
    seed_creation(&mut f, NEW, candidate);
    let incoming = |target| {
        json!({
            "model_id": "item",
            "record_id": RECORD,
            "field_id": "parent",
            "value": creation_link(target)
        })
    };
    // A staged relation may use another spelling of the same UUID.
    let compact = NEW.replace('-', "");
    assert_ok(&stage_creation_fields(&mut f, &[incoming(&compact)]));
    let before = stored_work(&mut f);
    assert_error(
        &f.work(undo_creation_request(NEW, 2, "current-link")),
        "revision_conflict",
    );
    assert_eq!(stored_work(&mut f), before);

    f.actor("agent");
    let staged = stage_creation_fields(&mut f, &[incoming(RECORD)]);
    assert_ok(&staged);
    assert_eq!(
        staged["data"]["entries"][0]["replaced"]["value"],
        creation_link(&compact)
    );
    let before = stored_work(&mut f);
    assert_error(
        &f.work(undo_creation_request(NEW, 3, "restorable-link")),
        "revision_conflict",
    );
    assert_eq!(stored_work(&mut f), before);

    assert_ok(&f.work(json!({
        "operation": "unstage", "model_id": "item", "record_id": RECORD, "field_id": "parent"
    })));
    assert_ok(&f.work(undo_creation_request(NEW, 4, "undo-with-self-link")));
    let after = stored_work(&mut f);
    assert!(after["creations"].is_null());
    assert!(after["entries"].is_null());
}

#[test]
fn undo_creation_resolves_the_destination_model_of_a_custom_relation() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, json!({}));
    // Fixture storage uses normalized definitions and staged typed values.
    f.client.batch_execute(
        "reset session authorization;
         update schema_revision
         set schema = jsonb_set(schema, '{custom_fields,0}',
           (schema #> '{custom_fields,0}') ||
           '{\"field_id\":\"alternate_parent\",\"type\":\"relation\",\"target_model_id\":\"item\"}'::jsonb)"
    ).unwrap();
    seed_creation(
        &mut f,
        HIDDEN,
        json!({"alternate_parent": creation_link(NEW)}),
    );
    let before = stored_work(&mut f);
    assert_error(
        &f.work(undo_creation_request(NEW, 1, "custom-link")),
        "revision_conflict",
    );
    assert_eq!(stored_work(&mut f), before);
    // The same UUID on a different model does not point at this creation.
    f.client
        .batch_execute(
            r#"reset session authorization;
        update schema_revision set schema = jsonb_set(
          schema, '{custom_fields,0,target_model_id}', '"other"')"#,
        )
        .unwrap();
    f.actor("human");
    assert_ok(&f.work(undo_creation_request(NEW, 1, "different-destination")));
    let after = stored_work(&mut f);
    assert_eq!(after["creations"][0]["record_id"], HIDDEN);
    assert_eq!(after["entries"], before["entries"]);
}

#[test]
fn undo_creation_checks_the_marker_and_every_removed_author() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));

    let before = stored_work(&mut f);
    f.actor("agent");
    assert_error(
        &f.work(undo_creation_request(NEW, 1, "human-marker")),
        "authorization_denied",
    );
    assert_eq!(stored_work(&mut f), before);

    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client.execute(
        "update work_session_creation set source='agent', author_kind='agent', author_principal=$2
         where record_id=$1::text::uuid",
        &[&NEW, &f.agent_principal],
    ).unwrap();
    let before = stored_work(&mut f);
    f.actor("agent");
    assert_error(
        &f.work(undo_creation_request(NEW, 1, "human-fields")),
        "authorization_denied",
    );
    assert_eq!(stored_work(&mut f), before);

    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client.execute(
        "update work_session_record set source='agent', author_kind='agent', author_principal=$2
         where record_id=$1::text::uuid and field_id='owner'",
        &[&NEW, &f.agent_principal],
    ).unwrap();
    f.actor("agent");
    let staged = stage_creation_fields(&mut f, &[creation_score_change(NEW, "8")]);
    assert_ok(&staged);
    assert_eq!(
        staged["data"]["entries"][0]["replaced"]["author_kind"],
        "human"
    );
    let before = stored_work(&mut f);
    f.actor("agent");
    assert_error(
        &f.work(undo_creation_request(NEW, 2, "replaced-human")),
        "authorization_denied",
    );
    assert_eq!(stored_work(&mut f), before);

    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client
        .execute(
            "update work_session_record set author_principal=$2, replaced=null
         where record_id=$1::text::uuid and field_id='score'",
            &[&NEW, &f.second_agent_principal],
        )
        .unwrap();
    let before = stored_work(&mut f);
    for agent in ["agent", "agent2"] {
        f.actor(agent);
        assert_error(
            &f.work(undo_creation_request(NEW, 2, "other-agent")),
            "authorization_denied",
        );
        assert_eq!(stored_work(&mut f), before);
    }

    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client
        .execute(
            "update work_session_record set author_principal=$2
         where record_id=$1::text::uuid and field_id='score'",
            &[&NEW, &f.agent_principal],
        )
        .unwrap();
    f.actor("agent");
    assert_ok(&f.work(undo_creation_request(NEW, 2, "own-agent-creation")));
    let after = stored_work(&mut f);
    assert!(after["creations"].is_null());
    assert!(after["entries"].is_null());
}

#[test]
fn human_session_owner_can_undo_creation_after_losing_data_access() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    let work = f.work_ref();
    let rows = data(
        &mut f,
        json!({"work": work, "where": [{"field": "$id", "op": "eq", "value": NEW}]}),
    );
    assert_eq!(rows[0]["record_id"], NEW);

    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client.execute(
        "update kernel_actor_membership set role='reader' where principal_name=$1::text::name and actor_id='human'",
        &[&f.principal],
    ).unwrap();
    f.actor("human");

    let removed = f.work(undo_creation_request(NEW, 1, "owner-cleanup"));
    assert_ok(&removed);
    assert_eq!(removed["data"], json!({"revision": 2}));
    let after = stored_work(&mut f);
    assert!(after["creations"].is_null());
    assert!(after["entries"].is_null());
}

#[test]
fn private_creations_block_date_changes_save_and_duplication_without_losing_work() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, json!({}));
    // The wire date is ISO even when PostgreSQL displays dates differently.
    f.client
        .batch_execute("set datestyle = 'SQL, DMY'")
        .unwrap();
    let edited =
        f.work(json!({"operation":"update","patch":{"title":"Retitled","as_of":"2026-01-01"}}));
    assert_ok(&edited);
    let work = f.work_ref();
    let rows = data(
        &mut f,
        json!({"work":work, "where":[{"field":"$id","op":"eq","value":NEW}]}),
    );
    assert_eq!(rows[0]["record_id"], NEW);
    let before = stored_work(&mut f);
    assert_eq!(before["sessions"][0]["title"], "Retitled");
    assert_eq!(before["entries"], Value::Null);
    let revision = edited["data"]["revision"].as_i64().unwrap();

    for request in [
        json!({"operation":"update","patch":{"as_of":"2026-02-01","title":"Do not apply"}}),
        json!({"operation":"save","expected_revision":revision,"request_id":"save","include_deletions":true}),
        json!({"operation":"discard_source","source":"user"}),
    ] {
        assert_error(&f.work(request), "revision_conflict");
    }
    f.actor("agent");
    assert_error(
        &f.work(
            json!({"operation":"save_request","expected_revision":revision,"request_id":"ask",
            "thread_id":"ask","reason":"Ready to Save"}),
        ),
        "revision_conflict",
    );
    assert_eq!(stored_work(&mut f), before);

    seed_creation(&mut f, HIDDEN, fields("human", "7"));
    let before = stored_work(&mut f);
    let copy_id = uuid::Uuid::new_v4().to_string();
    let source_id = f.session_id.clone();
    assert_error(
        &f.work(
            json!({"operation":"duplicate","session_id":copy_id,"source_session_id":source_id,
            "expected_revision":0,"request_id":"copy","title":"Scenario"}),
        ),
        "revision_conflict",
    );
    assert_eq!(
        stored_work(&mut f),
        before,
        "no destination or orphaned entries"
    );
}

#[test]
fn bulk_discard_checks_the_creation_and_matching_entries_by_author_and_turn() {
    const TURN: &str = "00000000-0000-4000-8000-0000000000b1";
    const OTHER_TURN: &str = "00000000-0000-4000-8000-0000000000b2";
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let changed = f.client.execute(
        "update work_session_record set source='agent',author_kind='agent',author_principal=$2,turn_id=$3::text::uuid
         where record_id=$1::text::uuid and field_id='score'",
        &[&NEW, &f.agent_principal, &TURN],
    ).unwrap();
    assert_eq!(changed, 1);

    f.actor("agent2");
    assert_ok(&f.work(json!({"operation":"stage","changes":[{
        "model_id":"item","record_id":RECORD,"field_id":"score","value":{"type":"number","value":"12"}
    }]})));
    let discarded = f.work(json!({"operation":"discard_source","source":"agent"}));
    assert_ok(&discarded);
    assert_eq!(
        discarded["data"]["removed"],
        json!([
            {"model_id":"item","record_id":RECORD,"field_id":"score"}
        ])
    );
    let mismatched_author = f.work(json!({"operation":"discard_turn","turn_id":TURN}));
    assert_ok(&mismatched_author);
    assert_eq!(mismatched_author["data"]["removed"], json!([]));

    f.actor("human");
    let mismatched_turn = f.work(json!({"operation":"discard_turn","turn_id":OTHER_TURN}));
    assert_ok(&mismatched_turn);
    assert_eq!(mismatched_turn["data"]["removed"], json!([]));
    let before = stored_work(&mut f);
    assert_eq!(before["entries"].as_array().unwrap().len(), 2);
    for (caller, request) in [
        (
            "human",
            json!({"operation":"discard_source","source":"user"}),
        ),
        (
            "human",
            json!({"operation":"discard_source","source":"agent"}),
        ),
        (
            "agent",
            json!({"operation":"discard_source","source":"agent"}),
        ),
        ("agent", json!({"operation":"discard_turn","turn_id":TURN})),
    ] {
        f.actor(caller);
        assert_error(&f.work(request), "revision_conflict");
        assert_eq!(stored_work(&mut f), before);
    }
}
fn stage_creation_fields(f: &mut Fixture, changes: &[Value]) -> Value {
    f.work(json!({"operation":"stage","changes":changes}))
}

fn creation_score_change(record: &str, score: &str) -> Value {
    json!({"model_id":"item","record_id":record,"field_id":"score",
        "value":{"type":"number","value":score}})
}

#[test]
fn direct_stage_keeps_published_and_private_baselines_in_the_same_batch() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    let result = stage_creation_fields(
        &mut f,
        &[
            creation_score_change(RECORD, "12"),
            creation_score_change(NEW, "8"),
        ],
    );
    assert_ok(&result);
    let entries = result["data"]["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 2, "{result}");
    let saved = entries
        .iter()
        .find(|entry| entry["record_id"] == RECORD)
        .unwrap();
    let private = entries
        .iter()
        .find(|entry| entry["record_id"] == NEW)
        .unwrap();
    assert_eq!(saved["value"]["value"], "12");
    assert_eq!(saved["baseline"]["value"], "10");
    assert!(saved["base_version"].is_string(), "{saved}");
    assert_eq!(private["value"]["value"], "8");
    assert_eq!(private.get("baseline"), Some(&Value::Null));
    assert_eq!(private.get("base_version"), Some(&Value::Null));

    let work = f.work_ref();
    let filter = json!([{"field":"$id","op":"in","value":[RECORD,NEW]}]);
    let published = data(&mut f, json!({"where":filter}));
    assert_eq!(published.as_array().unwrap().len(), 1);
    assert_eq!(published[0]["values"]["score"]["value"], "10");
    let working = data(
        &mut f,
        json!({"where":filter,"work":work,"order_by":[{"field":"score","direction":"asc"}]}),
    );
    assert_eq!(working[0]["record_id"], NEW);
    assert_eq!(working[0]["values"]["score"]["value"], "8");
    assert_eq!(working[1]["record_id"], RECORD);
    assert_eq!(working[1]["values"]["score"]["value"], "12");
}

#[test]
fn direct_stage_uses_create_for_private_fields_and_update_for_published_fields() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    for (role, allowed, forbidden) in [("creator", NEW, RECORD), ("drafter", RECORD, NEW)] {
        f.client
            .batch_execute("reset session authorization")
            .unwrap();
        f.client.execute(
            "update kernel_actor_membership set role=$1 where principal_name=$2::text::name and actor_id='human'",
            &[&role, &f.principal],
        ).unwrap();
        f.actor("human");
        assert_ok(&stage_creation_fields(
            &mut f,
            &[creation_score_change(allowed, "12")],
        ));
        let before = stored_work(&mut f);
        assert_error(
            &stage_creation_fields(&mut f, &[creation_score_change(forbidden, "13")]),
            "authorization_denied",
        );
        assert_eq!(stored_work(&mut f), before);
    }
}

#[test]
fn direct_stage_rolls_back_batches_that_hide_a_private_candidate_or_use_invalid_values() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    let before = stored_work(&mut f);
    let owner_change = json!({"model_id":"item","record_id":NEW,"field_id":"owner",
        "value":{"type":"text","value":"other"}});
    assert_error(
        &stage_creation_fields(
            &mut f,
            &[
                creation_score_change(RECORD, "12"),
                creation_score_change(NEW, "8"),
                owner_change,
            ],
        ),
        "authorization_denied",
    );
    assert_eq!(stored_work(&mut f), before);
    assert_error(
        &stage_creation_fields(
            &mut f,
            &[
                creation_score_change(RECORD, "12"),
                creation_score_change(NEW, "invalid"),
            ],
        ),
        "contract_validation_failed",
    );
    assert_eq!(stored_work(&mut f), before);
}

#[test]
fn direct_stage_refuses_a_private_uuid_collision_without_updating_the_published_record() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    seed_creation(&mut f, RECORD, fields("human", "77"));
    let before = stored_work(&mut f);
    let result = stage_creation_fields(
        &mut f,
        &[
            creation_score_change(NEW, "8"),
            creation_score_change(RECORD, "12"),
        ],
    );
    assert_eq!(result["ok"], false, "{result}");
    assert_eq!(stored_work(&mut f), before);
}

#[test]
fn direct_stage_preserves_the_humans_private_value_for_restore_after_agent_edits() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    assert_ok(&stage_creation_fields(
        &mut f,
        &[creation_score_change(NEW, "8")],
    ));
    f.actor("agent");
    assert_error(
        &f.work(
            json!({"operation":"unstage","model_id":"item","record_id":NEW,"field_id":"score"}),
        ),
        "authorization_denied",
    );
    assert_ok(&stage_creation_fields(
        &mut f,
        &[creation_score_change(NEW, "9")],
    ));
    let changed = stage_creation_fields(&mut f, &[creation_score_change(NEW, "11")]);
    assert_ok(&changed);
    let entry = &changed["data"]["entries"][0];
    assert_eq!(entry["author_principal"], f.agent_principal);
    assert_eq!(entry["value"]["value"], "11");
    assert_eq!(entry["replaced"]["value"]["value"], "8");
    assert_eq!(entry["replaced"]["author_principal"], f.principal);

    // Canvas Restore stages the preserved value again as the human.
    f.actor("human");
    let restored = stage_creation_fields(
        &mut f,
        &[json!({
            "model_id":"item","record_id":NEW,"field_id":"score","value":entry["replaced"]["value"]
        })],
    );
    assert_ok(&restored);
    let entry = &restored["data"]["entries"][0];
    assert_eq!(entry["value"]["value"], "8");
    assert_eq!(entry["author_kind"], "human");
    assert_eq!(entry["author_principal"], f.principal);
    assert_eq!(entry.get("base_version"), Some(&Value::Null));
    assert!(entry.get("replaced").is_none(), "{entry}");
}

#[test]
fn direct_stage_can_fill_then_clear_a_private_field_before_required_fields_are_ready() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, json!({}));
    assert_ok(&stage_creation_fields(
        &mut f,
        &[creation_score_change(NEW, "4")],
    ));
    let removed = stage_creation_fields(
        &mut f,
        &[json!({"model_id":"item","record_id":NEW,"field_id":"score","value":null})],
    );
    assert_ok(&removed);
    assert_eq!(removed["data"]["entries"], json!([]));
    assert_eq!(removed["data"]["removed"][0]["field_id"], "score");
    let work = f.work_ref();
    let rows = data(
        &mut f,
        json!({"work":work,"where":[{"field":"$id","op":"eq","value":NEW}]}),
    );
    assert_eq!(rows[0]["record_id"], NEW);
    assert_eq!(rows[0]["version_id"], Value::Null);
    assert_eq!(rows[0]["values"]["score"], Value::Null);
}

#[test]
fn direct_stage_requires_access_before_as_well_as_after_an_owner_change() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("other", "9"));
    let before = stored_work(&mut f);
    assert_error(
        &stage_creation_fields(
            &mut f,
            &[
                json!({"model_id":"item","record_id":NEW,"field_id":"owner","value":{"type":"text","value":"human"}}),
            ],
        ),
        "authorization_denied",
    );
    assert_eq!(stored_work(&mut f), before);
}

#[test]
fn direct_stage_rechecks_fields_already_on_the_creation_after_grants_change() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    let mut candidate = fields("human", "7");
    candidate["custom_score"] = json!({"type":"number","value":"5"});
    seed_creation(&mut f, NEW, candidate);
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client.execute(
        "update kernel_actor_membership set role='creator' where principal_name=$1::text::name and actor_id='human'",
        &[&f.principal],
    ).unwrap();
    f.actor("human");
    let before = stored_work(&mut f);
    assert_error(
        &stage_creation_fields(&mut f, &[creation_score_change(NEW, "8")]),
        "authorization_denied",
    );
    assert_error(&undo_private(&mut f, "score"), "authorization_denied");
    assert_eq!(stored_work(&mut f), before);
}

#[test]
fn direct_stage_has_no_receipt_replay_for_private_or_mixed_edits() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    let before = stored_work(&mut f);
    for changes in [
        vec![creation_score_change(NEW, "8")],
        vec![
            creation_score_change(NEW, "8"),
            creation_score_change(RECORD, "12"),
        ],
    ] {
        let request = json!({"operation":"stage","changes":changes,"request_id":"not-a-receipt","expected_revision":1});
        for _ in 0..2 {
            assert_error(&f.work(request.clone()), "contract_validation_failed");
        }
    }
    assert_eq!(stored_work(&mut f), before);
}

#[test]
fn rules_apply_to_matching_private_rows_only_when_run() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));

    let parameters = |minimum: &str, value: &str| {
        json!({"minimum":{"type":"number","value":minimum},
               "value":{"type":"number","value":value}})
    };
    let output = |f: &mut Fixture, record: &str| {
        let read = f.work(json!({"operation":"get"}));
        assert_ok(&read);
        read["data"]["overlay"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["record_id"] == record && entry["field_id"] == "custom_score")
            .cloned()
    };

    let created = f.work(json!({
        "operation":"rule_create","expected_revision":1,"request_id":"create-rule","rule_id":"r",
        "rule":{"model_id":"item","field_id":"custom_score",
            "condition":{"type":"compare","op":"gte","left":{"type":"field","field":"score"},
                "right":{"type":"parameter","parameter":"minimum"}},
            "value":{"type":"parameter","parameter":"value"},"parameters":parameters("5", "20")}
    }));
    assert_ok(&created);
    let first = output(&mut f, NEW).unwrap();
    assert_eq!(first["value"]["value"], "20");
    assert_eq!(first["rule_id"], "r");
    assert_eq!(first.get("base_version"), Some(&Value::Null));

    seed_creation(&mut f, HIDDEN, fields("human", "9"));
    assert!(output(&mut f, HIDDEN).is_none());

    let rerun = f.work(json!({
        "operation":"rule_parameters","expected_revision":2,"request_id":"rerun","rule_id":"r",
        "parameters":parameters("8", "30")
    }));
    assert_ok(&rerun);
    assert!(rerun["data"]["removed"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| *t == json!({"model_id":"item","record_id":NEW,"field_id":"custom_score"})));
    assert!(output(&mut f, NEW).is_none());
    let later = output(&mut f, HIDDEN).unwrap();
    assert_eq!(later["value"]["value"], "30");
    assert_eq!(later["rule_id"], "r");
    assert_eq!(later.get("base_version"), Some(&Value::Null));

    let removed = f.work(json!({
        "operation":"rule_remove","expected_revision":3,"request_id":"remove-rule","rule_id":"r"
    }));
    assert_ok(&removed);
    assert!(removed["data"]["removed"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| *t == json!({"model_id":"item","record_id":HIDDEN,"field_id":"custom_score"})));
    assert!(output(&mut f, HIDDEN).is_none());
    let work = f.work_ref();
    let rows = data(
        &mut f,
        json!({"work":work,"where":[{"field":"$id","op":"in","value":[NEW,HIDDEN]}],
            "order_by":[{"field":"score","direction":"asc"}]}),
    );
    assert_eq!(rows[0]["record_id"], NEW);
    assert_eq!(rows[0]["values"]["score"]["value"], "7");
    assert_eq!(rows[1]["record_id"], HIDDEN);
    assert_eq!(rows[1]["values"]["score"]["value"], "9");
}

#[test]
fn removing_a_rule_after_losing_private_field_access_is_atomic() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    assert_ok(&f.work(json!({
        "operation":"rule_create","expected_revision":1,"request_id":"create-rule","rule_id":"r",
        "rule":{"model_id":"item","field_id":"custom_score","value":{"type":"field","field":"score"}}
    })));
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client.execute(
        "update kernel_actor_membership set role='reader' where principal_name=$1::text::name and actor_id='human'",
        &[&f.principal],
    ).unwrap();
    let before = stored_work(&mut f);
    assert_error(
        &f.work(json!({
            "operation":"rule_remove","expected_revision":2,"request_id":"remove-rule","rule_id":"r"
        })),
        "authorization_denied",
    );
    assert_eq!(stored_work(&mut f), before);
}

#[test]
fn private_rules_keep_manual_values_from_humans_and_agents() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    seed_creation(&mut f, HIDDEN, fields("human", "9"));

    let stage = |f: &mut Fixture, record: &str, value: &str| {
        let result = stage_creation_fields(
            f,
            &[
                json!({"model_id":"item","record_id":record,"field_id":"custom_score",
                "value":{"type":"number","value":value}}),
            ],
        );
        assert_ok(&result);
    };
    let fields = |f: &mut Fixture| {
        let read = f.work(json!({"operation":"get"}));
        assert_ok(&read);
        read["data"]["overlay"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|entry| {
                (entry["record_id"] == NEW || entry["record_id"] == HIDDEN)
                    && entry["field_id"] == "custom_score"
            })
            .cloned()
            .collect::<Vec<_>>()
    };

    stage(&mut f, NEW, "11");
    let human = fields(&mut f);
    let created = f.work(json!({
        "operation":"rule_create","expected_revision":2,"request_id":"create-rule","rule_id":"r",
        "rule":{"model_id":"item","field_id":"custom_score",
            "value":{"type":"parameter","parameter":"value"},
            "parameters":{"value":{"type":"number","value":"20"}}}
    }));
    assert_ok(&created);
    let applied = fields(&mut f);
    assert_eq!(applied[0], human[0]);
    assert_eq!(applied[1]["record_id"], HIDDEN);
    assert_eq!(applied[1]["rule_id"], "r");

    f.actor("agent");
    stage(&mut f, HIDDEN, "13");
    f.actor("human");
    let manual = fields(&mut f);
    assert_eq!(manual[0], human[0]);
    assert_eq!(manual[1]["value"]["value"], "13");
    assert_eq!(manual[1]["author_kind"], "agent");
    assert!(manual[1].get("rule_id").is_none());

    for request in [
        json!({"operation":"rule_parameters","expected_revision":4,"request_id":"rerun",
            "rule_id":"r","parameters":{"value":{"type":"number","value":"30"}}}),
        json!({"operation":"rule_remove","expected_revision":5,"request_id":"remove-rule","rule_id":"r"}),
    ] {
        assert_ok(&f.work(request));
        assert_eq!(fields(&mut f), manual);
    }
}

#[test]
fn undo_private_required_field_can_leave_an_incomplete_but_accessible_record() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    let query = json!({"work":f.work_ref(),"select":["$id","$version","owner","score"],
        "where":[{"field":"$id","op":"eq","value":NEW}]});
    let before = data(&mut f, query.clone());
    assert_eq!(before[0]["values"]["owner"]["value"], "human");
    assert_ok(&undo_private(&mut f, "owner"));
    let rows = data(&mut f, query);
    assert_eq!(rows[0]["record_id"], NEW);
    assert_eq!(rows[0]["values"]["owner"], Value::Null);
    assert_eq!(rows[0]["values"]["score"]["value"], "7");
}

fn undo_private(f: &mut Fixture, field: &str) -> Value {
    f.work(json!({"operation":"unstage","model_id":"item","record_id":NEW,"field_id":field}))
}

#[test]
fn undo_private_owner_cannot_strand_the_record() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    let before = stored_work(&mut f);
    assert_error(&undo_private(&mut f, "owner"), "authorization_denied");
    assert_eq!(stored_work(&mut f), before);
    assert_ok(&undo_private(&mut f, "score"));
    let overlay = f.work(json!({"operation":"get"}));
    assert_ok(&overlay);
    let entries = overlay["data"]["overlay"].as_array().unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["field_id"], "owner");
    assert_ok(&undo_private(&mut f, "score"));
}

#[test]
fn undo_private_agent_edit_restores_the_human_value_and_author() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    f.actor("agent");
    f.client
        .batch_execute("set kernel.agent_grant_scope='first'")
        .unwrap();
    assert_ok(&stage_creation_fields(
        &mut f,
        &[creation_score_change(NEW, "9")],
    ));
    assert_eq!(
        stored_work(&mut f)["entries"][1]["agent_grant_scope"],
        "first"
    );
    f.actor("agent");
    let restored = undo_private(&mut f, "score");
    assert_ok(&restored);
    let entry = &restored["data"]["entries"][0];
    assert_eq!(entry["value"]["value"], "7");
    assert_eq!(entry["author_kind"], "human");
    assert_eq!(entry["author_principal"], f.principal);
    assert_eq!(entry.get("base_version"), Some(&Value::Null));
    assert!(entry.get("replaced").is_none());
    assert_error(&undo_private(&mut f, "score"), "authorization_denied");
    let stored = stored_work(&mut f);
    assert!(stored["entries"]
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row["agent_grant_scope"].is_null()));
}

#[test]
fn undo_private_archived_custom_field_leaves_the_visible_record() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    let mut candidate = fields("human", "7");
    candidate["custom_score"] = json!({"type":"number","value":"5"});
    seed_creation(&mut f, NEW, candidate);
    f.client.batch_execute(r#"reset session authorization; update schema_revision set schema=jsonb_set(schema,'{custom_fields,0,archived_at}','"2026-01-02"')"#).unwrap();
    f.actor("human");
    let before = f.work(json!({"operation":"get"}));
    assert_eq!(
        before["data"]["overlay"][0]["gone"], "field_archived",
        "{before}"
    );
    assert_ok(&undo_private(&mut f, "custom_score"));
    let after = f.work(json!({"operation":"get"}));
    assert_ok(&after);
    let mut remaining: Vec<_> = after["data"]["overlay"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["field_id"].as_str().unwrap())
        .collect();
    remaining.sort_unstable();
    assert_eq!(remaining, ["owner", "score"]);
}

fn stage_create_request(record: &str, values: Value, revision: i64, request_id: &str) -> Value {
    json!({
        "operation": "stage_create",
        "model_id": "item",
        "record_id": record,
        "values": values,
        "expected_revision": revision,
        "request_id": request_id
    })
}

#[test]
fn stage_create_authorizes_the_complete_owner_scoped_image() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    let before = stored_work(&mut f);
    for (request_id, values) in [
        ("wrong-owner", fields("other", "7")),
        (
            "missing-owner",
            json!({"score":{"type":"number","value":"7"}}),
        ),
    ] {
        assert_error(
            &f.work(stage_create_request(NEW, values, 1, request_id)),
            "authorization_denied",
        );
        assert_eq!(stored_work(&mut f), before);
    }

    let result = f.work(stage_create_request(
        NEW,
        fields("human", "7"),
        1,
        "create-row",
    ));
    assert_ok(&result);
    assert_eq!(result["data"], json!({"revision": 2}));
    let stored = stored_work(&mut f);
    assert_eq!(stored["changes"], before["changes"]);
    assert_eq!(stored["creations"].as_array().unwrap().len(), 1);
    assert_eq!(stored["creations"][0]["author_principal"], f.principal);

    let work = f.work_ref();
    let filter = json!([{"field":"$id","op":"eq","value":NEW}]);
    let rows = data(
        &mut f,
        json!({"where":filter,"work":work,"select":["$id","$version","owner","score"]}),
    );
    assert_eq!(rows[0]["record_id"], NEW);
    assert_eq!(rows[0].get("version_id"), Some(&Value::Null));
    assert_eq!(rows[0]["values"]["owner"]["value"], "human");
    assert_eq!(rows[0]["values"]["score"]["value"], "7");
    assert_eq!(data(&mut f, json!({"where":filter})), json!([]));
}

#[test]
fn direct_agent_grant_tracks_current_authorship_without_appearing_in_reads() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    f.actor("agent");
    f.client.batch_execute("set kernel.actor_kind='agent'; set kernel.turn_id='00000000-0000-4000-8000-0000000000a1'; set kernel.agent_grant_scope='first'").unwrap();
    let mut create = stage_create_request(NEW, fields("human", "7"), 1, "grant-create");
    create["agent_grant_scope"] = json!("ignored");
    assert_ok(&f.work(create));
    f.client
        .batch_execute("set kernel.agent_grant_scope='second'")
        .unwrap();
    // Identical person, principal, turn and value. Only the connection changes.
    let mut change = creation_score_change(NEW, "7");
    change["agent_grant_scope"] = json!("ignored");
    let staged = stage_creation_fields(&mut f, &[change]);
    assert_ok(&staged);
    let page = f.work(json!({"operation":"entries"}));
    assert_ok(&page);
    let delete = json!({"operation":"stage_delete","model_id":"item","record_id":RECORD,
        "expected_revision":3,"request_id":"grant-delete","agent_grant_scope":"ignored"});
    let deleted = f.work(delete.clone());
    assert_ok(&deleted);
    let replay = f.work(delete);
    assert_ok(&replay);
    let read = f.work(json!({"operation":"get","include_creations":true,"include_deletions":true}));
    assert_ok(&read);
    assert_eq!(read["data"]["creations"].as_array().unwrap().len(), 1);
    assert_eq!(read["data"]["deletions"].as_array().unwrap().len(), 1);
    for response in [&staged, &page, &deleted, &replay, &read] {
        assert!(!response.to_string().contains("agent_grant_scope"));
    }
    let stored = stored_work(&mut f);
    assert_eq!(stored["creations"][0]["agent_grant_scope"], "first");
    assert_eq!(stored["entries"][0]["agent_grant_scope"], "first");
    assert_eq!(stored["entries"][1]["agent_grant_scope"], "second");
    assert_eq!(stored["deletions"][0]["agent_grant_scope"], "second");
}

#[test]
fn stage_create_records_agent_provenance_on_marker_and_fields() {
    const CREATE_TURN: &str = "00000000-0000-4000-8000-0000000000a1";
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    f.actor("agent");
    f.client
        .batch_execute(&format!(
            "set kernel.actor_kind='agent'; set kernel.turn_id='{CREATE_TURN}'"
        ))
        .unwrap();
    let result = f.work(stage_create_request(
        NEW,
        fields("human", "7"),
        1,
        "agent-create",
    ));
    assert_ok(&result);
    assert_eq!(result["data"], json!({"revision": 2}));

    f.client
        .batch_execute("reset kernel.actor_kind; reset kernel.turn_id")
        .unwrap();
    let stored = stored_work(&mut f);
    let marker = &stored["creations"][0];
    let entries = stored["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 2);
    for row in std::iter::once(marker).chain(entries) {
        assert_eq!(row["record_id"], NEW);
        assert_eq!(row["source"], "agent");
        assert_eq!(row["actor_id"], "human");
        assert_eq!(row["author_kind"], "agent");
        assert_eq!(row["author_principal"], f.agent_principal);
        assert_eq!(row["turn_id"], CREATE_TURN);
    }

    let read = f.work(json!({"operation":"get"}));
    assert_ok(&read);
    let overlay = read["data"]["overlay"].as_array().unwrap();
    assert_eq!(overlay.len(), 2);
    for entry in overlay {
        assert_eq!(entry["author_kind"], "agent");
        assert_eq!(entry["author_principal"], f.agent_principal);
        assert_eq!(entry.get("base_version"), Some(&Value::Null));
    }
}

#[test]
fn stage_create_retry_returns_the_current_revision_and_preserves_later_edits() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    let creation = stage_create_request(NEW, fields("human", "7"), 1, "create-row");
    assert_ok(&f.work(creation.clone()));
    assert_ok(&stage_creation_fields(
        &mut f,
        &[creation_score_change(NEW, "8")],
    ));
    let edited = stored_work(&mut f);

    let replay = f.work(creation.clone());
    assert_ok(&replay);
    assert_eq!(replay["data"], json!({"revision": 3}));

    let mut changed_payload = creation;
    changed_payload["values"]["score"]["value"] = json!("9");
    assert_error(&f.work(changed_payload), "idempotency_conflict");
    assert_error(
        &f.work(stage_create_request(
            HIDDEN,
            fields("human", "6"),
            2,
            "stale",
        )),
        "revision_conflict",
    );
    assert_eq!(stored_work(&mut f), edited);
}

#[test]
fn stage_create_allows_accessible_empty_and_incomplete_rows() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(NEW, json!({}), 1, "empty")));
    assert_ok(&f.work(stage_create_request(
        HIDDEN,
        json!({"score":{"type":"number","value":"7"}}),
        2,
        "incomplete",
    )));

    let work = f.work_ref();
    let rows = data(
        &mut f,
        json!({"work":work,"where":[{"field":"$id","op":"in","value":[NEW,HIDDEN]}],
            "select":["$id","$version","owner","score"]}),
    );
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    let empty = rows.iter().find(|row| row["record_id"] == NEW).unwrap();
    let incomplete = rows.iter().find(|row| row["record_id"] == HIDDEN).unwrap();
    assert_eq!(empty.get("version_id"), Some(&Value::Null));
    assert_eq!(incomplete.get("version_id"), Some(&Value::Null));
    assert!(empty["values"].get("score").is_none());
    assert!(incomplete["values"].get("owner").is_none());
    assert_eq!(incomplete["values"]["score"]["value"], "7");
}

#[test]
fn stage_create_rejects_record_collisions_and_malformed_fields_atomically() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(
        NEW,
        fields("human", "7"),
        1,
        "create-row",
    )));
    let before = stored_work(&mut f);
    for (record, request_id) in [(RECORD, "published-id"), (NEW, "private-id")] {
        let collision = f.work(stage_create_request(
            record,
            fields("human", "8"),
            2,
            request_id,
        ));
        assert_eq!(collision["ok"], false, "{collision}");
        assert_eq!(stored_work(&mut f), before);
    }
    assert_error(
        &f.work(stage_create_request(
            HIDDEN,
            fields("human", "invalid"),
            2,
            "bad-score",
        )),
        "contract_validation_failed",
    );
    assert_eq!(stored_work(&mut f), before);
}

#[test]
fn stage_create_links_and_undo_share_the_same_working_records() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    let parent = stage_create_request(NEW, fields("human", "7"), 1, "new-parent");
    assert_ok(&f.work(parent.clone()));
    let mut child = fields("human", "8");
    child["parent"] = creation_link(NEW);
    assert_ok(&f.work(stage_create_request(HIDDEN, child, 2, "new-child")));
    let work = f.work_ref();
    let rows = data(
        &mut f,
        json!({"work":work,"select":["$id","parent"],
        "where":[{"field":"$id","op":"eq","value":HIDDEN}]}),
    );
    assert_eq!(rows[0]["values"]["parent"], creation_link(NEW));
    let linked = stored_work(&mut f);
    assert_error(
        &f.work(undo_creation_request(NEW, 3, "in-use")),
        "revision_conflict",
    );
    assert_eq!(stored_work(&mut f), linked);
    assert_ok(&f.work(undo_creation_request(HIDDEN, 3, "undo-child")));
    assert_ok(&f.work(undo_creation_request(NEW, 4, "undo-parent")));
    let cleared = stored_work(&mut f);
    assert!(cleared["creations"].is_null());
    assert!(cleared["entries"].is_null());
    assert_eq!(cleared["changes"], linked["changes"]);
    let replay = f.work(parent);
    assert_ok(&replay);
    assert_eq!(replay["data"], json!({"revision":5}));
    assert_eq!(stored_work(&mut f), cleared);
}

#[test]
fn stage_create_rejects_retired_models_even_without_fields() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    f.client
        .batch_execute(
            r#"reset session authorization;
            update schema_revision set schema = jsonb_set(schema, '{models}',
              (select jsonb_agg(case when m->>'id' = 'item'
                then m || '{"lifecycle":"retired"}' else m end)
               from jsonb_array_elements(schema->'models') m))"#,
        )
        .unwrap();
    f.actor("human");
    let before = stored_work(&mut f);
    for (id, values) in [("blank", json!({})), ("filled", fields("human", "7"))] {
        assert_error(
            &f.work(stage_create_request(NEW, values, 1, id)),
            "contract_validation_failed",
        );
        assert_eq!(stored_work(&mut f), before);
    }
}

#[test]
fn stage_create_empty_row_still_checks_identity_and_grants() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    let before = stored_work(&mut f);
    assert_error(
        &f.work(stage_create_request(NEW, json!({}), 1, "empty-denied")),
        "authorization_denied",
    );
    assert_eq!(stored_work(&mut f), before);

    let Some(mut open) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&open.create());
    let before = stored_work(&mut open);
    let collision = open.work(stage_create_request(
        RECORD,
        json!({}),
        1,
        "empty-collision",
    ));
    assert_eq!(collision["ok"], false, "{collision}");
    assert_eq!(stored_work(&mut open), before);
}

fn save_creations_request(revision: i64, request_id: &str) -> Value {
    json!({
        "operation": "save",
        "expected_revision": revision,
        "request_id": request_id,
        "include_creations": true
    })
}

#[test]
fn save_refuses_a_partial_creation_snapshot_even_when_all_records_are_now_visible() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(NEW, fields("human", "7"), 1, "first")));
    assert_ok(&f.work(stage_create_request(
        HIDDEN,
        fields("human", "8"),
        2,
        "second",
    )));
    let before = stored_work(&mut f);
    let mut save = save_creations_request(3, "reviewed-save");
    // One marker and two fields visible at inspection. Save can now see both rows.
    save["expected_change_count"] = json!(3);
    assert_error(&f.work(save.clone()), "revision_conflict");
    assert_eq!(stored_work(&mut f), before);
    save["expected_change_count"] = json!(6);
    assert_ok(&f.work(save));
}

#[test]
fn save_orders_private_relation_targets_and_preserves_ids_through_approval_and_retry() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    // Both referencing record IDs sort before the target UUID.
    assert_ok(&f.work(stage_create_request(
        HIDDEN,
        fields("human", "9"),
        1,
        "target",
    )));
    let mut private_source = fields("human", "7");
    private_source["parent"] = creation_link(HIDDEN);
    assert_ok(&f.work(stage_create_request(
        NEW,
        private_source,
        2,
        "private-source",
    )));
    assert_ok(&stage_creation_fields(
        &mut f,
        &[
            json!({"model_id":"item","record_id":RECORD,"field_id":"parent",
            "value":creation_link(HIDDEN)}),
        ],
    ));

    let save = save_creations_request(4, "save-creations");
    let saved = f.work(save.clone());
    assert_ok(&saved);
    assert_eq!(saved["data"]["revision"], 5);
    assert_eq!(saved["data"]["cleared"], true);
    let cleared = stored_work(&mut f);
    assert!(cleared["creations"].is_null());
    assert!(cleared["entries"].is_null());

    let query = json!({
        "where":[{"field":"$id","op":"in","value":[RECORD,NEW,HIDDEN]}],
        "select":["$id","$version","parent","score"]
    });
    let published = data(&mut f, query.clone());
    assert_eq!(published.as_array().unwrap().len(), 1);
    assert_eq!(published[0]["record_id"], RECORD);
    assert_eq!(published[0]["values"]["parent"], creation_link(RECORD));

    f.approve_saved(&saved);
    let published = data(&mut f, query);
    let published = published.as_array().unwrap();
    assert_eq!(published.len(), 3);
    for id in [RECORD, NEW] {
        let source = published.iter().find(|row| row["record_id"] == id).unwrap();
        assert_eq!(source["values"]["parent"], creation_link(HIDDEN));
        assert!(source["version_id"].is_string());
    }
    let target = published
        .iter()
        .find(|row| row["record_id"] == HIDDEN)
        .unwrap();
    assert_eq!(target["values"]["score"]["value"], "9");
    assert!(target["version_id"].is_string());

    assert_ok(&stage_creation_fields(
        &mut f,
        &[creation_score_change(NEW, "11")],
    ));
    let edited = stored_work(&mut f);
    let replay = f.work(save);
    assert_ok(&replay);
    assert_eq!(replay["data"]["revision"], 6);
    assert_eq!(
        replay["data"]["change_set"]["id"],
        saved["data"]["change_set"]["id"]
    );
    assert_eq!(stored_work(&mut f), edited);
}

#[test]
fn save_rejects_a_private_id_published_since_staging_without_clearing_work() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(
        NEW,
        fields("human", "7"),
        1,
        "create-row",
    )));
    assert_ok(&stage_creation_fields(
        &mut f,
        &[creation_score_change(RECORD, "12")],
    ));

    let concurrent = f.call("kernel_apply_change_set", json!({
        "app_id":APP,"customer_id":CUSTOMER,"actor_id":"human","source_kind":"fixture","mode":"mainline",
        "writes":[{"model_id":"item","new_record_id":NEW,"effective_start":"2026-01-01",
            "values":fields("human","99")}]
    }));
    assert_ok(&concurrent);
    let before = stored_work(&mut f);
    let rejected = f.work(save_creations_request(3, "save-collision"));
    assert_eq!(rejected["ok"], false, "{rejected}");
    assert_eq!(stored_work(&mut f), before);
    let published = data(
        &mut f,
        json!({"where":[{"field":"$id","op":"eq","value":NEW}]}),
    );
    assert_eq!(published[0]["values"]["score"]["value"], "99");
}

#[test]
fn save_rejects_blank_and_incomplete_creations_without_clearing_work() {
    for invalid in [json!({}), json!({"score":{"type":"number","value":"8"}})] {
        let Some(mut f) = Fixture::without_policy() else {
            return;
        };
        assert_ok(&f.create());
        assert_ok(&f.work(stage_create_request(NEW, fields("human", "7"), 1, "valid")));
        assert_ok(&f.work(stage_create_request(HIDDEN, invalid, 2, "invalid")));
        assert_ok(&stage_creation_fields(
            &mut f,
            &[creation_score_change(RECORD, "12")],
        ));
        let before = stored_work(&mut f);
        assert_error(
            &f.work(save_creations_request(4, "save-invalid")),
            "contract_validation_failed",
        );
        assert_eq!(stored_work(&mut f), before);
    }
}

#[test]
fn save_rejects_agent_clear_of_the_last_value_without_losing_the_human_edit() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    // No required fields: ordinary missing-field validation cannot catch this.
    f.client.batch_execute(
        "reset session authorization;
         update schema_revision set schema = jsonb_set(schema, '{models,0,fields,0,required}', 'false')",
    ).unwrap();
    f.actor("human");
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(
        NEW,
        json!({"score":{"type":"number","value":"7"}}),
        1,
        "initial",
    )));
    f.actor("agent");
    let cleared = stage_creation_fields(
        &mut f,
        &[json!({"model_id":"item","record_id":NEW,"field_id":"score","value":null})],
    );
    assert_ok(&cleared);
    assert_eq!(
        cleared["data"]["entries"][0]["replaced"]["value"]["value"],
        "7"
    );
    f.actor("human");
    let before = stored_work(&mut f);
    let result = f.work(save_creations_request(3, "empty-after-clear"));
    assert_error(&result, "contract_validation_failed");
    assert!(result["error"]["message"]
        .as_str()
        .unwrap()
        .contains("empty new records"));
    assert_eq!(stored_work(&mut f), before);
}

#[test]
fn save_rejects_two_way_private_relations_without_clearing_work() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(NEW, fields("human", "7"), 1, "first")));
    let mut second = fields("human", "9");
    second["parent"] = creation_link(NEW);
    assert_ok(&f.work(stage_create_request(HIDDEN, second, 2, "second")));
    assert_ok(&stage_creation_fields(
        &mut f,
        &[
            json!({"model_id":"item","record_id":NEW,"field_id":"parent",
                "value":creation_link(HIDDEN)}),
            creation_score_change(RECORD, "12"),
        ],
    ));

    let before = stored_work(&mut f);
    assert_error(
        &f.work(save_creations_request(4, "save-cycle")),
        "contract_validation_failed",
    );
    assert_eq!(stored_work(&mut f), before);
}

#[test]
fn save_rechecks_create_grants_and_retains_agent_work_on_denial() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    f.actor("agent");
    assert_ok(&f.work(stage_create_request(
        NEW,
        fields("human", "7"),
        1,
        "agent-create",
    )));
    let request = save_creations_request(2, "human-save");
    for role in ["drafter", "creator"] {
        f.client
            .batch_execute("reset session authorization")
            .unwrap();
        f.client.execute(
            "update kernel_actor_membership set role=$1 where principal_name=$2::text::name and actor_id='human'",
            &[&role,&f.principal],
        ).unwrap();
        let before = stored_work(&mut f);
        let saved = f.work(request.clone());
        if role == "drafter" {
            assert_error(&saved, "authorization_denied");
            assert_eq!(stored_work(&mut f), before);
        } else {
            assert_ok(&saved);
            assert!(saved["data"]["change_set"]["id"].is_number());
            assert!(stored_work(&mut f)["creations"].is_null());
        }
    }
}

#[test]
fn save_rejects_a_new_link_to_a_record_deleted_in_the_same_draft() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    let mut values = fields("human", "7");
    values["parent"] = creation_link(RECORD);
    assert_ok(&f.work(stage_create_request(NEW, values, 1, "new-item")));
    assert_ok(
        &f.work(json!({"operation":"stage_delete", "model_id":"item",
        "record_id":RECORD,"expected_revision":2,"request_id":"delete-item"})),
    );
    let mut request = save_creations_request(3, "linked-delete");
    request["include_deletions"] = json!(true);
    let before = stored_work(&mut f);
    let result = f.work(request);
    assert_error(&result, "tombstoned_record");
    assert!(result["error"]["message"]
        .as_str()
        .unwrap()
        .contains(RECORD));
    assert_eq!(stored_work(&mut f), before);
}

#[test]
fn save_mixed_create_and_delete_requires_both_and_approves_once() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(
        NEW,
        fields("human", "7"),
        1,
        "new-item",
    )));
    assert_ok(
        &f.work(json!({"operation":"stage_delete", "model_id":"item",
        "record_id":RECORD,"expected_revision":2,"request_id":"delete-item"})),
    );
    let mut request = save_creations_request(3, "replace-item");
    assert_error(&f.work(request.clone()), "revision_conflict");
    request["include_deletions"] = json!(true);
    request["include_creations"] = json!(false);
    assert_error(&f.work(request.clone()), "revision_conflict");
    request["include_creations"] = json!(true);
    let saved = f.work(request);
    assert_ok(&saved);
    let ids = |f: &mut Fixture| {
        let rows = data(f, json!({}));
        let mut ids: Vec<_> = rows
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["record_id"].as_str().unwrap().to_owned())
            .collect();
        ids.sort_unstable();
        ids
    };
    assert_eq!(ids(&mut f), [RECORD, OTHER_RECORD]);
    f.approve_saved(&saved);
    assert_eq!(ids(&mut f), [OTHER_RECORD, NEW]);
}

#[test]
fn ordered_peer_links_survive_private_staging_save_and_approval() {
    let Some(mut f) = Fixture::with_peers() else {
        return;
    };
    assert_ok(&f.create());
    let peers = json!({"type":"relation_list","value":[
        {"type":"record_id","value":HIDDEN},{"type":"record_id","value":OTHER_RECORD}
    ]});
    assert_ok(&f.work(stage_create_request(
        HIDDEN,
        fields("human", "8"),
        1,
        "target",
    )));
    let mut initial = fields("human", "9");
    initial["peers"] = peers.clone();
    assert_ok(&f.work(stage_create_request(NEW, initial, 2, "source")));
    assert_error(
        &f.work(undo_creation_request(HIDDEN, 3, "in-use")),
        "revision_conflict",
    );
    assert_ok(&stage_creation_fields(
        &mut f,
        &[json!({"model_id":"item","record_id":RECORD,"field_id":"peers","value":peers})],
    ));
    let query = json!({"select":["$id","peers"],"where":[{"field":"peers","op":"contains","value":HIDDEN}]});
    let mut working = query.clone();
    working["work"] = f.work_ref();
    let check = |rows: Value| {
        let rows = rows.as_array().unwrap();
        assert_eq!(rows.len(), 2);
        for row in rows {
            assert_eq!(
                row["many_relations"]["peers"],
                json!([HIDDEN, OTHER_RECORD]),
                "{row}"
            );
        }
    };
    check(data(&mut f, working));
    let saved = f.work(save_creations_request(4, "save-links"));
    assert_ok(&saved);
    f.approve_saved(&saved);
    check(data(&mut f, query));

    // A later edit compares against typed keys, not bare stored UUIDs.
    let change = |value: Value| json!({"model_id":"item","record_id":RECORD,"field_id":"peers","value":value});
    let previous = stored_work(&mut f);
    for invalid in [
        json!({"type":"relation_list","value":[{"type":"external_id","value":"unstable"}]}),
        json!({"type":"relation_list","value":[{"value":HIDDEN}]}),
        json!({"type":"relation_list","value":[{"type":"record_id","value":HIDDEN.to_uppercase()}]}),
        json!({"type":"relation_list","value":[{"type":"record_id","value":HIDDEN},{"type":"record_id","value":HIDDEN}]}),
        json!({"type":"relation_list","value":[{"type":"record_id","value":"not-a-uuid"}]}),
        json!({"type":"relation_list","value":[{"type":"record_id"}]}),
        json!({"type":"relation_list"}),
        json!({"value":[]}),
    ] {
        assert_error(
            &stage_creation_fields(&mut f, &[change(invalid)]),
            "contract_validation_failed",
        );
        assert_eq!(stored_work(&mut f), previous);
    }
    assert_ok(&stage_creation_fields(&mut f, &[change(peers.clone())]));
    assert_eq!(stored_work(&mut f)["entries"], Value::Null);
    let clear = stage_creation_fields(&mut f, &[change(Value::Null)]);
    assert_ok(&clear);
    assert_eq!(stored_work(&mut f)["entries"][0]["baseline"], peers);
    let cleared =
        json!({"select":["$id","peers"],"where":[{"field":"$id","op":"eq","value":RECORD}]});
    let mut preview = cleared.clone();
    preview["work"] = f.work_ref();
    assert_eq!(
        data(&mut f, preview)[0]["many_relations"]["peers"],
        json!([])
    );
    let saved = f.work(save_creations_request(
        clear["data"]["revision"].as_i64().unwrap(),
        "clear-links",
    ));
    assert_ok(&saved);
    f.approve_saved(&saved);
    assert_eq!(
        data(&mut f, cleared)[0]["many_relations"]["peers"],
        json!([])
    );
    for value in [Value::Null, json!({"type":"relation_list","value":[]})] {
        assert_ok(&stage_creation_fields(&mut f, &[change(value)]));
        assert!(stored_work(&mut f)["entries"].is_null());
    }
}

#[test]
fn undo_keeps_a_target_needed_by_a_restorable_peer_list() {
    let Some(mut f) = Fixture::with_peers() else {
        return;
    };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(NEW, fields("human", "7"), 1, "target")));
    let change = |keys: &[&str]| {
        json!({"model_id":"item","record_id":RECORD,"field_id":"peers",
        "value":{"type":"relation_list","value":keys.iter().map(|id|json!({"type":"record_id","value":id})).collect::<Vec<_>>()}})
    };
    assert_ok(&stage_creation_fields(
        &mut f,
        &[change(&[OTHER_RECORD, NEW])],
    ));
    f.actor("agent");
    assert_ok(&stage_creation_fields(&mut f, &[change(&[OTHER_RECORD])]));
    let before = stored_work(&mut f);
    assert_error(
        &f.work(undo_creation_request(NEW, 4, "restorable-peer")),
        "revision_conflict",
    );
    assert_eq!(stored_work(&mut f), before);
}

#[test]
fn save_omits_a_confirmed_retired_many_relation_and_keeps_other_edits() {
    let Some(mut f) = Fixture::with_peers() else {
        return;
    };
    assert_ok(&f.create());
    let staged = stage_creation_fields(
        &mut f,
        &[
            json!({"model_id":"item","record_id":RECORD,"field_id":"peers","value":{
            "type":"relation_list","value":[{"type":"record_id","value":OTHER_RECORD}]}}),
            creation_score_change(RECORD, "12"),
        ],
    );
    assert_ok(&staged);
    let revision = staged["data"]["revision"].clone();

    set_peers_lifecycle(&mut f, "retired");
    let current = f.work(json!({"operation": "get"}));
    assert_ok(&current);
    let retired = current["data"]["overlay"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["field_id"] == "peers")
        .unwrap();
    assert_eq!(retired["gone"], "field_archived", "{retired}");
    assert_eq!(retired["stale"], true, "{retired}");
    assert!(retired["current_version"].is_string(), "{retired}");

    let mut save = json!({
        "operation": "save",
        "expected_revision": revision,
        "expected_change_count": 2,
        "request_id": "save-after-retiring-peers"
    });
    assert_error(&f.work(save.clone()), "stale_base");
    set_peers_lifecycle(&mut f, "active");
    let restored = f.work(json!({"operation":"get"}));
    assert_ok(&restored);
    let entries = restored["data"]["overlay"].as_array().unwrap();
    assert_eq!(entries.len(), 2);
    assert!(entries.iter().all(|entry| entry.get("gone").is_none()));
    set_peers_lifecycle(&mut f, "retired");
    save["confirmed_stale"] = json!([{
        "model_id": "item",
        "record_id": RECORD,
        "field_id": "peers",
        "current_version": retired["current_version"],
        "gone": "field_archived"
    }]);
    let saved = f.work(save);
    assert_ok(&saved);
    f.approve_saved(&saved);
    let current = data(
        &mut f,
        json!({
            "where": [{"field": "$id", "op": "eq", "value": RECORD}]
        }),
    );
    assert_eq!(current[0]["values"]["score"]["value"], "12", "{current}");
}

fn set_peers_lifecycle(f: &mut Fixture, lifecycle: &str) {
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client
        .execute(
            "update schema_revision set schema=jsonb_set(schema,
         '{models,0,many_relations,0,lifecycle}',to_jsonb($1::text))",
            &[&lifecycle],
        )
        .unwrap();
    f.actor("human");
}

#[test]
fn retired_list_on_a_private_creation_can_be_omitted_without_losing_the_new_record() {
    let Some(mut f) = Fixture::with_peers() else {
        return;
    };
    assert_ok(&f.create());
    let mut initial = fields("human", "9");
    initial["peers"] =
        json!({"type":"relation_list","value":[{"type":"record_id","value":RECORD}]});
    assert_ok(&f.work(stage_create_request(NEW, initial, 1, "new")));
    set_peers_lifecycle(&mut f, "retired");
    let mut save = save_creations_request(2, "save");
    assert_error(&f.work(save.clone()), "stale_base");
    save["confirmed_stale"] = json!([{"model_id":"item","record_id":NEW,"field_id":"peers",
        "current_version":null,"gone":"field_archived"}]);
    let saved = f.work(save);
    assert_ok(&saved);
    f.approve_saved(&saved);
    let result = data(
        &mut f,
        json!({"select":["score"],"where":[{"field":"$id","op":"eq","value":NEW}]}),
    );
    assert_eq!(result[0]["values"]["score"]["value"], "9", "{result}");
}
#[test]
fn creation_warning_tracks_access_without_disclosing_hidden_rows() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(
        NEW,
        fields("human", "7"),
        1,
        "visible",
    )));
    seed_creation(&mut f, HIDDEN, fields("other", "87654321"));
    let header = json!({"operation":"get","overlay":false,"include_creations":true});
    for (role, blocked) in [("reader", true), ("drafter", false), ("reader", true)] {
        f.client
            .batch_execute("reset session authorization")
            .unwrap();
        f.client.execute("update kernel_actor_membership set role=$1 where principal_name=$2::text::name and actor_id='human'", &[&role,&f.principal]).unwrap();
        f.actor("human");
        let result = f.work(header.clone());
        assert_ok(&result);
        let data = &result["data"];
        assert_eq!(data["revision"], 2);
        assert_eq!(data["creations"][0]["record_id"], NEW);
        assert_eq!(data.to_string().contains(HIDDEN), !blocked);
        assert!(!data.to_string().contains("87654321"));
        assert_eq!(
            data.get("has_unavailable_creations"),
            blocked.then_some(&Value::Bool(true))
        );
    }
    assert_ok(&f.work(undo_creation_request(HIDDEN, 2, "undo")));
    let result = f.work(header);
    assert_ok(&result);
    assert!(result["data"].get("has_unavailable_creations").is_none());
}

fn creation_thread_request() -> Value {
    json!({"operation":"thread_open","expected_revision":2,"thread_id":"new-score",
        "request_id":"open","anchor":{"model_id":"item","record_id":NEW,"field_id":"score"}})
}

fn comment_on_creation(f: &mut Fixture) -> Value {
    let open = creation_thread_request();
    assert_ok(&f.work(open.clone()));
    let reply = json!({"operation":"thread_reply","expected_revision":3,
        "thread_id":"new-score","request_id":"reply","message":"Check this score"});
    assert_ok(&f.work(reply.clone()));
    assert_ok(&f.work(open));
    reply
}

#[test]
fn private_record_discussion_moves_to_review_on_save() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(
        NEW,
        fields("human", "7"),
        1,
        "create-row",
    )));
    let reply = comment_on_creation(&mut f);
    for overlay in [false, true] {
        let read = f.work(json!({"operation":"get","overlay":overlay}));
        assert_ok(&read);
        let thread = &read["data"]["threads"]["new-score"];
        assert_eq!(thread["anchor"]["record_id"], NEW);
        assert!(thread["anchor"].get("gone").is_none());
        assert!(thread.get("private_creation").is_none());
    }
    let saved = f.work(save_creations_request(4, "save"));
    assert_ok(&saved);
    let id = &saved["data"]["change_set"]["id"];
    let review = f.call(
        "kernel_draft_threads",
        json!({"app_id":APP,"customer_id":CUSTOMER,"operation":"get","change_set_id":id}),
    );
    assert_ok(&review);
    assert_eq!(
        review["data"]["threads"]["new-score"]["anchor"]["record_id"],
        NEW
    );
    let pending = f.work(json!({"operation":"get"}));
    assert_ok(&pending);
    assert_eq!(pending["data"]["threads"], json!({}));
    assert_error(&f.work(reply), "record_target_missing");
    f.approve_saved(&saved);
    let published = f.work(json!({"operation":"get"}));
    assert_ok(&published);
    assert_eq!(
        published["data"]["threads"]["new-score"]["anchor"]["record_id"],
        NEW
    );
}

#[test]
fn private_record_discussion_requires_confirmation_and_never_follows_reused_ids() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(
        NEW,
        fields("human", "7"),
        1,
        "create-row",
    )));
    comment_on_creation(&mut f);
    let mut undo = undo_creation_request(NEW, 4, "undo");
    assert_error(&f.work(undo.clone()), "revision_conflict");
    undo["discard_comments"] = json!(true);
    assert_ok(&f.work(undo.clone()));
    assert_ok(&f.work(undo));
    assert_ok(&f.work(stage_create_request(NEW, fields("human", "31"), 5, "again")));
    let mut reopen = creation_thread_request();
    assert_error(&f.work(reopen.clone()), "revision_conflict");
    reopen["expected_revision"] = json!(6);
    reopen["request_id"] = json!("another-open");
    assert_error(&f.work(reopen.clone()), "revision_conflict");
    let read = f.work(json!({"operation":"get"}));
    assert_ok(&read);
    assert_eq!(read["data"]["threads"], json!({}));
    reopen["thread_id"] = json!("another-thread");
    assert_ok(&f.work(reopen));
    assert_error(&f.work(creation_thread_request()), "revision_conflict");
}

#[test]
fn private_record_discussion_rechecks_field_visibility_for_read_reply_retry_and_undo() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(
        NEW,
        fields("human", "7"),
        1,
        "create-row",
    )));
    let reply = comment_on_creation(&mut f);
    f.client.batch_execute("reset session authorization; update kernel_actor_membership set role='reader' where actor_id='human'").unwrap();
    f.actor("human");
    let header = f.work(json!({"operation":"get","overlay":false}));
    assert_ok(&header);
    assert_eq!(header["data"]["threads"], json!({}));
    assert_error(&f.work(reply.clone()), "record_target_missing");
    let mut fresh = reply;
    fresh["request_id"] = json!("later");
    fresh["expected_revision"] = json!(4);
    assert_error(&f.work(fresh), "record_target_missing");
    let mut undo = undo_creation_request(NEW, 4, "undo");
    undo["discard_comments"] = json!(true);
    assert_error(&f.work(undo), "authorization_denied");
}

#[test]
fn private_record_discussion_preserves_human_replies_on_agent_undo() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    f.actor("agent");
    assert_ok(&f.work(stage_create_request(
        NEW,
        fields("human", "7"),
        1,
        "create-row",
    )));
    f.actor("human");
    comment_on_creation(&mut f);
    f.actor("agent");
    let mut undo = undo_creation_request(NEW, 4, "undo");
    undo["discard_comments"] = json!(true);
    assert_error(&f.work(undo), "authorization_denied");
}

#[test]
fn private_record_discussion_requires_confirmation_for_a_suggestion_without_messages() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(
        NEW,
        fields("human", "7"),
        1,
        "create-row",
    )));
    assert_ok(&f.work(creation_thread_request()));
    assert_ok(&f.work(json!({"operation":"propose","thread_id":"new-score","expected_revision":3,"request_id":"proposal",
        "changes":[{"model_id":"item","record_id":RECORD,"field_id":"score","value":{"type":"number","value":"18"}}]})));
    let mut undo = undo_creation_request(NEW, 4, "undo");
    assert_error(&f.work(undo.clone()), "revision_conflict");
    undo["discard_comments"] = json!(true);
    assert_ok(&f.work(undo));
}

fn discard_unavailable(revision: i64, visible: Value) -> Value {
    json!({"operation":"discard_unavailable_creations","expected_revision":revision,
        "request_id":"discard-unavailable","visible_creations":visible})
}

#[test]
fn discard_unavailable_keeps_visible_work_and_requires_the_reviewed_snapshot() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    seed_creation(&mut f, NEW, fields("human", "7"));
    seed_creation(&mut f, HIDDEN, fields("other", "8"));
    let before = stored_work(&mut f);
    let discard = discard_unavailable(1, json!([{"model_id":"item","record_id":NEW}]));
    f.actor("agent");
    assert_error(&f.work(discard.clone()), "authorization_denied");
    f.actor("human");
    assert_error(
        &f.work(discard_unavailable(1, json!([]))),
        "revision_conflict",
    );
    assert_eq!(stored_work(&mut f), before);
    let result = f.work(discard.clone());
    assert_ok(&result);
    assert_eq!(result["data"], json!({"revision":2}));
    assert_eq!(f.work(discard), result);
    let header = f.work(json!({"operation":"get","overlay":false,"include_creations":true}));
    assert_eq!(header["data"]["creations"][0]["record_id"], NEW);
    assert!(header["data"].get("has_unavailable_creations").is_none());
    assert_ok(&f.work(save_creations_request(2, "save-visible")));
}

#[test]
fn discard_unavailable_rolls_back_for_links_and_preserves_private_comments() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    assert_ok(&f.work(stage_create_request(NEW, fields("human", "7"), 1, "new")));
    comment_on_creation(&mut f);
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client
        .execute(
            "update work_session_record set value='{\"type\":\"text\",\"value\":\"other\"}'
         where record_id=$1::text::uuid and field_id='owner'",
            &[&NEW],
        )
        .unwrap();
    f.actor("human");
    let before = stored_work(&mut f);
    let blocked = f.work(discard_unavailable(4, json!([])));
    assert_error(&blocked, "revision_conflict");
    assert_eq!(
        blocked["error"]["message"],
        "Restore access to comments before removing unavailable records."
    );
    assert_eq!(stored_work(&mut f), before);

    let Some(mut linked) = Fixture::new() else {
        return;
    };
    assert_ok(&linked.create());
    seed_creation(&mut linked, HIDDEN, fields("other", "8"));
    let mut candidate = fields("human", "7");
    candidate["parent"] = creation_link(HIDDEN);
    seed_creation(&mut linked, NEW, candidate);
    let before = stored_work(&mut linked);
    let discard = discard_unavailable(1, json!([{"model_id":"item","record_id":NEW}]));
    assert_error(&linked.work(discard), "revision_conflict");
    assert_eq!(stored_work(&mut linked), before);
}
