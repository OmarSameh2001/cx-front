#!/usr/bin/env bash
# What the emails say, end to end with plain curl.
#
# The API is started with EMAIL_PROVIDERS=log, so an email is written to the
# API's log instead of being sent ("email (not sent) to ADDRESS: SUBJECT",
# then its text), and the script reads it there after the worker's tick has
# delivered it. Checked: the channel test email; customer invitations in
# English (with a due date) and Arabic (with the sender's note), each with the
# customer's own link; the copy of a respondent's answers (T2.11.11), with the
# answers on their path and never an answer key or a file; no copy for an
# anonymous form; and nothing of the other organisation's. (Exams never send
# a copy: that is unit-tested in cx-api tests/test_quick_wins_b_e211.py.)
#
#   Starts its own API on $PORT (default 8024) and stops it at the end.
#   Needs JOBS_CRON_SECRET (cx-api/.env) to run the worker's tick. The tick
#   delivers whatever email is queued in the shared database; with
#   EMAIL_PROVIDERS=log it is only written to this script's log.
#   Writes: forms, customers and responses in the isolation fixture (tag
#   gapsmail), removed at the end (KEEP=1 keeps them).
#   Usage: bash e2e/gaps-emails-curl.sh
set -u
PORT="${PORT:-8024}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=gapsmail
IP="10.234.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
CRON="${JOBS_CRON_SECRET:-$(grep -E '^JOBS_CRON_SECRET=' "$API_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r"')}"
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
  local args=(-s -X "$method" -w $'\n%{http_code}' -H "X-Forwarded-For: ${CALL_IP:-$IP}")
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
# mail_to ADDRESS: the emails logged to ADDRESS, subject line first, as JSON [{subject,text}]
mail_to() {
  node -e "
const log=require('fs').readFileSync(process.argv[1],'utf8').split(/\r?\n/), who='email (not sent) to '+process.argv[2]+': ';
const out=[]; let cur=null;
for (const line of log) {
  const at=line.indexOf(who);
  if (at>=0) { cur={subject:line.slice(at+who.length),text:''}; out.push(cur); continue; }
  // a new log entry ends the mail: its timestamp may start with a colour code
  const plain=line.replace(/\x1b\[[0-9;]*m/g,'');
  if (cur && (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(plain) || plain.includes('email (not sent) to '))) cur=null;
  if (cur) cur.text+=line+'\n';
}
console.log(JSON.stringify(out));" "$TMP/api.log" "$1"
}
# deliver ADDRESS [N]: runs the worker's tick until N emails (default 1) to ADDRESS are logged; BODY = mail_to
deliver() {
  local want="${2:-1}"
  for _ in $(seq 1 10); do
    curl -s -o /dev/null -X POST -H "Authorization: Bearer $CRON" "$API/internal/jobs/tick"
    BODY="$(mail_to "$1")"
    [ "$(echo "$BODY" | js "d.length>=$want")" = true ] && return 0
    sleep 3
  done
}

[ -n "$CRON" ] || { echo "setup failed: no JOBS_CRON_SECRET in the env or cx-api/.env"; exit 2; }

echo "start the API on :$PORT, logging email"
(cd "$API_DIR" && PYTHONUTF8=1 EMAIL_PROVIDERS=log EMAIL_FROM="CX <no-reply@cx.test>" LOGINS_PER_MINUTE_PER_IP=1000 \
  PUBLIC_SUBMITS_PER_MINUTE_PER_IP=1000 PUBLIC_SUBMITS_PER_HOUR_PER_RESPONDENT=1000 \
  exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90

echo "sign in"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag "$TAG" | tail -1)"
A_EMAIL="$(echo "$FIX" | js d.A.email)"; B_EMAIL="$(echo "$FIX" | js d.B.email)"
login a "$A_EMAIL"; need 200 "A's admin"
login b "$B_EMAIL"; need 200 "B's admin"
A_ORG=$(echo "$FIX" | js d.A.org_id)
call a GET "/organisations/$A_ORG"; need 200 "A's organisation"; ORG_NAME="$(echo "$BODY" | js d.name)"
S=$(date +%s)

echo "the channel test email"
call a POST /notifications/test '{"channels":["email"]}'; expect 200 "a test is asked for"
deliver "$A_EMAIL"
truthy "d.length>=1 && d[0].subject==='Test notification'" "  the admin gets 'Test notification'"
truthy "d[0].text.includes('If you can read it, email notifications work')" "  saying email works"
call a POST /notifications/test '{"channels":["email"],"locale":"ar"}'; expect 200 "  and in Arabic"
deliver "$A_EMAIL" 2
truthy "d[1].subject==='إشعار تجريبي'" "  'إشعار تجريبي'"

echo "customer invitations"
call a POST /forms "{\"name\":\"E2E mail form $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"settings\":{\"captcha\":false},\"fields\":[{\"key\":\"ok\",\"question\":\"Was it good?\",\"type\":\"boolean\",\"order\":0}]}"
need 201 "a form for customers"; INV_FORM=$(echo "$BODY" | js d.id); INV_TOKEN=$(echo "$BODY" | js d.public_token)
for n in 1 2; do
  call a POST /customers "{\"first_name\":\"Mona$n\",\"last_name\":\"Mail\",\"email\":\"gapsmail-c$n-$S@example.com\"}"; need 201 "customer $n"
  eval "C$n=$(echo "$BODY" | js d.id)"
done
call a POST "/forms/$INV_FORM/customer-assignments" "{\"customer_ids\":[$C1]}"; need 201 "Mona1 assigned, no due date"
A1=$(echo "$BODY" | js "d.items[0].id"); INV1=$(echo "$BODY" | js "d.items[0].invite_token")
call a POST "/forms/$INV_FORM/customer-assignments" "{\"customer_ids\":[$C2],\"due_at\":\"2030-01-15T00:00:00Z\"}"; need 201 "Mona2 assigned, due 15 Jan 2030"
A2=$(echo "$BODY" | js "d.items.find(a=>a.customer_id===$C2).id"); INV2=$(echo "$BODY" | js "d.items.find(a=>a.customer_id===$C2).invite_token")
call a POST "/forms/$INV_FORM/customer-assignments/invitations" "{\"assignment_ids\":[$A1],\"message\":\"We value your visit\",\"locale\":\"ar\"}"
expect 202 "Mona1 is invited in Arabic, with a note"
call a POST "/forms/$INV_FORM/customer-assignments/invitations" "{\"assignment_ids\":[$A2]}"
expect 202 "Mona2 is invited in English"
deliver "gapsmail-c1-$S@example.com"
truthy "d.length===1 && d[0].subject==='$ORG_NAME: E2E mail form $S'" "Mona1's subject: organisation: form"
truthy "d[0].text.includes('مرحبًا Mona1') && d[0].text.includes('We value your visit') && d[0].text.includes('هذا الرابط خاص بك وحدك')" "  greets her in Arabic, with the note"
truthy "d[0].text.includes('/public/form/$INV_TOKEN') && d[0].text.includes('$INV1')" "  and carries her own link"
truthy "'$INV2'.length>20" "  Mona2 has a link of her own (token present)"
truthy "!d[0].text.includes('$INV2')" "  not Mona2's"
deliver "gapsmail-c2-$S@example.com"
truthy "d.length===1 && d[0].text.includes('Hello Mona2') && d[0].text.includes('would like your answers to E2E mail form $S by')" "Mona2's is in English, with the due date"
truthy "d[0].text.includes('2030') && d[0].text.includes('$INV2') && d[0].text.includes(\"please don't forward it\")" "  her own link, and not to forward it"
call a GET "/forms/$INV_FORM/customer-assignments"
truthy "d.items.every(a=>a.email_status==='sent' && a.email_count===1)" "both assignments say sent, once"

echo "the copy of a respondent's answers"
call a POST /forms "{\"name\":\"E2E receipt $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"settings\":{\"captcha\":false,\"email_receipt\":true},\"scoring\":{\"enabled\":true},\"fields\":[
  {\"key\":\"late\",\"question\":\"Was it late?\",\"type\":\"single_choice\",\"options\":[\"Yes\",\"No\"],\"right_answer\":\"No\",\"score_weight\":1,\"order\":0},
  {\"key\":\"why\",\"question\":\"What happened?\",\"type\":\"long_text\",\"order\":1},
  {\"key\":\"proof\",\"question\":\"A photo\",\"type\":\"file\",\"order\":2},
  {\"key\":\"skip\",\"question\":\"Left empty\",\"type\":\"text\",\"order\":3}
 ]}"
need 201 "a form that sends a copy"; R_TOKEN=$(echo "$BODY" | js d.public_token)
LATE=$(echo "$BODY" | js "d.fields.find(f=>f.key==='late').id"); WHY=$(echo "$BODY" | js "d.fields.find(f=>f.key==='why').id")
RADDR="gapsmail-r-$S@example.com"
CALL_IP="10.235.1.1" call - POST "/public/forms/$R_TOKEN/submit" "{\"customer\":{\"email\":\"$RADDR\",\"first_name\":\"Rami\",\"last_name\":\"Copy\"},\"answers\":{\"$LATE\":\"Yes\",\"$WHY\":\"The box was <b>wet</b>\"}}"
expect 201 "Rami answers"
deliver "$RADDR"
truthy "d.length===1 && d[0].subject==='$ORG_NAME: your answers to E2E receipt $S'" "his copy: 'your answers to' the form"
truthy "d[0].text.includes('Hello Rami') && d[0].text.includes('Was it late?: Yes') && d[0].text.includes('What happened?: The box was <b>wet</b>')" "  one 'question: answer' line each, text kept as typed"
truthy "!d[0].text.includes('A photo') && !d[0].text.includes('Left empty')" "  no file question, nothing unanswered"
truthy "!/\\bNo\\b/.test(d[0].text) && !/score|points/i.test(d[0].text)" "  no answer key, no score"
CALL_IP="10.235.1.2" call - POST "/public/forms/$R_TOKEN/submit" "{\"customer\":{\"email\":\"$RADDR\",\"first_name\":\"Rami\",\"last_name\":\"Copy\"},\"answers\":{\"$LATE\":\"No\"},\"locale\":\"ar\"}"
expect 201 "he answers again, in Arabic"
deliver "$RADDR" 2
truthy "d[1].subject==='$ORG_NAME: إجاباتك على E2E receipt $S' && d[1].text.includes('شكرًا لإجابتك')" "  the second copy is in Arabic"

echo "no copy when nobody is named"
call a POST /forms "{\"name\":\"E2E anon receipt $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"settings\":{\"captcha\":false,\"email_receipt\":true,\"anonymous\":true},\"fields\":[{\"key\":\"q\",\"question\":\"Fine?\",\"type\":\"boolean\",\"order\":0}]}"
need 201 "an anonymous form with receipts on"; AN_TOKEN=$(echo "$BODY" | js d.public_token); AN_Q=$(echo "$BODY" | js "d.fields[0].id")
AADDR="gapsmail-anon-$S@example.com"
CALL_IP="10.235.1.3" call - POST "/public/forms/$AN_TOKEN/submit" "{\"customer\":{\"email\":\"$AADDR\",\"first_name\":\"Ana\",\"last_name\":\"Nym\"},\"answers\":{\"$AN_Q\":true}}"
# an anonymous form may refuse the details outright (422): then there is nobody to email either
[[ "$CODE" == 201 || "$CODE" == 422 ]] && { checks=$((checks+1)); echo "  ok    $CODE the anonymous form takes the answer, or refuses the details"; } || expect 201 "the anonymous form answers"
deliver "$AADDR"
truthy "d.length===0" "  and no copy is sent"

echo "the other organisation"
call b GET "/forms/$INV_FORM/customer-assignments"; checks=$((checks+1))
if [[ "$CODE" == 404 ]]; then echo "  ok    404 B can't list A's invitations"; else fails=$((fails+1)); echo "  LEAK  $CODE B lists A's invitations"; fi
call b POST "/forms/$INV_FORM/customer-assignments/invitations" "{\"assignment_ids\":[$A1]}"; checks=$((checks+1))
if [[ "$CODE" == 404 ]]; then echo "  ok    404 nor send them"; else fails=$((fails+1)); echo "  LEAK  $CODE B sends A's invitations"; fi
BODY="$(mail_to "gapsmail-c1-$S@example.com")"
truthy "d.length===1" "  Mona1 still has one email"
BODY="$(mail_to "$B_EMAIL")"
truthy "d.length===0" "B's admin got none of A's email"

echo
echo "$checks checks, $fails failed"
[ "$fails" -eq 0 ]
