//! Generated SQL enforcement of composite `unique_together` sets: direct
//! mainline apply, dry run, draft approval, revert reopen, concurrent writers,
//! lookups, installer readiness, and the unchanged single-field contract.

use support::connect_postgres;
mod support;
use postgres::Client;
use schema_compiler::{
    compile_manifest_json, compile_sql_artifact_manifest, render_sql_artifact_bundle,
    SqlArtifactKind,
};
use serde_json::{json, Value};
use support::trusted_human;
use uuid::Uuid;

const APP: &str = "unique_sets";
const SET_INDEX: &str = "ioi_deal_version_ioi_deal_live_unique_set_idx";

fn fixture() -> Value {
    json!({
        "app_id":APP, "customer_id":"tenant_a", "version":"unique-sets-v1",
        "models":[
            {"id":"ioi","kind":"entity","label":"IOI","fields":[
                {"id":"name","label":"Name","type":"text","required":true}
            ]},
            {"id":"deal","kind":"entity","label":"Deal","fields":[
                {"id":"name","label":"Name","type":"text","required":true}
            ]},
            {"id":"ioi_deal","kind":"entity","label":"IOI deal","fields":[
                {"id":"ioi","label":"IOI","type":"relation","target_model":"ioi","required":true},
                {"id":"deal","label":"Deal","type":"relation","target_model":"deal","required":true},
                {"id":"note","label":"Note","type":"text"}
            ],"unique_together":[["ioi","deal"]]},
            {"id":"reporting_line","kind":"entity","label":"Reporting line","fields":[
                {"id":"employee","label":"Employee","type":"relation","target_model":"ioi"},
                {"id":"position","label":"Position","type":"relation","target_model":"deal"},
                {"id":"manager","label":"Manager","type":"relation","target_model":"ioi"}
            ],"unique_together":[["employee","position","manager"]]},
            {"id":"company","kind":"entity","label":"Company","fields":[
                {"id":"name","label":"Name","type":"text","required":true,"is_unique":true},
                {"id":"country","label":"Country","type":"iso_country"},
                {"id":"code","label":"Code","type":"text"}
            ],"unique_together":[["country","code"]]},
            {"id":"region","kind":"lookup","label":"Region","display_field_id":"name",
             "management":"tenant_managed","fields":[
                {"id":"name","label":"Name","type":"text","required":true},
                {"id":"country","label":"Country","type":"iso_country","management":"tenant_managed"},
                {"id":"code","label":"Code","type":"text","management":"tenant_managed"},
                {"id":"rank","label":"Rank","type":"number","management":"tenant_managed"},
                {"id":"alias","label":"Alias","type":"text","management":"tenant_managed"}
            ],"unique_together":[["country","code"],["country","rank"]]}
        ]
    })
}

struct Harness {
    url: String,
    client: Client,
    name: String,
    schema: Value,
    revision: i64,
}

impl Harness {
    fn new() -> Option<Self> {
        Self::with_manifest(fixture())
    }

    fn with_manifest(manifest: Value) -> Option<Self> {
        let url = match std::env::var("KERNEL_TEST_DATABASE_URL") {
            Ok(url) => url,
            Err(std::env::VarError::NotPresent) => {
                eprintln!("skipping unique_together runtime: KERNEL_TEST_DATABASE_URL is absent");
                return None;
            }
            Err(error) => panic!("KERNEL_TEST_DATABASE_URL is invalid: {error}"),
        };
        let mut client = connect_postgres(&url).unwrap();
        let name = format!("unique_sets_{}", Uuid::new_v4().simple());
        client
            .batch_execute(&format!("create schema {name}; set search_path to {name}"))
            .unwrap();
        trusted_human::before_install(&mut client);
        let compiled = compile_manifest_json(&manifest.to_string()).unwrap();
        let schema = serde_json::to_value(&compiled.schema).unwrap();
        let bundle = render_sql_artifact_bundle(&compile_sql_artifact_manifest(&compiled).unwrap());
        client.batch_execute(&bundle).unwrap();
        let mut h = Self {
            url,
            client,
            name,
            schema,
            revision: 0,
        };
        let prepared = h.call(
            "kernel_prepare_schema_revision",
            h.prepare_request("app_base"),
        );
        assert_eq!(prepared["ok"], true, "{prepared}");
        h.revision = prepared["data"]["schema_revision_id"].as_i64().unwrap();
        let ready = h.ready(h.revision, "2");
        assert_eq!(ready["ok"], true, "{ready}");
        let activated = h.call(
            "kernel_activate_app_base_schema_revision",
            json!({
                "app_id":APP,"release_id":"unique-sets-v1","base_artifact_hash":"2".repeat(64),
                "targets":[{"customer_id":"tenant_a","schema_revision_id":h.revision,"effective_artifact_hash":"2".repeat(64),"expected_active_effective_hash":null}]
            }),
        );
        assert_eq!(activated["ok"], true, "{activated}");
        trusted_human::bind(&mut h.client, APP, "tenant_a", "reviewer");
        Some(h)
    }

    fn prepare_request(&self, activation_kind: &str) -> Value {
        json!({
            "app_id":APP,"customer_id":"tenant_a","version":self.schema["version"],"release_id":"unique-sets-v1",
            "activation_kind":activation_kind,"schema_hash":"1".repeat(64),"base_artifact_hash":"2".repeat(64),
            "effective_artifact_hash":"2".repeat(64),"materialization_plan_hash":"3".repeat(64),
            "expected_active_effective_hash":null,"base_schema":self.schema,"schema":self.schema,
            "customer_overlay":{},"phase_plan":[]
        })
    }

    fn ready(&mut self, revision: i64, effective_hash: &str) -> Value {
        self.call(
            "kernel_validate_schema_revision_readiness",
            json!({
                "app_id":APP,"customer_id":"tenant_a","schema_revision_id":revision,
                "effective_artifact_hash":effective_hash.repeat(64),"materialization_plan_hash":"3".repeat(64),"phase_results":[]
            }),
        )
    }

    fn call(&mut self, operation: &str, input: Value) -> Value {
        self.client
            .query_one(&format!("select {operation}($1::jsonb)"), &[&input])
            .unwrap()
            .get(0)
    }

    fn request(&self, key: &str, mode: &str, writes: Value) -> Value {
        json!({
            "app_id":APP,"customer_id":"tenant_a","schema_revision_id":self.revision,
            "actor_id":"reviewer","source_kind":"test","idempotency_key":key,"mode":mode,"writes":writes
        })
    }

    fn apply(&mut self, key: &str, writes: Value) -> Value {
        let request = self.request(key, "mainline", writes);
        self.call("kernel_apply_change_set", request)
    }

    fn dry_run(&mut self, key: &str, writes: Value) -> Value {
        let request = self.request(key, "mainline", writes);
        self.call("kernel_validate_change_set_dry_run", request)
    }

    fn draft(&mut self, key: &str, writes: Value) -> Value {
        let request = self.request(key, "draft", writes);
        self.call("kernel_apply_change_set", request)
    }

    fn approve(&mut self, draft: &Value) -> Value {
        self.call(
            "kernel_approve_draft_change_set",
            json!({"app_id":APP,"customer_id":"tenant_a","actor_id":"reviewer","change_set_id":draft["data"]["id"]}),
        )
    }

    fn create(&mut self, model: &str, name: &str) -> String {
        let id = new_id();
        let applied = self.apply(
            &format!("create-{id}"),
            json!([{"model_id":model,"new_record_id":id,"effective_start":"2026-01-01",
                    "values":{"name":{"type":"text","value":name}}}]),
        );
        assert_eq!(applied["ok"], true, "{applied}");
        id
    }

    fn live_links(&mut self) -> i64 {
        self.client
            .query_one(
                "select count(*) from ioi_deal_version where stage = 'mainline' and effective_end is null and not tombstones_record",
                &[],
            )
            .unwrap()
            .get(0)
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        support::drop_generated_sql_fixture(&mut self.client, &self.name);
    }
}

fn new_id() -> String {
    Uuid::new_v4().to_string()
}

fn relation(id: &str) -> Value {
    json!({"type":"relation","value":{"type":"record_id","value":id}})
}

fn text(value: &str) -> Value {
    json!({"type":"text","value":value})
}

fn link(id: &str, ioi: &str, deal: &str, start: &str) -> Value {
    json!({"model_id":"ioi_deal","new_record_id":id,"effective_start":start,
           "values":{"ioi":relation(ioi),"deal":relation(deal)}})
}

fn update(model: &str, id: &str, start: &str, values: Value) -> Value {
    json!({"model_id":model,"record_key":{"type":"record_id","value":id},
           "effective_start":start,"values":values})
}

fn tombstone(model: &str, id: &str, start: &str) -> Value {
    json!({"model_id":model,"record_key":{"type":"record_id","value":id},
           "effective_start":start,"tombstones_record":true})
}

/// The composite conflict shape: model, every member field, then each value.
fn conflict(model: &str, fields: &[&str], values: &[&str]) -> Value {
    let mut details = vec![json!({"path":"model","code":"unique_field_conflict","message":model})];
    for field in fields {
        details.push(json!({"path":"field","code":"unique_field_conflict","message":field}));
    }
    for value in values {
        details.push(json!({"path":"value","code":"unique_field_conflict","message":value}));
    }
    json!({"code":"unique_field_conflict","message":"Unique field value already exists","details":details})
}

#[test]
fn create_and_dry_run_reject_a_repeated_live_combination() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let ioi = h.create("ioi", "Fund A");
    let deal = h.create("deal", "Series B");
    let other_deal = h.create("deal", "Series C");
    let first = h.apply("first", json!([link(&new_id(), &ioi, &deal, "2026-02-01")]));
    assert_eq!(first["ok"], true, "{first}");

    let duplicate = json!([link(&new_id(), &ioi, &deal, "2026-03-01")]);
    let expected = conflict("ioi_deal", &["ioi", "deal"], &[&ioi, &deal]);
    let dry_run = h.dry_run("duplicate-dry-run", duplicate.clone());
    assert_eq!(dry_run["ok"], false, "{dry_run}");
    assert_eq!(dry_run["error"], expected);
    let rejected = h.apply("duplicate", duplicate);
    assert_eq!(rejected["ok"], false, "{rejected}");
    assert_eq!(rejected["error"], expected);

    // One shared member is not a repeated combination.
    let distinct = h.apply(
        "distinct",
        json!([link(&new_id(), &ioi, &other_deal, "2026-03-01")]),
    );
    assert_eq!(distinct["ok"], true, "{distinct}");

    // Two writes in one change set may not admit the same pair either.
    let fresh_ioi = h.create("ioi", "Fund B");
    let pair = h.apply(
        "same-change-set",
        json!([
            link(&new_id(), &fresh_ioi, &deal, "2026-04-01"),
            link(&new_id(), &fresh_ioi, &deal, "2026-04-01")
        ]),
    );
    assert_eq!(pair["error"]["code"], "unique_field_conflict", "{pair}");
    assert_eq!(h.live_links(), 2);
}

#[test]
fn updates_into_a_taken_combination_are_rejected_but_self_updates_are_not() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let ioi = h.create("ioi", "Fund A");
    let deal = h.create("deal", "Series B");
    let other_deal = h.create("deal", "Series C");
    let first = new_id();
    let second = new_id();
    let created = h.apply(
        "pair",
        json!([
            link(&first, &ioi, &deal, "2026-02-01"),
            link(&second, &ioi, &other_deal, "2026-02-01")
        ]),
    );
    assert_eq!(created["ok"], true, "{created}");

    // Changing another member re-checks the full planned combination.
    let moved = h.apply(
        "move-into-taken",
        json!([update(
            "ioi_deal",
            &second,
            "2026-03-01",
            json!({"deal":relation(&deal)})
        )]),
    );
    assert_eq!(
        moved["error"],
        conflict("ioi_deal", &["ioi", "deal"], &[&ioi, &deal])
    );

    // A record never conflicts with its own predecessor version.
    let noted = h.apply(
        "note-only",
        json!([update(
            "ioi_deal",
            &first,
            "2026-03-01",
            json!({"note":text("lead")})
        )]),
    );
    assert_eq!(noted["ok"], true, "{noted}");
}

#[test]
fn closed_and_tombstoned_rows_do_not_reserve_a_combination() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let ioi = h.create("ioi", "Fund A");
    let deal = h.create("deal", "Series B");
    let other_deal = h.create("deal", "Series C");
    let moved = new_id();
    let removed = new_id();
    assert_eq!(
        h.apply("moved", json!([link(&moved, &ioi, &deal, "2026-02-01")]))["ok"],
        true
    );
    // The first version closes when the record moves to another deal, so
    // only the historical row still holds (ioi, deal).
    let relinked = h.apply(
        "relink",
        json!([update(
            "ioi_deal",
            &moved,
            "2026-03-01",
            json!({"deal":relation(&other_deal)})
        )]),
    );
    assert_eq!(relinked["ok"], true, "{relinked}");
    assert_eq!(
        h.apply(
            "reuse-closed",
            json!([link(&removed, &ioi, &deal, "2026-04-01")])
        )["ok"],
        true
    );

    // A tombstoned record is not live and frees its combination.
    let deleted = h.apply(
        "delete",
        json!([tombstone("ioi_deal", &removed, "2026-05-01")]),
    );
    assert_eq!(deleted["ok"], true, "{deleted}");
    let reused = h.apply(
        "reuse-tombstoned",
        json!([link(&new_id(), &ioi, &deal, "2026-06-01")]),
    );
    assert_eq!(reused["ok"], true, "{reused}");
}

#[test]
fn rows_missing_any_member_are_not_constrained() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let employee = h.create("ioi", "Ada");
    let manager = h.create("ioi", "Grace");
    let position = h.create("deal", "Engineer");
    let line = |id: &str, manager: Option<&str>| {
        let mut values = json!({"employee":relation(&employee),"position":relation(&position)});
        if let Some(manager) = manager {
            values["manager"] = relation(manager);
        }
        json!({"model_id":"reporting_line","new_record_id":id,"effective_start":"2026-02-01","values":values})
    };
    // Null manager: the three-way set does not apply, like a null unique field.
    for key in ["open-a", "open-b"] {
        let applied = h.apply(key, json!([line(&new_id(), None)]));
        assert_eq!(applied["ok"], true, "{applied}");
    }
    assert_eq!(
        h.apply("managed", json!([line(&new_id(), Some(&manager))]))["ok"],
        true
    );
    let repeated = h.apply("managed-again", json!([line(&new_id(), Some(&manager))]));
    assert_eq!(
        repeated["error"],
        conflict(
            "reporting_line",
            &["employee", "position", "manager"],
            &[&employee, &position, &manager]
        )
    );
}

fn item_harness() -> Option<Harness> {
    Harness::with_manifest(json!({
        "app_id":APP, "customer_id":"tenant_a", "version":"unique-sets-v1",
        "models":[
            {"id":"item","kind":"entity","label":"Item","fields":[
                {"id":"name","label":"Name","type":"text","is_unique":true},
                {"id":"group","label":"Group","type":"text"},
                {"id":"label","label":"Label","type":"text"}
            ],"unique_together":[["group","label"]]},
            {"id":"note","kind":"entity","label":"Note","fields":[
                {"id":"name","label":"Name","type":"text","is_unique":true}
            ]}
        ]
    }))
}

fn item_values(name: &str, label: &str) -> Value {
    json!({"name":text(name),"group":text("Shared group"),"label":text(label)})
}

#[test]
fn large_approval_with_single_and_composite_keys_is_atomic() {
    let Some(mut h) = item_harness() else {
        return;
    };
    let writes = |has_conflict| {
        let id_base = if has_conflict { 1000 } else { 2000 };
        let mut items: Vec<_> = (0..350)
            .map(|index| {
                let label = match index {
                    0 | 1 => "Missing member".to_string(),
                    349 if has_conflict => "Label 348".to_string(),
                    _ => format!("Label {index}"),
                };
                let mut values = item_values(&format!("Item {index}"), &label);
                if index < 2 {
                    values.as_object_mut().unwrap().remove("group");
                }
                // Approval validates in record-ID order. Reach the colliding pair last.
                let id = Uuid::from_u128(id_base + index);
                json!({"model_id":"item","new_record_id":id,"effective_start":"2026-01-01","values":values})
            })
            .collect();
        items.push(json!({
            "model_id":"note","new_record_id":new_id(),"effective_start":"2026-01-01",
            "values":{"name":text("Item 2")}
        }));
        items
    };
    // Save both proposals while the mainline is empty. Neither duplicate
    // within a draft nor overlaps between separate drafts block Save.
    let conflict_draft = h.draft("invalid-items", json!(writes(true)));
    assert_eq!(conflict_draft["ok"], true, "{conflict_draft:#}");
    let clean_draft = h.draft("clean-items", json!(writes(false)));
    assert_eq!(clean_draft["ok"], true, "{clean_draft:#}");
    h.client
        .batch_execute("set statement_timeout = '10s'")
        .unwrap();

    let rejected = h.approve(&conflict_draft);
    assert_eq!(
        rejected["error"],
        conflict("item", &["group", "label"], &["Shared group", "Label 348"]),
        "{rejected:#}"
    );
    let approved = h.approve(&clean_draft);
    assert_eq!(approved["ok"], true, "{approved:#}");

    for (draft, status) in [(&conflict_draft, "draft"), (&clean_draft, "mainline")] {
        let id = draft["data"]["id"].as_i64().unwrap();
        let row = h
            .client
            .query_one(
                "select status, applied_order,
                (select count(*) from item_version where change_set_id=$1 and stage=$2),
                (select count(*) from note_version where change_set_id=$1 and stage=$2)
             from change_set where id=$1",
                &[&id, &status],
            )
            .unwrap();
        assert_eq!(row.get::<_, String>(0), status);
        assert_eq!(row.get::<_, Option<i64>>(1).is_some(), status == "mainline");
        assert_eq!(row.get::<_, i64>(2), 350);
        assert_eq!(row.get::<_, i64>(3), 1);
    }
}

#[test]
fn draft_approval_checks_single_keys_in_each_model() {
    let Some(mut h) = item_harness() else {
        return;
    };
    let note = || {
        json!({
            "model_id":"note","new_record_id":new_id(),"effective_start":"2026-01-01",
            "values":{"name":text("Shared name")}
        })
    };
    let draft = h.draft(
        "mixed-single-key-conflict",
        json!([
            {"model_id":"item","new_record_id":new_id(),"effective_start":"2026-01-01",
             "values":item_values("Shared name","Distinct label")},
            note(),
            note()
        ]),
    );
    assert_eq!(draft["ok"], true, "{draft:#}");
    let rejected = h.approve(&draft);
    assert_eq!(
        rejected["error"],
        conflict("note", &["name"], &["Shared name"]),
        "{rejected:#}"
    );
}

#[test]
fn draft_key_matches_on_closed_versions_do_not_block_approval() {
    let Some(mut h) = item_harness() else {
        return;
    };
    let closed_by_draft = h.create("item", "Initial");
    let closed_by_mainline = h.create("item", "Other initial");
    let later = h.apply(
        "later-mainline",
        json!([update(
            "item",
            &closed_by_mainline,
            "2026-05-01",
            item_values("Later", "Later")
        )]),
    );
    assert_eq!(later["ok"], true, "{later:#}");

    let survivor = new_id();
    let draft = h.draft("bounded-matches", json!([
        update("item", &closed_by_draft, "2026-02-01", item_values("Shared", "Shared")),
        update("item", &closed_by_draft, "2026-03-01", item_values("Replacement", "Replacement")),
        update("item", &closed_by_mainline, "2026-02-01", item_values("Shared", "Shared")),
        {"model_id":"item","new_record_id":survivor,"effective_start":"2026-02-01",
         "values":item_values("Shared", "Shared")}
    ]));
    assert_eq!(draft["ok"], true, "{draft:#}");
    let approved = h.approve(&draft);
    assert_eq!(approved["ok"], true, "{approved:#}");
    let live: Uuid = h.client.query_one(
        "select record_id from item_version where stage='mainline' and effective_end is null and name='Shared'",
        &[],
    ).unwrap().get(0);
    assert_eq!(live.to_string(), survivor);
}

#[test]
fn draft_approval_rejects_conflicts_with_mainline_and_within_the_draft() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let ioi = h.create("ioi", "Fund A");
    let deal = h.create("deal", "Series B");
    let other_deal = h.create("deal", "Series C");
    assert_eq!(
        h.apply(
            "mainline",
            json!([link(&new_id(), &ioi, &deal, "2026-02-01")])
        )["ok"],
        true
    );

    // Drafts do not touch mainline; approval validates the promoted rows.
    let draft = h.draft(
        "draft-duplicate",
        json!([link(&new_id(), &ioi, &deal, "2026-03-01")]),
    );
    assert_eq!(draft["ok"], true, "{draft}");
    let approved = h.approve(&draft);
    assert_eq!(
        approved["error"],
        conflict("ioi_deal", &["ioi", "deal"], &[&ioi, &deal]),
        "{approved}"
    );

    let paired = h.draft(
        "draft-pair",
        json!([
            link(&new_id(), &ioi, &other_deal, "2026-03-01"),
            link(&new_id(), &ioi, &other_deal, "2026-03-01")
        ]),
    );
    assert_eq!(paired["ok"], true, "{paired}");
    let approved_pair = h.approve(&paired);
    assert_eq!(
        approved_pair["error"],
        conflict("ioi_deal", &["ioi", "deal"], &[&ioi, &other_deal]),
        "{approved_pair}"
    );
    assert_eq!(h.live_links(), 1);

    let clean = h.draft(
        "draft-clean",
        json!([link(&new_id(), &ioi, &other_deal, "2026-03-01")]),
    );
    assert_eq!(h.approve(&clean)["ok"], true);
    assert_eq!(h.live_links(), 2);
}

#[test]
fn revert_cannot_reopen_a_taken_combination() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let ioi = h.create("ioi", "Fund A");
    let deal = h.create("deal", "Series B");
    let other_deal = h.create("deal", "Series C");
    let first = new_id();
    assert_eq!(
        h.apply("first", json!([link(&first, &ioi, &deal, "2026-02-01")]))["ok"],
        true
    );
    let moved = h.apply(
        "move",
        json!([update(
            "ioi_deal",
            &first,
            "2026-03-01",
            json!({"deal":relation(&other_deal)})
        )]),
    );
    assert_eq!(moved["ok"], true, "{moved}");
    assert_eq!(
        h.apply(
            "second",
            json!([link(&new_id(), &ioi, &deal, "2026-04-01")])
        )["ok"],
        true
    );

    // Reverting the move would reopen (ioi, deal) beside the second link.
    let reverted = h.call(
        "kernel_revert_change_set",
        json!({"app_id":APP,"customer_id":"tenant_a","change_set_id":moved["data"]["id"],
               "actor_id":"reviewer","idempotency_key":"revert-move"}),
    );
    assert_eq!(
        reverted["error"],
        conflict("ioi_deal", &["ioi", "deal"], &[&ioi, &deal]),
        "{reverted}"
    );
    assert_eq!(h.live_links(), 2);
}

#[test]
fn concurrent_writers_hit_the_partial_index_and_report_the_set() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let ioi = h.create("ioi", "Fund A");
    let deal = h.create("deal", "Series B");
    let mut holder = connect_postgres(&h.url).unwrap();
    holder
        .batch_execute(&format!("set search_path to {}; begin", h.name))
        .unwrap();
    trusted_human::select(&mut holder, "reviewer");
    let held: Value = holder
        .query_one(
            "select kernel_apply_change_set($1::jsonb)",
            &[&h.request(
                "held",
                "mainline",
                json!([link(&new_id(), &ioi, &deal, "2026-02-01")]),
            )],
        )
        .unwrap()
        .get(0);
    assert_eq!(held["ok"], true, "{held}");

    let mut contender = connect_postgres(&h.url).unwrap();
    contender
        .batch_execute(&format!("set search_path to {}", h.name))
        .unwrap();
    trusted_human::select(&mut contender, "reviewer");
    let contender_request = h.request(
        "contender",
        "mainline",
        json!([link(&new_id(), &ioi, &deal, "2026-02-01")]),
    );
    let waiting = std::thread::spawn(move || -> Value {
        contender
            .query_one(
                "select kernel_apply_change_set($1::jsonb)",
                &[&contender_request],
            )
            .unwrap()
            .get(0)
    });
    std::thread::sleep(std::time::Duration::from_millis(500));
    assert!(
        !waiting.is_finished(),
        "the contender must wait on the held index entry"
    );
    holder.batch_execute("commit").unwrap();
    let contended = waiting.join().unwrap();
    assert_eq!(contended["ok"], false, "{contended}");
    let expected = conflict("ioi_deal", &["ioi", "deal"], &[&ioi, &deal]);
    // The race surfaces through the partial unique index, whose 23505 maps to
    // the same envelope; the value shows the write's record key.
    assert_eq!(contended["error"]["code"], expected["code"], "{contended}");
    let details = contended["error"]["details"].as_array().unwrap();
    assert_eq!(&details[..3], &expected["details"].as_array().unwrap()[..3]);
    assert_eq!(details.len(), 5, "{contended}");
    assert!(details[3]["message"].as_str().unwrap().contains(&ioi));
    assert!(details[4]["message"].as_str().unwrap().contains(&deal));
    assert_eq!(h.live_links(), 1);
}

#[test]
fn sql_keywords_are_quoted_through_the_generated_runtime() {
    let fields = ["user", "group", "select", "current_user", "session_user"];
    let Some(mut h) = Harness::with_manifest(json!({
        "app_id":APP, "customer_id":"tenant_a", "version":"unique-sets-v1",
        "models":[{"id":"order","kind":"entity","label":"Order","fields":[
            {"id":"user","label":"User","type":"text","required":true},
            {"id":"group","label":"Group","type":"text","required":true},
            {"id":"select","label":"Selection","type":"text","is_unique":true},
            {"id":"current_user","label":"Current user","type":"text"},
            {"id":"session_user","label":"Session user","type":"text"}
        ],"unique_together":[["user","group"]]},
        {"id":"where","kind":"lookup","label":"Location","display_field_id":"user",
         "management":"tenant_managed","fields":[
            {"id":"user","label":"User","type":"text","required":true}
        ]}],
        "authorization":{"roles":[{"id":"fixture"}],"grants":[
            {"role":"fixture","model":"order","operations":["read","create","update","history"],
             "read_fields":["$id","$version","user","group","select","current_user","session_user"],
             "write_fields":fields,"record":{"kind":"actor_equals_field","field":"user"}},
            {"role":"fixture","model":"where","operations":["read","create"],
             "read_fields":["$id","user"],"write_fields":["user"],"record":{"kind":"all"}}
        ]}
    })) else {
        return;
    };
    let id = new_id();
    let order = |id: &str, group: &str, selection: &str| {
        json!([{
            "model_id":"order","new_record_id":id,"effective_start":"2026-02-01",
            "values":{"user":text("reviewer"),"group":text(group),"select":text(selection),
                      "current_user":text("Entered current"),"session_user":text("Entered session")}
        }])
    };
    let first = order(&id, "North", "A");
    let created = h.apply("create", first.clone());
    assert_eq!(created["ok"], true, "{created}");
    let query = |h: &mut Harness, patch: Value| {
        let mut request = json!({
            "app_id":APP,"customer_id":"tenant_a","schema_version":"unique-sets-v1",
            "model_id":"order","as_of":"2026-04-01"
        });
        request
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        let rows = h.call("kernel_data_query", request);
        assert_eq!(rows["ok"], true, "{rows}");
        rows["data"].clone()
    };
    let selected = json!({"select":fields});
    assert_eq!(
        query(&mut h, selected.clone()),
        json!([{"values":first[0]["values"]}])
    );
    trusted_human::bind(&mut h.client, APP, "tenant_a", "other");
    assert_eq!(query(&mut h, selected), json!([]));
    trusted_human::select(&mut h.client, "reviewer");

    // The owner-scoped policy redacts conflicting values from the error.
    let duplicate = h.apply("duplicate", order(&new_id(), "North", "B"));
    assert_eq!(
        duplicate["error"],
        conflict("order", &["user", "group"], &[])
    );
    let same_selection = h.apply("same-selection", order(&new_id(), "South", "A"));
    assert_eq!(same_selection["error"]["code"], "unique_field_conflict");
    let second = h.apply("create-south", order(&new_id(), "South", "B"));
    assert_eq!(second["ok"], true, "{second}");
    assert_eq!(
        query(
            &mut h,
            json!({"select":["group"],"order_by":[{"field":"group","direction":"desc"}]})
        ),
        json!([{"values":{"group":text("South")}},{"values":{"group":text("North")}}])
    );
    for predicate in [
        json!({"where":[{"field":"group","op":"eq","value":"North"}],"select":["group"]}),
        json!({"search":{"query":"nor","fields":["group"]},"select":["group"]}),
    ] {
        assert_eq!(
            query(&mut h, predicate),
            json!([{"values":{"group":text("North")}}])
        );
    }
    assert_eq!(
        query(
            &mut h,
            json!({"kind":"aggregate","group_by":["group"],"metrics":[{"fn":"count"}]})
        )["groups"],
        json!([{"key":["North"],"metrics":["1"]},{"key":["South"],"metrics":["1"]}])
    );

    let updated = h.apply(
        "update",
        json!([update(
            "order",
            &id,
            "2026-03-01",
            json!({"current_user":text("Updated current")})
        )]),
    );
    assert_eq!(updated["ok"], true, "{updated}");
    let read_users = |h: &mut Harness, pending: bool| {
        query(
            h,
            json!({"select":fields,"where":[{"field":"group","op":"eq","value":"North"}],
                        "include_pending_drafts":pending}),
        )[0]["values"]
            .clone()
    };
    let mut current = first[0]["values"].clone();
    current["current_user"] = text("Updated current");
    assert_eq!(read_users(&mut h, false), current);

    let session_id = new_id();
    let work = |h: &mut Harness, patch: Value| {
        let mut request = json!({"app_id":APP,"customer_id":"tenant_a",
            "schema_version":"unique-sets-v1","session_id":session_id});
        request
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        let result = h.call("kernel_work_session", request);
        assert_eq!(result["ok"], true, "{result}");
        result["data"].clone()
    };
    work(
        &mut h,
        json!({"operation":"create","expected_revision":0,"request_id":"create",
        "title":"Check staged order","as_of":"2026-04-01"}),
    );
    let staged = work(
        &mut h,
        json!({"operation":"stage","changes":[
            {"model_id":"order","record_id":id,"field_id":"session_user","value":text("Staged session")}
        ]}),
    );
    assert_eq!(
        staged["entries"][0]["baseline"],
        text("Entered session"),
        "{staged}"
    );
    let saved = work(
        &mut h,
        json!({"operation":"save","expected_revision":staged["revision"],
        "request_id":"save"}),
    );
    let draft_id = &saved["change_set"]["id"];
    let mut pending = current.clone();
    pending["session_user"] = text("Staged session");
    assert_eq!(read_users(&mut h, false), current);
    assert_eq!(read_users(&mut h, true), pending);
    let approved = h.call(
        "kernel_approve_draft_change_set",
        json!({"app_id":APP,"customer_id":"tenant_a","change_set_id":draft_id,"actor_id":"reviewer"}),
    );
    assert_eq!(approved["ok"], true, "{approved}");
    assert_eq!(read_users(&mut h, false), pending);

    let reverted = h.call(
        "kernel_revert_change_set",
        json!({
            "app_id":APP,"customer_id":"tenant_a","change_set_id":saved["change_set"]["id"],
            "actor_id":"reviewer","idempotency_key":"revert-approval"
        }),
    );
    assert_eq!(reverted["ok"], true, "{reverted}");
    assert_eq!(read_users(&mut h, false), current);
    let history = h.call("kernel_field_history", json!({
        "app_id":APP,"customer_id":"tenant_a","model_id":"order","record_id":id,"field_id":"session_user"
    }));
    assert_eq!(history["ok"], true, "{history}");
    assert_eq!(
        history["data"][0]["value"],
        text("Entered session"),
        "{history}"
    );
    assert_eq!(
        history["data"][2]["value"],
        text("Staged session"),
        "{history}"
    );
    assert_eq!(
        history["data"][2]["reverted_by"], reverted["data"]["id"],
        "{history}"
    );

    let lookup = h.apply(
        "create-lookup",
        json!([{
            "model_id":"where","new_record_id":new_id(),"effective_start":"2026-02-01",
            "values":{"user":text("Lookup value")}
        }]),
    );
    assert_eq!(lookup["ok"], true, "{lookup}");
    assert_eq!(
        query(&mut h, json!({"model_id":"where","select":["user"]})),
        json!([{"values":{"user":text("Lookup value")}}])
    );

    let matching_draft = h.draft(
        "matching-draft-keys",
        json!([
            order(&new_id(), "West", "X")[0],
            order(&new_id(), "West", "Y")[0]
        ]),
    );
    assert_eq!(matching_draft["ok"], true, "{matching_draft:#}");
    let rejected = h.approve(&matching_draft);
    assert_eq!(
        rejected["error"],
        conflict("order", &["user", "group"], &[])
    );
}

#[test]
fn single_field_uniqueness_keeps_its_shape_beside_a_composite_set() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let company = |id: &str, name: &str, country: &str, code: Option<&str>| {
        let mut values = json!({"name":text(name),"country":text(country)});
        if let Some(code) = code {
            values["code"] = text(code);
        }
        json!({"model_id":"company","new_record_id":id,"effective_start":"2026-02-01","values":values})
    };
    assert_eq!(
        h.apply(
            "acme",
            json!([company(&new_id(), "Acme", "US", Some("A1"))])
        )["ok"],
        true
    );
    let same_name = h.apply(
        "same-name",
        json!([company(&new_id(), "Acme", "GB", Some("B2"))]),
    );
    assert_eq!(
        same_name["error"],
        json!({"code":"unique_field_conflict","message":"Unique field value already exists","details":[
            {"path":"model","code":"unique_field_conflict","message":"company"},
            {"path":"field","code":"unique_field_conflict","message":"name"},
            {"path":"value","code":"unique_field_conflict","message":"Acme"}
        ]})
    );
    let same_code = h.apply(
        "same-code",
        json!([company(&new_id(), "Beta", "US", Some("A1"))]),
    );
    assert_eq!(
        same_code["error"],
        conflict("company", &["country", "code"], &["US", "A1"])
    );
    assert_eq!(
        h.apply(
            "other-country",
            json!([company(&new_id(), "Gamma", "GB", Some("A1"))])
        )["ok"],
        true
    );
    assert_eq!(
        h.apply("no-code", json!([company(&new_id(), "Delta", "US", None)]))["ok"],
        true
    );
}

#[test]
fn lookup_models_enforce_composite_sets_with_expression_index() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let region = |id: &str, name: &str, code: Option<&str>| {
        let mut values = json!({"name":text(name),"country":text("US")});
        if let Some(code) = code {
            values["code"] = text(code);
        }
        json!({"model_id":"region","new_record_id":id,"effective_start":"2026-02-01","values":values})
    };
    let first = h.apply("west", json!([region(&new_id(), "West", Some("W"))]));
    assert_eq!(first["ok"], true, "{first}");
    let repeated = h.apply(
        "west-again",
        json!([region(&new_id(), "Western", Some("W"))]),
    );
    assert_eq!(
        repeated["error"],
        conflict("region", &["country", "code"], &["US", "W"])
    );
    for key in ["open-a", "open-b"] {
        let open = h.apply(key, json!([region(&new_id(), key, None)]));
        assert_eq!(open["ok"], true, "{open}");
    }
    // Numeric members on lookup models compare numerically ("1" == "1.0").
    let num_first = h.apply(
        "rank-one",
        json!([{"model_id":"region","new_record_id":new_id(),"effective_start":"2026-02-01",
                "values":{"name":text("Rank 1"),"country":text("US"),"rank":{"type":"number","value":"1"}}}]),
    );
    assert_eq!(num_first["ok"], true, "{num_first}");
    let num_dup = h.apply(
        "rank-one-point-zero",
        json!([{"model_id":"region","new_record_id":new_id(),"effective_start":"2026-02-01",
                "values":{"name":text("Rank 1.0"),"country":text("US"),"rank":{"type":"number","value":"1.0"}}}]),
    );
    assert_eq!(
        num_dup["error"],
        conflict("region", &["country", "rank"], &["US", "1.0"])
    );
}

#[test]
fn draft_lookup_composite_groups_numeric_values_by_value() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let region = |id, rank: &str| {
        json!({
            "model_id":"region","new_record_id":Uuid::from_u128(id),"effective_start":"2026-02-01",
            "values":{"name":text(&format!("Value {id}")),"country":text("US"),
                      "rank":{"type":"number","value":rank}}
        })
    };
    let draft = h.draft("duplicate-rank", json!([region(1, "1"), region(2, "1.0")]));
    assert_eq!(draft["ok"], true, "{draft:#}");
    let id = draft["data"]["id"].as_i64().unwrap();
    let rows = h.client.query(
        "select values->'rank'->>'value' from lookup_version where change_set_id=$1 order by record_id",
        &[&id],
    ).unwrap();
    let values: Vec<String> = rows.iter().map(|row| row.get(0)).collect();
    assert_eq!(values, ["1", "1.0"]);
    let approved = h.approve(&draft);
    assert_eq!(
        approved["error"],
        conflict("region", &["country", "rank"], &["US", "1"]),
        "{approved:#}"
    );
    let pending: i64 = h
        .client
        .query_one(
            "select count(*) from lookup_version where change_set_id=$1 and stage='draft'",
            &[&id],
        )
        .unwrap()
        .get(0);
    assert_eq!(pending, 2);
}

#[test]
fn materialization_validation_fails_loudly_on_missing_or_duplicated_sets() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let validated = h.call(
        "kernel_validate_materialized_schema_revision",
        json!({"schema":h.schema,"expected_schema_hash":"1".repeat(64)}),
    );
    assert_eq!(validated["ok"], true, "{validated}");
    let admin_drift = |client: &mut Client, schema: &Value| -> Option<Value> {
        client
            .query_one(
                "select kernel_admin_materialization_error($1::jsonb, '{}'::jsonb)",
                &[schema],
            )
            .unwrap()
            .get(0)
    };
    let schema = h.schema.clone();
    assert_eq!(admin_drift(&mut h.client, &schema), None);

    // Simulate rows persisted before the set was declared.
    let ioi = h.create("ioi", "Fund A");
    let deal = h.create("deal", "Series B");
    let other_deal = h.create("deal", "Series C");
    let first = new_id();
    assert_eq!(
        h.apply(
            "pair",
            json!([
                link(&first, &ioi, &deal, "2026-02-01"),
                link(&new_id(), &ioi, &other_deal, "2026-02-01")
            ])
        )["ok"],
        true
    );
    h.client
        .batch_execute(&format!(
            "drop index {SET_INDEX}; update ioi_deal_version set deal = '{deal}' where deal = '{other_deal}'"
        ))
        .unwrap();

    // Installer validation reports the missing index as drift.
    let drifted = h.call(
        "kernel_validate_materialized_schema_revision",
        json!({"schema":h.schema,"expected_schema_hash":"1".repeat(64)}),
    );
    assert_eq!(drifted["ok"], false, "{drifted}");
    assert_eq!(drifted["error"]["code"], "schema_drift", "{drifted}");
    assert!(drifted.to_string().contains(SET_INDEX), "{drifted}");
    assert!(
        drifted
            .to_string()
            .contains("required materialized index is missing"),
        "{drifted}"
    );

    let admin = admin_drift(&mut h.client, &schema).expect("admin drift");
    assert_eq!(admin["error"]["code"], "schema_drift", "{admin}");
    assert!(admin.to_string().contains(SET_INDEX), "{admin}");

    // Recreating the declared index over duplicate live rows fails loudly.
    let compiled = compile_manifest_json(&fixture().to_string()).unwrap();
    let index_sql = compile_sql_artifact_manifest(&compiled)
        .unwrap()
        .artifacts
        .into_iter()
        .find(|artifact| artifact.kind == SqlArtifactKind::Index && artifact.name == SET_INDEX)
        .unwrap()
        .sql;
    let error = h.client.batch_execute(&index_sql).unwrap_err();
    assert_eq!(
        error.code(),
        Some(&postgres::error::SqlState::UNIQUE_VIOLATION),
        "{error}"
    );
}

#[test]
fn tenant_schema_revisions_keep_declared_sets() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let models = h.schema["models"].as_array().unwrap().clone();
    let link_model = models
        .iter()
        .find(|model| model["id"] == "ioi_deal")
        .unwrap();
    let plain_model = models.iter().find(|model| model["id"] == "ioi").unwrap();
    let strip = |client: &mut Client, model: &Value| -> Value {
        client
            .query_one(
                "select kernel_tenant_schema_strip_model($1::jsonb)",
                &[model],
            )
            .unwrap()
            .get(0)
    };
    assert_eq!(
        strip(&mut h.client, link_model)["unique_together"],
        json!([["ioi", "deal"]])
    );
    assert!(strip(&mut h.client, plain_model)
        .get("unique_together")
        .is_none());
}

fn fixture_without_link_sets(customer_id: &str) -> Value {
    let mut manifest = fixture();
    manifest["customer_id"] = json!(customer_id);
    manifest["models"][2]
        .as_object_mut()
        .unwrap()
        .remove("unique_together");
    manifest
}

fn index_exists(client: &mut Client, name: &str) -> bool {
    client
        .query_one(
            "select exists(select 1 from pg_class where relkind = 'i' and relname = $1 and relnamespace = current_schema()::regnamespace)",
            &[&name],
        )
        .unwrap()
        .get(0)
}

fn reconciliation(manifest: Value) -> String {
    let compiled = compile_manifest_json(&manifest.to_string()).unwrap();
    compile_sql_artifact_manifest(&compiled)
        .unwrap()
        .artifacts
        .into_iter()
        .find(|artifact| {
            artifact
                .name
                .starts_with("kernel_retired_field_artifact_reconciliation.")
        })
        .unwrap()
        .sql
}

#[test]
fn reconciliation_drops_only_undeclared_composite_indexes() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    // Re-reconciling the declared schema keeps every unique index.
    h.client.batch_execute(&reconciliation(fixture())).unwrap();
    assert!(index_exists(&mut h.client, SET_INDEX));
    assert!(index_exists(
        &mut h.client,
        "company_version_country_code_live_unique_set_idx"
    ));

    // A successor that no longer declares the link set drops only that index.
    h.client
        .batch_execute(&reconciliation(fixture_without_link_sets("tenant_a")))
        .unwrap();
    assert!(!index_exists(&mut h.client, SET_INDEX));
    assert!(index_exists(
        &mut h.client,
        "company_version_country_code_live_unique_set_idx"
    ));
    assert!(index_exists(
        &mut h.client,
        "company_version_name_live_unique_idx"
    ));
}

#[test]
fn reconciliation_and_drift_check_handle_hash_truncated_composite_index_names() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let long_index: String = h
        .client
        .query_one(
            "select kernel_physical_identifier('reporting_line_version_employee_position_manager_live_unique_set_idx')",
            &[],
        )
        .unwrap()
        .get(0);
    assert_eq!(
        long_index.len(),
        63,
        "expected 63-byte hash-truncated name: {long_index}"
    );
    assert!(
        !long_index.ends_with("_live_unique_set_idx"),
        "truncated name must not end with _live_unique_set_idx: {long_index}"
    );
    assert!(index_exists(&mut h.client, &long_index));

    // Installer and admin drift validation must both agree on the hash-truncated index name.
    let validation = h.call(
        "kernel_validate_materialized_schema_revision",
        json!({"schema": h.schema, "expected_schema_hash": "1".repeat(64)}),
    );
    assert_eq!(validation["ok"], true, "{validation}");
    let admin_drift: Option<Value> = h
        .client
        .query_one(
            "select kernel_admin_materialization_error($1::jsonb, '{}'::jsonb)",
            &[&h.schema],
        )
        .unwrap()
        .get(0);
    assert_eq!(admin_drift, None);

    let reconciliation = |manifest: Value| {
        let compiled = compile_manifest_json(&manifest.to_string()).unwrap();
        compile_sql_artifact_manifest(&compiled)
            .unwrap()
            .artifacts
            .into_iter()
            .find(|artifact| {
                artifact
                    .name
                    .starts_with("kernel_retired_field_artifact_reconciliation.")
            })
            .unwrap()
            .sql
    };

    // Re-reconciling the declared schema keeps the hash-truncated composite index.
    h.client.batch_execute(&reconciliation(fixture())).unwrap();
    assert!(index_exists(&mut h.client, &long_index));

    // Removing the set from reporting_line drops the hash-truncated index while
    // preserving unrelated composite and single-field unique indexes.
    let mut without_reporting_set = fixture();
    for model in without_reporting_set["models"].as_array_mut().unwrap() {
        if model["id"] == "reporting_line" {
            model.as_object_mut().unwrap().remove("unique_together");
        }
    }
    h.client
        .batch_execute(&reconciliation(without_reporting_set))
        .unwrap();
    assert!(!index_exists(&mut h.client, &long_index));
    assert!(index_exists(&mut h.client, SET_INDEX));
    assert!(index_exists(
        &mut h.client,
        "company_version_name_live_unique_idx"
    ));
}

#[test]
fn sibling_tenants_must_share_composite_sets_on_shared_tables() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let schema_for = |manifest: Value| {
        serde_json::to_value(compile_manifest_json(&manifest.to_string()).unwrap().schema).unwrap()
    };
    let mut same = fixture();
    same["customer_id"] = json!("tenant_b");
    let compatible = h.call("kernel_preflight_schema_materialization", schema_for(same));
    assert_eq!(compatible["ok"], true, "{compatible}");

    let drifted = h.call(
        "kernel_preflight_schema_materialization",
        schema_for(fixture_without_link_sets("tenant_b")),
    );
    assert_eq!(drifted["ok"], false, "{drifted}");
    assert_eq!(drifted["error"]["code"], "schema_drift", "{drifted}");
    assert!(
        drifted.to_string().contains("unique field sets differ"),
        "{drifted}"
    );
}

#[test]
fn blank_text_members_are_rejected_like_blank_unique_text() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let company = |id: &str, name: &str, code: &str| {
        json!({"model_id":"company","new_record_id":id,"effective_start":"2026-02-01",
               "values":{"name":text(name),"country":text("US"),"code":text(code)}})
    };
    for key in ["blank-apply", "blank-dry-run", "blank-draft"] {
        let writes = json!([company(&new_id(), key, "  ")]);
        let rejected = match key {
            "blank-dry-run" => h.dry_run(key, writes),
            "blank-draft" => h.draft(key, writes),
            _ => h.apply(key, writes),
        };
        assert_eq!(rejected["ok"], false, "{key}: {rejected}");
        assert!(
            rejected.to_string().contains("blank_unique_text_value"),
            "{key}: {rejected}"
        );
    }
    // The same blank check applies to lookup set members.
    let blank_region = h.apply(
        "blank-region",
        json!([{"model_id":"region","new_record_id":new_id(),"effective_start":"2026-02-01",
                "values":{"name":text("West"),"code":text("")}}]),
    );
    assert!(
        blank_region.to_string().contains("blank_unique_text_value"),
        "{blank_region}"
    );
    // Non-blank members and blank text outside any set are still accepted.
    assert_eq!(
        h.apply("filled", json!([company(&new_id(), "Acme", "A1")]))["ok"],
        true
    );
    let blank_alias = h.apply(
        "blank-alias",
        json!([{"model_id":"region","new_record_id":new_id(),"effective_start":"2026-02-01",
                "values":{"name":text("East"),"alias":text(" ")}}]),
    );
    assert_eq!(blank_alias["ok"], true, "{blank_alias}");
}

#[test]
fn tenants_cannot_retire_a_field_that_belongs_to_a_set() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let revision = h.revision;
    let request = |key: &str, field: &str| {
        json!({
            "app_id":APP,"customer_id":"tenant_a","actor_id":"reviewer","reason":key,"idempotency_key":key,
            "expected_revision_id":revision,"expected_effective_hash":"2".repeat(64),
            "operations":[{"type":"retire_field","model_id":"region","field_id":field}]
        })
    };
    let blocked_request = request("retire-code", "code");
    let blocked = h.call("kernel_dry_run_tenant_schema_revision", blocked_request);
    assert_eq!(blocked["ok"], false, "{blocked}");
    let detail = &blocked["error"]["details"][0];
    assert_eq!(
        detail["code"], "unique_together_field_retirement",
        "{blocked}"
    );
    let message = detail["message"].as_str().unwrap();
    assert!(message.contains(r#"["country", "code"]"#), "{message}");
    assert!(message.contains("remove the set"), "{message}");

    let allowed_request = request("retire-alias", "alias");
    let allowed = h.call("kernel_dry_run_tenant_schema_revision", allowed_request);
    assert_eq!(allowed["ok"], true, "{allowed}");
}

#[test]
fn lookup_unique_fields_use_typed_values_for_live_and_peer_conflicts() {
    let mut manifest = fixture();
    let region = manifest["models"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|m| m["id"] == "region")
        .unwrap();
    for (field, kind) in [
        ("score", "number"),
        ("moment", "datetime"),
        ("start", "datetime"),
    ] {
        region["fields"].as_array_mut().unwrap().push(json!({
            "id":field,"label":field,"type":kind,"is_unique":field!="start"
        }));
    }
    region["unique_together"]
        .as_array_mut()
        .unwrap()
        .push(json!(["country", "start"]));
    let Some(mut h) = Harness::with_manifest(manifest) else {
        return;
    };
    for (field, kind, first, same, next, equivalent) in [
        ("score", "number", "1", "1.0", "2", "2.00"),
        (
            "moment",
            "datetime",
            "2026-01-01T10:00:00Z",
            "2026-01-01T11:00:00+01:00",
            "2026-01-02T10:00:00Z",
            "2026-01-02T11:00:00+01:00",
        ),
        (
            "start",
            "datetime",
            "2026-01-01T10:00:00Z",
            "2026-01-01T11:00:00+01:00",
            "2026-01-02T10:00:00Z",
            "2026-01-02T11:00:00+01:00",
        ),
    ] {
        let row = |name: &str, value: &str| {
            json!({"model_id":"region","new_record_id":new_id(),"effective_start":"2026-01-01",
            "values":{"name":text(&format!("{field} {name}")),"country":text("US"),(field):{"type":kind,"value":value}}})
        };
        let live = h.apply(&format!("live-{field}"), json!([row("original", first)]));
        assert_eq!(live["ok"], true, "{live}");
        let duplicate = json!([row("duplicate", same)]);
        let draft = h.draft(&format!("draft-{field}"), json!([row("pending", same)]));
        let peers = h.draft(
            &format!("peers-{field}"),
            json!([row("peer", next), row("other", equivalent)]),
        );
        for result in [
            h.dry_run(&format!("dry-{field}"), duplicate.clone()),
            h.apply(&format!("direct-{field}"), duplicate),
            h.approve(&draft),
            h.approve(&peers),
        ] {
            assert_eq!(
                result["error"]["code"], "unique_field_conflict",
                "{field}: {result}"
            );
        }
        let distinct = h.apply(&format!("distinct-{field}"), json!([row("distinct", next)]));
        assert_eq!(distinct["ok"], true, "{distinct}");
        // Bypass the friendly preflight to exercise the index that arbitrates
        // concurrent writers, including a datetime member of a composite key.
        let error = h
            .client
            .execute(
                "update lookup_version set values = jsonb_set(values, array[$1::text,'value'], to_jsonb($2::text)) where change_set_id=$3",
                &[&field, &same, &distinct["data"]["id"].as_i64().unwrap()],
            )
            .unwrap_err();
        assert_eq!(
            error.code(),
            Some(&postgres::error::SqlState::UNIQUE_VIOLATION),
            "{field}: {error}"
        );
    }
    // A successor that removes the typed constraints must release the keys.
    h.client.batch_execute(&reconciliation(fixture())).unwrap();
    for field in ["score", "moment"] {
        let name = format!("region_version_{field}_live_unique_idx");
        assert!(!index_exists(&mut h.client, &name), "{name}");
    }
}

#[test]
fn lookup_index_upgrade_refuses_collisions_without_replacing_the_old_index() {
    let Some(mut h) = Harness::new() else {
        return;
    };
    let first = new_id();
    let second = new_id();
    let row = |id: &str, name: &str, rank: &str| {
        json!({"model_id":"region","new_record_id":id,"effective_start":"2026-01-01",
            "values":{"name":text(name),"rank":{"type":"number","value":rank}}})
    };
    let result = h.apply(
        "legacy",
        json!([row(&first, "West", "1"), row(&second, "East", "1.0")]),
    );
    assert_eq!(result["ok"], true, "{result}");

    // Tightening this same field through a tenant revision must also fail.
    h.client.batch_execute("begin").unwrap();
    let request = json!({
        "app_id":APP,"customer_id":"tenant_a","actor_id":"reviewer",
        "reason":"unique rank","idempotency_key":"unique-rank",
        "expected_revision_id":h.revision,"expected_effective_hash":"2".repeat(64),
        "operations":[{"type":"update_field","model_id":"region","field_id":"rank","is_unique":true}]
    });
    let refused = h.call("kernel_commit_tenant_schema_revision", request);
    h.client.batch_execute("rollback").unwrap();
    assert_eq!(
        refused["error"]["details"][0]["code"], "unique_field_conflicts",
        "{refused}"
    );

    // Reproduce the compiler-owned 0.2 index, which accepted both spellings.
    let name = "region_version_rank_live_unique_idx";
    let legacy = format!(
        "create unique index {name} on lookup_version (app_id, customer_id, ((values->'rank')->'value'))
         where model_id='region' and stage='mainline' and effective_end is null and (values->'rank')->'value' is not null"
    );
    let mut manifest = fixture();
    let region = manifest["models"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|m| m["id"] == "region")
        .unwrap();
    let rank = region["fields"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|f| f["id"] == "rank")
        .unwrap();
    rank["is_unique"] = json!(true);
    let compiled = compile_manifest_json(&manifest.to_string()).unwrap();
    let index = compile_sql_artifact_manifest(&compiled)
        .unwrap()
        .artifacts
        .into_iter()
        .find(|a| a.kind == SqlArtifactKind::Index && a.name == name)
        .unwrap();
    // Drift validation normalizes predicates. Replacement must be stricter:
    // even an index differing only in a model literal is not ours to drop.
    h.client
        .batch_execute(&legacy.replace("'region'", "'Region'"))
        .unwrap();
    let original: u32 = h
        .client
        .query_one("select to_regclass($1)::oid", &[&name])
        .unwrap()
        .get(0);
    h.client.batch_execute(&index.sql).unwrap();
    let retained: u32 = h
        .client
        .query_one("select to_regclass($1)::oid", &[&name])
        .unwrap()
        .get(0);
    assert_eq!(retained, original);
    h.client
        .batch_execute(&format!("drop index {name}; {legacy}"))
        .unwrap();
    let err = h.client.batch_execute(&index.sql).unwrap_err();
    let message = err.as_db_error().unwrap().message();
    for part in ["region.rank", &first, &second, "retry"] {
        assert!(message.contains(part), "{message}");
    }
    let count: i64 = h
        .client
        .query_one(
            "select count(*) from lookup_version where model_id='region' and to_regclass($1) is not null",
            &[&name],
        )
        .unwrap()
        .get(0);
    assert_eq!(count, 2);

    // Correct one live value using a normal write. The old version stays in history.
    let fixed = h.apply(
        "correct",
        json!([{"model_id":"region","record_key":{"type":"record_id","value":second},
        "effective_start":"2026-02-01","values":{"rank":{"type":"number","value":"2"}}}]),
    );
    assert_eq!(fixed["ok"], true, "{fixed}");
    h.client.batch_execute(&index.sql).unwrap();
    h.client.batch_execute(&index.sql).unwrap();
    // Only the index was installed here, not a new active schema revision.
    let error = h
        .client
        .batch_execute(
            "update lookup_version set values = jsonb_set(values, '{rank,value}', '\"1.00\"')
         where values->'rank'->>'value' = '2' and effective_end is null",
        )
        .unwrap_err();
    assert_eq!(
        error.code(),
        Some(&postgres::error::SqlState::UNIQUE_VIOLATION)
    );
}

#[test]
fn populated_legacy_datetime_indexes_upgrade_with_the_full_bundle() {
    let mut manifest = fixture();
    let region = manifest["models"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|m| m["id"] == "region")
        .unwrap();
    region["fields"].as_array_mut().unwrap().extend([
        json!({"id":"moment","label":"Moment","type":"datetime","is_unique":true}),
        json!({"id":"start","label":"Start","type":"datetime"}),
    ]);
    region["unique_together"] = json!([["rank", "start"], ["name", "start"]]);
    let Some(mut h) = Harness::with_manifest(manifest.clone()) else {
        return;
    };
    let compiled = compile_manifest_json(&manifest.to_string()).unwrap();
    let bundle = render_sql_artifact_bundle(&compile_sql_artifact_manifest(&compiled).unwrap());
    let row = |name: &str, rank: &str, start: &str| {
        json!({"model_id":"region","new_record_id":new_id(),"effective_start":"2026-01-01",
            "values":{"name":text(name),"rank":{"type":"number","value":rank},
                      "start":{"type":"datetime","value":start}}})
    };
    let result = h.apply(
        "legacy",
        json!([
            row("West", "1", "2026-01-01T10:00:00Z"),
            row("East", "1.0", "2026-01-02T11:00:00+01:00")
        ]),
    );
    assert_eq!(result["ok"], true, "{result}");

    // Restore the 0.2.1 lookup indexes, including the already numeric composite member.
    h.client.batch_execute("
        drop index region_version_moment_live_unique_idx,
                   region_version_rank_start_live_unique_set_idx,
                   region_version_name_start_live_unique_set_idx;
        drop function kernel_unique_key(text,text);
        create unique index region_version_moment_live_unique_idx on lookup_version
          (app_id, customer_id, ((values->'moment')->'value'))
          where model_id='region' and stage='mainline' and effective_end is null
            and (values->'moment')->'value' is not null;
        create unique index region_version_rank_start_live_unique_set_idx on lookup_version
          (app_id, customer_id, (((values->'rank')->>'value')::numeric), ((values->'start')->'value'))
          where model_id='region' and stage='mainline' and effective_end is null
            and (values->'rank')->'value' is not null and (values->'start')->'value' is not null;
        create unique index region_version_name_start_live_unique_set_idx on lookup_version
          (app_id, customer_id, ((values->'name')->'value'), ((values->'start')->'value'))
          where model_id='region' and stage='mainline' and effective_end is null
            and (values->'name')->'value' is not null and (values->'start')->'value' is not null;
        update lookup_version set values = jsonb_set(values,'{start,value}','\"2026-01-01T11:00:00+01:00\"')
          where values->'name'->>'value' = 'East';
    ").unwrap();
    let records = |client: &mut Client| -> Value {
        client
            .query_one("select jsonb_agg(v order by id) from lookup_version v", &[])
            .unwrap()
            .get(0)
    };
    let before = records(&mut h.client);
    let err = h.client.batch_execute(&bundle).unwrap_err();
    let message = err.as_db_error().unwrap().message();
    assert!(message.contains("region.rank, start"), "{message}");
    h.client.batch_execute("rollback").unwrap();
    assert_eq!(records(&mut h.client), before);
    h.client
        .batch_execute(
            r#"update lookup_version set values = jsonb_set(values,'{rank,value}','"2"')
           where values->'name'->>'value' = 'East'"#,
        )
        .unwrap();
    let corrected = records(&mut h.client);
    h.client.batch_execute(&bundle).unwrap();
    assert_eq!(records(&mut h.client), corrected);
    let validated = h.call(
        "kernel_validate_materialized_schema_revision",
        json!({"schema":h.schema,"expected_schema_hash":"1".repeat(64)}),
    );
    assert_eq!(validated["ok"], true, "{validated}");
}
