#!/usr/bin/env bash
# E2.4 end to end with plain curl, against the real database: the "scored"
# switch on a questionnaire, points per answer with reverse scoring, grade
# bands and pass marks, rules for blank and "not applicable" answers, an
# essay graded by hand with a comment and an override, the respondent seeing
# the comment but never the override's reason, an exam's answer key fixed
# and every attempt regraded, and another organisation seeing none of it.
#
#   cx-api must be running (python scripts.py dev) on $API (default :8000),
#   on the seeded database with migration f4a5b6c7d8e9 applied, and
#   JOBS_RUNNER=inline (the regrade runs in the request). Writes: three forms
#   (archived at the end, KEEP=1 keeps them), 2 public submissions (public
#   submits are limited to 10 a minute) and 1 exam attempt by agent@acme.com.
#   Usage: bash e2e/scoring-curl.sh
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
FORMS=()
cleanup() {
  if [ "${KEEP:-}" != 1 ]; then
    for f in "${FORMS[@]}"; do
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

form() { # form TYPE SUBMITTERS SCORING_JSON FIELDS_JSON
  call admin POST /forms "{\"name\":\"E2E scoring $S\",\"type\":\"$1\",\"submitter_type\":$2,\"scoring\":$3,\"fields\":$4}"
}

echo "scoring that doesn't fit is refused"
form questionnaire '["customer"]' '{"enabled":true}' '[{"question":"Pick","type":"single_choice","options":["A","B"],"scoring":{"reverse":true}}]'
expect 422 "points on a choice question"
form questionnaire '["customer"]' '{"enabled":true}' '[{"question":"Rate","type":"rating","scoring":{"points":[1,2]}}]'
expect 422 "points for the wrong number of answers"
form questionnaire '["customer"]' '{"enabled":true,"bands":[{"label":"A","min_score":50},{"label":"B","min_score":50}]}' '[{"question":"Q","type":"text"}]'
expect 422 "two grade bands starting at the same score"
form questionnaire '["customer"]' '{"enabled":true}' '[{"question":"Q","type":"text","score_weight":-1}]'
expect 422 "a negative weight"

echo "a scored questionnaire"
LIKERT='{"rows":["Staff were helpful","I had to wait too long"],"columns":["Strongly disagree","Disagree","Neutral","Agree","Strongly agree"]}'
form questionnaire '["customer"]' \
  '{"enabled":true,"pass_mark":60,"bands":[{"label":"Bronze","min_score":0},{"label":"Silver","min_score":60},{"label":"Gold","min_score":85}],"unanswered":"zero","not_applicable":"exclude","decimals":1}' \
  '[
   {"question":"Was it on time?","type":"boolean","right_answer":"true","score_weight":1,"order":0},
   {"question":"How was it?","type":"scale","config":{"min":1,"max":5,"allow_na":true},"score_weight":2,"scoring":{"points":[0,0,1,2,4]},"order":1},
   {"question":"How hard was it to book?","type":"rating","score_weight":1,"scoring":{"reverse":true},"order":2},
   {"question":"Agree?","type":"likert","config":'"$LIKERT"',"score_weight":2,"scoring":{"reverse_rows":["I had to wait too long"]},"order":3},
   {"question":"Recommend us?","type":"nps","score_weight":0,"order":4},
   {"question":"Tell us more","type":"long_text","score_weight":2,"order":5}
  ]'
need 201 "create the questionnaire"
SURVEY=$(echo "$BODY" | js d.id); TOKEN=$(echo "$BODY" | js d.public_token); FORMS+=("$SURVEY")
ID() { echo "$BODY" | js "d.fields.find(f=>f.order===$1).id"; }
B=$(ID 0); SC=$(ID 1); R=$(ID 2); L=$(ID 3); N=$(ID 4); E=$(ID 5)
echo "  form $SURVEY"
truthy "d.scoring.enabled && d.scoring.pass_mark===60 && d.scoring.bands.length===3 && d.scoring.hidden==='exclude'" "the scoring config is saved, with its defaults"
truthy "JSON.stringify(d.fields.find(f=>f.id===$SC).scoring)==='{\"points\":[0,0,1,2,4]}' && d.fields.find(f=>f.id===$R).scoring.reverse" "and each question's points"

call - GET "/public/forms/$TOKEN"; expect 200 "the public form"
truthy "d.fields.every(f=>!('scoring' in f) && !('right_answer' in f) && !('score_weight' in f))" "respondents get no points, answers or weights"

submit() { # submit EMAIL ANSWERS_JSON
  call - POST "/public/forms/$TOKEN/submit" \
    "{\"customer\":{\"email\":\"$1\",\"first_name\":\"Score\",\"last_name\":\"Test\"},\"answers\":$2}"
}
submit "s1-$S@example.com" "{\"$B\":true,\"$SC\":4,\"$R\":2,\"$L\":{\"Staff were helpful\":\"Strongly agree\",\"I had to wait too long\":\"Disagree\"},\"$N\":9,\"$E\":\"The staff knew the product well.\"}"
expect 201 "a customer answers"
SUB=$(echo "$BODY" | js d.submission_id)
call admin GET "/submissions/$SUB/detail"; expect 200 "the reviewer reads it"
# on time 1/1; scale 4 -> 2 of 4 points -> 1/2; rating 2 reversed is 4 of 5 -> 0.8/1;
# likert (5 + reversed 2 -> 4) / 5 each -> 0.9 of 2 = 1.8/2; the essay waits: 4.6 of 6
truthy "d.scores.scored && d.scores.total===76.7 && JSON.stringify(d.scores.pending)==='[$E]'" "scored from points and reverse scoring, the essay waiting (76.7)"
truthy "d.scores.band===null && d.scores.passed===null && d.can_grade" "no band or verdict while an answer waits"
truthy "!d.scores.questions.some(q=>q.field_id===$N)" "a question worth nothing isn't scored"
truthy "d.fields.find(f=>f.id===$E).grading==='manual' && d.fields.find(f=>f.id===$SC).grading==='points' && d.fields.find(f=>f.id===$B).grading==='key'" "each question says how it's graded"

submit "s2-$S@example.com" "{\"$B\":false,\"$SC\":\"na\",\"$R\":5}"
expect 201 "another answers \"not applicable\" and leaves some blank"
SUB2=$(echo "$BODY" | js d.submission_id)
call admin GET "/submissions/$SUB2/detail"
# on time 0/1; N/A left out; rating 5 reversed is 1 of 5 -> 0.2/1; likert and essay blank: 0/2 each
truthy "d.scores.total===3.3 && d.scores.pending.length===0 && d.scores.band==='Bronze' && d.scores.passed===false" "N/A left out, blanks count 0: 3.3, Bronze, not passed"

echo "grading by hand"
call agent PUT "/submissions/$SUB/grading" "{\"questions\":{\"$E\":{\"points\":2}}}"
expect 403 "the agent can't grade"
call admin PUT "/submissions/$SUB/grading" "{\"questions\":{\"$E\":{\"points\":3}}}"
expect 422 "points above the question's weight"; error_is submissions.grade_points_too_high "  its code"
call admin PUT "/submissions/$SUB/grading" "{\"questions\":{\"$N\":{\"points\":1}}}"
expect 422 "points for a question that isn't graded"; error_is submissions.grade_unknown_question "  its code"
call admin PUT "/submissions/$SUB/grading" "{\"questions\":{\"$E\":{\"points\":2,\"comment\":\"Clear, but say which product. $S\"}}}"
expect 200 "the reviewer grades the essay"
truthy "d.scores.total===82.5 && d.scores.pending.length===0 && d.scores.band==='Silver' && d.scores.passed===true" "the essay counts now: 6.6 of 8 is 82.5, Silver, passed"
truthy "d.grading.questions['$E'].comment.endsWith('$S') && d.grading.questions['$E'].by" "the comment is kept, with who graded"
call admin PUT "/submissions/$SUB/grading" "{\"questions\":{\"$E\":{\"points\":2,\"comment\":\"Clear, but say which product. $S\"}},\"override\":{\"score\":90,\"reason\":\"Complaint upheld $S\"}}"
expect 200 "the reviewer overrides the total"
truthy "d.score===90 && d.scores.overridden && d.scores.computed===82.5 && d.scores.band==='Gold'" "the override is the score (Gold); the answers' score is kept beside it"
call admin PUT "/submissions/$SUB/grading" '{"override":{"score":50,"reason":"  "}}'
expect 422 "an override needs a reason"
call admin GET "/audit/records/form/$SURVEY"; expect 200 "the form's history"
call admin GET "/audit/events?actions=submission.score_overridden&limit=5"; expect 200 "overrides in the audit log"
truthy "d.items.some(e=>e.entity_id===$SUB && JSON.stringify(e).includes('Complaint upheld $S'))" "the override's reason is in the audit log"

echo "an unscored questionnaire"
form questionnaire '["customer"]' '{"enabled":false}' '[{"question":"Pick","type":"single_choice","options":["A","B"],"right_answer":"A","score_weight":1}]'
need 201 "create it"; PLAIN=$(echo "$BODY" | js d.id); FORMS+=("$PLAIN")
call admin POST "/forms/$PLAIN/regrade"; expect 409 "it can't be regraded"; error_is forms.regrade_not_scored "  its code"

echo "an exam, its answer key fixed and regraded"
call admin POST /forms "{\"name\":\"E2E scoring exam $S\",\"type\":\"exam\",\"submitter_type\":[\"employee\"],\"scoring\":{\"pass_mark\":50},\"fields\":[
  {\"question\":\"2 + 2?\",\"type\":\"single_choice\",\"options\":[\"3\",\"4\"],\"right_answer\":\"3\",\"score_weight\":1,\"order\":0},
  {\"question\":\"Capital of France?\",\"type\":\"single_choice\",\"options\":[\"Paris\",\"Rome\"],\"right_answer\":\"Paris\",\"score_weight\":1,\"order\":1}]}"
need 201 "create the exam (with a wrong answer key)"
EXAM=$(echo "$BODY" | js d.id); FORMS+=("$EXAM")
Q1=$(echo "$BODY" | js "d.fields.find(f=>f.order===0).id"); Q2=$(echo "$BODY" | js "d.fields.find(f=>f.order===1).id")
EXAM_FIELDS=$(echo "$BODY" | js "JSON.stringify(d.fields.map(f=>({id:f.id,question:f.question,type:f.type,options:f.options,right_answer:f.order===0?'4':f.right_answer,score_weight:f.score_weight,order:f.order})))")
call agent POST /submissions/start "{\"form_id\":$EXAM}"; need 201 "the agent starts"
ATTEMPT=$(echo "$BODY" | js d.id)
call agent POST "/submissions/$ATTEMPT/submit" "{\"answers\":{\"$Q1\":\"4\",\"$Q2\":\"Paris\"}}"
expect 200 "and answers 4 and Paris"
call admin GET "/submissions/$ATTEMPT/detail"
truthy "d.score===50 && d.scores.passed===true" "scored by the wrong key: 50"

call admin PATCH "/forms/$EXAM" "{\"fields\":$EXAM_FIELDS}"; expect 200 "fix the key in the draft"
call admin POST "/forms/$EXAM/regrade"; expect 202 "a regrade with the fix unpublished"
truthy "d.version===1 && d.versions_fixed.length===0" "uses the published version: nothing to fix yet"
call admin POST "/forms/$EXAM/publish"; expect 200 "publish the fix"
call agent POST "/forms/$EXAM/regrade"; expect 403 "the agent can't regrade"
call admin POST "/forms/$EXAM/regrade"; expect 202 "regrade every attempt"
truthy "d.version===2 && JSON.stringify(d.versions_fixed)==='[1]' && d.questions.length===1" "version 1 got version 2's answer key"
call admin GET "/submissions/$ATTEMPT/detail"
truthy "d.score===100 && d.scores.passed===true" "the attempt was regraded: 100"
call admin GET "/forms/$EXAM/versions/1"
truthy "d.fields.find(f=>f.id===$Q1).right_answer==='4'" "version 1 has the fixed key"
call admin GET "/audit/events?actions=form.regraded&limit=5"
truthy "d.items.some(e=>e.entity_id===$EXAM)" "the regrade is in the audit log"

echo "what the respondent sees"
call admin PUT "/submissions/$ATTEMPT/grading" "{\"questions\":{\"$Q1\":{\"comment\":\"Well done $S\"}},\"override\":{\"score\":95,\"reason\":\"Late start $S\"}}"
expect 200 "the reviewer comments and overrides"
call agent GET "/submissions/$ATTEMPT/detail"; expect 200 "the agent reads their attempt"
truthy "d.score===null && d.grading===null && d.scores===null" "nothing before results are revealed"
call admin POST "/submissions/$ATTEMPT/reveal"; expect 200 "reveal it"
call agent GET "/submissions/$ATTEMPT/detail"
truthy "d.score===95 && d.grading.questions['$Q1'].comment==='Well done $S'" "after: the score and the comment"
truthy "!JSON.stringify(d).includes('Late start') && !d.grading.override && !d.grading.questions['$Q1'].by && !d.can_grade" "never the override's reason, who graded, or the grading form"

if [ "$OTHER_OK" = 200 ]; then
  echo "another organisation"
  call other GET "/submissions/$SUB/detail"; expect 404 "can't read a response"
  call other PUT "/submissions/$SUB/grading" '{"questions":{}}'; expect 404 "can't grade it"
  call other POST "/forms/$EXAM/regrade"; expect 404 "can't regrade a form"
  call admin GET "/submissions/$SUB/detail"
  truthy "d.score===90 && d.grading.override.score===90" "and nothing it tried changed the response"
fi

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
