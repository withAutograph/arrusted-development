pub mod generated_sql_backend;
#[allow(dead_code)]
pub mod postgres_connection;
#[allow(dead_code)]
pub mod sql_parity;
#[path = "trusted_human.rs"]
pub mod trusted_human;

#[allow(unused_imports)]
pub use postgres_connection::connect_postgres;
#[allow(unused_imports)]
pub use sql_parity::{
    apply_generated_sql_change_set_in_transaction, begin_generated_sql_tenant_transaction,
    call_generated_sql, decode_generated_sql_result, read_generated_sql_recent_activity,
    read_generated_sql_visible_record_for_update_in_transaction,
    read_generated_sql_visible_records,
    read_generated_sql_visible_records_by_text_fields_in_transaction,
    read_generated_sql_visible_records_in_transaction, GeneratedSqlFunction,
};

use postgres::Client;

// Integration-test crates share this cleanup helper, though not every crate
// allocates a generated SQL fixture that needs teardown.
#[allow(dead_code)]
pub fn drop_generated_sql_fixture(client: &mut Client, schema_name: &str) {
    let _ = trusted_human::drop_fixture(client, schema_name);
}

#[allow(dead_code)]
pub mod agent_run_scenarios;

#[allow(dead_code)]
pub mod parity_scenarios;
