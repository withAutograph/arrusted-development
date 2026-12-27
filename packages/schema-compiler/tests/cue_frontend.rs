use std::fs;
use std::path::PathBuf;
use std::process::Command;

use schema_compiler::{CompiledAppArtifact, CompiledManifest};

#[test]
fn cue_example_compiles_to_normalized_schema_and_extras() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let output = Command::new(env!("CARGO_BIN_EXE_schema-compiler"))
        .arg(root.join("packages/schema-compiler/cue/app-manifest.cue"))
        .arg(root.join("docs/examples/schema-compiler/company.cue"))
        .output()
        .expect("run schema-compiler CUE frontend");

    assert!(
        output.status.success(),
        "CUE frontend failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let compiled: CompiledManifest =
        serde_json::from_slice(&output.stdout).expect("deserialize normalized compiler output");

    assert_eq!(
        compiled
            .schema
            .models
            .iter()
            .map(|model| model.id.as_str())
            .collect::<Vec<_>>(),
        vec!["company", "employee", "region"]
    );
    assert_eq!(compiled.extras.constraints.len(), 1);
    assert_eq!(compiled.extras.derived_fields.len(), 1);
    assert_eq!(compiled.extras.seed_change_sets.len(), 1);
}

#[test]
fn cue_infers_expression_tags_from_unambiguous_operands() {
    let source = include_str!("../../../docs/examples/schema-compiler/company.cue");
    let inferred = source.replace(r#"type: "literal", value:"#, "value:");
    let original = run_cue_fixture("explicit-expression", source);
    let compiled = run_cue_fixture("inferred-expression", &inferred);

    assert!(
        original.status.success(),
        "original expression must compile"
    );
    assert!(
        compiled.status.success(),
        "{}",
        String::from_utf8_lossy(&compiled.stderr)
    );
    assert_eq!(compiled.stdout, original.stdout);
}

#[test]
fn cue_reports_invalid_expressions_without_listing_rejected_variants() {
    let source = include_str!("../../../docs/examples/schema-compiler/company.cue");
    let malformed = source.replace(r#"field: "annual_revenue"}"#, "field: 12}");
    let compiled = run_cue_fixture("invalid-expression", &malformed);
    let diagnostic = String::from_utf8_lossy(&compiled.stderr);

    assert!(!compiled.status.success());
    assert!(
        diagnostic.contains("manifest.models.0.derived_fields.0.expression"),
        "{diagnostic}"
    );
    assert!(
        diagnostic.contains("schema-cue-invalid-expression-"),
        "{diagnostic}"
    );
    assert!(!diagnostic.contains("empty disjunction"), "{diagnostic}");
}

#[test]
fn cue_reports_each_invalid_field_type_once_with_its_source_location() {
    let source = r#"package schema
manifest: #AppManifest & {
  app_id: "invalid_field_types"
  version: "v1"
  models: [{
    id: "item"
    kind: "entity"
    label: "Item"
    fields: [
      {id: "name", label: "Name", type: "strng"},
      {id: "price", label: "Price", type: "numbber"},
    ]
  }]
}"#;
    let output = run_cue_fixture("invalid-field-types", source);
    let diagnostic = String::from_utf8_lossy(&output.stderr);

    assert!(!output.status.success());
    for (index, value) in ["strng", "numbber"].into_iter().enumerate() {
        let path = format!("manifest.models.0.fields.{index}.type:");
        let location = source
            .lines()
            .position(|line| line.contains(value))
            .unwrap()
            + 1;
        let filename = format!(
            "schema-cue-invalid-field-types-{}.cue:{location}:",
            std::process::id()
        );
        assert!(
            diagnostic.contains(&format!("{path} invalid field type \"{value}\"")),
            "{diagnostic}"
        );
        assert_eq!(diagnostic.matches(&path).count(), 1, "{diagnostic}");
        assert!(diagnostic.contains(&filename), "{diagnostic}");
    }
    assert!(!diagnostic.contains("empty disjunction"), "{diagnostic}");
}

#[test]
fn cue_preserves_expression_tags_and_operand_errors() {
    // Use a test-owned union that rejects the tag at CUE export.
    let source = r#"package schema
#SupportedExpression: close({type: "field", field: string}) | close({type: "literal", value: int})
manifest: models: [{
    derived_fields: [{expression: EXPRESSION}]
}]
"#;
    for (expression, expected) in [
        (
            r#"#SupportedExpression & {type: "inverse_aggregate"}"#,
            r#": invalid expression with type "inverse_aggregate""#,
        ),
        (
            r#"{type: "inverse_aggregate"} & #SupportedExpression"#,
            r#": invalid expression with type "inverse_aggregate""#,
        ),
        (
            r#"#SupportedExpression & {type: "field", field: 12}"#,
            ".field: conflicting values 12 and string",
        ),
    ] {
        let output = run_cue_fixture(
            "rejected-expression-type",
            &source.replace("EXPRESSION", expression),
        );
        let diagnostic = String::from_utf8_lossy(&output.stderr);

        assert!(!output.status.success());
        let path = "manifest.models.0.derived_fields.0.expression";
        assert!(
            diagnostic.contains(&format!("{path}{expected}")),
            "{diagnostic}"
        );
        assert!(!diagnostic.contains("empty disjunction"), "{diagnostic}");
    }
}

#[test]
fn cue_preserves_nested_operand_errors_and_their_source_locations() {
    let source = r#"package schema
manifest: #AppManifest & {
  app_id: "invalid_expression"
  customer_id: "base"
  version: "v1"
  models: [{id: "item", kind: "entity", label: "Item", fields: [{id: "name", label: "Name", type: "text"}]}]
  constraints: [{
    id: "item_name"
    label: "Item name"
    model: "item"
    expression: {
      type: "and"
      expressions: [{type: "field_present", field: 12}]
    }
  }]
}"#;
    let operand_line = source
        .lines()
        .position(|line| line.contains("field: 12"))
        .unwrap()
        + 1;
    for (label, tag, expected_diagnostic) in [
        (
            "invalid-nested-expression-operand",
            "field_present",
            "manifest.constraints.0.expression.expressions.0.field: conflicting values 12 and string",
        ),
        (
            "invalid-nested-expression-tag",
            "unknown_tag",
            "manifest.constraints.0.expression.expressions.0: invalid expression",
        ),
    ] {
        let compiled = run_cue_fixture(label, &source.replace("field_present", tag));
        let diagnostic = String::from_utf8_lossy(&compiled.stderr);
        let location = format!(
            "schema-cue-{label}-{}.cue:{operand_line}:",
            std::process::id()
        );

        assert!(!compiled.status.success());
        assert!(diagnostic.contains(expected_diagnostic), "{diagnostic}");
        assert!(diagnostic.contains(&location), "{diagnostic}");
        assert!(!diagnostic.contains("empty disjunction"), "{diagnostic}");
    }
}

#[test]
fn cue_reports_multiple_schema_validation_issues_with_their_paths() {
    let compiled = run_cue_fixture(
        "schema-validation-issues",
        r#"package schema
manifest: #AppManifest & {
  app_id: " "
  customer_id: " "
  version: "v1"
  models: []
}"#,
    );
    let diagnostic = String::from_utf8_lossy(&compiled.stderr);

    assert!(!compiled.status.success());
    assert!(diagnostic.contains(" at app_id:"), "{diagnostic}");
    assert!(diagnostic.contains(" at customer_id:"), "{diagnostic}");
    assert!(
        diagnostic.contains("empty_models at models:"),
        "{diagnostic}"
    );
}

#[test]
fn cue_authorization_metadata_compiles_to_normalized_policy() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let source = r#"package schema

manifest: #AppManifest & {
  app_id: "cue_authorization_fixture"
  customer_id: "base"
  version: "cue-v1"
  models: [
    {
      id: "work_item"
      kind: "entity"
      label: "Work item"
      fields: [{id: "owner", label: "Owner", type: "text", required: true}]
    },
  ]
  authorization: {
    roles: [{id: "reviewer"}, {id: "auditor"}]
    grants: [
      {
        role: "reviewer"
        model: "work_item"
        operations: ["read", "history"]
        read_fields: ["$id", "$historyActorId", "owner"]
        record: {kind: "actor_equals_field", field: "owner"}
      },
      {
        role: "auditor"
        model: "work_item"
        operations: ["history"]
        read_fields: ["$historyNotes", "owner"]
        record: {kind: "all"}
      },
    ]
  }
}
"#;
    let temporary_path = std::env::temp_dir().join(format!(
        "schema-cue-authorization-{}.cue",
        std::process::id()
    ));
    fs::write(&temporary_path, source).expect("write authorization CUE fixture");
    let output = Command::new(env!("CARGO_BIN_EXE_schema-compiler"))
        .arg(root.join("packages/schema-compiler/cue/app-manifest.cue"))
        .arg(&temporary_path)
        .output()
        .expect("run authorization CUE frontend");
    let _ = fs::remove_file(&temporary_path);
    assert!(
        output.status.success(),
        "authorization CUE frontend failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let compiled: CompiledManifest =
        serde_json::from_slice(&output.stdout).expect("deserialize authorization policy");
    let policy = compiled
        .extras
        .authorization_policy
        .expect("normalized authorization policy");
    assert_eq!(policy.grants.len(), 2);
    assert_eq!(policy.grants[0].role, "auditor");
    assert_eq!(policy.grants[0].read_fields, vec!["$historyNotes", "owner"]);
    assert_eq!(policy.grants[1].role, "reviewer");
    assert_eq!(
        policy.grants[1].read_fields,
        vec!["$historyActorId", "$id", "owner"]
    );
}

#[test]
fn vendor_catalog_selection_compiles_to_ordered_schema_and_seed_templates() {
    let root = repository_root();
    let output = vendor_compiler_command(&root)
        .arg("--app-artifact")
        .args(vendor_inputs(
            &root,
            root.join("packages/schema-compiler/tests/fixtures/catalog-selection/selection.cue"),
        ))
        .output()
        .expect("run Vendor CUE compiler");

    assert!(
        output.status.success(),
        "Vendor CUE frontend failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let artifact: CompiledAppArtifact =
        serde_json::from_slice(&output.stdout).expect("deserialize Vendor artifact");
    assert_eq!(
        artifact
            .schema
            .models
            .iter()
            .map(|model| model.id.as_str())
            .collect::<Vec<_>>(),
        vec![
            "vendor",
            "vendor_spend_transaction",
            "vendor_settings",
            "vendor_identity_mapping",
            "vendor_review_resolution",
            "employee",
            "department",
            "chart_account",
        ]
    );
    assert_eq!(artifact.extras.seed_change_sets.len(), 1);
    let employee_metadata = artifact
        .extras
        .model_metadata
        .iter()
        .find(|metadata| metadata.model == "employee")
        .expect("Employee presentation metadata");
    assert_eq!(
        employee_metadata
            .field_groups
            .iter()
            .map(|group| group.id.as_str())
            .collect::<Vec<_>>(),
        vec!["summary", "personal"]
    );
    assert_eq!(
        employee_metadata.field_groups[0].fields,
        vec!["ref", "name", "known_aliases"]
    );
    assert_eq!(employee_metadata.field_groups[1].fields, vec!["work_email"]);
    assert!(artifact
        .extras
        .model_metadata
        .iter()
        .find(|metadata| metadata.model == "vendor")
        .expect("Vendor presentation metadata")
        .field_groups
        .is_empty());
    assert!(artifact.extras.seed_change_sets.iter().all(|change_set| {
        change_set.actor_id == "apps/vendor seed"
            && change_set.source_kind == "vendor_seed"
            && change_set.writes.len() == 1
    }));
}

#[test]
fn vendor_catalog_selection_rejects_unknown_and_unselected_required_fields() {
    let root = repository_root();
    let source_path =
        root.join("packages/schema-compiler/tests/fixtures/catalog-selection/selection.cue");
    let source = fs::read_to_string(&source_path).expect("read Vendor CUE source");

    for (name, modified, expression, expected_error) in [
        (
            "unknown-selected-field",
            source.replacen("\"default_chart_account\",", "\"missing_field\",", 1),
            None,
            "undefined field",
        ),
        (
            "unselected-required-field",
            source.replacen("required: [\"name\"]", "required: [\"id\"]", 1),
            None,
            "explicit error",
        ),
        (
            "unknown-import-token-model",
            source.replacen("chart_account:   \"acct\"", "missing_model: \"acct\"", 1),
            Some("import_policy"),
            "missing_model",
        ),
        (
            "unknown-import-identity-field",
            source.replacen(
                "{fieldId: \"ref\", kind: \"id\"}",
                "{fieldId: \"missing_field\", kind: \"id\"}",
                1,
            ),
            Some("import_policy"),
            "missing_field",
        ),
        (
            "duplicate-import-identity-model",
            source.replacen(
                "\t\t{\n\t\t\tmodelId: \"vendor\"\n\t\t\tidentity: [",
                "\t\t{modelId: \"vendor\", identity: [{fieldId: \"name\", kind: \"name\"}]},\n\t\t{\n\t\t\tmodelId: \"vendor\"\n\t\t\tidentity: [",
                1,
            ),
            Some("import_policy"),
            "explicit error",
        ),
    ] {
        assert_ne!(
            modified, source,
            "invalid fixture {name} must modify CUE source"
        );
        let temporary_path =
            std::env::temp_dir().join(format!("schema-vendor-{name}-{}.cue", std::process::id()));
        fs::write(&temporary_path, modified).expect("write invalid Vendor CUE fixture");
        let mut command = vendor_compiler_command(&root);
        if let Some(expression) = expression {
            command.args(["--raw", "--expression", expression]);
        } else {
            command.arg("--app-artifact");
        }
        let output = command
            .args(vendor_inputs(&root, temporary_path.clone()))
            .output()
            .expect("run invalid Vendor CUE compiler");
        let _ = fs::remove_file(&temporary_path);

        assert!(
            !output.status.success(),
            "invalid Vendor CUE fixture {name} must fail"
        );
        assert!(
            String::from_utf8_lossy(&output.stderr).contains(expected_error),
            "expected {expected_error} in: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[test]
fn vendor_catalog_selection_includes_unrooted_selected_and_local_models() {
    let root = repository_root();
    let source_path =
        root.join("packages/schema-compiler/tests/fixtures/catalog-selection/selection.cue");
    let source = fs::read_to_string(&source_path).expect("read Vendor CUE source");
    let source = source.replacen(
        "\t]\n\tlocal_models:",
        "\t\t{\n\t\t\tmodel: \"location\"\n\t\t\tfields: [\"name\"]\n\t\t\trequired: [\"name\"]\n\t\t\tdisplay_field_id: \"name\"\n\t\t\tmanagement: \"tenant_managed\"\n\t\t\treason: \"Unrooted selection fixture.\"\n\t\t},\n\t]\n\tlocal_models:",
        1,
    );
    let source = source.replacen(
        "\t]\n\tchange_types:",
        "\t\t{\n\t\t\tmodel: {\n\t\t\t\tid: \"vendor_audit_note\"\n\t\t\t\tkind: \"entity\"\n\t\t\t\tlabel: \"Vendor Audit Note\"\n\t\t\t\tfields: [{id: \"body\", label: \"Body\", type: \"text\"}]\n\t\t\t}\n\t\t\treason: \"Unrooted local-model fixture.\"\n\t\t},\n\t]\n\tchange_types:",
        1,
    );
    let temporary_path = std::env::temp_dir().join(format!(
        "schema-vendor-unrooted-models-{}.cue",
        std::process::id()
    ));
    fs::write(&temporary_path, source).expect("write Vendor CUE fixture");

    let output = vendor_compiler_command(&root)
        .arg("--app-artifact")
        .args(vendor_inputs(&root, temporary_path.clone()))
        .output()
        .expect("run Vendor CUE compiler");
    let _ = fs::remove_file(&temporary_path);
    assert!(
        output.status.success(),
        "Vendor CUE frontend failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );

    let artifact: CompiledAppArtifact = serde_json::from_slice(&output.stdout).unwrap();
    let model_ids = artifact
        .schema
        .models
        .iter()
        .map(|model| model.id.as_str())
        .collect::<Vec<_>>();
    assert_eq!(
        &model_ids[model_ids.len() - 2..],
        &["location", "vendor_audit_note"]
    );
}

#[test]
fn catalog_multi_value_fields_compile_as_inverse_scalar_relations() {
    let root = repository_root();
    let source_path =
        root.join("packages/schema-compiler/tests/fixtures/catalog-selection/selection.cue");
    let source = fs::read_to_string(&source_path).expect("read Vendor CUE source");
    let source = source.replacen(
        "\t]\n\tlocal_models:",
        "\t\t{\n\t\t\tmodel: \"candidate\"\n\t\t\tfields: [\"name\", \"applications\"]\n\t\t\treason: \"Inverse relation fixture.\"\n\t\t},\n\t\t{\n\t\t\tmodel: \"application\"\n\t\t\tfields: [\"candidate\"]\n\t\t\treason: \"Authoritative child relation fixture.\"\n\t\t},\n\t]\n\tlocal_models:",
        1,
    );
    let temporary_path = std::env::temp_dir().join(format!(
        "schema-vendor-inverse-relation-{}.cue",
        std::process::id()
    ));
    fs::write(&temporary_path, source).expect("write Vendor CUE fixture");

    let output = vendor_compiler_command(&root)
        .arg("--app-artifact")
        .args(vendor_inputs(&root, temporary_path.clone()))
        .output()
        .expect("run Vendor CUE compiler");
    let _ = fs::remove_file(&temporary_path);
    assert!(
        output.status.success(),
        "Vendor CUE frontend failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );

    let artifact: CompiledAppArtifact = serde_json::from_slice(&output.stdout).unwrap();
    assert!(artifact.extras.many_relations.is_empty());
    assert!(artifact.extras.inverse_relations.iter().any(|relation| {
        relation.owner_model == "candidate"
            && relation.id == "applications"
            && relation.model == "application"
            && relation.through == "candidate"
    }));
}

#[test]
fn vendor_seed_selection_omits_values_for_deferred_fields() {
    let root = repository_root();
    let catalog_path =
        root.join("packages/schema-compiler/tests/fixtures/catalog-selection/catalog.json");
    let mut catalog: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&catalog_path).expect("read catalog"))
            .expect("parse catalog");
    catalog["domain_catalog"]["models"]["department"]["seed_rows"][0]["values"]["lead"] =
        serde_json::json!("employee:one");
    let temporary_path = std::env::temp_dir().join(format!(
        "schema-vendor-deferred-seed-{}.json",
        std::process::id()
    ));
    fs::write(
        &temporary_path,
        serde_json::to_vec(&catalog).expect("serialize catalog"),
    )
    .expect("write catalog fixture");

    let vendor_source = fs::read_to_string(root.join("packages/schema-compiler/tests/fixtures/catalog-selection/selection.cue"))
        .expect("read Vendor CUE source")
        .replacen(
            "\t\t\tmanagement:       \"tenant_managed\"\n\t\t\tdeferred_fields: [\"lead\", \"executive\"]",
            "\t\t\tmanagement:       \"tenant_managed\"\n\t\t\tseed_rows: [\"engineering\"]\n\t\t\tdeferred_fields: [\"lead\", \"executive\"]",
            1,
        );
    let vendor_path = std::env::temp_dir().join(format!(
        "schema-vendor-deferred-seed-source-{}.cue",
        std::process::id()
    ));
    fs::write(&vendor_path, vendor_source).expect("write Vendor CUE fixture");

    let output = vendor_compiler_command(&root)
        .arg("--app-artifact")
        .args(vendor_inputs_with_catalog(
            &root,
            vendor_path.clone(),
            temporary_path.clone(),
        ))
        .output()
        .expect("run Vendor CUE compiler");
    let _ = fs::remove_file(&temporary_path);
    let _ = fs::remove_file(&vendor_path);

    assert!(
        output.status.success(),
        "Vendor CUE frontend failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let artifact: CompiledAppArtifact =
        serde_json::from_slice(&output.stdout).expect("deserialize Vendor artifact");
    let department_seed = artifact
        .extras
        .seed_change_sets
        .iter()
        .find(|change_set| change_set.idempotency_key == "vendor-seed-department-engineering")
        .expect("department seed exists");
    let values = department_seed.writes[0]
        .values
        .as_ref()
        .expect("seed values");
    assert!(!values.keys().any(|field| field.as_str() == "lead"));
}

fn repository_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn vendor_compiler_command(root: &std::path::Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_schema-compiler"));
    command.current_dir(root);
    command
}

fn vendor_inputs(root: &std::path::Path, vendor_path: PathBuf) -> Vec<PathBuf> {
    vendor_inputs_with_catalog(
        root,
        vendor_path,
        root.join("packages/schema-compiler/tests/fixtures/catalog-selection/catalog.json"),
    )
}

fn vendor_inputs_with_catalog(
    root: &std::path::Path,
    vendor_path: PathBuf,
    catalog_path: PathBuf,
) -> Vec<PathBuf> {
    vec![
        root.join("packages/schema-compiler/cue/app-manifest.cue"),
        root.join("packages/schema-compiler/cue/app-selection.cue"),
        vendor_path,
        catalog_path,
    ]
}

fn run_cue_fixture(label: &str, source: &str) -> std::process::Output {
    run_cue_fixture_with_args(label, source, &[])
}

fn run_cue_fixture_with_args(label: &str, source: &str, args: &[&str]) -> std::process::Output {
    let root = repository_root();
    let temporary_path =
        std::env::temp_dir().join(format!("schema-cue-{label}-{}.cue", std::process::id()));
    fs::write(&temporary_path, source).expect("write CUE fixture");
    let output = Command::new(env!("CARGO_BIN_EXE_schema-compiler"))
        .args(args)
        .arg(root.join("packages/schema-compiler/cue/app-manifest.cue"))
        .arg(&temporary_path)
        .output()
        .expect("run CUE frontend");
    let _ = fs::remove_file(&temporary_path);
    output
}

#[test]
fn cue_timeless_model_is_preserved_in_schema_and_data_definition() {
    let source = r#"package schema
manifest: #AppManifest & {
  app_id: "temporal_fixture"
  version: "cue-v1"
  models: [
    {id: "item", kind: "entity", label: "Item", fields: [{id: "name", label: "Name", type: "text"}]},
    {id: "tag", kind: "entity", label: "Tag", temporal: "timeless", fields: [{id: "name", label: "Name", type: "text"}]},
  ]
}
"#;
    let output = run_cue_fixture("timeless-model", source);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let normalized: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    let compiled: CompiledManifest = serde_json::from_value(normalized.clone()).unwrap();
    assert_eq!(compiled.schema.models[0].temporal, None);
    assert_eq!(
        compiled.schema.models[1].temporal,
        Some(kernel::ModelTemporal::Timeless)
    );

    let generated = schema_compiler::data_plane::compile(&compiled).unwrap();
    for models in [
        &normalized["schema"]["models"],
        &generated["manifest"]["models"],
    ] {
        assert!(models[0].get("temporal").is_none());
        assert_eq!(models[1]["temporal"], "timeless");
    }

    let invalid = source.replace(r#"temporal: "timeless""#, r#"temporal: "dated""#);
    let output = run_cue_fixture("unknown-temporal-mode", &invalid);
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("manifest.models.1.temporal"));
}

fn unique_together_source(sets: &str) -> String {
    format!(
        r#"package schema

manifest: #AppManifest & {{
  app_id: "cue_unique_fixture"
  customer_id: "base"
  version: "cue-v1"
  models: [
    {{id: "ioi", kind: "entity", label: "IOI", fields: [{{id: "name", label: "Name", type: "text"}}]}},
    {{id: "deal", kind: "entity", label: "Deal", fields: [{{id: "name", label: "Name", type: "text"}}]}},
    {{
      id: "ioi_deal"
      kind: "entity"
      label: "IOI deal"
      fields: [
        {{id: "ioi", label: "IOI", type: "relation", target_model: "ioi", required: true}},
        {{id: "deal", label: "Deal", type: "relation", target_model: "deal", required: true}},
      ]
      unique_together: {sets}
    }},
  ]
}}
"#
    )
}

#[test]
fn cue_unique_together_compiles_to_the_kernel_model() {
    let output = run_cue_fixture(
        "unique-together",
        &unique_together_source(r#"[["ioi", "deal"]]"#),
    );
    assert!(
        output.status.success(),
        "unique_together CUE frontend failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let compiled: CompiledManifest =
        serde_json::from_slice(&output.stdout).expect("deserialize unique_together output");
    let link = compiled
        .schema
        .models
        .iter()
        .find(|model| model.id.as_str() == "ioi_deal")
        .expect("link model");
    assert_eq!(
        link.unique_together
            .iter()
            .map(|set| set.iter().map(|field| field.as_str()).collect::<Vec<_>>())
            .collect::<Vec<_>>(),
        vec![vec!["ioi", "deal"]]
    );
}

#[test]
fn cue_unique_together_rejects_flat_and_short_sets() {
    // A flat list is not a list of field sets, so CUE rejects it.
    let flat = run_cue_fixture("unique-flat", &unique_together_source(r#"["ioi", "deal"]"#));
    assert!(!flat.status.success(), "flat unique_together must fail");
    // A one-field set passes CUE but the compiler rejects it.
    let short = run_cue_fixture("unique-short", &unique_together_source(r#"[["ioi"]]"#));
    assert!(
        !short.status.success(),
        "one-field unique_together must fail"
    );
    assert!(
        String::from_utf8_lossy(&short.stderr).contains("invalid_unique_together"),
        "{}",
        String::from_utf8_lossy(&short.stderr)
    );
}

#[test]
fn cue_non_human_actors_compile_to_client_manifest() {
    let source = r#"package schema

manifest: #AppManifest & {
  app_id: "cue_actors_fixture"
  customer_id: "base"
  version: "cue-v1"
  models: [
    {id: "note", kind: "entity", label: "Note", fields: [{id: "title", label: "Title", type: "text"}]},
  ]
  authorization: {
    roles: [{id: "member"}, {id: "analyst"}]
    grants: [
      {role: "member", model: "note", operations: ["read", "create", "update"], record: {kind: "all"}},
      {role: "analyst", model: "note", operations: ["read", "create"], record: {kind: "all"}},
    ]
  }
  agents: [
    {id: "triage-agent", label: "Triage Agent", role: "analyst"},
  ]
  connectors: [
    {id: "crm-sync", label: "CRM Sync", source_kind: "crm"},
  ]
}
"#;
    let output = run_cue_fixture("non-human-actors", source);
    assert!(
        output.status.success(),
        "non-human actors CUE frontend failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let artifact_json = serde_json::json!({
        "app_id": "cue_actors_fixture",
        "customer_id": "base",
        "version": "cue-v1",
        "models": [{"id": "note", "kind": "entity", "label": "Note", "fields": [{"id": "title", "label": "Title", "type": "text"}]}],
        "authorization": {
            "roles": [{"id": "member"}, {"id": "analyst"}],
            "grants": [
                {"role": "member", "model": "note", "operations": ["read", "create", "update"], "record": {"kind": "all"}},
                {"role": "analyst", "model": "note", "operations": ["read", "create"], "record": {"kind": "all"}}
            ]
        },
        "agents": [{"id": "triage-agent", "label": "Triage Agent", "role": "analyst"}],
        "connectors": [{"id": "crm-sync", "label": "CRM Sync", "source_kind": "crm"}]
    });
    let artifact = schema_compiler::compile_app_artifact_json(&artifact_json.to_string())
        .expect("compile artifact");
    let client = artifact.client.expect("client metadata present");
    assert_eq!(client.agents[0]["id"], "triage-agent");
    assert_eq!(client.agents[0]["role"], "analyst");
    assert_eq!(client.connectors[0]["id"], "crm-sync");
    assert_eq!(client.connectors[0]["source_kind"], "crm");
}

#[test]
fn cue_non_human_actors_reject_duplicate_ids_and_undeclared_roles() {
    let duplicate = r#"package schema

manifest: #AppManifest & {
  app_id: "cue_actors_dup"
  customer_id: "base"
  version: "cue-v1"
  models: [
    {id: "note", kind: "entity", label: "Note", fields: [{id: "title", label: "Title", type: "text"}]},
  ]
  agents: [{id: "shared-id", label: "Agent"}]
  connectors: [{id: "shared-id", label: "Connector"}]
}
"#;
    let dup_out = run_cue_fixture("non-human-actors-dup", duplicate);
    assert!(!dup_out.status.success(), "duplicate actor id must fail");
    assert!(
        String::from_utf8_lossy(&dup_out.stderr).contains("duplicate_non_human_actor"),
        "{}",
        String::from_utf8_lossy(&dup_out.stderr)
    );

    let bad_role = r#"package schema

manifest: #AppManifest & {
  app_id: "cue_actors_bad_role"
  customer_id: "base"
  version: "cue-v1"
  models: [
    {id: "note", kind: "entity", label: "Note", fields: [{id: "title", label: "Title", type: "text"}]},
  ]
  authorization: {
    roles: [{id: "member"}]
    grants: [{role: "member", model: "note", operations: ["read"], record: {kind: "all"}}]
  }
  agents: [{id: "bot", label: "Bot", role: "ghost"}]
}
"#;
    let bad_role_out = run_cue_fixture("non-human-actors-bad-role", bad_role);
    assert!(
        !bad_role_out.status.success(),
        "undeclared actor role must fail"
    );
    assert!(
        String::from_utf8_lossy(&bad_role_out.stderr).contains("unknown_non_human_actor_role"),
        "{}",
        String::from_utf8_lossy(&bad_role_out.stderr)
    );
}

#[test]
fn cue_agent_writes_compiles_and_validates_change_types_and_operations() {
    let valid = r#"package schema

manifest: #AppManifest & {
  app_id: "cue_agent_writes_fixture"
  customer_id: "base"
  version: "cue-v1"
  models: [
    {id: "deal", kind: "entity", label: "Deal", fields: [{id: "status", label: "Status", type: "text"}]},
  ]
  change_types: [
    {id: "status_update", label: "Status update", model: "deal", touches: ["status"]},
  ]
  agent_writes: {
    default: "draft"
    allow_mainline: [
      {change_type: "status_update", operations: ["update"]},
    ]
  }
}
"#;
    let out = run_cue_fixture("agent-writes-valid", valid);
    assert!(
        out.status.success(),
        "agent_writes CUE frontend failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let compiled: CompiledManifest =
        serde_json::from_slice(&out.stdout).expect("deserialize compiled manifest");
    let policy = compiled
        .schema
        .agent_writes
        .expect("agent_writes compiled into schema");
    assert_eq!(policy.default, "draft");
    assert_eq!(policy.allow_mainline.len(), 1);
    assert_eq!(
        policy.allow_mainline[0].change_type.as_str(),
        "status_update"
    );

    let unknown_ct = r#"package schema

manifest: #AppManifest & {
  app_id: "cue_agent_writes_unknown"
  customer_id: "base"
  version: "cue-v1"
  models: [
    {id: "deal", kind: "entity", label: "Deal", fields: [{id: "status", label: "Status", type: "text"}]},
  ]
  agent_writes: {
    default: "draft"
    allow_mainline: [
      {change_type: "missing_ct", operations: ["update"]},
    ]
  }
}
"#;
    let unknown_out = run_cue_fixture("agent-writes-unknown-ct", unknown_ct);
    assert!(
        !unknown_out.status.success(),
        "unknown change_type must fail"
    );
    assert!(
        String::from_utf8_lossy(&unknown_out.stderr).contains("unknown_agent_write_change_type"),
        "{}",
        String::from_utf8_lossy(&unknown_out.stderr)
    );

    let empty_ops = r#"package schema

manifest: #AppManifest & {
  app_id: "cue_agent_writes_empty_ops"
  customer_id: "base"
  version: "cue-v1"
  models: [
    {id: "deal", kind: "entity", label: "Deal", fields: [{id: "status", label: "Status", type: "text"}]},
  ]
  change_types: [
    {id: "status_update", label: "Status update", model: "deal", touches: ["status"]},
  ]
  agent_writes: {
    default: "draft"
    allow_mainline: [
      {change_type: "status_update", operations: []},
    ]
  }
}
"#;
    let empty_out = run_cue_fixture("agent-writes-empty-ops", empty_ops);
    assert!(!empty_out.status.success(), "empty operations must fail");
    assert!(
        String::from_utf8_lossy(&empty_out.stderr).contains("invalid_agent_writes"),
        "{}",
        String::from_utf8_lossy(&empty_out.stderr)
    );
}

#[test]
fn cue_manifest_defaults_customer_scope_and_accepts_build_version() {
    let source = r#"package schema
manifest: #AppManifest & {
  app_id: "app_scope_fixture"
  models: [{id: "item", kind: "entity", label: "Item", fields: [{id: "name", label: "Name", type: "text"}]}]
}"#;
    let version = ["--app-artifact", "--schema-version", "build-version"];
    let defaulted = run_cue_fixture_with_args("defaulted-manifest", source, &version);
    assert!(
        defaulted.status.success(),
        "{}",
        String::from_utf8_lossy(&defaulted.stderr)
    );
    let artifact: CompiledAppArtifact = serde_json::from_slice(&defaulted.stdout).unwrap();
    assert_eq!(artifact.schema.app_id.as_str(), "app_scope_fixture");
    assert_eq!(artifact.schema.customer_id.as_str(), "app_scope_fixture");
    assert_eq!(artifact.schema.version.as_str(), "build-version");

    let missing = run_cue_fixture("manifest-without-version", source);
    assert!(!missing.status.success());
    let diagnostic = String::from_utf8_lossy(&missing.stderr);
    assert!(
        diagnostic.contains("missing field `version`"),
        "{diagnostic}"
    );

    let explicit = format!(
        "{source}\nmanifest: {{ customer_id: \"customer_scope\", version: \"authored-version\" }}"
    );
    for (args, expected_version) in [
        (&["--app-artifact"][..], "authored-version"),
        (&version[..], "build-version"),
    ] {
        let output = run_cue_fixture_with_args("explicit-manifest", &explicit, args);
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let artifact: CompiledAppArtifact = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(artifact.schema.customer_id.as_str(), "customer_scope");
        assert_eq!(artifact.schema.version.as_str(), expected_version);
    }
}

#[test]
fn cue_rejects_inverse_aggregate_before_manifest_compilation() {
    let output = run_cue_fixture_with_args(
        "inverse-aggregate",
        r#"package schema
manifest: #AppManifest & {
  app_id: "aggregate_fixture"
  version: "v1"
  models: [{
    id: "item"
    kind: "entity"
    label: "Item"
    fields: [{id: "name", label: "Name", type: "text"}]
    derived_fields: [{
      id: "child_count"
      label: "Child count"
      type: "number"
      expression: {type: "inverse_aggregate", inverse_relation: "children", aggregate: "count"}
    }]
  }]
}"#,
        &["--raw"],
    );
    assert!(!output.status.success());
    let diagnostic = String::from_utf8_lossy(&output.stderr);
    assert!(diagnostic.contains("`cue export` failed"), "{diagnostic}");
    assert!(
        diagnostic.contains("manifest.models.0.derived_fields.0.expression"),
        "{diagnostic}"
    );
}

#[test]
fn skill_cue_patterns_examples_compile() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let markdown =
        fs::read_to_string(root.join(".agents/skills/add-section/references/cue-patterns.md"))
            .expect("read cue-patterns.md");

    let mut blocks = Vec::new();
    let mut in_cue = false;
    let mut current = String::new();
    for line in markdown.lines() {
        if !in_cue && line.trim() == "```cue" {
            in_cue = true;
            current.clear();
        } else if in_cue && line.trim() == "```" {
            in_cue = false;
            blocks.push(current.clone());
        } else if in_cue {
            current.push_str(line);
            current.push('\n');
        }
    }
    assert!(
        blocks.len() >= 5,
        "expected at least 5 ```cue blocks in cue-patterns.md, found {}",
        blocks.len()
    );

    for (index, block) in blocks.iter().enumerate() {
        let trimmed = block.trim();
        let source = if trimmed.starts_with("package schema") {
            block.clone()
        } else if trimmed.contains("kind: \"entity\"") || trimmed.contains("kind: \"lookup\"") {
            format!(
                "package schema\nmanifest: #AppManifest & {{\n\tapp_id: \"skill_check\"\n\tversion: \"v1\"\n\tmodels: [\n{block}\n\t]\n}}\n"
            )
        } else {
            // Standalone field snippet.
            format!(
                "package schema\nmanifest: #AppManifest & {{\n\tapp_id: \"skill_check\"\n\tversion: \"v1\"\n\tmodels: [{{\n\t\tid: \"deal\"\n\t\tkind: \"entity\"\n\t\tlabel: \"Deal\"\n\t\tfields: [\n{block}\n\t\t]\n\t}}]\n}}\n"
            )
        };
        let label = format!("cue-patterns-block-{index}");
        let output = run_cue_fixture(&label, &source);
        assert!(
            output.status.success(),
            "cue-patterns.md block {index} failed to compile:\n{block}\nstderr:\n{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}
