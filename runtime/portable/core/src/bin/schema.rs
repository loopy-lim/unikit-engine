fn main() -> unikit_bridge::Result<()> {
    let generated = unikit_engine_core::engine_package().generate_typescript()?;
    print!("{}", generated.schema_json);
    Ok(())
}
