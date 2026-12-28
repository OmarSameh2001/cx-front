#!/usr/bin/env bash
# E2.10 per-organisation Slack webhook end to end with plain curl, against the
# real database.
#
# An organisation's admin sets, tests and clears its own Slack webhook; it is
# stored encrypted and never returned; only an admin may touch it; addresses
# that aren't Slack's are refused; and a response in organisation A is posted
# to A's webhook only, never B's (and to nobody when A has none).
#
# Starts a stand-in Slack (e2e/mock-slack.mjs on :9413) and its own API on
# $PORT (default 8015) with CONNECTORS_ALLOW_PRIVATE_URLS=true, the test-only
# switch that lets the webhook be http://localhost (a real one must be
# https://hooks.slack.com/...; that rule is checked in the unit tests and here
# with a non-Slack address). Stops both at the end.
# Writes: the two organisations of the isolation fixture (tag e210s) and
# everything in them, removed at the end (KEEP=1 keeps them). The delivery job
# is run only for the fixture's own deliveries, never the others in the database.
#   Usage: bash e2e/e210-slack-curl.sh
set -u
PORT="${PORT:-8015}"
SPORT="${MOCK_SLACK_PORT:-9413}"
API="http://localhost:$PORT"
MOCK="http://localhost:$SPORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
IP="10.212.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
fails=0; checks=0
API_PID=""; MOCK_PID=""

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() {
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
call() { # call JAR METHOD PATH [JSON]
  local jar="$1" method="$2" path="$3"; shift 3
  local args=(-s -X "$method" -w $'\n%{http_code}' -H "X-Forwarded-For: $IP")
  [ "$jar" != - ] && args+=(-b "$TMP/$jar")
  if [ $# -ge 1 ] && [ -n "$1" ]; then
    printf '%s' "$1" > "$TMP/body.json"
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
same() {
  checks=$((checks+1))
  if [ "$1" = "$2" ]; then printf '  ok    %s\n' "$3"
  else fails=$((fails+1)); printf '  FAIL  %s :: got "%s", wanted "%s"\n' "$3" "$1" "$2"; fi
}
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }
cleanup() {
  if [ "${KEEP:-}" != 1 ]; then
    (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag e210s >/dev/null 2>&1)
  fi
  for pid in "$API_PID" "$MOCK_PID"; do [ -n "$pid" ] && kill "$pid" 2>/dev/null; done
  [ -n "${API_LOG_OUT:-}" ] && cp "$TMP/api.log" "$API_LOG_OUT" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT
wait_for() {
  for _ in $(seq 1 "$2"); do curl -s -o /dev/null "$1" && return 0; sleep 1; done
  echo "setup failed: $1 didn't answer"; exit 2
}
mock() { curl -s "$MOCK$1"; }
received() { mock /__state | js "d.filter(x=>x.path.startsWith('$1')).length"; }

# the relay (events -> notification deliveries) and the fixture's own Slack
# deliveries, sent now. Never the deliveries of any other organisation.
pipeline() { # pipeline SUBMISSION_ID ORG_ID...
  (cd "$API_DIR" && SLACK_PROVIDERS=webhook CONNECTORS_ALLOW_PRIVATE_URLS=true "$PY" -c "
import sys, time, json
import models
from sqlalchemy import text, select
from db import system_session
from modules.events import service as events
from modules.notifications import service as notifications
from modules.notifications.model import NotificationDelivery
sub = int(sys.argv[1]); orgs = [int(x) for x in sys.argv[2:]]
waited = 0
while waited < 60:
    with system_session() as db:
        found = db.execute(text(\"select count(*) from event_outbox where aggregate_type = 'submission' and aggregate_id = :s and event_type in ('submission.submitted', 'submission.late')\"), {'s': sub}).scalar()
    if found: break
    time.sleep(1); waited += 1
for _ in range(40):
    with system_session() as db:
        counts = events.relay(db)
    if not any(counts.values()): break
sent = 0
with system_session() as db:
    rows = db.execute(select(NotificationDelivery).where(
        NotificationDelivery.organisation_id.in_(orgs), NotificationDelivery.channel == 'slack',
        NotificationDelivery.status == 'pending')).scalars().all()
    for row in rows:
        notifications.send_one(row)
        sent += 1 if row.status == 'sent' else 0
        db.commit()
    print(json.dumps({'rows': len(rows), 'sent': sent, 'address': [r.address for r in rows]}))
" "$@" | tail -1)
}

echo "start the stand-in Slack and the API"
MOCK_SLACK_PORT=$SPORT node "$HERE/mock-slack.mjs" > "$TMP/slack.log" 2>&1 & MOCK_PID=$!
wait_for "$MOCK/health" 15
(cd "$API_DIR" && SLACK_PROVIDERS=webhook CONNECTORS_ALLOW_PRIVATE_URLS=true CONNECTORS_TESTS_PER_MINUTE=1000 \
  PUBLIC_FORM_LOADS_PER_MINUTE_PER_IP=1000 PUBLIC_SUBMITS_PER_MINUTE_PER_IP=1000 \
  exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90
(cd "$API_DIR" && "$PY" -c "from common.services import secrets; assert secrets.enabled()") \
  || { echo "setup failed: SECRETS_KEY isn't in cx-api/.env"; exit 2; }

echo "sign in"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag e210s | tail -1)"
A_ORG=$(echo "$FIX" | js d.A.org_id); B_ORG=$(echo "$FIX" | js d.B.org_id)
login a "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in"; A_ADMIN=$(echo "$BODY" | js d.user.id)
login b "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin signs in"; B_ADMIN=$(echo "$BODY" | js d.user.id)
login agent agent@acme.com; need 200 "an agent signs in"
S=$(date +%s)
HOOK_A="$MOCK/services/TA$S/BA/aaaaaaaaaaaaSECRETA"
HOOK_B="$MOCK/services/TB$S/BB/bbbbbbbbbbbbSECRETB"

echo "nothing set"
call a GET /slack; expect 200 "A reads its setting"
truthy "d.configured===false&&!d.webhook_masked" "none set"
truthy "d.channel_on===true" "and told that this server does send on Slack"
call a POST /slack/test; expect 404 "testing without a webhook"
call agent GET /slack; expect 403 "an agent can't read it"
call agent PUT /slack "{\"webhook_url\":\"$HOOK_A\"}"; expect 403 "an agent can't set it"
call agent DELETE /slack; expect 403 "an agent can't clear it"
call agent POST /slack/test; expect 403 "an agent can't test it"
call - GET /slack; expect 401 "nobody signed in is refused"

echo "set and masked"
call a PUT /slack '{"webhook_url":"https://evil.example.com/services/T/B/x"}'; expect 422 "a non-Slack address is refused"
call a PUT /slack '{"webhook_url":"https://hooks.slack.com.evil.example.com/services/T/B/x"}'; expect 422 "a look-alike host is refused"
call a PUT /slack '{"webhook_url":"https://hooks.slack.com@evil.example.com/services/T/B/x"}'; expect 422 "a credentials trick is refused"
call a PUT /slack "{\"webhook_url\":\"$HOOK_A\"}"; expect 200 "A sets its webhook"
truthy "d.configured===true&&d.webhook_masked==='••••RETA'" "masked: only the last four"
same "$(echo "$BODY" | grep -c -E "SECRETA$S|aaaaaaaaaaaa|localhost" )" 0 "the reply holds no part of the address"
call a GET /slack; same "$(echo "$BODY" | grep -c -E "aaaaaaaaaaaa|9413")" 0 "reading it again shows no address either"
call b GET /slack; truthy "d.configured===false" "B still has none"
call b PUT /slack "{\"webhook_url\":\"$HOOK_B\"}"; expect 200 "B sets its own"
call a GET "/audit/events?entity_type=organisation&entity_id=$A_ORG"
truthy "d.items.some(i=>i.action==='organisation.slack_changed')&&!JSON.stringify(d).includes('SECRETA')" "A's history shows the change, not the address"
call b GET "/audit/events?entity_type=organisation&entity_id=$A_ORG"; truthy "d.items.length===0" "B can't read A's history"

echo "test message"
mock /__reset >/dev/null
call a POST /slack/test; expect 200 "A tests"
truthy "d.ok===true" "ok"
same "$(received "/services/TA$S")" 1 "the message reached A's webhook"
same "$(received "/services/TB$S")" 0 "and not B's"
mock /__fail/on >/dev/null
call a POST /slack/test; expect 200 "a refusing webhook is an answer"
truthy "d.ok===false&&d.error==='rejected'" "ok false, rejected"
mock /__fail/off >/dev/null

echo "a response goes to its own organisation's webhook"
mkform() { # JAR NAME ADMIN_ID
  call "$1" POST /forms "{\"name\":\"E2E slack $2 $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"settings\":{\"anonymous\":true,\"notify\":{\"employee_ids\":[$3],\"channels\":[\"slack\"]}},\"fields\":[{\"question\":\"Pick\",\"type\":\"single_choice\",\"options\":[\"A\",\"B\"],\"order\":0,\"is_required\":true}]}"
  need 201 "$2 form"
}
mkform a A "$A_ADMIN"; A_TOKEN=$(echo "$BODY" | js d.public_token); A_Q=$(echo "$BODY" | js "d.fields[0].id")
mkform b B "$B_ADMIN"; B_TOKEN=$(echo "$BODY" | js d.public_token); B_Q=$(echo "$BODY" | js "d.fields[0].id")
mock /__reset >/dev/null
call - POST "/public/forms/$A_TOKEN/submit" "{\"answers\":{\"$A_Q\":\"A\"}}"; need 201 "A's response"
SUB=$(echo "$BODY" | js "d.id||d.submission_id")
OUT="$(pipeline "$SUB" "$A_ORG" "$B_ORG")"
same "$(echo "$OUT" | js d.sent)" 1 "one Slack message was sent"
same "$(echo "$OUT" | js "d.address[0]")" "organisation-slack" "the delivery row holds no webhook address"
same "$(received "/services/TA$S")" 1 "it went to A's webhook"
same "$(received "/services/TB$S")" 0 "and not to B's"
same "$(mock /__state | js "d[0].text.includes('E2E slack A')")" true "it names A's form"

echo "an organisation without a webhook posts nothing, and never to another's"
call a DELETE /slack; expect 200 "A clears its webhook"
truthy "d.configured===false" "cleared"
mock /__reset >/dev/null
call - POST "/public/forms/$A_TOKEN/submit" "{\"answers\":{\"$A_Q\":\"B\"}}"; need 201 "A's second response"
SUB=$(echo "$BODY" | js "d.id||d.submission_id")
OUT="$(pipeline "$SUB" "$A_ORG" "$B_ORG")"
same "$(echo "$OUT" | js d.rows)" 0 "no Slack delivery is made"
same "$(mock /__state | js d.length)" 0 "nothing reached any webhook, B's included"
call b GET /slack; truthy "d.configured===true" "B's webhook is untouched by A's clearing"
call b POST /slack/test; expect 200 "B tests"
same "$(received "/services/TB$S")" 1 "B's still works"
call a POST /slack/test; expect 404 "A can't test any more"

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
