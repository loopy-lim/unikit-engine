#!/usr/bin/env bash
set -euo pipefail
[[ $(uname -s) == MINGW* ]] || { echo 'Requires Git Bash on Windows' >&2; exit 1; }
[[ $# == 0 || ( $# == 1 && $1 == --show ) ]] || { echo 'Usage: check.sh [--show]' >&2; exit 2; }
cd "$(dirname "$0")/../.."
node -e "require('node:ffi')"
source test/counter/build.sh
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
build_bundle
build_commands cdylib
clang -std=c17 -O2 -Wall -Wextra -Werror -shared test/windows/window.c -luser32 -o "$work/window.dll"
node test/windows/run.mjs "$work" "$@"
