#[path = "support/trusted_human.rs"]
mod trusted_human;
use std::collections::BTreeMap;
use std::env;
use std::sync::{Arc, Barrier};
use std::thread;

use kernel::{
    validate_apply_against_schema, AppId, ApplyChangeSet, ApplyMode, ChangeType, ChangeTypeId,
    CustomerId, Field, FieldId, FieldType, FieldValue, Model, ModelId, ModelKind, RecordKey,
    RowVersionWrite, Schema, SchemaVersion,
};
use postgres::{Client, NoTls};
use schema_compiler::{
    compile_sql_artifact_manifest, render_sql_artifact_bundle, CompiledManifest,
    NormalizedManifestExtras, SqlArtifactKind,
};
use serde_json::{json, Value};
use uuid::Uuid;

const APP_ID: &str = "lookup_or_create_app";
const CUSTOMER_ID: &str = "tenant_a";

struct Fixture {
    client: Client,
    database_url: String,
    schema_name: String,
}

impl Fixture {
    fn connect() -> Option<Self> {
        Self::connect_with_activation(true)
    }

    fn connect_with_activation(activate_fixture: bool) -> Option<Self> {
        let database_url = match env::var("KERNEL_TEST_DATABASE_URL") {
            Ok(url) => url,
            Err(env::VarError::NotPresent) => {
                eprintln!(
                    "skipping lookup-or-create SQL tests: KERNEL_TEST_DATABASE_URL is absent"
                );
                return None;
            }
            Err(error) => panic!("KERNEL_TEST_DATABASE_URL is invalid: {error}"),
        };
        let mut client = Client::connect(&database_url, NoTls).expect("connect PostgreSQL 17");
        let schema_name = format!("kernel_lookup_create_{}", Uuid::new_v4().simple());
        client
            .batch_execute(&format!(
                r#"create schema "{schema_name}"; set search_path to "{schema_name}""#
            ))
            .expect("create lookup-or-create schema");
        let compiled = compiled();
        let manifest = compile_sql_artifact_manifest(&compiled).expect("compile generated SQL");
        trusted_human::before_install(&mut client);
        client
            .batch_execute(&render_sql_artifact_bundle(&manifest))
            .expect("install generated SQL");
        if activate_fixture {
            activate(&mut client, &compiled.schema);
        }
        trusted_human::bind(&mut client, APP_ID, "tenant_a", "lookup-importer");
        trusted_human::bind(&mut client, APP_ID, "tenant_a", "lookup-admin");
        trusted_human::bind(&mut client, APP_ID, "tenant_a", "installer");
        Some(Self {
            client,
            database_url,
            schema_name,
        })
    }

    fn call(&mut self, function: &str, request: &Value) -> Value {
        if let Some(actor) = request["actor_id"].as_str() {
            trusted_human::select(&mut self.client, actor);
        }
        self.client
            .query_one(&format!("select {function}($1::jsonb)"), &[request])
            .unwrap_or_else(|error| panic!("call {function}: {error:?}"))
            .get(0)
    }

    fn apply(&mut self, request: &Value) -> Value {
        self.call("kernel_apply_change_set", request)
    }

    fn connect_worker(&self) -> Client {
        let mut client = Client::connect(&self.database_url, NoTls).expect("connect worker");
        client
            .batch_execute(&format!(r#"set search_path to "{}""#, self.schema_name))
            .expect("set worker search path");
        trusted_human::select(&mut client, "lookup-importer");
        client
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = trusted_human::drop_fixture(&mut self.client, &self.schema_name);
    }
}

fn compiled() -> CompiledManifest {
    let department = Model {
        id: ModelId::from("department"),
        kind: ModelKind::Lookup,
        label: "Department".to_string(),
        display_field_id: Some(FieldId::from("name")),
        fields: vec![
            field("name", FieldType::Text, true, None),
            field("aliases", FieldType::KnownAliases, false, None),
        ],
        ..Model::default()
    };
    let region = Model {
        id: ModelId::from("region"),
        label: "Region".to_string(),
        ..department.clone()
    };
    let employee = Model {
        id: ModelId::from("employee"),
        kind: ModelKind::Entity,
        label: "Employee".to_string(),
        fields: vec![
            field("name", FieldType::Text, true, None),
            field("department", FieldType::Relation, true, Some("department")),
        ],
        ..Model::default()
    };
    CompiledManifest {
        schema: Schema {
            app_id: AppId::from(APP_ID),
            customer_id: CustomerId::from(CUSTOMER_ID),
            version: SchemaVersion::from("2026-08-05.lookup-or-create"),
            models: vec![department, employee, region],
            custom_fields: vec![],
            change_types: vec![ChangeType {
                id: ChangeTypeId::from("employee_update"),
                label: "Employee Update".to_string(),
                target_model: ModelId::from("employee"),
                is_import_default: true,
                touches: vec![],
                required: vec![],
            }],
            agent_writes: None,
        },
        extras: NormalizedManifestExtras {
            model_metadata: vec![],
            field_metadata: vec![],
            inverse_relations: vec![],
            many_relations: vec![],
            constraints: vec![],
            derived_fields: vec![],
            authorization_policy: None,
            seed_change_sets: vec![],
        },
    }
}

fn field(id: &str, field_type: FieldType, required: bool, target: Option<&str>) -> Field {
    Field {
        id: FieldId::from(id),
        label: id.to_string(),
        field_type,
        required,
        target_model: target.map(ModelId::from),
        ..Field::default()
    }
}

fn activate(client: &mut Client, schema: &Schema) {
    let schema_json = serde_json::to_value(schema).expect("serialize schema");
    client
        .execute(
            "insert into schema_revision(app_id,customer_id,version,base_schema,customer_overlay,schema,activated_at,materialized_at) values($1,$2,$3,$4,'{}'::jsonb,$4,now(),now())",
            &[&schema.app_id.as_str(),&schema.customer_id.as_str(),&schema.version.as_str(),&schema_json],
        )
        .expect("activate schema");
}

fn text(value: &str) -> Value {
    json!({"type":"text","value":value})
}

fn lookup(label: &str, values: Value) -> Value {
    json!({"type":"relation","value":{"type":"lookup_or_create","value":{"label":label,"values":values}}})
}

fn employee_write(record_id: Uuid, name: &str, department: Value, date: &str) -> Value {
    json!({
        "model_id":"employee","new_record_id":record_id,"effective_start":date,
        "values":{"name":text(name),"department":department}
    })
}

fn apply_request(key: &str, mode: &str, writes: Value) -> Value {
    json!({
        "app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"lookup-importer",
        "source_kind":"import","source_ref":"fixture.csv","idempotency_key":key,
        "change_type_id":"employee_update","notes":"lookup-or-create fixture",
        "mode":mode,"writes":writes
    })
}

fn assert_ok(result: &Value) {
    assert_eq!(result.get("ok"), Some(&Value::Bool(true)), "{result:#}");
}

fn direct_lookup_write(record_id: Uuid, label: &str, date: &str, key: &str) -> Value {
    json!({
        "app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"lookup-admin",
        "source_kind":"fixture","idempotency_key":key,"mode":"mainline",
        "writes":[{"model_id":"department","new_record_id":record_id,
          "effective_start":date,"values":{"name":text(label)}}]
    })
}

#[test]
fn artifacts_and_rust_runtime_boundary_are_explicit() {
    let compiled = compiled();
    let manifest = compile_sql_artifact_manifest(&compiled).expect("compile artifacts");
    for signature in [
        "kernel_apply_normalize_lookup_label(text)",
        "kernel_apply_prepare_lookup_or_create(jsonb,jsonb)",
    ] {
        assert!(manifest.artifacts.iter().any(|artifact| {
            artifact.kind == SqlArtifactKind::Function && artifact.name == signature
        }));
    }
    assert!(
        manifest
            .artifacts
            .iter()
            .all(|artifact| artifact.name != "kernel_lookup_has_typed_history(text,text,text)"),
        "retired typed history helper must not be emitted"
    );
    let execute = manifest
        .artifacts
        .iter()
        .find(|artifact| artifact.name == "kernel_apply_execute(jsonb,boolean,bigint)")
        .expect("apply executor");
    assert!(execute
        .sql
        .contains("kernel_apply_prepare_lookup_or_create(request,active_schema)"));

    let apply = ApplyChangeSet {
        app_id: AppId::from(APP_ID),
        customer_id: CustomerId::from(CUSTOMER_ID),
        schema_revision_id: None,
        actor_id: None,
        source_kind: "fixture".to_string(),
        source_ref: None,
        idempotency_key: None,
        change_type_id: Some(ChangeTypeId::from("employee_update")),
        notes: None,
        mode: ApplyMode::Mainline,
        writes: vec![RowVersionWrite {
            model_id: ModelId::from("employee"),
            new_record_id: Some(Uuid::new_v4()),
            effective_start: "2026-08-05".parse().unwrap(),
            values: Some(BTreeMap::from([
                (FieldId::from("name"), FieldValue::Text("Ada".to_string())),
                (
                    FieldId::from("department"),
                    FieldValue::Relation(RecordKey::LookupOrCreate {
                        label: "Engineering".to_string(),
                        values: BTreeMap::new(),
                    }),
                ),
            ])),
            ..RowVersionWrite::default()
        }],
    };
    let error = validate_apply_against_schema(&apply, &compiled.schema).unwrap_err();
    assert!(error
        .issues
        .iter()
        .any(|issue| issue.code == "lookup_or_create_requires_generated_sql"));
}

#[test]
fn lookup_created_with_a_dated_row_can_be_reused_by_an_earlier_row() {
    let Some(mut fixture) = Fixture::connect_with_activation(false) else {
        return;
    };
    let mut schema = compiled().schema;
    schema.models[0].temporal = Some(kernel::ModelTemporal::Timeless);
    activate(&mut fixture.client, &schema);
    for day in ["2026-08-05", "2024-02-20"] {
        let request = apply_request(
            day,
            "mainline",
            json!([employee_write(
                Uuid::new_v4(),
                "Ada",
                lookup("Engineering", json!({})),
                day
            )]),
        );
        let result = fixture.apply(&request);
        assert_ok(&result);
        assert_eq!(fixture.apply(&request)["data"]["id"], result["data"]["id"]);
    }
    let (records, departments, dates): (i64, i64, i64) = fixture.client.query_one(
        "select count(*), count(distinct department), count(distinct effective_start) from employee_version",
        &[],
    ).map(|row| (row.get(0), row.get(1), row.get(2))).unwrap();
    assert_eq!((records, departments, dates), (2, 1, 2));
    let lookup_start: String = fixture
        .client
        .query_one(
            "select effective_start::text from lookup_version where model_id='department'",
            &[],
        )
        .expect("read the reused department version")
        .get(0);
    assert_eq!(lookup_start, "1900-01-01");
}

#[test]
fn timeless_source_cannot_backdate_a_new_dated_lookup() {
    let Some(mut fixture) = Fixture::connect_with_activation(false) else {
        return;
    };
    let mut schema = compiled().schema;
    schema.models[1].temporal = Some(kernel::ModelTemporal::Timeless);
    activate(&mut fixture.client, &schema);
    let result = fixture.apply(&apply_request(
        "dated-lookup",
        "mainline",
        json!([employee_write(
            Uuid::new_v4(),
            "Ada",
            lookup("Engineering", json!({})),
            "2026-08-05"
        )]),
    ));
    assert_eq!(result["error"]["code"], "record_target_missing", "{result}");
    let count: i64 = fixture
        .client
        .query_one("select count(*) from lookup_record", &[])
        .unwrap()
        .get(0);
    assert_eq!(count, 0);
}

#[test]
fn mainline_alias_reuse_draft_atomicity_and_reserved_markers_work_on_postgres_17() {
    let Some(mut fixture) = Fixture::connect() else {
        return;
    };
    let first_employee = Uuid::new_v4();
    let first = apply_request(
        "create-engineering",
        "mainline",
        json!([employee_write(
            first_employee,
            "Ada",
            lookup(
                "Engineering",
                json!({"aliases":{"type":"text_list","value":["Eng"]}}),
            ),
            "2026-08-05",
        )]),
    );
    let first_result = fixture.apply(&first);
    assert_ok(&first_result);
    let first_change_set = first_result["data"]["id"].as_i64().unwrap();
    let (lookup_id, relation_id, version_count): (Uuid, Uuid, i64) = fixture
        .client
        .query_one(
            "select l.record_id,e.department,(select count(*) from lookup_version where change_set_id=$1)+(select count(*) from employee_version where change_set_id=$1) from lookup_version l join employee_version e on e.change_set_id=l.change_set_id where l.change_set_id=$1",
            &[&first_change_set],
        )
        .map(|row| (row.get(0), row.get(1), row.get(2)))
        .expect("read atomic lookup/source versions");
    assert_eq!(lookup_id, relation_id);
    assert_eq!(version_count, 2);

    let alias = apply_request(
        "reuse-eng-alias",
        "mainline",
        json!([employee_write(
            Uuid::new_v4(),
            "Grace",
            lookup(" eng ", json!({})),
            "2026-08-05",
        )]),
    );
    assert_ok(&fixture.apply(&alias));
    let lookup_count: i64 = fixture
        .client
        .query_one(
            "select count(*) from lookup_record where app_id=$1 and customer_id=$2 and model_id='department'",
            &[&APP_ID, &CUSTOMER_ID],
        )
        .unwrap()
        .get(0);
    assert_eq!(lookup_count, 1);

    let draft = apply_request(
        "draft-finance",
        "draft",
        json!([employee_write(
            Uuid::new_v4(),
            "Lin",
            lookup("Finance", json!({})),
            "2026-08-05",
        )]),
    );
    let draft_result = fixture.apply(&draft);
    assert_ok(&draft_result);
    let draft_id = draft_result["data"]["id"].as_i64().unwrap();
    let draft_versions: i64 = fixture
        .client
        .query_one(
            "select (select count(*) from lookup_version where change_set_id=$1 and stage='draft')+(select count(*) from employee_version where change_set_id=$1 and stage='draft')",
            &[&draft_id],
        )
        .unwrap()
        .get(0);
    assert_eq!(draft_versions, 2);

    let invalid = apply_request(
        "rollback-lookup-create",
        "mainline",
        json!([{"model_id":"employee","new_record_id":Uuid::new_v4(),
          "effective_start":"2026-08-05","values":{"department":lookup("Legal",json!({}))}}]),
    );
    let invalid_result = fixture.apply(&invalid);
    assert_eq!(invalid_result["ok"], false);
    let legal_count: i64 = fixture
        .client
        .query_one(
            "select count(*) from lookup_alias_projection where normalized_alias='legal'",
            &[],
        )
        .unwrap()
        .get(0);
    assert_eq!(legal_count, 0);

    let injected = json!({
        "app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"lookup-importer",
        "source_kind":"fixture","change_type_id":"employee_update","mode":"mainline",
        "writes":[{"model_id":"department","new_record_id":Uuid::new_v4(),
          "effective_start":"2026-08-05","values":{"name":text("Injected")},
          "__kernel_lookup_or_create":true}]
    });
    let injected_result = fixture.apply(&injected);
    assert_eq!(injected_result["ok"], false);
    assert_eq!(
        injected_result["error"]["details"][0]["code"],
        "reserved_internal_apply_field"
    );
}

#[test]
fn concurrent_and_temporal_matches_are_model_qualified_and_deterministic_on_postgres_17() {
    let Some(mut fixture) = Fixture::connect() else {
        return;
    };
    let barrier = Arc::new(Barrier::new(3));
    let mut workers = Vec::new();
    for index in 0..2 {
        let mut client = fixture.connect_worker();
        let barrier = Arc::clone(&barrier);
        workers.push(thread::spawn(move || {
            let request = apply_request(
                &format!("concurrent-{index}"),
                "mainline",
                json!([employee_write(
                    Uuid::new_v4(),
                    &format!("Worker {index}"),
                    lookup("Shared Services", json!({})),
                    "2026-08-05",
                )]),
            );
            barrier.wait();
            let result = client
                .query_one("select kernel_apply_change_set($1::jsonb)", &[&request])
                .unwrap()
                .get::<_, Value>(0);
            (result, request)
        }));
    }
    barrier.wait();
    for worker in workers {
        let (result, request) = worker.join().expect("lookup worker");
        if result["error"]["code"] == "database_error" {
            let error = fixture
                .client
                .query_one(
                    "select kernel_apply_execute($1::jsonb,false,null::bigint)",
                    &[&request],
                )
                .expect_err("database error must reproduce");
            panic!("concurrent apply failed: {:?}", error.as_db_error());
        }
        assert_ok(&result);
    }
    let shared_count: i64 = fixture
        .client
        .query_one(
            "select count(distinct record_id) from lookup_alias_projection where model_id='department' and normalized_alias='shared_services'",
            &[],
        )
        .unwrap()
        .get(0);
    assert_eq!(shared_count, 1);

    let historical_id = Uuid::new_v4();
    assert_ok(&fixture.apply(&direct_lookup_write(
        historical_id,
        "Temporal",
        "2026-01-01",
        "temporal-old",
    )));
    let rename = json!({
        "app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"lookup-admin","source_kind":"fixture",
        "idempotency_key":"temporal-rename","mode":"mainline",
        "writes":[{"model_id":"department","record_key":{"type":"record_id","value":historical_id},
          "effective_start":"2027-01-01","values":{"name":text("Historical")}}]
    });
    assert_ok(&fixture.apply(&rename));
    let future_id = Uuid::new_v4();
    assert_ok(&fixture.apply(&direct_lookup_write(
        future_id,
        "Temporal",
        "2027-01-01",
        "temporal-new",
    )));

    let retro_employee = Uuid::new_v4();
    let future_employee = Uuid::new_v4();
    let temporal = apply_request(
        "temporal-source-writes",
        "mainline",
        json!([
            employee_write(
                retro_employee,
                "Retro",
                lookup("Temporal", json!({})),
                "2026-06-01"
            ),
            employee_write(
                future_employee,
                "Future",
                lookup("Temporal", json!({})),
                "2028-06-01"
            )
        ]),
    );
    assert_ok(&fixture.apply(&temporal));
    let rows = fixture
        .client
        .query(
            "select record_id,department from employee_version where record_id=any($1) order by record_id",
            &[&vec![retro_employee, future_employee]],
        )
        .unwrap()
        .into_iter()
        .map(|row| (row.get::<_, Uuid>(0), row.get::<_, Uuid>(1)))
        .collect::<BTreeMap<_, _>>();
    assert_eq!(rows[&retro_employee], historical_id);
    assert_eq!(rows[&future_employee], future_id);
}

#[test]
fn retired_reservations_and_ambiguous_matches_fail_without_source_writes_on_postgres_17() {
    let Some(mut fixture) = Fixture::connect() else {
        return;
    };
    let retired_id = Uuid::new_v4();
    assert_ok(&fixture.apply(&direct_lookup_write(
        retired_id,
        "Retired Value",
        "2026-01-01",
        "retired-create",
    )));
    let retire = json!({
        "app_id":APP_ID,"customer_id":CUSTOMER_ID,"model_id":"department",
        "record_id":retired_id,"availability":"retired","actor_id":"lookup-admin",
        "idempotency_key":"retire-value","effective_start":"2026-08-05","reason":"retired"
    });
    assert_ok(&fixture.call("kernel_lookup_set_availability", &retire));
    let retired_match = apply_request(
        "retired-match",
        "mainline",
        json!([employee_write(
            Uuid::new_v4(),
            "Blocked",
            lookup("Retired Value", json!({})),
            "2026-08-06",
        )]),
    );
    let retired_result = fixture.apply(&retired_match);
    assert_eq!(retired_result["error"]["code"], "lookup_label_reserved");

    fixture
        .client
        .batch_execute("drop index lookup_alias_projection_active_unique_idx")
        .unwrap();
    for (index, record_id) in [Uuid::new_v4(), Uuid::new_v4()].into_iter().enumerate() {
        assert_ok(&fixture.apply(&direct_lookup_write(
            record_id,
            "Ambiguous",
            "2026-01-01",
            &format!("ambiguous-{index}"),
        )));
    }
    let ambiguous = apply_request(
        "ambiguous-match",
        "mainline",
        json!([employee_write(
            Uuid::new_v4(),
            "Blocked",
            lookup("Ambiguous", json!({})),
            "2026-08-05",
        )]),
    );
    let ambiguous_result = fixture.apply(&ambiguous);
    assert_eq!(ambiguous_result["error"]["code"], "lookup_match_ambiguous");
}

#[test]
fn private_lookup_identity_is_scoped_to_the_session_and_model() {
    let Some(mut f) = Fixture::connect() else {
        return;
    };
    let id = Uuid::new_v4();
    let session = Uuid::new_v4();
    let date = "2026-08-05";
    let mut other = direct_lookup_write(id, "North", date, "region");
    other["writes"][0]["model_id"] = json!("region");
    assert_ok(&f.apply(&other));
    let mut query = json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,"actor_id":"lookup-admin",
        "schema_version":"2026-08-05.lookup-or-create","as_of":date,"model_id":"department",
        "where":[{"field":"$id","op":"eq","value":id}],"select":["$id","$version","name"]});
    assert_ok(&f.call(
        "kernel_work_session",
        &json!({"app_id":APP_ID,"customer_id":CUSTOMER_ID,
        "schema_version":query["schema_version"],"session_id":session,"operation":"create",
        "as_of":date,"title":"Working","expected_revision":0,"request_id":"open"}),
    ));
    f.client.execute(
      "with created as (
         insert into work_session_creation(app_id,customer_id,session_id,model_id,record_id,as_of,
            source,actor_id,author_principal,author_kind,created_at)
         select app_id,customer_id,id,'department',$2,as_of,'user',owner_id,session_user,'human',now()
         from work_session where id=$1 returning *
       ) insert into work_session_record(app_id,customer_id,session_id,model_id,record_id,field_id,
         value,baseline,source,actor_id,author_principal,author_kind,created_at,updated_at)
       select app_id,customer_id,session_id,model_id,record_id,'name',$3,'null',source,actor_id,
         author_principal,author_kind,created_at,created_at from created",
      &[&session,&id,&text("Working department")]).unwrap();
    let read = |f: &mut Fixture, query: &Value| {
        let result = f.call("kernel_data_query", query);
        assert_ok(&result);
        result["data"].clone()
    };
    assert_eq!(read(&mut f, &query), json!([]));
    query["work"] = json!({"session_id":session});
    assert_eq!(
        read(&mut f, &query),
        json!([{"record_id":id,"version_id":null,
        "values":{"name":text("Working department")}}])
    );
    let mut other_date = query.clone();
    other_date["as_of"] = json!("2026-08-06");
    assert_eq!(
        f.call("kernel_data_query", &other_date)["error"]["code"],
        "contract_validation_failed"
    );
    let mut other_actor = query.clone();
    other_actor["actor_id"] = json!("lookup-importer");
    assert_eq!(
        f.call("kernel_data_query", &other_actor)["error"]["code"],
        "authorization_denied"
    );
    query["include_pending_drafts"] = json!(true);
    assert_eq!(
        read(&mut f, &query)[0]["values"]["name"],
        text("Working department")
    );
    query["model_id"] = json!("region");
    assert_eq!(read(&mut f, &query)[0]["values"]["name"], text("North"));
    query["model_id"] = json!("department");
    assert_ok(&f.apply(&direct_lookup_write(id, "Published", date, "department")));
    let rows = read(&mut f, &query);
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["values"]["name"], text("Published"));
    assert!(rows[0]["version_id"].is_string());
}
