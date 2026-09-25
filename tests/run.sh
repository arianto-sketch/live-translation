#!/usr/bin/env bash
# Menjalankan seluruh suite. Lihat tests/README.md untuk prasyaratnya.
set -uo pipefail
cd "$(dirname "$0")/.."

PORT="${PORT:-8000}"
BASE="${BASE:-http://localhost:$PORT}"
export BASE

[ -f tests/fixtures/loud.wav ] || node tests/make-fixtures.mjs

started=0
if ! curl -s -o /dev/null --max-time 2 "$BASE/"; then
  python3 -m http.server "$PORT" >/dev/null 2>&1 &
  server=$!; started=1
  sleep 1
fi
cleanup() { [ "$started" = 1 ] && kill "$server" 2>/dev/null; }
trap cleanup EXIT

fail=0
for f in tests/*.test.cjs; do
  name=$(basename "$f" .test.cjs)
  printf '%-16s ' "$name"
  if out=$(node "$f" 2>&1); then
    echo "$out" | tail -1
  else
    echo "$out" | tail -1
    echo "$out" | grep -E '^(FAIL|HARNESS)' | sed 's/^/                 /'
    fail=1
  fi
done

[ "$fail" = 0 ] && echo "semua suite lulus" || echo "ADA SUITE YANG GAGAL"
exit "$fail"
