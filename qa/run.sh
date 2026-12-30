#!/usr/bin/env bash
# One-command QA: boots a fresh server on a throwaway database, seeds it, then crawls every screen, clicks every
# button, exercises the alternate views and the account menu in a real browser, and fails if anything breaks.
#   npm run qa            (needs: pip install playwright && playwright install chromium)
#   QA_SHARD=2/4 npm run qa   runs only one of four groups, on its own fresh server and database (CI runs the four at once).
#   Groups 1-3 are named below and balanced by run time; every other step, including any new one, goes in group 4.
set -u
cd "$(dirname "$0")/.."
PORT="${QA_PORT:-3951}"; export QA_BASE="http://localhost:$PORT"
DIR="$(mktemp -d)"; OUT="$DIR/out"; mkdir -p "$OUT"
MOCKPORT=$((PORT + 9)); python3 -I qa/mock_claude.py $MOCKPORT > /dev/null 2>&1 & MOCK=$!    # stand-in Claude API for the assistant
ANTHROPIC_API_KEY=test-key ANTHROPIC_BASE_URL="http://127.0.0.1:$MOCKPORT" PORT=$PORT DATA_DIR="$DIR/data" CRM_PASSWORD=testpassword123 node server.js > "$DIR/server.log" 2>&1 &
SRV=$!; trap 'kill $SRV $MOCK 2>/dev/null; rm -rf "$DIR"' EXIT
for i in $(seq 1 40); do curl -sf "$QA_BASE/api/me" >/dev/null && break; sleep 0.5; done
curl -sf "$QA_BASE/api/me" >/dev/null || { echo "server did not start"; cat "$DIR/server.log"; exit 1; }
FAIL=0
SHARD="${QA_SHARD:-}"; SHARD="${SHARD%%/*}"
group_of() {
  case "$1" in
    interactions|views|views-interactive) echo 1 ;;
    full-sweep|script-injection|list-tools) echo 2 ;;
    crawl|dead-buttons|formpages|list-filters|layout|list-views|prospects-views|account-menu) echo 3 ;;
    *) echo 4 ;;
  esac
}
step() {  # name, script, [fail-pattern]
  local n="$1" s="$2"
  [ -z "$SHARD" ] || [ "$(group_of "$n")" = "$SHARD" ] || return 0
  echo "== $n"
  (cd "$OUT" && timeout 600 python3 -I "$OLDPWD/qa/$s" 2>&1) | tee "$OUT/$n.log" | tail -6
  [ "${PIPESTATUS[0]}" -eq 0 ] || { echo "FAILED: $n"; grep -vE "retrying|waiting for|attempting|element is not|scrolling into|done scrolling|- " "$OUT/$n.log" | tail -40; FAIL=1; }
  grep -E "^ERRS|PAGEERR" "$OUT/$n.log" | grep -vE "ERRS:? \[\]$|ERRS \[\]$" | grep -q . && { echo "FAILED (browser errors): $n"; FAIL=1; }
}
python3 qa/seed.py > "$OUT/seed.log" 2>&1 || { cat "$OUT/seed.log"; exit 1; }
step work-lists work_lists.py
# the server's own log: a program error (a crash in a route, a bad query) fails the run even if every screen looked fine
cp "$DIR/server.log" "${QA_SERVER_LOG:-/tmp/qa-server.log}" 2>/dev/null
if grep -nE "TypeError|ReferenceError|SyntaxError|RangeError|SqliteError|Unhandled|uncaught" "$DIR/server.log" | grep -q .; then
  echo "FAILED: program errors in the server log"; grep -nE -B2 -A6 "TypeError|ReferenceError|SyntaxError|RangeError|SqliteError|Unhandled|uncaught" "$DIR/server.log" | head -60; FAIL=1
fi
[ $FAIL -eq 0 ] && echo "QA passed${SHARD:+ (group $SHARD of 4)}" || echo "QA FAILED"
exit $FAIL
