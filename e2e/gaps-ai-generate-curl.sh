#!/usr/bin/env bash
# AI form generator (POST /ai/forms/generate), end to end with plain curl.
#
# The AI provider is a stand-in (e2e/mock-ai-form.mjs), so nothing leaves the
# machine. Checks: a description becomes a draft in the exact shape POST /forms
# takes, and saving it makes a working form; the type, language and question
# limit asked for reach the model; nothing is saved by generating; a draft
# that breaks the schema is asked for again; the right errors when the model
# never gets it right (502) or no provider answers (503); bad requests (422);
# who may call it (forms:create); and the other organisation can't read the
# saved form. And one person can't ask for more than so many a minute (429).
#
#   Starts its own API on $PORT (default 8021) and the stand-in AI on $APORT
#   (default 9412), and stops both at the end.
#   Writes: a role, an employee and a form in organisation A of the isolation
#   fixture (tag gapsai), removed at the end (KEEP=1 keeps them).
#   Usage: bash e2e/gaps-ai-generate-curl.sh
set -u
PORT="${PORT:-8021}"
APORT="${APORT:-9412}"
API="http://localhost:$PORT"
MOCK="http://127.0.0.1:$APORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=gapsai
IP="10.231.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
fails=0; checks=0
API_PID=""; MOCK_PID=""

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() {
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
call() { # call JAR METHOD PATH [JSON]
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
  else fails=$((fails+1)); printf '  FAIL  %s :: %s\n' "$2" "$(echo "$BODY" | head -c 500)"; fi
}
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }
calls() { curl -s "$MOCK/__calls" | js d.calls; }
cleanup() {
  [ "${KEEP:-}" = 1 ] || (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag "$TAG" >/dev/null 2>&1)
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null
  [ -n "$MOCK_PID" ] && kill "$MOCK_PID" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT
wait_for() {
  for _ in $(seq 1 "$2"); do curl -s -o /dev/null "$1" && return 0; sleep 1; done
  echo "setup failed: $1 didn't answer"; exit 2
}

echo "start the stand-in AI and an API that uses it"
MOCK_AI_PORT=$APORT node "$HERE/mock-ai-form.mjs" > "$TMP/mock.log" 2>&1 & MOCK_PID=$!
wait_for "$MOCK/health" 15
(cd "$API_DIR" && AI_FORM_PROVIDERS=mock MOCK_KIND=openai_compatible MOCK_MODEL=mock-former \
  MOCK_BASE_URL="$MOCK/v1" MOCK_API_KEY=e2e MOCK_STRUCTURED_METHOD=json_mode AI_PROVIDER_MAX_RETRIES=0 \
  AI_FORM_MAX_ATTEMPTS=3 LOGINS_PER_MINUTE_PER_IP=1000 AI_FORM_GENERATIONS_PER_MINUTE=6 \
  exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90

echo "sign in"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag "$TAG" | tail -1)"
login a "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin"
login b "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin"
A_UNIT=$(echo "$FIX" | js d.A.unit_id)
S=$(date +%s)

echo "a reader without forms:create"
call a GET /roles/permissions; need 200 "the permission catalogue"
READ_ID=$(echo "$BODY" | js "(d.items??d).find(p=>p.resource==='forms'&&p.action==='read').id")
call a POST /roles "{\"name\":\"E2E reader $S\",\"permission_ids\":[$READ_ID]}"; need 201 "a forms:read role"
READER_ROLE=$(echo "$BODY" | js d.id)
call a POST /employees "{\"first_name\":\"Rana\",\"last_name\":\"Reader$S\",\"username\":\"gapsai_r_$S\",\"email\":\"gapsai-r-$S@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$A_UNIT,\"role_id\":$READER_ROLE}"
need 201 "the reader"
login r "gapsai-r-$S@example.com"; need 200 "the reader signs in"

echo "who may generate"
call - POST /ai/forms/generate '{"prompt":"A delivery survey"}'; expect 401 "signed out: refused"
call r POST /ai/forms/generate '{"prompt":"A delivery survey"}'; expect 403 "without forms:create: refused"
truthy "Number('$(calls)')===0" "  and the model was never asked"

echo "bad requests"
call a POST /ai/forms/generate '{"prompt":"ab"}'; expect 422 "a description under 3 characters"
call a POST /ai/forms/generate "{\"prompt\":\"$(printf 'x%.0s' $(seq 1 4001))\"}"; expect 422 "a description over 4000 characters"
call a POST /ai/forms/generate '{"prompt":"A delivery survey","max_questions":0}'; expect 422 "max_questions 0"
call a POST /ai/forms/generate '{"prompt":"A delivery survey","max_questions":51}'; expect 422 "max_questions 51"
call a POST /ai/forms/generate '{"prompt":"A delivery survey","type":"poll"}'; expect 422 "an unknown form type"
truthy "Number('$(calls)')===0" "  none of them reached the model"

echo "a description becomes a draft"
PROMPT="A survey about our delivery service $S"
call a POST /ai/forms/generate "{\"prompt\":\"$PROMPT\",\"max_questions\":3}"; expect 200 "a draft comes back"
DRAFT="$BODY"
truthy "d.name==='Delivery survey' && d.type==='questionnaire'" "  named and typed as the model wrote it"
truthy "d.sections.length===2 && d.fields.length===3" "  two sections, three questions"
truthy "d.fields.every(f=>f.section_id===1||f.section_id===2)" "  every question sits in a section"
truthy "d.fields.find(f=>f.type==='boolean').branching && JSON.stringify(d.fields.find(f=>f.type==='boolean').branching).includes('end')" "  the branch to the end is kept"
truthy "d.assigned_to_units==null" "  no units: those are picked in the builder"
curl -s "$MOCK/__last" > "$TMP/last.json"
BODY="$(cat "$TMP/last.json")"
truthy "JSON.stringify(d.messages).includes('$PROMPT')" "the description reached the model"
truthy "JSON.stringify(d.messages).includes('at most 3 questions')" "  with the question limit"
call a GET "/forms?search=Delivery%20survey&limit=50"
truthy "!(d.items??d).some(f=>f.name==='Delivery survey')" "generating saved nothing"

echo "the draft saves as a working form"
call a POST /forms "$(echo "$DRAFT" | js "JSON.stringify({...d,name:'E2E AI draft $S'})")"; expect 201 "POST /forms takes the draft as it is"
FORM=$(echo "$BODY" | js d.id)
truthy "d.sections.length===2 && d.fields.length===3" "  with its sections and questions"
call b GET "/forms/$FORM"; expect 404 "the other organisation can't read it"
call b PATCH "/forms/$FORM" '{"name":"taken"}'; expect 404 "  nor change it"

echo "what was asked for reaches the model, and wins"
call a POST /ai/forms/generate "{\"prompt\":\"A quiz about safety $S\",\"type\":\"exam\",\"submitter_type\":[\"employee\"]}"
expect 200 "an exam was asked for"
truthy "d.type==='exam' && d.submitter_type.length===1 && d.submitter_type[0]==='employee'" "  the draft is an exam for employees"
truthy "d.fields.length===1 && d.fields[0].right_answer==='North' && d.fields[0].score_weight===1" "  with its marked answer"
truthy "d.fields.every(f=>!f.branching)" "  and the branch the model wrote is dropped (exams don't branch)"
BODY="$(curl -s "$MOCK/__last")"
truthy "d.messages.some(m=>String(m.content).includes('form type must be') && String(m.content).includes('exam'))" "  the model was told the type"
truthy "d.messages.some(m=>String(m.content).includes('Submitter types: employee'))" "  and who answers"
call a POST /ai/forms/generate "{\"prompt\":\"A survey about delivery $S\",\"language\":\"Arabic\"}"
expect 200 "an Arabic draft"
truthy "d.name==='استبيان التوصيل' && d.fields.some(f=>f.question==='هل وصل طلبك متأخرًا؟')" "  in Arabic"

echo "a draft that breaks the schema is asked for again"
BEFORE=$(calls)
call a POST /ai/forms/generate "{\"prompt\":\"[bad-once] A survey $S\"}"; expect 200 "the second reply is used"
truthy "Number('$(calls)')-$BEFORE===2" "  after two calls to the model"
BEFORE=$(calls)
call a POST /ai/forms/generate "{\"prompt\":\"[always-bad] A survey $S\"}"; expect 502 "never a usable draft"
truthy "d.error==='ai_generation_failed'" "  named ai_generation_failed"
truthy "Number('$(calls)')-$BEFORE===3" "  after AI_FORM_MAX_ATTEMPTS (3) calls"

# last: a provider that fails is rested for AI_PROVIDER_COOLDOWN_SECONDS
echo "no provider answers"
call a POST /ai/forms/generate "{\"prompt\":\"[down] A survey $S\"}"; expect 503 "the provider is down"
truthy "d.error==='ai_unavailable' && d.detail.length>0" "  named ai_unavailable, with a message to show"

# those six were all that one person may ask for in a minute here (5 by default).
# A few more tries, as the first of the six may be more than a minute ago by now
echo "too many in a minute"
BEFORE=$(calls)
for i in 1 2 3 4 5 6 7; do call a POST /ai/forms/generate "{\"prompt\":\"[down] One more $S\"}"; [ "$CODE" != 429 ] || break; done
expect 429 "one person asks for another"
truthy "d.error==='rate_limited' && d.detail.length>0" "  and is told to wait"
AFTER=$(calls); call a POST /ai/forms/generate "{\"prompt\":\"[down] And another $S\"}"; expect 429 "the next one too"
truthy "Number('$(calls)')===$AFTER" "  without asking the model"

echo
echo "$checks checks, $fails failed"
[ "$fails" -eq 0 ]
