#!/usr/bin/env bash
# E2.8 end to end with plain curl, against the real database and the real
# grading model: short answers graded in Arabic and English, contradictions
# capped, the grader stored with each mark and hidden from respondents, marks
# that stay when a grader saves other points, a form's language on its public
# page, phone answers in Arabic digits, and another organisation seeing none
# of it.
#
#   cx-api must be running (python scripts.py dev) on $API (default :8000), on
#   the seeded database, with JOBS_RUNNER=inline (the regrade runs in the
#   request) and the model downloaded (python scripts.py grading:download).
#   Writes: two forms (archived at the end, KEEP=1 keeps them), 2 public
#   submissions with one customer each (public submits are limited to 10 a
#   minute) and 2 exam attempts by agent@acme.com.
#   Usage: bash e2e/arabic-grading-curl.sh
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
  if [ $# -ge 1 ]; then
    # from a file: Windows' curl mangles Arabic in its arguments
    printf '%s' "$1" > "$TMP/body.json"
    args+=(-H 'Content-Type: application/json; charset=utf-8' --data-binary "@$TMP/body.json")
  fi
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
  else fails=$((fails+1)); printf '  FAIL  %s :: %s\n' "$2" "$(echo "$BODY" | head -c 600)"; fi
}
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }

S=$(date +%s)
FORMS=()
cleanup() {
  if [ "${KEEP:-}" != 1 ]; then
    for f in ${FORMS[@]+"${FORMS[@]}"}; do
      call admin POST "/forms/$f/deactivate"; call admin DELETE "/forms/$f/public-token"
      call admin PATCH "/forms/$f" '{"is_archived":true}'
    done
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "sign in"
login admin admin@acme.com; need 200 "login admin"
login agent agent@acme.com; need 200 "login agent"
login other isolation-b@example.com; OTHER_OK=$CODE
[ "$OTHER_OK" = 200 ] || echo "  (isolation-b@example.com can't sign in: run the isolation fixture to check another organisation)"

echo "an exam of written answers, in Arabic and English"
call admin POST /forms "{\"name\":\"E2E arabic grading $S\",\"type\":\"exam\",\"submitter_type\":[\"employee\"],\"max_attempts\":5,\"settings\":{\"results_revealed\":true},\"fields\":[
 {\"question\":\"عاصمة مصر؟\",\"type\":\"text\",\"right_answer\":\"القاهرة\",\"score_weight\":1,\"order\":0},
 {\"question\":\"كيف نتعامل مع الشكوى؟\",\"type\":\"text\",\"right_answer\":\"يتم تصعيد الشكوى إلى مدير الفرع\",\"score_weight\":1,\"order\":1},
 {\"question\":\"مدة الاسترجاع؟\",\"type\":\"text\",\"right_answer\":\"مدة الاسترجاع 14 يوما من تاريخ الشراء\",\"score_weight\":1,\"order\":2},
 {\"question\":\"Return period?\",\"type\":\"text\",\"right_answer\":\"The return period is 14 days from purchase\",\"score_weight\":1,\"order\":3},
 {\"question\":\"Verify?\",\"type\":\"text\",\"right_answer\":\"Verify the customer's identity before sharing account details\",\"score_weight\":1,\"order\":4},
 {\"question\":\"Pick\",\"type\":\"single_choice\",\"options\":[\"A\",\"B\"],\"right_answer\":\"A\",\"score_weight\":1,\"order\":5}]}"
need 201 "create the exam"
EXAM=$(echo "$BODY" | js d.id); FORMS+=("$EXAM")
ID() { echo "$BODY" | js "d.fields.find(f=>f.order===$1).id"; }
Q0=$(ID 0); Q1=$(ID 1); Q2=$(ID 2); Q3=$(ID 3); Q4=$(ID 4); Q5=$(ID 5)
echo "  form $EXAM"
share() { echo "(d.scores.text['$1']||{}).share"; }

echo "good answers"
call agent POST /submissions/start "{\"form_id\":$EXAM}"; need 201 "the agent starts"
GOOD=$(echo "$BODY" | js d.id)
call agent POST "/submissions/$GOOD/submit" "{\"answers\":{\"$Q0\":\"القَاهِره\",\"$Q1\":\"نرفع الشكوى لمدير الفرع\",\"$Q2\":\"يمكن الإرجاع خلال ١٤ يوم من الشراء\",\"$Q3\":\"You can return it up to 14 days after buying\",\"$Q4\":\"Verify the customer's identity before sharing account details.\",\"$Q5\":\"A\"}}"
expect 200 "and answers in their own words"
call admin GET "/submissions/$GOOD/detail"; expect 200 "the reviewer reads it"
truthy "d.scores.pending.length===0" "nothing waits: the model is there"
truthy "$(share $Q0)===1" "another spelling of the same word is fully right"
truthy "$(share $Q1)>=0.6" "an Arabic paraphrase earns most of the marks"
truthy "$(share $Q2)>=0.5" "and one with Arabic digits"
truthy "$(share $Q3)>=0.6" "an English paraphrase too"
truthy "$(share $Q4)===1" "the same words with a full stop are fully right"
truthy "Object.values(d.scores.text).every(m=>m.grader===2&&!m.flag)" "each mark names its grader, and nothing is flagged"
truthy "!('$Q5' in d.scores.text)" "a choice isn't a written answer"
GOOD_SCORE=$(echo "$BODY" | js d.score)

echo "wrong answers"
call agent POST /submissions/start "{\"form_id\":$EXAM}"; need 201 "the agent tries again"
BAD=$(echo "$BODY" | js d.id)
call agent POST "/submissions/$BAD/submit" "{\"answers\":{\"$Q0\":\"سيارة\",\"$Q1\":\"يتم حذف الشكوى\",\"$Q2\":\"مدة الاسترجاع ٣٠ يوما من تاريخ الشراء\",\"$Q3\":\"The return period is 30 days from purchase\",\"$Q4\":\"Do not verify the customer's identity before sharing account details\",\"$Q5\":\"B\"}}"
expect 200 "and answers wrong"
call admin GET "/submissions/$BAD/detail"
truthy "$(share $Q0)<=0.3 && $(share $Q1)<=0.4" "unrelated and opposite actions earn little"
truthy "$(share $Q2)===0.3 && d.scores.text['$Q2'].flag==='number'" "another number is capped at 30%, in Arabic digits too"
truthy "$(share $Q3)===0.3 && d.scores.text['$Q3'].flag==='number'" "and in English"
truthy "$(share $Q4)===0.3 && d.scores.text['$Q4'].flag==='negation'" "so is the opposite"
truthy "d.score<35 && d.score<$GOOD_SCORE-30" "well under the good attempt ($GOOD_SCORE)"
BAD_SCORE=$(echo "$BODY" | js d.score)

echo "what the respondent sees"
call agent GET "/submissions/$BAD/detail"; expect 200 "the agent reads their attempt"
truthy "d.scores && d.scores.total===d.score && !('text' in d.scores) && !JSON.stringify(d).includes('negation')" "the score, not what the grader noticed"

echo "saving other points doesn't mark written answers again"
call admin PUT "/submissions/$BAD/grading" "{\"questions\":{\"$Q0\":{\"points\":1}}}"; expect 200 "the reviewer gives the first answer its point"
truthy "JSON.stringify(d.scores.manual)==='[$Q0]' && d.scores.text['$Q3'].share===0.3" "the others keep theirs"
call admin PUT "/submissions/$BAD/grading" '{"questions":{}}'; expect 200 "and takes it back"
truthy "d.score===$BAD_SCORE" "the score is what it was"

echo "a regrade"
call admin POST "/forms/$EXAM/regrade"; expect 202 "regrade every attempt"
call admin GET "/submissions/$GOOD/detail"
truthy "Math.abs(d.score-($GOOD_SCORE))<1e-6" "the same grader gives the same score"

echo "a questionnaire in Arabic"
call admin POST /forms "{\"name\":\"E2E arabic form $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"settings\":{\"language\":\"fr\"},\"fields\":[{\"question\":\"Q\",\"type\":\"text\"}]}"
expect 422 "a language the app doesn't speak is refused"
call admin POST /forms "{\"name\":\"E2E arabic form $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"scoring\":{\"enabled\":true},\"settings\":{\"language\":\"ar\"},\"fields\":[
 {\"question\":\"رقم الهاتف\",\"type\":\"phone_number\",\"order\":0},
 {\"question\":\"ما قيمتنا الأولى؟\",\"type\":\"text\",\"right_answer\":\"الصدق والأمانة\",\"score_weight\":1,\"order\":1}]}"
need 201 "create it"
FORM=$(echo "$BODY" | js d.id); TOKEN=$(echo "$BODY" | js d.public_token); FORMS+=("$FORM")
P=$(ID 0); W=$(ID 1)
truthy "d.settings.language==='ar'" "its language is saved"
call - GET "/public/forms/$TOKEN"; expect 200 "the public page"
truthy "d.language==='ar'" "is told its language"
truthy "d.fields.every(f=>!('right_answer' in f))" "and no answers"

submit() { call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"$1\",\"first_name\":\"سارة\",\"last_name\":\"علي\",\"phone\":\"٠١٠٠١٢٣٤٥٦٧\"},\"answers\":$2}"; }
submit "ar1-$S@example.com" "{\"$P\":\"+٢٠ ١٠٠ ١٢٣ ٤٥٦٧\",\"$W\":\"الامانه والصدق\"}"
expect 201 "a customer answers with an Arabic keyboard"
SUB=$(echo "$BODY" | js d.submission_id)
call admin GET "/submissions/$SUB/detail"; expect 200 "the reviewer reads it"
truthy "d.answers['$P']==='+20 100 123 4567' && d.contact.phone==='01001234567'" "phone numbers are stored in 0-9"
truthy "d.contact.first_name==='سارة' && d.answers['$W']==='الامانه والصدق'" "and the rest as it was typed"
truthy "$(share $W)>=0.8" "the same values in another order and spelling are right"
submit "ar2-$S@example.com" "{\"$P\":\"هاتفي ٠١٠\"}"
expect 422 "words aren't a phone number"
call admin PATCH "/forms/$FORM" '{"settings":{"language":"auto"}}'; expect 200 "back to automatic"
call - GET "/public/forms/$TOKEN"; truthy "d.language==='auto'" "the page follows the respondent again"

if [ "$OTHER_OK" = 200 ]; then
  echo "another organisation"
  call other GET "/submissions/$SUB/detail"; expect 404 "can't read a response"
  call other PUT "/submissions/$BAD/grading" '{"questions":{}}'; expect 404 "can't grade one"
  call other PATCH "/forms/$FORM" '{"settings":{"language":"en"}}'; expect 404 "can't set a form's language"
  call other POST "/forms/$EXAM/regrade"; expect 404 "can't regrade"
  call - GET "/public/forms/$TOKEN"; truthy "d.language==='auto'" "and nothing it tried changed the form"
fi

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
