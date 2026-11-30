#!/usr/bin/env bash
# E2.5 end to end with plain curl, against the real database: branches and
# unit heads, managers and reporting lines, the employee and branch a
# response is about (from a signed link, or picked by a signed-in
# respondent), results counted under that branch, the customers screen,
# forms assigned to customers with personal links, Excel imports with their
# per-row errors, and another organisation seeing none of it.
#
#   cx-api must be running (python scripts.py dev) on $API (default :8000),
#   on the seeded database with migration a2b3c4d5e6f7 applied. Writes: one
#   branch unit (deactivated at the end), 5 employees (deleted at the end,
#   but the one with a response can only be deactivated), 2 forms (archived
#   at the end), 3 public submissions, 1 by agent@acme.com and 1 by that
#   employee, up to 4 customers (those without responses are deleted at the
#   end), and an organisation with a unit and a sub-unit (all
#   deleted by the checks, or at the end). KEEP=1 keeps everything.
#   The other organisation's checks need the isolation fixture
#   (python scripts.py e2e:isolation in cx-api).
#   Usage: bash e2e/customers-branches-curl.sh
set -u
API="${API:-http://localhost:8000}"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
fails=0; checks=0

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() {
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
call() {
  local jar="$1" method="$2" path="$3"; shift 3
  local args=(-s -X "$method" -w $'\n%{http_code}' "$API$path")
  [ "$jar" != - ] && args+=(-b "$TMP/$jar")
  [ $# -ge 1 ] && args+=(-H 'Content-Type: application/json' -d "$1")
  local out; out="$(curl "${args[@]}")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
upload() { # upload JAR KIND FILE COMMIT [PASSWORD]
  # Git Bash would rewrite a /tmp path inside "file=@...;type=...": give curl a Windows one
  local file="$3"; command -v cygpath >/dev/null && file="$(cygpath -m "$file")"
  local args=(-s -X POST -w $'\n%{http_code}' -b "$TMP/$1" "$API/$2/import"
    -F "file=@$file;type=application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" --form-string "commit=$4")
  [ $# -ge 5 ] && args+=(--form-string "password=$5")
  local out; out="$(curl "${args[@]}")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
expect() {
  checks=$((checks+1))
  if [ "$CODE" = "$1" ]; then printf '  ok    %s %s\n' "$CODE" "$2"
  else fails=$((fails+1)); printf '  FAIL  %s (wanted %s) %s :: %s\n' "$CODE" "$1" "$2" "$(echo "$BODY" | head -c 300)"; fi
}
truthy() {
  checks=$((checks+1))
  if [ "$(echo "$BODY" | js "!!($1)")" = true ]; then printf '  ok    %s\n' "$2"
  else fails=$((fails+1)); printf '  FAIL  %s :: %s\n' "$2" "$(echo "$BODY" | head -c 400)"; fi
}
error_is() {
  checks=$((checks+1))
  local got; got="$(echo "$BODY" | js 'd.error')"
  if [ "$got" = "$1" ]; then printf '  ok    %s %s\n' "$got" "$2"
  else fails=$((fails+1)); printf '  FAIL  %s (wanted %s) %s :: %s\n' "$got" "$1" "$2" "$(echo "$BODY" | head -c 300)"; fi
}
missing() { # another organisation's record: 403 or 404, never data
  checks=$((checks+1))
  if [ "$CODE" = 404 ] || [ "$CODE" = 403 ]; then printf '  ok    %s %s\n' "$CODE" "$1"
  else fails=$((fails+1)); printf '  LEAK  %s %s :: %s\n' "$CODE" "$1" "$(echo "$BODY" | head -c 300)"; fi
}
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }
sheet() { # sheet FILE HEADER_CSV ROW_CSV... (cells split on |)
  local out="$1"; shift
  command -v cygpath >/dev/null && out="$(cygpath -w "$out")"
  "$PY" -I -c '
import sys
from openpyxl import Workbook
wb = Workbook(); ws = wb.active; ws.title = "data"
for line in sys.argv[2:]:
    ws.append([c if c != "" else None for c in line.split("|")])
wb.save(sys.argv[1])' "$out" "$@"
}

S=$(date +%s)
FORMS=(); EMPLOYEES=(); CUSTOMERS=(); BRANCH=""; RESPONDENT=""; NEW_ORG=""; NEW_SUB=""; NEW_UNIT=""
cleanup() {
  if [ "${KEEP:-}" != 1 ]; then
    for f in "${FORMS[@]}"; do
      call admin POST "/forms/$f/deactivate"; call admin DELETE "/forms/$f/public-token"
      call admin PATCH "/forms/$f" '{"is_archived":true}'
    done
    for e in "${EMPLOYEES[@]}"; do call admin DELETE "/employees/$e"; done
    # customers with responses stay: their responses are part of the results
    for c in "${CUSTOMERS[@]}"; do call admin DELETE "/customers/$c"; done
    # responses are about it, so it can't be deleted: it's deactivated
    [ -n "$BRANCH" ] && call admin PATCH "/units/$BRANCH" '{"is_active":false}'
    # they have a response, so they can't be deleted: they're deactivated
    [ -n "$RESPONDENT" ] && call admin PATCH "/employees/$RESPONDENT" '{"is_active":false}'
    [ -n "$NEW_SUB" ] && call platform DELETE "/units/$NEW_SUB?organisation_id=$NEW_ORG"
    [ -n "$NEW_UNIT" ] && call platform DELETE "/units/$NEW_UNIT?organisation_id=$NEW_ORG"
    [ -n "$NEW_ORG" ] && call platform DELETE "/organisations/$NEW_ORG"
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "sign in"
login admin admin@acme.com; need 200 "login admin"
ADMIN_ID=$(echo "$BODY" | js d.user.id); ADMIN_UNIT=$(echo "$BODY" | js d.user.unit_id); ORG=$(echo "$BODY" | js d.user.organisation_id)
login agent agent@acme.com; need 200 "login agent"
AGENT_ID=$(echo "$BODY" | js d.user.id)
login other isolation-b@example.com; OTHER_OK=$CODE
if [ "$OTHER_OK" = 200 ]; then OTHER_ID=$(echo "$BODY" | js d.user.id)
else echo "  (isolation-b@example.com can't sign in: run the isolation fixture to check another organisation)"; fi
[ "$ADMIN_UNIT" != null ] || { echo "admin@acme.com has no unit"; exit 2; }

echo "branches and unit heads (T2.5.2)"
call admin POST /units "{\"name\":\"E2E branch $S\",\"organisation_id\":$ORG,\"type\":\"shop\"}"
expect 422 "an unknown unit type"
if [ "$OTHER_OK" = 200 ]; then
  call admin POST /units "{\"name\":\"E2E branch $S\",\"organisation_id\":$ORG,\"type\":\"branch\",\"head_employee_id\":$OTHER_ID}"
  expect 404 "a head from another organisation"; error_is units.head_not_found "  named"
fi
call admin POST /units "{\"name\":\"E2E branch $S\",\"organisation_id\":$ORG,\"type\":\"branch\",\"parent_unit_id\":$ADMIN_UNIT,\"head_employee_id\":$AGENT_ID,\"external_id\":\"E2E-B-$S\"}"
need 201 "create a branch"
BRANCH=$(echo "$BODY" | js d.id)
truthy "d.type==='branch' && d.head_employee_id===$AGENT_ID && d.head_name" "a branch with its head"
call admin GET "/units?type=branch&limit=500"; expect 200 "list branches"
truthy "d.items.some(u=>u.id===$BRANCH) && d.items.every(u=>u.type==='branch')" "only branches, this one among them"
call admin GET "/lookups/units?type=branch&search=E2E%20branch%20$S"; expect 200 "branch lookup"
truthy "d.length===1 && d[0].type==='branch'" "the lookup says what type it is"

echo "managers and reporting lines (T2.5.3)"
mk_employee() { # mk_employee NAME -> id
  call admin POST /employees "{\"first_name\":\"E2E\",\"last_name\":\"$1 $S\",\"username\":\"e2e-$1-$S\",\"email\":\"e2e-$1-$S@acme.com\",\"password\":\"$PASSWORD\",\"unit_id\":$ADMIN_UNIT}"
  need 201 "create employee $1"; echo "$BODY" | js d.id
}
BOSS=$(mk_employee boss); EMPLOYEES+=("$BOSS")
SARA=$(mk_employee sara); EMPLOYEES+=("$SARA")
call admin PATCH "/employees/$SARA" "{\"manager_id\":$BOSS}"; expect 200 "Sara reports to the boss"
call admin PATCH "/employees/$BOSS" "{\"manager_id\":$SARA}"; expect 400 "the boss can't report to Sara"; error_is employees.manager_loop "  a loop"
call admin PATCH "/employees/$SARA" "{\"manager_id\":$SARA}"; expect 400 "nobody manages themselves"
call admin GET "/employees/$SARA/chain"; expect 200 "Sara's management chain"
truthy "d.length>=1 && d[0].id===$BOSS" "nearest manager first"
call admin GET "/employees/$BOSS/reports"; expect 200 "the boss's direct reports"
truthy "d.some(e=>e.id===$SARA)" "Sara among them"
call admin GET "/employees?limit=200"; truthy "d.items.find(e=>e.id===$SARA)?.manager_name==='E2E boss $S'" "the list shows the manager"
call admin GET "/lookups/employees?scope=organisation&search=$S"; expect 200 "pick a manager across the organisation"
truthy "d.some(e=>e.id===$BOSS)" "  finds the boss"
call agent GET "/lookups/employees?scope=organisation"; expect 403 "an agent can't list the whole organisation"

echo "subjects: what a response is about (T2.5.1)"
SUBJECT='{"employee":"optional","unit":"optional"}'
call admin POST /forms "{\"name\":\"E2E subjects $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\",\"employee\"],\"settings\":{\"subject\":$SUBJECT},\"fields\":[{\"question\":\"How was it?\",\"type\":\"rating\",\"is_required\":true}]}"
need 201 "create a questionnaire about someone"
FORM=$(echo "$BODY" | js d.id); TOKEN=$(echo "$BODY" | js d.public_token); FORMS+=("$FORM")
Q=$(echo "$BODY" | js d.fields[0].id)
call admin POST "/forms/$FORM/prefill-links" "{\"subject_employee_id\":$SARA}"; expect 201 "a link about Sara"
LINK=$(echo "$BODY" | js d.token)
if [ "$OTHER_OK" = 200 ]; then
  call admin POST "/forms/$FORM/prefill-links" "{\"subject_employee_id\":$OTHER_ID}"
  expect 404 "a link about another organisation's employee"
fi
call - GET "/public/forms/$TOKEN?prefill=$LINK"; expect 200 "the public form through the link"
truthy "d.subject.employee_name==='E2E sara $S' && d.subject_missing===false" "it says who it's about"
call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"e2e-c1-$S@example.com\",\"first_name\":\"Cust\",\"last_name\":\"One\"},\"answers\":{\"$Q\":4},\"prefill\":\"$LINK\"}"
expect 201 "a customer rates Sara"
PUB=$(echo "$BODY" | js d.submission_id)
call admin GET "/submissions/$PUB"; expect 200 "the response"
truthy "d.subject_employee_id===$SARA && d.subject_unit_id===$ADMIN_UNIT && d.subject_source==='link'" "about Sara, at her unit, from the link"
call admin POST /results/query "{\"form_id\":$FORM,\"group_by\":[\"unit_id\",\"subject_employee_id\"],\"measures\":[\"submissions\"]}"
expect 200 "results by unit and employee"
truthy "d.rows.some(r=>r.unit_id===$ADMIN_UNIT && r.subject_employee_id===$SARA && r.submissions>=1)" "counted under Sara's unit"

call agent POST /submissions/start "{\"form_id\":$FORM,\"subject_employee_id\":$SARA}"
expect 201 "an employee starts a response about Sara"
MINE=$(echo "$BODY" | js d.id)
truthy "d.subject_source==='picked' && d.subject_employee_name==='E2E sara $S'" "the pick is kept"
call agent GET "/submissions/$MINE/subject-options?kind=unit&search=E2E%20branch%20$S"; expect 200 "units to pick"
truthy "d.some(u=>u.id===$BRANCH)" "  the branch is one"
call agent PATCH "/submissions/$MINE/draft" "{\"answers\":{\"$Q\":5},\"subject\":{\"employee_id\":$SARA,\"unit_id\":$BRANCH}}"
expect 200 "they change the branch while drafting"
call agent POST "/submissions/$MINE/submit" '{}'; expect 200 "and submit"
call admin POST /results/query "{\"form_id\":$FORM,\"filters\":{\"unit_ids\":[$BRANCH]},\"group_by\":[\"unit_id\"],\"measures\":[\"submissions\"]}"
truthy "d.rows.length===1 && d.rows[0].submissions===1" "counted under the branch, not the agent's unit"

call admin POST /forms "{\"name\":\"E2E branch needed $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"settings\":{\"subject\":{\"employee\":\"off\",\"unit\":\"required\"}},\"fields\":[{\"question\":\"OK?\",\"type\":\"boolean\"}]}"
need 201 "a form that needs a branch"
NEEDS=$(echo "$BODY" | js d.id); NEEDS_TOKEN=$(echo "$BODY" | js d.public_token); FORMS+=("$NEEDS")
call - GET "/public/forms/$NEEDS_TOKEN"; truthy "d.subject_missing===true" "the bare link says a branch is missing"
call - POST "/public/forms/$NEEDS_TOKEN/submit" "{\"customer\":{\"email\":\"e2e-c2-$S@example.com\",\"first_name\":\"Cust\",\"last_name\":\"Two\"},\"answers\":{}}"
expect 422 "no response without one"; error_is public_forms.subject_required "  named"

echo "customers (T2.5.4)"
call admin GET "/customers?search=e2e-c1-$S"; expect 200 "search customers"
truthy "d.total===1 && d.items[0].responses===1" "the customer who answered, with one response"
C1=$(echo "$BODY" | js d.items[0].id)
call admin GET "/customers/$C1/responses"; expect 200 "their responses"
truthy "d.items.length===1 && d.items[0].id===$PUB && d.items[0].form_name==='E2E subjects $S' && d.items[0].subject_employee_name" "with the form and who it was about"
call admin POST /customers "{\"first_name\":\"New\",\"last_name\":\"Customer\",\"email\":\"e2e-c3-$S@example.com\",\"phone\":\"+20100$S\"}"
expect 201 "add a customer"
C3=$(echo "$BODY" | js d.id); CUSTOMERS+=("$C3")
call admin POST /customers "{\"first_name\":\"Dup\",\"last_name\":\"Customer\",\"email\":\"E2E-C3-$S@example.com\"}"
expect 409 "the same email again (any case)"
call admin PATCH "/customers/$C3" '{"last_name":"Renamed"}'; expect 200 "edit a customer"
call admin DELETE "/customers/$C1"; expect 409 "a customer with responses stays"; error_is customers.in_use "  named"

echo "assigning forms to customers (T2.5.7)"
call admin POST "/forms/$FORM/customer-assignments" "{\"customer_ids\":[$C3],\"due_at\":\"2030-01-01T00:00:00Z\"}"
expect 201 "assign the form"
INVITE=$(echo "$BODY" | js d.items[0].invite_token); ASSIGNMENT=$(echo "$BODY" | js d.items[0].id)
truthy "d.created===1 && d.items[0].status==='pending'" "waiting for an answer"
call admin POST "/forms/$FORM/customer-assignments" "{\"customer_ids\":[$C3]}"
truthy "d.created===0 && d.already_assigned===1" "assigning again keeps the one assignment"
call - GET "/public/forms/$TOKEN?invite=$INVITE"; expect 200 "the personal link"
truthy "d.invite.first_name==='New' && d.invite.answered===false" "it greets the customer"
call - POST "/public/forms/$TOKEN/submit" "{\"answers\":{\"$Q\":3},\"invite\":\"$INVITE\"}"
expect 201 "they answer without typing their details"
INV_SUB=$(echo "$BODY" | js d.submission_id)
call admin GET "/submissions/$INV_SUB"; truthy "d.customer_id===$C3" "the response is theirs"
call admin GET "/customers/$C3/form-assignments"; expect 200 "their assignments"
truthy "d.items[0].status==='answered' && d.items[0].submission_id===$INV_SUB" "answered, with the response"
CUSTOMERS=()  # C3 has a response now
call admin DELETE "/forms/$FORM/customer-assignments/$ASSIGNMENT"; expect 204 "remove the assignment"
call - POST "/public/forms/$TOKEN/submit" "{\"answers\":{\"$Q\":3},\"invite\":\"$INVITE\"}"
expect 422 "the link ends with it"; error_is public_forms.invite_invalid "  named"
call admin PATCH "/forms/$NEEDS" '{"settings":{"anonymous":true}}'; expect 200 "make the other form anonymous"
call admin POST "/forms/$NEEDS/customer-assignments" "{\"customer_ids\":[$C1]}"
expect 409 "an anonymous form can't be assigned"; error_is customer_assignments.anonymous_form "  named"

echo "Excel imports (T2.5.5, T2.5.6)"
call admin GET /customers/import/template; expect 200 "the customers template"
sheet "$TMP/customers.xlsx" "email|first_name|last_name|phone" \
  "e2e-c3-$S@example.com|New|Customer|+20111$S" "e2e-c4-$S@example.com|Fourth|Customer|" "not-an-email|Bad|Row|"
upload admin customers "$TMP/customers.xlsx" false; expect 200 "preview a file with a bad row"
truthy "d.committed===false && d.errors.length===1 && d.errors[0].row===4 && d.errors[0].column==='email'" "the bad row is named"
call admin GET "/customers?search=e2e-c4-$S"; truthy "d.total===0" "nothing was saved"
sheet "$TMP/customers.xlsx" "email|first_name|last_name|phone" \
  "E2E-C3-$S@example.com|New|Customer|+20111$S" "e2e-c4-$S@example.com|Fourth|Customer|"
upload admin customers "$TMP/customers.xlsx" true; expect 200 "import a clean file"
truthy "d.committed && d.created===1 && d.updated===1" "one added, one updated by email"
call admin GET "/customers?search=e2e-c4-$S"; C4=$(echo "$BODY" | js "d.items[0]?.id"); [ "$C4" != undefined ] && CUSTOMERS+=("$C4")
call admin GET "/customers/$C3"; truthy "d.phone==='+20111$S'" "the existing customer got the new phone"

sheet "$TMP/units.xlsx" "external_id|name|type|parent" \
  "E2E-B-$S|E2E branch $S|branch|E2E-B-$S" "E2E-X-$S|E2E unit $S|shop|"
upload admin units "$TMP/units.xlsx" false; expect 200 "preview units with problems"
truthy "d.errors.some(e=>e.row===2 && e.code==='imports.own_parent') && d.errors.some(e=>e.row===3 && e.code==='imports.type_unknown')" "a unit under itself and an unknown type"

sheet "$TMP/employees.xlsx" "email|first_name|last_name|unit|manager_email" \
  "e2e-new-$S@acme.com|New|Hire $S|E2E branch $S|e2e-sara-$S@acme.com" \
  "e2e-boss-$S@acme.com|E2E|boss $S||e2e-new-$S@acme.com" \
  "agent@acme.com|Agent|X|Nowhere $S|"
upload admin employees "$TMP/employees.xlsx" false; expect 200 "preview employees with problems"
# the branch isn't in admin's units yet (they signed in before it existed),
# the boss would end up under Sara who is under him, and the unit is unknown
truthy "d.errors.some(e=>e.row===4 && e.code==='imports.unit_not_found') && d.errors.some(e=>e.code==='imports.manager_loop' || e.code==='imports.unit_not_assigned')" "each problem with its row"
sheet "$TMP/employees.xlsx" "email|first_name|last_name|unit|manager_email" \
  "e2e-new-$S@acme.com|New|Hire $S||e2e-sara-$S@acme.com"
upload admin employees "$TMP/employees.xlsx" false; truthy "d.errors.some(e=>e.code==='imports.required' && e.column==='unit')" "a new employee needs a unit"
call admin GET "/units/$ADMIN_UNIT"; UNIT_REF=$(echo "$BODY" | js "d.external_id || d.name")
sheet "$TMP/employees.xlsx" "email|first_name|last_name|unit|manager_email" \
  "e2e-new-$S@acme.com|New|Hire $S|$UNIT_REF|e2e-sara-$S@acme.com"
upload admin employees "$TMP/employees.xlsx" true "Welcome123"; expect 200 "import a new employee"
truthy "d.committed && d.created===1" "added"
call admin GET "/lookups/employees?scope=organisation&search=Hire%20$S"; NEW=$(echo "$BODY" | js "d[0]?.id")
[ "$NEW" != undefined ] && EMPLOYEES=("$NEW" "${EMPLOYEES[@]}")
call admin GET "/employees/$NEW/chain"; truthy "d[0]?.id===$SARA" "reporting to Sara, as the sheet said"
login newhire "e2e-new-$S@acme.com"; CODE_NEW=$CODE
PASSWORD='Welcome123'; login newhire "e2e-new-$S@acme.com"; expect 200 "they sign in with the password from the dialog"; PASSWORD='Password123!'
[ "$CODE_NEW" = 401 ] || echo "  (note: the default test password also worked)"
call agent GET /employees/import/template; expect 403 "an agent can't import employees"

echo "deleting an employee never detaches their responses"
TEMP=$(mk_employee temp); EMPLOYEES+=("$TEMP")
call admin DELETE "/employees/$TEMP"; expect 204 "an employee nothing points at is deleted"
call admin GET "/employees/$TEMP"; expect 404 "  and gone"
RESPONDENT=$(mk_employee respondent)
call admin GET "/employees/$AGENT_ID"; AGENT_ROLE=$(echo "$BODY" | js d.role_id)
call admin PATCH "/employees/$RESPONDENT" "{\"role_id\":$AGENT_ROLE}"; expect 200 "the agent role"
login respondent "e2e-respondent-$S@acme.com"; expect 200 "they sign in"
call respondent POST /submissions/start "{\"form_id\":$FORM}"; expect 201 "and start a response"
THEIRS=$(echo "$BODY" | js d.id)
call admin DELETE "/employees/$RESPONDENT"; expect 409 "a draft already stops the delete"; error_is employees.in_use "  named"
call respondent PATCH "/submissions/$THEIRS/draft" "{\"answers\":{\"$Q\":3}}"; expect 200 "they answer"
call respondent POST "/submissions/$THEIRS/submit" '{}'; expect 200 "and submit"
call admin DELETE "/employees/$RESPONDENT"; expect 409 "so does a submitted response"; error_is employees.in_use "  named"
call admin GET "/employees/$RESPONDENT"; expect 200 "they're still there"
call admin GET "/submissions/$THEIRS"; truthy "d.user_id===$RESPONDENT" "and the response is still theirs"
call agent DELETE "/employees/$RESPONDENT"; expect 403 "an agent can't delete employees"

echo "only an empty organisation can be deleted"
login platform platform@acme.com; need 200 "login platform"
call platform POST /organisations "{\"name\":\"E2E org $S\"}"; need 201 "create an organisation"
NEW_ORG=$(echo "$BODY" | js d.id)
call platform POST /units "{\"name\":\"E2E top $S\",\"organisation_id\":$NEW_ORG,\"type\":\"company\"}"; need 201 "its unit"
NEW_UNIT=$(echo "$BODY" | js d.id)
call platform POST /units "{\"name\":\"E2E sub $S\",\"organisation_id\":$NEW_ORG,\"type\":\"branch\",\"parent_unit_id\":$NEW_UNIT}"; need 201 "its sub-unit"
NEW_SUB=$(echo "$BODY" | js d.id)
call admin DELETE "/organisations/$NEW_ORG"; missing "an organisation admin can't delete one"
call platform DELETE "/organisations/$NEW_ORG"; expect 409 "its units stop the delete"; error_is organisations.not_empty "  named"
truthy "/units: 2,/i.test(d.detail) && /employees: 0,/i.test(d.detail)" "the reason says what it still has"
out="$(curl -s -X DELETE -b "$TMP/platform" -H 'Accept-Language: ar' "$API/organisations/$NEW_ORG")"; BODY="$out"
truthy "d.detail.includes('الوحدات: 2')" "in Arabic too"
call platform GET "/units/$NEW_SUB?organisation_id=$NEW_ORG"; truthy "d.parent_unit_id===$NEW_UNIT" "its units are untouched"
call platform DELETE "/units/$NEW_SUB?organisation_id=$NEW_ORG"; expect 204 "remove the sub-unit"; [ "$CODE" = 204 ] && NEW_SUB=""
call platform DELETE "/units/$NEW_UNIT?organisation_id=$NEW_ORG"; expect 204 "remove the unit"; [ "$CODE" = 204 ] && NEW_UNIT=""
call platform DELETE "/organisations/$NEW_ORG"; expect 204 "now it's empty it's deleted"
call platform GET "/organisations/$NEW_ORG"; expect 404 "  and gone"
[ "$CODE" = 404 ] && NEW_ORG=""

if [ "$OTHER_OK" = 200 ]; then
  echo "another organisation sees none of it"
  call other GET "/customers/$C3"; missing "GET /customers/{id}"
  call other GET "/customers/$C3/responses"; missing "GET /customers/{id}/responses"
  call other GET "/customers/$C3/form-assignments"; missing "GET /customers/{id}/form-assignments"
  call other PATCH "/customers/$C3" '{"last_name":"Hacked"}'; missing "PATCH /customers/{id}"
  call other DELETE "/customers/$C3"; missing "DELETE /customers/{id}"
  call other GET "/customers?search=e2e-c3-$S"; truthy "d.total===0" "their customer list doesn't have ours"
  call other GET "/forms/$FORM/customer-assignments"; missing "GET /forms/{id}/customer-assignments"
  call other POST "/forms/$FORM/customer-assignments" "{\"customer_ids\":[$C3]}"; missing "POST /forms/{id}/customer-assignments"
  call other POST "/forms/$FORM/prefill-links" "{\"subject_employee_id\":$SARA}"; missing "POST /forms/{id}/prefill-links"
  call other DELETE "/employees/$RESPONDENT"; missing "DELETE /employees/{id}"
  call other DELETE "/units/$BRANCH"; missing "DELETE /units/{id}"
  call other DELETE "/organisations/$ORG"; missing "DELETE /organisations/{id}"
  call other GET "/employees/$SARA/chain"; missing "GET /employees/{id}/chain"
  call other GET "/employees/$BOSS/reports"; missing "GET /employees/{id}/reports"
  call other GET "/units/$BRANCH"; missing "GET /units/{id}"
  call other PATCH "/units/$BRANCH" '{"name":"Hacked"}'; missing "PATCH /units/{id}"
  call other GET "/units?type=branch"; truthy "!d.items.some(u=>u.id===$BRANCH)" "their branches don't include ours"
  call other GET "/lookups/employees?scope=organisation&search=$S"; truthy "Array.isArray(d) ? d.length===0 : true" "their people lookup doesn't find ours"
  call other GET "/submissions/$MINE/subject-options?kind=employee"; missing "GET /submissions/{id}/subject-options"
  sheet "$TMP/theirs.xlsx" "email|first_name|last_name" "e2e-c3-$S@example.com|Their|Own"
  upload other customers "$TMP/theirs.xlsx" false; expect 200 "their import preview"
  truthy "d.created===1 && d.updated===0" "the same email is a new customer for them, not ours"
fi

echo
echo "$checks checks, $fails failed"
[ "$fails" = 0 ]
