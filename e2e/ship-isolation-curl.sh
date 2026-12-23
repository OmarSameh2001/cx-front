#!/usr/bin/env bash
# Ship-readiness isolation probes (11 Dec 2026), the gaps isolation-curl.sh
# leaves: routers and ids it doesn't reach (dry runs, logic checks, bulk
# grading, AI suggestions, retention, connectors, file limits and content,
# picker options across forms, notify and next-form settings, form pictures,
# unit heads, extra assigned units, kiosk and assignment edits, file answers,
# subject picks, lookups by search word, the results overview by form_id),
# then inside one organisation: unit scoping of reviewers and role escalation
# by people who hold roles:update or employees:create but not the admin role.
#
# Prints one line per check: "ok", "LEAK" (another organisation's data or
# change) or "BUG" (inside the organisation); "skip" when a feature is off on
# this server. Exits 1 on any LEAK or BUG.
#
#   cx-api must be running on $API (default :8000).
#   Usage: bash e2e/ship-isolation-curl.sh        (KEEP=1 keeps the fixture)
set -u
API="${API:-http://localhost:8000}"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
JAR="$(mktemp -d)"
PASSWORD='Password123!'
TAG=shipiso
IP="10.213.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
findings=0; checks=0

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() { # $1 jar name, $2 email
  local code
  for _ in 1 2; do
    code="$(curl -s -o /dev/null -w "%{http_code}" -c "$JAR/$1" -H "X-Forwarded-For: $IP" -H 'Content-Type: application/json' \
      -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login")"
    [ "$code" = 200 ] && break
  done
  echo "$code"
}
call() { # $1 jar, $2 method, $3 path, [$4 json] -> prints "body\nstatus"; retried once on a dropped connection
  local args=(-s -b "$JAR/$1" -X "$2" -w $'\n%{http_code}' -H "X-Forwarded-For: $IP")
  if [ $# -ge 4 ]; then
    printf '%s' "$4" > "$JAR/body.json"
    args+=(-H 'Content-Type: application/json' --data-binary "@$JAR/body.json")
  fi
  local out; out="$(curl "${args[@]}" "$API$3")"
  if [[ "${out##*$'\n'}" == 000 ]]; then out="$(curl "${args[@]}" "$API$3")"; fi
  printf '%s' "$out"
}
code_of() { echo "${1##*$'\n'}"; }
body_of() { echo "${1%$'\n'*}"; }
make() { # $1 jar, $2 method, $3 path, $4 json, [$5 field] -> the field (id by default)
  local out; out="$(call "$1" "$2" "$3" "$4")"
  local code; code="$(code_of "$out")"
  if [[ "$code" != 20* ]]; then echo "setup failed: $1 $2 $3 -> $code $(body_of "$out" | head -c 300)" >&2; exit 2; fi
  body_of "$out" | js "d.${5:-id}"
}
ok()   { checks=$((checks+1)); printf '  ok    %s\n' "$1"; }
leak() { checks=$((checks+1)); findings=$((findings+1)); printf '  LEAK  %s\n' "$1"; }
bug()  { checks=$((checks+1)); findings=$((findings+1)); printf '  BUG   %s\n' "$1"; }
skip() { printf '  skip  %s\n' "$1"; }
# as B: refused as missing or forbidden
attack() {
  local out; out="$(call B "$@")"; local code; code="$(code_of "$out")"
  if [[ "$code" == 403 || "$code" == 404 ]]; then ok "$code $1 $2"
  else leak "$code $1 $2 :: $(body_of "$out" | head -c 200)"; fi
}
# as B, its own record naming one of A's: refused, nothing made
crossref() {
  local out; out="$(call B "$@")"; local code; code="$(code_of "$out")"
  if [[ "$code" =~ ^(400|403|404|409|422)$ ]]; then ok "$code $1 $2 (names A's)"
  else leak "$code $1 $2 (names A's) :: $(body_of "$out" | head -c 200)"; fi
}
# as B: a 200 that holds nothing of A's (no A id in $2's items, no secret word)
listing() {
  local out code body; out="$(call B GET "$1")"; code="$(code_of "$out")"; body="$(body_of "$out")"
  if [[ "$code" == 403 || "$code" == 404 ]]; then ok "$code GET $1 (list)"; return; fi
  local hit; hit="$(echo "$body" | js "(Array.isArray(d)?d:(d.items||[])).some(i=>String(i.id)==='$2')||JSON.stringify(d).includes('$SECRET')")"
  if [[ "$code" == 200 && "$hit" == false ]]; then ok "$code GET $1 (list)"
  else leak "$code GET $1 (list shows A's $2)"; fi
}
cleanup() {
  [ "${KEEP:-}" = 1 ] || (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag "$TAG" >/dev/null 2>&1)
  rm -rf "$JAR"
}
trap cleanup EXIT

echo "fixture"
FX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag "$TAG" | tail -1)"
A_ORG=$(echo "$FX" | js d.A.org_id); A_UNIT=$(echo "$FX" | js d.A.unit_id); A_ADMIN=$(echo "$FX" | js d.A.employee_id)
B_ORG=$(echo "$FX" | js d.B.org_id); B_UNIT=$(echo "$FX" | js d.B.unit_id); B_EMP=$(echo "$FX" | js d.B.employee_id)
echo "  A org $A_ORG, B org $B_ORG"
[ "$(login A "$(echo "$FX" | js d.A.email)")" = 200 ] || { echo "login A failed"; exit 2; }
[ "$(login B "$(echo "$FX" | js d.B.email)")" = 200 ] || { echo "login B failed"; exit 2; }

echo "A's data"
S=$(date +%s)
SECRET="Quokka$S"
UNIT=$(make A POST /units "{\"name\":\"A child $SECRET\",\"organisation_id\":$A_ORG,\"parent_unit_id\":$A_UNIT}")
BRANCH=$(make A POST /units "{\"name\":\"A branch $SECRET\",\"type\":\"branch\",\"organisation_id\":$A_ORG,\"parent_unit_id\":$A_UNIT}")
EMP=$(make A POST /employees "{\"first_name\":\"Ann\",\"last_name\":\"$SECRET\",\"username\":\"ship_a_$S\",\"email\":\"ship-a-$S@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$A_UNIT}")
ROLE=$(make A POST /roles "{\"name\":\"A role $SECRET\"}")
LIST=$(make A POST /lookup-lists "{\"name\":\"A list $SECRET\",\"items\":[{\"code\":\"one\",\"en\":\"$SECRET\"}]}")
FIELDS="[{\"question\":\"Q $SECRET\",\"type\":\"text\",\"order\":0},{\"question\":\"Pick\",\"type\":\"lookup\",\"order\":1,\"config\":{\"source\":\"list\",\"list_id\":$LIST}}]"
out="$(call A POST /forms "{\"name\":\"A form $SECRET\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\",\"customer\"],\"fields\":$FIELDS}")"
[[ "$(code_of "$out")" == 201 ]] || { echo "setup failed: A form $(body_of "$out" | head -c 300)"; exit 2; }
FORM=$(body_of "$out" | js d.id)
Q=$(body_of "$out" | js "d.fields.find(f=>f.order===0).id"); PICK=$(body_of "$out" | js "d.fields.find(f=>f.order===1).id")
CUST=$(make A POST /customers "{\"first_name\":\"Cara\",\"last_name\":\"$SECRET\",\"email\":\"ship-cust-a-$S@example.com\"}")
SUB=$(make A POST /submissions/start "{\"form_id\":$FORM}")
call A POST "/submissions/$SUB/submit" "{\"answers\":{\"$Q\":\"$SECRET\",\"$PICK\":\"one\"}}" >/dev/null
FILE=$(make A POST /files/uploads "{\"purpose\":\"form_media\",\"name\":\"a-$SECRET.png\",\"content_type\":\"image/png\",\"size\":100}" "file?d.file.id:d.id")
for v in UNIT BRANCH EMP ROLE LIST FORM Q PICK CUST SUB FILE; do
  [[ "${!v}" =~ ^[0-9]+$ ]] || { echo "setup failed: $v='${!v}'"; exit 2; }
done
# optional features: a connector and a custom domain (skipped when this server has them off)
out="$(call A POST /connectors "{\"provider\":\"odoo\",\"name\":\"A conn $SECRET\",\"url\":\"https://example.com/\",\"secret\":\"k$S\",\"config\":{\"database\":\"e2e\",\"login\":\"admin@example.com\"},\"form_ids\":[$FORM]}")"
CONN=""; [[ "$(code_of "$out")" == 201 ]] && CONN=$(body_of "$out" | js d.id)
out="$(call A POST /custom-domains "{\"hostname\":\"ship-$S.cx-e2e.test\"}")"
DOM=""; [[ "$(code_of "$out")" == 201 ]] && DOM=$(body_of "$out" | js d.id)
call A PUT /files/limits/form_media '{"max_mb":3}' >/dev/null
echo "  units $UNIT/$BRANCH, employee $EMP, role $ROLE, list $LIST, form $FORM, customer $CUST, submission $SUB, file $FILE, connector ${CONN:-none}, domain ${DOM:-none}"

echo "B's own records to point with"
BFORM=$(make B POST /forms '{"name":"B form","type":"questionnaire","submitter_type":["customer","employee"],"settings":{"subject":{"employee":"optional","unit":"optional"}},"fields":[{"question":"Q","type":"text","order":0},{"question":"F","type":"file","order":1}]}')
BFILEQ=$(call B GET "/forms/$BFORM" | sed '$d' | js "d.fields.find(f=>f.type==='file').id")
BPUB=$(make B POST /forms '{"name":"B public","type":"questionnaire","submitter_type":["customer"],"settings":{"anonymous":true},"fields":[{"question":"K","type":"text","order":0}]}')
BBRANCH=$(make B POST /units "{\"name\":\"B branch\",\"type\":\"branch\",\"organisation_id\":$B_ORG,\"parent_unit_id\":$B_UNIT}")
BKIOSK=$(make B POST /kiosks "{\"name\":\"B kiosk\",\"form_id\":$BPUB,\"unit_id\":$BBRANCH}")
BASSIGN=$(make B POST /assignments "{\"user_id\":$B_EMP,\"unit_id\":$B_UNIT,\"description\":\"b\"}")
BDRAFT=$(make B POST /submissions/start "{\"form_id\":$BFORM}")
# with no draft yet, so a start reads the subject it is sent (an open draft is returned as it is)
BSUBJ=$(make B POST /forms '{"name":"B subject form","type":"questionnaire","submitter_type":["employee"],"settings":{"subject":{"employee":"optional","unit":"optional"}},"fields":[{"question":"Q","type":"text","order":0}]}')

echo "B goes after A's records through routes isolation-curl.sh doesn't call"
attack POST "/forms/$FORM/dry-run" '{}'
attack GET "/forms/$FORM/logic-check"
attack POST /submissions/grading/bulk "{\"items\":[{\"submission_id\":$SUB,\"questions\":{\"$Q\":{\"points\":1}}}]}"
attack GET "/retention/customers/$CUST/export"
attack POST "/retention/customers/$CUST/erase" '{}'
attack PUT "/files/$FILE/content" '{"name":"x.png","content_type":"image/png","size":100}'
attack GET "/files/limits/question?form_id=$FORM&field_id=$Q"
attack PUT "/files/limits/form_media?organisation_id=$A_ORG" '{"max_mb":1}'
attack DELETE "/files/limits/form_media?organisation_id=$A_ORG"
attack GET "/forms/$BFORM/lookup-options/$PICK"
attack GET "/forms/$FORM/lookup-options/$PICK"
attack GET "/audit/records/customer/$CUST"
attack GET "/audit/records/lookup_list/$LIST"
out="$(call B POST "/ai/submissions/$SUB/grading-suggestions" '{}')"; code="$(code_of "$out")"
if [[ "$code" == 403 || "$code" == 404 ]]; then ok "$code POST /ai/submissions/$SUB/grading-suggestions"
elif [[ "$code" == 503 ]]; then skip "503 POST /ai/submissions/$SUB/grading-suggestions (AI off here)"
else leak "$code POST /ai/submissions/$SUB/grading-suggestions :: $(body_of "$out" | head -c 200)"; fi
if [ -n "$CONN" ]; then
  attack GET "/connectors/$CONN/links"
  attack PATCH "/connectors/$CONN" '{"enabled":false}'
  attack POST "/connectors/$CONN/test"
  attack POST "/connectors/$CONN/links/1/retry"
  attack DELETE "/connectors/$CONN"
  listing /connectors "$CONN"
else skip "connectors (off on this server)"; fi
crossref POST /connectors "{\"provider\":\"odoo\",\"name\":\"B on A form\",\"url\":\"https://example.com/\",\"secret\":\"k\",\"config\":{\"database\":\"e2e\",\"login\":\"admin@example.com\"},\"form_ids\":[$FORM]}"
if [ -n "$DOM" ]; then
  attack POST "/custom-domains/$DOM/check"
  attack DELETE "/custom-domains/$DOM"
  listing /custom-domains "$DOM"
else skip "custom domains (off on this server)"; fi
# the file limits B reads are B's own, whatever organisation it names
out="$(call B GET "/files/limits/form_media?organisation_id=$A_ORG")"
if [[ "$(code_of "$out")" == 200 && "$(body_of "$out" | js "!d.organisation||d.organisation.organisation_id!==$A_ORG")" == true ]]; then ok "200 GET /files/limits/form_media?organisation_id=A gives B's"
else leak "$(code_of "$out") GET /files/limits/form_media?organisation_id=A :: $(body_of "$out" | head -c 200)"; fi
# overview takes form_id (isolation-curl.sh sends form_ids, which only fails validation)
out="$(call B POST /results/overview "{\"form_id\":$FORM}")"; code="$(code_of "$out")"
if [[ "$code" == 403 || "$code" == 404 ]]; then ok "$code POST /results/overview {form_id: A's}"
else leak "$code POST /results/overview {form_id: A's} :: $(body_of "$out" | head -c 200)"; fi
# results naming A's units or people, without a form: nothing comes back
out="$(call B POST /results/query "{\"filters\":{\"unit_ids\":[$A_UNIT,$UNIT]},\"group_by\":[\"question_key\"],\"measures\":[\"count\"]}")"
if [[ "$(code_of "$out")" =~ ^(403|404)$ || "$(body_of "$out" | js "(d.rows||[]).length")" == 0 ]]; then ok "$(code_of "$out") POST /results/query {unit_ids: A's} is empty"
else leak "$(code_of "$out") POST /results/query {unit_ids: A's} :: $(body_of "$out" | head -c 200)"; fi
out="$(call B POST /results/query "{\"filters\":{\"subject_employee_ids\":[$EMP,$A_ADMIN]},\"group_by\":[\"question_key\"],\"measures\":[\"count\"]}")"
if [[ "$(code_of "$out")" =~ ^(403|404)$ || "$(body_of "$out" | js "(d.rows||[]).length")" == 0 ]]; then ok "$(code_of "$out") POST /results/query {subject_employee_ids: A's} is empty"
else leak "$(code_of "$out") POST /results/query {subject_employee_ids: A's} :: $(body_of "$out" | head -c 200)"; fi

echo "B searches for A's secret word"
listing "/lookups/employees?scope=organisation&search=$SECRET" "$EMP"
listing "/lookups/customers?search=$SECRET" "$CUST"
listing "/lookups/units?search=$SECRET" "$UNIT"
listing "/lookups/forms?search=$SECRET" "$FORM"
listing "/lookups/roles?search=A%20role" "$ROLE"
listing "/submissions/$BDRAFT/subject-options?kind=employee&search=$SECRET" "$EMP"
listing "/submissions/$BDRAFT/subject-options?kind=unit&search=$SECRET" "$UNIT"
listing "/organisations" "$A_ORG"
listing "/forms/assigned-to-me" "$FORM"
listing "/audit/events?entity_type=employee&entity_id=$EMP" "$EMP"
listing "/audit/events?actor_id=$A_ADMIN" "$EMP"
listing "/customers?search=$SECRET" "$CUST"
listing "/employees?search=$SECRET" "$EMP"
listing "/notifications" "$SUB"

echo "B's own records naming A's (ids isolation-curl.sh doesn't send)"
crossref POST /units "{\"name\":\"B head A\",\"organisation_id\":$B_ORG,\"parent_unit_id\":$B_UNIT,\"head_employee_id\":$EMP}"
crossref PATCH "/units/$BBRANCH" "{\"head_employee_id\":$EMP}"
crossref PATCH "/units/$BBRANCH" "{\"parent_unit_id\":$UNIT}"
crossref POST /employees "{\"first_name\":\"B\",\"last_name\":\"X\",\"username\":\"ship_bx_$S\",\"email\":\"ship-bx-$S@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$B_UNIT,\"assigned_units\":[$UNIT]}"
crossref PATCH "/employees/$B_EMP" "{\"assigned_units\":[$UNIT]}"
crossref PATCH "/employees/$B_EMP" "{\"role_id\":$ROLE}"
crossref PATCH "/assignments/$BASSIGN" "{\"unit_id\":$UNIT}"
crossref PATCH "/assignments/$BASSIGN" "{\"user_id\":$EMP}"
crossref PATCH "/kiosks/$BKIOSK" "{\"form_id\":$FORM}"
crossref PATCH "/kiosks/$BKIOSK" "{\"unit_id\":$BRANCH}"
crossref PATCH "/forms/$BFORM" "{\"settings\":{\"notify\":{\"employee_ids\":[$EMP]}}}"
crossref PATCH "/forms/$BFORM" "{\"settings\":{\"endings\":[{\"id\":1,\"title\":\"Next\",\"next_form_id\":$FORM}]}}"
crossref PATCH "/forms/$BFORM" "{\"fields\":[{\"question\":\"P\",\"type\":\"lookup\",\"order\":0,\"config\":{\"source\":\"list\",\"list_id\":$LIST}}]}"
crossref POST /forms "{\"name\":\"B pic\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"fields\":[{\"question\":\"Q\",\"type\":\"text\",\"order\":0,\"config\":{\"image\":{\"file_id\":$FILE}}}]}"
crossref POST /files/uploads "{\"purpose\":\"form_answer\",\"form_id\":$FORM,\"field_id\":$Q,\"name\":\"b.png\",\"content_type\":\"image/png\",\"size\":100}"
crossref POST /submissions/start "{\"form_id\":$BSUBJ,\"subject_employee_id\":$EMP}"
crossref POST /submissions/start "{\"form_id\":$BSUBJ,\"subject_unit_id\":$UNIT}"
crossref PATCH "/submissions/$BDRAFT/draft" "{\"answers\":{\"$BFILEQ\":{\"file_id\":$FILE}}}"
crossref POST /roles "{\"name\":\"B role $S\",\"permission_ids\":[-1]}"

echo "A afterwards"
out="$(call A GET "/files/limits/form_media")"
if [[ "$(body_of "$out" | js "d.max_bytes===3*1024*1024&&!!d.organisation")" == true ]]; then ok "A's file limit unchanged"
else leak "A's file limit changed :: $(body_of "$out" | head -c 200)"; fi
out="$(call A GET "/customers/$CUST")"
if [[ "$(code_of "$out")" == 200 && "$(body_of "$out" | js "d.first_name==='Cara'")" == true ]]; then ok "A's customer not erased"
else leak "A's customer changed :: $(body_of "$out" | head -c 200)"; fi
out="$(call A GET "/submissions/$SUB/detail")"
if [[ "$(body_of "$out" | js "!(d.grading&&Object.keys(d.grading.questions||{}).length)")" == true ]]; then ok "A's submission not graded by B"
else leak "A's submission was graded :: $(body_of "$out" | head -c 200)"; fi
if [ -n "$CONN" ]; then
  out="$(call A GET /connectors)"
  if [[ "$(body_of "$out" | js "d.some(c=>c.id===$CONN&&c.enabled===true)")" == true ]]; then ok "A's connector still on"
  else leak "A's connector changed"; fi
fi

# ---------------------------------------------------------------------------
echo "inside B: unit scoping of a reviewer"
PERMS="$(call B GET /roles/permissions | sed '$d')"
perm() { echo "$PERMS" | js "d.find(p=>p.resource+':'+p.action==='$1').id"; }
ALL_PERMS="$(echo "$PERMS" | js "d.map(p=>p.id).join(',')")"
ROLES="$(call B GET /roles | sed '$d')"
MANAGER=$(echo "$ROLES" | js "d.items.find(r=>r.name==='manager').id")
AGENT=$(echo "$ROLES" | js "d.items.find(r=>r.name==='agent').id")
C1=$(make B POST /units "{\"name\":\"B east\",\"organisation_id\":$B_ORG,\"parent_unit_id\":$B_UNIT}")
C2=$(make B POST /units "{\"name\":\"B west\",\"organisation_id\":$B_ORG,\"parent_unit_id\":$B_UNIT}")
# the admin's units are read at sign-in: sign in again to reach the new ones
[ "$(login B "$(echo "$FX" | js d.B.email)")" = 200 ] || { echo "login B again failed"; exit 2; }
newbie() { # $1 name, $2 unit, $3 role -> employee id; the account signs in as jar $1
  local id; id=$(make B POST /employees "{\"first_name\":\"$1\",\"last_name\":\"S\",\"username\":\"ship_$1_$S\",\"email\":\"ship-$1-$S@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$2,\"role_id\":$3}")
  [ "$(login "$1" "ship-$1-$S@example.com")" = 200 ] || { echo "login $1 failed" >&2; exit 2; }
  echo "$id"
}
M=$(newbie mgr "$C1" "$MANAGER")
W=$(newbie wst "$C2" "$AGENT")
EFORM=$(make B POST /forms "{\"name\":\"B staff form $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"fields\":[{\"question\":\"How\",\"type\":\"text\",\"order\":0}]}")
EQ=$(call B GET "/forms/$EFORM" | sed '$d' | js "d.fields[0].id")
WSUB=$(make wst POST /submissions/start "{\"form_id\":$EFORM}")
call wst POST "/submissions/$WSUB/submit" "{\"answers\":{\"$EQ\":\"west answer\"}}" >/dev/null
# results: the east manager sees none of west's responses (the E1.6 rule)
out="$(call mgr POST /results/overview "{\"form_id\":$EFORM}")"
if [[ "$(body_of "$out" | js "d.responses")" == 0 ]]; then ok "results: east manager counts 0 of west's responses"
else bug "results: east manager sees west's responses :: $(body_of "$out" | head -c 200)"; fi
# ...but the same manager lists and opens them through /submissions
out="$(call mgr GET "/submissions?form_id=$EFORM")"
if [[ "$(body_of "$out" | js "(d.items||d).some(s=>s.id===$WSUB)")" == true ]]; then bug "GET /submissions: east manager lists west's response $WSUB (results hide it)"
else ok "GET /submissions: east manager doesn't list west's response"; fi
out="$(call mgr GET "/submissions/$WSUB/detail")"
if [[ "$(code_of "$out")" == 200 ]]; then bug "GET /submissions/$WSUB/detail: east manager reads west's answers"
else ok "$(code_of "$out") GET /submissions/$WSUB/detail refused for east manager"; fi
# asking for west by its unit gives an empty page with a total of 0, and the export has no west row
out="$(call mgr GET "/submissions?form_id=$EFORM&unit_id=$C2")"
if [[ "$(code_of "$out")" == 200 && "$(body_of "$out" | js "d.total===0&&d.items.length===0")" == true ]]; then ok "200 GET /submissions?unit_id=west is empty for east manager"
else bug "$(code_of "$out") GET /submissions?unit_id=west (east manager) :: $(body_of "$out" | head -c 200)"; fi
out="$(call mgr POST /results/export "{\"form_id\":$EFORM,\"format\":\"csv\"}")"
if [[ "$(code_of "$out")" == 200 && "$out" != *"west answer"* ]]; then ok "200 POST /results/export: no west answer in east manager's file"
else bug "$(code_of "$out") POST /results/export: east manager's file :: $(body_of "$out" | head -c 200)"; fi
# employees stay unit-scoped
out="$(call mgr GET "/employees/$W")"; [[ "$(code_of "$out")" == 404 ]] && ok "404 GET /employees/west (east manager)" || bug "$(code_of "$out") GET /employees/west (east manager)"

echo "inside B: role escalation"
# someone who may edit roles but holds little else
RM_ROLE=$(make B POST /roles "{\"name\":\"rolekeeper $S\",\"permission_ids\":[$(perm roles:read),$(perm roles:update)]}")
newbie rkp "$C1" "$RM_ROLE" >/dev/null
out="$(call rkp POST "/roles/$RM_ROLE/permissions" "{\"permission_ids\":[$ALL_PERMS]}")"
if [[ "$(code_of "$out")" == 200 ]]; then bug "200 POST /roles/own/permissions: a roles:update holder granted its own role every permission"
else ok "$(code_of "$out") POST /roles/own/permissions refused"; fi
# someone who may create accounts gives a new one (password they chose) a stronger role
FULL_ROLE=$(make B POST /roles "{\"name\":\"almost admin $S\",\"permission_ids\":[$ALL_PERMS]}")
HR_ROLE=$(make B POST /roles "{\"name\":\"hr $S\",\"permission_ids\":[$(perm employees:read),$(perm employees:create)]}")
newbie hrp "$C1" "$HR_ROLE" >/dev/null
out="$(call hrp POST /employees "{\"first_name\":\"Sock\",\"last_name\":\"Puppet\",\"username\":\"ship_sock_$S\",\"email\":\"ship-sock-$S@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$C1,\"role_id\":$FULL_ROLE}")"
if [[ "$(code_of "$out")" == 201 ]]; then bug "201 POST /employees: an employees:create holder made an account with a role holding every permission"
else ok "$(code_of "$out") POST /employees with a stronger role refused"; fi
# the admin role itself stays out of reach (already tested; kept as the baseline)
ADMIN_ROLE=$(echo "$ROLES" | js "d.items.find(r=>r.name==='admin').id")
out="$(call hrp POST /employees "{\"first_name\":\"Sock\",\"last_name\":\"Admin\",\"username\":\"ship_sock2_$S\",\"email\":\"ship-sock2-$S@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$C1,\"role_id\":$ADMIN_ROLE}")"
[[ "$(code_of "$out")" == 403 ]] && ok "403 POST /employees with the admin role" || bug "$(code_of "$out") POST /employees with the admin role"

# what they hold, they still give to a role no stronger than theirs
VIEW_ROLE=$(make B POST /roles "{\"name\":\"viewer $S\",\"permission_ids\":[]}")
out="$(call rkp POST "/roles/$VIEW_ROLE/permissions" "{\"permission_ids\":[$(perm roles:read)]}")"
[[ "$(code_of "$out")" == 200 ]] && ok "200 POST /roles/weaker/permissions with what they hold" || bug "$(code_of "$out") POST /roles/weaker/permissions with what they hold :: $(body_of "$out" | head -c 200)"
out="$(call rkp POST "/roles/$VIEW_ROLE/permissions" "{\"permission_ids\":[$(perm audit:read)]}")"
[[ "$(code_of "$out")" == 403 ]] && ok "403 POST /roles/weaker/permissions with what they don't hold" || bug "$(code_of "$out") POST /roles/weaker/permissions granted audit:read"
out="$(call rkp PUT "/roles/$FULL_ROLE/permissions" "{\"permission_ids\":[$(perm roles:read)]}")"
[[ "$(code_of "$out")" == 403 ]] && ok "403 PUT /roles/stronger/permissions (would strip a stronger role)" || bug "$(code_of "$out") PUT /roles/stronger/permissions"
# account takeover: an employees:update holder changes the email of a stronger account
FULL=$(newbie full "$C1" "$FULL_ROLE")
HRU_ROLE=$(make B POST /roles "{\"name\":\"hr update $S\",\"permission_ids\":[$(perm employees:read),$(perm employees:update)]}")
newbie hru "$C1" "$HRU_ROLE" >/dev/null
out="$(call hru PATCH "/employees/$FULL" "{\"email\":\"ship-taken-$S@example.com\"}")"
[[ "$(code_of "$out")" == 403 ]] && ok "403 PATCH /employees/stronger email" || bug "$(code_of "$out") PATCH /employees/stronger: an employees:update holder changed a stronger account's email"
out="$(call hru PATCH "/employees/$FULL" "{\"role_id\":$AGENT}")"
[[ "$(code_of "$out")" == 403 ]] && ok "403 PATCH /employees/stronger role" || bug "$(code_of "$out") PATCH /employees/stronger role"
out="$(call hru PATCH "/employees/$W" "{\"role_id\":$FULL_ROLE}")"
[[ "$(code_of "$out")" =~ ^(403|404)$ ]] && ok "$(code_of "$out") PATCH /employees/colleague to a stronger role" || bug "$(code_of "$out") PATCH /employees/colleague promoted"

echo "inside B: the west reviewer still reads west"
WREV_ROLE=$(make B POST /roles "{\"name\":\"west reviewer $S\",\"permission_ids\":[$(perm submissions:read),$(perm forms:read)]}")
newbie wrv "$C2" "$WREV_ROLE" >/dev/null
out="$(call wrv GET "/submissions?form_id=$EFORM")"
if [[ "$(body_of "$out" | js "(d.items||d).some(s=>s.id===$WSUB)")" == true ]]; then ok "GET /submissions: west reviewer lists west's response"
else bug "GET /submissions: west reviewer doesn't list west's response :: $(body_of "$out" | head -c 200)"; fi
out="$(call wrv POST /results/export "{\"form_id\":$EFORM,\"format\":\"csv\"}")"
if [[ "$(code_of "$out")" == 200 && "$out" == *"west answer"* ]]; then ok "200 POST /results/export: west reviewer's file has west's answer"
else bug "$(code_of "$out") POST /results/export: west reviewer's file lacks west's answer :: $(body_of "$out" | head -c 200)"; fi
out="$(call wrv GET "/submissions/$WSUB/detail")"
[[ "$(code_of "$out")" == 200 ]] && ok "200 GET /submissions/west/detail (west reviewer)" || bug "$(code_of "$out") GET /submissions/west/detail (west reviewer)"
out="$(call B GET "/submissions/$WSUB/detail")"
[[ "$(code_of "$out")" == 200 ]] && ok "200 GET /submissions/west/detail (admin)" || bug "$(code_of "$out") GET /submissions/west/detail (admin)"

echo "$findings finding(s) in $checks checks"
[ "$findings" = 0 ]
