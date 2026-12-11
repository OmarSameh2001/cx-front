#!/usr/bin/env bash
# E2.10 form logic end to end with plain curl, against the real database.
#
# T2.10.26: a dry run gives the path, the questions shown, the score and the
# ending a submit gives, lists what a submit would refuse, and saves nothing
# (the form's responses and history don't change). Only those who may see
# the answer key run it; another organisation gets a 404.
#
#   cx-api must be running (python scripts.py dev) on $API (default :8000),
#   on the seeded database. Writes: a form in each organisation of the
#   isolation fixture (tag e210l), and one submission, all removed at the end
#   (KEEP=1 keeps them).
#   Usage: bash e2e/e210-logic-curl.sh
set -u
API="${API:-http://localhost:8000}"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=e210l
IP="10.213.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
fails=0; checks=0

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() {
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
call() { # call JAR METHOD PATH [JSON]
  local jar="$1" method="$2" path="$3"
  local args=(-s -X "$method" -w $'\n%{http_code}' -H "X-Forwarded-For: $IP" -H "Accept-Language: ${LANG_HDR:-en}")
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
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "sign in"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag "$TAG" | tail -1)"
login a "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin"
login b "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin"
A_ORG=$(echo "$FIX" | js d.A.org_id); A_UNIT=$(echo "$FIX" | js d.A.unit_id)
# someone in A who may open forms but not their answer keys
S=$(date +%s)
call a GET /roles; ROLE_READ=$(echo "$BODY" | js "(Array.isArray(d)?d:d.items).find(r=>r.name==='agent'||r.name==='viewer'||!r.is_system)?.id")
call a POST /employees "{\"first_name\":\"Rita\",\"last_name\":\"Reader\",\"username\":\"e210l_r_$S\",\"email\":\"e210l-r-$S@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$A_UNIT,\"role_id\":$ROLE_READ}"
need 201 "a reader in A"
login r "e210l-r-$S@example.com"; need 200 "the reader signs in"

echo "a branching questionnaire with endings"
call a POST /forms '{
 "name":"E2E dry run '"$S"'","type":"questionnaire","submitter_type":["customer"],
 "sections":[{"id":1,"title":"Start","order":0,"next_section_id":3,"routes":[{"when":{"==":[{"var":"q.happy"},false]},"to":2}]},{"id":2,"title":"Unhappy","order":1,"next_section_id":"end"},{"id":3,"title":"Happy","order":2}],
 "settings":{"endings":[{"id":1,"title":"Sorry to hear","section_id":2},{"id":2,"title":"Thanks"}]},
 "fields":[
  {"question":"Happy with us?","type":"boolean","key":"happy","order":0,"section_id":1,"is_required":true},
  {"question":"What went wrong?","type":"long_text","key":"why","order":1,"section_id":2,"is_required":true},
  {"question":"Which branch was it?","type":"dropdown","key":"where","options":["North","South"],"order":2,"section_id":2,"visible_if":{"==":[{"var":"q.why"},"branch"]}},
  {"question":"Rate us","type":"scale","key":"rate","options":["Poor","Great"],"config":{"min":1,"max":5},"order":3,"section_id":3}
 ]}'
need 201 "the form"
FORM=$(echo "$BODY" | js d.id); TOKEN=$(echo "$BODY" | js d.public_token)
call a POST "/forms/$FORM/publish"
call a GET "/submissions?form_id=$FORM&limit=100"; BEFORE=$(echo "$BODY" | js "d.total??d.items.length")
call a GET "/audit/events?entity_type=form&entity_id=$FORM&limit=200"; AUDIT_BEFORE=$(echo "$BODY" | js "d.items.length")

echo "T2.10.26: dry runs"
call a POST "/forms/$FORM/dry-run" '{"answers":{"happy":false,"why":"branch"}}'; expect 200 "unhappy, about a branch"
truthy "d.version>=1&&JSON.stringify(d.sections)==='[1,2]'" "  Start, then Unhappy"
truthy "d.shown.map(q=>q.key).join()==='happy,why,where'" "  the branch question shows"
truthy "d.skipped.includes('rate')" "  the happy section's question is skipped"
truthy "d.ending&&d.ending.title==='Sorry to hear'" "  the unhappy ending"
truthy "d.problems.length===0&&d.score===null" "  nothing refused; not scored"
call a POST "/forms/$FORM/dry-run" '{"answers":{"happy":true,"rate":4,"why":"stale"}}'; expect 200 "happy"
truthy "JSON.stringify(d.sections)==='[1,3]'&&d.shown.map(q=>q.key).join()==='happy,rate'" "  Start, then Happy"
truthy "!Object.values(d.answers).includes('stale')" "  an answer off the path isn't kept"
truthy "d.ending.title==='Thanks'" "  the other ending"
call a POST "/forms/$FORM/dry-run" '{"answers":{"happy":false,"nope":1}}'; expect 200 "unhappy, the reason left out"
truthy "d.problems.some(p=>p.key==='why'&&p.code==='submissions.field_required')&&d.unknown.join()==='nope'" "  a required question left out, an unknown key"
LANG_HDR=ar call a POST "/forms/$FORM/dry-run" '{"answers":{"happy":false}}'
truthy "/[؀-ۿ]/.test(d.problems[0].detail)" "  in Arabic when asked"
call a POST "/forms/$FORM/dry-run" '{"answers":{"happy":true,"rate":9}}'
truthy "d.problems.some(p=>p.key==='rate')" "  an answer out of range"
call a POST "/forms/$FORM/dry-run" '{"version":"draft","answers":{"happy":true}}'; expect 200 "the draft"
truthy "d.version===null" "  says it's the draft"

echo "the same as a real submit"
call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"dry-$S@example.com\",\"first_name\":\"Dee\",\"last_name\":\"Run\"},\"answers\":$(call a GET "/forms/$FORM"; echo "$BODY" | js "JSON.stringify(Object.fromEntries([['happy',false],['why','branch'],['where','North']].map(([k,v])=>[String(d.fields.find(f=>f.key===k).id),v])))")}"
expect 201 "the same answers, submitted"
truthy "d.ending&&d.ending.title==='Sorry to hear'" "  the same ending"
call a GET "/submissions?form_id=$FORM&limit=100"; AFTER=$(echo "$BODY" | js "d.total??d.items.length")
checks=$((checks+1))
if [ "$AFTER" = $((BEFORE+1)) ]; then echo "  ok    the dry runs made no responses ($BEFORE before, $AFTER after the one submit)"
else fails=$((fails+1)); echo "  FAIL  responses: $BEFORE before, $AFTER after one submit"; fi
call a GET "/audit/events?entity_type=form&entity_id=$FORM&limit=200"
truthy "d.items.length===$AUDIT_BEFORE" "  and nothing in the form's history"

echo "T2.10.23: a branched exam"
call a POST /forms '{
 "name":"E2E branched exam '"$S"'","type":"exam","submitter_type":["employee"],
 "settings":{"time_limit_minutes":10,"max_attempts":3},
 "sections":[{"id":1,"title":"Start","order":0,"routes":[{"when":{"==":[{"var":"q.sum"},"4"]},"to":3}]},{"id":2,"title":"Practice","order":1},{"id":3,"title":"Last","order":2}],
 "fields":[
  {"key":"sum","question":"Two and two?","type":"single_choice","options":["3","4"],"right_answer":"4","score_weight":1,"section_id":1,"order":0},
  {"key":"why","question":"Why 3?","type":"single_choice","options":["Guess","Rounding"],"right_answer":"Rounding","score_weight":1,"section_id":1,"order":1,"visible_if":{"==":[{"var":"q.sum"},"3"]}},
  {"key":"one","question":"One and one?","type":"single_choice","options":["1","2"],"right_answer":"2","score_weight":1,"section_id":2,"order":2},
  {"key":"last","question":"Ten minus one?","type":"single_choice","options":["8","9"],"right_answer":"9","score_weight":1,"section_id":3,"order":3}
 ]}'
expect 201 "an exam with a rule and a route is saved"
EXAM=$(echo "$BODY" | js d.id)
ids() { call a GET "/forms/$EXAM"; echo "$BODY" | js "JSON.stringify(Object.fromEntries(Object.entries($1).map(([k,v])=>[String(d.fields.find(f=>f.key===k).id),v])))"; }
attempt() { # attempt ANSWERS_BY_KEY -> submits a new attempt, BODY is the result
  call a POST /submissions/start "{\"form_id\":$EXAM}"; need 201 "start an attempt"
  local sid; sid=$(echo "$BODY" | js d.id)
  call a POST "/submissions/$sid/submit" "{\"answers\":$(ids "$1")}"
}
SHORT='{"sum":"4","why":"Guess","one":"1","last":"9"}'
LONG='{"sum":"3","why":"Rounding","one":"2","last":"8"}'
call a POST "/forms/$EXAM/dry-run" "{\"answers\":$SHORT}"; DRY_SHORT=$(echo "$BODY" | js d.score.total)
truthy "JSON.stringify(d.sections)==='[1,3]'&&d.skipped.sort().join()==='one,why'" "the dry run: the right answer skips Practice and the follow-up"
attempt "$SHORT"; expect 200 "the short path, submitted with answers off it"
truthy "d.score===100&&d.score===$DRY_SHORT" "  scored 100 on its own questions, as the dry run said"
SHORT_ID=$(echo "$BODY" | js d.id)
call a GET "/submissions/$SHORT_ID/detail"
truthy "Object.keys(d.answers).length===2&&d.fields.filter(f=>f.skipped).length===2" "  only the path's answers kept, the rest marked skipped"
call a POST "/forms/$EXAM/dry-run" "{\"answers\":$LONG}"; DRY_LONG=$(echo "$BODY" | js d.score.total)
attempt "$LONG"; expect 200 "the long path"
truthy "d.score===50&&d.score===$DRY_LONG" "  Start 50, Practice 100, Last 0: 50, as the dry run said"
call a POST "/forms/$EXAM/regrade"; truthy "true" "  regraded"
call a GET "/submissions/$SHORT_ID"; truthy "d.score===100" "  a regrade keeps the short path's score"
call a POST /forms '{"name":"E2E exam back '"$S"'","type":"exam","submitter_type":["employee"],
 "sections":[{"id":1,"title":"A","order":0},{"id":2,"title":"B","order":1,"routes":[{"when":true,"to":1}]}],
 "fields":[{"question":"Q","type":"single_choice","options":["x","y"],"right_answer":"x","score_weight":1,"section_id":1,"order":0}]}'
expect 422 "an exam's route can't go backwards, as a questionnaire's can't"

echo "who may"
call r POST "/forms/$FORM/dry-run" '{"answers":{}}'; expect 403 "someone who can't see the answer key"
call b POST "/forms/$FORM/dry-run" '{"answers":{}}'; expect 404 "another organisation"
call - POST "/forms/$FORM/dry-run" '{"answers":{}}'; expect 401 "nobody signed in"
call a POST "/forms/999999999/dry-run" '{"answers":{}}'; expect 404 "a form that doesn't exist"
call a POST "/forms/$FORM/dry-run" '{"answers":{},"extra":1}'; expect 422 "an unknown setting"

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
