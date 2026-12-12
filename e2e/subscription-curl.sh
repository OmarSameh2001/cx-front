#!/usr/bin/env bash
# Subscriptions with plain curl: plans, setting and clearing an organisation's
# end date, and what an ended subscription does (read-only staff, closed
# public links), plus isolation between organisations.
#
# Makes its own fixture organisations A and B (e2e:isolation, tag subcurl),
# never expires Acme. A is expired and un-expired by platform@acme.com through
# the API; B stays active throughout. Prints one line per check; exit 1 on any
# finding.
#
#   cx-api must be running (python scripts.py dev) on $API (default :8000).
#   Usage: bash e2e/subscription-curl.sh        (KEEP=1 keeps the fixture)
set -u
API="${API:-http://localhost:8000}"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
JAR="$(mktemp -d)"
PASSWORD='Password123!'
TAG=subcurl
IP="10.213.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
findings=0; checks=0
PLAN_ID=""

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() { # $1 jar name, $2 email
  curl -s -o /dev/null -w "%{http_code}" -c "$JAR/$1" -H "X-Forwarded-For: $IP" -H 'Content-Type: application/json' \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login"
}
# $1 jar ("-" for none), $2 method, $3 path, [$4 json], [$5 language] -> prints "body\nstatus"
call() {
  local args=(-s -X "$2" -w $'\n%{http_code}' -H "X-Forwarded-For: $IP")
  [ "$1" = "-" ] || args+=(-b "$JAR/$1")
  [ $# -ge 5 ] && args+=(-H "Accept-Language: $5")
  if [ $# -ge 4 ] && [ -n "$4" ]; then
    printf '%s' "$4" > "$JAR/body.json"
    args+=(-H 'Content-Type: application/json' --data-binary "@$JAR/body.json")
  fi
  curl "${args[@]}" "$API$3"
}
status() { local out="$1"; echo "${out##*$'\n'}"; }
body() { local out="$1"; echo "${out%$'\n'*}"; }
ok() { checks=$((checks+1)); printf '  ok    %s\n' "$1"; }
bad() { checks=$((checks+1)); findings=$((findings+1)); printf '  FAIL  %s\n' "$1"; }
# $1 jar, $2 method, $3 path, $4 json or "", $5 expected status, $6 label
expect() {
  local out; out="$(call "$1" "$2" "$3" "$4")"; local code; code="$(status "$out")"
  if [ "$code" = "$5" ]; then ok "$5 $6"; else bad "$6: wanted $5, got $code :: $(body "$out" | head -c 200)"; fi
}
# the same, and the answer's error code must be $7
expect_code() {
  local out; out="$(call "$1" "$2" "$3" "$4")"; local code; code="$(status "$out")"
  local err; err="$(body "$out" | js "d.error||''" 2>/dev/null)"
  if [ "$code" = "$5" ] && [ "$err" = "$7" ]; then ok "$5 $7 $6"; else bad "$6: wanted $5 $7, got $code $err"; fi
}
# a write that must NOT be refused for the subscription (any other answer is fine)
not_expired() {
  local out; out="$(call "$1" "$2" "$3" "$4")"; local code; code="$(status "$out")"
  local err; err="$(body "$out" | js "d.error||''" 2>/dev/null)"
  if [ "$err" != "organisations.subscription_expired" ] && [ "$code" != 401 ]; then ok "$code $5 (not blocked)"; else bad "$5: blocked ($code $err)"; fi
}
# a field of an answer
field() { # $1 jar, $2 path, $3 js expression over d
  call "$1" GET "$2" | sed '$d' | js "$3"
}
put_end() { # $1 date or null, [$2 extra json fields] -> platform patches org A
  local extra=""; [ $# -ge 2 ] && extra=",$2"
  if [ "$1" = null ]; then expect P PATCH "/organisations/$A_ORG" "{\"subscription_end\":null$extra}" 200 "platform sets A's end to nothing"
  else expect P PATCH "/organisations/$A_ORG" "{\"subscription_end\":\"$1\"$extra}" 200 "platform sets A's end to $1"; fi
}

cleanup() {
  # leave A without an end, the plan deleted, the fixture removed
  if [ -n "${A_ORG:-}" ] && [ -f "$JAR/P" ]; then
    call P PATCH "/organisations/$A_ORG" '{"subscription_end":null,"subscription_plan_id":null}' >/dev/null
  fi
  [ -n "$PLAN_ID" ] && [ -f "$JAR/P" ] && call P DELETE "/subscription-plans/$PLAN_ID" >/dev/null
  [ "${KEEP:-}" = 1 ] || (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag "$TAG" >/dev/null 2>&1)
  rm -rf "$JAR"
}
trap cleanup EXIT

# the dates are UTC, like the API's
TODAY="$(node -e "console.log(new Date().toISOString().slice(0,10))")"
day() { node -e "const d=new Date();d.setUTCDate(d.getUTCDate()+($1));console.log(d.toISOString().slice(0,10))"; }
YESTERDAY="$(day -1)"; TOMORROW="$(day 1)"; NEXT_WEEK="$(day 7)"

echo "fixture"
FX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag "$TAG" | tail -1)"
A_ORG=$(echo "$FX" | js d.A.org_id); B_ORG=$(echo "$FX" | js d.B.org_id)
A_UNIT=$(echo "$FX" | js d.A.unit_id)
echo "  A org $A_ORG, B org $B_ORG"
[ "$(login A "$(echo "$FX" | js d.A.email)")" = 200 ] || { echo "login A failed"; exit 2; }
[ "$(login B "$(echo "$FX" | js d.B.email)")" = 200 ] || { echo "login B failed"; exit 2; }
[ "$(login P platform@acme.com)" = 200 ] || { echo "login platform failed"; exit 2; }

echo "setup: a public form in A and in B"
mkform() { # $1 jar -> "id token"
  local out; out="$(call "$1" POST /forms '{"name":"Sub curl form","type":"questionnaire","submitter_type":["employee","customer"],"fields":[{"question":"Q","type":"text","order":0}]}')"
  [ "$(status "$out")" = 201 ] || { echo "setup failed: form $(body "$out")" >&2; exit 2; }
  echo "$(body "$out" | js d.id) $(body "$out" | js d.public_token) $(body "$out" | js 'd.fields[0].id')"
}
read -r A_FORM A_TOKEN A_Q <<<"$(mkform A)"
read -r B_FORM B_TOKEN B_Q <<<"$(mkform B)"
call A POST "/forms/$A_FORM/publish" >/dev/null
call B POST "/forms/$B_FORM/publish" >/dev/null
[[ "$A_FORM" =~ ^[0-9]+$ && -n "$A_TOKEN" && "$A_TOKEN" != undefined ]] || { echo "setup failed: A form"; exit 2; }
submit() { # $1 token, $2 question id
  call - POST "/public/forms/$1/submit" "{\"customer\":{\"email\":\"sub-$RANDOM@example.com\",\"first_name\":\"Pub\",\"last_name\":\"Lic\"},\"answers\":{\"$2\":\"hello\"}}"
}

echo "plans: only platform admins, and a catalogue of their own"
expect A GET /subscription-plans "" 403 "an organisation admin can't list plans"
expect A POST /subscription-plans '{"name":"Mine"}' 403 "an organisation admin can't create a plan"
expect A GET /subscription-plans/1 "" 403 "an organisation admin can't read a plan"
expect - GET /subscription-plans "" 401 "signed out can't list plans"
out="$(call P POST /subscription-plans "{\"name\":\"Curl plan $RANDOM$RANDOM\",\"benefits\":\"Everything, for a year\"}")"
if [ "$(status "$out")" = 201 ]; then PLAN_ID="$(body "$out" | js d.id)"; ok "201 platform creates a plan ($PLAN_ID)"; else bad "create plan: $(status "$out") $(body "$out")"; exit 2; fi
expect P POST /subscription-plans "{\"name\":\"$(body "$out" | js d.name | tr a-z A-Z)\"}" 409 "a name already taken (any case) is refused"
expect P POST /subscription-plans '{"name":"   "}' 422 "a blank name is refused"
expect P GET /subscription-plans "" 200 "platform lists plans"
expect P PATCH "/subscription-plans/$PLAN_ID" '{"benefits":"Everything, for two years"}' 200 "platform edits a plan"
expect P GET /subscription-plans/99999999 "" 404 "a plan that doesn't exist is 404"
expect P PATCH /subscription-plans/99999999 '{"name":"x"}' 404 "...to edit"
expect P DELETE /subscription-plans/99999999 "" 404 "...to delete"

echo "an organisation: setting, showing and clearing the plan and the end"
expect P PATCH "/organisations/$A_ORG" '{"subscription_plan_id":99999999}' 404 "an unknown plan id is 404, not a server error"
expect P PATCH "/organisations/$A_ORG" "{\"subscription_plan_id\":$PLAN_ID,\"subscription_end\":\"$NEXT_WEEK\"}" 200 "platform sets plan and end"
[ "$(field A /organisations/$A_ORG d.subscription_plan.name | head -c 9)" = "Curl plan" ] && ok "the organisation shows its plan's name" || bad "plan name not shown"
[ "$(field A /organisations/$A_ORG d.subscription_end)" = "$NEXT_WEEK" ] && ok "the end date reads back as saved ($NEXT_WEEK)" || bad "end date changed in the round trip"
[ "$(field A /organisations/$A_ORG d.subscription.days_left)" = 7 ] && ok "days_left is 7" || bad "days_left wrong"
[ "$(field A /organisations/$A_ORG d.subscription.expired)" = false ] && ok "not expired" || bad "expired too early"
[ "$(field A /auth/session d.user.subscription.days_left)" = 7 ] && ok "the session carries the subscription status" || bad "session lacks the status"
expect P DELETE "/subscription-plans/$PLAN_ID" "" 409 "a plan in use can't be deleted"
expect A PATCH "/organisations/$A_ORG" "{\"subscription_end\":\"$YESTERDAY\"}" 403 "an organisation admin can't change its own end date"
expect A PATCH "/organisations/$A_ORG" '{"subscription_end":null}' 403 "...nor clear it"
expect A PATCH "/organisations/$A_ORG" '{"subscription_plan_id":null}' 403 "...nor its plan"
expect A PATCH "/organisations/$A_ORG" "{\"name\":\"E2E Isolation Org A $TAG\",\"subscription_end\":\"$NEXT_WEEK\"}" 200 "a form echoing the stored end date still saves"
expect B PATCH "/organisations/$A_ORG" '{"name":"hacked"}' 404 "B can't edit A's organisation"
expect B GET "/organisations/$A_ORG" "" 404 "B can't read A's organisation (or its plan)"
[ "$(field B /organisations/$B_ORG d.subscription_plan)" = null ] && ok "B's organisation shows no plan" || bad "B shows a plan"
put_end null
[ "$(field A /organisations/$A_ORG d.subscription_end)" = null ] && ok "the end can be cleared" || bad "end not cleared"
[ "$(field A /organisations/$A_ORG d.subscription.days_left)" = null ] && ok "no end: no days_left" || bad "days_left without an end"

echo "the end date is inclusive (UTC)"
put_end "$TODAY"
not_expired A PATCH "/forms/$A_FORM" '{"description":"on the last day"}' "writes still work on the last day"
[ "$(field A /organisations/$A_ORG d.subscription.expired)" = false ] && ok "not expired on its last day" || bad "expired on its last day"
put_end "$TOMORROW"

echo "audit: the platform's change is on record"
out="$(call A GET "/audit/events?entity_type=organisation&entity_id=$A_ORG&limit=20")"
if [ "$(status "$out")" = 200 ] && [ "$(body "$out" | js "JSON.stringify(d).includes('subscription_end')")" = true ]; then ok "subscription_end changes are in the organisation's audit history"; else bad "no audit entry for subscription_end ($(status "$out"))"; fi

echo "A expires (a day ago); the admin is signed in with a token from before"
put_end "$YESTERDAY"
[ "$(field A /organisations/$A_ORG d.subscription.expired)" = true ] && ok "reads as expired" || bad "not expired"
[ "$(field A /organisations/$A_ORG d.subscription.days_left)" = -1 ] && ok "days_left is -1" || bad "days_left wrong"
[ "$(field A /auth/session d.user.subscription.expired)" = true ] && ok "the session says expired" || bad "session doesn't say expired"
echo "  reads and exports stay open"
expect A GET /forms "" 200 "list forms"
expect A GET "/forms/$A_FORM" "" 200 "read a form"
expect A GET /employees "" 200 "list employees"
expect A GET /auth/session "" 200 "session"
expect A POST /results/summary "{\"form_id\":$A_FORM}" 200 "results summary"
not_expired A POST /results/export "{\"form_id\":$A_FORM,\"format\":\"csv\"}" "results export"
not_expired A POST /results/query "{\"form_id\":$A_FORM}" "results query"
not_expired A POST "/forms/$A_FORM/dry-run" '{"answers":{}}' "form dry run"
not_expired A PUT /auth/me/preferences '{"locale":"en"}' "own language preference"
not_expired A POST /notifications/read-all "" "marking notifications read"
echo "  every write is refused"
expect_code A PATCH "/forms/$A_FORM" '{"description":"x"}' 403 "edit a form" organisations.subscription_expired
expect_code A POST /forms '{"name":"n","type":"questionnaire","submitter_type":["employee"],"fields":[]}' 403 "create a form" organisations.subscription_expired
expect_code A DELETE "/forms/$A_FORM" "" 403 "delete a form" organisations.subscription_expired
expect_code A POST "/forms/$A_FORM/publish" "" 403 "publish a form" organisations.subscription_expired
expect_code A POST /units "{\"name\":\"u\",\"organisation_id\":$A_ORG,\"parent_unit_id\":$A_UNIT}" 403 "create a unit" organisations.subscription_expired
expect_code A POST /employees '{"first_name":"a","last_name":"b","username":"subcurlx","email":"subcurlx@example.com","password":"secret123"}' 403 "create an employee" organisations.subscription_expired
expect_code A POST /submissions/start "{\"form_id\":$A_FORM}" 403 "start a submission" organisations.subscription_expired
expect_code A POST /customers '{"first_name":"a","last_name":"b","email":"subcurlc@example.com"}' 403 "create a customer" organisations.subscription_expired
expect_code A POST /files/uploads '{"purpose":"form_media","name":"a.png","content_type":"image/png","size":10}' 403 "start an upload" organisations.subscription_expired
expect_code A PATCH "/organisations/$A_ORG" '{"name":"renamed"}' 403 "edit the organisation" organisations.subscription_expired
expect_code A PUT /retention/settings '{"retention_days":90,"retention_action":"anonymise"}' 403 "change retention" organisations.subscription_expired
out="$(call A PATCH "/forms/$A_FORM" '{"description":"x"}' "ar")"
if body "$out" | grep -q "اشتراك"; then ok "the refusal is in Arabic when asked"; else bad "no Arabic message: $(body "$out")"; fi
out="$(call A PATCH "/forms/$A_FORM" '{"description":"x"}')"
if body "$out" | grep -q "$YESTERDAY"; then ok "the message names the end date"; else bad "date missing from: $(body "$out")"; fi
echo "  the platform admin and other organisations are not blocked"
expect P PATCH "/organisations/$A_ORG" '{"industry":"curl"}' 200 "platform admin edits the expired organisation"
expect B PATCH "/forms/$B_FORM" '{"description":"B still writes"}' 200 "B (active) can still write"
echo "  public links, customer links and kiosks stop taking responses"
out="$(call - GET "/public/forms/$A_TOKEN")"; code="$(status "$out")"
if [ "$code" = 409 ] && [ "$(body "$out" | js d.error)" = public_forms.closed ]; then ok "409 public_forms.closed: A's public form reads as closed"; else bad "A's public form: $code $(body "$out" | head -c 150)"; fi
body "$out" | grep -qi "subscri\|billing\|expired" && bad "the closed message mentions billing: $(body "$out")" || ok "the closed message doesn't mention billing"
out="$(submit "$A_TOKEN" "$A_Q")"; code="$(status "$out")"
[ "$code" = 409 ] && ok "409 A's public form takes no responses" || bad "A's public submit: $code $(body "$out" | head -c 150)"
expect - POST "/public/forms/$A_TOKEN/drafts" "{\"answers\":{\"$A_Q\":\"x\"}}" 409 "...and no drafts"
expect - GET "/public/forms/$B_TOKEN" "" 200 "B's public form is open"
out="$(submit "$B_TOKEN" "$B_Q")"; code="$(status "$out")"
[ "$code" = 201 ] || [ "$code" = 200 ] && ok "$code B's public form takes responses" || bad "B's public submit: $code $(body "$out" | head -c 150)"

echo "renewing: the platform extends A"
put_end "$NEXT_WEEK"
[ "$(field A /organisations/$A_ORG d.subscription.expired)" = false ] && ok "no longer expired" || bad "still expired"
not_expired A PATCH "/forms/$A_FORM" '{"description":"back to writing"}' "staff write again with the same token"
expect A PATCH "/forms/$A_FORM" '{"description":"back"}' 200 "the write succeeds"
expect - GET "/public/forms/$A_TOKEN" "" 200 "the public form is open again"
out="$(submit "$A_TOKEN" "$A_Q")"; code="$(status "$out")"
[ "$code" = 201 ] || [ "$code" = 200 ] && ok "$code A's public form takes responses again" || bad "A's public submit: $code $(body "$out" | head -c 150)"
put_end null "\"subscription_plan_id\":null"
expect P DELETE "/subscription-plans/$PLAN_ID" "" 204 "an unused plan can be deleted"
PLAN_ID=""

echo
echo "$checks checks, $findings findings"
[ "$findings" = 0 ]
