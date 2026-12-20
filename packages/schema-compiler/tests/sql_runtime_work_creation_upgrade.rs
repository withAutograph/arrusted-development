#[path = "support/work_sessions.rs"]
mod support;
use serde_json::{json, Value};
use support::*;

#[test]
fn reinstallation_preserves_earlier_work_and_adds_private_creation_storage() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    assert_ok(&f.create());
    assert_ok(&f.work(json!({"operation":"stage","changes":[{
        "model_id":"item","record_id":RECORD,"field_id":"score",
        "value":{"type":"number","value":"12"}
    }]})));
    assert_ok(&f.work(json!({
        "operation":"stage_delete","model_id":"item","record_id":OTHER_RECORD,
        "expected_revision":2,"request_id":"stage-existing-deletion"
    })));
    let earlier = f.work(json!({"operation":"get"}));
    assert_ok(&earlier);

    // Restore the immediately preceding storage shape around populated sessions.
    f.client
        .batch_execute(
            "reset session authorization;
             drop table work_session_creation;
             alter table work_session_record alter column base_version set not null;",
        )
        .unwrap();
    f.client
        .batch_execute(&f.bundle)
        .expect("install over the populated predecessor");

    let private: bool = f
        .client
        .query_one(
            "select relrowsecurity and relforcerowsecurity
               and not has_table_privilege($1, 'work_session_creation', 'SELECT,INSERT,UPDATE,DELETE')
             from pg_class where oid = 'work_session_creation'::regclass",
            &[&f.principal],
        )
        .unwrap()
        .get(0);
    assert!(private);
    f.actor("human");
    assert_eq!(f.work(json!({"operation":"get"})), earlier);

    // Seed storage directly. There is no public creation operation in this slice.
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let record = uuid::Uuid::new_v4();
    let session = uuid::Uuid::parse_str(&f.session_id).unwrap();
    assert_eq!(
        f.client
            .execute(
                "insert into work_session_creation
                   (app_id, customer_id, session_id, model_id, record_id, as_of, source,
                    actor_id, author_principal, author_kind, created_at)
                 select app_id, customer_id, id, 'item', $2, as_of, 'user',
                        owner_id, session_user, 'human', now()
                 from work_session where id = $1",
                &[&session, &record],
            )
            .unwrap(),
        1
    );
    assert_eq!(
        f.client
            .execute(
                "insert into work_session_record
                   (app_id, customer_id, session_id, model_id, record_id, field_id,
                    value, baseline, base_version, source, actor_id, author_principal,
                    author_kind, created_at, updated_at)
                 select app_id, customer_id, session_id, model_id, record_id, 'score',
                        '{\"type\":\"number\",\"value\":\"7\"}'::jsonb, 'null'::jsonb, null,
                        source, actor_id, author_principal, author_kind, created_at, created_at
                 from work_session_creation where session_id = $1 and record_id = $2",
                &[&session, &record],
            )
            .unwrap(),
        1
    );

    f.client.batch_execute(&f.bundle).expect("reinstall again");
    let versions: Value = f
        .client
        .query_one(
            "select jsonb_build_object(
                 'published_edits', count(*) filter (where base_version is not null),
                 'initial_fields', count(*) filter (where base_version is null and baseline = 'null'::jsonb),
                 'creations', (select count(*) from work_session_creation where session_id = $1)
             ) from work_session_record where session_id = $1",
            &[&session],
        )
        .unwrap()
        .get(0);
    assert_eq!(
        versions,
        json!({"published_edits":1,"initial_fields":1,"creations":1})
    );
}
