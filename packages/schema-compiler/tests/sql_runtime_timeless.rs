mod support;

use chrono::NaiveDate;
use kernel::{
    ApplyChangeSet, ApplyMode, FieldHistoryRequest, FieldId, FieldValue, ModelId, RecordKey,
    RevertChangeSet, VersionStage,
};
use schema_compiler::compile_manifest_json;
use serde_json::{json, Value};
use support::{generated_sql_backend::GeneratedSqlBackend, parity_scenarios::ParityBackend};
use uuid::Uuid;

#[test]
fn timeless_target_starts_at_inception_and_keeps_dated_history() {
    let Some(mut backend) = GeneratedSqlBackend::connect() else {
        return;
    };
    let compiled = compile_manifest_json(
        r#"{
            "app_id": "timeless_fixture",
            "customer_id": "tenant_a",
            "version": "timeless_fixture",
            "models": [
                {
                    "id": "category", "kind": "entity", "label": "Category", "temporal": "timeless",
                    "fields": [{"id": "name", "type": "text", "label": "Name", "required": true}]
                },
                {
                    "id": "entry", "kind": "entity", "label": "Entry",
                    "fields": [
                        {"id": "name", "type": "text", "label": "Name", "required": true},
                        {"id": "category", "type": "relation", "label": "Category", "target_model": "category", "required": true}
                    ]
                }
            ]
        }"#,
    )
    .expect("compile timeless fixture manifest");
    let schema = &compiled.schema;
    let revision = backend.materialize_schema(schema).expect("install fixture");
    let app = &schema.app_id;
    let customer = &schema.customer_id;

    let apply_batch = |backend: &mut GeneratedSqlBackend, mode: ApplyMode, writes: Value| {
        let request: ApplyChangeSet = serde_json::from_value(json!({
            "app_id": app, "customer_id": customer, "schema_revision_id": revision,
            "idempotency_key": Uuid::new_v4().to_string(),
            "actor_id": "tester", "source_kind": "fixture", "mode": mode, "writes": writes
        }))
        .expect("decode fixture write");
        let receipt = backend.apply_change_set(&request)?;
        let replay = backend
            .apply_change_set(&request)
            .expect("retry fixture write");
        assert_eq!(receipt.id, replay.id);
        Ok::<_, kernel::KernelError>(receipt)
    };
    let apply = |backend: &mut GeneratedSqlBackend, mode: ApplyMode, write: Value| {
        apply_batch(backend, mode, json!([write]))
    };
    let read = |backend: &mut GeneratedSqlBackend, model: &str, as_of: &str| {
        backend
            .read_visible_records(
                app,
                customer,
                &ModelId::from(model),
                as_of.parse::<NaiveDate>().unwrap(),
            )
            .expect("read visible records")
    };

    let before_inception = "1899-12-31";
    let inception = "1900-01-01";
    let earlier = "2024-05-01";
    let later = "2026-05-01";
    let name = FieldId::from("name");
    let category = Uuid::new_v4();
    let entry = Uuid::new_v4();
    let category_key = RecordKey::RecordId(category);
    let original = FieldValue::Text("Hardware".into());
    let revised = FieldValue::Text("Equipment".into());
    let category_name = |backend: &mut GeneratedSqlBackend, as_of: &str| {
        let records = read(backend, "category", as_of);
        assert_eq!(records.len(), 1, "category visibility at {as_of}");
        assert_eq!(records[0].record_id, category);
        records[0].values[&name].clone()
    };

    let undo = |backend: &mut GeneratedSqlBackend, change_set_id| {
        backend
            .revert_change_set(&RevertChangeSet {
                app_id: app.clone(),
                customer_id: customer.clone(),
                change_set_id,
                actor_id: Some("tester".into()),
                idempotency_key: Some(format!("undo-category-{change_set_id}")),
                notes: None,
            })
            .expect("revert timeless edit")
    };

    let created = apply(
        &mut backend,
        ApplyMode::Mainline,
        json!({
            "model_id": "category", "new_record_id": category,
            "effective_start": later, "values": {"name": original}
        }),
    )
    .expect("create category");
    assert!(read(&mut backend, "category", before_inception).is_empty());
    assert_eq!(category_name(&mut backend, inception), original);
    assert_eq!(category_name(&mut backend, earlier), original);
    assert!(apply(
        &mut backend,
        ApplyMode::Mainline,
        json!({
            "model_id": "category", "record_key": category_key,
            "effective_start": before_inception, "values": {"name": revised}
        }),
    )
    .is_err());
    assert_eq!(category_name(&mut backend, inception), original);

    let deletion = apply(
        &mut backend,
        ApplyMode::Mainline,
        json!({
            "model_id": "category", "record_key": category_key,
            "effective_start": later, "tombstones_record": true
        }),
    )
    .expect("delete category");
    assert_eq!(category_name(&mut backend, earlier), original);
    assert!(read(&mut backend, "category", later).is_empty());
    let linked_entry = |effective_start| {
        json!({
            "model_id": "entry", "new_record_id": entry, "effective_start": effective_start,
            "values": {"name": {"type": "text", "value": "Ordered"}, "category": {"type": "relation", "value": category_key}}
        })
    };
    let missing_target = apply(&mut backend, ApplyMode::Mainline, linked_entry(later))
        .expect_err("reject relation to a deleted category");
    assert_eq!(missing_target.into_envelope().code, "tombstoned_record");
    undo(&mut backend, deletion.id);
    assert_eq!(category_name(&mut backend, later), original);

    apply(&mut backend, ApplyMode::Mainline, linked_entry(earlier))
        .expect("link older entry to category");
    apply(
        &mut backend,
        ApplyMode::Mainline,
        json!({
            "model_id": "entry", "record_key": RecordKey::RecordId(entry), "effective_start": later,
            "values": {"name": {"type": "text", "value": "Delivered"}}
        }),
    )
    .expect("update dated entry");
    assert!(read(&mut backend, "entry", "2024-04-30").is_empty());
    for (as_of, expected_name) in [(earlier, "Ordered"), (later, "Delivered")] {
        let records = read(&mut backend, "entry", as_of);
        assert_eq!(records.len(), 1, "entry visibility at {as_of}");
        assert_eq!(records[0].record_id, entry);
        assert_eq!(
            records[0].values[&name],
            FieldValue::Text(expected_name.into())
        );
        assert_eq!(
            records[0].values[&FieldId::from("category")],
            FieldValue::Relation(category_key.clone())
        );
    }

    let draft = apply(
        &mut backend,
        ApplyMode::Draft,
        json!({
            "model_id": "category", "record_key": category_key,
            "effective_start": later, "values": {"name": revised}
        }),
    )
    .expect("draft category rename");
    for as_of in [earlier, later] {
        assert_eq!(category_name(&mut backend, as_of), original);
    }
    let approved = backend
        .approve_draft_change_set(app, customer, draft.id)
        .expect("approve timeless edit");
    assert_eq!(category_name(&mut backend, earlier), original);
    assert_eq!(category_name(&mut backend, later), revised);

    let reverted = undo(&mut backend, approved.id);
    for as_of in [earlier, later] {
        assert_eq!(category_name(&mut backend, as_of), original);
    }
    let history = backend
        .field_history(&FieldHistoryRequest {
            app_id: app.clone(),
            customer_id: customer.clone(),
            model_id: ModelId::from("category"),
            record_id: category,
            field_id: Some(name.clone()),
            as_of: None,
            limit: None,
            stages: vec![],
        })
        .expect("read timeless field history");
    assert!(
        history.iter().any(|event| {
            event.change_set_id == created.id
                && event.effective_start == inception.parse::<NaiveDate>().unwrap()
                && event.value.as_ref() == Some(&original)
        }),
        "original value missing from history: {history:#?}"
    );
    assert!(
        history.iter().any(|event| {
            event.change_set_id == approved.id
                && event.effective_start == later.parse::<NaiveDate>().unwrap()
                && event.stage == VersionStage::Reverted
                && event.reverted_by == Some(reverted.id)
                && event.value.as_ref() == Some(&revised)
        }),
        "reverted value missing from history: {history:#?}"
    );

    for mode in [ApplyMode::Mainline, ApplyMode::Draft] {
        let multi_date_category = Uuid::new_v4();
        let write = |effective_start, value: &FieldValue| {
            json!({
                "model_id": "category", "new_record_id": multi_date_category,
                "effective_start": effective_start, "values": {"name": value}
            })
        };
        let rename_date = "2027-05-01";
        // Drafts require chronological versions. Direct writes also support
        // reverse order and must still backdate only the earliest version.
        let writes = match mode {
            ApplyMode::Mainline => json!([write(rename_date, &revised), write(earlier, &original)]),
            ApplyMode::Draft => json!([write(earlier, &original), write(rename_date, &revised)]),
        };
        let receipt = apply_batch(&mut backend, mode, writes)
            .expect("create category with two effective dates");
        if mode == ApplyMode::Draft {
            backend
                .approve_draft_change_set(app, customer, receipt.id)
                .expect("approve multi-date category creation");
        }

        for (as_of, expected_start, expected_name) in [
            (inception, inception, &original),
            ("2027-04-30", inception, &original),
            (rename_date, rename_date, &revised),
        ] {
            let record = read(&mut backend, "category", as_of)
                .into_iter()
                .find(|record| record.record_id == multi_date_category)
                .unwrap_or_else(|| panic!("{mode:?} category missing at {as_of}"));
            assert_eq!(
                record.effective_start,
                expected_start.parse::<NaiveDate>().unwrap()
            );
            assert_eq!(&record.values[&name], expected_name);
        }
    }
}
