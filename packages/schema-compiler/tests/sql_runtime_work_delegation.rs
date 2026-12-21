#[path = "support/work_sessions.rs"]
mod support;
use serde_json::{json, Value};
use support::*;

fn draft(f: &mut Fixture) -> i64 {
    assert_ok(&f.create());
    assert_ok(&f.work(json!({"operation":"stage","changes":[{"model_id":"item","record_id":RECORD,"field_id":"score","value":{"type":"number","value":"15"}}]})));
    let saved = f.work(json!({"operation":"save","request_id":"save","expected_revision":2}));
    assert_ok(&saved);
    saved["data"]["change_set"]["id"].as_i64().unwrap()
}

fn direct(f: &mut Fixture, target: i64, scope: &str) {
    f.client.execute("select set_config('kernel.actor_kind','agent',false),set_config('kernel.turn_id',$1,false),set_config('kernel.agent_grant_scope',$2,false),set_config('kernel.agent_approve_draft_id',$3,false)",&[&uuid::Uuid::new_v4().to_string(),&scope,&target.to_string()]).unwrap();
}
fn approve(f: &mut Fixture, id: i64) -> Value {
    f.call(
        "kernel_approve_draft_change_set",
        json!({"app_id":APP,"customer_id":CUSTOMER,"actor_id":"human","change_set_id":id}),
    )
}

#[test]
fn directed_approval_is_exact_and_first_decision_keeps_both_identities() {
    for declared in [false, true] {
        let Some(mut f) = (if declared {
            Fixture::new()
        } else {
            Fixture::without_policy()
        }) else {
            return;
        };
        let id = draft(&mut f);
        direct(&mut f, id + 1, "one");
        assert_error(&approve(&mut f, id), "authorization_denied");
        direct(&mut f, id, "");
        assert_error(&approve(&mut f, id), "authorization_denied");
        f.actor("agent");
        direct(&mut f, id, "one");
        assert_error(&approve(&mut f, id), "authorization_denied");
        f.actor("human");
        direct(&mut f, id, "one");
        assert_ok(&approve(&mut f, id));
        direct(&mut f, id, "two");
        assert_ok(&approve(&mut f, id));
        f.client
            .batch_execute("reset session authorization")
            .unwrap();
        let result:Value=f.client.query_one("select jsonb_build_array(c.source_kind,c.actor_id,c.decided_by_actor_id,c.decision_outcome,r.actor_id,r.agent_identity_id,r.status,r.tool_calls->0->>'operation',(select count(*) from agent_run)) from change_set c join agent_run r on (r.app_id,r.customer_id,r.run_id)=(c.app_id,c.customer_id,c.decision_agent_run_id) where c.id=$1",&[&id]).unwrap().get(0);
        assert_eq!(
            result,
            json!([
                "work_session",
                "human",
                "human",
                "approved",
                "human",
                "one",
                "completed",
                "approve_draft",
                1
            ])
        );
    }
}

#[test]
fn directed_approval_rechecks_current_human_authority() {
    let Some(mut f) = Fixture::new() else { return };
    let id = draft(&mut f);
    direct(&mut f, id, "one");
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    f.client.execute("update kernel_actor_membership set role='drafter' where principal_name=$1::text::name and actor_id='human'", &[&f.principal]).unwrap();
    f.actor("human");
    assert_error(&approve(&mut f, id), "authorization_denied");
}

#[test]
fn human_approval_cannot_be_reattributed_to_an_agent_on_retry() {
    let Some(mut f) = Fixture::new() else { return };
    let id = draft(&mut f);
    assert_ok(&approve(&mut f, id));
    direct(&mut f, id, "one");
    assert_ok(&approve(&mut f, id));
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let unchanged:bool=f.client.query_one("select decided_by_actor_id='human' and decision_agent_run_id is null and not exists(select from agent_run) from change_set where id=$1",&[&id]).unwrap().get(0);
    assert!(unchanged);
    let error = f
        .client
        .execute(
            "update change_set set decision_agent_run_id='missing' where id=$1",
            &[&id],
        )
        .unwrap_err();
    assert_eq!(
        error.as_db_error().unwrap().constraint(),
        Some("change_set_decision_agent_run_fk")
    );
}

#[test]
fn connected_proposal_and_approval_have_separate_runs_and_recheck_on_retry() {
    let Some(mut f) = Fixture::new() else { return };
    assert_ok(&f.create());
    direct(&mut f, 0, "proposing-connection");
    f.client
        .batch_execute("set kernel.agent_submit_draft='true'")
        .unwrap();
    assert_ok(&f.work(json!({"operation":"stage","changes":[{"model_id":"item","record_id":RECORD,"field_id":"score","value":{"type":"number","value":"15"}}]})));
    let saved =
        f.work(json!({"operation":"submit_draft","request_id":"submit","expected_revision":2}));
    assert_ok(&saved);
    let id = saved["data"]["change_set_id"].as_i64().unwrap();
    direct(&mut f, id, "approving-connection");
    assert_ok(&approve(&mut f, id));
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let identities:Value=f.client.query_one(
        "select jsonb_build_array(p.agent_identity_id,d.agent_identity_id,c.actor_id,c.decided_by_actor_id)
         from change_set c
         join agent_run p on (c.app_id,c.customer_id,c.source_ref)=(p.app_id,p.customer_id,p.run_id)
         join agent_run d on (c.app_id,c.customer_id,c.decision_agent_run_id)=(d.app_id,d.customer_id,d.run_id)
         where c.id=$1", &[&id]).unwrap().get(0);
    assert_eq!(
        identities,
        json!([
            "proposing-connection",
            "approving-connection",
            "human",
            "human"
        ])
    );
    f.client.execute("update kernel_actor_membership set role='drafter' where principal_name=$1::text::name and actor_id='human'", &[&f.principal]).unwrap();
    f.actor("human");
    assert_error(&approve(&mut f, id), "authorization_denied");
}

#[test]
fn approval_never_redirects_an_instruction_to_a_replacement() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    let id = draft(&mut f);
    let replacement=f.call("kernel_replace_draft_change_set",json!({"app_id":APP,"customer_id":CUSTOMER,"change_set_id":id,"reason":"correct score","replacement":{
        "actor_id":"human","source_kind":"human","idempotency_key":"revised","writes":[{"model_id":"item","record_key":{"type":"record_id","value":RECORD},"effective_start":"2026-01-01","values":{"score":{"type":"number","value":"17"}}}]}}));
    assert_ok(&replacement);
    let revised = replacement["data"]["id"].as_i64().unwrap();
    direct(&mut f, id, "one");
    assert_error(&approve(&mut f, id), "draft_status_conflict");
    assert_error(&approve(&mut f, revised), "authorization_denied");
    f.client
        .batch_execute("reset session authorization")
        .unwrap();
    let unchanged: bool = f.client.query_one("select status='draft' and not exists(select from agent_run) from change_set where id=$1",&[&revised]).unwrap().get(0);
    assert!(unchanged);
}

#[test]
fn directed_approval_checks_membership_after_waiting_for_the_draft() {
    check_authority_during_wait(WaitCase::Draft);
}

#[test]
fn directed_approval_checks_membership_after_waiting_for_the_record() {
    check_authority_during_wait(WaitCase::Record);
}

#[test]
fn directed_approval_rechecks_all_roles_after_waiting_for_the_record() {
    check_authority_during_wait(WaitCase::RoleChange);
}

enum WaitCase {
    Draft,
    Record,
    RoleChange,
}

fn check_authority_during_wait(case: WaitCase) {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    let id = draft(&mut f);
    direct(&mut f, id, "one");
    let mut admin = connect_postgres(&std::env::var("KERNEL_TEST_DATABASE_URL").unwrap()).unwrap();
    admin
        .batch_execute(&format!("set search_path to {}", f.schema))
        .unwrap();
    if matches!(case, WaitCase::RoleChange) {
        admin.execute(
            "insert into kernel_actor_membership
             (principal_name,app_id,customer_id,actor_id,role,active,actor_kind,fence_generation,bound_at)
             select principal_name,app_id,customer_id,actor_id,'other_role',true,'human',0,now()
             from kernel_actor_membership where principal_name=$1::text::name and actor_id='human'",
            &[&f.principal],
        ).unwrap();
    }
    let mut tx = admin.transaction().unwrap();
    if !matches!(case, WaitCase::Draft) {
        tx.query_one(
            "select 1 from item_record where id=$1::text::uuid for update",
            &[&RECORD],
        )
        .unwrap();
    } else {
        tx.query_one("select id from change_set where id=$1 for update", &[&id])
            .unwrap();
    }
    let pid: i32 = f
        .client
        .query_one("select pg_backend_pid()", &[])
        .unwrap()
        .get(0);
    let principal = f.principal.clone();
    f.client
        .batch_execute("set statement_timeout='10s'")
        .unwrap();
    std::thread::scope(|s| {
        let result = s.spawn(|| approve(&mut f, id));
        let start = std::time::Instant::now();
        while !tx
            .query_one("select pg_backend_pid()=any(pg_blocking_pids($1))", &[&pid])
            .unwrap()
            .get::<_, bool>(0)
        {
            assert!(start.elapsed() < std::time::Duration::from_secs(5));
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let change = match case {
            WaitCase::RoleChange => {
                "update kernel_actor_membership set actor_kind='agent'
                where principal_name=$1::text::name and actor_id='human' and role='other_role'"
            }
            _ => {
                "update kernel_actor_membership set active=false
                where principal_name=$1::text::name and actor_id='human'"
            }
        };
        assert_eq!(tx.execute(change, &[&principal]).unwrap(), 1);
        tx.commit().unwrap();
        assert_error(&result.join().unwrap(), "authorization_denied");
    });
    let intact:bool = admin.query_one("select status='draft' and decision_agent_run_id is null and not exists(select from agent_run) from change_set where id=$1",&[&id]).unwrap().get(0);
    assert!(intact);
}

#[test]
fn new_nonhuman_role_waits_for_the_directed_decision_to_commit() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    let id = draft(&mut f);
    direct(&mut f, id, "one");
    let mut admin = connect_postgres(&std::env::var("KERNEL_TEST_DATABASE_URL").unwrap()).unwrap();
    admin
        .batch_execute(&format!(
            "set search_path to {}; set lock_timeout='500ms'",
            f.schema
        ))
        .unwrap();
    let bind = "select kernel_bind_actor_membership($1::jsonb)";
    let request = json!({"principal_name":f.principal,"app_id":APP,"customer_id":CUSTOMER,
        "actor_id":"human","role":"additional","actor_kind":"agent"});
    f.client.batch_execute("begin").unwrap();
    assert_ok(&approve(&mut f, id));
    let conflict = admin.query_one(bind, &[&request]).unwrap_err();
    assert_eq!(
        conflict.code(),
        Some(&postgres::error::SqlState::LOCK_NOT_AVAILABLE)
    );
    f.client.batch_execute("commit").unwrap();
    assert_ok(&admin.query_one(bind, &[&request]).unwrap().get(0));
    assert_error(&approve(&mut f, id), "authorization_denied");
}

#[test]
fn pending_nonhuman_binding_precedes_the_first_visible_human_role() {
    let Some(mut f) = Fixture::without_policy() else {
        return;
    };
    let id = draft(&mut f);
    let admin = || {
        let mut c = connect_postgres(&std::env::var("KERNEL_TEST_DATABASE_URL").unwrap()).unwrap();
        c.batch_execute(&format!(
            "set search_path to {}; set statement_timeout='5s'",
            f.schema
        ))
        .unwrap();
        c
    };
    let mut writer = admin();
    let mut person = admin();
    let principal = f.principal.clone();
    person.execute("delete from kernel_actor_membership where principal_name=$1::text::name and actor_id='human'", &[&principal]).unwrap();
    let bind = "select kernel_bind_actor_membership($1::jsonb)";
    let request = |role: &str, kind: &str| {
        json!({"principal_name":principal,"app_id":APP,"customer_id":CUSTOMER,
        "actor_id":"human","role":role,"actor_kind":kind})
    };
    let mut tx = writer.transaction().unwrap();
    assert_ok(
        &tx.query_one(bind, &[&request("additional", "agent")])
            .unwrap()
            .get(0),
    );
    assert_ok(
        &person
            .query_one(bind, &[&request("editor", "human")])
            .unwrap()
            .get(0),
    );
    direct(&mut f, id, "one");
    assert_error(&approve(&mut f, id), "authorization_denied");
    tx.rollback().unwrap();
    assert_ok(&approve(&mut f, id));
}
