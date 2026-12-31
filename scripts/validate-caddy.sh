#!/usr/bin/env bash
# `caddy validate` over the Caddyfile, once with CADDY_TENANT_TLS off and once on-demand. It starts no
# server. Uses the caddy:2 image (as production does) when Docker is there, else a local `caddy`.
#
#   scripts/validate-caddy.sh
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
# Git Bash on Windows: Docker needs C:/... paths, and must not have /etc/... rewritten.
host_root="$(cd "$root" && { pwd -W 2>/dev/null || pwd; })"
export MSYS_NO_PATHCONV=1

run_caddy() { # <off|on-demand> <caddy arguments...>
  local mode="$1"
  shift
  if command -v docker >/dev/null 2>&1; then
    docker run --rm -e "CADDY_TENANT_TLS=$mode" \
      -v "$host_root/Caddyfile:/etc/caddy/Caddyfile:ro" \
      -v "$host_root/docker/caddy:/etc/caddy/docker/caddy:ro" \
      caddy:2 caddy "$@" --config /etc/caddy/Caddyfile --adapter caddyfile
  else
    CADDY_TENANT_TLS="$mode" caddy "$@" --config "$root/Caddyfile" --adapter caddyfile
  fi
}

for mode in off on-demand; do
  echo "== CADDY_TENANT_TLS=$mode"
  run_caddy "$mode" validate >/dev/null 2>&1 || { run_caddy "$mode" validate; exit 1; }
  adapted="$(run_caddy "$mode" adapt 2>/dev/null)"
  # The switch must really switch.
  if grep -q '"on_demand":true' <<<"$adapted"; then got=on-demand; else got=off; fi
  [[ "$got" == "$mode" ]] || { echo "expected $mode, the adapted config is $got" >&2; exit 1; }
  echo "valid"
done
