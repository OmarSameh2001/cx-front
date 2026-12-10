#!/usr/bin/env bash
# E2.1 end to end with plain curl, against the real database: every new
# question type is saved with its config (defaults filled in on read), bad
# configs and bad answers are refused, display blocks take no answer, the
# public link serves the theme and picture links, POST /results/summary
# summarises each type (NPS groups, grid counts, distributions), and another
# organisation sees none of it.
#
#   cx-api must be running (python scripts.py dev) on $API (default :8000),
#   on the seeded database. Writes: one form (archived at the end, KEEP=1
#   keeps it) and its public submissions.
#   Usage: bash e2e/question-types-curl.sh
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
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }

echo "sign in"
login admin admin@acme.com; need 200 "login admin"
login agent agent@acme.com; need 200 "login agent"
login other isolation-b@example.com; OTHER_OK=$CODE
[ "$OTHER_OK" = 200 ] || echo "  (isolation-b@example.com can't sign in: run the isolation fixture to check another organisation)"

echo "bad configs are refused"
form() { # form FIELDS_JSON [SETTINGS_JSON]
  call admin POST /forms "{\"name\":\"E2E types $(date +%s)\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"settings\":${2:-{\}},\"fields\":$1}"
}
form '[{"question":"Grid","type":"choice_grid"}]'; expect 422 "a grid without rows and columns"
form '[{"question":"Scale","type":"scale","config":{"max":11}}]'; expect 422 "a scale up to 11"
form '[{"question":"Video","type":"video","config":{"url":"https://evil.example/v"}}]'; expect 422 "a video that isn't YouTube or Vimeo"
form '[{"question":"Slider","type":"slider","config":{"min":0,"max":10,"step":3}}]'; expect 422 "a slider that doesn't land on its max"
form '[{"question":"Q","type":"text"}]' '{"theme":{"primary_color":"red"}}'; expect 422 "a theme colour that isn't #rrggbb"
form '[{"question":"Pic","type":"image","config":{"image":{"file_id":999999999}}}]'; expect 422 "a picture that isn't the organisation's"

echo "a form with every new type"
FIELDS='[
 {"question":"Intro","type":"heading","help_text":"About your visit","order":0},
 {"question":"Rate the staff","type":"scale","options":["Poor","Great"],"config":{"min":0,"max":10,"allow_na":true},"order":1},
 {"question":"Recommend us?","type":"nps","order":2},
 {"question":"Stars","type":"rating","config":{"levels":4},"order":3},
 {"question":"Which branch?","type":"dropdown","options":["North","South"],"order":4},
 {"question":"Visits","type":"number","config":{"min":0,"max":50,"integer_only":true,"unit":"times"},"order":5},
 {"question":"Spent","type":"currency","config":{"currency":"SAR"},"order":6},
 {"question":"Wait","type":"slider","config":{"min":0,"max":60,"step":5},"order":7},
 {"question":"Arrived at","type":"time","order":8},
 {"question":"Tell us more","type":"long_text","config":{"max_length":200},"order":9},
 {"question":"Agree?","type":"likert","config":{"rows":["Clean","Quick"]},"order":10},
 {"question":"Grid","type":"choice_grid","config":{"rows":["Food","Price"],"columns":["Bad","OK","Good"]},"is_required":true,"order":11},
 {"question":"Ticks","type":"checkbox_grid","config":{"rows":["Day"],"columns":["Mon","Tue"]},"order":12},
 {"question":"Video","type":"video","config":{"url":"https://youtu.be/dQw4w9WgXcQ"},"order":13}
]'
form "$FIELDS" '{"theme":{"primary_color":"#0F766E","background_color":"#F5F5F4"}}'
need 201 "create form"
FORM=$(echo "$BODY" | js d.id); TOKEN=$(echo "$BODY" | js d.public_token)
ID=($(echo "$BODY" | js "d.fields.sort((a,b)=>a.order-b.order).map(f=>f.id).join(' ')"))
echo "  form $FORM"
cleanup() {
  if [ "${KEEP:-}" != 1 ]; then
    call admin POST "/forms/$FORM/deactivate"; call admin DELETE "/forms/$FORM/public-token"
    call admin PATCH "/forms/$FORM" '{"is_archived":true}'
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT
truthy "d.fields.find(f=>f.type==='likert').config.columns.length===5" "likert gets the default agreement columns"
# E2.10 added the icon (stars by default) to every rating's settings
truthy "JSON.stringify(d.fields.find(f=>f.type==='rating').config)==='{\"levels\":4,\"icon\":\"star\"}'" "rating keeps its levels"
truthy "d.fields.find(f=>f.type==='heading').is_required===false" "a heading is never required"
truthy "d.settings.theme.primary_color==='#0F766E'" "the theme is saved"

echo "the public link"
call - GET "/public/forms/$TOKEN"; expect 200 "public form"
truthy "d.theme.background_color==='#F5F5F4' && typeof d.media==='object'" "theme and picture links are served"
truthy "d.fields.find(f=>f.type==='scale').config.allow_na===true" "respondents get the scale range"
truthy "!JSON.stringify(d).includes('right_answer')" "no answer keys"

submit() { # submit EMAIL ANSWERS_JSON
  call - POST "/public/forms/$TOKEN/submit" \
    "{\"customer\":{\"email\":\"$1\",\"first_name\":\"Type\",\"last_name\":\"Test\"},\"answers\":$2}"
}
S=$(date +%s)
GRID="\"${ID[11]}\":{\"Food\":\"Good\",\"Price\":\"OK\"}"
echo "bad answers are refused (the rest are in pytest: public submits are limited to 10 a minute)"
submit "t1-$S@example.com" "{$GRID,\"${ID[2]}\":11}"; expect 422 "NPS 11"
submit "t1-$S@example.com" "{$GRID,\"${ID[5]}\":2.5}"; expect 422 "a whole number with decimals"
submit "t1-$S@example.com" "{$GRID,\"${ID[7]}\":7}"; expect 422 "a slider value off its steps"
submit "t1-$S@example.com" "{\"${ID[11]}\":{\"Food\":\"Good\"}}"; expect 422 "a required grid with a row missing"
submit "t1-$S@example.com" "{\"${ID[11]}\":{\"Food\":\"Good\",\"Price\":\"OK\",\"Tax\":\"OK\"}}"; expect 422 "a grid row that doesn't exist"

echo "good answers"
submit "t2-$S@example.com" "{\"${ID[0]}\":\"ignored\",\"${ID[1]}\":9,\"${ID[2]}\":10,\"${ID[3]}\":4,\"${ID[4]}\":\"North\",\"${ID[5]}\":3,\"${ID[6]}\":120.5,\"${ID[7]}\":15,\"${ID[8]}\":\"09:30\",\"${ID[9]}\":\"Fine\",\"${ID[10]}\":{\"Clean\":\"Agree\"},$GRID,\"${ID[12]}\":{\"Day\":[\"Mon\",\"Tue\"]}}"
expect 201 "every type answered (and the heading's answer dropped)"
submit "t3-$S@example.com" "{\"${ID[1]}\":\"na\",\"${ID[2]}\":3,\"${ID[11]}\":{\"Food\":\"Bad\",\"Price\":\"OK\"}}"
expect 201 "not applicable, and a detractor"
submit "t4-$S@example.com" "{\"${ID[2]}\":8,\"${ID[11]}\":{\"Food\":\"Good\",\"Price\":\"Good\"}}"
expect 201 "a passive"

echo "the summary"
call admin POST /results/summary "{\"form_id\":$FORM}"; expect 200 "summary"
truthy "!d.questions.some(q=>['heading','video'].includes(q.type))" "display blocks aren't summarised"
truthy "(q=>q.nps.promoters===1&&q.nps.passives===1&&q.nps.detractors===1&&q.nps.score===0&&q.answered===3)(d.questions.find(q=>q.type==='nps'))" "NPS: one of each group, score 0"
truthy "(q=>q.distribution.find(v=>v.value==='na').count===1&&q.distribution.find(v=>v.value==='9').count===1&&q.avg===9)(d.questions.find(q=>q.type==='scale'))" "scale: N/A counted, not averaged"
truthy "(q=>JSON.stringify(q.grid)===JSON.stringify([{row:'Food',counts:{Bad:1,OK:0,Good:2}},{row:'Price',counts:{Bad:0,OK:2,Good:1}}]))(d.questions.find(q=>q.type==='choice_grid'))" "choice grid: counts per row and column"
truthy "(q=>q.grid[0].counts.Mon===1&&q.grid[0].counts.Tue===1)(d.questions.find(q=>q.type==='checkbox_grid'))" "checkbox grid: each ticked column counted"
truthy "(q=>q.distribution.map(v=>v.value+':'+v.count).join()==='North:1,South:0')(d.questions.find(q=>q.type==='dropdown'))" "dropdown: every option, picked or not"
truthy "d.questions.find(q=>q.type==='currency').avg===120.5" "currency: the amount"

echo "refused"
call agent POST /results/summary "{\"form_id\":$FORM}"; expect 403 "an agent who doesn't review submissions"
call - POST /results/summary "{\"form_id\":$FORM}"; expect 401 "not signed in"
call agent POST /files/uploads '{"purpose":"form_media","name":"x.png","content_type":"image/png","size":100}'
expect 403 "an agent can't upload form pictures"
if [ "$OTHER_OK" = 200 ]; then
  call other POST /results/summary "{\"form_id\":$FORM}"; expect 404 "another organisation: not found"
  call other GET "/forms/$FORM"; expect 404 "another organisation can't open the form"
fi

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
