#!/usr/bin/env bash
# E1.6 end to end with plain curl, against the real database: answers become
# one row per answer on submit (public link and signed-in employees), the
# score breakdown is stored and shown, and POST /results/query aggregates
# them, scoped to the organisation and to the caller's units.
#
#   cx-api must be running (python scripts.py dev) on $API (default :8000),
#   on the seeded database (python scripts.py db:seed) with the E1.6
#   migration applied.
#   Usage: bash e2e/results-curl.sh        (KEEP=1 keeps the form)
set -u
API="${API:-http://localhost:8000}"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
fails=0; checks=0

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
# login JAR EMAIL -> sets $CODE and $BODY (the signed-in user)
login() {
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# call JAR METHOD PATH [JSON] -> sets $CODE and $BODY
call() {
  local jar="$1" method="$2" path="$3"; shift 3
  local args=(-s -X "$method" -w $'\n%{http_code}' "$API$path")
  [ "$jar" != - ] && args+=(-b "$TMP/$jar")
  [ $# -ge 1 ] && args+=(-H 'Content-Type: application/json' -d "$1")
  local out; out="$(curl "${args[@]}")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
expect() { # expect CODE LABEL
  checks=$((checks+1))
  if [ "$CODE" = "$1" ]; then printf '  ok    %s %s\n' "$CODE" "$2"
  else fails=$((fails+1)); printf '  FAIL  %s (wanted %s) %s :: %s\n' "$CODE" "$1" "$2" "$(echo "$BODY" | head -c 300)"; fi
}
truthy() { # truthy "JS expression on d" LABEL
  checks=$((checks+1))
  if [ "$(echo "$BODY" | js "!!($1)")" = true ]; then printf '  ok    %s\n' "$2"
  else fails=$((fails+1)); printf '  FAIL  %s :: %s\n' "$2" "$(echo "$BODY" | head -c 400)"; fi
}
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }

echo "sign in"
login admin admin@acme.com; need 200 "login admin"
login manager manager@acme.com; need 200 "login manager"
ENGINEERING=$(echo "$BODY" | js d.user.unit_id)
login agent agent@acme.com; need 200 "login agent"
login sales sales@acme.com; need 200 "login sales"
SALES=$(echo "$BODY" | js d.user.unit_id)
echo "  Engineering unit $ENGINEERING, Sales unit $SALES"

echo "a form with one question of each kind"
NAME="E2E results $(date +%s)"
call admin POST /forms "{\"name\":\"$NAME\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\",\"employee\"],\"scoring\":{\"enabled\":true},\"fields\":[
  {\"question\":\"How was it?\",\"type\":\"single_choice\",\"options\":[\"Good\",\"Bad\"],\"right_answer\":\"Good\",\"score_weight\":2,\"order\":0},
  {\"question\":\"Rate us\",\"type\":\"scale\",\"order\":1},
  {\"question\":\"What mattered?\",\"type\":\"multi_choice\",\"options\":[\"Price\",\"Speed\",\"Staff\"],\"order\":2},
  {\"question\":\"Would you return?\",\"type\":\"boolean\",\"order\":3},
  {\"question\":\"Anything else?\",\"type\":\"text\",\"order\":4}]}"
need 201 "create form"
FORM=$(echo "$BODY" | js d.id); TOKEN=$(echo "$BODY" | js d.public_token)
K=($(echo "$BODY" | js "d.fields.map(f=>f.key).join(' ')"))
F=($(echo "$BODY" | js "d.fields.map(f=>f.id).join(' ')"))
echo "  form $FORM, keys ${K[*]}"
cleanup() {
  if [ "${KEEP:-}" != 1 ]; then
    call admin POST "/forms/$FORM/deactivate"; call admin DELETE "/forms/$FORM/public-token"
    call admin PATCH "/forms/$FORM" '{"is_archived":true}'
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "answers"
public() { # public EMAIL ANSWERS_JSON
  call - POST "/public/forms/$TOKEN/submit" \
    "{\"customer\":{\"email\":\"$1\",\"first_name\":\"Res\",\"last_name\":\"Ults\"},\"answers\":$2}"
}
S=$(date +%s)
public "e2e-results-1-$S@example.com" "{\"${F[0]}\":\"Good\",\"${F[1]}\":5,\"${F[2]}\":[\"Price\",\"Speed\"],\"${F[3]}\":true,\"${F[4]}\":\"Great staff\"}"
expect 201 "customer 1 answers by public link"
PUBLIC_SUB=$(echo "$BODY" | js d.submission_id)
public "e2e-results-2-$S@example.com" "{\"${F[0]}\":\"Bad\",\"${F[1]}\":2,\"${F[2]}\":[\"Speed\"]}"
expect 201 "customer 2 answers, skipping two questions"
public "e2e-results-3-$S@example.com" "{\"${F[0]}\":\"Meh\"}"
expect 422 "an answer that isn't an option is refused"
employee() { # employee JAR ANSWERS_JSON
  call "$1" POST /submissions/start "{\"form_id\":$FORM}"; need 201 "$1 starts"
  local id; id=$(echo "$BODY" | js d.id)
  call "$1" POST "/submissions/$id/submit" "{\"answers\":$2}"
}
employee agent "{\"${F[0]}\":\"Good\",\"${F[1]}\":4,\"${F[3]}\":false}"
expect 200 "agent (Engineering) submits"
employee sales "{\"${F[0]}\":\"Bad\",\"${F[1]}\":1,\"${F[2]}\":[\"Staff\"]}"
expect 200 "sales (Sales) submits"

echo "the score breakdown"
call admin GET "/submissions/$PUBLIC_SUB/detail"
expect 200 "admin reads customer 1's response"
truthy "d.score===100 && d.scores.total===100 && d.scores.questions.length===1 && d.scores.questions[0].key==='${K[0]}' && d.scores.questions[0].score===2" \
  "the breakdown has the graded question's points (2 of 2)"

q() { call "$1" POST /results/query "$2"; }
echo "results for the whole organisation (admin)"
q admin "{\"form_id\":$FORM}"
expect 200 "default query: per question"
truthy "d.scope==='organisation' && !d.truncated" "scope is the organisation"
truthy "JSON.stringify(d.rows.map(r=>[r.question_key,r.count,r.submissions]).sort())===JSON.stringify([['${K[0]}',4,4],['${K[1]}',4,4],['${K[2]}',3,3],['${K[3]}',2,2],['${K[4]}',1,1]].sort())" \
  "answers and submissions per question (skipped questions have no row)"
q admin "{\"form_id\":$FORM,\"filters\":{\"question_keys\":[\"${K[0]}\"]},\"group_by\":[\"value\"],\"measures\":[\"count\",\"score_percent\"]}"
truthy "JSON.stringify(d.rows)===JSON.stringify([{value:'Bad',count:2,score_percent:0},{value:'Good',count:2,score_percent:100}])" \
  "single choice: answers per option, with the score"
q admin "{\"form_id\":$FORM,\"filters\":{\"question_keys\":[\"${K[2]}\"]},\"group_by\":[\"value\"],\"measures\":[\"count\",\"submissions\"]}"
truthy "JSON.stringify(d.rows)===JSON.stringify([{value:'Price',count:1,submissions:1},{value:'Speed',count:2,submissions:2},{value:'Staff',count:1,submissions:1}])" \
  "multiple choice: each option picked counts once"
q admin "{\"form_id\":$FORM,\"filters\":{\"question_keys\":[\"${K[3]}\"]},\"group_by\":[\"value\"],\"measures\":[\"count\"]}"
truthy "JSON.stringify(d.rows)===JSON.stringify([{value:'false',count:1},{value:'true',count:1}])" "yes/no answers"
q admin "{\"form_id\":$FORM,\"filters\":{\"question_keys\":[\"${K[1]}\"]},\"group_by\":[],\"measures\":[\"avg_number\",\"min_number\",\"max_number\",\"sum_number\"]}"
truthy "JSON.stringify(d.rows)===JSON.stringify([{avg_number:3,min_number:1,max_number:5,sum_number:12}])" "scale: average, min, max, sum"
q admin "{\"form_id\":$FORM,\"filters\":{\"question_keys\":[\"${K[0]}\"]},\"group_by\":[\"unit_id\"],\"measures\":[\"count\"]}"
truthy "JSON.stringify(d.rows)===JSON.stringify([{unit_id:$ENGINEERING,count:1},{unit_id:$SALES,count:1},{unit_id:null,count:2}].sort((a,b)=>(a.unit_id??1e9)-(b.unit_id??1e9)))" \
  "by unit: each employee's unit; public links have none"
q admin "{\"form_id\":$FORM,\"group_by\":[\"day\"],\"measures\":[\"submissions\"]}"
truthy "d.rows.length===1 && d.rows[0].submissions===4 && d.rows[0].period.startsWith(new Date().toISOString().slice(0,10))" "by day: today's four submissions"
q admin "{\"form_id\":$FORM,\"filters\":{\"submitted_from\":\"2000-01-01T00:00:00Z\",\"submitted_to\":\"2000-01-02T00:00:00Z\"}}"
truthy "d.rows.length===0" "a date range with no answers"
q admin "{\"form_id\":$FORM,\"group_by\":[\"question_key\"],\"measures\":[\"count\"],\"limit\":2}"
truthy "d.rows.length===2 && d.truncated" "more groups than the limit are cut and flagged"

echo "the manager: their own units only"
q manager "{\"form_id\":$FORM,\"filters\":{\"question_keys\":[\"${K[0]}\"]},\"group_by\":[\"unit_id\"],\"measures\":[\"count\"]}"
expect 200 "manager queries"
truthy "d.scope==='units' && JSON.stringify(d.rows)===JSON.stringify([{unit_id:$ENGINEERING,count:1}])" \
  "only Engineering's answer: not Sales, not public links"
q manager "{\"form_id\":$FORM,\"filters\":{\"unit_ids\":[$SALES]}}"
truthy "d.rows.length===0" "asking for Sales gives nothing"

echo "refused"
q sales "{\"form_id\":$FORM}"
expect 403 "an agent who doesn't review submissions"
q - "{\"form_id\":$FORM}"
expect 401 "not signed in"
q admin '{"form_id":999999999}'
expect 404 "a form that doesn't exist"
q admin "{\"form_id\":$FORM,\"group_by\":[\"day\",\"week\"]}"
expect 422 "two time buckets"
q admin "{\"form_id\":$FORM,\"measures\":[\"median\"]}"
expect 422 "an unknown measure"

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
