#!/usr/bin/env bash
# E2.2 form settings end to end with plain curl, against the real database:
# bad settings are refused, a prefilled link's hidden values reach the
# response and can't be forged, endings follow the score, a public draft
# resumes and finishes as the same response, a response can be changed in
# its edit window, one response per person holds (by email, and by browser on
# an anonymous form, which stores no identity), shuffling keeps its order
# per attempt, dates close the form, chosen people are notified, and another
# organisation reaches none of it.
#
#   cx-api must be running (python scripts.py dev) on $API (default :8000),
#   on the seeded database with migration d1e2f3a4b5c6 applied. Writes: one
#   form (archived at the end, KEEP=1 keeps it), its submissions, and
#   notifications to agent@acme.com.
#   Usage: bash e2e/form-settings-curl.sh
set -u
API="${API:-http://localhost:8000}"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
fails=0; checks=0
HERE="$(cd "$(dirname "$0")" && pwd)"
CRON_SECRET="${JOBS_CRON_SECRET:-$(grep -E '^JOBS_CRON_SECRET=' "$HERE/../../cx-api/.env" 2>/dev/null | head -1 | cut -d= -f2- | tr -d '\r"')}"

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
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }
settings() { call admin PATCH "/forms/$FORM" "{\"settings\":$1}"; }

echo "sign in"
login admin admin@acme.com; need 200 "login admin"
login agent agent@acme.com; need 200 "login agent"
login other isolation-b@example.com; OTHER_OK=$CODE
[ "$OTHER_OK" = 200 ] || echo "  (isolation-b@example.com can't sign in: run the isolation fixture to check another organisation)"
call agent GET /auth/me; need 200 "agent id"; AGENT_ID=$(echo "$BODY" | js d.id)

S=$(date +%s)
echo "bad settings are refused"
create() {
  call admin POST /forms "{\"name\":\"E2E settings $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\",\"employee\"],\"settings\":$1,\"scoring\":{\"enabled\":true},\"fields\":[{\"question\":\"Pick\",\"type\":\"single_choice\",\"options\":[\"Good\",\"Bad\"],\"is_required\":true,\"score_weight\":1,\"right_answer\":\"Good\",\"order\":0},{\"question\":\"Why\",\"type\":\"text\",\"order\":1}]}"
}
create '{"opens_at":"2026-12-02T00:00:00Z","closes_at":"2026-12-01T00:00:00Z"}'; expect 422 "closing before opening"
create '{"endings":[{"id":1,"title":"Bye","redirect_url":"javascript:alert(1)"}]}'; expect 422 "a javascript: redirect"
create '{"notify":{"employee_ids":[999999999]}}'; expect 422 "notifying someone outside the organisation"
create '{"hidden_fields":[{"key":"Branch Name"}]}'; expect 422 "a hidden field key with spaces"

echo "a form with hidden fields, endings and notifications"
create "{\"hidden_fields\":[{\"key\":\"branch\",\"label\":\"Branch\"}],\"show_progress\":true,\"allow_resume\":true,\"captcha\":false,\"notify\":{\"employee_ids\":[$AGENT_ID],\"channels\":[\"in_app\"]},\"endings\":[{\"id\":1,\"title\":\"Glad you liked it\",\"min_score\":50,\"redirect_url\":\"https://example.com/thanks\"},{\"id\":2,\"title\":\"Sorry to hear that\"}]}"
need 201 "create form"
FORM=$(echo "$BODY" | js d.id); TOKEN=$(echo "$BODY" | js d.public_token)
truthy "d.settings.show_progress===true&&d.settings.anonymous===false&&d.settings.hidden_fields[0].key==='branch'" "settings are served with their defaults"
Q1=$(echo "$BODY" | js "d.fields.find(f=>f.question==='Pick').id"); Q2=$(echo "$BODY" | js "d.fields.find(f=>f.question==='Why').id")
[ -n "$TOKEN" ] && [ "$TOKEN" != null ] || { echo "no public token"; exit 2; }

call - GET "/public/forms/$TOKEN"; expect 200 "the public link"
truthy "d.availability==='open'&&d.show_progress&&d.allow_resume&&d.captcha===null&&!d.anonymous" "respondents get the settings they need"
truthy "!JSON.stringify(d).includes('employee_ids')" "but not who is notified"

echo "prefilled links (T2.2.7)"
call admin POST "/forms/$FORM/prefill-links" "{\"hidden\":{\"branch\":\"Cairo $S\"},\"answers\":{\"$Q1\":\"Good\"},\"expires_in_days\":7}"
expect 201 "make a prefilled link"; PREFILL=$(echo "$BODY" | js d.token)
call admin POST "/forms/$FORM/prefill-links" '{"hidden":{"salary":"1"}}'; expect 422 "only declared hidden fields"
call agent POST "/forms/$FORM/prefill-links" '{"hidden":{"branch":"x"}}'; expect 403 "someone who can't manage the form"
call - GET "/public/forms/$TOKEN?prefill=$PREFILL"; expect 200 "open the prefilled link"
truthy "d.prefill_answers['$Q1']==='Good'&&!JSON.stringify(d).includes('Cairo')" "starting answers come back, hidden values don't"
BAD="${PREFILL%?}x"; [ "$BAD" = "$PREFILL" ] && BAD="${PREFILL%?}y"
call - GET "/public/forms/$TOKEN?prefill=$BAD"; expect 422 "a tampered link"

echo "endings (T2.2.2) and hidden values on the response"
call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"p1-$S@example.com\",\"first_name\":\"P\",\"last_name\":\"One\"},\"answers\":{\"$Q1\":\"Good\"},\"prefill\":\"$PREFILL\"}"
expect 201 "submit through the prefilled link"; SUB1=$(echo "$BODY" | js d.submission_id)
truthy "d.ending&&d.ending.id===1&&d.ending.redirect_url==='https://example.com/thanks'&&!d.edit_token" "a high score gets the first ending, and no edit link"
call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"p2-$S@example.com\",\"first_name\":\"P\",\"last_name\":\"Two\"},\"answers\":{\"$Q1\":\"Bad\"}}"
expect 201 "a low score"; truthy "d.ending.id===2&&d.ending.title==='Sorry to hear that'" "gets the catch-all ending"
call admin GET "/submissions/$SUB1/detail"; expect 200 "the reviewer opens it"
truthy "d.hidden_fields&&d.hidden_fields.branch==='Cairo $S'" "the hidden value is stored with the response"

echo "save and continue later (T2.2.5)"
call - POST "/public/forms/$TOKEN/drafts" "{\"answers\":{\"$Q2\":\"half done\"},\"customer\":{\"email\":\"d-$S@example.com\",\"first_name\":\"Dee\"}}"
expect 201 "save a draft"; RESUME=$(echo "$BODY" | js d.resume_token)
call - GET "/public/forms/$TOKEN/drafts/$RESUME"; expect 200 "open the resume link"
truthy "d.answers['$Q2']==='half done'&&d.customer.first_name==='Dee'&&d.form.fields.length===2" "answers and details come back"
call - PUT "/public/forms/$TOKEN/drafts/$RESUME" "{\"answers\":{\"$Q2\":\"almost\"},\"customer\":{\"email\":\"d-$S@example.com\",\"first_name\":\"Dee\",\"last_name\":\"Raft\"}}"
expect 200 "save it again"
call - GET "/public/forms/$TOKEN/drafts/${RESUME%%.*}.forged"; expect 404 "a forged resume link"
call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"d-$S@example.com\",\"first_name\":\"Dee\",\"last_name\":\"Raft\"},\"answers\":{\"$Q1\":\"Good\",\"$Q2\":\"done\"},\"resume_token\":\"$RESUME\"}"
expect 201 "finish the draft"
truthy "d.submission_id===Number('${RESUME%%.*}')" "it's the same response"
call - GET "/public/forms/$TOKEN/drafts/$RESUME"; expect 409 "a finished draft can't be resumed"

echo "changing a response (T2.2.11)"
settings '{"edit_window_minutes":30}'; expect 200 "allow changes for 30 minutes"
call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"e-$S@example.com\",\"first_name\":\"E\",\"last_name\":\"Dit\"},\"answers\":{\"$Q1\":\"Bad\"}}"
expect 201 "submit"; EDIT=$(echo "$BODY" | js d.edit_token); ESUB=$(echo "$BODY" | js d.submission_id)
truthy "d.edit_token&&d.editable_until" "comes with an edit link"
call - GET "/public/forms/$TOKEN/responses/$EDIT"; expect 200 "open the edit link"
truthy "d.answers['$Q1']==='Bad'" "with the answers sent"
call - PUT "/public/forms/$TOKEN/responses/$EDIT" "{\"answers\":{\"$Q1\":\"Good\"}}"; expect 200 "change it"
truthy "d.ending.id===1" "the new score earns the other ending"
call admin GET "/submissions/$ESUB/detail"; truthy "d.edited_at&&d.answers['$Q1']==='Good'&&d.score===100" "the reviewer sees the change, regraded"
call - GET "/public/forms/$TOKEN/responses/$RESUME"; expect 404 "a resume link isn't an edit link"

echo "employees: prefilled start, edit within the window"
call agent POST /submissions/start "{\"form_id\":$FORM,\"prefill\":\"$PREFILL\"}"; expect 201 "the agent starts from the prefilled link"
ASUB=$(echo "$BODY" | js d.id)
call agent GET "/submissions/$ASUB/form"; expect 200 "the agent's questions"; truthy "d.show_progress===true" "with the progress bar on"
call agent POST "/submissions/$ASUB/submit" "{\"answers\":{\"$Q1\":\"Bad\"}}"; expect 200 "the agent submits"
truthy "d.ending.id===2&&d.editable_until" "an ending, and a time to change it until"
call agent POST "/submissions/$ASUB/edit" "{\"answers\":{\"$Q1\":\"Good\"}}"; expect 200 "the agent changes it"
call admin POST "/submissions/$ASUB/edit" "{\"answers\":{\"$Q1\":\"Bad\"}}"; expect 403 "nobody else can"
call admin GET "/submissions/$ASUB/detail"; truthy "d.hidden_fields.branch==='Cairo $S'&&d.score===100" "the agent's response kept the hidden value"

echo "notifications (T2.2.3)"
if [ -n "$CRON_SECRET" ]; then
  found=false
  for i in 1 2 3; do
    curl -s -X POST -H "Authorization: Bearer $CRON_SECRET" "$API/internal/jobs/tick" >/dev/null
    call agent GET "/notifications?limit=20"
    if [ "$(echo "$BODY" | js "d.items.some(n=>n.title.includes('E2E settings $S'))")" = true ]; then found=true; break; fi
    [ $i -lt 3 ] && sleep 35
  done
  checks=$((checks+1))
  if $found; then echo "  ok    the agent was told about the responses"
  else fails=$((fails+1)); echo "  FAIL  no notification for the agent :: $(echo "$BODY" | head -c 300)"; fi
else
  echo "  (no JOBS_CRON_SECRET: skipping, since the relay can't be run from here)"
fi

echo "one response per person (T2.2.4)"
settings '{"one_response_per_person":true,"edit_window_minutes":null}'; expect 200 "one response each"
call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"P1-$S@example.com\",\"first_name\":\"P\",\"last_name\":\"One\"},\"answers\":{\"$Q1\":\"Good\"}}"
expect 409 "the same email (in other letters) again"; truthy "d.error==='public_forms.already_responded'" "says they already answered"

echo "anonymous (T2.2.8)"
settings '{"anonymous":true}'; expect 200 "make it anonymous"
call - GET "/public/forms/$TOKEN"; truthy "d.anonymous===true" "the link says it's anonymous"
call - POST "/public/forms/$TOKEN/submit" "{\"answers\":{\"$Q1\":\"Good\"},\"device_id\":\"browser$S\"}"
expect 201 "answer without details"; ANON=$(echo "$BODY" | js d.submission_id)
call - POST "/public/forms/$TOKEN/submit" "{\"answers\":{\"$Q1\":\"Good\"},\"device_id\":\"browser$S\"}"
expect 409 "the same browser again"
call - POST "/public/forms/$TOKEN/submit" "{\"answers\":{\"$Q1\":\"Good\"}}"; expect 422 "no browser id while one response each is on"
call admin GET "/submissions/$ANON/detail"; expect 200 "the reviewer opens it"
truthy "d.anonymous===true&&d.contact===null&&d.customer_id===null&&d.user_id===null&&d.submitter_name===null" "nothing tells who answered"

echo "shuffling (T2.2.9)"
settings '{"anonymous":false,"one_response_per_person":false,"shuffle_questions":true,"shuffle_options":true}'; expect 200 "shuffle"
call - GET "/public/forms/$TOKEN"; ATTEMPT=$(echo "$BODY" | js d.attempt); ORDER=$(echo "$BODY" | js "JSON.stringify(d.fields.map(f=>[f.id,f.order,f.options]))")
truthy "d.attempt" "an attempt token"
call - GET "/public/forms/$TOKEN?attempt=$ATTEMPT"
truthy "JSON.stringify(d.fields.map(f=>[f.id,f.order,f.options]))===JSON.stringify($ORDER)" "a reload with it keeps the order"

echo "dates (T2.2.1)"
settings '{"shuffle_questions":false,"shuffle_options":false,"closes_at":"2026-01-01T00:00:00Z","closed_message":"Closed for the season"}'; expect 200 "close it in the past"
call - GET "/public/forms/$TOKEN"; expect 200 "the link still opens"
truthy "d.availability==='closed'&&d.closed_message==='Closed for the season'&&d.fields.length===0" "but says it's closed, without questions"
call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"late-$S@example.com\",\"first_name\":\"L\",\"last_name\":\"Ate\"},\"answers\":{\"$Q1\":\"Good\"}}"
expect 409 "and takes nothing"
call agent POST /submissions/start "{\"form_id\":$FORM}"; expect 409 "employees can't start either"
settings '{"closes_at":null,"closed_message":null,"opens_at":"2099-01-01T00:00:00Z"}'; expect 200 "open it in 2099"
call - GET "/public/forms/$TOKEN"; truthy "d.availability==='not_yet_open'" "not open yet"

if [ "$OTHER_OK" = 200 ]; then
  echo "another organisation"
  call other POST "/forms/$FORM/prefill-links" '{"hidden":{"branch":"x"}}'; expect 404 "can't make prefilled links"
  call other PATCH "/forms/$FORM" '{"settings":{"anonymous":true}}'; expect 404 "can't change settings"
  call other GET "/submissions/$SUB1/detail"; expect 404 "can't open a response"
  call other POST "/submissions/$ASUB/edit" "{\"answers\":{\"$Q1\":\"Bad\"}}"; expect 404 "can't edit one"
fi

if [ "${KEEP:-0}" != 1 ]; then
  call admin POST "/forms/$FORM/deactivate"; call admin PATCH "/forms/$FORM" '{"is_archived":true}'
fi
echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
