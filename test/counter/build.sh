build_bundle() {
  bun runtime/check-node.mjs "$(node -v)"
  mkdir "$work/app"
  cp runtime/js/{package.json,bun.lock} "$work/app/"
  (cd "$work/app" && bun install --frozen-lockfile --ignore-scripts)
  node test/counter/bundle.mjs "$work/app"
}

build_commands() {
  cp runtime/Cargo.lock runtime/src/commands.rs "$work/"
  {
    awk '/^\[workspace\]/{exit} {print}' runtime/Cargo.toml
    printf '%s\n' 'rust-version="1.88"' '[lib]' 'name="commands"' 'path="lib.rs"' "crate-type=[\"$1\"]" '[dependencies]'
    grep '^unikit-bridge =' runtime/Cargo.toml
  } > "$work/Cargo.toml"
  printf '%s\n' 'mod commands;' '#[unsafe(no_mangle)]' 'pub extern "C" fn init_commands() { commands::initialize(); }' > "$work/lib.rs"
  cargo build --release --manifest-path "$work/Cargo.toml" --target-dir "$work/target"
}
