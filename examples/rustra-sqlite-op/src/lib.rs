use unikit_bridge::prelude::*;
use unikit_rustra_sqlite::{SqlRequest, SqlResponse, execute};

#[command]
pub fn linux_op_sqlite(input: SqlRequest) -> Result<SqlResponse> {
    execute(input)
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, linux_op_sqlite)
}

#[test]
fn both_adapters_have_distinct_rustra_commands() {
    let builder = unikit_rustra_sqlite::register_commands(Package::builder("dev.unikit.engine"));
    let package = register_commands(builder).build();
    let schema = package.generate_typescript().unwrap().schema_json;
    assert!(schema.contains("linuxSqlite"));
    assert!(schema.contains("linuxOpSqlite"));
}
