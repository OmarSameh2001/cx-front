#!/usr/bin/env bash
# E2.11 quick wins, batch C, end to end with plain curl against the real database.
#
# T2.11.12 the logic check: sections no route reaches are reported (and a
#          fixed form has no warnings); the path tester (the dry run) takes
#          a unit and role to try as
# T2.11.13 rules read a signed-in respondent's unit and role, taken from
#          their token when the attempt starts: a unit or role sent by the
#          client is ignored, a unit of another organisation never matches,
#          and a public link has none
# T2.11.14 a question required only when a rule holds, on the server (public
#          and signed in) and in the dry run
# and the other organisation can't read or change any of it.
#
#   Starts its own API on $PORT (default 8018), and stops it at the end.
#   Writes: forms and responses in each organisation of the isolation
#   fixture (tag e211c), removed at the end (KEEP=1 keeps them).
#   Usage: bash e2e/e211-c-curl.sh
set -u
PORT="${PORT:-8018}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=e211c
IP="10.218.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
fails=0; checks=0
API_PID=""

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() {
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
call() { # call JAR METHOD PATH [JSON]
  local jar="$1" method="$2" path="$3"
  local args=(-s -X "$method" -w $'\n%{http_code}' -H "X-Forwarded-For: ${CALL_IP:-$IP}" -H "Accept-Language: ${LANG_HDR:-en}")
  [ "$jar" != - ] && args+=(-b "$TMP/$jar")
  if [ $# -ge 4 ]; then
    printf '%s' "$4" > "$TMP/body.json"
    args+=(-H 'Content-Type: application/json' --data-binary "@$TMP/body.json")
  fi
  local out; out="$(curl "${args[@]}" "$API$path")"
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
  else fails=$((fails+1)); printf '  FAIL  %s :: %s\n' "$2" "$(echo "$BODY" | head -c 500)"; fi
}
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }
cleanup() {
  [ "${KEEP:-}" = 1 ] || (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag "$TAG" >/dev/null 2>&1)
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT
wait_for() {
  for _ in $(seq 1 "$2"); do curl -s -o /dev/null "$1" && return 0; sleep 1; done
  echo "setup failed: $1 didn't answer"; exit 2
}

echo "start the API on :$PORT"
(cd "$API_DIR" && PUBLIC_FORM_LOADS_PER_MINUTE_PER_IP=1000 PUBLIC_SUBMITS_PER_MINUTE_PER_IP=1000 \
  PUBLIC_SUBMITS_PER_HOUR_PER_RESPONDENT=1000 LOGINS_PER_MINUTE_PER_IP=1000 FORM_DRY_RUNS_PER_MINUTE=1000 \
  exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90

echo "sign in"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag "$TAG" | tail -1)"
login a "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin"
login b "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin"
A_UNIT=$(echo "$FIX" | js d.A.unit_id); B_UNIT=$(echo "$FIX" | js d.B.unit_id)
call a GET "/lookups/roles?limit=100"; A_ROLE=$(echo "$BODY" | js "d.find(r=>r.name==='admin').id")
call b GET "/lookups/roles?limit=100"; B_ROLE=$(echo "$BODY" | js "d.find(r=>r.name==='admin').id")
S=$(date +%s)
fid() { echo "$BODY" | js "d.fields.find(f=>f.key==='$1').id"; } # the id of a question of the form in BODY
sub() { # sub TOKEN ANSWERS_JSON [EXTRA_MEMBERS]  (a public response from a fresh address and IP)
  CALL_IP="10.219.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))" call - POST "/public/forms/$1/submit" \
    "{\"customer\":{\"email\":\"e211c-$S-$RANDOM$RANDOM@example.com\",\"first_name\":\"Ann\",\"last_name\":\"Lee\"},\"answers\":$2${3:-}}"
}
mine() { # mine JAR FORM ANSWERS_JSON [EXTRA_START_MEMBERS] [EXTRA_SUBMIT_MEMBERS] -> starts and submits; BODY, CODE are the submit's
  call "$1" POST /submissions/start "{\"form_id\":$2${4:-}}"; need 201 "start an attempt"
  SID=$(echo "$BODY" | js d.id)
  call "$1" GET "/submissions/$SID/form"; SEEN="$BODY"  # what the browser is sent
  call "$1" POST "/submissions/$SID/submit" "{\"answers\":$3${5:-}}"
}

echo "T2.11.12: the logic check"
call a POST /forms '{"name":"E2E logic check '"$S"'","type":"questionnaire","submitter_type":["customer"],
 "sections":[{"id":1,"title":"Start","order":0,"routes":[{"when":{"==":[1,1]},"to":3}]},{"id":2,"title":"Skipped","order":1},{"id":3,"title":"End","order":2}],
 "fields":[
  {"question":"First","type":"text","key":"first","order":0,"section_id":1},
  {"question":"Never reached","type":"text","key":"second","order":1,"section_id":2},
  {"question":"Last","type":"text","key":"last","order":2,"section_id":3,"visible_if":{"==":[1,2]}}
 ]}'
need 201 "a form with a section no route reaches"
LC=$(echo "$BODY" | js d.id); L1=$(fid first); L2=$(fid second); L3=$(fid last)
call a GET "/forms/$LC/logic-check"; expect 200 "the check"
truthy "d.warnings.some(w=>w.code==='unreached_section'&&w.section_id===2)" "  the skipped section is reported"
truthy "d.warnings.some(w=>w.code==='question_never_shown')" "  and the question that is never shown"
truthy "!d.warnings.some(w=>w.section_id===3&&w.code==='unreached_section')" "  the section a route does reach is not"
call a GET "/forms/$LC/logic-check?version=published"; expect 200 "the published version, too"
call a GET "/forms/$LC/logic-check?version=nope"; expect 422 "an unknown version is refused"
call - GET "/forms/$LC/logic-check"; expect 401 "not without signing in"
call b GET "/forms/$LC/logic-check"; expect 404 "B can't check A's form"
call a PATCH "/forms/$LC" '{"sections":[{"id":1,"title":"Start","order":0,"routes":[{"when":{"==":[{"var":"q.first"},"skip"]},"to":3}]},{"id":2,"title":"Skipped","order":1},{"id":3,"title":"End","order":2}],
 "fields":[{"id":'"$L1"',"question":"First","type":"text","order":0,"section_id":1},{"id":'"$L2"',"question":"Never reached","type":"text","order":1,"section_id":2},{"id":'"$L3"',"question":"Last","type":"text","order":2,"section_id":3,"visible_if":{"==":[{"var":"q.first"},"x"]}}]}'
expect 200 "the route made conditional and the rule fixed"
call a GET "/forms/$LC/logic-check"; truthy "d.warnings.length===0" "  no warnings left"
call a POST "/forms/$LC/dry-run" '{"version":"draft","answers":{"first":"skip"}}'; expect 200 "the path tester, one answer"
truthy "JSON.stringify(d.sections)==='[1,3]'&&d.skipped.includes('second')" "  Start, then End; the skipped section's question is listed"
call a POST "/forms/$LC/dry-run" '{"version":"draft","answers":{"first":"other"}}'
truthy "JSON.stringify(d.sections)==='[1,2,3]'" "  another answer, the whole way"
call b POST "/forms/$LC/dry-run" '{"answers":{}}'; expect 404 "B can't test A's form"

echo "T2.11.13: rules read the respondent's unit and role"
UNIT_FIELDS='[{"question":"First","type":"text","key":"first","order":0,"section_id":1},{"question":"Second","type":"text","key":"second","order":1,"section_id":2,"is_required":true}]'
mkunit() { # mkunit NAME RULE_VALUE_JSON -> a form whose first section ends for respondents whose unit is that
  call a POST /forms '{"name":"'"$1"'","type":"questionnaire","submitter_type":["customer","employee"],
   "sections":[{"id":1,"title":"Start","order":0,"routes":[{"when":{"==":[{"var":"respondent.unit"},'"$2"']},"to":"end"}]},{"id":2,"title":"More","order":1}],
   "fields":'"$UNIT_FIELDS"'}'
}
mkunit "E2E own unit $S" "$A_UNIT"; need 201 "a form that ends early for A's unit"
UF=$(echo "$BODY" | js d.id); UTOKEN=$(echo "$BODY" | js d.public_token); U1=$(fid first); U2=$(fid second)
call a POST "/forms/$UF/dry-run" "{\"answers\":{\"first\":\"x\"},\"respondent\":{\"unit\":$A_UNIT}}"; expect 200 "the path tester as A's unit"
truthy "JSON.stringify(d.sections)==='[1]'&&d.problems.length===0" "  ends after the first section"
call a POST "/forms/$UF/dry-run" "{\"answers\":{\"first\":\"x\"},\"respondent\":{\"unit\":$B_UNIT}}"
truthy "JSON.stringify(d.sections)==='[1,2]'&&d.problems.some(p=>p.key==='second')" "  as another unit, the second section is asked and required"
call a POST "/forms/$UF/dry-run" '{"answers":{"first":"x"}}'
truthy "JSON.stringify(d.sections)==='[1,2]'" "  as a public link (no unit), the same"
call a POST "/forms/$UF/dry-run" '{"answers":{},"respondent":{"unit":"5"}}'; expect 422 "a unit that isn't a number is refused"
call a POST "/forms/$UF/dry-run" '{"answers":{},"respondent":{"role":true}}'; expect 422 "so is a role that isn't"
call a POST "/forms/$UF/dry-run" '{"answers":{},"respondent":{"email":"x"}}'; expect 422 "and anything else about the respondent"
call a POST /forms '{"name":"E2E bad ref","type":"questionnaire","submitter_type":["customer"],
 "fields":[{"question":"Q","type":"text","key":"q","order":0},{"question":"R","type":"text","key":"r","order":1,"visible_if":{"==":[{"var":"respondent.email"},"x"]}}]}'
expect 422 "a rule reading anything else of the respondent is refused"
echo "  signed in as A's admin"
mine a "$UF" "{\"$U1\":\"x\"}"; expect 200 "the first section is the last for A's own unit"
BODY="$SEEN"; truthy "d.respondent.unit===$A_UNIT&&d.respondent.role===$A_ROLE" "  the browser is sent the unit and role of the token"
truthy "d.sections[0].routes.length===1" "  and the rule"
mine a "$UF" "{\"$U1\":\"x\"}" ',"respondent":{"unit":99999,"role":99999},"unit_id":99999' ',"respondent":{"unit":99999},"unit":99999'
expect 200 "a unit and role sent by the client change nothing"
BODY="$SEEN"; truthy "d.respondent.unit===$A_UNIT&&d.respondent.role===$A_ROLE" "  what the browser is sent is still the token's unit and role"
echo "  a unit of another organisation never matches"
mkunit "E2E other org's unit $S" "$B_UNIT"; need 201 "a form that ends early for B's unit"
XF=$(echo "$BODY" | js d.id); X1=$(fid first)
mine a "$XF" "{\"$X1\":\"x\"}"; expect 422 "A's admin still gets the second section"
mine a "$XF" "{\"$X1\":\"x\"}" ",\"respondent\":{\"unit\":$B_UNIT,\"role\":$B_ROLE},\"subject_unit_id\":$B_UNIT" ",\"respondent\":{\"unit\":$B_UNIT}"
expect 422 "even when the client claims B's unit"
echo "  public links have none"
call - GET "/public/forms/$UTOKEN"; truthy "JSON.stringify(d.respondent)==='{}'" "the public form carries no unit or role"
sub "$UTOKEN" "{\"$U1\":\"x\"}"; expect 422 "a public response is asked for the second section"
truthy "d.error==='submissions.field_required'" "  (the rule reads empty)"
sub "$UTOKEN" "{\"$U1\":\"x\"}" ",\"respondent\":{\"unit\":$A_UNIT}"; expect 422 "a public client can't give itself the unit"
sub "$UTOKEN" "{\"$U1\":\"x\",\"$U2\":\"y\"}"; expect 201 "answered in full, accepted"
echo "  isolation"
call b POST /submissions/start "{\"form_id\":$UF}"; expect 404 "B can't start A's form"
call b PATCH "/forms/$UF" '{"settings":{}}'; expect 404 "B can't change it"
echo "  show or hide by role"
call a POST /forms '{"name":"E2E role '"$S"'","type":"questionnaire","submitter_type":["customer","employee"],
 "fields":[{"question":"Q1","type":"text","key":"q1","order":0},{"question":"Admins only","type":"text","key":"q2","order":1,"is_required":true,"visible_if":{"==":[{"var":"respondent.role"},'"$A_ROLE"']}}]}'
need 201 "a question for one role"
RF=$(echo "$BODY" | js d.id); RTOKEN=$(echo "$BODY" | js d.public_token); R1=$(fid q1); R2=$(fid q2)
mine a "$RF" "{\"$R1\":\"x\"}"; expect 422 "the admin must answer it"
mine a "$RF" "{\"$R1\":\"x\",\"$R2\":\"y\"}"; expect 200 "and may"
sub "$RTOKEN" "{\"$R1\":\"x\"}"; expect 201 "a public respondent isn't asked"

echo "T2.11.14: required only when a rule holds"
call a POST /forms '{"name":"E2E required if '"$S"'","type":"questionnaire","submitter_type":["customer","employee"],
 "fields":[
  {"question":"Do you need a call back?","type":"boolean","key":"need","order":0},
  {"question":"Your number","type":"text","key":"number","order":1,"config":{"required_if":{"==":[{"var":"q.need"},true]}}},
  {"question":"Staff note","type":"text","key":"note","order":2,"config":{"required_if":{"==":[{"var":"respondent.unit"},'"$A_UNIT"']}}}
 ]}'
need 201 "a form with two rule-required questions"
RQ=$(echo "$BODY" | js d.id); QTOKEN=$(echo "$BODY" | js d.public_token); Q1=$(fid need); Q2=$(fid number); Q3=$(fid note)
truthy "d.fields.find(f=>f.key==='number').config.required_if['=='][1]===true&&d.fields.find(f=>f.key==='number').is_required===false" "the rule is stored, the question isn't always required"
call - GET "/public/forms/$QTOKEN"; truthy "d.fields.find(f=>f.key==='number').config.required_if" "respondents are sent the rule"
sub "$QTOKEN" "{\"$Q1\":true}"; expect 422 "public: needing a call back without a number is refused"
truthy "d.error==='submissions.field_required'" "  saying it is required"
sub "$QTOKEN" "{\"$Q1\":true,\"$Q2\":\"\"}"; expect 422 "  a blank number is no number"
sub "$QTOKEN" "{\"$Q1\":false}"; expect 201 "not needing one: no number needed"
sub "$QTOKEN" "{\"$Q1\":true,\"$Q2\":\"01234\"}"; expect 201 "needing one with a number: accepted"
sub "$QTOKEN" "{}"; expect 201 "no answers at all: not required (the unit rule reads empty on a public link)"
call a POST "/forms/$RQ/dry-run" "{\"answers\":{\"need\":true}}"; expect 200 "the path tester"
truthy "d.problems.some(p=>p.key==='number'&&p.code==='submissions.field_required')&&!d.problems.some(p=>p.key==='note')" "  names the question the rule made required"
call a POST "/forms/$RQ/dry-run" "{\"answers\":{\"need\":true},\"respondent\":{\"unit\":$A_UNIT}}"
truthy "d.problems.some(p=>p.key==='number')&&d.problems.some(p=>p.key==='note')" "  and the one a unit made required"
LANG_HDR=ar call a POST "/forms/$RQ/dry-run" '{"answers":{"need":true}}'; truthy "/[؀-ۿ]/.test(d.problems[0].detail)" "  in Arabic when asked"
echo "  signed in as A's admin (unit $A_UNIT)"
mine a "$RQ" "{\"$Q1\":false}"; expect 422 "the staff note is required for A's unit"
mine a "$RQ" "{\"$Q1\":false,\"$Q3\":\"seen\"}"; expect 200 "answered, accepted"
mine a "$RQ" "{\"$Q1\":true,\"$Q3\":\"seen\"}"; expect 422 "and the number when a call back is needed"
echo "  saving"
call a PATCH "/forms/$RQ" '{"fields":[{"id":'"$Q1"',"question":"Do you need a call back?","type":"boolean","order":0},{"id":'"$Q2"',"question":"Your number","type":"text","order":1,"config":{"required_if":{"==":[{"var":"q.note"},"x"]}}},{"id":'"$Q3"',"question":"Staff note","type":"text","order":2}]}'
expect 422 "a rule reading a question that comes later is refused"
truthy "d.error==='forms.rule_reads_later_question'" "  with its reason"
call a PATCH "/forms/$RQ" '{"fields":[{"id":'"$Q1"',"question":"Do you need a call back?","type":"boolean","order":0},{"id":'"$Q2"',"question":"Your number","type":"text","order":1,"config":{"required_if":{"nope":[1]}}},{"id":'"$Q3"',"question":"Staff note","type":"text","order":2}]}'
expect 422 "so is a rule that isn't one"
call b PATCH "/forms/$RQ" '{"fields":[]}'; expect 404 "B can't change A's rules"
call b POST "/forms/$RQ/dry-run" '{"answers":{}}'; expect 404 "or test them"

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
