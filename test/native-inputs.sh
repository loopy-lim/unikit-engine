#!/usr/bin/env bash
set -euo pipefail
root=$(realpath "$(dirname "$0")/..")
dir=$(mktemp -d "${TMPDIR:-/tmp}/unikit-native-inputs.XXXXXXXX")
trap 'rm -rf -- "$dir"' EXIT
cd "$dir"
mkdir engine
printf '%s\n' 'cmake_minimum_required(VERSION 3.22)' 'project(inputs LANGUAGES C CXX)' \
  'set(ui_output "${CMAKE_CURRENT_BINARY_DIR}/UIManager.cpp")' \
  'configure_file(manager.in "${ui_output}" COPYONLY)' \
  'add_executable(probe desktop.cpp engine/bridge.cpp probe.c "${ui_output}")' \
  'target_include_directories(probe PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}")' 'include(native-inputs.cmake)' > CMakeLists.txt
cp "$root/runtime/native-inputs.cmake" .
printf '%s\n' 'int value() { return 1; }' > engine/bridge.cpp
printf '%s\n' 'int number(void) { return 2; }' > probe.c
printf '%s\n' '#define COMMAND 0' > commands.h
printf '%s\n' '#include "commands.h"' 'int command() { return COMMAND; }' > manager.in
printf '%s\n' '#include <cstdio>' 'int value();' 'int command();' 'extern "C" int number();' \
  'int main() { std::printf("%d", value()+number()+command()); }' > desktop.cpp
build() {
  cmake -S . -B out -G Ninja -DCMAKE_CXX_COMPILER=/usr/bin/clang++ > /dev/null
  ninja -C out --quiet probe
  [[ $(out/probe) == "$1" ]]
}
build 3
cp -p desktop.cpp original
printf '%s\n' '#include "value.h"' 'int value() { return VALUE; }' > engine/bridge.cpp
printf '%s\n' '#define VALUE 4' > engine/value.h
touch -r original engine/bridge.cpp engine/value.h
build 6
printf '%s\n' '#define VALUE 7' > engine/value.h
touch -r original engine/value.h
build 9
printf '%s\n' 'int number(void) { return 5; }' > probe.c
touch -r original probe.c
build 12
printf '%s\n' '#define COMMAND 3' > commands.h
touch -r original commands.h
build 15
cp -p out/probe previous
build 15
[[ ! out/probe -nt previous ]]
echo NATIVE_INPUTS_OK
