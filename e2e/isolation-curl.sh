#!/usr/bin/env bash
# Isolation between organisations with plain curl, independent of Playwright
# (T0.6.1, rewritten for E2.10 on 10 Dec 2026 to cover every mounted router).
#
# Creates the two-organisation fixture; A's admin makes one of everything
# (workflow, dashboard, data table, business calendar, Teams webhook, units, a branch, an employee, a role, forms with versions and a public
# link, customers and their assignments, submissions, an answer list, a
# kiosk, a file); then B's admin, holding every permission in B, goes after
# all of it: reads, lists, lookups, changes, deletes, form and submission
# actions, results, exports, audit history, and B's own records pointing at
# A's. Another organisation's record must be a 404 (or 403), never data. A
# is re-read at the end to show nothing changed. Prints one line per request;
# exits 1 on any finding.
#
#   cx-api must be running (python scripts.py dev) on $API (default :8000).
#   Usage: bash e2e/isolation-curl.sh        (KEEP=1 keeps the fixture)
set -u
API="${API:-http://localhost:8000}"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
JAR="$(mktemp -d)"
PASSWORD='Password123!'
TAG=isocurl
IP="10.212.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
findings=0; checks=0

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() { # $1 jar name, $2 email
  curl -s -o /dev/null -w "%{http_code}" -c "$JAR/$1" -H 'Content-Type: application/json' \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login"
}
call() { # $1 jar, $2 method, $3 path, [$4 json] -> prints "body\nstatus"
  local args=(-s -b "$JAR/$1" -X "$2" -w $'\n%{http_code}' -H "X-Forwarded-For: $IP")
  if [ $# -ge 4 ]; then
    printf '%s' "$4" > "$JAR/body.json"
    args+=(-H 'Content-Type: application/json' --data-binary "@$JAR/body.json")
  fi
  [ $# -ge 5 ] && args+=("${@:5}")   # more curl arguments, e.g. -H 'If-Match: x'
  curl "${args[@]}" "$API$3"
}
make() { # as A: $1 method, $2 path, $3 json, [$4 field] -> the field (id by default)
  local out; out="$(call A "$1" "$2" "$3")"
  local code="${out##*$'\n'}" body="${out%$'\n'*}"
  if [[ "$code" != 20* ]]; then echo "setup failed: $1 $2 -> $code $body" >&2; exit 2; fi
  echo "$body" | js "d.${4:-id}"
}
# as B: must be refused as missing or forbidden
attack() {
  local out; out="$(call B "$@")"; local code="${out##*$'\n'}"
  checks=$((checks+1))
  if [[ "$code" == 403 || "$code" == 404 ]]; then printf '  ok    %s %s %s\n' "$code" "$1" "$2"
  else findings=$((findings+1)); printf '  LEAK  %s %s %s :: %s\n' "$code" "$1" "$2" "$(echo "${out%$'\n'*}" | head -c 200)"; fi
}
# as B, its own record naming one of A's: refused (a 409/422 is fine: nothing was made)
crossref() {
  local out; out="$(call B "$@")"; local code="${out##*$'\n'}"
  checks=$((checks+1))
  if [[ "$code" == 400 || "$code" == 403 || "$code" == 404 || "$code" == 409 || "$code" == 422 ]]; then printf '  ok    %s %s %s (names A'"'"'s)\n' "$code" "$1" "$2"
  else findings=$((findings+1)); printf '  LEAK  %s %s %s (names A'"'"'s) :: %s\n' "$code" "$1" "$2" "$(echo "${out%$'\n'*}" | head -c 200)"; fi
}
# as B: a read or change that carries no id of A's but names A's organisation:
# nothing of A's ($SECRET) in the answer, and no server error (the change, if
# it went through, was B's own; A is re-read at the end)
own_only() {
  local out; out="$(call B "$@")"; local code="${out##*$'\n'}" body="${out%$'\n'*}"
  checks=$((checks+1))
  if [[ "$code" =~ ^[1-4] ]] && ! echo "$body" | grep -q "$SECRET"; then printf '  ok    %s %s %s (B'"'"'s own, none of A'"'"'s)\n' "$code" "$1" "$2"
  else findings=$((findings+1)); printf '  LEAK  %s %s %s :: %s\n' "$code" "$1" "$2" "$(echo "$body" | head -c 200)"; fi
}
# as B: refused, or a 200 whose items hold none of $2 (an A id) and no $3 (A's secret word)
listing() {
  local out; out="$(call B GET "$1")"; local code="${out##*$'\n'}" body="${out%$'\n'*}"
  checks=$((checks+1))
  if [[ "$code" == 403 || "$code" == 404 ]]; then printf '  ok    %s GET %s (list)\n' "$code" "$1"; return; fi
  local hit; hit="$(echo "$body" | js "(Array.isArray(d)?d:(d.items||[])).some(i=>String(i.id)==='$2')||JSON.stringify(d).includes('$SECRET')")"
  if [[ "$code" == 200 && "$hit" == false ]]; then printf '  ok    %s GET %s (list)\n' "$code" "$1"
  else findings=$((findings+1)); printf '  LEAK  %s GET %s (list shows A'"'"'s %s)\n' "$code" "$1" "$2"; fi
}
# as B: a POST that reads (results): refused, or nothing of A's in the answer
reading() {
  local out; out="$(call B POST "$1" "$2")"; local code="${out##*$'\n'}" body="${out%$'\n'*}"
  checks=$((checks+1))
  # A's form is not B's to read: 404/403 only. A 422 would mean the request was malformed
  # (the check proved nothing), and a 200 means B got an answer about A's form.
  if [[ "$code" == 403 || "$code" == 404 ]]; then printf '  ok    %s POST %s\n' "$code" "$1"; return; fi
  findings=$((findings+1)); printf '  LEAK  %s POST %s :: %s\n' "$code" "$1" "$(echo "$body" | head -c 200)"
}
cleanup() {
  [ "${KEEP:-}" = 1 ] || (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag "$TAG" >/dev/null 2>&1)
  rm -rf "$JAR"
}
trap cleanup EXIT

echo "fixture"
FX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag "$TAG" | tail -1)"
A_ORG=$(echo "$FX" | js d.A.org_id); A_UNIT=$(echo "$FX" | js d.A.unit_id)
B_ORG=$(echo "$FX" | js d.B.org_id); B_UNIT=$(echo "$FX" | js d.B.unit_id); B_EMP=$(echo "$FX" | js d.B.employee_id)
echo "  A org $A_ORG, B org $B_ORG"
[ "$(login A "$(echo "$FX" | js d.A.email)")" = 200 ] || { echo "login A failed"; exit 2; }
[ "$(login B "$(echo "$FX" | js d.B.email)")" = 200 ] || { echo "login B failed"; exit 2; }

echo "A's data"
S=$(date +%s)
SECRET="Zanzibar$S"   # a word only A's data holds
UNIT=$(make POST /units "{\"name\":\"A child $SECRET\",\"organisation_id\":$A_ORG,\"parent_unit_id\":$A_UNIT}")
BRANCH=$(make POST /units "{\"name\":\"A branch $SECRET\",\"type\":\"branch\",\"organisation_id\":$A_ORG,\"parent_unit_id\":$A_UNIT}")
EMP=$(make POST /employees "{\"first_name\":\"Ann\",\"last_name\":\"$SECRET\",\"username\":\"curl_a_$S\",\"email\":\"curl-a-$S@example.com\",\"password\":\"secret123\",\"unit_id\":$A_UNIT}")
ROLE=$(make POST /roles "{\"name\":\"A role $SECRET\"}")
PERM=$(call A GET /roles/permissions | sed '$d' | js "(Array.isArray(d)?d:d.items)[0].id")
LIST=$(make POST /lookup-lists "{\"name\":\"A list $SECRET\",\"items\":[{\"code\":\"one\",\"en\":\"$SECRET\"}]}")
FIELDS="[{\"question\":\"Q $SECRET\",\"type\":\"text\",\"order\":0},{\"question\":\"Pick\",\"type\":\"lookup\",\"order\":1,\"config\":{\"source\":\"list\",\"list_id\":$LIST}}]"
out="$(call A POST /forms "{\"name\":\"A form $SECRET\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\",\"customer\"],\"fields\":$FIELDS}")"
FORM=$(echo "${out%$'\n'*}" | js d.id); TOKEN=$(echo "${out%$'\n'*}" | js d.public_token)
Q=$(echo "${out%$'\n'*}" | js "d.fields.find(f=>f.order===0).id"); PICK=$(echo "${out%$'\n'*}" | js "d.fields.find(f=>f.order===1).id")
call A PATCH "/forms/$FORM" "{\"description\":\"v2 $SECRET\"}" >/dev/null
call A POST "/forms/$FORM/publish" >/dev/null
CUST=$(make POST /customers "{\"first_name\":\"Cara\",\"last_name\":\"$SECRET\",\"email\":\"cust-a-$S@example.com\"}")
CA=$(make POST "/forms/$FORM/customer-assignments" "{\"customer_ids\":[$CUST]}" "items?d.items[0].id:d[0].id")
SUB=$(make POST /submissions/start "{\"form_id\":$FORM}")
call A POST "/submissions/$SUB/submit" "{\"answers\":{\"$Q\":\"$SECRET\",\"$PICK\":\"one\"}}" >/dev/null
DRAFT=$(make POST /submissions/start "{\"form_id\":$FORM}")
out="$(call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"pub-a-$S@example.com\",\"first_name\":\"Pub\",\"last_name\":\"$SECRET\"},\"answers\":{\"$Q\":\"public $SECRET\"}}")"
PUB=$(echo "${out%$'\n'*}" | js "d.submission_id||d.id")
KFORM=$(make POST /forms "{\"name\":\"A kiosk form\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"settings\":{\"anonymous\":true},\"fields\":[{\"question\":\"K\",\"type\":\"text\",\"order\":0}]}")
KIOSK=$(make POST /kiosks "{\"name\":\"A kiosk $SECRET\",\"form_id\":$KFORM,\"unit_id\":$BRANCH}")
FILE=$(make POST /files/uploads "{\"purpose\":\"form_media\",\"name\":\"a-$SECRET.png\",\"content_type\":\"image/png\",\"size\":100,\"form_id\":$FORM}" "file?d.file.id:d.id")
ASSIGN=$(make POST /assignments "{\"user_id\":$EMP,\"unit_id\":$UNIT,\"description\":\"curl $SECRET\"}")
# the M3 modules: a workflow (a draft: trigger and end), a dashboard, a data
# table with a row, the business calendar and the Teams webhook
WF=$(make POST /workflows "{\"name\":\"A workflow $SECRET\",\"description\":\"$SECRET\",\"document\":{\"nodes\":[{\"id\":\"t\",\"type\":\"trigger\",\"config\":{\"form_id\":$FORM}},{\"id\":\"e\",\"type\":\"end\"}],\"edges\":[{\"id\":\"e1\",\"source\":\"t\",\"target\":\"e\"}]}}")
DASH=$(make POST /dashboards "{\"name\":\"A dashboard $SECRET\",\"definition\":{\"schema\":\"dashboard/1.0\",\"widgets\":[],\"filters\":[]}}")
TABLE=$(make POST /data-tables "{\"name\":\"A table $SECRET\",\"definition\":{\"schema\":\"table/1.0\",\"columns\":[{\"key\":\"name\",\"type\":\"text\"}],\"access\":{\"read\":[],\"write\":[]}}}")
ROW=$(make POST "/data-tables/$TABLE/rows" "{\"data\":{\"name\":\"row $SECRET\"}}")
call A PUT /business-calendar "{\"timezone\":\"Asia/Muscat\",\"weekend_days\":[5,6],\"work_start\":\"08:00\",\"work_end\":\"16:00\",\"holidays\":[{\"date\":\"2027-01-10\",\"name\":\"Holiday $SECRET\"}]}" >/dev/null
# A's Teams webhook: the address of a real Workflows host, or the stand-in
# on this machine when the API allows it. Without either, its checks are skipped.
TEAMS_SET=""
for hook in "https://a$S.logic.azure.com/workflows/w/triggers/t/paths/invoke?sig=s$S" "http://localhost:9/workflows/w/triggers/t/paths/invoke?sig=s$S"; do
  [[ "$(call A PUT /teams "{\"webhook_url\":\"$hook\"}" | tail -1)" == 200 ]] && { TEAMS_SET=1; break; }
done
# a task of A's, if the engine has already made one (it runs on the jobs, not here)
TASK=$(call A GET "/workflow-tasks?limit=1" | sed '$d' | js "((d.items||d)[0]||{}).id||''")
echo "  workflow $WF, dashboard $DASH, table $TABLE (row $ROW), calendar, teams ${TEAMS_SET:-not set}, task ${TASK:-none}"
echo "  units $UNIT/$BRANCH, employee $EMP, role $ROLE, list $LIST, form $FORM, customer $CUST ($CA), submissions $SUB/$DRAFT/$PUB, kiosk $KIOSK, file $FILE, assignment $ASSIGN"
for v in UNIT BRANCH EMP ROLE LIST FORM CUST CA SUB DRAFT PUB KIOSK FILE ASSIGN PERM WF DASH TABLE ROW; do
  [[ "${!v}" =~ ^[0-9]+$ ]] || { echo "setup failed: $v='${!v}'"; exit 2; }
done

echo "B lists and looks up"
listing /employees "$EMP"
listing /lookups/employees?scope=organisation "$EMP"
listing /units "$UNIT"
listing "/units?organisation_id=$A_ORG" "$UNIT"
listing /lookups/units "$BRANCH"
listing /roles "$ROLE"
listing /lookups/roles "$ROLE"
listing /forms "$FORM"
listing /lookups/forms "$FORM"
listing /customers "$CUST"
listing /lookups/customers "$CUST"
listing /submissions "$SUB"
listing "/submissions?form_id=$FORM" "$SUB"
listing /submissions/mine "$SUB"
listing /assignments "$ASSIGN"
listing /lookup-lists "$LIST"
listing /kiosks "$KIOSK"
listing /custom-domains "0"
listing /files "$FILE"
listing "/audit/events?entity_type=form&entity_id=$FORM" "$FORM"
listing "/audit/events?entity_type=submission&entity_id=$SUB" "$SUB"
listing /audit/events "$FORM"
listing /notifications "$SUB"
listing /workflows "$WF"
listing /workflow-tasks "${TASK:-0}"
listing /dashboards "$DASH"
listing /data-tables "$TABLE"
listing "/data-tables/$TABLE/rows" "$ROW"
listing "/audit/events?entity_type=workflow&entity_id=$WF" "$WF"
listing "/audit/events?entity_type=dashboard&entity_id=$DASH" "$DASH"
listing "/audit/events?entity_type=data_table&entity_id=$TABLE" "$TABLE"

echo "B reads, changes and deletes A's records"
attack GET "/organisations/$A_ORG"
attack PATCH "/organisations/$A_ORG" '{"name":"hacked"}'
attack GET "/units/$UNIT"
attack PATCH "/units/$UNIT" '{"name":"hacked"}'
attack DELETE "/units/$BRANCH"
attack GET "/employees/$EMP"
attack PATCH "/employees/$EMP" '{"first_name":"hacked"}'
attack GET "/employees/$EMP/open-tasks"
attack GET "/system/health"
attack GET "/employees/$EMP/chain"
attack GET "/employees/$EMP/reports"
attack DELETE "/employees/$EMP"
attack GET "/roles/$ROLE"
attack PATCH "/roles/$ROLE" '{"name":"hacked"}'
attack PUT "/roles/$ROLE/permissions" "{\"permission_ids\":[$PERM]}"
attack POST "/roles/$ROLE/permissions" "{\"permission_ids\":[$PERM]}"
attack DELETE "/roles/$ROLE/permissions/$PERM"
attack DELETE "/roles/$ROLE"
attack GET "/assignments/$ASSIGN"
attack PATCH "/assignments/$ASSIGN" '{"description":"hacked"}'
attack DELETE "/assignments/$ASSIGN"
attack GET "/customers/$CUST"
attack PATCH "/customers/$CUST" '{"first_name":"hacked"}'
attack GET "/customers/$CUST/responses"
attack GET "/customers/$CUST/form-assignments"
attack DELETE "/customers/$CUST"
attack GET "/lookup-lists/$LIST"
attack PATCH "/lookup-lists/$LIST" '{"name":"hacked"}'
attack DELETE "/lookup-lists/$LIST"
attack GET "/kiosks/$KIOSK"
attack PATCH "/kiosks/$KIOSK" '{"is_active":false}'
attack POST "/kiosks/$KIOSK/pairing"
attack DELETE "/kiosks/$KIOSK"
attack GET "/files/$FILE"
attack GET "/files/$FILE/link"
attack PATCH "/files/$FILE" '{"name":"hacked.png"}'
attack POST "/files/$FILE/complete"
attack DELETE "/files/$FILE"

echo "B goes after A's workflows, dashboards, tables, calendar and Teams"
IFM=(-H 'If-Match: x')
attack GET "/workflows/$WF"
attack PATCH "/workflows/$WF" '{"name":"hacked"}' "${IFM[@]}"
attack POST "/workflows/$WF/check"
attack POST "/workflows/$WF/publish" "" "${IFM[@]}"
attack POST "/workflows/$WF/retire"
attack GET "/workflows/$WF/references"
attack GET "/workflows/$WF/versions"
attack GET "/workflows/$WF/versions/1"
attack GET "/workflows/form-fields/$FORM"
attack GET "/workflows/affected-by-form/$FORM"
attack GET "/audit/records/workflow/$WF"
if [[ "$TASK" =~ ^[0-9]+$ ]]; then
  attack GET "/workflow-tasks/$TASK"
  attack GET "/workflow-tasks/$TASK/history"
  attack GET "/workflow-tasks/$TASK/form"
  attack POST "/workflow-tasks/$TASK/claim"
  attack POST "/workflow-tasks/$TASK/decide" '{"outcome":"approved","decision_key":"iso-b"}'
  attack POST "/workflow-tasks/$TASK/resubmit" '{"answers":{},"decision_key":"iso-b"}'
  attack POST "/workflow-tasks/$TASK/reassign" "{\"employee_id\":$B_EMP}"
else
  echo "  note  A has no task yet (the engine makes them on the jobs): workflow-tasks-curl.sh covers them"
fi
attack GET "/dashboards/$DASH"
attack PATCH "/dashboards/$DASH" '{"name":"hacked"}' "${IFM[@]}"
attack DELETE "/dashboards/$DASH"
attack GET "/dashboards/sources/forms/$FORM"
attack GET "/dashboards/ready-made/$FORM"
attack GET "/audit/records/dashboard/$DASH"
attack GET "/data-tables/$TABLE"
attack PATCH "/data-tables/$TABLE" '{"name":"hacked"}' "${IFM[@]}"
attack DELETE "/data-tables/$TABLE"
attack GET "/data-tables/$TABLE/rows"
attack POST "/data-tables/$TABLE/rows" '{"data":{"name":"hacked"}}'
attack GET "/data-tables/$TABLE/rows/$ROW"
attack PATCH "/data-tables/$TABLE/rows/$ROW" '{"data":{"name":"hacked"}}'
attack DELETE "/data-tables/$TABLE/rows/$ROW"
attack GET "/audit/records/data_table/$TABLE"
own_only GET "/business-calendar?organisation_id=$A_ORG"
own_only PUT /business-calendar "{\"organisation_id\":$A_ORG,\"timezone\":\"Pacific/Auckland\",\"weekend_days\":[6,7],\"work_start\":\"09:00\",\"work_end\":\"17:00\",\"holidays\":[]}"
own_only GET "/teams?organisation_id=$A_ORG"
own_only DELETE "/teams?organisation_id=$A_ORG"
own_only POST "/teams/test?organisation_id=$A_ORG"
attack GET "/audit/records/organisation/$A_ORG"

echo "B goes after A's form"
attack GET "/forms/$FORM"
attack PATCH "/forms/$FORM" '{"name":"hacked"}'
attack GET "/forms/$FORM/versions"
attack GET "/forms/$FORM/versions/1"
attack GET "/forms/$FORM/versions/2/diff"
attack POST "/forms/$FORM/versions/1/restore"
attack POST "/forms/$FORM/duplicate"
attack POST "/forms/$FORM/publish"
attack POST "/forms/$FORM/deactivate"
attack POST "/forms/$FORM/activate"
attack POST "/forms/$FORM/public-token"
attack DELETE "/forms/$FORM/public-token"
attack POST "/forms/$FORM/prefill-links" '{"answers":{}}'
attack GET "/forms/$FORM/customer-assignments"
attack POST "/forms/$FORM/customer-assignments" "{\"customer_ids\":[$CUST]}"
attack POST "/forms/$FORM/customer-assignments/invitations" '{}'
attack DELETE "/forms/$FORM/customer-assignments/$CA"
attack GET "/forms/$FORM/lookup-options/$PICK"
attack POST "/forms/$FORM/regrade"
attack POST "/forms/$FORM/reveal-results"
attack GET "/results/forms/$FORM/filter-options"
attack GET "/audit/records/form/$FORM"
attack DELETE "/forms/$FORM"
reading /results/summary "{\"form_id\":$FORM}"
reading /results/query "{\"form_id\":$FORM}"
reading /results/overview "{\"form_id\":$FORM}"
reading /results/export "{\"form_id\":$FORM,\"format\":\"csv\"}"

echo "B goes after A's responses"
for s in "$SUB" "$PUB"; do
  attack GET "/submissions/$s"
  attack GET "/submissions/$s/detail"
  attack GET "/submissions/$s/form"
  attack GET "/submissions/$s/subject-options?kind=unit"
  attack PUT "/submissions/$s/review" '{"status":"in_review"}'
  attack PUT "/submissions/$s/grading" '{"questions":{}}'
  attack POST "/submissions/$s/edit" "{\"answers\":{\"$Q\":\"hacked\"}}"
  attack POST "/submissions/$s/reveal"
  attack GET "/audit/records/submission/$s"
  attack DELETE "/submissions/$s"
done
attack PATCH "/submissions/$DRAFT/draft" "{\"answers\":{\"$Q\":\"hacked\"}}"
attack POST "/submissions/$DRAFT/submit" "{\"answers\":{\"$Q\":\"hacked\"}}"
attack POST /submissions/start "{\"form_id\":$FORM}"
attack GET "/audit/records/employee/$EMP"
attack GET "/audit/records/unit/$UNIT"
attack GET "/audit/records/role/$ROLE"
attack GET "/audit/records/organisation/$A_ORG"

echo "B's own records naming A's"
crossref POST /units "{\"name\":\"B in A\",\"organisation_id\":$A_ORG}"
crossref POST /units "{\"name\":\"B under A\",\"organisation_id\":$B_ORG,\"parent_unit_id\":$UNIT}"
crossref POST /employees "{\"first_name\":\"B\",\"last_name\":\"M\",\"username\":\"curl_b_$S\",\"email\":\"curl-b-$S@example.com\",\"password\":\"secret123\",\"unit_id\":$B_UNIT,\"manager_id\":$EMP}"
crossref POST /employees "{\"first_name\":\"B\",\"last_name\":\"U\",\"username\":\"curl_bu_$S\",\"email\":\"curl-bu-$S@example.com\",\"password\":\"secret123\",\"unit_id\":$UNIT}"
crossref POST /employees "{\"first_name\":\"B\",\"last_name\":\"R\",\"username\":\"curl_br_$S\",\"email\":\"curl-br-$S@example.com\",\"password\":\"secret123\",\"unit_id\":$B_UNIT,\"role_id\":$ROLE}"
crossref PATCH "/employees/$B_EMP" "{\"manager_id\":$EMP}"
crossref PATCH "/employees/$B_EMP" "{\"unit_id\":$UNIT}"
crossref POST /forms "{\"name\":\"B on A units\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"assigned_to_units\":[$UNIT],\"fields\":[{\"question\":\"Q\",\"type\":\"text\",\"order\":0}]}"
crossref POST /forms "{\"name\":\"B with A list\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"fields\":[{\"question\":\"P\",\"type\":\"lookup\",\"order\":0,\"config\":{\"source\":\"list\",\"list_id\":$LIST}}]}"
crossref POST /assignments "{\"user_id\":$B_EMP,\"unit_id\":$UNIT}"
crossref POST /assignments "{\"user_id\":$EMP,\"unit_id\":$B_UNIT}"
crossref POST /kiosks "{\"name\":\"B on A form\",\"form_id\":$FORM,\"unit_id\":$B_UNIT}"
crossref POST /kiosks "{\"name\":\"B in A branch\",\"form_id\":$FORM,\"unit_id\":$BRANCH}"
crossref POST /roles "{\"name\":\"B role $S\",\"permission_ids\":[999999]}"
crossref POST /submissions/start "{\"form_id\":$FORM,\"subject_unit_id\":$UNIT}"
crossref PATCH "/organisations/$B_ORG" "{\"logo_file_id\":$FILE}"
# B's own form, assigned A's customer and A's unit as subject
BF="$(call B POST /forms '{"name":"B form","type":"questionnaire","submitter_type":["customer","employee"],"fields":[{"question":"Q","type":"text","order":0}]}')"
BFORM=$(echo "${BF%$'\n'*}" | js d.id)
crossref POST "/forms/$BFORM/customer-assignments" "{\"customer_ids\":[$CUST]}"
crossref POST "/forms/$BFORM/prefill-links" "{\"answers\":{},\"subject_unit_id\":$UNIT}"
crossref POST "/forms/$BFORM/prefill-links" "{\"answers\":{},\"subject_employee_id\":$EMP}"
crossref PATCH "/forms/$BFORM" "{\"assigned_to_units\":[$UNIT]}"

# uploads naming A's form or organisation are made in B's own (those ids only
# count for platform admins): A can't touch what B made
for extra in "\"purpose\":\"form_media\",\"form_id\":$FORM" "\"purpose\":\"org_logo\",\"organisation_id\":$A_ORG"; do
  out="$(call B POST /files/uploads "{$extra,\"name\":\"b-$S.png\",\"content_type\":\"image/png\",\"size\":100}")"
  code="$(echo "$out" | tail -1)"; body="$(echo "$out" | sed '$d')"
  fid="$(echo "$body" | js "d.file?d.file.id:0" 2>/dev/null)"
  theirs="$(call A PATCH "/files/$fid" '{"name":"a.png"}' | tail -1)"
  checks=$((checks+1))
  if [[ "$code" =~ ^(403|404|422)$ ]] || [[ "$code" == 201 && "$theirs" == 404 ]]; then
    printf '  ok    %s POST /files/uploads {%s}: B'"'"'s own, A gets %s\n' "$code" "${extra%%,*}" "$theirs"
  else findings=$((findings+1)); printf '  LEAK  %s POST /files/uploads {%s}: A gets %s\n' "$code" "$extra" "$theirs"; fi
done

echo "A afterwards"
same_name() { # $1 path, $2 js expression that must be true
  local out; out="$(call A GET "$1")"; local code; code="$(echo "$out" | tail -1)"
  checks=$((checks+1))
  if [[ "$code" == 200 && "$(echo "$out" | sed '$d' | js "!!($2)")" == true ]]; then printf '  ok    %s GET %s unchanged\n' "$code" "$1"
  else findings=$((findings+1)); printf '  LEAK  %s GET %s changed :: %s\n' "$code" "$1" "$(echo "$out" | sed '$d' | head -c 200)"; fi
}
same_name "/units/$UNIT" "d.name.includes('$SECRET')"
same_name "/units/$BRANCH" "d.is_active!==false"
same_name "/employees/$EMP" "d.first_name==='Ann'"
same_name "/roles/$ROLE" "d.name.includes('$SECRET')"
same_name "/forms/$FORM" "d.name.includes('$SECRET')&&d.is_active&&d.public_token==='$TOKEN'"
same_name "/customers/$CUST" "d.first_name==='Cara'"
same_name "/lookup-lists/$LIST" "d.name.includes('$SECRET')"
same_name "/kiosks/$KIOSK" "d.is_active===true&&d.name.includes('$SECRET')"
same_name "/assignments/$ASSIGN" "(d.description||'').includes('$SECRET')"
same_name "/submissions/$SUB/detail" "JSON.stringify(d).includes('$SECRET')&&!JSON.stringify(d).includes('hacked')"
same_name "/submissions/$DRAFT" "d.status==='in_progress'"
same_name "/forms/$FORM/customer-assignments" "(d.items||d).length===1"
same_name "/submissions/$PUB" "!d.review||!d.review.status"
same_name "/workflows/$WF" "d.name.includes('$SECRET')&&d.status==='draft'"
same_name "/dashboards/$DASH" "d.name.includes('$SECRET')"
same_name "/data-tables/$TABLE" "d.name.includes('$SECRET')"
same_name "/data-tables/$TABLE/rows/$ROW" "JSON.stringify(d).includes('$SECRET')&&!JSON.stringify(d).includes('hacked')"
same_name "/business-calendar" "d.timezone==='Asia/Muscat'&&JSON.stringify(d.holidays).includes('$SECRET')"
[ -z "$TEAMS_SET" ] || same_name "/teams" "d.configured===true"
# a pending file isn't shown, even to A; renaming it shows it's still A's
out="$(call A PATCH "/files/$FILE" "{\"name\":\"a-$SECRET.png\"}")"; code="$(echo "$out" | tail -1)"
checks=$((checks+1))
if [[ "$code" == 200 ]]; then printf '  ok    200 PATCH /files/%s still A'"'"'s\n' "$FILE"
else findings=$((findings+1)); printf '  LEAK  %s PATCH /files/%s :: %s\n' "$code" "$FILE" "$(echo "$out" | sed '$d' | head -c 200)"; fi

echo "$findings finding(s) in $checks checks"
[ "$findings" = 0 ]
