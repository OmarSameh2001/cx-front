#!/usr/bin/env bash
# E2.10 end to end with plain curl, against the real database.
#
# T2.10.10: pickers offer countries, cities, branches and answer lists, take
# only what they offer, name their answers, and a branch answer is the branch
# the response is about. T2.10.13: a response's review moves on, is
# filtered, audited, and kept to the form's reviewers.
#
# T2.10.9: rankings are checked, graded against their key order, read by
# rules, summarised (average place, firsts) and exported first to last.
#
# T2.10.1-T2.10.8 (the Google Forms options): bad settings are refused on
# save; response validation, "Other", checkbox limits, one response per
# column, dates without a year or with a time, durations, 2-point scales and
# several files are checked on submit; the summary counts "Other" answers as
# one value; the export reads several files; grid answer keys and accepted
# short answers are graded; respondents never get the keys; another
# organisation sees nothing.
#
#   cx-api must be running (python scripts.py dev) on $API (default :8000),
#   on the seeded database. Writes: its forms (archived at the end, KEEP=1
#   keeps them), their public submissions, two small uploaded files, and a
#   second organisation from the isolation fixture (removed at the end).
#   Usage: bash e2e/e210-curl.sh
set -u
API="${API:-http://localhost:8000}"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
# its own client address, so the public submit limits of other runs don't apply
IP="10.210.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
fails=0; checks=0
FORMS=()

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() {
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# call JAR METHOD PATH [JSON]: the body goes through a file, so Arabic arrives as written
call() {
  local jar="$1" method="$2" path="$3"
  local args=(-s -X "$method" -w $'\n%{http_code}' -H "X-Forwarded-For: $IP")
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
  else fails=$((fails+1)); printf '  FAIL  %s :: %s\n' "$2" "$(echo "$BODY" | head -c 400)"; fi
}
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }
cleanup() {
  if [ "${KEEP:-}" != 1 ]; then
    for f in "${FORMS[@]}"; do
      call admin POST "/forms/$f/deactivate"; call admin DELETE "/forms/$f/public-token"
      call admin PATCH "/forms/$f" '{"is_archived":true}'
    done
    (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag e210 >/dev/null 2>&1)
    # the answer list goes; the branch has a response about it, so it is switched off
    [ -n "${LIST:-}" ] && call admin DELETE "/lookup-lists/$LIST"
    [ -n "${BRANCH:-}" ] && call admin PATCH "/units/$BRANCH" '{"is_active":false}'
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "sign in"
login admin admin@acme.com; need 200 "login admin"
ORG=$(echo "$BODY" | js d.user.organisation_id)
# another organisation, with a user of its own (scripts.py e2e:isolation)
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag e210 | tail -1)"
login other "$(echo "$FIX" | js d.B.email)"; need 200 "the other organisation signs in"
OTHER_OK=$CODE

S=$(date +%s)
form() { # form NAME FIELDS_JSON [EXTRA_JSON]
  call admin POST /forms "{\"name\":\"E2E E2.10 $1 $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"]${3:+,$3},\"fields\":$2}"
}

echo "T2.10.1-8: bad settings are refused on save"
form bad '[{"question":"Code","type":"text","config":{"validation":{"kind":"regex","op":"matches","value":"(a)\\1"}}}]'
expect 422 "a pattern RE2 can't run (backreference)"
form bad '[{"question":"N","type":"text","config":{"validation":{"kind":"number","op":"between","value":1}}}]'
expect 422 "between without its upper end"
form bad '[{"question":"D","type":"dropdown","options":["A","B"],"config":{"allow_other":true}}]'
expect 422 "\"Other\" on a dropdown"
form bad '[{"question":"G","type":"choice_grid","config":{"rows":["a","b","c"],"columns":["x","y"],"one_per_column":true}}]'
expect 422 "one per column with more rows than columns"
form bad '[{"question":"F","type":"file","config":{"max_files":3}}]'
expect 422 "3 files (only 1, 5 or 10)"
form bad '[{"question":"R","type":"rating","config":{"icon":"smiley"}}]'
expect 422 "an unknown rating icon"
form bad '[{"question":"M","type":"multi_choice","options":["A","B"],"config":{"min_selected":3}}]'
expect 422 "pick at least 3 of 2 options"
form bad '[{"question":"G","type":"choice_grid","config":{"rows":["Mon"],"columns":["x","y"]},"right_answer":"{\"Sun\":\"x\"}"}]'
expect 422 "a grid key naming a row it doesn't have"

echo "T2.10.1-8: a form with every new option"
FIELDS='[
 {"question":"Receipt code","type":"text","order":0,"config":{"validation":{"kind":"regex","op":"matches","value":"[A-Z]{3}-[0-9]{2}","message":"Use the code printed on your receipt"}}},
 {"question":"How many people?","type":"text","order":1,"config":{"validation":{"kind":"number","op":"between","value":1,"value2":10}}},
 {"question":"Tell us more","type":"long_text","order":2,"config":{"validation":{"kind":"length","op":"min","value":10}}},
 {"question":"How did you hear of us?","type":"single_choice","options":["Branch","Online"],"order":3,"config":{"allow_other":true,"shuffle_options":true}},
 {"question":"What did you buy?","type":"multi_choice","options":["A","B","C","D"],"order":4,"config":{"allow_other":true,"min_selected":2,"max_selected":3}},
 {"question":"Shifts","type":"choice_grid","order":5,"config":{"rows":["Mon","Tue"],"columns":["Early","Late","Off"],"one_per_column":true,"shuffle_rows":true}},
 {"question":"Birthday","type":"date","order":6,"config":{"include_year":false}},
 {"question":"Visited at","type":"date","order":7,"config":{"include_time":true}},
 {"question":"How long did you wait?","type":"time","order":8,"config":{"mode":"duration"}},
 {"question":"Happy?","type":"scale","options":["No","Yes"],"order":9,"config":{"max":2}},
 {"question":"Love it?","type":"rating","order":10,"config":{"icon":"heart"}},
 {"question":"Photos","type":"file","order":11,"config":{"max_files":5}}
]'
form options "$FIELDS"; need 201 "create the options form"
FORM=$(echo "$BODY" | js d.id); TOKEN=$(echo "$BODY" | js d.public_token); FORMS+=("$FORM")
ID=($(echo "$BODY" | js "d.fields.sort((a,b)=>a.order-b.order).map(f=>f.id).join(' ')"))
echo "  form $FORM"
truthy "d.fields.find(f=>f.type==='rating').config.icon==='heart'" "the rating icon is saved"
truthy "d.fields.find(f=>f.type==='file').config.max_files===5" "files: up to 5"
truthy "d.fields.find(f=>f.type==='scale').config.max===2" "a 2-point scale"

call - GET "/public/forms/$TOKEN"; expect 200 "the public link"
truthy "d.fields.find(f=>f.type==='single_choice').config.allow_other===true" "respondents get \"Other\""
truthy "d.attempt" "a per-question shuffle gives the attempt its order"
truthy "(f=>[...f.options].sort().join()==='Branch,Online')(d.fields.find(f=>f.type==='single_choice'))" "the shuffled options are the question's own"
truthy "(f=>[...f.config.rows].sort().join()==='Mon,Tue')(d.fields.find(f=>f.type==='choice_grid'))" "the shuffled rows are the grid's own"
ATTEMPT=$(echo "$BODY" | js d.attempt)

submit() { # submit EMAIL ANSWERS_JSON
  call - POST "/public/forms/$TOKEN/submit" \
    "{\"customer\":{\"email\":\"$1\",\"first_name\":\"Opt\",\"last_name\":\"Test\"},\"attempt\":\"$ATTEMPT\",\"answers\":$2}"
}
echo "T2.10.1-8: answers that break a rule are refused"
submit "o1-1-$S@example.com" "{\"${ID[0]}\":\"abc\"}"; expect 422 "a code in the wrong format"
truthy "d.error==='submissions.answer_custom' && d.detail.includes('printed on your receipt')" "the question's own error message"
submit "o1-2-$S@example.com" "{\"${ID[1]}\":\"11\"}"; expect 422 "11 people (1 to 10)"
submit "o1-3-$S@example.com" "{\"${ID[2]}\":\"short\"}"; expect 422 "a long answer under 10 characters"
submit "o1-4-$S@example.com" "{\"${ID[4]}\":[\"A\"]}"; expect 422 "one pick (at least 2)"
submit "o1-5-$S@example.com" "{\"${ID[4]}\":[\"A\",\"B\",\"C\",\"D\"]}"; expect 422 "four picks (at most 3)"
submit "o1-6-$S@example.com" "{\"${ID[4]}\":[\"A\",\"mine\",\"also mine\"]}"; expect 422 "two \"Other\" texts"
submit "o1-7-$S@example.com" "{\"${ID[5]}\":{\"Mon\":\"Early\",\"Tue\":\"Early\"}}"; expect 422 "two rows on one column"
submit "o1-8-$S@example.com" "{\"${ID[6]}\":\"2026-12-03\"}"; expect 422 "a date with a year where none is asked"
submit "o1-9-$S@example.com" "{\"${ID[6]}\":\"--02-30\"}"; expect 422 "30 February"
submit "o1-10-$S@example.com" "{\"${ID[7]}\":\"2026-12-03\"}"; expect 422 "a date without the time asked for"
submit "o1-11-$S@example.com" "{\"${ID[8]}\":\"01:30\"}"; expect 422 "a duration without seconds"
submit "o1-12-$S@example.com" "{\"${ID[9]}\":3}"; expect 422 "3 on a 2-point scale"

echo "T2.10.1-8: good answers"
submit "o2-$S@example.com" "{\"${ID[0]}\":\"ABC-12\",\"${ID[1]}\":\"٤\",\"${ID[2]}\":\"Lovely staff and quick service\",\"${ID[3]}\":\"A friend told me\",\"${ID[4]}\":[\"A\",\"a gift card\"],\"${ID[5]}\":{\"Mon\":\"Early\",\"Tue\":\"Late\"},\"${ID[6]}\":\"--02-29\",\"${ID[7]}\":\"2026-12-03T09:30\",\"${ID[8]}\":\"00:12:30\",\"${ID[9]}\":2,\"${ID[10]}\":4}"
expect 201 "every option answered (Arabic digits in the number)"
submit "o3-$S@example.com" "{\"${ID[3]}\":\"A friend told me\",\"${ID[4]}\":[\"B\",\"C\"]}"; expect 201 "the same \"Other\" text again"
submit "o4-$S@example.com" "{\"${ID[3]}\":\"Branch\"}"; expect 201 "an option"

echo "T2.10.6: several files on one question"
printf '%%PDF-1.4\n%%E2E one\n%%%%EOF\n' > "$TMP/one.pdf"; printf '%%PDF-1.4\n%%E2E two\n%%%%EOF\n' > "$TMP/two.pdf"
upload() { # upload FILE NAME -> FILE_ID TOKEN
  call - POST "/public/forms/$TOKEN/uploads" "{\"field_id\":${ID[11]},\"name\":\"$2\",\"content_type\":\"application/pdf\",\"size\":$(wc -c < "$1")}"
  need 201 "start upload $2"
  local up="$BODY" url ctype fid ftok
  url="$(echo "$up" | js d.upload.url)"; ctype="$(echo "$up" | js "d.upload.headers['Content-Type']")"
  fid=$(echo "$up" | js d.file.id); ftok=$(echo "$up" | js d.file_token)
  curl -s -o /dev/null -X PUT -H "Content-Type: $ctype" --data-binary "@$1" "$url"
  call - POST "/public/forms/$TOKEN/uploads/$fid/complete" "{\"file_token\":\"$ftok\"}"; need 200 "complete upload $2"
  echo "$fid $ftok"
}
read -r F1 T1 < <(upload "$TMP/one.pdf" one.pdf | tail -1)
read -r F2 T2 < <(upload "$TMP/two.pdf" two.pdf | tail -1)
submit "o5-$S@example.com" "{\"${ID[11]}\":[{\"file_id\":$F1,\"token\":\"$T1\"},{\"file_id\":$F2,\"token\":\"$T2\"}]}"
expect 201 "two files on one answer"
FSUB=$(echo "$BODY" | js d.submission_id)
call admin GET "/submissions/$FSUB/detail"; expect 200 "the response"
truthy "(a=>Array.isArray(a)&&a.length===2&&a.map(f=>f.name).sort().join()==='one.pdf,two.pdf')(d.answers['${ID[11]}'])" "both files are kept, by name"
call admin GET "/files?attached_type=submission&attached_id=$FSUB"; truthy "d.items.length===2" "both files are attached to the response"

echo "T2.10.2: the summary and export"
call admin POST /results/summary "{\"form_id\":$FORM}"; expect 200 "summary"
truthy "(q=>q.distribution.find(v=>v.value==='__other__').count===2&&q.distribution.find(v=>v.value==='Branch').count===1&&q.samples[0]==='A friend told me')(d.questions.find(q=>q.type==='single_choice'))" "single choice: \"Other\" is one value, its text listed"
truthy "(q=>q.distribution.find(v=>v.value==='__other__').count===1&&q.samples.includes('a gift card'))(d.questions.find(q=>q.type==='multi_choice'))" "checkboxes: the \"Other\" text counted once"
curl -s -b "$TMP/admin" -H "X-Forwarded-For: $IP" -H 'Content-Type: application/json' -o "$TMP/export.csv" \
  -d "{\"form_id\":$FORM,\"format\":\"csv\"}" "$API/results/export"
checks=$((checks+1))
if grep -q "one.pdf; two.pdf" "$TMP/export.csv" && grep -q "00:12:30" "$TMP/export.csv" && grep -q "a gift card" "$TMP/export.csv"; then
  echo "  ok    the export has both file names, the duration and the \"Other\" text"
else fails=$((fails+1)); echo "  FAIL  export :: $(head -c 400 "$TMP/export.csv")"; fi

echo "T2.10.5: grid keys and accepted answers grade a scored form"
QUIZ='[
 {"question":"Shifts","type":"choice_grid","order":0,"score_weight":1,"config":{"rows":["Mon","Tue"],"columns":["Early","Late"]},"right_answer":"{\"Mon\":\"Early\",\"Tue\":\"Late\"}"},
 {"question":"Capital of Saudi Arabia?","type":"text","order":1,"score_weight":1,"scoring":{"accepted":["Riyadh","الرياض"]}}
]'
form quiz "$QUIZ" '"scoring":{"enabled":true}'; need 201 "create the scored form"
QFORM=$(echo "$BODY" | js d.id); QTOKEN=$(echo "$BODY" | js d.public_token); FORMS+=("$QFORM")
QID=($(echo "$BODY" | js "d.fields.sort((a,b)=>a.order-b.order).map(f=>f.id).join(' ')"))
truthy "JSON.parse(d.fields.find(f=>f.type==='choice_grid').right_answer).Tue==='Late'" "the grid key is stored"
truthy "d.fields.find(f=>f.type==='text').scoring.accepted.length===2" "the accepted answers are stored"
call - GET "/public/forms/$QTOKEN"; expect 200 "the public link"
truthy "!JSON.stringify(d).includes('Riyadh') && !JSON.stringify(d).includes('right_answer')" "respondents get no key"
call - POST "/public/forms/$QTOKEN/submit" "{\"customer\":{\"email\":\"q1-$S@example.com\",\"first_name\":\"Q\",\"last_name\":\"One\"},\"answers\":{\"${QID[0]}\":{\"Mon\":\"Early\",\"Tue\":\"Early\"},\"${QID[1]}\":\"الریاض\"}}"
expect 201 "half the grid right, the capital in Persian letters"
QSUB=$(echo "$BODY" | js d.submission_id)
call admin GET "/submissions/$QSUB"; expect 200 "the graded response"
truthy "d.score===75" "score 75: one of two rows, and the accepted answer"

echo "T2.10.9: ranking"
form rankbad '[{"question":"Rank","type":"ranking","options":["A","B"],"config":{"top_n":3}}]'; expect 422 "top 3 of 2 options"
form rankbad '[{"question":"Rank","type":"ranking","options":["A","B","C"],"right_answer":"[\"A\",\"B\"]"}]'; expect 422 "a key that leaves an option out"
RANK='[
 {"question":"What matters most?","type":"ranking","options":["Price","Speed","Staff","Cleanliness"],"order":0,"score_weight":1,"key":"rank1","right_answer":"[\"Staff\",\"Speed\",\"Price\",\"Cleanliness\"]"},
 {"question":"Your top two branches","type":"ranking","options":["North","South","East"],"order":1,"config":{"top_n":2}},
 {"question":"Why staff first?","type":"text","order":2,"visible_if":{"==":[{"var":"q.rank1.0"},"Staff"]}}
]'
form ranking "$RANK" '"scoring":{"enabled":true}'; need 201 "create the ranking form"
RFORM=$(echo "$BODY" | js d.id); RTOKEN=$(echo "$BODY" | js d.public_token); FORMS+=("$RFORM")
RID=($(echo "$BODY" | js "d.fields.sort((a,b)=>a.order-b.order).map(f=>f.id).join(' ')"))
call - GET "/public/forms/$RTOKEN"; expect 200 "the public link"
truthy "!JSON.stringify(d).includes('right_answer') && d.fields.find(f=>f.type==='ranking').options.length===4" "respondents get the options, not the order"
rsubmit() { call - POST "/public/forms/$RTOKEN/submit" "{\"customer\":{\"email\":\"$1\",\"first_name\":\"Rank\",\"last_name\":\"Test\"},\"answers\":$2}"; }
rsubmit "r1-$S@example.com" "{\"${RID[0]}\":[\"Staff\",\"Price\"]}"; expect 422 "half a ranking"
rsubmit "r2-$S@example.com" "{\"${RID[0]}\":[\"Staff\",\"Staff\",\"Price\",\"Speed\"]}"; expect 422 "an option twice"
rsubmit "r3-$S@example.com" "{\"${RID[1]}\":[\"North\",\"South\",\"East\"]}"; expect 422 "three in a top two"
rsubmit "r4-$S@example.com" "{\"${RID[0]}\":[\"Staff\",\"Speed\",\"Price\",\"Cleanliness\"],\"${RID[1]}\":[\"South\",\"North\"],\"${RID[2]}\":\"They know us\"}"
expect 201 "the right order, and the question it shows"
R4=$(echo "$BODY" | js d.submission_id)
rsubmit "r5-$S@example.com" "{\"${RID[0]}\":[\"Speed\",\"Staff\",\"Price\",\"Cleanliness\"],\"${RID[1]}\":[\"South\",\"East\"],\"${RID[2]}\":\"never shown\"}"
expect 201 "two neighbours swapped (staff not first)"
R5=$(echo "$BODY" | js d.submission_id)
call admin GET "/submissions/$R4"; truthy "d.score===100" "the right order: 100"
call admin GET "/submissions/$R5"; truthy "d.score===75" "two neighbours swapped: 75"
call admin GET "/submissions/$R5/detail"; truthy "!('${RID[2]}' in d.answers)" "the question a rule hid isn't kept"
call admin POST /results/summary "{\"form_id\":$RFORM}"; expect 200 "summary"
truthy "(q=>{const r=Object.fromEntries(q.ranking.map(x=>[x.option,x]));return r.Staff.average===1.5&&r.Staff.first===1&&r.Cleanliness.average===4})(d.questions.find(q=>q.key==='rank1'))" "each option's average place and firsts"
truthy "(q=>{const r=Object.fromEntries(q.ranking.map(x=>[x.option,x]));return r.South.first===2&&r.East.ranked===1&&r.North.ranked===1})(d.questions.find(q=>q.question==='Your top two branches'))" "a top two counts only what was ranked"
curl -s -b "$TMP/admin" -H "X-Forwarded-For: $IP" -H 'Content-Type: application/json' -o "$TMP/rank.csv"   -d "{\"form_id\":$RFORM,\"format\":\"csv\"}" "$API/results/export"
checks=$((checks+1))
if grep -q "Staff > Speed > Price > Cleanliness" "$TMP/rank.csv"; then echo "  ok    the export writes a ranking first to last"
else fails=$((fails+1)); echo "  FAIL  ranking export :: $(head -c 300 "$TMP/rank.csv")"; fi

echo "T2.10.10: pickers and answer lists"
call admin POST /lookup-lists "{\"name\":\"E2E products $S\",\"items\":[{\"code\":\"card\",\"en\":\"Credit card\",\"ar\":\"بطاقة ائتمان\"},{\"code\":\"loan\",\"en\":\"Personal loan\"}]}"
expect 201 "an answer list"
LIST=$(echo "$BODY" | js d.id)
call admin POST /units "{\"name\":\"E2E branch $S\",\"organisation_id\":$ORG,\"type\":\"branch\"}"; need 201 "a branch"
BRANCH=$(echo "$BODY" | js d.id)
PICK="[
 {\"question\":\"Your country\",\"type\":\"lookup\",\"order\":0,\"key\":\"country\",\"config\":{\"source\":\"country\"}},
 {\"question\":\"Your city\",\"type\":\"lookup\",\"order\":1,\"config\":{\"source\":\"city\",\"country_key\":\"country\"}},
 {\"question\":\"Which branch?\",\"type\":\"lookup\",\"order\":2,\"config\":{\"source\":\"branch\",\"sets_subject\":true}},
 {\"question\":\"Which product?\",\"type\":\"lookup\",\"order\":3,\"config\":{\"source\":\"list\",\"list_id\":$LIST}}
]"
form pickers "$PICK"; need 201 "create the pickers form"
PFORM=$(echo "$BODY" | js d.id); PTOKEN=$(echo "$BODY" | js d.public_token); FORMS+=("$PFORM")
PID=($(echo "$BODY" | js "d.fields.sort((a,b)=>a.order-b.order).map(f=>f.id).join(' ')"))
call - GET "/public/forms/$PTOKEN/lookup-options/${PID[0]}?search=egy"; expect 200 "countries matching egy"
truthy "d.some(o=>o.code==='EG'&&o.label==='Egypt')" "Egypt, in English"
out="$(curl -s -H "X-Forwarded-For: $IP" -H 'Accept-Language: ar' "$API/public/forms/$PTOKEN/lookup-options/${PID[0]}?search=EG")"; BODY="$out"
truthy "d.some(o=>o.code==='EG'&&o.label==='مصر')" "and in Arabic"
call - GET "/public/forms/$PTOKEN/lookup-options/${PID[1]}?country=SA&search=riy"; truthy "d.length===1&&d[0].code==='SA-riyadh'" "Saudi cities, after Saudi Arabia was picked"
call - GET "/public/forms/$PTOKEN/lookup-options/${PID[2]}"; truthy "d.some(o=>o.code==='$BRANCH')" "the organisation's branches (names allowed on public forms)"
call - GET "/public/forms/$PTOKEN/lookup-options/${PID[3]}"; truthy "d.map(o=>o.code).join()==='card,loan'" "the answer list"
psubmit() { call - POST "/public/forms/$PTOKEN/submit" "{\"customer\":{\"email\":\"$1\",\"first_name\":\"Pick\",\"last_name\":\"Er\"},\"answers\":$2}"; }
psubmit "p1-$S@example.com" "{\"${PID[0]}\":\"XX\"}"; expect 422 "a country that isn't one"
psubmit "p2-$S@example.com" "{\"${PID[3]}\":\"mortgage\"}"; expect 422 "an item the list doesn't have"
psubmit "p3-$S@example.com" "{\"${PID[2]}\":\"999999999\"}"; expect 422 "a branch that isn't the organisation's"
psubmit "p4-$S@example.com" "{\"${PID[0]}\":\"SA\",\"${PID[1]}\":\"SA-riyadh\",\"${PID[2]}\":\"$BRANCH\",\"${PID[3]}\":\"card\"}"
expect 201 "every picker answered"; PSUB=$(echo "$BODY" | js d.submission_id)
call admin GET "/submissions/$PSUB"; truthy "d.subject_unit_id===$BRANCH" "the branch picked is the branch the response is about"
call admin GET "/submissions/$PSUB/detail"; truthy "d.lookup_labels['${PID[1]}']==='Riyadh'&&d.lookup_labels['${PID[3]}']==='Credit card'" "the response shows names, not codes"
call admin POST /results/summary "{\"form_id\":$PFORM}"; truthy "(q=>q.labels.SA==='Saudi Arabia')(d.questions.find(q=>q.question==='Your country'))" "the summary names the codes"

echo "T2.10.13: review status"
login agent agent@acme.com; AGENT_ID=$(echo "$BODY" | js d.user.id)
# the reviewer must be someone who could open it: not an agent (can't review), nor a manager
# (submissions:read) whose units don't include the branch it is about
login manager manager@acme.com; MANAGER_ID=$(echo "$BODY" | js d.user.id)
login admin admin@acme.com; ADMIN_ID=$(echo "$BODY" | js d.user.id)
call admin PUT "/submissions/$PSUB/review" '{"status":"approved"}'; expect 409 "nothing reviewed yet can't be approved"
call admin PUT "/submissions/$PSUB/review" "{\"status\":\"in_review\",\"assignee_id\":$AGENT_ID}"; expect 422 "an agent can't be given the review (they can't review)"
call manager GET "/submissions/$PSUB/detail"; expect 404 "the manager can't open another unit's response"
call admin PUT "/submissions/$PSUB/review" "{\"status\":\"in_review\",\"assignee_id\":$MANAGER_ID}"; expect 422 "so they can't be given its review"
call admin PUT "/submissions/$PSUB/review" "{\"status\":\"in_review\",\"assignee_id\":$ADMIN_ID,\"due_at\":\"2030-01-01T09:00:00Z\"}"; expect 200 "in review, with someone to review it"
truthy "d.review.status==='in_review'&&d.review.assignee_id===$ADMIN_ID&&d.review.overdue===false" "the review says so"
call admin PUT "/submissions/$PSUB/review" '{"status":"rejected"}'; expect 422 "rejecting needs a reason"
call admin PUT "/submissions/$PSUB/review" '{"status":"rejected","reason":"Wrong branch"}'; expect 200 "rejected with a reason"
call admin GET "/submissions?form_id=$PFORM&review_in=rejected"; truthy "d.items.some(s=>s.id===$PSUB)" "the list filters by review"
call admin GET "/submissions?form_id=$PFORM&review_in=approved"; truthy "!d.items.some(s=>s.id===$PSUB)" "and leaves out the rest"
call agent PUT "/submissions/$PSUB/review" '{"status":"in_review"}'; expect 403 "an agent who doesn't review the form"
call admin GET "/audit/records/submission/$PSUB"; truthy "d.items.filter(i=>i.action==='submission.review_changed').length>=2" "the response's history has the review"

if [ "$OTHER_OK" = 200 ]; then
  echo "another organisation"
  call other GET "/forms/$FORM"; expect 404 "can't open the form"
  call other GET "/submissions/$FSUB/detail"; expect 404 "can't read the response"
  call other POST /results/summary "{\"form_id\":$FORM}"; expect 404 "can't read the summary"
  call other GET "/submissions/$R4"; expect 404 "can't read a ranking response"
  call other GET "/lookup-lists/$LIST"; expect 404 "can't open the answer list"
  call other PUT "/submissions/$PSUB/review" '{"status":"approved"}'; expect 404 "can't review the response"
  call other GET "/audit/records/submission/$PSUB"; expect 404 "can't read the response's history"
  call other GET "/forms/$PFORM/lookup-options/${PID[2]}"; expect 404 "can't list the branches"
fi

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
