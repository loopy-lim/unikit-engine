unset BUILDKITE_COMMIT GITHUB_SHA
export GIT_SHA=9749a871ac9f4fec0bc51eea60116890314e5e37
bun_sysroot=$(rustc +nightly-2026-11-14 --print sysroot)
export PATH="$bun_sysroot/lib/rustlib/$rust_target/bin/gcc-ld:$PATH"
[[ $(ld.lld --version) == 'LLD 23.'* ]] || { echo 'Expected Bun-compatible LLD 23' >&2; exit 1; }
