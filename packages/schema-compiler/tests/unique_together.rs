//! Compiler, kernel-validation, and SQL-lowering contract for composite
//! `unique_together` sets. Runtime enforcement lives in
//! `sql_runtime_unique_together.rs`.

use kernel::{
    validate_schema, AppId, CustomerId, Field, FieldId, FieldType, Model, ModelId, ModelKind,
    Schema, SchemaVersion,
};
use schema_compiler::{
    compile_manifest_json, compile_sql_artifact_manifest, data_plane, SqlArtifactKind,
};
use serde_json::{json, Value};

fn manifest() -> Value {
    json!({
        "app_id":"unique_sets", "customer_id":"base", "version":"v1",
        "models":[
            {"id":"ioi","kind":"entity","label":"IOI","fields":[
                {"id":"name","label":"Name","type":"text","required":true}
            ]},
            {"id":"deal","kind":"entity","label":"Deal","fields":[
                {"id":"name","label":"Name","type":"text","required":true,"is_unique":true}
            ]},
            {"id":"ioi_deal","kind":"entity","label":"IOI deal","fields":[
                {"id":"ioi","label":"IOI","type":"relation","target_model":"ioi","required":true},
                {"id":"deal","label":"Deal","type":"relation","target_model":"deal","required":true},
                {"id":"status","label":"Status","type":"enum","option_set":[{"id":"open","label":"Open"}]},
                {"id":"tags","label":"Tags","type":"text_list"},
                {"id":"rate","label":"Rate","type":"money_rate"},
                {"id":"legacy","label":"Legacy","type":"text","lifecycle":"retired"}
            ],
            "many_relations":[{"id":"watchers","label":"Watchers","target_model":"ioi"}],
            "derived_fields":[{"id":"deal_name","label":"Deal name","type":"text",
                "expression":{"type":"relation_field","relation":"deal","field":"name"}}],
            "unique_together":[["ioi","deal"],["deal","status"]]},
            {"id":"region","kind":"lookup","label":"Region","display_field_id":"name","fields":[
                {"id":"name","label":"Name","type":"text","required":true},
                {"id":"country","label":"Country","type":"iso_country"},
                {"id":"code","label":"Code","type":"text"}
            ],
            "unique_together":[["country","code"]]}
        ]
    })
}

fn with_sets(model_index: usize, sets: Value) -> String {
    let mut value = manifest();
    value["models"][model_index]["unique_together"] = sets;
    value.to_string()
}

fn compile_error(source: String) -> (String, String) {
    let error = compile_manifest_json(&source).expect_err("manifest must be rejected");
    (error.code.to_string(), error.path.to_string())
}

#[test]
fn unique_together_compiles_into_the_kernel_schema_for_entities_and_lookups() {
    let compiled = compile_manifest_json(&manifest().to_string()).unwrap();
    let model = |id: &str| {
        compiled
            .schema
            .models
            .iter()
            .find(|model| model.id.as_str() == id)
            .unwrap()
    };
    assert_eq!(
        model("ioi_deal").unique_together,
        vec![
            vec![FieldId::from("ioi"), FieldId::from("deal")],
            vec![FieldId::from("deal"), FieldId::from("status")]
        ]
    );
    assert_eq!(
        model("region").unique_together,
        vec![vec![FieldId::from("country"), FieldId::from("code")]]
    );

    // Models without sets keep their persisted JSON (and so their hashes).
    let persisted = serde_json::to_value(&compiled.schema).unwrap();
    let ioi = &persisted["models"][0];
    assert_eq!(ioi["id"], "ioi");
    assert!(ioi.get("unique_together").is_none(), "{ioi}");
    assert_eq!(
        persisted["models"][2]["unique_together"],
        json!([["ioi", "deal"], ["deal", "status"]])
    );
    let round_trip: Schema = serde_json::from_value(persisted).unwrap();
    assert_eq!(round_trip, compiled.schema);
}

#[test]
fn unique_together_rejects_invalid_field_sets() {
    for (sets, code, path) in [
        (
            json!([["ioi"]]),
            "invalid_unique_together",
            "models.ioi_deal.unique_together[0]",
        ),
        (
            json!([[]]),
            "invalid_unique_together",
            "models.ioi_deal.unique_together[0]",
        ),
        (
            json!([["ioi", "ioi"]]),
            "duplicate_unique_together_field",
            "models.ioi_deal.unique_together[0]",
        ),
        (
            json!([["ioi", "deal"], ["deal", "ioi"]]),
            "duplicate_unique_together",
            "models.ioi_deal.unique_together[1]",
        ),
        (
            json!([["ioi", "missing"]]),
            "unknown_unique_together_field",
            "models.ioi_deal.unique_together[0].missing",
        ),
        (
            json!([["ioi", "deal_name"]]),
            "unsupported_unique_together_field",
            "models.ioi_deal.unique_together[0].deal_name",
        ),
        (
            json!([["ioi", "watchers"]]),
            "unsupported_unique_together_field",
            "models.ioi_deal.unique_together[0].watchers",
        ),
        (
            json!([["ioi", "tags"]]),
            "unsupported_unique_together_field_type",
            "models.ioi_deal.unique_together[0].tags",
        ),
        (
            json!([["ioi", "rate"]]),
            "unsupported_unique_together_field_type",
            "models.ioi_deal.unique_together[0].rate",
        ),
        (
            json!([["ioi", "legacy"]]),
            "retired_unique_together_field",
            "models.ioi_deal.unique_together[0].legacy",
        ),
    ] {
        assert_eq!(
            compile_error(with_sets(2, sets.clone())),
            (code.to_string(), path.to_string()),
            "{sets}"
        );
    }
    // A set may not reach across models: `name` exists only on ioi and deal.
    assert_eq!(
        compile_error(with_sets(2, json!([["ioi", "name"]]))).0,
        "unknown_unique_together_field"
    );
}

#[test]
fn unique_together_lowers_to_one_partial_unique_index_per_entity_set() {
    let compiled = compile_manifest_json(&manifest().to_string()).unwrap();
    let artifacts = compile_sql_artifact_manifest(&compiled).unwrap().artifacts;
    let index = |name: &str| {
        artifacts
            .iter()
            .find(|artifact| artifact.kind == SqlArtifactKind::Index && artifact.name == name)
            .map(|artifact| artifact.sql.clone())
    };
    assert_eq!(
        index("ioi_deal_version_ioi_deal_live_unique_set_idx").as_deref(),
        Some(
            "create unique index if not exists \"ioi_deal_version_ioi_deal_live_unique_set_idx\" on \"ioi_deal_version\" (app_id, customer_id, \"ioi\", \"deal\") where stage = 'mainline' and effective_end is null and \"ioi\" is not null and \"deal\" is not null"
        )
    );
    assert!(index("ioi_deal_version_deal_status_live_unique_set_idx").is_some());
    // The single-field index keeps its existing name and partial unique index shape.
    assert!(index("deal_version_name_live_unique_idx").is_some_and(|sql| {
        sql.contains("create unique index if not exists \"deal_version_name_live_unique_idx\" on \"deal_version\" (app_id, customer_id, \"name\") where stage = 'mainline' and effective_end is null and \"name\" is not null")
    }));
    // Lookup rows share `lookup_version`; their sets also materialize a per-model
    // partial unique expression index on `lookup_version`, matching lookup `is_unique`.
    assert!(index("region_version_country_code_live_unique_set_idx").is_some_and(|sql| {
        sql.contains("on lookup_version (app_id, customer_id, ((values->'country')->'value'), ((values->'code')->'value'))")
            && sql.contains("where model_id = 'region' and stage = 'mainline' and effective_end is null")
    }));
}

#[test]
fn generated_data_plane_exposes_declared_sets_only() {
    let compiled = compile_manifest_json(&manifest().to_string()).unwrap();
    let generated = data_plane::compile(&compiled).unwrap();
    let models = generated["manifest"]["models"].as_array().unwrap();
    let model = |id: &str| models.iter().find(|model| model["id"] == id).unwrap();
    assert_eq!(
        model("ioi_deal")["unique_together"],
        json!([["ioi", "deal"], ["deal", "status"]])
    );
    assert!(model("ioi").get("unique_together").is_none());
}

fn kernel_schema(unique_together: Vec<Vec<&str>>, fields: &[&str]) -> Schema {
    Schema {
        app_id: AppId::from("unique_sets"),
        customer_id: CustomerId::from("base"),
        version: SchemaVersion::from("v1"),
        models: vec![Model {
            id: ModelId::from("link"),
            kind: ModelKind::Entity,
            label: "Link".to_string(),
            fields: fields
                .iter()
                .map(|id| Field {
                    id: FieldId::from(*id),
                    label: id.to_string(),
                    field_type: if *id == "payload" {
                        FieldType::Json
                    } else {
                        FieldType::Text
                    },
                    ..Default::default()
                })
                .collect(),
            unique_together: unique_together
                .into_iter()
                .map(|set| set.into_iter().map(FieldId::from).collect())
                .collect(),
            ..Default::default()
        }],
        custom_fields: Vec::new(),
        change_types: Vec::new(),
        agent_writes: None,
    }
}

fn kernel_codes(schema: &Schema) -> Vec<String> {
    validate_schema(schema)
        .err()
        .map(|error| {
            error
                .issues
                .into_iter()
                .map(|issue| issue.code.to_string())
                .collect()
        })
        .unwrap_or_default()
}

#[test]
fn kernel_schema_validation_backstops_unique_together() {
    let fields = ["a", "b", "a_b", "c", "b_c", "payload"];
    assert!(kernel_codes(&kernel_schema(vec![vec!["a", "b"]], &fields)).is_empty());
    for (sets, code) in [
        (vec![vec!["a"]], "invalid_unique_together"),
        (vec![vec!["a", "a"]], "duplicate_unique_together_field"),
        (
            vec![vec!["a", "b"], vec!["b", "a"]],
            "duplicate_unique_together",
        ),
        (vec![vec!["a", "missing"]], "unknown_unique_together_field"),
        (
            vec![vec!["a", "payload"]],
            "unsupported_unique_together_field_type",
        ),
        // `a_b`+`c` and `a`+`b_c` would share one physical index name.
        (
            vec![vec!["a_b", "c"], vec!["a", "b_c"]],
            "physical_name_collision",
        ),
    ] {
        assert_eq!(
            kernel_codes(&kernel_schema(sets.clone(), &fields)),
            vec![code.to_string()],
            "{sets:?}"
        );
    }
}
