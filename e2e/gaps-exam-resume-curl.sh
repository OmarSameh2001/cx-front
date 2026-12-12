#!/usr/bin/env bash
# Leaving an exam and coming back, the server side, with plain curl.
#
# The exam page keeps a taker in the exam (e2e/gaps-exam-leave.spec.ts); if
# they leave anyway, the server must carry on with the same attempt: same id,
# same attempt number, the clock not restarted, the saved answers kept. A
# handed-in attempt is locked; a new start is the next attempt, until
# max_attempts. Nobody else in the organisation, and nobody in the other one,
# can read or touch the attempt.
#
#   Starts its own API on $PORT (default 8022) and stops it at the end.
#   Writes: two employees and an exam in organisation A of the isolation
#   fixture (tag gapsexam), removed at the end (KEEP=1 keeps them).
#   Usage: bash e2e/gaps-exam-resume-curl.sh
set -u
PORT="${PORT:-8022}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=gapsexam
IP="10.232.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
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
  local args=(-s -X "$method" -w $'\n%{http_code}' -H "X-Forwarded-For: $IP")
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
missing() { # another organisation's or person's attempt: 404 (403 is fine for a person in the same org)
  checks=$((checks+1))
  if [[ "$CODE" == 404 || ( "${2:-}" == same-org && "$CODE" == 403 ) ]]; then printf '  ok    %s %s\n' "$CODE" "$1"
  else fails=$((fails+1)); printf '  FAIL  %s %s :: %s\n' "$CODE" "$1" "$(echo "$BODY" | head -c 300)"; fi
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
(cd "$API_DIR" && LOGINS_PER_MINUTE_PER_IP=1000 exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90

echo "sign in"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag "$TAG" | tail -1)"
login a "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin"
login b "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin"
A_UNIT=$(echo "$FIX" | js d.A.unit_id)
S=$(date +%s)
for who in t o; do
  call a POST /employees "{\"first_name\":\"Gap\",\"last_name\":\"Exam$who$S\",\"username\":\"gapsexam_${who}_$S\",\"email\":\"gapsexam-$who-$S@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$A_UNIT}"
  need 201 "employee $who"
  login "$who" "gapsexam-$who-$S@example.com"; need 200 "employee $who signs in"
done

call a POST /forms '{
 "name":"E2E exam resume '"$S"'","type":"exam","submitter_type":["employee"],
 "settings":{"time_limit_minutes":30,"max_attempts":2},
 "fields":[
  {"key":"add","question":"Two and two?","type":"single_choice","options":["3","4"],"right_answer":"4","score_weight":1,"order":0},
  {"key":"city","question":"Capital of Egypt?","type":"single_choice","options":["Cairo","Alexandria"],"right_answer":"Cairo","score_weight":1,"order":1}
 ]}'
need 201 "the exam"
EXAM=$(echo "$BODY" | js d.id)
ADD=$(echo "$BODY" | js "d.fields.find(f=>f.key==='add').id"); CITY=$(echo "$BODY" | js "d.fields.find(f=>f.key==='city').id")

echo "the taker starts, saves, and leaves"
call t POST /submissions/start "{\"form_id\":$EXAM}"; expect 201 "attempt 1 starts"
SID=$(echo "$BODY" | js d.id); EXPIRES=$(echo "$BODY" | js d.expires_at)
truthy "d.status==='in_progress' && d.attempt_number===1 && d.expires_at" "  in progress, attempt 1, with a deadline"
truthy "Math.abs(Date.parse(d.expires_at)-Date.parse(d.started_at)-30*60000)<5000" "  30 minutes from the start"
call t PATCH "/submissions/$SID/draft" "{\"answers\":{\"$ADD\":\"4\"}}"; expect 200 "an answer is saved"
sleep 2

echo "coming back is the same attempt"
call t POST /submissions/start "{\"form_id\":$EXAM}"; expect 201 "starting again answers"
truthy "d.id===$SID && d.attempt_number===1" "  with the same attempt"
truthy "d.expires_at==='$EXPIRES'" "  and the clock not restarted"
call t GET "/submissions/$SID/form"; expect 200 "the form of the attempt"
truthy "d.answers['$ADD']==='4' && !('$CITY' in d.answers)" "  with the saved answer, and nothing else"
truthy "!JSON.stringify(d).includes('right_answer')" "  and no answer key"
call a GET "/submissions?form_id=$EXAM"
truthy "d.total===1" "the admin sees one attempt, not two"

echo "nobody else reaches the attempt"
call o GET "/submissions/$SID/form"; missing "a colleague can't read it" same-org
call o PATCH "/submissions/$SID/draft" "{\"answers\":{\"$ADD\":\"3\"}}"; missing "  nor change it" same-org
call o POST "/submissions/$SID/submit" "{\"answers\":{\"$ADD\":\"3\"}}"; missing "  nor hand it in" same-org
call b GET "/submissions/$SID"; missing "the other organisation can't read it"
call b GET "/submissions/$SID/form"; missing "  nor its form"
call b PATCH "/submissions/$SID/draft" "{\"answers\":{\"$ADD\":\"3\"}}"; missing "  nor change it"
call b POST "/submissions/$SID/submit" "{\"answers\":{\"$ADD\":\"3\"}}"; missing "  nor hand it in"
call b POST /submissions/start "{\"form_id\":$EXAM}"; missing "  nor start A's exam"
call t GET "/submissions/$SID/form"
truthy "d.answers['$ADD']==='4'" "the answer is still the taker's"

echo "handed in, it is locked; the next start is attempt 2"
call t POST "/submissions/$SID/submit" "{\"answers\":{\"$ADD\":\"4\",\"$CITY\":\"Cairo\"}}"; expect 200 "attempt 1 is handed in"
call t PATCH "/submissions/$SID/draft" "{\"answers\":{\"$ADD\":\"3\"}}"; expect 409 "  its draft can't change any more"
call t POST "/submissions/$SID/submit" "{\"answers\":{\"$ADD\":\"3\"}}"; expect 409 "  nor can it be handed in twice"
call t POST /submissions/start "{\"form_id\":$EXAM}"; expect 201 "a new start"
truthy "d.id!==$SID && d.attempt_number===2 && d.status==='in_progress'" "  is attempt 2"
SID2=$(echo "$BODY" | js d.id)
call t GET "/submissions/$SID2/form"
truthy "Object.keys(d.answers).length===0" "  and starts empty"
call t POST "/submissions/$SID2/submit" "{\"answers\":{\"$ADD\":\"3\"}}"; expect 200 "attempt 2 is handed in"
call t POST /submissions/start "{\"form_id\":$EXAM}"; expect 409 "no third attempt"
truthy "d.error==='submissions.attempts_used'" "  named submissions.attempts_used"

echo
echo "$checks checks, $fails failed"
[ "$fails" -eq 0 ]
