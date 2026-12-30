#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../examples/rustra-peer"
binary=$(cargo test --no-run --message-format=json | python3 -c 'import json,sys; print(next(x["executable"] for x in list(map(json.loads,sys.stdin)) if x.get("executable") and x["profile"]["test"]))')
unshare -Urn bash -euo pipefail -s -- "$binary" <<'SH'
unshare -n sleep 40 &
ns=$!
export UNIKIT_TEST_SYNC=$(mktemp -d)
trap 'kill "$ns" 2>/dev/null || true; wait "$ns" || true; rm -f "$UNIKIT_TEST_SYNC/ready"; rmdir "$UNIKIT_TEST_SYNC"' EXIT
for i in {1..100}; do
  [[ /proc/$ns/ns/net -ef /proc/self/ns/net ]] || break
  sleep .01
done
[[ ! /proc/$ns/ns/net -ef /proc/self/ns/net ]]
ip link add vpn0 type veth peer name vpn1
ip link set vpn1 netns "$ns"
ip link set lo up
ip link set vpn0 name tailscale0
ip address add 100.64.0.1/30 dev tailscale0
ip link set tailscale0 up
other=(nsenter -t "$ns" -n)
"${other[@]}" ip link set lo up
"${other[@]}" ip link set vpn1 name tailscale0
"${other[@]}" ip address add 100.64.0.2/30 dev tailscale0
"${other[@]}" ip link set tailscale0 up
UNIKIT_PEER_LOCAL=100.64.0.1 UNIKIT_PEER_REMOTE=100.64.0.2 timeout 25 "$1" isolated_pair --ignored &
server=$!
status=0
UNIKIT_PEER_LOCAL=100.64.0.2 UNIKIT_PEER_REMOTE=100.64.0.1 "${other[@]}" timeout 25 "$1" isolated_pair --ignored || status=$?
wait "$server"
exit "$status"
SH
