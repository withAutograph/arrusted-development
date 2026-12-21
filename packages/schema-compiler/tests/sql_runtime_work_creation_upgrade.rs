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
             alter table work_session_record drop column agent_grant_scope;
             alter table work_session_deletion drop column agent_grant_scope;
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

    // Earlier edits and deletions have no known connection. A newly staged
    // marker and its fields must retain theirs through a repeat install.
    let session = uuid::Uuid::parse_str(&f.session_id).unwrap();
    f.actor("agent");
    f.client
        .batch_execute("set kernel.agent_grant_scope='new-connection'")
        .unwrap();
    assert_ok(&f.work(json!({"operation":"stage_create","model_id":"item","record_id":uuid::Uuid::new_v4().to_string(),
        "values":{"score":{"type":"number","value":"7"}},"request_id":"new","expected_revision":3})));
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client.batch_execute(&f.bundle).expect("reinstall again");
    let versions: Value = f
        .client
        .query_one(
            "select jsonb_build_object(
                 'published_edits', count(*) filter (where base_version is not null and agent_grant_scope is null),
                 'initial_fields', count(*) filter (where base_version is null and agent_grant_scope='new-connection' and baseline = 'null'::jsonb),
                 'deletions', (select count(*) from work_session_deletion where session_id = $1 and agent_grant_scope is null),
                 'creations', (select count(*) from work_session_creation where session_id = $1 and agent_grant_scope='new-connection')
             ) from work_session_record where session_id = $1",
            &[&session],
        )
        .unwrap()
        .get(0);
    assert_eq!(
        versions,
        json!({"published_edits":1,"initial_fields":1,"creations":1,"deletions":1})
    );
}
