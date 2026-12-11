#!/usr/bin/env bash
# E2.11 quick wins, batch C, end to end with plain curl against the real database.
#
# T2.11.15 attempt policy: best, latest or average attempt counts in the
#          results overview, summary and export
# T2.11.16 bulk grading: several open answers at once, audited each; another
#          organisation's submission refuses the whole request (404)
# T2.11.17 answer feedback: kept in the answer key, absent from the form the
#          respondent receives, shown only once results are revealed
# T2.11.18 WhatsApp and SMS invitations to assigned customers' phones
# and the other organisation can't read or change any of it.
#
#   Starts its own API on $PORT (default 8019), and stops it at the end.
#   Writes: forms and responses in each organisation of the isolation
#   fixture (tag e211d), removed at the end (KEEP=1 keeps them).
#   Usage: bash e2e/e211-d-curl.sh
set -u
PORT="${PORT:-8019}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=e211d
IP="10.228.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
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
(cd "$API_DIR" && SMS_PROVIDERS=log WHATSAPP_PROVIDERS=log EMAIL_PROVIDERS= PUBLIC_FORM_LOADS_PER_MINUTE_PER_IP=1000 PUBLIC_SUBMITS_PER_MINUTE_PER_IP=1000 \
  PUBLIC_SUBMITS_PER_HOUR_PER_RESPONDENT=1000 LOGINS_PER_MINUTE_PER_IP=1000 FORM_DRY_RUNS_PER_MINUTE=1000 \
  exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90

echo "sign in"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag "$TAG" | tail -1)"
login a "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin"
login b "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin"
A_UNIT=$(echo "$FIX" | js d.A.unit_id)
S=$(date +%s)
fid() { echo "$BODY" | js "d.fields.find(f=>f.key==='$1').id"; } # the id of a question of the form in BODY
sub() { # sub TOKEN ANSWERS_JSON [EXTRA_MEMBERS]  (a public response from a fresh address and IP)
  CALL_IP="10.219.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))" call - POST "/public/forms/$1/submit" \
    "{\"customer\":{\"email\":\"e211d-$S-$RANDOM$RANDOM@example.com\",\"first_name\":\"Ann\",\"last_name\":\"Lee\"},\"answers\":$2${3:-}}"
}
mine() { # mine JAR FORM ANSWERS_JSON [EXTRA_START_MEMBERS] [EXTRA_SUBMIT_MEMBERS] -> starts and submits; BODY, CODE are the submit's
  call "$1" POST /submissions/start "{\"form_id\":$2${4:-}}"; need 201 "start an attempt"
  SID=$(echo "$BODY" | js d.id)
  call "$1" GET "/submissions/$SID/form"; SEEN="$BODY"  # what the browser is sent
  call "$1" POST "/submissions/$SID/submit" "{\"answers\":$3${5:-}}"
}

S=$(date +%s)
fid() { echo "$BODY" | js "d.fields.find(f=>f.key==='$1').id"; } # the id of a question of the form in BODY
call a POST /employees "{\"first_name\":\"Tariq\",\"last_name\":\"Taker$S\",\"username\":\"e211d_t_$S\",\"email\":\"e211d-t-$S@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$A_UNIT}"
need 201 "an employee in A to take the exam"
login t "e211d-t-$S@example.com"; need 200 "the taker signs in"

echo "an exam with an explained choice and an essay"
call a POST /forms '{
 "name":"E2E quick wins D '"$S"'","type":"exam","submitter_type":["employee"],"max_attempts":3,
 "fields":[
  {"key":"pick","question":"Pick A","type":"single_choice","options":["A","B"],"right_answer":"A","score_weight":1,"order":0,
   "scoring":{"feedback":{"A":"Because A is the safe one","B":"B skips the check"}}},
  {"key":"essay","question":"Why?","type":"long_text","score_weight":3,"order":1}
 ]}'
need 201 "the exam"
EXAM=$(echo "$BODY" | js d.id); EXAM_JSON="$BODY"
PICK=$(echo "$EXAM_JSON" | js "d.fields.find(f=>f.key==='pick').id"); ESSAY=$(echo "$EXAM_JSON" | js "d.fields.find(f=>f.key==='essay').id")

echo "T2.11.17: answer feedback is part of the answer key"
truthy "d.fields.find(f=>f.key==='pick').scoring.feedback.A==='Because A is the safe one'" "the creator reads the key with its feedback"
truthy "!JSON.stringify(d.fields.map(f=>f.config)).includes('safe one')" "  it is not in any question's config"
call a PATCH "/forms/$EXAM" '{"fields":[{"id":'"$PICK"',"question":"Pick A","type":"single_choice","options":["A","B"],"right_answer":"A","score_weight":1,"order":0,"scoring":{"feedback":{"A":"Because A is the safe one","B":"B skips the check","C":"gone"}}},{"id":'"$ESSAY"',"question":"Why?","type":"long_text","score_weight":3,"order":1}]}'
expect 200 "feedback for an option the question doesn't have is dropped, not refused"
truthy "!JSON.stringify(d).includes('gone')" "  and not kept"
call a PATCH "/forms/$EXAM" '{"fields":[{"id":'"$PICK"',"question":"Pick A","type":"single_choice","options":["A","B"],"right_answer":"A","score_weight":1,"order":0,"scoring":{"feedback":{"A":""}}},{"id":'"$ESSAY"',"question":"Why?","type":"long_text","score_weight":3,"order":1}]}'
expect 422 "blank feedback is refused"
call a PATCH "/forms/$EXAM" '{"fields":[{"id":'"$PICK"',"question":"Pick A","type":"single_choice","options":["A","B"],"right_answer":"A","score_weight":1,"order":0,"scoring":{"feedback":{"A":"Because A is the safe one","B":"B skips the check"}}},{"id":'"$ESSAY"',"question":"Why?","type":"long_text","score_weight":3,"order":1}]}'
expect 200 "the feedback put back"

attempt() { # attempt JAR PICK_ANSWER ESSAY_TEXT -> starts and submits; SID, CODE and BODY are the submit's, SEEN the form sent before
  call "$1" POST /submissions/start "{\"form_id\":$EXAM}"; need 201 "start an attempt"
  SID=$(echo "$BODY" | js d.id)
  call "$1" GET "/submissions/$SID/form"; SEEN="$BODY"
  call "$1" POST "/submissions/$SID/submit" "{\"answers\":{\"$PICK\":\"$2\",\"$ESSAY\":\"$3\"}}"
}
attempt t B "first try"; expect 200 "attempt 1 by the taker (wrong choice)"; T1=$SID
BODY="$SEEN"; truthy "!JSON.stringify(d).includes('safe one')&&!JSON.stringify(d).includes('skips the check')" "the form the respondent receives has no feedback"
truthy "!JSON.stringify(d).includes('feedback')" "  nor a trace of the key"
attempt t A "second try"; expect 200 "attempt 2 (right)"; T2=$SID
attempt t B "third try"; expect 200 "attempt 3 (wrong)"; T3=$SID
attempt a A "the admin's own"; expect 200 "the admin takes it once, too"; A1=$SID
call t GET "/submissions/$T2/detail"
truthy "d.fields.every(f=>!f.feedback)&&!JSON.stringify(d).includes('safe one')" "results not revealed: the taker sees no feedback"
call a POST "/submissions/$T2/reveal"; expect 200 "the results are revealed to the taker"
call t GET "/submissions/$T2/detail"
truthy "d.fields.find(f=>f.id===$PICK).feedback.A==='Because A is the safe one'" "revealed: the taker reads the explanations"
call b GET "/submissions/$T2/detail"; expect 404 "B can't read A's response, feedback and all"

echo "T2.11.15: the attempt policy"
call a POST /forms '{"name":"E2E attempts '"$S"'","type":"exam","submitter_type":["employee"],"max_attempts":3,
 "fields":[{"key":"pick","question":"Pick A","type":"single_choice","options":["A","B"],"right_answer":"A","score_weight":1,"order":0}]}'
need 201 "an exam with three attempts"
PX=$(echo "$BODY" | js d.id); PP=$(echo "$BODY" | js "d.fields[0].id")
try() { # try JAR ANSWER
  call "$1" POST /submissions/start "{\"form_id\":$PX}"; need 201 "start"
  local id; id=$(echo "$BODY" | js d.id)
  call "$1" POST "/submissions/$id/submit" "{\"answers\":{\"$PP\":\"$2\"}}"; need 200 "submit"
}
try t B; try t A; try t B; try a A
lines() { printf '%s' "$BODY" | grep -c .; }
eqn() { checks=$((checks+1)); if [ "$1" = "$2" ]; then printf '  ok    %s\n' "$3"; else fails=$((fails+1)); printf '  FAIL  %s (got %s, wanted %s)\n' "$3" "$1" "$2"; fi; }
setpolicy() { call a PATCH "/forms/$PX" "{\"settings\":{\"attempt_policy\":\"$1\"}}"; expect 200 "the policy set to $1"; }
overview() { call a POST /results/overview "{\"form_id\":$PX}"; }
overview; expect 200 "every attempt (the default)"
truthy "d.responses===4&&d.scored_responses===4&&Math.round(d.average_score)===50" "  4 responses, average 50"
setpolicy best; overview
truthy "d.responses===2&&Math.round(d.average_score)===100" "  best: one attempt per person, average 100"
call a POST /results/summary "{\"form_id\":$PX}"; truthy "d.questions[0].answered===2" "  the summary counts the best attempts only"
call a POST /results/export "{\"form_id\":$PX,\"format\":\"csv\"}"; expect 200 "  export"
eqn "$(lines)" 3 "  the export has a header and 2 responses"
setpolicy latest; overview
truthy "d.responses===2&&Math.round(d.average_score)===50" "  latest: the taker's last attempt was wrong, the admin's right: 50"
call a POST /results/export "{\"form_id\":$PX,\"format\":\"csv\"}"; eqn "$(lines)" 3 "  export, latest"
setpolicy average; overview
truthy "d.responses===4&&d.scored_responses===4&&Math.round(d.average_score)===67" "  average: every attempt is listed, each person counts once at their mean (33 and 100)"
setpolicy all; call a POST /results/export "{\"form_id\":$PX,\"format\":\"csv\"}"; eqn "$(lines)" 5 "  every attempt: 4 responses in the export"
call a PATCH "/forms/$PX" '{"settings":{"attempt_policy":"worst"}}'; expect 422 "an unknown policy is refused"
call b POST /results/overview "{\"form_id\":$PX}"; expect 404 "B can't read A's results"
call b POST /results/summary "{\"form_id\":$PX}"; expect 404 "or its summary"
call b POST /results/export "{\"form_id\":$PX,\"format\":\"csv\"}"; expect 404 "or export them"
call b PATCH "/forms/$PX" '{"settings":{"attempt_policy":"best"}}'; expect 404 "or change A's policy"

echo "T2.11.16: bulk grading"
BULK=/submissions/grading/bulk
call a POST "$BULK" "{\"items\":[{\"submission_id\":$T1,\"questions\":{\"$ESSAY\":{\"points\":3,\"comment\":\"Great\"}}},{\"submission_id\":$T2,\"questions\":{\"$ESSAY\":{\"points\":1}}},{\"submission_id\":$A1,\"questions\":{\"$ESSAY\":{\"points\":2}}},{\"submission_id\":$T3,\"questions\":{\"$ESSAY\":{\"points\":99}}}]}"
expect 200 "several answers at once"
truthy "d.graded===2&&d.failed===2" "  two graded, two refused"
truthy "d.results.find(r=>r.submission_id===$A1).error==='submissions.grade_own'" "  the admin's own response can't be marked"
truthy "d.results.find(r=>r.submission_id===$T3).error==='submissions.grade_points_too_high'" "  nor more points than the question is worth"
call a GET "/submissions/$T1/detail"; truthy "d.grading.questions['$ESSAY'].points===3&&d.grading.questions['$ESSAY'].comment==='Great'" "  the marks are on the response"
call a GET "/submissions/$T3/detail"; truthy "!d.grading" "  the refused one is untouched"
call a GET "/audit/events?action=submission.graded&limit=50"
truthy "(d.items||d).filter(e=>e.entity_id===$T1).length>=1" "  each graded response is in the audit log"
call a POST "$BULK" "{\"items\":[{\"submission_id\":$T1,\"questions\":{\"$ESSAY\":{\"points\":1}}},{\"submission_id\":$T1,\"questions\":{\"$ESSAY\":{\"points\":2}}}]}"; expect 422 "the same response twice is refused"
call a POST "$BULK" '{"items":[]}'; expect 422 "an empty request is refused"
call t POST "$BULK" "{\"items\":[{\"submission_id\":$T1,\"questions\":{\"$ESSAY\":{\"points\":0}}}]}"
truthy "d.failed===1&&d.results[0].error==='submissions.grade_denied'" "a taker who isn't a reviewer is refused per item"
call - POST "$BULK" "{\"items\":[{\"submission_id\":$T1,\"questions\":{\"$ESSAY\":{\"points\":0}}}]}"; expect 401 "not without signing in"
echo "  isolation"
call b POST "$BULK" "{\"items\":[{\"submission_id\":$T2,\"questions\":{\"$ESSAY\":{\"points\":0,\"comment\":\"B was here\"}}}]}"
expect 404 "B can't grade A's response"
call b POST "$BULK" "{\"items\":[{\"submission_id\":999999999,\"questions\":{\"$ESSAY\":{\"points\":0}}}]}"; expect 404 "and a response that doesn't exist reads the same"
call a POST "$BULK" "{\"items\":[{\"submission_id\":$T3,\"questions\":{\"$ESSAY\":{\"points\":2}}},{\"submission_id\":999999999,\"questions\":{\"$ESSAY\":{\"points\":2}}}]}"
expect 404 "one id that isn't found refuses the whole request"
call a GET "/submissions/$T3/detail"; truthy "!d.grading" "  nothing was graded"
call a GET "/submissions/$T2/detail"; truthy "d.grading.questions['$ESSAY'].comment===null||!d.grading.questions['$ESSAY'].comment" "B's comment never landed"

echo "T2.11.18: WhatsApp and SMS invitations"
call a POST /forms '{"name":"E2E invite '"$S"'","type":"questionnaire","submitter_type":["customer"],
 "fields":[{"question":"How was it?","type":"text","key":"how","order":0}]}'
need 201 "a questionnaire for customers"
QF=$(echo "$BODY" | js d.id)
mkcust() { call a POST /customers "{\"first_name\":\"Cust$1\",\"last_name\":\"E2E\",\"email\":\"e211d-$1-$S@example.com\"${2:+,\"phone\":\"$2\"}}"; need 201 "customer $1"; echo "$BODY" | js d.id; }
C1=$(mkcust 1 "+968 9123 4567" | tail -1); C2=$(mkcust 2 | tail -1); C3=$(mkcust 3 "0501234567" | tail -1)
call a POST "/forms/$QF/customer-assignments" "{\"customer_ids\":[$C1,$C2,$C3]}"; need 201 "assigned"
INVITE="/forms/$QF/customer-assignments/invitations"
call a POST "$INVITE" '{"channel":"whatsapp"}'; expect 202 "WhatsApp invitations"
truthy "d.queued===1&&d.no_phone===2" "  one goes out; one customer has no number, one a national one"
call a GET "/forms/$QF/customer-assignments"
truthy "d.items.find(i=>i.customer_id===$C1).email_status==='queued'&&!d.items.find(i=>i.customer_id===$C2).email_status" "  only the customer with a usable number is marked"
call a POST "$INVITE" '{"channel":"sms"}'; expect 202 "SMS to everyone"
truthy "d.queued===0" "  nobody is invited twice in a day, on any channel"
call a POST "$INVITE" '{}'; expect 409 "email is off here, so email invitations are refused"
call a POST "$INVITE" '{"channel":"telegram"}'; expect 422 "an unknown channel is refused"
call - POST "$INVITE" '{"channel":"sms"}'; expect 401 "not without signing in"
echo "  isolation"
call b POST "$INVITE" '{"channel":"whatsapp"}'; expect 404 "B can't invite A's customers"
call b GET "/forms/$QF/customer-assignments"; expect 404 "or list A's assignments"

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
