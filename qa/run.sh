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
step crawl crawl.py
step interactions inter.py
step dead-buttons dead.py
step views views.py
step views-interactive views_interact.py
step account-menu account_menu.py
step list-headers list_headers.py
step repeat-and-undo repeat_and_undo.py
step zoom zoom.py
step formpages formpages.py
step palette palette.py
step csv-import csv_import.py
step prospects-views prospects_views.py
step stepper stepper.py
step mobile-new mobile_new.py
step report-builder report_builder.py
step paging paging.py
step list-views listviews.py
step list-tools listtools.py
step recent recent.py
step rates rates.py
step preview preview.py
step layout layout.py
step profile profile.py
step pick-client pickclient.py
step timeline timeline.py
step reports-print reports_print.py
step company-logo company_logo.py
step assistant assistant.py
step projects-pm projects_pm.py
step month-end monthend.py
step discounts discounts.py
step smtp-custom smtp_custom.py
step accountant-export acct_export.py
step prepaid-hours blocks.py
step statement statement.py
step contact-methods contact_methods.py
step contacts-sort contacts_sort.py
step money-screens money_ui.py
step edit-in-place inline_edit.py
step contacts-everything contacts_all.py
step invoice-reports invoice_reports.py
step list-filters listfilter.py
step passkeys passkeys.py
step domain-health domains.py
step time-to-log timecapture.py
step nav-pins navpins.py
step contrast contrast.py
step dashboard-today dashboard_today.py
step idle-and-slow-clicks idle_and_slow_clicks.py
step client-page client_page.py
step invoice-document invoice_document.py
step dashboard-actions dashboard_actions.py
step idle-signout idle_signout.py
step week week.py
step side-preview side_preview.py
step menu-listeners menu_listeners.py
step full-sweep sweep.py
step script-injection xss.py
step prospects-list prospects_list.py
step leads-list leads_list.py
step view-only-lists view_only_lists.py
step start-fresh start_fresh.py
step contacts-list contacts_list.py
step contact-layout contact_layout.py
step quotes-list quotes_list.py
step work-lists work_lists.py
step duplicate-line duplicate_line.py
step line-tools line_tools.py
step invoice-list invoice_list.py
step autosave autosave.py
step first-month first_month.py
step invoice-layout invoice_layout.py
step text-formatting text_formatting.py
step help help.py
# the server's own log: a program error (a crash in a route, a bad query) fails the run even if every screen looked fine
cp "$DIR/server.log" "${QA_SERVER_LOG:-/tmp/qa-server.log}" 2>/dev/null
if grep -nE "TypeError|ReferenceError|SyntaxError|RangeError|SqliteError|Unhandled|uncaught" "$DIR/server.log" | grep -q .; then
  echo "FAILED: program errors in the server log"; grep -nE -B2 -A6 "TypeError|ReferenceError|SyntaxError|RangeError|SqliteError|Unhandled|uncaught" "$DIR/server.log" | head -60; FAIL=1
fi
[ $FAIL -eq 0 ] && echo "QA passed${SHARD:+ (group $SHARD of 4)}" || echo "QA FAILED"
exit $FAIL
