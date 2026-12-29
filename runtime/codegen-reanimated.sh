#!/usr/bin/env bash
set -euo pipefail
cd "$1"
stage=$(mktemp -d "$PWD/.rnreanimated.XXXXXX")
trap 'rm -rf "$stage"' EXIT
node node_modules/@react-native/codegen/lib/cli/combine/combine-js-to-schema-cli.js "$stage/schema.json" node_modules/react-native-reanimated/src/specs
node node_modules/react-native/scripts/generate-specs-cli.js -p ios -s "$stage/schema.json" -o "$stage/generated" -n rnreanimated -t components
components=generated/react/renderer/components/rnreanimated
mkdir -p "$components"
cmake -E copy_if_different "$stage/$components/"* "$components/"
