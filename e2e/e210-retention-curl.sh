#!/usr/bin/env bash
# E2.10 T2.10.24 data retention end to end with plain curl, against the real
# database.
#
# Admin-only settings (days 30 to 36500, delete or anonymise); the daily job
# anonymises or deletes only the organisation that set a period, and only
# responses older than it; an anonymised response keeps its choices and score
# but loses who answered and what they wrote; a customer left with no
# response is anonymised or deleted; a customer's data can be exported and
# erased by the admin; another organisation's customer is a 404 for all of
# it; the audit log keeps every entry.
#
# Starts its own cx-api on $PORT (default 8013) against cx-api/.env's
# database and stops it at the end. The job is run by calling the service for
# the fixture's own organisations (never for the others in the database).
# Writes: the two organisations of the isolation fixture (tag e210r) and
# everything in them, all removed at the end (KEEP=1 keeps them).
#   Usage: bash e2e/e210-retention-curl.sh
set -u
PORT="${PORT:-8013}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
IP="10.213.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
fails=0; checks=0
API_PID=""

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() {
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# call JAR METHOD PATH [JSON] [extra curl args...]; JAR "-" is nobody signed in
call() {
  local jar="$1" method="$2" path="$3"; shift 3
  local args=(-s -X "$method" -w $'\n%{http_code}' -H "X-Forwarded-For: $IP" -D "$TMP/headers")
  [ "$jar" != - ] && args+=(-b "$TMP/$jar")
  if [ $# -ge 1 ] && [ -n "$1" ]; then
    printf '%s' "$1" > "$TMP/body.json"
    args+=(-H 'Content-Type: application/json' --data-binary "@$TMP/body.json")
  fi
  [ $# -ge 1 ] && shift
  local out; out="$(curl "${args[@]}" "$@" "$API$path")"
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
same() { # same ACTUAL WANTED WHAT
  checks=$((checks+1))
  if [ "$1" = "$2" ]; then printf '  ok    %s\n' "$3"
  else fails=$((fails+1)); printf '  FAIL  %s :: got "%s", wanted "%s"\n' "$3" "$1" "$2"; fi
}
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }
cleanup() {
  if [ "${KEEP:-}" != 1 ]; then
    (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag e210r >/dev/null 2>&1)
  fi
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT
wait_for() { # wait_for URL SECONDS
  for _ in $(seq 1 "$2"); do curl -s -o /dev/null "$1" && return 0; sleep 1; done
  echo "setup failed: $1 didn't answer"; exit 2
}
# in the API's own code and database: age SUBMISSION_IDS by 400 days / run the job for one organisation
age() { (cd "$API_DIR" && "$PY" -c "
import sys
from sqlalchemy import text
from db import system_session
with system_session() as db:
    db.execute(text(\"update submissions set submitted_at = now() - interval '400 days', started_at = now() - interval '400 days' where id = any(:ids)\"), {'ids': [int(x) for x in sys.argv[1:]]})
    db.commit()
" "$@"); }
run_job() { (cd "$API_DIR" && "$PY" -c "
import sys, json
import models
from db import system_session
from modules.retention import service
with system_session() as db:
    print(json.dumps(service.apply_for_organisation(db, int(sys.argv[1])).model_dump()))
" "$1" | tail -1); }

echo "start the API"
(cd "$API_DIR" && PUBLIC_FORM_LOADS_PER_MINUTE_PER_IP=1000 PUBLIC_SUBMITS_PER_MINUTE_PER_IP=1000 \
  exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90
(cd "$API_DIR" && "$PY" -c "from common.worker.registry import JOBS; assert JOBS['retention.apply'].every_seconds == 86400") \
  || { echo "setup failed: the retention job isn't registered daily"; exit 2; }

echo "sign in"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag e210r | tail -1)"
A_ORG=$(echo "$FIX" | js d.A.org_id); B_ORG=$(echo "$FIX" | js d.B.org_id)
login a "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in"
login b "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin signs in"
login agent agent@acme.com; need 200 "an agent signs in"
S=$(date +%s)

echo "settings"
call agent GET /retention/settings; expect 403 "an agent can't read the settings"
call agent PUT /retention/settings '{"retention_days":90}'; expect 403 "an agent can't change them"
call a GET /retention/settings; expect 200 "A reads its settings"
truthy "d.retention_days===null&&d.retention_action==='anonymise'" "nothing is deleted unless asked"
call a PUT /retention/settings '{"retention_days":10}'; expect 422 "fewer than 30 days is refused"
call a PUT /retention/settings '{"retention_days":99999}'; expect 422 "so is more than 100 years"
call a PUT /retention/settings '{"retention_days":90,"retention_action":"burn"}'; expect 422 "an unknown action is refused"
call a PUT /retention/settings "{\"retention_days\":90,\"retention_action\":\"anonymise\",\"organisation_id\":$B_ORG}"; expect 200 "A sets 90 days (an organisation in the body is ignored)"
call b GET /retention/settings; truthy "d.retention_days===null" "B's settings didn't move"
call a GET "/audit/events?actions=organisation.retention_changed&entity_type=organisation&entity_id=$A_ORG"
truthy "d.items.length>=1" "the change is in A's audit log"
call b GET "/audit/events?actions=organisation.retention_changed"; truthy "d.items.length===0" "B's audit log has none of it"

echo "responses and customers"
FIELDS='[{"question":"How was it?","type":"single_choice","options":["Good","Bad"],"order":0,"is_required":true},{"question":"Anything else?","type":"long_text","order":1}]'
mkform() { call "$1" POST /forms "{\"name\":\"E2E retention $2 $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"fields\":$FIELDS}"; need 201 "$2 form"; }
mkform a A; A_TOKEN=$(echo "$BODY" | js d.public_token); A_Q=$(echo "$BODY" | js "d.fields.find(f=>f.order===0).id"); A_T=$(echo "$BODY" | js "d.fields.find(f=>f.order===1).id")
mkform b B; B_TOKEN=$(echo "$BODY" | js d.public_token); B_Q=$(echo "$BODY" | js "d.fields.find(f=>f.order===0).id"); B_T=$(echo "$BODY" | js "d.fields.find(f=>f.order===1).id")
answer() { # answer TOKEN Q T EMAIL NAME  -> SUB
  call - POST "/public/forms/$1/submit" "{\"customer\":{\"email\":\"$4\",\"first_name\":\"$5\",\"last_name\":\"Tester\",\"phone\":\"+2010$S\"},\"answers\":{\"$2\":\"Good\",\"$3\":\"private words of $5\"}}"
  need 201 "$5 answers"; SUB=$(echo "$BODY" | js "d.id||d.submission_id||d.submission.id")
}
SAME="same-$S@example.com"
answer "$A_TOKEN" "$A_Q" "$A_T" "old-a-$S@example.com" Olga; A_OLD=$SUB
answer "$A_TOKEN" "$A_Q" "$A_T" "$SAME" Sam; A_SAME=$SUB
answer "$A_TOKEN" "$A_Q" "$A_T" "gone-a-$S@example.com" Gina; A_GONE=$SUB
answer "$A_TOKEN" "$A_Q" "$A_T" "new-a-$S@example.com" Nina; A_NEW=$SUB
answer "$B_TOKEN" "$B_Q" "$B_T" "$SAME" Sam; B_SAME=$SUB
answer "$B_TOKEN" "$B_Q" "$B_T" "old-b-$S@example.com" Bea; B_OLD=$SUB
custid() { call "$1" GET "/customers?search=$2"; echo "$BODY" | js "d.items[0].id"; }
C_OLGA=$(custid a "old-a-$S"); C_SAMA=$(custid a "$SAME"); C_GINA=$(custid a "gone-a-$S"); C_NINA=$(custid a "new-a-$S")
C_SAMB=$(custid b "$SAME"); C_BEA=$(custid b "old-b-$S")
[ "$C_SAMA" != "$C_SAMB" ] || { echo "setup failed: the same email should be two customers"; exit 2; }

echo "export"
call agent GET "/retention/customers/$C_OLGA/export"; expect 403 "an agent can't export"
call b GET "/retention/customers/$C_OLGA/export"; expect 404 "B can't export A's customer"
call b GET "/retention/customers/$C_SAMA/export"; expect 404 "not even one with B's customer's email"
call a GET "/retention/customers/99999999/export"; expect 404 "a missing customer looks the same"
call a GET "/retention/customers/$C_SAMA/export"; expect 200 "A exports its customer"
truthy "d.customer.email==='$SAME'&&d.responses.length===1&&d.responses[0].id===$A_SAME&&JSON.stringify(d).includes('private words of Sam')" "A's data is in it"
truthy "!JSON.stringify(d).includes('old-b-$S')&&d.responses.every(r=>r.id!==$B_SAME)" "and none of B's"
call a GET "/audit/events?actions=customer.exported&entity_type=customer&entity_id=$C_SAMA"
truthy "d.items.length===1&&!JSON.stringify(d).includes('$SAME')" "the export is audited, without the personal data"
call b GET "/audit/events?actions=customer.exported"; truthy "d.items.length===0" "B's audit log has none of it"

echo "erase isolation"
call b POST "/retention/customers/$C_GINA/erase" '{"mode":"delete"}'; expect 404 "B can't erase A's customer"
call agent POST "/retention/customers/$C_GINA/erase" '{}'; expect 403 "an agent can't erase"
call a GET "/customers/$C_GINA"; truthy "d.email==='gone-a-$S@example.com'" "A's customer is untouched"
call a GET "/submissions/$A_GONE"; expect 200 "and so is the response"

echo "the daily job"
age "$A_OLD" "$A_SAME" "$B_OLD" "$B_SAME"
same "$(run_job "$B_ORG" | js "Object.values(d).join(',')")" "0,0,0,0" "B set no period: nothing happens to its old responses"
call b GET "/submissions/$B_OLD"; expect 200 "B's old response is still there"
call b GET "/customers/$C_BEA"; truthy "d.first_name==='Bea'" "and its customer"
OUT="$(run_job "$A_ORG")"
same "$(echo "$OUT" | js "d.responses_anonymised+','+d.customers_anonymised+','+d.responses_deleted")" "2,2,0" "A: two old responses and their two customers anonymised"
call a GET "/submissions/$A_OLD/detail"; expect 200 "the old response stays for statistics"
truthy "d.customer_id===null&&Object.values(d.answers).includes('Good')&&!JSON.stringify(d).includes('private words')&&!JSON.stringify(d).includes('old-a-$S')" "without who answered or what they wrote, the choice kept"
call a GET "/customers/$C_OLGA"; truthy "d.first_name==='Anonymised'&&d.email.endsWith('@anonymised.invalid')&&d.phone===null" "the customer is blanked"
call a GET "/submissions/$A_NEW/detail"; truthy "JSON.stringify(d).includes('private words of Nina')" "a recent response is untouched"
call a GET "/customers/$C_NINA"; truthy "d.first_name==='Nina'" "and its customer"
call a GET "/customers/$C_GINA"; truthy "d.first_name==='Gina'" "a customer with no old response is untouched"
call b GET "/customers/$C_SAMB"; truthy "d.first_name==='Sam'&&d.email==='$SAME'" "B's customer with the same email is untouched"
call b GET "/submissions/$B_SAME/detail"; truthy "JSON.stringify(d).includes('private words of Sam')" "and B's old response"
same "$(run_job "$A_ORG" | js "d.responses_anonymised")" 0 "a second run does nothing"

echo "delete mode"
call b PUT /retention/settings '{"retention_days":30,"retention_action":"delete"}'; expect 200 "B sets 30 days and delete"
OUT="$(run_job "$B_ORG")"
same "$(echo "$OUT" | js "d.responses_deleted+','+d.customers_deleted")" "2,2" "B: two old responses and their customers deleted"
call b GET "/submissions/$B_OLD"; expect 404 "B's old response is gone"
call b GET "/customers/$C_BEA"; expect 404 "and its customer"
call a GET "/submissions/$A_NEW"; expect 200 "A's responses are not touched by B's run"
call a GET "/customers/$C_SAMA"; truthy "d.email.endsWith('@anonymised.invalid')" "A's anonymised customer is as it was"

echo "erase on request"
call a POST "/retention/customers/$C_GINA/erase" '{"mode":"delete"}'; expect 200 "A erases a customer"
truthy "d.mode==='delete'&&d.responses_deleted===1&&d.customers_deleted===1" "their response and record are deleted"
call a GET "/customers/$C_GINA"; expect 404 "the customer is gone"
call a GET "/submissions/$A_GONE"; expect 404 "and the response"
call a POST "/retention/customers/$C_NINA/erase" '{}'; expect 200 "the default is the organisation's setting"
truthy "d.mode==='anonymise'&&d.responses_anonymised===1&&d.customers_anonymised===1" "anonymise for A"
call a GET "/submissions/$A_NEW/detail"; truthy "d.customer_id===null&&!JSON.stringify(d).includes('private words')" "Nina's response is anonymised"
call a GET "/customers/$C_NINA"; truthy "d.first_name==='Anonymised'" "and Nina's record"

echo "the audit log keeps everything"
call a GET "/audit/events?actions=retention.applied&actions=customer.erased&actions=customer.exported&actions=organisation.retention_changed&limit=100"
truthy "['retention.applied','customer.erased','customer.exported','organisation.retention_changed'].every(a=>d.items.some(i=>i.action===a))" "A's log has the run, the erasures, the export and the setting change"
truthy "d.items.filter(i=>i.action==='customer.erased').length===2&&!JSON.stringify(d).includes('@example.com')" "and no personal data in them"
call b GET "/audit/events?actions=retention.applied&actions=customer.erased&limit=100"
truthy "d.items.length===1&&d.items[0].action==='retention.applied'&&d.items[0].data.responses_deleted===2" "B's log has only B's run"

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
