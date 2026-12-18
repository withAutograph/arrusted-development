mod support;

use support::postgres_connection::{
    describe_postgres_connection_target, postgres_connection_config,
    postgres_connection_targets_match,
};

#[test]
fn describes_connection_target_without_credentials() {
    let target = describe_postgres_connection_target(
        "postgres://user:secret@example.neon.tech/neondb?sslmode=require",
    );

    assert_eq!(target.host, "example.neon.tech");
    assert_eq!(target.port, 5432);
    assert_eq!(target.database, "neondb");
    assert_eq!(target.sslmode, "require");
}

#[test]
fn describes_ipv6_connection_target() {
    let target = describe_postgres_connection_target(
        "postgres://user:secret@[::1]:5432/postgres?sslmode=disable",
    );

    assert_eq!(target.host, "::1");
    assert_eq!(target.port, 5432);
    assert_eq!(target.database, "postgres");
    assert_eq!(target.sslmode, "disable");
}

#[test]
fn describes_key_value_connection_target_without_echoing_secret() {
    let target = describe_postgres_connection_target(
        "host=db.example.test password=secret dbname=platform sslmode=require",
    );

    assert_eq!(target.host, "db.example.test");
    assert_eq!(target.port, 5432);
    assert_eq!(target.database, "platform");
    assert_eq!(target.sslmode, "require");
}

#[test]
fn accepts_verify_full_while_preserving_the_declared_policy() {
    let target = describe_postgres_connection_target(
        "postgres://user:secret@example.neon.tech/neondb?sslmode=verify-full",
    );

    assert_eq!(target.host, "example.neon.tech");
    assert_eq!(target.sslmode, "verify-full");
}

#[test]
fn accepts_verify_full_in_key_value_connection_strings() {
    let target = describe_postgres_connection_target(
        "host=db.example.test password=secret dbname=platform sslmode=verify-full",
    );

    assert_eq!(target.host, "db.example.test");
    assert_eq!(target.sslmode, "verify-full");
}

#[test]
fn treats_a_uri_like_password_as_key_value_conninfo() {
    let target = describe_postgres_connection_target(
        "host=db.example.test password='value://fragment' dbname=platform sslmode=verify-full",
    );

    assert_eq!(target.host, "db.example.test");
    assert_eq!(target.database, "platform");
    assert_eq!(target.sslmode, "verify-full");
}

#[test]
fn rejects_duplicate_sslmode_in_url_and_key_value_connections() {
    assert!(postgres_connection_config(
        "postgres://user:secret@example.neon.tech/neondb?sslmode=verify-full&sslmode=disable",
    )
    .is_err());
    assert!(postgres_connection_config(
        "host=db.example.test dbname=platform sslmode=verify-full sslmode=disable",
    )
    .is_err());
}

#[test]
fn fails_closed_for_unparseable_connection_target() {
    let target = describe_postgres_connection_target("not a valid connection string");

    assert_eq!(target.host, "unknown");
    assert_eq!(target.port, 0);
    assert_eq!(target.database, "unknown");
    assert_eq!(target.sslmode, "unknown");
}

#[test]
fn unparseable_targets_never_match_each_other() {
    assert!(!postgres_connection_targets_match(
        "invalid left",
        "invalid right"
    ));
}

#[test]
fn matches_neon_pooler_and_direct_hosts_for_same_endpoint() {
    assert!(postgres_connection_targets_match(
        "postgres://user:secret@ep-example-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require",
        "postgres://user:secret@ep-example.us-east-2.aws.neon.tech/neondb?sslmode=require",
    ));
}

#[test]
fn rejects_different_postgres_targets() {
    assert!(!postgres_connection_targets_match(
        "postgres://user:secret@ep-one.us-east-2.aws.neon.tech/neondb?sslmode=require",
        "postgres://user:secret@ep-two.us-east-2.aws.neon.tech/neondb?sslmode=require",
    ));
}

#[test]
fn rejects_different_postgres_target_ports() {
    assert!(!postgres_connection_targets_match(
        "postgres://user:secret@localhost:6432/neondb?sslmode=disable",
        "postgres://user:secret@localhost:5432/neondb?sslmode=disable",
    ));
}

#[test]
fn does_not_normalize_non_neon_pooler_hosts() {
    assert!(!postgres_connection_targets_match(
        "postgres://user:secret@db-pooler.example.test/neondb?sslmode=require",
        "postgres://user:secret@db.example.test/neondb?sslmode=require",
    ));
}
