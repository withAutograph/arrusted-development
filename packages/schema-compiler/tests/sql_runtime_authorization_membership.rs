mod support;

use std::env;

use postgres::{Client, GenericClient};
use schema_compiler::{
    compile_manifest_json, compile_sql_artifact_manifest, render_sql_artifact_bundle,
};
use serde_json::{json, Value};
use support::{connect_postgres, trusted_human};
use uuid::Uuid;

const APP: &str = "membership_policy_fixture";
const CUSTOMER: &str = "tenant_a";
const VERSION: &str = "membership-v1";
const ORIGINAL: &str = "2001-01-01";
const EDIT: &str = "2001-01-02";
const REVOKE: &str = "2001-01-03";

#[test]
fn membership_requires_the_same_parent_and_a_required_text_actor() {
    for (path, replacement) in [
        ("/models/1/fields/0/target_model", json!("task")),
        ("/models/1/fields/1/required", json!(false)),
        (
            "/authorization/grants/3/record/actor_field",
            json!("project"),
        ),
        (
            "/authorization/grants/3/record/membership_model",
            json!("missing"),
        ),
    ] {
        let mut manifest = membership_manifest();
        *manifest.pointer_mut(path).unwrap() = replacement;
        assert_eq!(
            compile_manifest_json(&manifest.to_string())
                .unwrap_err()
                .code,
            "invalid_authorization_membership",
            "{path}"
        );
    }
}

#[test]
fn self_membership_requires_the_join_to_target_the_granted_model() {
    let mut manifest = project_self_membership_manifest();
    compile_manifest_json(&manifest.to_string()).expect("compile project self-membership");
    manifest["models"][1]["fields"][0]["target_model"] = json!("task");
    manifest["authorization"]["grants"]
        .as_array_mut()
        .unwrap()
        .truncate(1);
    let error = compile_manifest_json(&manifest.to_string()).unwrap_err();
    assert_eq!(error.code, "invalid_authorization_membership");
    assert_eq!(error.path, "authorization.grants[0].record");
}

#[test]
fn published_membership_revocation_rechecks_open_edits_and_retries_on_existing_connections() {
    let database_url = match env::var("KERNEL_TEST_DATABASE_URL") {
        Ok(value) => value,
        Err(env::VarError::NotPresent) => {
            eprintln!("skipping PostgreSQL test: KERNEL_TEST_DATABASE_URL is absent");
            return;
        }
        Err(error) => panic!("read KERNEL_TEST_DATABASE_URL: {error}"),
    };
    let compiled = compile_manifest_json(&membership_manifest().to_string())
        .expect("compile membership policy");
    let bundle = render_sql_artifact_bundle(&compile_sql_artifact_manifest(&compiled).unwrap());
    let mut fixture = Fixture::new(&database_url);
    fixture.install(&bundle, serde_json::to_value(&compiled.schema).unwrap());
    let mut alice = fixture.actor(&database_url, "alice");
    let mut bob = fixture.actor(&database_url, "bob");

    let project_a = Uuid::new_v4();
    let project_b = Uuid::new_v4();
    let alice_in_a = Uuid::new_v4();
    let task_a = Uuid::new_v4();
    let task_b = Uuid::new_v4();
    let movable = Uuid::new_v4();
    let concurrent = Uuid::new_v4();
    let session = Uuid::new_v4();

    ok(apply(
        &mut bob,
        "bob",
        "projects",
        "mainline",
        json!([
            create("project", project_a, ORIGINAL, json!({"name":text("A")})),
            create("project", project_b, ORIGINAL, json!({"name":text("B")})),
        ]),
    ));
    ok(apply(
        &mut bob,
        "bob",
        "members",
        "mainline",
        json!([
            create(
                "project_member",
                alice_in_a,
                EDIT,
                json!({"project":relation(project_a),"user_id":text("alice")})
            ),
            create(
                "project_member",
                Uuid::new_v4(),
                EDIT,
                json!({"project":relation(project_b),"user_id":text("alice")})
            ),
            create(
                "project_member",
                Uuid::new_v4(),
                EDIT,
                json!({"project":relation(project_a),"user_id":text("bob")})
            ),
        ]),
    ));
    ok(apply(
        &mut alice,
        "alice",
        "tasks",
        "mainline",
        json!([
            create(
                "task",
                task_a,
                ORIGINAL,
                json!({"project":relation(project_a),"title":text("A task")})
            ),
            create(
                "task",
                task_b,
                ORIGINAL,
                json!({"project":relation(project_b),"title":text("B task")})
            ),
            create(
                "task",
                movable,
                ORIGINAL,
                json!({"project":relation(project_a),"title":text("Move me")})
            ),
        ]),
    ));

    // Bob can still read both parent records. The task predicate must check
    // membership at both its old and proposed project, in either direction.
    denied(apply(
        &mut bob,
        "bob",
        "denied-destination",
        "mainline",
        json!([update(
            movable,
            EDIT,
            json!({"project":relation(project_b)})
        ),]),
    ));
    denied(apply(
        &mut bob,
        "bob",
        "denied-source",
        "mainline",
        json!([update(task_b, EDIT, json!({"project":relation(project_a)})),]),
    ));
    ok(apply(
        &mut alice,
        "alice",
        "allowed-move",
        "mainline",
        json!([update(
            movable,
            EDIT,
            json!({"project":relation(project_b)})
        ),]),
    ));
    assert_eq!(related(&mut bob, project_a, EDIT), [task_a]);
    assert!(related(&mut bob, project_b, EDIT).is_empty());
    assert_eq!(
        related(&mut alice, project_b, EDIT),
        sorted([task_b, movable])
    );

    let receipt = json!([update(task_a, EDIT, json!({"title":text("Already saved")}))]);
    let applied = ok(apply(
        &mut alice,
        "alice",
        "before-revocation",
        "mainline",
        receipt.clone(),
    ));
    assert_eq!(
        ok(apply(
            &mut alice,
            "alice",
            "before-revocation",
            "mainline",
            receipt.clone()
        )),
        applied
    );
    assert!(!ok(history(&mut alice, task_a))
        .as_array()
        .unwrap()
        .is_empty());

    let a_version = lookup(&mut alice, task_a, EDIT)[0]["version_id"].clone();
    let b_version = lookup(&mut alice, task_b, EDIT)[0]["version_id"].clone();
    assert!(a_version.is_string() && b_version.is_string());
    ok(work(
        &mut alice,
        session,
        json!({
            "operation":"create","request_id":"create","expected_revision":0,"as_of":EDIT,"title":"Open edit",
        }),
    ));
    let staged = ok(work(
        &mut alice,
        session,
        json!({"operation":"stage","changes":[
            {"model_id":"task","record_id":task_b,"field_id":"title","value":text("B staged")},
            {"model_id":"task","record_id":task_a,"field_id":"title","value":text("A staged")},
        ]}),
    ));
    let stale_save = json!({"operation":"save","request_id":"stale-save","expected_revision":staged["revision"]});
    let mut a_edit = update(task_a, EDIT, json!({"title":text("A stale")}));
    a_edit["expected_version_id"] = a_version;
    let mut b_edit = update(task_b, EDIT, json!({"title":text("B stale")}));
    b_edit["expected_version_id"] = b_version;

    // Bob's insert and published revocation share a commit while Alice's
    // editor and database connection stay open. The added task is effective
    // on the same historical date that Alice was already viewing.
    let mut peer = bob.transaction().unwrap();
    ok(apply(
        &mut peer,
        "bob",
        "concurrent-insert",
        "mainline",
        json!([create(
            "task",
            concurrent,
            EDIT,
            json!({"project":relation(project_a),"title":text("Peer task")})
        ),]),
    ));
    ok(apply(
        &mut peer,
        "bob",
        "revoke",
        "mainline",
        json!([{
            "model_id":"project_member","record_key":key(alice_in_a),"effective_start":REVOKE,"tombstones_record":true,
        }]),
    ));
    assert_eq!(related(&mut alice, project_a, EDIT), [task_a]);
    peer.commit().unwrap();

    for date in [ORIGINAL, EDIT, REVOKE] {
        assert!(lookup(&mut alice, task_a, date)
            .as_array()
            .unwrap()
            .is_empty());
        assert!(related(&mut alice, project_a, date).is_empty());
        assert!(related(&mut bob, project_b, date).is_empty());
    }
    assert!(lookup(&mut alice, concurrent, EDIT)
        .as_array()
        .unwrap()
        .is_empty());
    assert_eq!(
        ids(ok(query(&mut alice, EDIT, json!({"select":["$id"]})))),
        sorted([task_b, movable])
    );
    assert_eq!(
        ids(ok(query(&mut bob, EDIT, json!({"select":["$id"]})))),
        sorted([task_a, concurrent])
    );
    for client in [&mut alice, &mut bob] {
        let count = ok(query(
            client,
            EDIT,
            json!({"kind":"aggregate","metrics":[{"fn":"count"}]}),
        ));
        assert_eq!(count["groups"], json!([{"key":[],"metrics":["2"]}]));
    }
    denied(history(&mut alice, task_a));
    assert!(!ok(history(&mut bob, task_a)).as_array().unwrap().is_empty());
    assert!(!ok(history(&mut alice, task_b))
        .as_array()
        .unwrap()
        .is_empty());

    denied(apply(
        &mut alice,
        "alice",
        "before-revocation",
        "mainline",
        receipt,
    ));
    denied(work(&mut alice, session, stale_save));
    denied(apply(
        &mut alice,
        "alice",
        "stale-edit",
        "draft",
        json!([b_edit, a_edit]),
    ));
    assert_eq!(
        lookup(&mut alice, task_b, EDIT)[0]["values"]["title"],
        text("B task")
    );
    let drafts: i64 = fixture
        .installer
        .query_one(
            "select count(*) from change_set where status = 'draft'",
            &[],
        )
        .unwrap()
        .get(0);
    assert_eq!(
        drafts, 0,
        "the permitted part of a rejected submission must not persist"
    );

    let still_allowed = json!([update(
        task_b,
        REVOKE,
        json!({"title":text("B still writable")})
    )]);
    let saved = ok(apply(
        &mut alice,
        "alice",
        "b-update",
        "mainline",
        still_allowed.clone(),
    ));
    assert_eq!(
        ok(apply(
            &mut alice,
            "alice",
            "b-update",
            "mainline",
            still_allowed
        )),
        saved
    );
}

#[test]
fn project_self_membership_is_rechecked_for_reads_writes_and_approval() {
    let database_url = match env::var("KERNEL_TEST_DATABASE_URL") {
        Ok(value) => value,
        Err(env::VarError::NotPresent) => {
            eprintln!("skipping PostgreSQL test: KERNEL_TEST_DATABASE_URL is absent");
            return;
        }
        Err(error) => panic!("read KERNEL_TEST_DATABASE_URL: {error}"),
    };
    let compiled = compile_manifest_json(&project_self_membership_manifest().to_string())
        .expect("compile project self-membership");
    let bundle = render_sql_artifact_bundle(&compile_sql_artifact_manifest(&compiled).unwrap());
    let mut fixture = Fixture::new(&database_url);
    fixture.install(&bundle, serde_json::to_value(&compiled.schema).unwrap());
    let mut alice = fixture.actor(&database_url, "alice");
    let mut bob = fixture.actor(&database_url, "bob");

    let project_a = Uuid::new_v4();
    let project_b = Uuid::new_v4();
    let alice_in_a = Uuid::new_v4();
    let task_a = Uuid::new_v4();
    ok(apply(
        &mut bob,
        "bob",
        "projects",
        "mainline",
        json!([
            create("project", project_a, ORIGINAL, json!({"name":text("A")})),
            create("project", project_b, ORIGINAL, json!({"name":text("B")})),
        ]),
    ));
    let projects = |client: &mut Client, date| {
        ids(ok(query_model(
            client,
            "project",
            date,
            json!({"select":["$id"]}),
        )))
    };
    let count = |client: &mut Client, date| {
        ok(query_model(
            client,
            "project",
            date,
            json!({"kind":"aggregate","metrics":[{"fn":"count"}]}),
        ))["total"]["metrics"]
            .clone()
    };
    assert!(projects(&mut alice, ORIGINAL).is_empty());
    ok(apply(
        &mut bob,
        "bob",
        "members",
        "mainline",
        json!([
            create(
                "project_member",
                alice_in_a,
                EDIT,
                json!({"project":relation(project_a),"user_id":text("alice")})
            ),
            create(
                "project_member",
                Uuid::new_v4(),
                EDIT,
                json!({"project":relation(project_b),"user_id":text("alice")})
            ),
        ]),
    ));
    ok(apply(
        &mut alice,
        "alice",
        "task",
        "mainline",
        json!([create(
            "task",
            task_a,
            EDIT,
            json!({"project":relation(project_a),"title":text("A task")})
        )]),
    ));
    assert_eq!(
        projects(&mut alice, ORIGINAL),
        sorted([project_a, project_b])
    );
    assert_eq!(count(&mut alice, EDIT), json!(["2"]));
    assert_eq!(related(&mut alice, project_a, EDIT), [task_a]);
    assert!(related(&mut bob, project_a, EDIT).is_empty());

    let read_a = |client: &mut Client| {
        ok(query_model(
            client,
            "project",
            EDIT,
            json!({"select":["$id","$version","name"],"where":[{"field":"$id","op":"eq","value":project_a}]}),
        ))
    };
    let base_version = read_a(&mut alice)[0]["version_id"].clone();
    assert!(base_version.is_string());
    let approve = |client: &mut Client, id: i64| {
        call(
            client,
            "kernel_approve_draft_change_set",
            json!({
                "app_id":APP,"customer_id":CUSTOMER,"actor_id":"alice","change_set_id":id,
            }),
        )
    };
    let approved_write = project_update(project_a, "Approved");
    let draft = ok(apply(
        &mut alice,
        "alice",
        "approve-me",
        "draft",
        json!([approved_write]),
    ));
    let approved_id = draft["id"].as_i64().unwrap();
    let approved = ok(approve(&mut alice, approved_id));
    assert_eq!(ok(approve(&mut alice, approved_id)), approved);
    assert_eq!(read_a(&mut alice)[0]["values"]["name"], text("Approved"));
    assert!(!ok(field_history(&mut alice, "project", project_a, "name"))
        .as_array()
        .unwrap()
        .is_empty());

    let mut stale = project_update(project_a, "Stale");
    stale["expected_version_id"] = base_version;
    let stale = json!([stale]);
    let conflict = apply(&mut alice, "alice", "stale", "mainline", stale.clone());
    assert_eq!(conflict["error"]["code"], "version_conflict", "{conflict}");

    let pending_write = json!([project_update(project_a, "Pending")]);
    let pending = ok(apply(
        &mut alice,
        "alice",
        "pending",
        "draft",
        pending_write.clone(),
    ));
    let session = Uuid::new_v4();
    ok(work(
        &mut alice,
        session,
        json!({
            "operation":"create","request_id":"create","expected_revision":0,"as_of":EDIT,"title":"Open edit",
        }),
    ));
    let staged = ok(work(
        &mut alice,
        session,
        json!({
            "operation":"stage",
            "changes":[{"model_id":"project","record_id":project_a,"field_id":"name","value":text("Proposed")}]
        }),
    ));
    ok(apply(
        &mut bob,
        "bob",
        "revoke",
        "mainline",
        json!([{
            "model_id":"project_member","record_key":key(alice_in_a),"effective_start":REVOKE,"tombstones_record":true,
        }]),
    ));

    for date in [ORIGINAL, EDIT, REVOKE] {
        assert_eq!(projects(&mut alice, date), [project_b]);
        assert_eq!(count(&mut alice, date), json!(["1"]));
    }
    assert_eq!(read_a(&mut alice), json!([]));
    denied(query_related(&mut alice, project_a, EDIT));
    denied(field_history(&mut alice, "project", project_a, "name"));
    denied(apply(
        &mut alice,
        "alice",
        "stale-after-revoke",
        "mainline",
        stale,
    ));
    denied(apply(
        &mut alice,
        "alice",
        "pending",
        "draft",
        pending_write,
    ));
    denied(approve(&mut alice, pending["id"].as_i64().unwrap()));
    denied(approve(&mut alice, approved_id));
    denied(work(
        &mut alice,
        session,
        json!({
            "operation":"save","request_id":"save","expected_revision":staged["revision"],
        }),
    ));

    assert_eq!(projects(&mut bob, EDIT), sorted([project_a, project_b]));
    assert_eq!(read_a(&mut bob)[0]["values"]["name"], text("Approved"));
    ok(apply(
        &mut alice,
        "alice",
        "retained-project",
        "mainline",
        json!([project_update(project_b, "Still writable")]),
    ));
}

fn project_self_membership_manifest() -> Value {
    let mut manifest = membership_manifest();
    manifest["authorization"]["grants"][0] = json!({
        "role":"member","model":"project","operations":["read","history","update"],
        "read_fields":["$id","$version","name"],"write_fields":["name"],"read_relations":["tasks"],
        "record":{"kind":"member_of","field":"$id","membership_model":"project_member",
                  "membership_field":"project","actor_field":"user_id"},
    });
    manifest["authorization"]["grants"][1] = json!({
        "role":"manager","model":"project","operations":["read","create"],
        "read_fields":["$id","$version","name"],"write_fields":["name"],"read_relations":["tasks"],
        "record":{"kind":"all"},
    });
    manifest
}

fn membership_manifest() -> Value {
    json!({
        "app_id":APP,"customer_id":CUSTOMER,"version":VERSION,
        "models":[
            {"id":"project","kind":"entity","label":"Project","fields":[
                {"id":"name","label":"Name","type":"text","required":true}],
             "inverse_relations":[{"id":"tasks","model":"task","through":"project"}]},
            {"id":"project_member","kind":"entity","label":"Project member","fields":[
                {"id":"project","label":"Project","type":"relation","target_model":"project","required":true},
                {"id":"user_id","label":"User","type":"text","required":true}]},
            {"id":"task","kind":"entity","label":"Task","fields":[
                {"id":"project","label":"Project","type":"relation","target_model":"project","required":true},
                {"id":"title","label":"Title","type":"text","required":true}]}
        ],
        "authorization":{"roles":[{"id":"member"},{"id":"manager"}],"grants":[
            {"role":"member","model":"project","operations":["read"],
             "read_fields":["$id","name"],"read_relations":["tasks"],"record":{"kind":"all"}},
            {"role":"manager","model":"project","operations":["create"],
             "write_fields":["name"],"record":{"kind":"all"}},
            {"role":"manager","model":"project_member","operations":["read","create","delete"],
             "read_fields":["$id","project","user_id"],"write_fields":["project","user_id"],"record":{"kind":"all"}},
            {"role":"member","model":"task","operations":["read","history","create","update"],
             "read_fields":["$id","$version","project","title"],"write_fields":["project","title"],
             "record":{"kind":"member_of","field":"project","membership_model":"project_member",
                       "membership_field":"project","actor_field":"user_id"}}
        ]}
    })
}

struct Fixture {
    installer: Client,
    schema: String,
    principal: String,
}

impl Fixture {
    fn new(url: &str) -> Self {
        let mut installer = connect_postgres(url).expect("connect installer");
        let schema = format!("kernel_member_policy_{}", Uuid::new_v4().simple());
        let principal = format!("member_policy_runtime_{}", Uuid::new_v4().simple());
        installer
            .batch_execute(&format!(
                "create schema {schema}; set search_path to {schema}"
            ))
            .unwrap();
        Self {
            installer,
            schema,
            principal,
        }
    }

    fn install(&mut self, bundle: &str, schema: Value) {
        trusted_human::before_install(&mut self.installer);
        self.installer.batch_execute(bundle).unwrap();
        let revision: i64 = self.installer.query_one(
            "insert into schema_revision (app_id,customer_id,version,base_schema,customer_overlay,schema,activated_at,materialized_at) values ($1,$2,$3,$4,'{}'::jsonb,$4,now(),now()) returning id",
            &[&APP, &CUSTOMER, &VERSION, &schema],
        ).unwrap().get(0);
        self.installer
            .query_one(
                "select kernel_sync_schema_authorization_policy($1)",
                &[&revision],
            )
            .unwrap();
        let runtime: String = self
            .installer
            .query_one("select kernel_installer_capability_role('runtime')", &[])
            .unwrap()
            .get(0);
        self.installer
            .batch_execute(&format!(
            "create role {} nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
             grant \"{runtime}\" to {};
             grant usage on schema {} to {}",
            self.principal, self.principal, self.schema, self.principal,
        ))
            .unwrap();
        ok(call(
            &mut self.installer,
            "kernel_bind_principal_scope",
            json!({
                "principal_name":self.principal,"app_id":APP,"customer_id":CUSTOMER,"capability":"runtime",
            }),
        ));
        for (actor, role) in [("alice", "member"), ("bob", "member"), ("bob", "manager")] {
            ok(call(
                &mut self.installer,
                "kernel_bind_actor_membership",
                json!({
                    "principal_name":self.principal,"app_id":APP,"customer_id":CUSTOMER,
                    "actor_id":actor,"actor_kind":"human","role":role,
                }),
            ));
        }
    }

    fn actor(&self, url: &str, actor: &str) -> Client {
        let mut client = connect_postgres(url).expect("connect runtime session");
        client
            .batch_execute(&format!(
            "set search_path to {}; set session authorization {}; set statement_timeout = '10s'",
            self.schema, self.principal,
        ))
            .unwrap();
        client
            .query_one("select set_config('kernel.actor_id',$1,false)", &[&actor])
            .unwrap();
        client
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if let Err(error) = trusted_human::drop_fixture(&mut self.installer, &self.schema) {
            eprintln!("remove membership policy fixture: {error:?}");
        }
        if let Err(error) = self
            .installer
            .batch_execute(&format!("drop role if exists {}", self.principal))
        {
            eprintln!("remove membership policy principal: {error:?}");
        }
    }
}

fn call(client: &mut impl GenericClient, function: &str, request: Value) -> Value {
    client
        .query_one(&format!("select {function}($1::jsonb)"), &[&request])
        .unwrap_or_else(|error| panic!("{function}: {error:?}"))
        .get(0)
}

fn apply(
    client: &mut impl GenericClient,
    actor: &str,
    request_key: &str,
    mode: &str,
    writes: Value,
) -> Value {
    call(
        client,
        "kernel_apply_change_set",
        json!({
            "app_id":APP,"customer_id":CUSTOMER,"actor_id":actor,"source_kind":"fixture",
            "idempotency_key":request_key,"mode":mode,"writes":writes,
        }),
    )
}

fn query(client: &mut Client, date: &str, extra: Value) -> Value {
    query_model(client, "task", date, extra)
}

fn query_model(client: &mut Client, model: &str, date: &str, extra: Value) -> Value {
    let mut request = json!({"app_id":APP,"customer_id":CUSTOMER,"model_id":model,"schema_version":VERSION,"as_of":date});
    request
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    call(client, "kernel_data_query", request)
}

fn lookup(client: &mut Client, id: Uuid, date: &str) -> Value {
    ok(query(
        client,
        date,
        json!({
            "select":["$id","$version","title"],"where":[{"field":"$id","op":"eq","value":id}],
        }),
    ))
}

fn related(client: &mut Client, parent: Uuid, date: &str) -> Vec<Uuid> {
    ids(ok(query_related(client, parent, date)))
}

fn query_related(client: &mut Client, parent: Uuid, date: &str) -> Value {
    query(
        client,
        date,
        json!({
            "select":["$id"],"relation_source":{"model_id":"project","relation_id":"tasks","record_id":parent},
        }),
    )
}

fn history(client: &mut Client, id: Uuid) -> Value {
    field_history(client, "task", id, "title")
}

fn field_history(client: &mut Client, model: &str, id: Uuid, field: &str) -> Value {
    call(
        client,
        "kernel_field_history",
        json!({
            "app_id":APP,"customer_id":CUSTOMER,"model_id":model,"record_id":id,"field_id":field,
        }),
    )
}

fn work(client: &mut Client, session: Uuid, extra: Value) -> Value {
    let mut request =
        json!({"app_id":APP,"customer_id":CUSTOMER,"schema_version":VERSION,"session_id":session});
    request
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    call(client, "kernel_work_session", request)
}

fn ids(data: Value) -> Vec<Uuid> {
    sorted(
        data.as_array()
            .unwrap()
            .iter()
            .map(|row| row["record_id"].as_str().unwrap().parse().unwrap()),
    )
}

fn sorted(ids: impl IntoIterator<Item = Uuid>) -> Vec<Uuid> {
    let mut ids: Vec<_> = ids.into_iter().collect();
    ids.sort_unstable();
    ids
}

fn create(model: &str, id: Uuid, date: &str, values: Value) -> Value {
    json!({"model_id":model,"new_record_id":id,"effective_start":date,"values":values})
}

fn update(id: Uuid, date: &str, values: Value) -> Value {
    json!({"model_id":"task","record_key":key(id),"effective_start":date,"values":values})
}

fn project_update(id: Uuid, name: &str) -> Value {
    json!({"model_id":"project","record_key":key(id),"effective_start":EDIT,"values":{"name":text(name)}})
}

fn key(id: Uuid) -> Value {
    json!({"type":"record_id","value":id})
}

fn relation(id: Uuid) -> Value {
    json!({"type":"relation","value":key(id)})
}

fn text(value: &str) -> Value {
    json!({"type":"text","value":value})
}

fn ok(result: Value) -> Value {
    assert_eq!(result["ok"], true, "{result}");
    result["data"].clone()
}

fn denied(result: Value) {
    assert_eq!(result["ok"], false, "{result}");
    assert_eq!(result["error"]["code"], "authorization_denied", "{result}");
    assert!(result.get("data").is_none(), "{result}");
}
