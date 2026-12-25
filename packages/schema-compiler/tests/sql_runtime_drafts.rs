mod support;
use kernel::{
    AppId, ChangeSetDiff, ChangeSetDiffRequest, ChangeType, ChangeTypeId, CustomFieldDefinition,
    CustomFieldDefinitionId, CustomFieldType, CustomerId, EnumOption, EnumOptionId, Field, FieldId,
    FieldType, Model, ModelId, ModelKind, Schema, SchemaVersion,
};
use schema_compiler::{
    compile_sql_artifact_manifest, render_sql_artifact_bundle, CompiledManifest,
    NormalizedManifestExtras, SqlArtifactKind,
};
use serde_json::{json, Value};
use support::connect_postgres;
use uuid::Uuid;

macro_rules! install_fixture {
    () => { install_fixture!(compiled_schema()) };
    ($fixture:expr) => {{
        match std::env::var("KERNEL_TEST_DATABASE_URL") {
            Err(std::env::VarError::NotPresent) => {
                eprintln!("skipping generated draft SQL test: KERNEL_TEST_DATABASE_URL is absent");
                None
            }
            Err(error) => panic!("KERNEL_TEST_DATABASE_URL is invalid: {error}"),
            Ok(database_url) => {
                let fixture = $fixture;
                let manifest = compile_sql_artifact_manifest(&fixture).unwrap();
                let bundle = render_sql_artifact_bundle(&manifest);
                let mut client = connect_postgres(&database_url).expect("connect to PostgreSQL");
                let schema_name = format!("kernel_drafts_{}", Uuid::new_v4().simple());
                client
                    .batch_execute(&format!(
                        "create schema \"{schema_name}\"; set search_path to \"{schema_name}\"; {bundle}"
                    ))
                    .expect("install generated bundle");
                let schema_json = serde_json::to_value(&fixture.schema).unwrap();
                let revision_id: i64 = client
                    .query_one(
                        "insert into schema_revision(app_id,customer_id,version,base_schema,customer_overlay,schema,activated_at) values('draft_app','tenant_a','fixture',$1,'{}',$1,now()) returning id",
                        &[&schema_json],
                    )
                    .expect("insert tenant A revision")
                    .get(0);
                client
                    .execute(
                        "insert into schema_revision(app_id,customer_id,version,base_schema,customer_overlay,schema,activated_at) values('draft_app','tenant_b','fixture',$1,'{}',$1,now())",
                        &[&schema_json],
                    )
                    .expect("insert tenant B revision");
                client
                    .batch_execute("do $$ begin execute format('grant %I to %I', kernel_installer_capability_role('runtime'), session_user); end $$; set kernel.actor_id='draft-reviewer'")
                    .expect("grant draft fixture runtime capability and bind trusted actor");
                for customer in ["tenant_a", "tenant_b"] {
                    for (function, binding) in [
                        ("kernel_bind_principal_scope", json!({"capability":"runtime","app_id":"draft_app","customer_id":customer})),
                        ("kernel_bind_actor_membership", json!({"app_id":"draft_app","customer_id":customer,"actor_id":"draft-reviewer","actor_kind":"human","role":"reviewer"})),
                    ] {
                        let principal: String = client.query_one("select session_user::text", &[]).unwrap().get(0);
                        let mut binding = binding;
                        binding["principal_name"] = json!(principal);
                        let result: Value = client.query_one(&format!("select {function}($1::jsonb)"), &[&binding]).unwrap().get(0);
                        assert_eq!(result["ok"], true, "{result}");
                    }
                }
                Some((client, schema_name, revision_id))
            }
        }
    }};
}

macro_rules! call_sql {
    ($client:expr, $function:literal, $request:expr) => {{
        let mut request = $request;
        if matches!(
            $function,
            "kernel_apply_change_set"
                | "kernel_approve_draft_change_set"
                | "kernel_revert_change_set"
        ) && request.get("actor_id").is_none()
        {
            request["actor_id"] = json!("draft-reviewer");
        }
        $client
            .query_one(concat!("select ", $function, "($1::jsonb)"), &[&request])
            .map(|row| row.get::<_, Value>(0))
    }};
}

macro_rules! insert_change_set {
    ($client:expr, $revision:expr, $customer:expr, $created_mode:expr, $status:expr, $created:expr, $applied:expr) => {{
        let created_order: i64 = $created;
        let applied_order: Option<i64> = $applied;
        $client
            .query_one(
                "insert into change_set(app_id,customer_id,schema_revision_id,created_with_mode,status,source_kind,created_order,applied_order,applied_at) values('draft_app',$1,$2,$3,$4,'fixture',$5,$6,case when $4='mainline' then now() else null end) returning id",
                &[&$customer, &$revision, &$created_mode, &$status, &created_order, &applied_order],
            )
            .unwrap()
            .get::<_, i64>(0)
    }};
}

macro_rules! insert_record {
    ($client:expr, $id:expr, $_key:expr) => {{
        $client
            .execute(
                "insert into company_record(id,app_id,customer_id) values($1,'draft_app','tenant_a')",
                &[&$id],
            )
            .unwrap();
    }};
}

macro_rules! insert_version {
    ($client:expr, $record:expr, $change_set:expr, $stage:expr, $start:expr, $end:expr, $name:expr) => {{
        $client
            .execute(
                "insert into company_version(id,record_id,app_id,customer_id,stage,effective_start,effective_end,change_set_id,applied_at,name) values($1,$2,'draft_app','tenant_a',$3,$4::text::date,$5::text::date,$6,case when $3='mainline' then now() else null end,$7)",
                &[&Uuid::new_v4(), &$record, &$stage, &$start, &$end, &$change_set, &$name],
            )
            .unwrap();
    }};
}

type DraftDecision = (
    Option<String>,
    Option<String>,
    Option<chrono::DateTime<chrono::Utc>>,
);

fn stored_decision(
    client: &mut postgres::Client,
    id: i64,
) -> Result<DraftDecision, postgres::Error> {
    client
        .query_one(
            "select decided_by_actor_id, decision_outcome, decided_at from change_set where id = $1",
            &[&id],
        )
        .map(|row| (row.get(0), row.get(1), row.get(2)))
}

fn diff_request(id: i64) -> Value {
    json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":id})
}

fn opted_in_diff(client: &mut postgres::Client, id: i64) -> Result<Value, postgres::Error> {
    let mut request = diff_request(id);
    request["include_decision"] = json!(true);
    let result = call_sql!(client, "kernel_change_set_diff", request)?;
    assert_eq!(result["ok"], true, "{result}");
    Ok(result["data"].clone())
}

fn assert_diff_decision(diff: &Value, stored: &DraftDecision) {
    let decoded: ChangeSetDiff = serde_json::from_value(diff.clone()).expect("strict diff shape");
    let decision = decoded.decision.expect("recorded decision");
    assert_eq!(&decision.actor_id, &stored.0);
    assert!(diff["decision"].get("agent_run_id").is_none());
    assert_eq!(Some(decision.decided_at), stored.2);
    assert_eq!(
        serde_json::to_value(decision.outcome).unwrap(),
        json!(stored.1)
    );
}

#[test]
fn decision_diff_contract_requires_a_boolean_request_and_a_complete_decision() {
    let mut request = diff_request(1);
    let legacy: ChangeSetDiffRequest = serde_json::from_value(request.clone()).unwrap();
    assert!(!legacy.include_decision);
    assert!(serde_json::to_value(legacy)
        .unwrap()
        .get("include_decision")
        .is_none());
    for invalid in [json!(null), json!("true"), json!(1)] {
        request["include_decision"] = invalid;
        assert!(serde_json::from_value::<ChangeSetDiffRequest>(request.clone()).is_err());
    }

    let mut response = json!({"change_set_id":1,"source_change_set_id":1,"records":[]});
    let legacy: ChangeSetDiff = serde_json::from_value(response.clone()).unwrap();
    assert!(legacy.decision.is_none());
    assert_eq!(serde_json::to_value(legacy).unwrap(), response);
    let decision =
        json!({"outcome":"approved","decided_at":"2026-02-03T04:05:06Z","actor_id":null});
    response["decision"] = decision.clone();
    let decoded: ChangeSetDiff = serde_json::from_value(response.clone()).unwrap();
    assert!(decoded.decision.as_ref().unwrap().actor_id.is_none());
    assert_eq!(serde_json::to_value(decoded).unwrap(), response);

    response["decision"]["actor_id"] = json!("bound-reviewer");
    response["decision"]["agent_run_id"] = json!("run:review-1");
    let decoded: ChangeSetDiff = serde_json::from_value(response.clone()).unwrap();
    assert_eq!(
        decoded.decision.as_ref().unwrap().agent_run_id.as_deref(),
        Some("run:review-1")
    );
    assert_eq!(serde_json::to_value(decoded).unwrap(), response);
    response["decision"]["actor_id"] = Value::Null;
    let error = serde_json::from_value::<ChangeSetDiff>(response.clone()).unwrap_err();
    assert!(error.to_string().contains("visible actor ID"), "{error}");

    for field in ["actor_id", "decided_at", "outcome"] {
        let mut incomplete = decision.clone();
        incomplete.as_object_mut().unwrap().remove(field);
        response["decision"] = incomplete;
        assert!(serde_json::from_value::<ChangeSetDiff>(response.clone()).is_err());
    }
    for (field, invalid) in [
        ("extra", json!("value")),
        ("outcome", json!("pending")),
        ("decided_at", json!("yesterday")),
        ("actor_id", json!(123)),
    ] {
        response["decision"] = decision.clone();
        response["decision"][field] = invalid;
        assert!(serde_json::from_value::<ChangeSetDiff>(response.clone()).is_err());
    }
    for invalid in [Value::Null, json!(123), json!(" ")] {
        response["decision"] = decision.clone();
        response["decision"]["actor_id"] = json!("bound-reviewer");
        response["decision"]["agent_run_id"] = invalid;
        assert!(serde_json::from_value::<ChangeSetDiff>(response.clone()).is_err());
    }
    response["decision"] = Value::Null;
    assert!(serde_json::from_value::<ChangeSetDiff>(response).is_err());
}

const LONG_EMPLOYER: &str = "previous_employer_responsible_for_the_original_employment_contract";

fn compiled_schema() -> CompiledManifest {
    let field = |id: &str, field_type: FieldType| Field {
        id: FieldId::from(id),
        label: id.to_string(),
        field_type,
        required: false,
        is_unique: false,
        target_model: None,
        option_set: vec![],
        ..Default::default()
    };
    let mut name = field("name", FieldType::Text);
    name.required = true;
    name.is_unique = true;
    let mut parent = field("parent", FieldType::Relation);
    parent.target_model = Some(ModelId::from("company"));
    let mut status = field("status", FieldType::Enum);
    status.option_set = vec![EnumOption {
        id: EnumOptionId::from("active"),
        label: "Active".to_string(),
        aliases: vec![],
        ..Default::default()
    }];
    CompiledManifest {
        schema: Schema {
            app_id: AppId::from("draft_app"),
            customer_id: CustomerId::from("tenant_a"),
            version: SchemaVersion::from("2026-08-04"),
            models: vec![
                Model {
                    id: ModelId::from("company"),
                    kind: ModelKind::Entity,
                    label: "Company".to_string(),
                    fields: vec![
                        name,
                        field("score", FieldType::Number),
                        field("active", FieldType::Bool),
                        field("founded", FieldType::Date),
                        field("observed_at", FieldType::Datetime),
                        parent,
                        field("tags", FieldType::TextList),
                        field("payload", FieldType::Json),
                        status,
                        field("rate", FieldType::MoneyRate),
                    ],
                    ..Default::default()
                },
                Model {
                    id: ModelId::from("employee"),
                    kind: ModelKind::Entity,
                    label: "Employee".to_string(),
                    fields: vec![
                        Field {
                            required: true,
                            ..field("name", FieldType::Text)
                        },
                        Field {
                            target_model: Some(ModelId::from("company")),
                            ..field("employer", FieldType::Relation)
                        },
                        Field {
                            target_model: Some(ModelId::from("company")),
                            ..field(LONG_EMPLOYER, FieldType::Relation)
                        },
                    ],
                    extensions: kernel::EntityExtensionCapabilities {
                        typed_custom_fields: true,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ],
            custom_fields: vec![CustomFieldDefinition {
                id: CustomFieldDefinitionId::from("employee_home_company"),
                model_id: ModelId::from("employee"),
                field_id: FieldId::from("home_company"),
                label: "Home Company".to_string(),
                field_type: CustomFieldType::Relation,
                target_model_id: Some(ModelId::from("company")),
                option_set: vec![],
                archived_at: None,
                ..Default::default()
            }],
            change_types: vec![ChangeType {
                id: ChangeTypeId::from("company_update"),
                label: "Company update".to_string(),
                target_model: ModelId::from("company"),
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

#[test]
fn draft_runtime_artifacts_are_family_scoped_and_use_shared_canonical_json() {
    let manifest = compile_sql_artifact_manifest(&compiled_schema()).unwrap();
    let functions = manifest
        .artifacts
        .iter()
        .filter(|artifact| artifact.kind == SqlArtifactKind::Function)
        .collect::<Vec<_>>();
    for name in [
        "kernel_list_draft_change_sets(jsonb)",
        "kernel_read_draft_change_set(jsonb)",
        "kernel_update_draft_notes(jsonb)",
        "kernel_discard_draft_change_set(jsonb)",
        "kernel_approve_draft_change_set(jsonb)",
        "kernel_revert_change_set(jsonb)",
    ] {
        let function = functions
            .iter()
            .find(|artifact| artifact.name == name)
            .unwrap_or_else(|| panic!("missing {name}"));
        assert!(function.sql.contains("kernel_draft_ok"));
        assert!(function.sql.contains("kernel_draft_error"));
    }
    let helper = functions
        .iter()
        .find(|artifact| artifact.name == "kernel_draft_runtime_helpers")
        .expect("draft helper artifact");
    assert!(!helper.sql.contains("kernel_draft_canonical_json"));
    assert!(helper.sql.contains("kernel_canonical_json"));
    let approval = functions
        .iter()
        .find(|artifact| artifact.name == "kernel_approve_draft_change_set(jsonb)")
        .expect("draft approval preserves serialization contract");
    assert!(approval
        .sql
        .contains("when serialization_failure then raise;"));
}

#[test]
fn generated_draft_approval_rethrows_every_serialization_failure() {
    let Some((mut client, schema_name, revision_id)) = install_fixture!() else {
        return;
    };
    let record_id = Uuid::new_v4();
    insert_record!(client, record_id, "approval-40001");
    let draft_id = insert_change_set!(
        client,
        revision_id,
        "tenant_a",
        "draft",
        "draft",
        1,
        None::<i64>
    );
    insert_version!(
        client,
        record_id,
        draft_id,
        "draft",
        "2026-08-01",
        None::<&str>,
        "Approval 40001"
    );
    client
        .batch_execute(
            r#"
            create function reject_draft_approval_with_40001()
            returns trigger language plpgsql as $$
            declare failure_message text;
            begin
              failure_message := current_setting('kernel.test_40001_message');
              raise exception using errcode='40001', message=failure_message;
            end
            $$;
            create trigger reject_draft_approval_with_40001
            before update on change_set
            for each row
            when (old.status='draft' and new.status='mainline')
            execute function reject_draft_approval_with_40001();
            "#,
        )
        .unwrap();

    let request = json!({
        "app_id":"draft_app",
        "customer_id":"tenant_a",
        "actor_id":"draft-reviewer",
        "change_set_id":draft_id
    });
    for message in [
        "record apply dependency drift",
        "unrelated serialization failure",
    ] {
        client
            .query_one(
                "select set_config('kernel.test_40001_message',$1,false)",
                &[&message],
            )
            .unwrap();
        let error = client
            .query_one(
                "select kernel_approve_draft_change_set($1::jsonb)",
                &[&request],
            )
            .unwrap_err();
        let database_error = error.as_db_error().unwrap();
        assert_eq!(database_error.code().code(), "40001");
        assert_eq!(database_error.message(), message);
        let status: String = client
            .query_one("select status from change_set where id=$1", &[&draft_id])
            .unwrap()
            .get(0);
        assert_eq!(status, "draft");
    }

    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .expect("drop fixture");
}

#[test]
fn generated_draft_crud_preserves_typed_rows_scope_status_and_rollback() {
    let Some((mut client, schema_name, revision_id)) = install_fixture!() else {
        return;
    };
    let result = (|| {
        let record_id = Uuid::new_v4();
        let draft_id = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "draft",
            "draft",
            10,
            None::<i64>
        );
        insert_record!(client, record_id, "acme");
        client.execute(
            r#"insert into company_version(
              id,record_id,app_id,customer_id,stage,effective_start,change_set_id,
              name,score,active,founded,observed_at,tags,payload,status,
              rate_amount,rate_currency,rate_period
            ) values($1,$2,'draft_app','tenant_a','draft','2026-05-01',$3,
              'Acme','12.50',true,'2020-01-02','2026-05-01T12:30:00Z',array['a','b'],
              '{"source":"test"}','active','100.25','USD','hourly')"#,
            &[&Uuid::new_v4(), &record_id, &draft_id],
        )?;

        let listed = call_sql!(
            client,
            "kernel_list_draft_change_sets",
            json!({"app_id":"draft_app","customer_id":"tenant_a"})
        )?;
        assert_eq!(listed["data"][0]["id"], draft_id);
        let read = call_sql!(
            client,
            "kernel_read_draft_change_set",
            json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":draft_id})
        )?;
        let values = &read["data"][0]["values"];
        assert_eq!(values["name"], json!({"type":"text","value":"Acme"}));
        assert_eq!(values["score"], json!({"type":"number","value":"12.50"}));
        assert_eq!(
            values["tags"],
            json!({"type":"text_list","value":["a","b"]})
        );
        assert_eq!(
            values["payload"],
            json!({"type":"json","value":{"source":"test"}})
        );
        assert_eq!(
            values["rate"],
            json!({"type":"money_rate","value":{"amount":"100.25","currency":"USD","period":"hourly"}})
        );

        let isolated = call_sql!(
            client,
            "kernel_read_draft_change_set",
            json!({"app_id":"draft_app","customer_id":"tenant_b","change_set_id":draft_id})
        )?;
        assert_error(
            &isolated,
            "record_target_missing",
            &format!("change_set `{draft_id}` did not resolve"),
        );
        assert_eq!(
            call_sql!(
                client,
                "kernel_update_draft_notes",
                json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":draft_id,"notes":"reviewed"})
            )?,
            json!({"ok":true,"data":null})
        );
        let discarded = call_sql!(
            client,
            "kernel_discard_draft_change_set",
            json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":draft_id})
        )?;
        assert_eq!(
            call_sql!(
                client,
                "kernel_discard_draft_change_set",
                json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":draft_id})
            )?,
            discarded
        );
        // The default list holds pending drafts only; `discarded` lists
        // rejected drafts with their notes.
        let pending = call_sql!(
            client,
            "kernel_list_draft_change_sets",
            json!({"app_id":"draft_app","customer_id":"tenant_a"})
        )?;
        assert_eq!(pending, json!({"ok":true,"data":[]}));
        let rejected = call_sql!(
            client,
            "kernel_list_draft_change_sets",
            json!({"app_id":"draft_app","customer_id":"tenant_a","status":"discarded"})
        )?;
        assert_eq!(rejected["data"].as_array().unwrap().len(), 1);
        assert_eq!(rejected["data"][0]["id"], draft_id);
        assert_eq!(rejected["data"][0]["notes"], "reviewed");
        let other_tenant = call_sql!(
            client,
            "kernel_list_draft_change_sets",
            json!({"app_id":"draft_app","customer_id":"tenant_b","status":"discarded"})
        )?;
        assert_eq!(other_tenant, json!({"ok":true,"data":[]}));
        let invalid_status = call_sql!(
            client,
            "kernel_list_draft_change_sets",
            json!({"app_id":"draft_app","customer_id":"tenant_a","status":"mainline"})
        )?;
        assert_eq!(
            invalid_status["error"]["code"],
            "contract_validation_failed"
        );
        let invalid = call_sql!(
            client,
            "kernel_update_draft_notes",
            json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":draft_id})
        )?;
        assert_error(
            &invalid,
            "draft_status_conflict",
            &format!("cannot update notes for change_set `{draft_id}` with status `discarded`"),
        );
        Ok::<_, Box<dyn std::error::Error>>(())
    })();
    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .expect("drop fixture");
    result.unwrap();
}

#[test]
fn generated_approval_and_revert_preserve_same_day_order_idempotency_and_atomicity() {
    let Some((mut client, schema_name, revision_id)) = install_fixture!() else {
        return;
    };
    let result = (|| {
        let record_id = Uuid::new_v4();
        insert_record!(client, record_id, "same-day");
        let first = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "mainline",
            "mainline",
            1,
            Some(1)
        );
        let second = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "mainline",
            "mainline",
            2,
            Some(2)
        );
        let draft = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "draft",
            "draft",
            3,
            None::<i64>
        );
        insert_version!(
            client,
            record_id,
            first,
            "mainline",
            "2026-05-01",
            Some("2026-05-01"),
            "One"
        );
        insert_version!(
            client,
            record_id,
            second,
            "mainline",
            "2026-05-01",
            None::<&str>,
            "Two"
        );
        insert_version!(
            client,
            record_id,
            draft,
            "draft",
            "2026-05-01",
            None::<&str>,
            "Three"
        );
        client.query_one(
            "select setval('change_set_lifecycle_order_seq',100,false)",
            &[],
        )?;
        client.execute(
            "update change_set set actor_id='draft-author', source_ref='proposal-3', notes='Author notes' where id=$1",
            &[&draft],
        )?;
        let approve_request =
            json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":draft});
        let approved = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            approve_request.clone()
        )?;
        assert_eq!(approved["data"]["id"], draft, "{approved}");
        let first_decision = stored_decision(&mut client, draft)?;
        assert_eq!(first_decision.0.as_deref(), Some("draft-reviewer"));
        assert_eq!(first_decision.1.as_deref(), Some("approved"));
        assert!(first_decision.2.is_some());

        // A payload-only actor can replay without replacing the first decision.
        client.batch_execute("reset kernel.actor_id")?;
        assert_eq!(
            call_sql!(client, "kernel_approve_draft_change_set", approve_request)?,
            approved
        );
        client.batch_execute("set kernel.actor_id='draft-reviewer'")?;
        assert_eq!(stored_decision(&mut client, draft)?, first_decision);
        let mut opted_in = opted_in_diff(&mut client, draft)?;
        assert_diff_decision(&opted_in, &first_decision);

        let legacy_request = diff_request(draft);
        let legacy = call_sql!(client, "kernel_change_set_diff", legacy_request.clone())?;
        assert_eq!(legacy["ok"], true, "{legacy}");
        assert!(!legacy["data"].as_object().unwrap().contains_key("decision"));
        opted_in.as_object_mut().unwrap().remove("decision");
        assert_eq!(opted_in, legacy["data"]);
        let mut explicit = legacy_request;
        explicit["include_decision"] = json!(false);
        assert_eq!(
            call_sql!(client, "kernel_change_set_diff", explicit.clone())?,
            legacy
        );
        for invalid in [json!(null), json!("true"), json!(1)] {
            explicit["include_decision"] = invalid;
            let rejected = call_sql!(client, "kernel_change_set_diff", explicit.clone())?;
            assert_eq!(
                rejected["error"]["code"], "contract_validation_failed",
                "{rejected}"
            );
        }
        let original_metadata: Value = client
            .query_one(
                "select jsonb_build_array(actor_id, source_kind, source_ref, notes) from change_set where id = $1",
                &[&draft],
            )?
            .get(0);
        assert_eq!(
            original_metadata,
            json!(["draft-author", "fixture", "proposal-3", "Author notes"])
        );
        let prior_end: Option<chrono::NaiveDate> = client
            .query_one(
                "select effective_end from company_version where change_set_id=$1",
                &[&second],
            )?
            .get(0);
        assert_eq!(prior_end.unwrap().to_string(), "2026-05-01");

        let request = json!({
            "app_id":"draft_app","customer_id":"tenant_a","change_set_id":draft,
            "actor_id":"draft-reviewer","idempotency_key":"revert-three","notes":"undo"
        });
        let reverted = call_sql!(client, "kernel_revert_change_set", request.clone())?;
        assert_eq!(reverted["ok"], true, "{reverted}");
        let mut changed_request = request.clone();
        changed_request["notes"] = json!("different notes");
        let conflict = call_sql!(client, "kernel_revert_change_set", changed_request)?;
        assert_eq!(
            conflict["error"],
            json!({
                "code": "idempotency_conflict",
                "message": "Idempotency key was reused for a different request",
                "details": [{
                    "path": "idempotency_key",
                    "code": "idempotency_conflict",
                    "message": "Key `revert-three` was reused. To retry, replay the exact original request with the same key. If the prior outcome is uncertain, check the persisted outcome before submitting another operation. Use a new idempotency key only for a genuinely new operation."
                }]
            })
        );
        assert_eq!(
            call_sql!(client, "kernel_revert_change_set", request)?,
            reverted
        );
        let restored_end: Option<chrono::NaiveDate> = client
            .query_one(
                "select effective_end from company_version where change_set_id=$1",
                &[&second],
            )?
            .get(0);
        assert_eq!(restored_end, None);
        let audit = client.query_one(
            "select source_kind,source_ref,actor_id,created_order=applied_order as same_order,request_fingerprint from change_set where id=$1",
            &[&reverted["data"]["id"].as_i64().unwrap()],
        )?;
        assert_eq!(audit.get::<_, String>("source_kind"), "revert");
        assert_eq!(audit.get::<_, String>("source_ref"), draft.to_string());
        assert_eq!(
            stored_decision(&mut client, reverted["data"]["id"].as_i64().unwrap())?,
            (None, None, None)
        );
        assert_eq!(stored_decision(&mut client, draft)?, first_decision);
        assert_diff_decision(&opted_in_diff(&mut client, draft)?, &first_decision);
        let reversal = opted_in_diff(&mut client, reverted["data"]["id"].as_i64().unwrap())?;
        assert_eq!(reversal["source_change_set_id"], draft);
        assert!(reversal.get("decision").is_none(), "{reversal}");
        assert!(audit.get::<_, bool>("same_order"));
        let fingerprint_input = json!({
            "app_id":"draft_app","customer_id":"tenant_a","schema_revision_id":revision_id,
            "actor_id":"draft-reviewer","source_kind":"revert","source_ref":draft.to_string(),
            "idempotency_key":"revert-three","change_type_id":null,"notes":"undo",
            "mode":"mainline","revert_target_change_set_id":draft
        });
        let expected_fingerprint: String = client
            .query_one(
                "select kernel_canonical_json($1::jsonb)",
                &[&fingerprint_input],
            )?
            .get(0);
        assert_eq!(
            audit.get::<_, String>("request_fingerprint"),
            expected_fingerprint
        );

        let ordinary_approval = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":first})
        )?;
        assert_error(
            &ordinary_approval,
            "draft_status_conflict",
            &format!("cannot approve change_set `{first}` with status `mainline`"),
        );

        let relation_target = Uuid::new_v4();
        let relation_source = Uuid::new_v4();
        insert_record!(client, relation_target, "draft-target");
        insert_record!(client, relation_source, "draft-source");
        let relation_draft = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "draft",
            "draft",
            10,
            None::<i64>
        );
        insert_version!(
            client,
            relation_target,
            relation_draft,
            "draft",
            "2026-06-01",
            None::<&str>,
            "Target"
        );
        client.execute(
            "insert into company_version(id,record_id,app_id,customer_id,stage,effective_start,change_set_id,name,parent) values($1,$2,'draft_app','tenant_a','draft','2026-06-01',$3,'Source',$4)",
            &[&Uuid::new_v4(),&relation_source,&relation_draft,&relation_target],
        )?;
        client.batch_execute("reset kernel.actor_id")?;
        let relation_approved = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":relation_draft,
                "actor_id":"request-only-reviewer"})
        )?;
        client.batch_execute("set kernel.actor_id='draft-reviewer'")?;
        assert_eq!(
            relation_approved["data"]["id"], relation_draft,
            "{relation_approved}"
        );
        let unbound_decision = stored_decision(&mut client, relation_draft)?;
        assert_eq!(unbound_decision.0, None);
        assert_eq!(unbound_decision.1.as_deref(), Some("approved"));
        assert!(unbound_decision.2.is_some());
        assert_diff_decision(
            &opted_in_diff(&mut client, relation_draft)?,
            &unbound_decision,
        );

        let duplicate_left = Uuid::new_v4();
        let duplicate_right = Uuid::new_v4();
        insert_record!(client, duplicate_left, "duplicate-left");
        insert_record!(client, duplicate_right, "duplicate-right");
        let duplicate_draft = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "draft",
            "draft",
            15,
            None::<i64>
        );
        insert_version!(
            client,
            duplicate_left,
            duplicate_draft,
            "draft",
            "2026-08-01",
            None::<&str>,
            "Duplicate"
        );
        insert_version!(
            client,
            duplicate_right,
            duplicate_draft,
            "draft",
            "2026-08-01",
            None::<&str>,
            "Duplicate"
        );
        let duplicate = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":duplicate_draft})
        )?;
        assert_eq!(duplicate["error"]["code"], "unique_field_conflict");
        assert_eq!(duplicate["error"]["details"][0]["message"], "company");
        let duplicate_stages: Vec<String> = client
            .query(
                "select stage from company_version where change_set_id=$1 order by record_id",
                &[&duplicate_draft],
            )?
            .into_iter()
            .map(|row| row.get(0))
            .collect();
        assert_eq!(duplicate_stages, vec!["draft", "draft"]);

        let stale_record = Uuid::new_v4();
        insert_record!(client, stale_record, "stale");
        let stale_draft = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "draft",
            "draft",
            20,
            None::<i64>
        );
        insert_version!(
            client,
            stale_record,
            stale_draft,
            "draft",
            "2026-06-01",
            None::<&str>,
            "Draft"
        );
        let later = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "mainline",
            "mainline",
            21,
            Some(21)
        );
        insert_version!(
            client,
            stale_record,
            later,
            "mainline",
            "2026-05-01",
            None::<&str>,
            "Later"
        );
        let stale = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":stale_draft})
        )?;
        assert_eq!(stale["error"]["code"], "stale_draft");
        let status: String = client
            .query_one("select status from change_set where id=$1", &[&stale_draft])?
            .get(0);
        assert_eq!(status, "draft");
        let invalid_revert = call_sql!(
            client,
            "kernel_revert_change_set",
            json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":stale_draft})
        )?;
        assert_error(
            &invalid_revert,
            "revert_conflict",
            &format!("change_set `{stale_draft}` has status `draft`, not `mainline`"),
        );

        let conflict_record = Uuid::new_v4();
        insert_record!(client, conflict_record, "conflict");
        let target = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "mainline",
            "mainline",
            30,
            Some(30)
        );
        let tip = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "mainline",
            "mainline",
            31,
            Some(31)
        );
        insert_version!(
            client,
            conflict_record,
            target,
            "mainline",
            "2026-06-01",
            Some("2026-06-30"),
            "Target"
        );
        insert_version!(
            client,
            conflict_record,
            tip,
            "mainline",
            "2026-07-01",
            None::<&str>,
            "Tip"
        );
        let conflict = call_sql!(
            client,
            "kernel_revert_change_set",
            json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":target,"idempotency_key":"reject-target"})
        )?;
        assert_eq!(conflict["error"]["code"], "revert_conflict");
        let target_stage: String = client
            .query_one(
                "select stage from company_version where change_set_id=$1",
                &[&target],
            )?
            .get(0);
        assert_eq!(target_stage, "mainline");
        let residue: i64 = client
            .query_one(
                "select count(*) from change_set where idempotency_key='reject-target'",
                &[],
            )?
            .get(0);
        assert_eq!(residue, 0);
        Ok::<_, Box<dyn std::error::Error>>(())
    })();
    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .expect("drop fixture");
    result.unwrap();
}

#[test]
fn draft_record_events_find_later_publications_and_reversals() {
    let Some((mut client, schema_name, revision_id)) = install_fixture!() else {
        return;
    };
    let result = (|| {
        let company = Uuid::new_v4();
        let unrelated = Uuid::new_v4();
        let apply = |client: &mut postgres::Client, mode: &str, key: &str, writes: Value| {
            let receipt = call_sql!(
                client,
                "kernel_apply_change_set",
                json!({
                    "app_id":"draft_app", "customer_id":"tenant_a", "schema_revision_id":revision_id,
                    "mode":mode, "source_kind":"user", "idempotency_key":key, "writes":writes
                })
            )?;
            assert_eq!(receipt["ok"], true, "{receipt}");
            Ok::<_, postgres::Error>(receipt["data"]["id"].as_i64().unwrap())
        };
        let update = |record: Uuid, date: &str, name: &str| {
            json!({
                "model_id":"company", "record_key":{"type":"record_id","value":record},
                "effective_start":date, "values":{"name":{"type":"text","value":name}}
            })
        };
        let baseline = apply(
            &mut client,
            "mainline",
            "record-events-baseline",
            json!([
                {"model_id":"company", "new_record_id":company, "effective_start":"2026-05-01",
                 "values":{"name":{"type":"text","value":"Original company"}}},
                {"model_id":"company", "new_record_id":unrelated, "effective_start":"2026-05-01",
                 "values":{"name":{"type":"text","value":"Unrelated company"}}}
            ]),
        )?;
        let draft = apply(
            &mut client,
            "draft",
            "record-events-draft",
            json!([
                update(company, "2026-06-01", "Proposed company"),
                update(unrelated, "2026-06-01", "Proposed unrelated company")
            ]),
        )?;
        let events = |client: &mut postgres::Client, record: Uuid| {
            client
                .query(
                    "select event_kind, event_id
                     from change_set d join schema_revision s on s.id=d.schema_revision_id
                     cross join lateral jsonb_array_elements(s.schema->'models') as model(value)
                     cross join lateral kernel_draft_record_events(
                       model.value, d.app_id, d.customer_id, $1, d.id, d.created_order
                     )
                     where d.id=$2 and model.value->>'id'='company'
                     order by event_order, event_id",
                    &[&record, &draft],
                )
                .map(|rows| {
                    rows.into_iter()
                        .map(|row| (row.get::<_, String>(0), row.get::<_, i64>(1)))
                        .collect::<Vec<_>>()
                })
        };
        assert!(events(&mut client, company)?.is_empty());
        let first = apply(
            &mut client,
            "mainline",
            "record-events-first",
            json!([update(company, "2026-07-01", "July company")]),
        )?;
        let first_event = ("updated".to_owned(), first);
        assert_eq!(
            events(&mut client, company)?,
            std::slice::from_ref(&first_event)
        );
        let second = apply(
            &mut client,
            "mainline",
            "record-events-second",
            json!([update(company, "2026-08-01", "August company")]),
        )?;
        assert_eq!(
            events(&mut client, company)?,
            [first_event.clone(), ("updated".to_owned(), second)]
        );
        let approval = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            diff_request(draft)
        )?;
        let first_update = format!("company:{company} updated by change_set `{first}`");
        assert_eq!(approval["ok"], false, "{approval}");
        assert_eq!(approval["error"]["code"], "stale_draft", "{approval}");
        assert_eq!(approval["error"]["message"], first_update, "{approval}");
        assert_eq!(
            approval["error"]["details"].as_array().unwrap().len(),
            1,
            "{approval}"
        );
        assert_eq!(
            approval["error"]["details"][0]["code"], "record_changed",
            "{approval}"
        );
        assert_eq!(
            approval["error"]["details"][0]["model_id"], "company",
            "{approval}"
        );
        assert_eq!(
            approval["error"]["details"][0]["record_id"],
            json!(company),
            "{approval}"
        );
        assert!(approval["error"]["details"][0]["observed_order"]
            .as_i64()
            .is_some_and(|o| o > 0));

        let mut request = diff_request(second);
        request["idempotency_key"] = json!("record-events-revert-second");
        let reverted = call_sql!(client, "kernel_revert_change_set", request)?;
        assert_eq!(reverted["ok"], true, "{reverted}");
        let reversal = reverted["data"]["id"].as_i64().unwrap();
        assert_eq!(
            events(&mut client, company)?,
            [first_event, ("reverted".to_owned(), reversal)]
        );
        assert!(events(&mut client, unrelated)?.is_empty());
        let as_of_draft: i64 = client
            .query_one(
                "select change_set_id from company_version
                 where record_id=$1 and stage='mainline' and effective_start<='2026-06-01'
                 order by effective_start desc limit 1",
                &[&company],
            )?
            .get(0);
        assert_eq!(as_of_draft, baseline);

        let approval = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            diff_request(draft)
        )?;
        assert_eq!(approval["ok"], false, "{approval}");
        assert_eq!(approval["error"]["code"], "stale_draft", "{approval}");
        assert_eq!(
            approval["error"]["message"],
            format!("company:{company} reverted by change_set `{reversal}`; {first_update}"),
            "{approval}"
        );
        assert_eq!(
            approval["error"]["details"].as_array().unwrap().len(),
            1,
            "{approval}"
        );
        assert_eq!(
            approval["error"]["details"][0]["code"], "record_changed",
            "{approval}"
        );
        assert_eq!(
            approval["error"]["details"][0]["model_id"], "company",
            "{approval}"
        );
        assert_eq!(
            approval["error"]["details"][0]["record_id"],
            json!(company),
            "{approval}"
        );
        assert!(approval["error"]["details"][0]["observed_order"]
            .as_i64()
            .is_some_and(|o| o > 0));
        let status: String = client
            .query_one("select status from change_set where id=$1", &[&draft])?
            .get(0);
        assert_eq!(status, "draft");
        Ok::<_, postgres::Error>(())
    })();
    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .expect("drop fixture");
    result.unwrap();
}

#[test]
fn generated_revert_preserves_all_models_and_dates_after_a_later_conflict() {
    let Some((mut client, schema_name, revision_id)) = install_fixture!() else {
        return;
    };
    let result = (|| {
        let company = Uuid::new_v4();
        let employee = Uuid::new_v4();
        let apply = |client: &mut postgres::Client, key: &str, writes: Value| {
            let receipt = call_sql!(
                client,
                "kernel_apply_change_set",
                json!({
                    "app_id": "draft_app", "customer_id": "tenant_a", "schema_revision_id": revision_id,
                    "mode": "mainline", "source_kind": "user", "idempotency_key": key, "writes": writes
                })
            )?;
            assert_eq!(receipt["ok"], true, "{receipt}");
            Ok::<_, postgres::Error>(receipt["data"]["id"].as_i64().unwrap())
        };
        let update = |model: &str, id: Uuid, date: &str, name: &str| {
            json!({
                "model_id": model, "record_key": {"type": "record_id", "value": id},
                "effective_start": date, "values": {"name": {"type": "text", "value": name}}
            })
        };
        let original = apply(
            &mut client,
            "revert-mixed-model-original",
            json!([
                {"model_id":"company", "new_record_id":company, "effective_start":"2026-05-01",
                 "values":{"name":{"type":"text","value":"Original company"}}},
                {"model_id":"employee", "new_record_id":employee, "effective_start":"2026-05-01",
                 "values":{"name":{"type":"text","value":"Original employee"},
                           "employer":{"type":"relation","value":{"type":"record_id","value":company}}}}
            ]),
        )?;
        let target = apply(
            &mut client,
            "revert-mixed-model-target",
            json!([
                update("company", company, "2026-07-01", "Company in July"),
                update("employee", employee, "2026-06-01", "Employee in June"),
                update("company", company, "2026-06-01", "Company in June"),
            ]),
        )?;
        let later = apply(
            &mut client,
            "revert-mixed-model-later",
            json!([update(
                "employee",
                employee,
                "2026-08-01",
                "Employee in August"
            )]),
        )?;
        let request = |id: i64, key: &str| {
            json!({
                "app_id":"draft_app","customer_id":"tenant_a","change_set_id":id,
                "idempotency_key":key
            })
        };
        let target_request = request(target, "revert-mixed-model-receipt");
        let refused = call_sql!(client, "kernel_revert_change_set", target_request.clone())?;
        assert_error(
            &refused,
            "revert_conflict",
            &format!("record `{employee}` has a later mainline version at 2026-08-01 from change_set `{later}`"),
        );
        let target_rows = |client: &mut postgres::Client| {
            client.query_one(
                "select jsonb_agg(jsonb_build_array(model, effective_start, stage) order by model, effective_start)
                 from (
                   select 'company' model, effective_start, stage from company_version where change_set_id=$1
                   union all
                   select 'employee' model, effective_start, stage from employee_version where change_set_id=$1
                 ) versions",
                &[&target],
            ).map(|row| row.get::<_, Value>(0))
        };
        let stages = |stage| {
            json!([
                ["company", "2026-06-01", stage],
                ["company", "2026-07-01", stage],
                ["employee", "2026-06-01", stage],
            ])
        };
        assert_eq!(target_rows(&mut client)?, stages("mainline"));
        let absent: bool = client
            .query_one(
                "select not exists (select 1 from change_set where idempotency_key='revert-mixed-model-receipt')",
                &[],
            )?
            .get(0);
        assert!(absent);

        let reverted_later = call_sql!(
            client,
            "kernel_revert_change_set",
            request(later, "revert-mixed-model-later-receipt")
        )?;
        assert_eq!(reverted_later["ok"], true, "{reverted_later}");
        let reverted = call_sql!(client, "kernel_revert_change_set", target_request.clone())?;
        assert_eq!(reverted["ok"], true, "{reverted}");
        assert_eq!(
            call_sql!(client, "kernel_revert_change_set", target_request)?,
            reverted
        );
        assert_eq!(target_rows(&mut client)?, stages("reverted"));
        let restored: Value = client
            .query_one(
                "select jsonb_build_array(c.name, c.effective_end, e.name, e.effective_end, e.employer)
                 from company_version c join employee_version e using (change_set_id)
                 where c.change_set_id=$1 and c.stage='mainline' and e.stage='mainline'",
                &[&original],
            )?
            .get(0);
        assert_eq!(
            restored,
            json!(["Original company", null, "Original employee", null, company])
        );
        Ok::<_, Box<dyn std::error::Error>>(())
    })();
    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .expect("drop fixture");
    result.unwrap();
}

#[test]
fn generated_approval_and_revert_check_shortened_relation_columns() {
    let Some((mut client, schema_name, revision_id)) = install_fixture!() else {
        return;
    };
    let result = (|| {
        let former = Uuid::new_v4();
        let current = Uuid::new_v4();
        let employee = Uuid::new_v4();
        let apply = |client: &mut postgres::Client, mode: &str, key: &str, writes: Value| {
            let receipt = call_sql!(
                client,
                "kernel_apply_change_set",
                json!({
                    "app_id":"draft_app", "customer_id":"tenant_a", "schema_revision_id":revision_id,
                    "mode":mode, "source_kind":"user", "idempotency_key":key, "writes":writes
                })
            )?;
            assert_eq!(receipt["ok"], true, "{receipt}");
            Ok::<_, postgres::Error>(receipt["data"]["id"].as_i64().unwrap())
        };
        let link = |id| json!({"type":"relation","value":{"type":"record_id","value":id}});
        let hire = |id| {
            json!({
                "model_id":"employee","new_record_id":id,"effective_start":"2026-05-01",
                "values":{"name":{"type":"text","value":"Alice"},(LONG_EMPLOYER):link(former)}
            })
        };
        apply(
            &mut client,
            "mainline",
            "companies",
            json!([
                {"model_id":"company","new_record_id":former,"effective_start":"2026-05-01",
                 "values":{"name":{"type":"text","value":"Acme"}}},
                {"model_id":"company","new_record_id":current,"effective_start":"2026-05-01",
                 "values":{"name":{"type":"text","value":"Zenith"}}}
            ]),
        )?;
        let draft = apply(
            &mut client,
            "draft",
            "proposed",
            json!([hire(Uuid::new_v4())]),
        )?;
        apply(&mut client, "mainline", "original", json!([hire(employee)]))?;
        let update = apply(
            &mut client,
            "mainline",
            "redirect",
            json!([{
                "model_id":"employee","record_key":{"type":"record_id","value":employee},
                "effective_start":"2026-05-01","values":{(LONG_EMPLOYER):link(current)}
            }]),
        )?;
        apply(
            &mut client,
            "mainline",
            "remove",
            json!([{
                "model_id":"company","record_key":{"type":"record_id","value":former},
                "effective_start":"2026-05-01","tombstones_record":true
            }]),
        )?;

        // Discovery supplies the lock and policy checks, independently of visibility validation.
        let targets: Value = client
            .query_one(
                "select kernel_draft_relation_targets(s.schema, m, to_jsonb(v))
             from employee_version v join schema_revision s on s.id=$1
             cross join lateral jsonb_array_elements(s.schema->'models') m
             where v.change_set_id=$2 and m->>'id'='employee'",
                &[&revision_id, &draft],
            )?
            .get(0);
        assert_eq!(targets, json!([{"model_id":"company","record_id":former}]));
        let approval = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":draft})
        )?;
        let reversal = call_sql!(
            client,
            "kernel_revert_change_set",
            json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":update,
                   "idempotency_key":"undo-redirect"})
        )?;
        for refusal in [approval, reversal] {
            assert_eq!(refusal["error"]["code"], "tombstoned_record", "{refusal}");
        }
        let unchanged: bool = client.query_one(
            "select exists (select 1 from employee_version where change_set_id=$1 and stage='draft')
                and exists (select 1 from employee_version where change_set_id=$2 and stage='mainline')
                and not exists (select 1 from change_set where idempotency_key='undo-redirect')",
            &[&draft, &update],
        )?.get(0);
        assert!(unchanged);
        Ok::<_, postgres::Error>(())
    })();
    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .expect("drop fixture");
    result.unwrap();
}

#[test]
fn generated_revert_restores_same_day_declared_and_custom_relations() {
    let Some((mut client, schema_name, revision_id)) = install_fixture!() else {
        return;
    };
    let result = (|| {
        let acme_id = Uuid::new_v4();
        let zenith_id = Uuid::new_v4();
        let employee_id = Uuid::new_v4();
        insert_record!(client, acme_id, "acme");
        insert_record!(client, zenith_id, "zenith");
        client.execute(
            "insert into employee_record(id,app_id,customer_id) values($1,'draft_app','tenant_a')",
            &[&employee_id],
        )?;

        let company_change = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "mainline",
            "mainline",
            1,
            Some(1)
        );
        insert_version!(
            client,
            acme_id,
            company_change,
            "mainline",
            "2026-05-01",
            None::<&str>,
            "Acme"
        );
        insert_version!(
            client,
            zenith_id,
            company_change,
            "mainline",
            "2026-05-01",
            None::<&str>,
            "Zenith"
        );

        let first = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "mainline",
            "mainline",
            2,
            Some(2)
        );
        let second = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "mainline",
            "mainline",
            3,
            Some(3)
        );
        let acme_custom = json!([{
            "field_id":"home_company",
            "type":"relation",
            "value":{"type":"record_id","value":acme_id}
        }]);
        let zenith_custom = json!([{
            "field_id":"home_company",
            "type":"relation",
            "value":{"type":"record_id","value":zenith_id}
        }]);
        client.execute(
            r#"insert into employee_version(
              id,record_id,app_id,customer_id,stage,effective_start,effective_end,
              change_set_id,applied_at,name,employer,custom_fields
            ) values($1,$2,'draft_app','tenant_a','mainline','2026-05-01','2026-05-01',$3,now(),'Alice',$4,$5)"#,
            &[&Uuid::new_v4(), &employee_id, &first, &acme_id, &acme_custom],
        )?;
        client.execute(
            r#"insert into employee_version(
              id,record_id,app_id,customer_id,stage,effective_start,effective_end,
              change_set_id,applied_at,name,employer,custom_fields
            ) values($1,$2,'draft_app','tenant_a','mainline','2026-05-01',null,$3,now(),'Alice',$4,$5)"#,
            &[
                &Uuid::new_v4(),
                &employee_id,
                &second,
                &zenith_id,
                &zenith_custom,
            ],
        )?;
        client.query_one(
            "select setval('change_set_lifecycle_order_seq',100,false)",
            &[],
        )?;

        let reverted = call_sql!(
            client,
            "kernel_revert_change_set",
            json!({
                "app_id":"draft_app",
                "customer_id":"tenant_a",
                "change_set_id":second,
                "idempotency_key":"revert-employee-home-company"
            })
        )?;
        assert_eq!(reverted["ok"], true, "{reverted:#}");

        let restored = client.query_one(
            "select effective_end,employer,custom_fields from employee_version where change_set_id=$1 and stage='mainline'",
            &[&first],
        )?;
        assert_eq!(restored.get::<_, Option<chrono::NaiveDate>>(0), None);
        assert_eq!(restored.get::<_, Uuid>(1), acme_id);
        assert_eq!(restored.get::<_, Value>(2), acme_custom);
        let reverted_stage: String = client
            .query_one(
                "select stage from employee_version where change_set_id=$1",
                &[&second],
            )?
            .get(0);
        assert_eq!(reverted_stage, "reverted");
        Ok::<_, Box<dyn std::error::Error>>(())
    })();
    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .expect("drop fixture");
    result.unwrap();
}

fn assert_error(value: &Value, code: &str, message: &str) {
    assert_eq!(
        value,
        &json!({"ok":false,"error":{"code":code,"message":message,"details":[]}})
    );
}

#[test]
fn agent_actors_default_to_drafts_only_and_honor_agent_writes_allow_mainline() {
    let Some((mut client, schema_name, revision_id)) = install_fixture!() else {
        return;
    };
    let result = (|| {
        let principal: String = client.query_one("select session_user::text", &[])?.get(0);
        // Bind an agent actor and a service actor on this policy-absent schema.
        for (actor_id, actor_kind) in [("bot-agent", "agent"), ("sync-worker", "service")] {
            let bound = call_sql!(
                client,
                "kernel_bind_actor_membership",
                json!({
                    "principal_name": principal,
                    "app_id": "draft_app",
                    "customer_id": "tenant_a",
                    "actor_id": actor_id,
                    "role": "reviewer",
                    "actor_kind": actor_kind
                })
            )?;
            assert_eq!(bound["ok"], true, "{bound:#}");
        }

        // Human actor creates a baseline company record on mainline.
        let company_id = Uuid::new_v4();
        let created = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "draft-reviewer",
                "source_kind": "user",
                "idempotency_key": "agent-policy-seed",
                "writes": [{
                    "model_id": "company",
                    "new_record_id": company_id,
                    "effective_start": "2026-01-01",
                    "values": {"name": {"type": "text", "value": "Acme"}}
                }]
            })
        )?;
        assert_eq!(created["ok"], true, "{created:#}");

        // Service actor can still write mainline directly.
        client.batch_execute("set kernel.actor_id='sync-worker'")?;
        let svc_write = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "sync-worker",
                "source_kind": "integration_crm",
                "idempotency_key": "agent-policy-service-ok",
                "writes": [{
                    "model_id": "company",
                    "record_key": {"type": "record_id", "value": company_id},
                    "effective_start": "2026-01-02",
                    "values": {"name": {"type": "text", "value": "Acme Sync"}}
                }]
            })
        )?;
        client.batch_execute("set kernel.actor_id='draft-reviewer'")?;
        assert_eq!(svc_write["ok"], true, "{svc_write:#}");

        // 1. Default (no agent_writes declared): agent mainline write is refused.
        let refused_default = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "bot-agent",
                "source_kind": "agent",
                "source_ref": "run-1",
                "idempotency_key": "agent-default-refused",
                "writes": [{
                    "model_id": "company",
                    "record_key": {"type": "record_id", "value": company_id},
                    "effective_start": "2026-01-03",
                    "values": {"name": {"type": "text", "value": "Unauthorized"}}
                }]
            })
        )?;
        assert_eq!(refused_default["ok"], false, "{refused_default:#}");
        assert_eq!(refused_default["error"]["code"], "authorization_denied");
        assert_eq!(
            refused_default["error"]["details"][0]["code"],
            "agent_mainline_forbidden"
        );

        // Agent draft with non-agent source_kind is refused.
        let bad_provenance = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "draft",
                "actor_id": "bot-agent",
                "source_kind": "user",
                "idempotency_key": "agent-bad-provenance",
                "writes": [{
                    "model_id": "company",
                    "record_key": {"type": "record_id", "value": company_id},
                    "effective_start": "2026-01-03",
                    "values": {"name": {"type": "text", "value": "Draft Bad Prov"}}
                }]
            })
        )?;
        assert_eq!(bad_provenance["ok"], false, "{bad_provenance:#}");
        assert_eq!(
            bad_provenance["error"]["details"][0]["code"],
            "agent_provenance_required"
        );

        // Agent draft with source_kind = "agent" + source_ref succeeds.
        let run_id = "agent-policy-run-1";
        let run = call_sql!(
            client,
            "kernel_record_agent_run",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "run_id": run_id,
                "agent_identity_id": "bot-agent",
                "execution_profile_id": "default",
                "status": "completed"
            })
        )?;
        assert_eq!(run["ok"], true, "{run:#}");
        let draft_ok = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "draft",
                "actor_id": "bot-agent",
                "source_kind": "agent",
                "source_ref": run_id,
                "idempotency_key": "agent-draft-ok",
                "writes": [{
                    "model_id": "company",
                    "record_key": {"type": "record_id", "value": company_id},
                    "effective_start": "2026-01-03",
                    "values": {"name": {"type": "text", "value": "Draft OK"}}
                }]
            })
        )?;
        assert_eq!(draft_ok["ok"], true, "{draft_ok:#}");

        // Agent cannot self-approve its own draft or revert mainline on a policy-absent schema.
        let draft_id = draft_ok["data"]["id"].as_i64().expect("draft id");
        let self_approve = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "actor_id": "bot-agent",
                "change_set_id": draft_id
            })
        )?;
        assert_eq!(self_approve["ok"], false, "{self_approve:#}");
        assert_eq!(self_approve["error"]["code"], "authorization_denied");

        let mainline_id = created["data"]["id"].as_i64().expect("mainline id");
        let agent_revert = call_sql!(
            client,
            "kernel_revert_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "actor_id": "bot-agent",
                "change_set_id": mainline_id,
                "idempotency_key": "agent-revert-refused"
            })
        )?;
        assert_eq!(agent_revert["ok"], false, "{agent_revert:#}");
        assert_eq!(agent_revert["error"]["code"], "authorization_denied");

        // Draft-only new subject row (no mainline version yet) must still be classified as 'create'.
        let draft_only_record_id = Uuid::new_v4();
        let seeded_draft = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "draft",
                "actor_id": "bot-agent",
                "source_kind": "agent",
                "source_ref": run_id,
                "idempotency_key": "agent-draft-seed-subject",
                "writes": [{
                    "model_id": "company",
                    "new_record_id": draft_only_record_id,
                    "effective_start": "2026-01-03",
                    "values": {"name": {"type": "text", "value": "Draft Seeded"}}
                }]
            })
        )?;
        assert_eq!(seeded_draft["ok"], true, "{seeded_draft:#}");

        // 2. Activate a schema revision with agent_writes allowing update on company_update (touches: ["name"]).
        let mut schema_with_policy = compiled_schema().schema;
        schema_with_policy.change_types[0].touches = vec![FieldId::from("name")];
        schema_with_policy.agent_writes = Some(kernel::AgentWritesPolicy {
            default: "draft".to_string(),
            allow_mainline: vec![kernel::AgentWriteAllowance {
                change_type: ChangeTypeId::from("company_update"),
                operations: vec![kernel::AgentWriteOperation::Update],
            }],
        });
        let policy_schema_json = serde_json::to_value(&schema_with_policy)?;
        client.execute(
            "update schema_revision set schema = $1, base_schema = $1 where id = $2",
            &[&policy_schema_json, &revision_id],
        )?;

        // Allowed change_type + update succeeds on mainline.
        let allowed_update = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "bot-agent",
                "source_kind": "agent",
                "source_ref": run_id,
                "change_type_id": "company_update",
                "idempotency_key": "agent-allowed-update",
                "writes": [{
                    "model_id": "company",
                    "record_key": {"type": "record_id", "value": company_id},
                    "effective_start": "2026-01-04",
                    "values": {"name": {"type": "text", "value": "Acme Allowed"}}
                }]
            })
        )?;
        assert_eq!(allowed_update["ok"], true, "{allowed_update:#}");

        // Allowed mainline write with spoofed non-agent source_kind is refused.
        let spoofed_mainline = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "bot-agent",
                "source_kind": "user",
                "change_type_id": "company_update",
                "idempotency_key": "agent-spoofed-mainline",
                "writes": [{
                    "model_id": "company",
                    "record_key": {"type": "record_id", "value": company_id},
                    "effective_start": "2026-01-04",
                    "values": {"name": {"type": "text", "value": "Spoofed"}}
                }]
            })
        )?;
        assert_eq!(spoofed_mainline["ok"], false, "{spoofed_mainline:#}");
        assert_eq!(
            spoofed_mainline["error"]["details"][0]["code"],
            "agent_provenance_required"
        );

        // Disallowed create via new_record_id on an update-only rule is refused.
        let refused_ext_create = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "bot-agent",
                "source_kind": "agent",
                "source_ref": run_id,
                "change_type_id": "company_update",
                "idempotency_key": "agent-refused-ext-create",
                "writes": [{
                    "model_id": "company",
                    "new_record_id": Uuid::new_v4(),
                    "effective_start": "2026-01-05",
                    "values": {"name": {"type": "text", "value": "Sneaky Create"}}
                }]
            })
        )?;
        assert_eq!(refused_ext_create["ok"], false, "{refused_ext_create:#}");
        assert_eq!(
            refused_ext_create["error"]["details"][0]["code"],
            "agent_mainline_forbidden"
        );

        // Disallowed create via draft-seeded record_id (no mainline version yet) is refused.
        let refused_draft_seeded = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "bot-agent",
                "source_kind": "agent",
                "source_ref": run_id,
                "change_type_id": "company_update",
                "idempotency_key": "agent-refused-draft-seeded",
                "writes": [{
                    "model_id": "company",
                    "record_key": {"type": "record_id", "value": draft_only_record_id},
                    "effective_start": "2026-01-05",
                    "values": {"name": {"type": "text", "value": "Bypass Attempt"}}
                }]
            })
        )?;
        assert_eq!(
            refused_draft_seeded["ok"], false,
            "{refused_draft_seeded:#}"
        );
        assert_eq!(
            refused_draft_seeded["error"]["details"][0]["code"],
            "agent_mainline_forbidden"
        );

        // Field outside change_type.touches ("status") is refused on agent mainline update.
        let refused_field = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "bot-agent",
                "source_kind": "agent",
                "source_ref": run_id,
                "change_type_id": "company_update",
                "idempotency_key": "agent-refused-field-scope",
                "writes": [{
                    "model_id": "company",
                    "record_key": {"type": "record_id", "value": company_id},
                    "effective_start": "2026-01-05",
                    "values": {"status": {"type": "enum", "value": "active"}}
                }]
            })
        )?;
        assert_eq!(refused_field["ok"], false, "{refused_field:#}");
        assert_eq!(
            refused_field["error"]["details"][0]["code"],
            "agent_mainline_forbidden"
        );

        // Disallowed tombstone delete on an update-only rule is refused.
        let refused_delete = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "bot-agent",
                "source_kind": "agent",
                "source_ref": run_id,
                "change_type_id": "company_update",
                "idempotency_key": "agent-refused-delete",
                "writes": [{
                    "model_id": "company",
                    "record_key": {"type": "record_id", "value": company_id},
                    "effective_start": "2026-01-05",
                    "tombstones_record": true
                }]
            })
        )?;
        assert_eq!(refused_delete["ok"], false, "{refused_delete:#}");
        assert_eq!(
            refused_delete["error"]["details"][0]["code"],
            "agent_mainline_forbidden"
        );

        // Disallowed operation (create) on allowed change_type is refused.
        let refused_create = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "bot-agent",
                "source_kind": "agent",
                "source_ref": run_id,
                "change_type_id": "company_update",
                "idempotency_key": "agent-refused-create",
                "writes": [{
                    "model_id": "company",
                    "new_record_id": Uuid::new_v4(),
                    "effective_start": "2026-01-05",
                    "values": {"name": {"type": "text", "value": "New Co"}}
                }]
            })
        )?;
        assert_eq!(refused_create["ok"], false, "{refused_create:#}");
        assert_eq!(
            refused_create["error"]["details"][0]["code"],
            "agent_mainline_forbidden"
        );

        // Mixed change set (allowed update + disallowed create) is refused whole (all-or-nothing).
        let refused_mixed = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "bot-agent",
                "source_kind": "agent",
                "source_ref": run_id,
                "change_type_id": "company_update",
                "idempotency_key": "agent-refused-mixed",
                "writes": [
                    {
                        "model_id": "company",
                        "record_key": {"type": "record_id", "value": company_id},
                        "effective_start": "2026-01-06",
                        "values": {"name": {"type": "text", "value": "Should Not Persist"}}
                    },
                    {
                        "model_id": "company",
                        "new_record_id": Uuid::new_v4(),
                        "effective_start": "2026-01-06",
                        "values": {"name": {"type": "text", "value": "Disallowed Create"}}
                    }
                ]
            })
        )?;
        assert_eq!(refused_mixed["ok"], false, "{refused_mixed:#}");
        assert_eq!(
            refused_mixed["error"]["details"][0]["code"],
            "agent_mainline_forbidden"
        );
        let latest_name: String = client
            .query_one(
                "select name from company_version where record_id = $1 and stage = 'mainline' order by effective_start desc limit 1",
                &[&company_id],
            )?
            .get(0);
        assert_eq!(latest_name, "Acme Allowed");

        Ok::<_, Box<dyn std::error::Error>>(())
    })();
    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .expect("drop fixture");
    result.unwrap();
}

#[test]
fn generated_draft_discard_reason_and_atomic_replace_preserve_audit_and_rollback() {
    let Some((mut client, schema_name, revision_id)) = install_fixture!() else {
        return;
    };
    let result = (|| {
        let company_id = Uuid::new_v4();
        let seed = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "mainline",
                "actor_id": "draft-reviewer",
                "source_kind": "user",
                "idempotency_key": "replace-seed",
                "writes": [{
                    "model_id": "company",
                    "new_record_id": company_id,
                    "effective_start": "2026-01-01",
                    "values": {"name": {"type": "text", "value": "Baseline Co"}}
                }]
            })
        )?;
        assert_eq!(seed["ok"], true, "{seed:#}");
        let direct_id = seed["data"]["id"].as_i64().unwrap();
        assert_eq!(stored_decision(&mut client, direct_id)?, (None, None, None));
        assert!(opted_in_diff(&mut client, direct_id)?
            .get("decision")
            .is_none());

        let principal: String = client.query_one("select session_user::text", &[])?.get(0);
        let binding = call_sql!(
            client,
            "kernel_bind_actor_membership",
            json!({"principal_name": principal, "app_id": "draft_app", "customer_id": "tenant_a",
                "actor_id": "second-reviewer", "actor_kind": "human", "role": "reviewer"})
        )?;
        assert_eq!(binding["ok"], true, "{binding}");

        // Record the agent runs referenced by agent-authored drafts in this test.
        for run_id in [
            "run-discard",
            "run-replace",
            "run-competing",
            "run-competing-2",
        ] {
            let recorded = call_sql!(
                client,
                "kernel_record_agent_run",
                json!({
                    "app_id": "draft_app",
                    "customer_id": "tenant_a",
                    "schema_revision_id": revision_id,
                    "run_id": run_id,
                    "actor_id": "draft-reviewer",
                    "agent_identity_id": "test-agent",
                    "execution_profile_id": "test-profile"
                })
            )?;
            assert_eq!(recorded["ok"], true, "{recorded:#}");
        }

        // 1. Discard with reason stores discard_reason without overwriting notes.
        let draft_to_discard = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "draft",
                "actor_id": "draft-reviewer",
                "source_kind": "agent",
                "source_ref": "run-discard",
                "notes": "Agent reasoning stays intact",
                "idempotency_key": "discard-reason-draft",
                "writes": [{
                    "model_id": "company",
                    "record_key": {"type": "record_id", "value": company_id},
                    "effective_start": "2026-01-02",
                    "values": {"name": {"type": "text", "value": "Wrong Co"}}
                }]
            })
        )?;
        assert_eq!(draft_to_discard["ok"], true, "{draft_to_discard:#}");
        let discard_id = draft_to_discard["data"]["id"].as_i64().unwrap();
        assert!(opted_in_diff(&mut client, discard_id)?
            .get("decision")
            .is_none());
        client.batch_execute("set kernel.actor_id='second-reviewer'")?;
        let discarded = call_sql!(
            client,
            "kernel_discard_draft_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "change_set_id": discard_id,
                "reason": "Wrong target company"
            })
        )?;
        assert_eq!(discarded["ok"], true, "{discarded:#}");
        let discarded_decision = stored_decision(&mut client, discard_id)?;
        assert_eq!(discarded_decision.0.as_deref(), Some("second-reviewer"));
        assert_eq!(discarded_decision.1.as_deref(), Some("discarded"));
        assert!(discarded_decision.2.is_some());

        client.batch_execute("set kernel.actor_id='draft-reviewer'")?;
        let same_reason = call_sql!(
            client,
            "kernel_discard_draft_change_set",
            json!({"app_id": "draft_app", "customer_id": "tenant_a", "change_set_id": discard_id,
                "reason": "Wrong target company"})
        )?;
        assert_eq!(same_reason, discarded);
        let replayed_discard = call_sql!(
            client,
            "kernel_discard_draft_change_set",
            json!({"app_id": "draft_app", "customer_id": "tenant_a", "change_set_id": discard_id,
                "reason": "An attempted correction"})
        )?;
        assert_eq!(replayed_discard, discarded);
        assert_eq!(
            stored_decision(&mut client, discard_id)?,
            discarded_decision
        );
        assert_diff_decision(
            &opted_in_diff(&mut client, discard_id)?,
            &discarded_decision,
        );
        let listed_discarded = call_sql!(
            client,
            "kernel_list_draft_change_sets",
            json!({"app_id": "draft_app", "customer_id": "tenant_a", "status": "discarded"})
        )?;
        assert_eq!(listed_discarded["ok"], true, "{listed_discarded:#}");
        let entry = listed_discarded["data"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"].as_i64() == Some(discard_id))
            .expect("discarded draft listed");
        assert_eq!(entry["actor_id"], "draft-reviewer");
        assert_eq!(entry["source_kind"], "agent");
        assert_eq!(entry["source_ref"], "run-discard");
        assert_eq!(entry["notes"], "Agent reasoning stays intact");
        assert_eq!(entry["discard_reason"], "Wrong target company");
        assert!(entry["replaced_by_change_set_id"].is_null());

        // Older archived drafts have no stored decision to return.
        client.execute(
            "update change_set set decided_by_actor_id = null, decision_outcome = null, decided_at = null where id = $1",
            &[&discard_id],
        )?;
        assert!(opted_in_diff(&mut client, discard_id)?
            .get("decision")
            .is_none());

        // 2. Replace draft: failing replacement rolls back the discard atomically.
        let draft_to_replace = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "draft",
                "actor_id": "draft-reviewer",
                "source_kind": "agent",
                "source_ref": "run-replace",
                "notes": "Original proposal",
                "idempotency_key": "replace-orig-draft",
                "writes": [{
                    "model_id": "company",
                    "record_key": {"type": "record_id", "value": company_id},
                    "effective_start": "2026-01-03",
                    "values": {"name": {"type": "text", "value": "Typo Co"}}
                }]
            })
        )?;
        assert_eq!(draft_to_replace["ok"], true, "{draft_to_replace:#}");
        let orig_id = draft_to_replace["data"]["id"].as_i64().unwrap();
        client.batch_execute("set kernel.actor_id='second-reviewer'")?;

        let failed_replace = call_sql!(
            client,
            "kernel_replace_draft_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "change_set_id": orig_id,
                "reason": "Must roll back",
                "replacement": {
                    "schema_revision_id": revision_id,
                    "actor_id": "draft-reviewer",
                    "source_kind": "user",
                    "idempotency_key": "replace-fail-key",
                    "writes": [{
                        "model_id": "company",
                        "record_key": {"type": "record_id", "value": Uuid::new_v4()},
                        "effective_start": "2026-01-03",
                        "values": {"name": {"type": "text", "value": "Missing"}}
                    }]
                }
            })
        )?;
        assert_eq!(failed_replace["ok"], false, "{failed_replace:#}");
        assert_eq!(failed_replace["error"]["code"], "record_target_missing");
        let (orig_status, orig_reason, orig_replaced_by): (String, Option<String>, Option<i64>) =
            client
                .query_one(
                    "select status, discard_reason, replaced_by_change_set_id from change_set where id = $1",
                    &[&orig_id],
                )
                .map(|row| (row.get(0), row.get(1), row.get(2)))?;
        assert_eq!(orig_status, "draft");
        assert_eq!(orig_reason, None);
        assert_eq!(orig_replaced_by, None);
        assert_eq!(stored_decision(&mut client, orig_id)?, (None, None, None));

        // 3. Atomic replacement succeeds, links replaced_by_change_set_id, and supports idempotent replay.
        let replace_payload = json!({
            "app_id": "draft_app",
            "customer_id": "tenant_a",
            "change_set_id": orig_id,
            "reason": "Corrected company name",
            "replacement": {
                "schema_revision_id": revision_id,
                "actor_id": "draft-reviewer",
                "source_kind": "user",
                "notes": "Corrected proposal",
                "idempotency_key": "replace-ok-key",
                "writes": [{
                    "model_id": "company",
                    "record_key": {"type": "record_id", "value": company_id},
                    "effective_start": "2026-01-03",
                    "values": {"name": {"type": "text", "value": "Corrected Co"}}
                }]
            }
        });
        let replaced = call_sql!(
            client,
            "kernel_replace_draft_change_set",
            replace_payload.clone()
        )?;
        assert_eq!(replaced["ok"], true, "{replaced:#}");
        let replacement_id = replaced["data"]["id"].as_i64().unwrap();
        assert_eq!(
            replaced["data"]["discarded_change_set_id"].as_i64(),
            Some(orig_id)
        );
        assert!(replacement_id > orig_id);
        let replaced_decision = stored_decision(&mut client, orig_id)?;
        assert_eq!(replaced_decision.0.as_deref(), Some("second-reviewer"));
        assert_eq!(replaced_decision.1.as_deref(), Some("replaced"));
        assert!(replaced_decision.2.is_some());
        assert_eq!(
            stored_decision(&mut client, replacement_id)?,
            (None, None, None)
        );

        // Exact idempotent replay returns the same receipt for another authorized actor.
        client.batch_execute("set kernel.actor_id='draft-reviewer'")?;
        let replayed = call_sql!(client, "kernel_replace_draft_change_set", replace_payload)?;
        assert_eq!(replayed, replaced);

        // A stale reviewer cannot reject a proposal superseded by a replacement,
        // even when the rejection repeats the replacement reason.
        let late = call_sql!(
            client,
            "kernel_discard_draft_change_set",
            json!({"app_id": "draft_app", "customer_id": "tenant_a", "change_set_id": orig_id,
                "reason": "Corrected company name"})
        )?;
        assert_eq!(late["error"]["code"], "draft_status_conflict", "{late:#}");
        assert_eq!(stored_decision(&mut client, orig_id)?, replaced_decision);
        assert_eq!(
            stored_decision(&mut client, replacement_id)?,
            (None, None, None)
        );

        // Replacing with a different idempotency key fails with draft_status_conflict.
        let conflict = call_sql!(
            client,
            "kernel_replace_draft_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "change_set_id": orig_id,
                "replacement": {
                    "schema_revision_id": revision_id,
                    "actor_id": "draft-reviewer",
                    "source_kind": "user",
                    "idempotency_key": "replace-second-key",
                    "writes": [{
                        "model_id": "company",
                        "record_key": {"type": "record_id", "value": company_id},
                        "effective_start": "2026-01-03",
                        "values": {"name": {"type": "text", "value": "Another Co"}}
                    }]
                }
            })
        )?;
        assert_eq!(conflict["ok"], false, "{conflict:#}");
        assert_eq!(conflict["error"]["code"], "draft_status_conflict");
        assert_eq!(stored_decision(&mut client, orig_id)?, replaced_decision);
        assert_diff_decision(&opted_in_diff(&mut client, orig_id)?, &replaced_decision);
        assert!(opted_in_diff(&mut client, replacement_id)?
            .get("decision")
            .is_none());

        let original_metadata: Value = client
            .query_one(
                "select jsonb_build_array(status, actor_id, source_kind, source_ref, notes, discard_reason, replaced_by_change_set_id) from change_set where id = $1",
                &[&orig_id],
            )?
            .get(0);
        assert_eq!(
            original_metadata,
            json!([
                "discarded",
                "draft-reviewer",
                "agent",
                "run-replace",
                "Original proposal",
                "Corrected company name",
                replacement_id
            ])
        );

        // 4. Reusing a replacement's idempotency_key on a different pending draft fails with
        //    idempotency_conflict and leaves the competing original draft pending.
        let competing_draft = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "draft",
                "actor_id": "draft-reviewer",
                "source_kind": "agent",
                "source_ref": "run-competing",
                "notes": "Competing proposal",
                "idempotency_key": "replace-competing-orig",
                "writes": [{
                    "model_id": "company",
                    "record_key": {"type": "record_id", "value": company_id},
                    "effective_start": "2026-01-04",
                    "values": {"name": {"type": "text", "value": "Competing Co"}}
                }]
            })
        )?;
        assert_eq!(competing_draft["ok"], true, "{competing_draft:#}");
        let competing_id = competing_draft["data"]["id"].as_i64().unwrap();
        let reused_key_conflict = call_sql!(
            client,
            "kernel_replace_draft_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "change_set_id": competing_id,
                "reason": "Reused key must fail",
                "replacement": {
                    "schema_revision_id": revision_id,
                    "actor_id": "draft-reviewer",
                    "source_kind": "user",
                    "notes": "Corrected proposal",
                    "idempotency_key": "replace-ok-key",
                    "writes": [{
                        "model_id": "company",
                        "record_key": {"type": "record_id", "value": company_id},
                        "effective_start": "2026-01-03",
                        "values": {"name": {"type": "text", "value": "Corrected Co"}}
                    }]
                }
            })
        )?;
        assert_eq!(reused_key_conflict["ok"], false, "{reused_key_conflict:#}");
        assert_eq!(reused_key_conflict["error"]["code"], "idempotency_conflict");
        let competing_status: String = client
            .query_one(
                "select status from change_set where id = $1",
                &[&competing_id],
            )?
            .get(0);
        assert_eq!(competing_status, "draft");

        // 5. Whitespace-only idempotency_key uses the same non-null key semantics as apply:
        //    a second competing draft cannot reuse it to silently discard itself.
        let blank_replace = call_sql!(
            client,
            "kernel_replace_draft_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "change_set_id": competing_id,
                "replacement": {
                    "schema_revision_id": revision_id,
                    "actor_id": "draft-reviewer",
                    "source_kind": "user",
                    "idempotency_key": " ",
                    "writes": [{
                        "model_id": "company",
                        "record_key": {"type": "record_id", "value": company_id},
                        "effective_start": "2026-01-04",
                        "values": {"name": {"type": "text", "value": "Blank Key Co"}}
                    }]
                }
            })
        )?;
        assert_eq!(blank_replace["ok"], true, "{blank_replace:#}");
        let competing_draft_2 = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "draft",
                "actor_id": "draft-reviewer",
                "source_kind": "agent",
                "source_ref": "run-competing-2",
                "idempotency_key": "replace-draft-2",
                "writes": [{
                    "model_id": "company",
                    "record_key": {"type": "record_id", "value": company_id},
                    "effective_start": "2026-01-05",
                    "values": {"name": {"type": "text", "value": "Competing Co 2"}}
                }]
            })
        )?;
        assert_eq!(competing_draft_2["ok"], true, "{competing_draft_2:#}");
        let competing_id_2 = competing_draft_2["data"]["id"].as_i64().unwrap();
        let blank_conflict = call_sql!(
            client,
            "kernel_replace_draft_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "change_set_id": competing_id_2,
                "replacement": {
                    "schema_revision_id": revision_id,
                    "actor_id": "draft-reviewer",
                    "source_kind": "user",
                    "idempotency_key": " ",
                    "writes": [{
                        "model_id": "company",
                        "record_key": {"type": "record_id", "value": company_id},
                        "effective_start": "2026-01-04",
                        "values": {"name": {"type": "text", "value": "Blank Key Co"}}
                    }]
                }
            })
        )?;
        assert_eq!(blank_conflict["ok"], false, "{blank_conflict:#}");
        assert_eq!(blank_conflict["error"]["code"], "idempotency_conflict");
        let competing_status_2: String = client
            .query_one(
                "select status from change_set where id = $1",
                &[&competing_id_2],
            )?
            .get(0);
        assert_eq!(competing_status_2, "draft");

        Ok::<_, Box<dyn std::error::Error>>(())
    })();
    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .expect("drop fixture");
    result.unwrap();
}

#[test]
fn approval_skips_peer_comparisons_for_models_without_unique_keys() {
    let Some((mut client, schema_name, revision_id)) = install_fixture!() else {
        return;
    };
    let result = (|| {
        let writes: Vec<_> = (0..350)
            .map(|_| {
                json!({
                    "model_id": "employee",
                    "new_record_id": Uuid::new_v4(),
                    "effective_start": "2026-01-01",
                    "values": {"name": {"type": "text", "value": "Repeated"}}
                })
            })
            .collect();
        let draft = call_sql!(
            client,
            "kernel_apply_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "schema_revision_id": revision_id,
                "mode": "draft",
                "source_kind": "user",
                "writes": writes
            })
        )?;
        assert_eq!(draft["ok"], true, "{draft:#}");
        let draft_id = draft["data"]["id"].as_i64().expect("draft id");
        client.batch_execute("set statement_timeout = '10s'")?;
        let approved = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            json!({
                "app_id": "draft_app",
                "customer_id": "tenant_a",
                "change_set_id": draft_id
            })
        )?;
        assert_eq!(approved["ok"], true, "{approved:#}");
        let published: i64 = client
            .query_one(
                "select count(distinct record_id) from employee_version
                 where change_set_id = $1 and stage = 'mainline' and name = 'Repeated'",
                &[&draft_id],
            )?
            .get(0);
        assert_eq!(published, 350);
        Ok::<_, Box<dyn std::error::Error>>(())
    })();
    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .expect("drop fixture");
    result.unwrap();
}
#[test]
fn revision_comparison_reports_three_corrections_among_fifty_before_and_after_approval() {
    let mut fixture = compiled_schema();
    fixture.schema.models[0].extensions.record_metadata = Some(kernel::RecordMetadataLimits {
        max_bytes: 512,
        max_depth: 3,
        max_keys: 12,
        max_key_bytes: 32,
        max_scalar_bytes: 64,
        max_array_items: 4,
    });
    let Some((mut client, schema_name, revision_id)) = install_fixture!(fixture) else {
        return;
    };
    let result = (|| {
        let ids: Vec<_> = (0..50).map(|_| Uuid::new_v4()).collect();
        let baseline = |index| json!({"type": "text", "value": format!("Base {index}")});
        let apply = |client: &mut postgres::Client, mode: &str, writes: Vec<Value>| {
            let response = call_sql!(
                client,
                "kernel_apply_change_set",
                json!({
                    "app_id": "draft_app", "customer_id": "tenant_a", "schema_revision_id": revision_id,
                    "mode": mode, "source_kind": "user", "writes": writes
                })
            )?;
            assert_eq!(response["ok"], true, "{response}");
            Ok::<_, postgres::Error>(response["data"]["id"].as_i64().unwrap())
        };
        let replace = |client: &mut postgres::Client, id, key: &str, writes: Vec<Value>| {
            let mut request = diff_request(id);
            request["replacement"] = json!({
                "schema_revision_id": revision_id, "actor_id": "draft-reviewer", "source_kind": "user",
                "idempotency_key": key, "writes": writes
            });
            let response = call_sql!(client, "kernel_replace_draft_change_set", request)?;
            assert_eq!(response["ok"], true, "{response}");
            assert_eq!(response["data"]["discarded_change_set_id"], id);
            Ok::<_, postgres::Error>(response["data"]["id"].as_i64().unwrap())
        };
        let read = |client: &mut postgres::Client, id, include| {
            let mut request = diff_request(id);
            request["operation"] = json!("get");
            request["include_revision_changes"] = json!(include);
            let response = call_sql!(client, "kernel_draft_threads", request)?;
            assert_eq!(response["ok"], true, "{response}");
            Ok::<_, postgres::Error>(response["data"].clone())
        };

        let mut seed: Vec<_> = ids
            .iter()
            .enumerate()
            .map(|(index, id)| {
                json!({
                    "model_id": "company", "new_record_id": id, "effective_start": "2026-01-01",
                    "values": {"name": baseline(index), "score": {"type": "number", "value": "5"}}
                })
            })
            .collect();
        // The dropped record inherits this value. It is not a proposed edit.
        seed[49]["metadata_patch"] = json!({"set":{"source":"seed"}});
        apply(&mut client, "mainline", seed)?;

        let mut proposal: Vec<_> = ids
            .iter()
            .enumerate()
            .map(|(index, id)| {
                json!({
                    "model_id": "company", "record_key": {"type": "record_id", "value": id},
                    "effective_start": if index % 2 == 0 { "2026-02-01" } else { "2026-03-01" },
                    "values": {"name": {"type": "text", "value": format!("Proposal {index}")}}
                })
            })
            .collect();
        proposal[9]["clear_fields"] = json!(["score"]);
        let original = apply(&mut client, "draft", proposal.clone())?;
        assert!(read(&mut client, original, true)?
            .get("revision_changes")
            .is_none());

        let mut revised = proposal.clone();
        revised[1]["clear_fields"] = json!(["score"]);
        revised[9].as_object_mut().unwrap().remove("clear_fields");
        revised[17]["values"]["name"] = baseline(17);
        let successor = replace(&mut client, original, "correction", revised)?;
        let opted_out = read(&mut client, successor, false)?;
        assert_eq!(opted_out["replaces_change_set_id"], original);
        assert!(opted_out.get("revision_changes").is_none());

        let expected = [
            json!({"model_id": "company", "record_id": ids[1], "effective_start": "2026-03-01",
                   "field_id": "score", "after": null}),
            json!({"model_id": "company", "record_id": ids[9], "effective_start": "2026-03-01",
                   "field_id": "score", "before": null}),
            json!({"model_id": "company", "record_id": ids[17], "effective_start": "2026-03-01",
                   "field_id": "name", "before": proposal[17]["values"]["name"], "after": baseline(17)}),
        ];
        for status in ["draft", "mainline"] {
            if status == "mainline" {
                let approved = call_sql!(
                    client,
                    "kernel_approve_draft_change_set",
                    diff_request(successor)
                )?;
                assert_eq!(approved["ok"], true, "{approved}");
            }
            let revision = read(&mut client, successor, true)?;
            assert_eq!(revision["status"], status);
            let changes = revision["revision_changes"]
                .as_array()
                .expect("revision changes");
            assert_eq!(changes.len(), expected.len(), "{revision}");
            for change in &expected {
                assert!(changes.contains(change), "missing {change} in {revision}");
            }
            let preview = opted_in_diff(&mut client, successor)?;
            assert_eq!(preview["records"].as_array().unwrap().len(), ids.len());
        }

        let mut with_status = proposal[0].clone();
        with_status["values"]["status"] = json!({"type":"enum","value":"active"});
        let first = apply(&mut client, "draft", vec![with_status])?;
        let next = replace(
            &mut client,
            first,
            "withdraw-status",
            vec![proposal[0].clone()],
        )?;
        let comparison = read(&mut client, next, true)?;
        let withdrawn = &comparison["revision_changes"][0];
        assert_eq!(
            withdrawn["before_enum"]["event_label"], "Active",
            "{comparison}"
        );
        assert!(withdrawn.get("after").is_none());

        // JSON null and a SQL clear have the same snapshot representation.
        let mut literal = proposal[0].clone();
        literal["values"]["payload"] = json!({"type":"json","value":null});
        let json_draft = apply(&mut client, "draft", vec![literal])?;
        let mut clear = proposal[0].clone();
        clear["clear_fields"] = json!(["payload"]);
        let cleared = replace(&mut client, json_draft, "clear-json", vec![clear])?;
        let revision = read(&mut client, cleared, true)?;
        assert_eq!(revision["replaces_change_set_id"], json_draft);
        assert!(revision.get("revision_changes").is_none(), "{revision}");

        // A readable predecessor remains linked when records, dates, or lifecycle differ.
        let wider = apply(&mut client, "draft", proposal[..2].to_vec())?;
        let mut manual = diff_request(wider);
        manual["replacement"] = json!({
            "schema_revision_id": revision_id, "actor_id": "draft-reviewer", "source_kind": "user",
            "idempotency_key": "narrower", "writes": [proposal[0]],
            "revision_input": {"corrections": [], "resolutions": [{
                "model_id": "company", "record_id": ids[1], "observed_order": 1, "choice": "drop"
            }]}
        });
        let narrowed = call_sql!(client, "kernel_replace_draft_change_set", manual)?;
        assert_eq!(narrowed["ok"], true, "{narrowed}");
        let narrower = narrowed["data"]["id"].as_i64().unwrap();
        let revision = read(&mut client, narrower, true)?;
        assert_eq!(revision["replaces_change_set_id"], wider);
        assert!(revision.get("revision_changes").is_none());

        let mut rescheduled = proposal[0].clone();
        rescheduled["effective_start"] = json!("2026-02-02");
        let moved = replace(&mut client, narrower, "new-date", vec![rescheduled.clone()])?;
        let revision = read(&mut client, moved, true)?;
        assert_eq!(revision["replaces_change_set_id"], narrower);
        assert!(revision.get("revision_changes").is_none());

        let mut tombstone = rescheduled;
        tombstone.as_object_mut().unwrap().remove("values");
        tombstone["tombstones_record"] = json!(true);
        let deletion = replace(&mut client, moved, "delete", vec![tombstone])?;
        let revision = read(&mut client, deletion, true)?;
        assert_eq!(revision["replaces_change_set_id"], moved);
        assert!(revision.get("revision_changes").is_none());

        for (index, write) in proposal.iter_mut().enumerate() {
            write["effective_start"] = json!(if index % 2 == 0 {
                "2026-04-01"
            } else {
                "2026-05-01"
            });
            write["values"]["name"]["value"] = json!(format!("Original {index}"));
            if index != 9 {
                write["values"]["score"] = json!({"type": "number", "value": "7"});
            }
        }
        let corrected_indices = [1, 9, 17];
        let corrections: Vec<_> = corrected_indices
            .iter()
            .map(|&index| {
                json!({
                    "model_id": "company", "record_id": ids[index],
                    "effective_start": proposal[index]["effective_start"],
                    "values": {"name": {"type": "text", "value": format!("Corrected {index}")}}
                })
            })
            .collect();
        let correction_request = |id, key: &str| {
            let mut request = diff_request(id);
            request["replacement"] = json!({
                "actor_id": "draft-reviewer", "source_kind": "user", "mode": "draft",
                "idempotency_key": key, "corrections": corrections
            });
            request
        };
        let assert_corrected = |client: &mut postgres::Client, id, dropped| {
            let rows: Vec<(Uuid, String, String, Option<String>)> = client
                .query(
                    "select record_id, effective_start::text, name, score::text
                     from company_version where change_set_id=$1 and stage='draft' order by record_id",
                    &[&id],
                )?
                .into_iter()
                .map(|row| (row.get(0), row.get(1), row.get(2), row.get(3)))
                .collect();
            let mut expected: Vec<_> = ids
                .iter()
                .enumerate()
                .filter(|(index, _)| Some(*index) != dropped)
                .map(|(index, &id)| {
                    let date = proposal[index]["effective_start"].as_str().unwrap();
                    let name = if corrected_indices.contains(&index) {
                        format!("Corrected {index}")
                    } else {
                        format!("Original {index}")
                    };
                    (
                        id,
                        date.to_owned(),
                        name,
                        (index != 9).then(|| "7".to_owned()),
                    )
                })
                .collect();
            expected.sort_by_key(|row| row.0);
            assert_eq!(rows, expected);
            Ok::<(), postgres::Error>(())
        };
        let assert_pending = |client: &mut postgres::Client, original, key: &str| {
            let state: Value = client
                .query_one(
                    "select jsonb_build_array(status, replaced_by_change_set_id, decision_outcome,
                        not exists (select 1 from change_set where idempotency_key=$2))
                     from change_set where id=$1",
                    &[&original, &key],
                )?
                .get(0);
            assert_eq!(state, json!(["draft", null, null, true]));
            Ok::<(), postgres::Error>(())
        };

        let mut relative = proposal.clone();
        relative[0]["effective_start"] = json!("today");
        let relative_id = apply(&mut client, "draft", relative)?;
        let dated = correction_request(relative_id, "relative-date");
        let denied = call_sql!(client, "kernel_replace_draft_change_set", dated)?;
        assert_eq!(denied["error"]["code"], "draft_status_conflict", "{denied}");
        assert_pending(&mut client, relative_id, "relative-date")?;

        let mut paired = proposal.clone();
        paired[1]["values"] = Value::Null;
        paired[1]["clear_fields"] = json!(["score"]);
        paired.push(json!({
            "model_id":"company","record_key":{"type":"record_id","value":ids[1]},
            "effective_start":"2026-05-01","tombstones_record":true
        }));
        let pair_id = apply(&mut client, "draft", paired)?;
        let mut pair_request = correction_request(pair_id, "correct-before-delete");
        pair_request["replacement"]["corrections"][0]["values"] =
            json!({"score":{"type":"number","value":"42"}});
        let pair = call_sql!(client, "kernel_replace_draft_change_set", pair_request)?;
        assert_eq!(pair["ok"], true, "{pair}");
        let count: i64 = client
            .query_one(
                "select count(*) from company_version where change_set_id=$1 and record_id=$2
             and (tombstones_record or score=42)",
                &[&pair["data"]["id"].as_i64().unwrap(), &ids[1]],
            )?
            .get(0);
        assert_eq!(count, 2);

        let clean = apply(&mut client, "draft", proposal.clone())?;
        let mut note = diff_request(clean);
        note["notes"] = json!("Private to the original");
        let noted = call_sql!(client, "kernel_update_draft_notes", note)?;
        assert_eq!(noted["ok"], true, "{noted}");
        let clean_key = "three-authored-corrections";
        let request = correction_request(clean, clean_key);
        let mut notes = request.clone();
        notes["replacement"]["notes"] = json!("Do not silently ignore");
        let rejected = call_sql!(client, "kernel_replace_draft_change_set", notes)?;
        assert_eq!(rejected["error"]["code"], "contract_validation_failed");
        let mut lookup = request.clone();
        lookup["replacement"]["corrections"][0]["values"]["name"] = json!({
            "type":"relation","value":{"type":"lookup_or_create","value":{"label":"New"}}
        });
        let blocked = call_sql!(client, "kernel_replace_draft_change_set", lookup)?;
        assert_eq!(
            blocked["error"]["code"], "draft_status_conflict",
            "{blocked}"
        );
        assert_pending(&mut client, clean, clean_key)?;
        let mut invalid = request.clone();
        invalid["replacement"]["corrections"][0]["values"]["name"] =
            json!({"type": "number", "value": "7"});
        let failed = call_sql!(client, "kernel_replace_draft_change_set", invalid)?;
        assert_eq!(failed["ok"], false, "{failed}");
        assert_pending(&mut client, clean, clean_key)?;
        let amended = call_sql!(client, "kernel_replace_draft_change_set", request)?;
        assert_eq!(amended["ok"], true, "{amended}");
        assert_eq!(amended["data"]["discarded_change_set_id"], clean);
        let notes: Value = client
            .query_one(
                "select jsonb_build_array(a.notes,b.notes) from change_set a join change_set b
             on b.id=a.replaced_by_change_set_id where a.id=$1",
                &[&clean],
            )?
            .get(0);
        assert_eq!(notes, json!(["Private to the original", null]));
        assert_corrected(&mut client, amended["data"]["id"].as_i64().unwrap(), None)?;

        let mut dated = proposal.clone();
        let mut another_date = dated[49].clone();
        another_date["record_key"]["value"] = json!(ids[49].to_string().to_uppercase());
        another_date["effective_start"] = json!("2026-06-01");
        another_date["values"] = json!({"name": {"type": "text", "value": "June draft"}});
        another_date["clear_fields"] = json!(["score"]);
        dated.push(another_date);
        let original = apply(&mut client, "draft", dated)?;
        let resolution_key = "resolved-authored-corrections";
        let mut request = correction_request(original, resolution_key);
        let mut later_write = proposal[49].clone();
        later_write["effective_start"] = json!("2026-07-01");
        later_write["values"]["name"]["value"] = json!("July publication");
        let later = apply(&mut client, "mainline", vec![later_write])?;
        let conflict = call_sql!(client, "kernel_replace_draft_change_set", request.clone())?;
        assert_eq!(conflict["error"]["code"], "stale_draft", "{conflict}");
        assert_pending(&mut client, original, resolution_key)?;

        assert_eq!(conflict["error"]["details"].as_array().unwrap().len(), 1);
        request["replacement"]["resolutions"] = json!([{
            "model_id": "company", "record_id": ids[49].to_string().to_uppercase(),
            "observed_order": conflict["error"]["details"][0]["observed_order"], "choice": "drop"
        }]);
        let mut reversal_request = diff_request(later);
        reversal_request["idempotency_key"] = json!("reverse-before-correction");
        let reversed = call_sql!(client, "kernel_revert_change_set", reversal_request)?;
        assert_eq!(reversed["ok"], true, "{reversed}");
        let conflict = call_sql!(client, "kernel_replace_draft_change_set", request.clone())?;
        assert_eq!(conflict["error"]["code"], "stale_draft", "{conflict}");
        assert_pending(&mut client, original, resolution_key)?;

        assert_eq!(conflict["error"]["details"][0]["record_id"], json!(ids[49]));
        request["replacement"]["resolutions"][0]["observed_order"] =
            conflict["error"]["details"][0]["observed_order"].clone();
        let mut peer =
            connect_postgres(&std::env::var("KERNEL_TEST_DATABASE_URL").unwrap()).unwrap();
        let mut lock = peer.transaction()?;
        lock.query_one(
            &format!("select id from {schema_name}.company_record where id=$1 for update"),
            &[&ids[49]],
        )?;
        let busy = call_sql!(client, "kernel_replace_draft_change_set", request.clone())?;
        assert_eq!(busy["error"]["code"], "stale_draft", "{busy}");
        assert_pending(&mut client, original, resolution_key)?;
        lock.rollback()?;
        let amended = call_sql!(client, "kernel_replace_draft_change_set", request.clone())?;
        assert_eq!(amended["ok"], true, "{amended}");
        assert_eq!(amended["data"]["discarded_change_set_id"], original);
        let successor = amended["data"]["id"].as_i64().unwrap();
        assert_corrected(&mut client, successor, Some(49))?;
        let revision = read(&mut client, successor, true)?;
        assert_eq!(revision["status"], "draft");
        assert_eq!(revision["replaces_change_set_id"], original);
        let changes = revision["revision_changes"].as_array().unwrap();
        assert_eq!(changes.len(), 7, "{revision}");
        for &index in &corrected_indices {
            assert!(
                changes.contains(&json!({
                    "model_id": "company", "record_id": ids[index], "field_id": "name",
                    "effective_start": proposal[index]["effective_start"],
                    "before": proposal[index]["values"]["name"],
                    "after": {"type": "text", "value": format!("Corrected {index}")}
                })),
                "{revision}"
            );
        }
        for (date, field, before) in [
            ("2026-05-01", "name", proposal[49]["values"]["name"].clone()),
            (
                "2026-05-01",
                "score",
                proposal[49]["values"]["score"].clone(),
            ),
            (
                "2026-06-01",
                "name",
                json!({"type": "text", "value": "June draft"}),
            ),
            ("2026-06-01", "score", Value::Null),
        ] {
            assert!(
                changes.contains(&json!({
                    "model_id": "company", "record_id": ids[49], "field_id": field,
                    "effective_start": date, "before": before
                })),
                "{revision}"
            );
        }
        let replay = call_sql!(client, "kernel_replace_draft_change_set", request.clone())?;
        assert_eq!(replay, amended);
        request["replacement"]["resolutions"][0]["observed_order"] = json!(0);
        let mismatch = call_sql!(client, "kernel_replace_draft_change_set", request)?;
        assert_eq!(
            mismatch["error"]["code"], "idempotency_conflict",
            "{mismatch}"
        );

        let version: Uuid = client.query_one(
            "select id from company_version where record_id=$1 and stage='mainline' order by effective_start desc limit 1",
            &[&ids[48]],
        )?.get(0);
        let mut guarded = proposal.clone();
        guarded[48]["expected_version_id"] = json!(version);
        let guarded_id = apply(&mut client, "draft", guarded)?;
        let mut earlier = proposal[48].clone();
        earlier["effective_start"] = json!("2026-01-20");
        earlier["values"]["name"]["value"] = json!("Updated predecessor");
        apply(&mut client, "mainline", vec![earlier])?;
        let mut keep = correction_request(guarded_id, "keep-changed-record");
        let changed = call_sql!(client, "kernel_replace_draft_change_set", keep.clone())?;
        assert_eq!(changed["error"]["code"], "stale_draft", "{changed}");
        keep["replacement"]["resolutions"] = json!([{
            "model_id":"company","record_id":ids[48],"choice":"keep",
            "observed_order":changed["error"]["details"][0]["observed_order"]
        }]);
        let kept = call_sql!(client, "kernel_replace_draft_change_set", keep.clone())?;
        assert_eq!(kept["ok"], true, "{kept}");
        assert_eq!(
            call_sql!(client, "kernel_replace_draft_change_set", keep)?,
            kept
        );

        let drafted = apply(&mut client, "draft", proposal[46..48].to_vec())?;
        let deletions = [(46, "2026-04-01"), (47, "2026-06-01")]
            .into_iter()
            .map(|(index, date)| {
                json!({
                    "model_id": "company", "record_key": {"type": "record_id", "value": ids[index]},
                    "effective_start": date, "tombstones_record": true
                })
            })
            .collect();
        apply(&mut client, "mainline", deletions)?;
        let approve_conflict = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":drafted})
        )?;
        assert_eq!(
            approve_conflict["error"]["code"], "stale_draft",
            "{approve_conflict}"
        );
        let approve_details = approve_conflict["error"]["details"].as_array().unwrap();
        assert_eq!(approve_details.len(), 2, "{approve_conflict}");
        let approve_same_date = approve_details
            .iter()
            .find(|row| row["record_id"] == json!(ids[46]))
            .unwrap();
        let approve_later = approve_details
            .iter()
            .find(|row| row["record_id"] == json!(ids[47]))
            .unwrap();
        assert_eq!(approve_same_date["deleted"], true, "{approve_conflict}");
        assert!(approve_later.get("deleted").is_none(), "{approve_conflict}");
        // Multi-date draft touching one record emits exactly one record_changed detail on approve.
        let mut second_date = proposal[45].clone();
        second_date["effective_start"] = json!("2026-05-15");
        let multi_date = apply(
            &mut client,
            "draft",
            vec![proposal[45].clone(), second_date],
        )?;
        let mut later_edit = proposal[45].clone();
        later_edit["effective_start"] = json!("2026-07-01");
        later_edit["values"]["name"]["value"] = json!("Post-draft edit");
        apply(&mut client, "mainline", vec![later_edit])?;
        let multi_conflict = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            json!({"app_id":"draft_app","customer_id":"tenant_a","change_set_id":multi_date})
        )?;
        assert_eq!(
            multi_conflict["error"]["code"], "stale_draft",
            "{multi_conflict}"
        );
        assert_eq!(
            multi_conflict["error"]["details"].as_array().unwrap().len(),
            1,
            "{multi_conflict}"
        );
        assert_eq!(
            multi_conflict["error"]["details"][0]["record_id"],
            json!(ids[45]),
            "{multi_conflict}"
        );
        let mut resolve = correction_request(drafted, "resolve-deleted-record");
        resolve["replacement"]["corrections"] = json!([]);
        let conflict = call_sql!(client, "kernel_replace_draft_change_set", resolve.clone())?;
        assert_eq!(conflict["error"]["code"], "stale_draft", "{conflict}");
        let details = conflict["error"]["details"].as_array().unwrap();
        assert_eq!(details.len(), 2, "{conflict}");
        let same_date = details
            .iter()
            .find(|row| row["record_id"] == json!(ids[46]))
            .unwrap();
        let later = details
            .iter()
            .find(|row| row["record_id"] == json!(ids[47]))
            .unwrap();
        assert_eq!(same_date["deleted"], true, "{conflict}");
        assert!(later.get("deleted").is_none(), "{conflict}");
        resolve["replacement"]["resolutions"] = json!([
            {"model_id": "company", "record_id": ids[46], "observed_order": same_date["observed_order"], "choice": "keep"},
            {"model_id": "company", "record_id": ids[47], "observed_order": later["observed_order"], "choice": "keep"}
        ]);
        let blocked = call_sql!(client, "kernel_replace_draft_change_set", resolve.clone())?;
        assert_eq!(blocked["ok"], false, "{blocked}");
        assert_pending(&mut client, drafted, "resolve-deleted-record")?;
        resolve["replacement"]["resolutions"][0]["choice"] = json!("drop");
        let accepted = call_sql!(client, "kernel_replace_draft_change_set", resolve)?;
        assert_eq!(accepted["ok"], true, "{accepted}");
        let successor = accepted["data"]["id"].as_i64().unwrap();
        let revision = read(&mut client, successor, true)?;
        assert_eq!(revision["status"], "draft");
        let kept: Vec<Uuid> = client
            .query(
                "select record_id from company_version where change_set_id=$1 and stage='draft'",
                &[&successor],
            )?
            .into_iter()
            .map(|row| row.get(0))
            .collect();
        assert_eq!(kept, vec![ids[47]]);
        Ok::<(), postgres::Error>(())
    })();
    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .expect("drop fixture");
    result.unwrap();
}

#[test]
fn published_comparisons_follow_publication_and_reversal_order() {
    let Some((mut client, schema_name, revision_id)) = install_fixture!() else {
        return;
    };
    let result = (|| {
        let id = Uuid::new_v4();
        insert_record!(client, id, "backfill");
        let a = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "mainline",
            "mainline",
            1,
            Some(1)
        );
        let c = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "draft",
            "draft",
            2,
            None::<i64>
        );
        insert_version!(client, id, a, "mainline", "2026-05-01", None::<&str>, "A");
        insert_version!(client, id, c, "draft", "2026-05-20", None::<&str>, "C");
        client.query_one(
            "select setval('change_set_lifecycle_order_seq',3,false)",
            &[],
        )?;
        let approved = call_sql!(client, "kernel_approve_draft_change_set", diff_request(c))?;
        assert_eq!(approved["ok"], true, "{approved}");
        let comparison = |diff: Value| {
            let field = &diff["records"][0]["fields"][0];
            json!([field["before"]["value"], field["after"]["value"]])
        };
        let original = comparison(opted_in_diff(&mut client, c)?);
        assert_eq!(original, json!(["A", "C"]));
        let b = insert_change_set!(
            client,
            revision_id,
            "tenant_a",
            "mainline",
            "mainline",
            4,
            Some(4)
        );
        insert_version!(
            client,
            id,
            b,
            "mainline",
            "2026-05-10",
            Some("2026-05-20"),
            "B"
        );
        client.execute(
            "update company_version set effective_end='2026-05-10' where change_set_id=$1",
            &[&a],
        )?;
        client.query_one(
            "select setval('change_set_lifecycle_order_seq',5,false)",
            &[],
        )?;
        assert_eq!(comparison(opted_in_diff(&mut client, c)?), original);
        let mut reversal = 0;
        for target in [c, b] {
            let mut request = diff_request(target);
            request["idempotency_key"] = json!(format!("undo-{target}"));
            let reverted = call_sql!(client, "kernel_revert_change_set", request)?;
            assert_eq!(reverted["ok"], true, "{reverted}");
            if target == c {
                reversal = reverted["data"]["id"].as_i64().unwrap();
            }
            assert_eq!(
                comparison(opted_in_diff(&mut client, reversal)?),
                json!(["C", "B"])
            );
            assert_eq!(comparison(opted_in_diff(&mut client, c)?), original);
        }
        Ok::<(), postgres::Error>(())
    })();
    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .unwrap();
    result.unwrap();
}
#[test]
fn review_effect_follows_publication_order_across_revision_and_backdating() {
    let Some((mut client, schema_name, revision)) = install_fixture!() else {
        return;
    };
    let result = (|| {
        let record = Uuid::new_v4();
        let create = |name: &str| {
            json!({
                "model_id":"company","new_record_id":record,"effective_start":"2026-03-01",
                "values":{"name":{"type":"text","value":name}}
            })
        };
        let edit = |date: &str| {
            json!({
                "model_id":"company","record_key":{"type":"record_id","value":record},"effective_start":date,
                "values":{"name":{"type":"text","value":"Updated"}}
            })
        };
        let submit = |client: &mut postgres::Client, key: &str, writes: Value| {
            let response = call_sql!(
                client,
                "kernel_apply_change_set",
                json!({
                    "app_id":"draft_app","customer_id":"tenant_a","schema_revision_id":revision,
                    "source_kind":"user","mode":"draft","idempotency_key":key,"writes":writes
                })
            )?;
            assert_eq!(response["ok"], true, "{response}");
            Ok::<_, postgres::Error>(response["data"]["id"].as_i64().unwrap())
        };
        let effects = |client: &mut postgres::Client, id: i64| {
            let mut request = diff_request(id);
            request["include_record_effect"] = json!(true);
            let diff = call_sql!(client, "kernel_change_set_diff", request)?;
            assert_eq!(diff["ok"], true, "{diff}");
            Ok::<_, postgres::Error>(
                diff["data"]["records"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|row| row["record_effect"].clone())
                    .collect::<Vec<_>>(),
            )
        };
        let original = submit(&mut client, "first", json!([create("New")]))?;
        let legacy = call_sql!(client, "kernel_change_set_diff", diff_request(original))?;
        assert!(legacy["data"]["records"][0].get("record_effect").is_none());
        assert_eq!(effects(&mut client, original)?, [json!("create")]);
        let mut later = create("Later");
        later["effective_start"] = json!("2026-04-01");
        let replaced = call_sql!(
            client,
            "kernel_replace_draft_change_set",
            json!({
                "app_id":"draft_app","customer_id":"tenant_a","change_set_id":original,
                "reason":"Correct the name","replacement":{
                    "schema_revision_id":revision,"source_kind":"user","actor_id":"draft-reviewer",
                    "idempotency_key":"replace-first","writes":[create("Revised"),later]
                }
            })
        )?;
        assert_eq!(replaced["ok"], true, "{replaced}");
        let revised = replaced["data"]["id"].as_i64().unwrap();
        assert_eq!(
            effects(&mut client, revised)?,
            [json!("create"), Value::Null]
        );
        let approve = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            diff_request(revised)
        )?;
        assert_eq!(approve["ok"], true, "{approve}");
        let backdated = submit(&mut client, "earlier", json!([edit("2026-01-01")]))?;
        assert_eq!(effects(&mut client, backdated)?, [json!("update")]);
        let approve = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            diff_request(backdated)
        )?;
        assert_eq!(approve["ok"], true, "{approve}");
        assert_eq!(effects(&mut client, backdated)?, [json!("update")]);
        assert_eq!(
            effects(&mut client, revised)?,
            [json!("create"), Value::Null]
        );
        assert_eq!(effects(&mut client, original)?, [Value::Null]);
        let latest = submit(&mut client, "latest", json!([edit("2026-05-01")]))?;
        let published = call_sql!(
            client,
            "kernel_approve_draft_change_set",
            diff_request(latest)
        )?;
        assert_eq!(published["ok"], true, "{published}");
        let mut undo = diff_request(latest);
        undo["idempotency_key"] = json!("undo-latest");
        let reverted = call_sql!(client, "kernel_revert_change_set", undo)?;
        assert_eq!(reverted["ok"], true, "{reverted}");
        assert_eq!(
            effects(&mut client, reverted["data"]["id"].as_i64().unwrap())?,
            [Value::Null]
        );
        Ok::<_, postgres::Error>(())
    })();
    client
        .batch_execute(&format!("drop schema \"{schema_name}\" cascade"))
        .unwrap();
    result.unwrap();
}
