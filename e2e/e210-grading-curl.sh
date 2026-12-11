#!/usr/bin/env bash
# E2.10 T2.10.25, AI grading assist, end to end with plain curl against the
# real database: an employee takes an exam with an essay and uploads (a
# picture and a PDF, really stored); the form's admin asks for suggested
# marks; the AI provider is a stand-in (e2e/mock-ai.mjs), so the script sees
# exactly what would have been sent: the answers and the uploads as picture
# and document blocks, never who answered. Nothing is saved until the grader
# accepts a suggestion through PUT /submissions/{id}/grading. Only the form's
# reviewers may ask, another organisation gets a 404, requests are limited
# per grader, and an AI outage is a 503.
#
# Starts its own cx-api on $PORT (default 8012) with a provider "mock" on
# $MOCK_AI_PORT (default 9411) and stops both at the end.
# Writes: the two organisations of the isolation fixture (tag e210g) and
# everything in them, uploads included, all removed at the end (KEEP=1 keeps them).
#   Usage: bash e2e/e210-grading-curl.sh
set -u
PORT="${PORT:-8012}"
APORT="${MOCK_AI_PORT:-9411}"
API="http://localhost:$PORT"
MOCK="http://127.0.0.1:$APORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
TAG=e210g
PASSWORD='Password123!'
IP="10.212.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
fails=0; checks=0
API_PID=""; MOCK_PID=""

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() {
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -H "X-Forwarded-For: $IP" \
    -w $'\n%{http_code}' -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# call JAR METHOD PATH [JSON] [extra curl args...]
call() {
  local jar="$1" method="$2" path="$3"; shift 3
  local args=(-s -X "$method" -w $'\n%{http_code}' -H "X-Forwarded-For: $IP")
  [ "$jar" != - ] && args+=(-b "$TMP/$jar")
  if [ $# -ge 1 ] && [ -n "$1" ]; then
    printf '%s' "$1" > "$TMP/body.json"
    args+=(-H 'Content-Type: application/json' --data-binary "@$TMP/body.json")
  fi
  [ $# -ge 1 ] && shift
  local out; out="$(curl "${args[@]}" "$@" "$API$path")"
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
  [ "${KEEP:-}" = 1 ] || (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag "$TAG" >/dev/null 2>&1)
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null
  [ -n "$MOCK_PID" ] && kill "$MOCK_PID" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT
wait_for() { # wait_for URL SECONDS
  for _ in $(seq 1 "$2"); do curl -s -o /dev/null "$1" && return 0; sleep 1; done
  echo "setup failed: $1 didn't answer"; exit 2
}
put_to_storage() { # put_to_storage UPLOAD_JSON FILE -> http code
  local url ctype
  url="$(echo "$1" | js d.upload.url)"; ctype="$(echo "$1" | js "d.upload.headers['Content-Type']")"
  curl -s -o /dev/null -w "%{http_code}" -X PUT -H "Content-Type: $ctype" --data-binary "@$2" "$url"
}

echo "start the stand-in AI and an API that uses it"
MOCK_AI_PORT=$APORT node "$HERE/mock-ai.mjs" > "$TMP/mock.log" 2>&1 & MOCK_PID=$!
wait_for "$MOCK/health" 15
(cd "$API_DIR" && AI_GRADING_SUGGESTIONS_PROVIDERS=mock MOCK_KIND=openai_compatible MOCK_MODEL=mock-grader \
  MOCK_BASE_URL="$MOCK/v1" MOCK_API_KEY=e2e MOCK_STRUCTURED_METHOD=json_mode AI_PROVIDER_MAX_RETRIES=0 \
  AI_GRADING_SUGGESTIONS_PER_MINUTE=8 \
  exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90

echo "sign in"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag "$TAG" | tail -1)"
login a "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin"
login b "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin"
A_UNIT=$(echo "$FIX" | js d.A.unit_id)
S=$(date +%s)
call a POST /employees "{\"first_name\":\"Tariq\",\"last_name\":\"Taker$S\",\"username\":\"e210g_t_$S\",\"email\":\"e210g-t-$S@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$A_UNIT}"
need 201 "an employee in A to take the exam"
login t "e210g-t-$S@example.com"; need 200 "the taker signs in"

echo "an exam with an essay and uploads, taken"
call a POST /forms '{
 "name":"E2E AI grading '"$S"'","type":"exam","submitter_type":["employee"],
 "fields":[
  {"key":"pick","question":"Pick A","type":"single_choice","options":["A","B"],"right_answer":"A","score_weight":1,"order":0},
  {"key":"essay","question":"Why is the sky blue?","type":"long_text","right_answer":"Rayleigh scattering","score_weight":3,"order":1},
  {"key":"work","question":"Upload your working","type":"file","config":{"max_files":5},"score_weight":2,"order":2}
 ]}'
need 201 "the exam"
EXAM=$(echo "$BODY" | js d.id)
id_of() { echo "$EXAM_JSON" | js "d.fields.find(f=>f.key==='$1').id"; }
EXAM_JSON="$BODY"; PICK=$(id_of pick); ESSAY=$(id_of essay); WORK=$(id_of work)
call t POST /submissions/start "{\"form_id\":$EXAM}"; need 201 "the taker starts"
SUB=$(echo "$BODY" | js d.id)
"$PY" -c "
from PIL import Image; Image.new('RGB', (40, 30), (30, 90, 200)).save(r'$TMP/work.png', 'PNG')" 2>/dev/null \
  || printf '\x89PNG\r\n\x1a\n' > "$TMP/work.png"
printf '%%PDF-1.4 e2e working\n' > "$TMP/work.pdf"
upload() { # upload FILE TYPE -> file id
  call t POST /files/uploads "{\"purpose\":\"form_answer\",\"name\":\"$(basename "$1")\",\"content_type\":\"$2\",\"size\":$(wc -c < "$1"),\"form_id\":$EXAM,\"field_id\":$WORK}"
  need 201 "start the upload of $1"
  local up="$BODY" id; id=$(echo "$up" | js d.file.id)
  [ "$(put_to_storage "$up" "$1")" = 200 ] || { echo "setup failed: storage refused $1"; exit 2; }
  call t POST "/files/$id/complete"; need 200 "complete $1"
  echo "$id"
}
PNG=$(upload "$TMP/work.png" image/png | tail -1); PDF=$(upload "$TMP/work.pdf" application/pdf | tail -1)
[[ "$PNG$PDF" =~ ^[0-9]+$ ]] || { echo "setup failed: uploads -> $PNG / $PDF"; exit 2; }
ANSWERS="{\"$PICK\":\"A\",\"$ESSAY\":\"Light is scattered by the air\",\"$WORK\":[{\"file_id\":$PNG},{\"file_id\":$PDF}]}"
call t POST "/submissions/$SUB/submit" "{\"answers\":$ANSWERS}"; need 200 "the taker submits"
truthy "d.score===null" "the taker sees no score before results are revealed"
call a GET "/submissions/$SUB"
truthy "d.score===100" "  the admin sees 100 so far: the essay and the uploads wait for a grader"

echo "who may ask"
call t POST "/ai/submissions/$SUB/grading-suggestions"; expect 403 "the taker, on their own response"
call b POST "/ai/submissions/$SUB/grading-suggestions"; expect 404 "another organisation's admin: it doesn't exist for them"
call - POST "/ai/submissions/$SUB/grading-suggestions"; expect 401 "nobody signed in"
call a POST "/ai/submissions/999999999/grading-suggestions"; expect 404 "a response that doesn't exist"
call a POST "/ai/submissions/$SUB/grading-suggestions" "{\"field_ids\":[$PICK]}"
expect 422 "a question marked by its key"
truthy "d.error==='submissions.suggest_not_written'" "  says it isn't a written answer or an upload"

echo "suggestions"
call a POST "/ai/submissions/$SUB/grading-suggestions"; expect 200 "the admin asks for the questions waiting"
SUGGESTED="$BODY"
truthy "d.suggestions.map(s=>s.field_id).join()==='$ESSAY,$WORK'" "  the essay and the uploads, in the form's order"
truthy "d.suggestions[0].points===1.5&&d.suggestions[0].max_points===3&&d.suggestions[1].points===1" "  half marks each, as the stand-in said"
truthy "d.suggestions[1].reason.includes('uploads read: image/')&&d.suggestions[1].reason.includes('application/pdf')&&d.suggestions[1].reason.includes('listed: 2')" "  both uploads reached the AI: a picture and a PDF"
truthy "d.suggestions[0].reason.startsWith('[English]')" "  in the grader's language"
LAST="$(curl -s "$MOCK/__last")"
checks=$((checks+1))
if echo "$LAST" | grep -q "Taker$S\|e210g-t-$S\|e210g_t_$S"; then fails=$((fails+1)); echo "  FAIL  the taker's name or email reached the AI"
else echo "  ok    nothing about who answered reached the AI"; fi
BODY="$LAST"; truthy "d.model==='mock-grader'&&JSON.stringify(d).includes('Rayleigh scattering')&&JSON.stringify(d).includes('Light is scattered')" "  the question, the reference answer and the answer did"
call a GET "/submissions/$SUB/detail"
truthy "!d.grading&&d.score===100" "nothing saved: no marks, the score unchanged"
call a POST "/ai/submissions/$SUB/grading-suggestions" "{\"field_ids\":[$ESSAY]}" -H "Accept-Language: ar"
expect 200 "one question, asked in Arabic"
truthy "d.suggestions.length===1&&d.suggestions[0].reason.startsWith('[Arabic]')" "  the reason comes in Arabic"

echo "the grader accepts"
P_ESSAY=$(echo "$SUGGESTED" | js d.suggestions[0].points); P_WORK=$(echo "$SUGGESTED" | js d.suggestions[1].points)
call a PUT "/submissions/$SUB/grading" "{\"questions\":{\"$ESSAY\":{\"points\":$P_ESSAY},\"$WORK\":{\"points\":$P_WORK}}}"
expect 200 "the suggested points, saved as the grader's"
truthy "Math.abs(d.score-3.5/6*100)<0.01" "  the score: 1 + 1.5 + 1 of 6 points"
call a GET "/submissions/$SUB/detail"
truthy "d.grading.questions['$ESSAY'].points===1.5" "  kept as the admin's marks"
call a POST "/ai/submissions/$SUB/grading-suggestions"
truthy "d.suggestions.length===0" "nothing waits for a grader any more: nothing to suggest"

echo "the AI is down"
kill "$MOCK_PID" 2>/dev/null; wait "$MOCK_PID" 2>/dev/null; MOCK_PID=""
call a POST "/ai/submissions/$SUB/grading-suggestions" "{\"field_ids\":[$ESSAY]}"
expect 503 "no provider answers"
truthy "d.error==='ai_unavailable'" "  with the code the page shows"

echo "limits"
got429=""
for _ in $(seq 1 10); do
  call a POST "/ai/submissions/$SUB/grading-suggestions" "{\"field_ids\":[$ESSAY]}"
  [ "$CODE" = 429 ] && { got429=1; break; }
done
checks=$((checks+1))
if [ -n "$got429" ]; then echo "  ok    429 a grader asking too often is held back"
else fails=$((fails+1)); echo "  FAIL  never limited"; fi

echo
echo "$((checks - fails))/$checks passed"
[ "$fails" -eq 0 ]
