#!/usr/bin/env bash
# E2.6 and E2.7 end to end with plain curl, against the real database: email
# invitations with personal links (queued, sent, opened, answered), question
# tags, the results overview with NPS, CSAT and CES, filters by unit, branch,
# employee, date, status and score, the CSV and Excel export, the submissions
# list, one response, and another organisation seeing none of it.
#
#   cx-api must be running (python scripts.py dev) on $API (default :8000),
#   on the seeded database with migration b3c4d5e6f7a8 applied, with
#   EMAIL_PROVIDERS=log and EMAIL_FROM set, so "sent" emails are only logged.
#   Without them the script skips the emails. NEVER run it with a real email
#   provider: its customers have example.com addresses.
#   JOBS_CRON_SECRET (cx-api/.env) lets it run the worker's tick.
#   Writes: one branch unit (deactivated at the end), 2 forms (archived at
#   the end), 5 public submissions, up to 6 customers (those without responses are deleted at the end).
#   KEEP=1 keeps everything. The other organisation's checks need the
#   isolation fixture (python scripts.py e2e:isolation in cx-api).
#   Makes 5 public submits; the limit is 10 a minute, so wait between runs.
#   Usage: bash e2e/distribution-results-curl.sh
set -u
API="${API:-http://localhost:8000}"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
CRON="${JOBS_CRON_SECRET:-$(grep -E '^JOBS_CRON_SECRET=' "$API_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r"')}"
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
download() { # download JAR FILE JSON [LANGUAGE]
  CODE="$(curl -s -b "$TMP/$1" -H 'Content-Type: application/json' -H "Accept-Language: ${4:-en}" \
    -o "$2" -w '%{http_code}' -d "$3" "$API/results/export")"
  BODY="$(head -c 300 "$2" | tr -d '\000')"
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
error_is() {
  checks=$((checks+1))
  local got; got="$(echo "$BODY" | js 'd.error')"
  if [ "$got" = "$1" ]; then printf '  ok    %s %s\n' "$got" "$2"
  else fails=$((fails+1)); printf '  FAIL  %s (wanted %s) %s :: %s\n' "$got" "$1" "$2" "$(echo "$BODY" | head -c 300)"; fi
}
missing() { # another organisation's record: 403 or 404, never data
  checks=$((checks+1))
  if [ "$CODE" = 404 ] || [ "$CODE" = 403 ]; then printf '  ok    %s %s\n' "$CODE" "$1"
  else fails=$((fails+1)); printf '  LEAK  %s %s :: %s\n' "$CODE" "$1" "$(echo "$BODY" | head -c 300)"; fi
}
same() { # same GOT WANTED LABEL
  checks=$((checks+1))
  if [ "$1" = "$2" ]; then printf '  ok    %s\n' "$3"
  else fails=$((fails+1)); printf '  FAIL  %s: got %s, wanted %s\n' "$3" "$1" "$2"; fi
}
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }

S=$(date +%s)
FORMS=(); CUSTOMERS=(); BRANCH=""
cleanup() {
  if [ "${KEEP:-}" != 1 ]; then
    for f in "${FORMS[@]}"; do
      call admin POST "/forms/$f/deactivate"; call admin DELETE "/forms/$f/public-token"
      call admin PATCH "/forms/$f" '{"is_archived":true}'
    done
    for c in "${CUSTOMERS[@]}"; do call admin DELETE "/customers/$c"; done
    [ -n "$BRANCH" ] && call admin PATCH "/units/$BRANCH" '{"is_active":false}'
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "sign in"
login admin admin@acme.com; need 200 "login admin"
ADMIN_UNIT=$(echo "$BODY" | js d.user.unit_id); ORG=$(echo "$BODY" | js d.user.organisation_id)
login agent agent@acme.com; need 200 "login agent"
# who the responses are about: an account that's there already, so runs leave none behind
SARA=$(echo "$BODY" | js d.user.id); SARA_NAME="$(echo "$BODY" | js "d.user.first_name+' '+d.user.last_name")"
login other isolation-b@example.com; OTHER_OK=$CODE
[ "$OTHER_OK" = 200 ] || echo "  (isolation-b@example.com can't sign in: run the isolation fixture to check another organisation)"

echo "set up: a branch and a tagged and scored form"
call admin POST /units "{\"name\":\"E2E results $S\",\"organisation_id\":$ORG,\"type\":\"branch\",\"parent_unit_id\":$ADMIN_UNIT}"
need 201 "create a branch"; BRANCH=$(echo "$BODY" | js d.id)

call admin POST /forms "{\"name\":\"x\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"fields\":[{\"question\":\"Q\",\"type\":\"text\",\"tags\":[\"nps\"]}]}"
expect 422 "a text question can't measure NPS"
call admin POST /forms "{\"name\":\"x\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"fields\":[{\"question\":\"Q\",\"type\":\"text\",\"tags\":[\"<b>\"]}]}"
expect 422 "a tag is letters and digits"
call admin POST /forms "{\"name\":\"E2E results $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"settings\":{\"captcha\":false},\"scoring\":{\"enabled\":true},\"fields\":[
 {\"question\":\"Recommend us?\",\"type\":\"nps\",\"order\":0,\"tags\":[\" NPS \",\"nps\",\"loyalty\"]},
 {\"question\":\"Satisfied?\",\"type\":\"scale\",\"order\":1,\"config\":{\"min\":1,\"max\":5},\"tags\":[\"csat\"],\"score_weight\":1},
 {\"question\":\"Easy?\",\"type\":\"rating\",\"order\":2,\"config\":{\"levels\":7},\"tags\":[\"ces\"]},
 {\"question\":\"=Anything else?\",\"type\":\"long_text\",\"order\":3}]}"
need 201 "create the form"
FORM=$(echo "$BODY" | js d.id); TOKEN=$(echo "$BODY" | js d.public_token); FORMS+=("$FORM")
Q1=$(echo "$BODY" | js d.fields[0].id); Q2=$(echo "$BODY" | js d.fields[1].id); Q3=$(echo "$BODY" | js d.fields[2].id); Q4=$(echo "$BODY" | js d.fields[3].id)
truthy "JSON.stringify(d.fields[0].tags)==='[\"nps\",\"loyalty\"]'" "tags are tidied"
call - GET "/public/forms/$TOKEN"; expect 200 "the public form"
truthy "d.fields.length===4 && d.fields.every(f=>!('tags' in f))" "respondents don't get the tags"
truthy "typeof d.started==='string'" "and get the time they opened it, signed"

echo "email invitations (T2.6.2)"
mk_customer() { # mk_customer N
  call admin POST /customers "{\"first_name\":\"Cust$1\",\"last_name\":\"E2E\",\"email\":\"e2e-inv$1-$S@example.com\"}"
  need 201 "create customer $1"; NEW_ID=$(echo "$BODY" | js d.id); CUSTOMERS+=("$NEW_ID")
}
mk_customer 1; C1=$NEW_ID
mk_customer 2; C2=$NEW_ID
call admin POST "/forms/$FORM/customer-assignments" "{\"customer_ids\":[$C1,$C2],\"due_at\":\"2030-01-01T00:00:00Z\"}"; need 201 "assign"
A1=$(echo "$BODY" | js "d.items.find(a=>a.customer_id===$C1).id"); INV1=$(echo "$BODY" | js "d.items.find(a=>a.customer_id===$C1).invite_token")
truthy "d.items.every(a=>a.email_status===null && a.opened_at===null && a.email_count===0)" "nobody emailed yet"
INVITE="/forms/$FORM/customer-assignments/invitations"
call agent POST "$INVITE" '{}'; expect 403 "an agent can't send invitations"
call admin POST "$INVITE" '{"to":"someone@example.com"}'; expect 422 "only to assigned customers"
call admin POST "$INVITE" '{"assignment_ids":[999999999]}'; expect 404 "an assignment that isn't there"; error_is customer_assignments.not_found "  named"
[ "$OTHER_OK" = 200 ] && { call other POST "$INVITE" '{}'; missing "another organisation can't send them"; }
call admin POST "$INVITE" '{"message":"We value your visit","locale":"ar"}'
if [ "$CODE" = 409 ] && [ "$(echo "$BODY" | js d.error)" = customer_assignments.email_off ]; then
  echo "  (email is off on this API: start it with EMAIL_PROVIDERS=log EMAIL_FROM=no-reply@cx.test to check the emails)"
else
  expect 202 "email everyone who hasn't answered"
  truthy "d.queued===2 && d.more===false" "both are queued"
  call admin POST "$INVITE" '{}'; truthy "d.queued===0" "a second click emails nobody"
  call admin POST "$INVITE" "{\"assignment_ids\":[$A1]}"; truthy "d.queued===0 && d.recently_emailed===1" "nor does naming them"
  if [ -n "$CRON" ]; then
    for _ in 1 2 3 4 5 6 7 8; do
      curl -s -X POST -H "Authorization: Bearer $CRON" "$API/internal/jobs/tick" >/dev/null
      call admin GET "/forms/$FORM/customer-assignments"
      [ "$(echo "$BODY" | js "d.items.every(a=>a.email_status!=='queued')")" = true ] && break
      sleep 8
    done
    truthy "d.items.every(a=>a.email_status==='sent' && a.email_sent_at && a.email_count===1)" "the worker sent them, and each says so"
  else
    echo "  (no JOBS_CRON_SECRET: skipping the sending)"
  fi
fi
call - GET "/public/forms/$TOKEN?invite=$INV1"; expect 200 "a customer opens their link"
STARTED=$(echo "$BODY" | js d.started)
call admin GET "/forms/$FORM/customer-assignments"
truthy "d.items.find(a=>a.customer_id===$C1).opened_at && !d.items.find(a=>a.customer_id===$C2).opened_at" "theirs is opened, the other isn't"
sleep 2
call - POST "/public/forms/$TOKEN/submit" "{\"answers\":{\"$Q1\":10,\"$Q2\":5,\"$Q3\":7,\"$Q4\":\"=HYPERLINK(1)\"},\"invite\":\"$INV1\",\"started\":\"$STARTED\"}"
expect 201 "and answers through it"; R1=$(echo "$BODY" | js d.submission_id)
CUSTOMERS=("$C2")  # the first has a response now
call admin GET "/forms/$FORM/customer-assignments?status=answered"; truthy "d.total===1 && d.items[0].customer_id===$C1" "sent, opened, answered"
call admin POST "$INVITE" "{\"assignment_ids\":[$A1]}"
[ "$CODE" = 202 ] && truthy "d.queued===0 && d.already_answered===1" "nobody who answered is emailed"

echo "responses about a branch and an employee"
call admin POST "/forms/$FORM/prefill-links" "{\"subject_employee_id\":$SARA,\"subject_unit_id\":$BRANCH}"; need 201 "a link"
LINK=$(echo "$BODY" | js d.token)
answer() { # answer N NPS CSAT CES [EXTRA]
  call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"e2e-res$1-$S@example.com\",\"first_name\":\"Res$1\",\"last_name\":\"E2E\"},\"answers\":{\"$Q1\":$2,\"$Q2\":$3,\"$Q3\":$4}${5:-}}"
  need 201 "response $1"; LAST=$(echo "$BODY" | js d.submission_id)
}
answer 2 9 4 6 ",\"prefill\":\"$LINK\""; R2=$LAST
answer 3 8 3 4 ",\"prefill\":\"$LINK\",\"started\":\"forged.token\""; R3=$LAST
answer 4 2 1 1; R4=$LAST

echo "the overview (T2.7.1) and the metrics (T2.7.3)"
call admin POST /results/overview "{\"form_id\":$FORM}"; expect 200 "the overview"
truthy "d.responses===4 && d.started===4 && d.completion_rate===100 && d.scope==='organisation'" "four responses, all finished"
# csat alone is weighted, by its default points: 5 -> 100, 4 -> 80, 3 -> 60, 1 -> 20
truthy "d.scored_responses===4 && d.average_score===65" "an average score"
truthy "d.timed_responses===1 && d.average_seconds>=2 && d.average_seconds<120" "only the one that sent its time is timed"
truthy "d.metrics.nps.answers===4 && d.metrics.nps.promoters===2 && d.metrics.nps.passives===1 && d.metrics.nps.detractors===1 && d.metrics.nps.score===25" "NPS 25"
truthy "d.metrics.csat.satisfied===2 && d.metrics.csat.score===50" "CSAT 50%"
truthy "d.metrics.ces.answers===4 && d.metrics.ces.easy===2 && d.metrics.ces.score===4.5" "CES 4.5"
call agent POST /results/overview "{\"form_id\":$FORM}"; expect 403 "an agent sees no results"

echo "per-question summaries (T2.7.2)"
call admin POST /results/summary "{\"form_id\":$FORM}"; expect 200 "the summary"
truthy "d.questions[0].tags.includes('loyalty') && d.questions[0].nps.score===25" "the NPS question, with its tags"
truthy "d.questions[1].distribution.length===5 && d.questions[1].avg===3.25" "every point of the scale"
truthy "d.questions[3].samples.length===1 && d.questions[3].answered===1" "the latest text answers"

echo "filters (T2.7.4)"
call admin GET "/results/forms/$FORM/filter-options"; expect 200 "what it can be filtered by"
truthy "d.branches.length===1 && d.branches[0].id===$BRANCH && d.employees.length===1 && d.employees[0].id===$SARA && d.units.some(u=>u.id===$ADMIN_UNIT)" "the branch, the employee and the units above"
count() { # count FILTERS WANTED LABEL
  call admin POST /results/overview "{\"form_id\":$FORM,\"filters\":$1}"; truthy "d.responses===$2" "$3"
}
count "{\"branch_ids\":[$BRANCH]}" 2 "by branch"
count "{\"unit_ids\":[$ADMIN_UNIT],\"include_sub_units\":true}" 2 "by unit, with those under it"
count "{\"unit_ids\":[$ADMIN_UNIT]}" 0 "by that unit alone"
count "{\"subject_employee_ids\":[$SARA]}" 2 "by employee"
count "{\"statuses\":[\"late\"]}" 0 "by status"
count "{\"submitted_from\":\"2030-01-01T00:00:00Z\"}" 0 "by date"
count "{\"min_score\":99}" 1 "by score"
count "{\"max_score\":20}" 1 "and by the lowest"
call admin POST /results/summary "{\"form_id\":$FORM,\"filters\":{\"branch_ids\":[$BRANCH],\"min_score\":70}}"
truthy "d.questions[0].answered===1" "the questions follow the same filters"
call admin POST /results/overview "{\"form_id\":$FORM,\"filters\":{\"min_score\":60,\"max_score\":10}}"; expect 422 "a range that ends before it starts"

echo "the submissions list (T2.7.7) and one response (T2.7.6)"
call admin GET "/submissions?form_id=$FORM&branch_id=$BRANCH&sort_by=submitted_at&sort_dir=asc"; expect 200 "the list, by branch"
truthy "d.total===2 && d.items.map(i=>i.id).join()==='$R2,$R3' && d.items[0].subject_unit_name && d.items[0].scored" "those two, in order"
call admin GET "/submissions?form_id=$FORM&min_score=99"; truthy "d.total===1 && d.items[0].id===$R1" "by score"
call admin GET "/submissions?form_id=$FORM&submitter_search=res4"; truthy "d.total===1 && d.items[0].id===$R4" "by the name given"
call admin GET "/submissions?form_id=$FORM&min_score=90&max_score=10"; expect 422 "a bad range"; error_is results.invalid_filters "  named"
P=""; for o in 0 1 2 3; do call admin GET "/submissions?form_id=$FORM&sort_by=status&limit=1&offset=$o"; P="$P $(echo "$BODY" | js d.items[0].id)"; done
same "$(echo $P | tr ' ' '\n' | sort -u | wc -l | tr -d ' ')" 4 "no row repeats or goes missing across pages"
call admin GET "/submissions/$R2/detail"; expect 200 "one response"
truthy "d.form_name==='E2E results $S' && d.subject_employee_name==='$SARA_NAME' && d.subject_unit_name && d.contact.email && d.can_review" "who, about whom and where"
call admin GET "/submissions/$R1/detail"; truthy "d.duration_seconds>=2" "and how long it took"
call agent GET "/submissions/$R2/detail"; missing "an agent can't read it"

echo "export (T2.7.5)"
download admin "$TMP/r.csv" "{\"form_id\":$FORM,\"format\":\"csv\"}"; expect 200 "as CSV"
same "$(head -c 3 "$TMP/r.csv" | od -An -tx1 | tr -d ' \n')" efbbbf "marked as UTF-8"
same "$(grep -c . "$TMP/r.csv" | tr -d ' ')" 5 "a header and four rows"
same "$(grep -cE "(^|,)\"?[=@]" "$TMP/r.csv" | tr -d ' ')" 0 "no cell is a formula"
same "$(grep -c "'=HYPERLINK(1)" "$TMP/r.csv" | tr -d ' ')" 1 "the text is kept, disarmed"
download admin "$TMP/b.csv" "{\"form_id\":$FORM,\"format\":\"csv\",\"filters\":{\"branch_ids\":[$BRANCH]}}"
same "$(grep -c . "$TMP/b.csv" | tr -d ' ')" 3 "filtered by branch"
download admin "$TMP/a.csv" "{\"form_id\":$FORM,\"format\":\"csv\"}" ar
same "$(grep -c "الرد" "$TMP/a.csv" | tr -d ' ')" 1 "headers in Arabic"
download admin "$TMP/r.xlsx" "{\"form_id\":$FORM,\"format\":\"xlsx\"}"; expect 200 "as Excel"
XLSX="$TMP/r.xlsx"; command -v cygpath >/dev/null && XLSX="$(cygpath -w "$XLSX")"
same "$("$PY" -I -c '
import sys
from openpyxl import load_workbook
s = load_workbook(sys.argv[1]).active
print(s.max_row, sum(1 for r in s.iter_rows() for c in r if c.data_type == "f"))' "$XLSX" | tr -d '\r')" "5 0" "five rows, no formulas"
download agent "$TMP/x.csv" "{\"form_id\":$FORM,\"format\":\"csv\"}"; expect 403 "an agent can't export"
call admin GET "/audit/records/form/$FORM"
[ "$CODE" = 200 ] && truthy "JSON.stringify(d).includes('form.results_exported')" "the export is in the audit log"

echo "an unscored questionnaire has no score"
call admin POST /forms "{\"name\":\"E2E unscored $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"settings\":{\"captcha\":false},\"fields\":[{\"question\":\"OK?\",\"type\":\"boolean\"}]}"
need 201 "create it"; PLAIN=$(echo "$BODY" | js d.id); PT=$(echo "$BODY" | js d.public_token); PQ=$(echo "$BODY" | js d.fields[0].id); FORMS+=("$PLAIN")
call - POST "/public/forms/$PT/submit" "{\"customer\":{\"email\":\"e2e-res5-$S@example.com\",\"first_name\":\"Res5\",\"last_name\":\"E2E\"},\"answers\":{\"$PQ\":true}}"; need 201 "answer it"
call admin POST /results/overview "{\"form_id\":$PLAIN}"
truthy "d.responses===1 && d.scored_responses===0 && d.average_score===null && d.metrics.nps===null" "no average, no metrics"
call admin GET "/submissions?form_id=$PLAIN"; truthy "d.items[0].scored===false" "and the list knows"

if [ "$OTHER_OK" = 200 ]; then
  echo "another organisation sees none of it"
  call other POST /results/overview "{\"form_id\":$FORM}"; missing "POST /results/overview"
  call other POST /results/summary "{\"form_id\":$FORM}"; missing "POST /results/summary"
  call other GET "/results/forms/$FORM/filter-options"; missing "GET /results/forms/{id}/filter-options"
  download other "$TMP/o.csv" "{\"form_id\":$FORM,\"format\":\"csv\"}"; missing "POST /results/export"
  call other GET "/submissions/$R2/detail"; missing "GET /submissions/{id}/detail"
  call other GET "/submissions?form_id=$FORM&branch_id=$BRANCH"; truthy "d.total===0" "GET /submissions lists none of ours"
  call other GET "/submissions?unit_id=$ADMIN_UNIT"; truthy "d.total===0" "nor through our unit's id"
  call other POST /results/query "{\"filters\":{\"unit_ids\":[$ADMIN_UNIT],\"include_sub_units\":true}}"
  [ "$CODE" = 200 ] && truthy "d.rows.length===0" "nor do results by our unit"
  call other GET "/forms/$FORM/customer-assignments"; missing "GET /forms/{id}/customer-assignments"
fi

echo
echo "$checks checks, $fails failed"
[ "$fails" = 0 ]
