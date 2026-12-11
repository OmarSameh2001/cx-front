#!/usr/bin/env bash
# E2.11 quick wins, batch A, end to end with plain curl against the real database.
#
# T2.11.1  OMR and a decimals setting on currency questions
# T2.11.2  hide_question_numbers reaches the public form
# T2.11.4  the overview carries points next to the percent
# T2.11.6  an ending can send respondents on to another form of the same
#          organisation: checked on save and again when the ending is served;
#          another organisation's form, an unpublished one and the form itself
#          are refused
#
#   Starts its own API on $PORT (default 8016), and stops it at the end.
#   Writes: forms in each organisation of the isolation fixture (tag e211a),
#   removed at the end (KEEP=1 keeps them).
#   Usage: bash e2e/e211-a-curl.sh
set -u
PORT="${PORT:-8016}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=e211a
IP="10.214.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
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

form() { # form JAR NAME [EXTRA_FIELDS_JSON] -> BODY
  call "$1" POST /forms '{"name":"'"$2"'","type":"questionnaire","submitter_type":["customer"],
    "fields":[{"question":"Price","type":"currency","key":"price","order":0,"config":{"currency":"OMR"}}'"${3:-}"']}'
}

echo "forms: A's follow-up, B's form, A's main form"
form a "E2E follow-up $S"; need 201 "A's follow-up"; NEXT_A=$(echo "$BODY" | js d.id); NEXT_TOKEN=$(echo "$BODY" | js d.public_token)
form b "E2E other org $S"; need 201 "B's form"; B_FORM=$(echo "$BODY" | js d.id)
form a "E2E main $S"; need 201 "A's main form"; MAIN=$(echo "$BODY" | js d.id); TOKEN=$(echo "$BODY" | js d.public_token)
truthy "d.fields[0].config.currency==='OMR'" "OMR is accepted as a currency"
call a GET "/forms/$MAIN"; truthy "d.settings.hide_question_numbers===false&&d.fields[0].config.decimals==null" "defaults: numbers shown, the currency's own decimals"

echo "T2.11.1: decimals"
call a PATCH "/forms/$MAIN" '{"fields":[{"question":"Price","type":"currency","key":"price","order":0,"config":{"currency":"OMR","decimals":4}}]}'
expect 422 "four decimals is refused"
call a PATCH "/forms/$MAIN" '{"fields":[{"question":"Price","type":"currency","key":"price","order":0,"config":{"currency":"XYZ"}}]}'
expect 422 "an unknown currency is refused"
call a GET "/forms/$MAIN"; PRICE=$(echo "$BODY" | js "d.fields.find(f=>f.key==='price').id")
answer() { call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"e211a-$S-$RANDOM@example.com\",\"first_name\":\"Ann\",\"last_name\":\"Lee\"},\"answers\":{\"$PRICE\":$1}}"; }
CALL_IP="10.215.1.1" answer 12.345; expect 201 "12.345 OMR (three decimals)"
CALL_IP="10.215.1.2" answer 12.3456; expect 422 "12.3456 OMR (four) is refused"
truthy "/3 decimal/.test(d.detail)" "  and says 3 places"
LANG_HDR=ar CALL_IP="10.215.1.3" answer 12.3456; truthy "/[؀-ۿ]/.test(d.detail)" "  in Arabic when asked"

echo "T2.11.2: question numbers"
call - GET "/public/forms/$TOKEN"; truthy "d.hide_question_numbers===false" "shown by default"
call a PATCH "/forms/$MAIN" '{"settings":{"hide_question_numbers":true}}'; expect 200 "switched off"
call - GET "/public/forms/$TOKEN"; truthy "d.hide_question_numbers===true" "the public form says so"
call a PATCH "/forms/$MAIN" '{"settings":{"hide_question_numbers":"maybe"}}'; expect 422 "not a boolean"

echo "T2.11.6: an ending sends on to another form"
ending() { printf '{"settings":{"endings":[{"id":1,"title":"On","message":"Next","next_form_id":%s}]}}' "$1"; }
call a PATCH "/forms/$MAIN" "$(ending "$NEXT_A")"; expect 200 "A's own follow-up is accepted"
truthy "d.settings.endings[0].next_form_id===$NEXT_A" "  and kept"
call a PATCH "/forms/$MAIN" "$(ending "$B_FORM")"; expect 422 "another organisation's form is refused"
truthy "d.error==='forms.ending_next_form_unknown'" "  as unknown, not as forbidden"
call b PATCH "/forms/$B_FORM" "$(ending "$NEXT_A")"; expect 422 "B can't point at A's form either"
call a PATCH "/forms/$MAIN" "$(ending 999999999)"; expect 422 "a form that doesn't exist"
call a PATCH "/forms/$MAIN" "$(ending "$MAIN")"; expect 422 "the form itself"
truthy "d.error==='forms.ending_next_form_self'" "  says so"
call a PATCH "/forms/$MAIN" '{"settings":{"endings":[{"id":1,"title":"On","redirect_url":"https://example.com","next_form_id":'"$NEXT_A"'}]}}'
expect 422 "a link and a form together"
call a PATCH "/forms/$MAIN" "$(ending "$NEXT_A")"; need 200 "restored"
CALL_IP="10.215.2.1" answer 1.5; expect 201 "a response to the main form"
truthy "d.ending.next_form_token==='$NEXT_TOKEN'" "  its ending carries the follow-up's link"
call a DELETE "/forms/$NEXT_A/public-token"; expect 200 "the follow-up's link is revoked"
CALL_IP="10.215.2.2" answer 1.5; expect 201 "another response"
truthy "d.ending.title==='On'&&!d.ending.next_form_token" "  the ending shows, with nowhere to go on to"
call a PATCH "/forms/$MAIN" "$(ending "$NEXT_A")"; expect 422 "a form without a public link can't be picked"

echo "T2.11.4: points"
call a POST /results/overview "{\"form_id\":$MAIN}"; expect 200 "the overview"
truthy "'average_points' in d&&'average_max_points' in d" "  carries points next to the percent"
call b POST /results/overview "{\"form_id\":$MAIN}"; expect 404 "another organisation's overview"

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
