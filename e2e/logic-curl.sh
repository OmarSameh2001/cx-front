#!/usr/bin/env bash
# E2.3 end to end with plain curl, against the real database: questions shown
# or hidden by rules, section routes on the same rules, hidden values from a
# prefilled link, the server checking the path it is sent (hidden answers
# dropped, hidden questions not required), rules that read later questions
# or undeclared hidden fields refused, old branching saved as routes, a copy
# keeping its keys and rules, and another organisation seeing none of it.
#
#   cx-api must be running (python scripts.py dev) on $API (default :8000),
#   on the seeded database with migration e3f4a5b6c7d8 applied. Writes: two
#   forms (archived at the end, KEEP=1 keeps them) and up to 6 public
#   submissions (public submits are limited to 10 a minute).
#   Usage: bash e2e/logic-curl.sh
set -u
API="${API:-http://localhost:8000}"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
fails=0; checks=0

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() {
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
call() {
  local jar="$1" method="$2" path="$3"; shift 3
  local args=(-s -X "$method" -w $'\n%{http_code}' "$API$path")
  [ "$jar" != - ] && args+=(-b "$TMP/$jar")
  [ $# -ge 1 ] && args+=(-H 'Content-Type: application/json' -d "$1")
  local out; out="$(curl "${args[@]}")"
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
error_is() { # error_is CODE MESSAGE
  checks=$((checks+1))
  local got; got="$(echo "$BODY" | js 'd.error')"
  if [ "$got" = "$1" ]; then printf '  ok    %s %s\n' "$got" "$2"
  else fails=$((fails+1)); printf '  FAIL  %s (wanted %s) %s :: %s\n' "$got" "$1" "$2" "$(echo "$BODY" | head -c 300)"; fi
}
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }

S=$(date +%s)
# keys the client chooses for new questions (32 hex characters)
HAPPY=$(printf 'a%031d' "$S" | cut -c1-32)
WHY=$(printf 'b%031d' "$S" | cut -c1-32)
NPS=$(printf 'c%031d' "$S" | cut -c1-32)
BETTER=$(printf 'd%031d' "$S" | cut -c1-32)
STAFF=$(printf 'e%031d' "$S" | cut -c1-32)

echo "sign in"
login admin admin@acme.com; need 200 "login admin"
login other isolation-b@example.com; OTHER_OK=$CODE
[ "$OTHER_OK" = 200 ] || echo "  (isolation-b@example.com can't sign in: run the isolation fixture to check another organisation)"

form() { # form TYPE SECTIONS_JSON FIELDS_JSON [SETTINGS_JSON]
  call admin POST /forms "{\"name\":\"E2E logic $S\",\"type\":\"$1\",\"submitter_type\":[\"customer\"],\"settings\":${4:-{\}},\"sections\":$2,\"fields\":$3}"
}
SECTIONS_PLAIN='[{"id":1,"title":"Visit","order":0},{"id":2,"title":"Improve","order":1},{"id":3,"title":"Staff","order":2}]'

echo "rules that can't be checked are refused"
form questionnaire null "[{\"key\":\"$HAPPY\",\"question\":\"First\",\"type\":\"text\",\"order\":0,\"visible_if\":{\"==\":[{\"var\":\"q.$WHY\"},\"x\"]}},{\"key\":\"$WHY\",\"question\":\"Second\",\"type\":\"text\",\"order\":1}]"
expect 422 "a rule reading a later question"; error_is forms.rule_reads_later_question "  its code"
form questionnaire null '[{"question":"Q","type":"text","visible_if":{"==":[{"var":"hidden.channel"},"x"]}}]'
expect 422 "a rule reading an undeclared hidden field"; error_is forms.rule_unknown_hidden "  its code"
form questionnaire null "[{\"key\":\"$HAPPY\",\"question\":\"First\",\"type\":\"text\",\"order\":0},{\"question\":\"Second\",\"type\":\"text\",\"order\":1,\"visible_if\":{\"var\":{\"if\":[true,\"q.$HAPPY\",\"x\"]}}}]"
expect 422 "a rule whose question is worked out"; error_is forms.rule_dynamic_reference "  its code"
form exam null "[{\"key\":\"$HAPPY\",\"question\":\"Pick\",\"type\":\"single_choice\",\"options\":[\"A\",\"B\"],\"right_answer\":\"A\",\"score_weight\":1,\"order\":0},{\"question\":\"Why?\",\"type\":\"text\",\"order\":1,\"visible_if\":{\"==\":[{\"var\":\"q.$HAPPY\"},\"B\"]}}]"
# exams take rules since E2.10 (T2.10.23 exam branching)
expect 201 "a rule on an exam is kept"; EXAM_FORM=$(echo "$BODY" | js d.id)
truthy "d.fields.some(f=>f.visible_if)" "  with its rule"
form questionnaire '[{"id":1,"title":"One","order":0,"routes":[{"when":true,"to":1}]}]' '[{"question":"Q","type":"text","section_id":1}]'
expect 422 "a route that goes back"; error_is forms.branching_backwards "  its code"

echo "a form with logic"
SECTIONS='[
 {"id":1,"title":"Visit","order":0,"routes":[{"when":{">=":[{"var":"q.'$NPS'"},9]},"to":3}]},
 {"id":2,"title":"Improve","order":1},
 {"id":3,"title":"Staff","order":2}
]'
FIELDS='[
 {"key":"'$HAPPY'","question":"Happy with your visit?","type":"boolean","is_required":true,"section_id":1,"order":0},
 {"key":"'$WHY'","question":"What went wrong?","type":"text","is_required":true,"section_id":1,"order":1,
  "visible_if":{"and":[{"and":[{"==":[{"var":"q.'$HAPPY'"},false]}]}]}},
 {"key":"'$NPS'","question":"Would you recommend us?","type":"nps","is_required":true,"section_id":1,"order":2},
 {"key":"'$BETTER'","question":"What would make it a 9?","type":"text","is_required":true,"section_id":2,"order":0},
 {"key":"'$STAFF'","question":"Who helped you?","type":"text","is_required":true,"section_id":3,"order":0,
  "visible_if":{"==":[{"var":"hidden.channel"},"branch"]}}
]'
form questionnaire "$SECTIONS" "$FIELDS" '{"hidden_fields":[{"key":"channel"},{"key":"staff_name"}]}'
need 201 "create form"
FORM=$(echo "$BODY" | js d.id); TOKEN=$(echo "$BODY" | js d.public_token)
ID() { echo "$BODY" | js "d.fields.find(f=>f.key==='$1').id"; }
I_HAPPY=$(ID "$HAPPY"); I_WHY=$(ID "$WHY"); I_NPS=$(ID "$NPS"); I_BETTER=$(ID "$BETTER"); I_STAFF=$(ID "$STAFF")
echo "  form $FORM"
COPY=""
cleanup() {
  if [ "${KEEP:-}" != 1 ]; then
    for f in $FORM $COPY ${EXAM_FORM:-}; do
      call admin POST "/forms/$f/deactivate"; call admin DELETE "/forms/$f/public-token"
      call admin PATCH "/forms/$f" '{"is_archived":true}'
    done
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT
truthy "d.fields.find(f=>f.key==='$HAPPY').key==='$HAPPY'" "new questions keep the keys they were sent with"
truthy "d.sections[0].routes[0].to===3" "routes are saved with their section"

echo "the public link"
call - GET "/public/forms/$TOKEN"; expect 200 "public form"
truthy "d.fields.every(f=>f.key) && d.fields.find(f=>f.id===$I_WHY).visible_if" "questions come with their key and rule"
truthy "d.sections[0].routes.length===1 && Array.isArray(d.sections[1].routes)" "sections come with their routes"
truthy "JSON.stringify(d.hidden)==='{}' && !('branching' in d.fields[0])" "no hidden values without a link, no old branching"
call admin POST "/forms/$FORM/prefill-links" '{"hidden":{"channel":"branch","staff_name":"Mona '$S'"}}'
expect 201 "make a prefilled link"; PREFILL=$(echo "$BODY" | js d.token)
call - GET "/public/forms/$TOKEN?prefill=$PREFILL"; expect 200 "open the prefilled link"
truthy "d.hidden.channel==='branch' && !JSON.stringify(d).includes('Mona')" "only the hidden values rules read are sent"

submit() { # submit EMAIL ANSWERS_JSON [PREFILL]
  local extra=""; [ -n "${3:-}" ] && extra=",\"prefill\":\"$3\""
  call - POST "/public/forms/$TOKEN/submit" \
    "{\"customer\":{\"email\":\"$1\",\"first_name\":\"Logic\",\"last_name\":\"Test\"},\"answers\":$2$extra}"
}
stored() { # the stored answers of the last submission, as the form's reviewer sees them
  local sid; sid=$(echo "$BODY" | js d.submission_id)
  call admin GET "/submissions/$sid/detail"
}

echo "the server checks the path"
submit "l1-$S@example.com" "{\"$I_HAPPY\":false,\"$I_NPS\":10}"
expect 422 "a shown required question left empty"; error_is submissions.field_required "  its code"
submit "l2-$S@example.com" "{\"$I_HAPPY\":false,\"$I_WHY\":\"Slow\",\"$I_NPS\":5}"
expect 422 "a low score routes to section 2, whose question is required"
submit "l3-$S@example.com" "{\"$I_HAPPY\":true,\"$I_WHY\":\"sneaky\",\"$I_NPS\":10,\"$I_BETTER\":\"skipped\",\"$I_STAFF\":\"Ali\"}"
expect 201 "happy, NPS 10: section 2 skipped, follow-up and staff hidden"
stored; expect 200 "read it back"
truthy "Object.keys(d.answers).sort().join()===['$I_HAPPY','$I_NPS'].sort().join()" "hidden and skipped answers were dropped"
truthy "d.fields.filter(f=>f.skipped).map(f=>f.id).sort().join()===[$I_WHY,$I_BETTER,$I_STAFF].sort().join()" "the detail marks them skipped"
submit "l4-$S@example.com" "{\"$I_HAPPY\":\"false\",\"$I_WHY\":\"Slow\",\"$I_NPS\":\"6\",\"$I_BETTER\":\"Faster\"}"
expect 201 "unhappy, NPS 6 (as text): every question on the way answered"
stored; truthy "d.answers['$I_BETTER']==='Faster' && d.answers['$I_WHY']==='Slow'" "the follow-up and section 2 were kept"
submit "l5-$S@example.com" "{\"$I_HAPPY\":true,\"$I_NPS\":9}" "$PREFILL"
expect 422 "from the branch link the staff question is shown and required"
submit "l6-$S@example.com" "{\"$I_HAPPY\":true,\"$I_NPS\":9,\"$I_STAFF\":\"Mona\"}" "$PREFILL"
expect 201 "answered with the staff question"
stored; truthy "d.answers['$I_STAFF']==='Mona' && d.hidden_fields.channel==='branch'" "kept, with the link's values"

echo "copies and old branching"
call admin POST "/forms/$FORM/duplicate"; expect 201 "duplicate"
COPY=$(echo "$BODY" | js d.id)
truthy "d.fields.map(f=>f.key).sort().join()===['$HAPPY','$WHY','$NPS','$BETTER','$STAFF'].sort().join()" "the copy keeps the keys"
truthy "JSON.stringify(d.fields.find(f=>f.key==='$WHY').visible_if).includes('q.$HAPPY') && d.sections[0].routes.length===1" "and the rules and routes"
LEGACY=$(echo "$BODY" | js "JSON.stringify({sections:d.sections.map(s=>({...s,routes:null})),fields:d.fields.map(f=>({id:f.id,question:f.question,type:f.type,options:f.options,is_required:f.is_required,section_id:f.section_id,order:f.order,visible_if:f.visible_if,branching:f.key==='$HAPPY'?{true:'end'}:null}))})")
call admin PATCH "/forms/$COPY" "$LEGACY"; expect 200 "save old-style branching"
# (the database stores JSON with its keys in its own order: compare the parts)
truthy "(r=>r.length===1&&r[0].to==='end'&&r[0].when['=='][0].var==='q.$HAPPY'&&r[0].when['=='][1]===true)(d.sections[0].routes) && d.fields.every(f=>f.branching===null)" "it is saved as the section's route"
call admin PATCH "/forms/$COPY" "{\"fields\":[{\"key\":\"$HAPPY\",\"question\":\"Copycat\",\"type\":\"text\"}]}"
expect 422 "a new question can't take a key in use"

if [ "$OTHER_OK" = 200 ]; then
  echo "another organisation"
  call other GET "/forms/$FORM"; expect 404 "can't open the form"
  call other PATCH "/forms/$FORM" '{"name":"x"}'; expect 404 "can't change it"
  call other POST "/forms/$FORM/duplicate"; expect 404 "can't copy it"
fi

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
