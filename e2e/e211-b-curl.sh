#!/usr/bin/env bash
# E2.11 quick wins, batch B, end to end with plain curl against the real database.
#
# T2.11.8  a response limit: the form closes after N responses (public, and
#          for signed-in respondents), checked under the form's lock so
#          responses sent at the same moment can't take more places than
#          there are; the closed message wins when the form has one
# T2.11.9  "None of the above": refused together with other options
# T2.11.10 a consent notice: refused without the tick, the time is kept
# T2.11.11 an email copy of the answers: none on anonymous forms
# and the other organisation can't read or change any of it.
#
#   Starts its own API on $PORT (default 8017), and stops it at the end.
#   Writes: forms in each organisation of the isolation fixture (tag e211b),
#   removed at the end (KEEP=1 keeps them).
#   Usage: bash e2e/e211-b-curl.sh
set -u
PORT="${PORT:-8017}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=e211b
IP="10.216.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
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
  PUBLIC_SUBMITS_PER_HOUR_PER_RESPONDENT=1000 LOGINS_PER_MINUTE_PER_IP=1000 \
  exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90

echo "sign in"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag "$TAG" | tail -1)"
login a "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin"
login b "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin"
S=$(date +%s)
DEFAULT_FIELDS='[{"question":"Pick one","type":"single_choice","key":"one","order":0,"options":["A","B"]},{"question":"Colours","type":"multi_choice","key":"colours","order":1,"options":["Red","Blue","None of the above"],"config":{"exclusive_option":"None of the above"}}]'
mk() { # mk JAR NAME SETTINGS_JSON [FIELDS_JSON] -> BODY (a questionnaire: a single-choice and a multi-choice question)
  local fields="${4:-$DEFAULT_FIELDS}"
  call "$1" POST /forms '{"name":"'"$2"'","type":"questionnaire","submitter_type":["customer","employee"],"settings":'"$3"',"fields":'"$fields"'}'
}
publish() { :; } # a new form is published when it is created
ids() { # fills F, TOKEN, Q1, Q2 from BODY of a created form
  F=$(echo "$BODY" | js d.id); TOKEN=$(echo "$BODY" | js d.public_token)
  Q1=$(echo "$BODY" | js "d.fields.find(f=>f.key==='one').id"); Q2=$(echo "$BODY" | js "d.fields.find(f=>f.key==='colours').id")
}
submit() { # submit TOKEN EXTRA_JSON_MEMBERS  (a fresh email each time)
  call - POST "/public/forms/$1/submit" "{\"customer\":{\"email\":\"e211b-$S-$RANDOM$RANDOM@example.com\",\"first_name\":\"Ann\",\"last_name\":\"Lee\"},\"answers\":{\"$Q1\":\"A\"}$2}"
}

pick() { # pick TOKEN COLOURS_JSON  (answers both questions)
  call - POST "/public/forms/$1/submit" "{\"customer\":{\"email\":\"e211b-$S-$RANDOM$RANDOM@example.com\",\"first_name\":\"Ann\",\"last_name\":\"Lee\"},\"answers\":{\"$Q1\":\"A\",\"$Q2\":$2}}"
}

echo "T2.11.8: response limit"
mk a "E2E limit $S" '{"response_limit":3}'; need 201 "A's limited form"; ids; LIM=$F; LIM_TOKEN=$TOKEN; LQ1=$Q1; LQ2=$Q2
truthy "d.settings.response_limit===3" "the limit is stored"
publish a "$LIM"
call a PATCH "/forms/$LIM" '{"settings":{"response_limit":0}}'; expect 422 "a limit of 0 is refused"
call a PATCH "/forms/$LIM" '{"settings":{"response_limit":"many"}}'; expect 422 "not a number"
call - GET "/public/forms/$LIM_TOKEN"; truthy "d.availability==='open'" "open with room left"
# six respondents at the same moment, three places
RACERS=""
for i in 1 2 3 4 5 6; do
  ( printf '{"customer":{"email":"e211b-%s-c%s@example.com","first_name":"Ann","last_name":"Lee"},"answers":{"%s":"A"}}' "$S" "$i" "$LQ1" > "$TMP/race$i.json"
    curl -s -o "$TMP/race$i.out" -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' -H "X-Forwarded-For: 10.217.1.$i" \
      --data-binary "@$TMP/race$i.json" "$API/public/forms/$LIM_TOKEN/submit" > "$TMP/race$i.code" ) &
  RACERS="$RACERS $!"
done
wait $RACERS
GOOD=$(cat "$TMP"/race?.code | grep -c '^201$'); FULL=$(cat "$TMP"/race?.code | grep -c '^409$')
[ "$GOOD" = 3 ] && [ "$FULL" = 3 ] && R=200 || R=500
CODE=$R; BODY="created=$GOOD refused=$FULL"; expect 200 "six at once, three places: exactly 3 created and 3 refused"
call - GET "/public/forms/$LIM_TOKEN"; truthy "d.availability==='closed'&&d.fields.length===0" "the full form serves no questions"
CALL_IP="10.217.2.1" Q1=$LQ1 submit "$LIM_TOKEN" ''; expect 409 "a seventh is refused"
truthy "d.error==='public_forms.limit_reached'" "  saying the limit was reached"
LANG_HDR=ar CALL_IP="10.217.2.2" Q1=$LQ1 submit "$LIM_TOKEN" ''; truthy "/[؀-ۿ]/.test(d.detail)" "  in Arabic when asked"
call a PATCH "/forms/$LIM" '{"settings":{"response_limit":4}}'; expect 200 "raising the limit reopens it"
CALL_IP="10.217.2.3" Q1=$LQ1 submit "$LIM_TOKEN" ''; expect 201 "the fourth place"
call a PATCH "/forms/$LIM" '{"settings":{"closed_message":"All places taken"}}'; expect 200 "a closed message"
CALL_IP="10.217.2.4" Q1=$LQ1 submit "$LIM_TOKEN" ''; expect 409 "full again"
truthy "d.error==='forms.closed_message'&&/All places taken/.test(d.detail)" "  the form's own closed message is what is said"
call - GET "/public/forms/$LIM_TOKEN"; truthy "d.closed_message==='All places taken'" "  and what the public form shows"
echo "  signed-in respondents"
call a POST /submissions/start "{\"form_id\":$LIM}"; expect 409 "starting a full form is refused"
truthy "d.error==='forms.closed_message'" "  with the same message"
echo "  isolation"
call b GET "/forms/$LIM"; expect 404 "B can't read A's form"
call b PATCH "/forms/$LIM" '{"settings":{"response_limit":1000}}'; expect 404 "B can't change A's limit"
mk b "E2E B limit $S" '{"response_limit":1}'; need 201 "B's own limited form"; ids; BF=$F; BTOKEN=$TOKEN; BQ1=$Q1; publish b "$BF"
Q1=$BQ1 CALL_IP="10.217.3.1" submit "$BTOKEN" ''; expect 201 "B's one place"
Q1=$LQ1 CALL_IP="10.217.3.2" submit "$LIM_TOKEN" ''; expect 409 "A's full form is still full"
call a PATCH "/forms/$LIM" '{"settings":{"closed_message":null,"response_limit":100}}'; expect 200 "A's form reopened; B's count never mattered"
CALL_IP="10.217.3.3" Q1=$LQ1 submit "$LIM_TOKEN" ''; expect 201 "A takes responses again (B's response isn't counted)"

echo "T2.11.9: none of the above"
mk a "E2E exclusive $S" '{}'; need 201 "A's form"; ids; EX=$F; EX_TOKEN=$TOKEN; publish a "$EX"
truthy "d.fields.find(f=>f.key==='colours').config.exclusive_option==='None of the above'" "the option is stored"
call - GET "/public/forms/$EX_TOKEN"; truthy "d.fields.find(f=>f.key==='colours').config.exclusive_option==='None of the above'" "  and served to respondents"
CALL_IP="10.217.4.1" pick "$EX_TOKEN" '["Red","None of the above"]'; expect 422 "the option together with another is refused"
truthy "/None of the above/.test(JSON.stringify(d))" "  naming it"
CALL_IP="10.217.4.2" pick "$EX_TOKEN" '"Red,None of the above"'; expect 422 "  also as a comma text"
CALL_IP="10.217.4.3" pick "$EX_TOKEN" '["None of the above"]'; expect 201 "on its own it is fine"
CALL_IP="10.217.4.4" pick "$EX_TOKEN" '["Red","Blue"]'; expect 201 "other options together are fine"
mk a "E2E bad exclusive $S" '{}' '[{"question":"Colours","type":"multi_choice","key":"colours","order":0,"options":["Red","Blue"],"config":{"exclusive_option":"Green"}}]'
expect 422 "an exclusive option that isn't one of the options is refused"
mk a "E2E bad exclusive 2 $S" '{}' '[{"question":"Colours","type":"single_choice","key":"colours","order":0,"options":["Red","Blue"],"config":{"exclusive_option":"Red"}}]'
expect 422 "a single-choice question doesn't have one"

echo "T2.11.10: consent"
mk a "E2E consent $S" '{"consent":{"text":"We keep your answers for a year.","required":true}}'; need 201 "A's form with a notice"; ids; CO=$F; CO_TOKEN=$TOKEN; publish a "$CO"
call - GET "/public/forms/$CO_TOKEN"; truthy "d.consent.text==='We keep your answers for a year.'&&d.consent.required===true" "the notice is served"
CALL_IP="10.217.5.1" submit "$CO_TOKEN" ''; expect 422 "no tick: refused"
truthy "d.error==='public_forms.consent_required'" "  saying why"
CALL_IP="10.217.5.2" submit "$CO_TOKEN" ',"consent":false'; expect 422 "an explicit no: refused"
CALL_IP="10.217.5.3" submit "$CO_TOKEN" ',"consent":true'; expect 201 "ticked: accepted"
SUB=$(echo "$BODY" | js d.submission_id)
call a GET "/submissions/$SUB"; expect 200 "A reads the response"
truthy "typeof d.consent_accepted_at==='string'&&Math.abs(Date.now()-Date.parse(d.consent_accepted_at))<120000" "  the time of the tick is kept (the server's clock)"
call b GET "/submissions/$SUB"; expect 404 "B can't read it"
call b PATCH "/forms/$CO" '{"settings":{"consent":null}}'; expect 404 "B can't remove A's notice"
call a PATCH "/forms/$CO" '{"settings":{"consent":{"text":"  ","required":true}}}'; expect 422 "a blank notice is refused"
call a PATCH "/forms/$CO" '{"settings":{"consent":{"text":"Optional","required":false}}}'; expect 200 "an optional notice"
CALL_IP="10.217.5.4" submit "$CO_TOKEN" ''; expect 201 "  can be left unticked"
call a GET "/submissions/$(echo "$BODY" | js d.submission_id)"; truthy "d.consent_accepted_at===null" "  and nothing is recorded"

echo "T2.11.11: email receipt"
call a GET /notifications/channels; EMAIL_ON=$(echo "$BODY" | js "(d.channels||[]).some(c=>c.channel==='email'&&c.enabled)")
mk a "E2E receipt $S" '{"email_receipt":true}'; need 201 "A's form with receipts"; ids; RC=$F; RC_TOKEN=$TOKEN; publish a "$RC"
call - GET "/public/forms/$RC_TOKEN"; truthy "d.email_receipt===true&&d.anonymous===false" "the public form says a copy is sent"
RADDR="e211b-$S-receipt@example.com"
call - POST "/public/forms/$RC_TOKEN/submit" "{\"customer\":{\"email\":\"$RADDR\",\"first_name\":\"Ann\",\"last_name\":\"Lee\"},\"answers\":{\"$Q1\":\"B\",\"$Q2\":[\"Red\"]},\"locale\":\"en\"}"; expect 201 "a response with an address"
count_receipts() { (cd "$API_DIR" && "$PY" -c "
from db import SystemSession
from sqlalchemy import text
db=SystemSession()
print(db.execute(text(\"select count(*) from notification_deliveries where template='form.receipt' and lower(address)=lower(:a) and organisation_id=:o\"),{'a':'$1','o':$2}).scalar())
print('|'.join(r[0] for r in db.execute(text(\"select params->>'answers' from notification_deliveries where template='form.receipt' and lower(address)=lower(:a)\"),{'a':'$1'})))
" 2>/dev/null); }
A_ORG=$(echo "$FIX" | js d.A.org_id)
OUT="$(count_receipts "$RADDR" "$A_ORG")"; N=$(echo "$OUT" | head -1)
if [ "$EMAIL_ON" = true ]; then
  CODE=$([ "$N" = 1 ] && echo 200 || echo 500); BODY="receipts=$N"; expect 200 "one copy is queued, in the form's organisation"
  CODE=$(echo "$OUT" | tail -1 | grep -q 'Pick one: B' && echo 200 || echo 500); BODY="$OUT"; expect 200 "  with the answers given"
  for i in 1 2 3 4; do CALL_IP="10.217.6.$i"; call - POST "/public/forms/$RC_TOKEN/submit" "{\"customer\":{\"email\":\"$RADDR\",\"first_name\":\"Ann\",\"last_name\":\"Lee\"},\"answers\":{\"$Q1\":\"A\"}}"; done
  N=$(count_receipts "$RADDR" "$A_ORG" | head -1)
  CODE=$([ "$N" -le 3 ] && echo 200 || echo 500); BODY="receipts=$N"; expect 200 "the same address gets at most 3 copies an hour"
else
  echo "  skip  the email channel is off here, so no copy is queued (the tests cover the content and the limits)"
fi
mk a "E2E anonymous receipt $S" '{"email_receipt":true,"anonymous":true}'; need 201 "an anonymous form with receipts on"; ids; AN_TOKEN=$TOKEN
publish a "$F"
call - POST "/public/forms/$AN_TOKEN/submit" "{\"answers\":{\"$Q1\":\"A\"},\"device_id\":\"device-$S-12345\"}"; expect 201 "an anonymous response"
OUT="$(count_receipts "none" "$A_ORG" | head -1)"
CODE=$([ "$OUT" = 0 ] && echo 200 || echo 500); BODY="receipts=$OUT"; expect 200 "  sends nothing"

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
