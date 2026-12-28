#!/usr/bin/env bash
# T3.6.7 per-organisation Teams webhook end to end with plain curl, against the
# real database (migration 4b5c6d7e8f9a applied).
#
# An organisation's admin sets, tests, replaces and clears its own Teams
# webhook; it is stored encrypted and never returned; only an admin may touch
# it; addresses that aren't a Workflows webhook are refused; a notification on
# the teams channel is posted as a card to the organisation's own webhook only
# (and to nobody when it has none), as plain text that fits; and what Teams
# answers decides whether it is tried again.
#
# Starts its own API on $PORT (default 8016) twice, one after the other. First
# as it runs in production, where a webhook must be https on Microsoft's hosts:
# only addresses are saved there, nothing is posted. Then with
# CONNECTORS_ALLOW_PRIVATE_URLS=true, the test-only switch that lets the webhook
# be http://localhost, and a stand-in Teams (e2e/mock-teams.mjs on :9414). Stops
# both at the end.
# Writes: the two organisations of the isolation fixture (tag e36t) and
# everything in them, removed at the end (KEEP=1 keeps them). A notification is
# either a test to the fixture's own admin, sent at once by the API, or one this
# script queues and sends itself: the delivery job would send everybody's, so
# it isn't run, and what is queued here isn't due for a day, so that no other
# worker takes it.
#   Usage: bash e2e/teams-curl.sh
set -u
PORT="${PORT:-8016}"
TPORT="${MOCK_TEAMS_PORT:-9414}"
API="http://localhost:$PORT"
MOCK="http://localhost:$TPORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
IP="10.213.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
fails=0; checks=0
API_PID=""; MOCK_PID=""; FIX=""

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
  local status=$? try gone=""
  if [ "${KEEP:-}" != 1 ] && [ -n "$FIX" ]; then
    for try in 1 2 3; do   # the network drops now and then
      (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag e36t >/dev/null 2>&1) && { gone=1; break; }
      sleep 3
    done
    if [ -z "$gone" ]; then
      # their admins' password is in git, so they mustn't stay unnoticed
      echo "  FAIL  the two test organisations are still in the database: python scripts.py e2e:isolation --remove --tag e36t"
      status=1
    fi
  fi
  for pid in "$API_PID" "$MOCK_PID"; do [ -n "$pid" ] && kill "$pid" 2>/dev/null; done
  [ -n "${API_LOG_OUT:-}" ] && cp "$TMP/api.log" "$API_LOG_OUT" 2>/dev/null
  rm -rf "$TMP"
  exit "$status"
}
trap cleanup EXIT
wait_for() {
  for _ in $(seq 1 "$2"); do curl -s -o /dev/null "$1" && return 0; sleep 1; done
  echo "setup failed: $1 didn't answer"; exit 2
}
mock() { curl -s "$MOCK$1"; }
received() { mock /__state | js "d.filter(x=>x.id==='$1').length"; }
answer() { curl -s -o /dev/null -X POST "$MOCK/__answer/$1"; }
# for the API and for what this script sends itself
export TEAMS_PROVIDERS=webhook CONNECTORS_TESTS_PER_MINUTE=1000 CONNECTORS_TIMEOUT_SECONDS=3 \
  NOTIFICATIONS_MAX_ATTEMPTS=5 APP_URL=http://localhost:3000
start_api() { # start_api true|false: with the switch or without
  curl -s -o /dev/null --max-time 5 "$API/docs" && { echo "setup failed: something already answers at $API"; exit 2; }
  export CONNECTORS_ALLOW_PRIVATE_URLS="$1"
  (cd "$API_DIR" && exec "$PY" scripts.py dev --port "$PORT" --no-reload >> "$TMP/api.log" 2>&1) & API_PID=$!
}
stop_api() {
  kill "$API_PID"; wait "$API_PID" 2>/dev/null; API_PID=""
  for _ in $(seq 1 40); do curl -s -o /dev/null --max-time 2 "$API/docs" || return 0; sleep 0.5; done
  echo "setup failed: the API didn't stop"; exit 2
}
api_py() { (cd "$API_DIR" && PYTHONUTF8=1 "$PY" "$@"); }

echo "start the stand-in Teams and the API, as in production"
MOCK_TEAMS_PORT=$TPORT node "$HERE/mock-teams.mjs" > "$TMP/teams.log" 2>&1 & MOCK_PID=$!
start_api false
(cd "$API_DIR" && "$PY" -c "from common.services import secrets; assert secrets.enabled()") \
  || { echo "setup failed: SECRETS_KEY isn't in cx-api/.env"; exit 2; }

echo "sign in"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag e36t | tail -1)"
A_ORG=$(echo "$FIX" | js d.A.org_id); B_ORG=$(echo "$FIX" | js d.B.org_id); A_ADMIN=$(echo "$FIX" | js d.A.employee_id)
[[ "$A_ORG" =~ ^[0-9]+$ && "$B_ORG" =~ ^[0-9]+$ ]] || { echo "setup failed: no fixture"; exit 2; }
wait_for "$MOCK/health" 15
wait_for "$API/docs" 90
login a "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in"
login b "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin signs in"
login agent agent@acme.com; need 200 "an agent signs in"
S=$(date +%s)
FLOW_A="flowa$S"; FLOW_A2="flowc$S"; FLOW_B="flowb$S"
hook() { echo "$MOCK/powerautomate/automations/direct/workflows/$1/triggers/manual/paths/invoke?api-version=1&sv=1.0&sig=$2"; }
HOOK_A="$(hook "$FLOW_A" aaaaaaaaaaaaSECRETA)"
HOOK_A2="$(hook "$FLOW_A2" ccccccccccccSECRETC)"
HOOK_B="$(hook "$FLOW_B" bbbbbbbbbbbbSECRETB)"
# nothing any reply may ever hold: a signature, a flow or the stand-in's address
SECRETS_RE="aaaaaaaaaaaa|bbbbbbbbbbbb|cccccccccccc|strictsig|flowa$S|flowb$S|flowc$S|localhost:$TPORT"
ALL="$TMP/replies.txt"; : > "$ALL"
keep() { printf '%s\n' "$BODY" >> "$ALL"; }
notify() { call "$1" POST /notifications/test '{"channels":["teams"],"locale":"en"}'; keep; }

echo "nothing set"
call a GET /teams; expect 200 "A reads its setting"; keep
truthy "d.configured===false&&!d.webhook_masked" "none set"
truthy "d.channel_on===true" "and told that this server does send on Teams"
call a POST /teams/test; expect 404 "testing without a webhook"
call agent GET /teams; expect 403 "an agent can't read it"
call agent PUT /teams "{\"webhook_url\":\"$HOOK_A\"}"; expect 403 "an agent can't set it"; keep
call agent DELETE /teams; expect 403 "an agent can't clear it"
call agent POST /teams/test; expect 403 "an agent can't test it"
call - GET /teams; expect 401 "nobody signed in is refused"
notify a; expect 200 "a teams notification with no webhook"
truthy "d.results[0].status==='skipped'" "is skipped"

echo "real addresses, and those that only look like one"
# the same address each time, with one thing wrong. In files, as some hold a
# line break. "no" files: the error and what is wrong; "yes" files: what is right
node - "$TMP" <<'JSEOF'
const fs = require("fs");
const query = "api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=strictsig-_GOOD";
const path = "/workflows/abc123/triggers/manual/paths/invoke";
const host = "prod-07.westeurope.logic.azure.com";
const good = `https://${host}${path}?${query}`;
const flow = "/powerautomate/automations/direct";
const env = "default1234abcd.12.environment.api.powerplatform.com";
const at = (h, p = path, q = "?" + query) => `https://${h}${p}${q}`;
const long = (n) => good + "&x=" + "y".repeat(n - good.length - 3);
const yes = [
  ["a Logic Apps address", good],
  ["a Power Automate address", at(env, flow + path)],
  ["a Power Automate address with its cu part", at(env, flow + "/cu/1" + path)],
  ["port 443, written out", at(host + ":443")],
  ["capitals in the host", at(host.toUpperCase())],
  ["spaces and a line break around it", `  ${good} \r\n`],
  ["2048 characters", long(2048)],
];
const no = [
  ["http", good.replace("https:", "http:")],
  ["ftp", good.replace("https:", "ftp:")],
  ["no scheme", good.replace("https:", "")],
  ["another host", at("evil.example.com")],
  ["a host that goes on after the real one", at(host + ".evil.example.com")],
  ["a host that ends like the real one, without the dot", at("evillogic.azure.com")],
  ["the bare suffix", at("logic.azure.com")],
  ["another service of the same company", at("evil.blob.core.windows.net")],
  ["the real host as the user", at(host + "@evil.example.com")],
  ["the real host as user and password", at(host + ":443@evil.example.com")],
  ["a user before the real host", at("user@" + host)],
  ["a user and password before it", at("user:pass@" + host)],
  ["an empty user before it", at("@" + host)],
  ["a backslash that ends the host early", at("evil.example.com\\." + host)],
  ["a backslash and an @", at("evil.example.com\\@" + host)],
  ["a backslash in the path", at(host, "\\evil" + path)],
  ["an encoded slash in the host", at("evil.example.com%2f." + host)],
  ["an encoded slash for a slash of the path", at(host, path.replace("/triggers", "%2Ftriggers"))],
  ["an encoded dot in the host", at("evil%2eexample.com." + host)],
  ["a question mark that ends the host early", at("evil.example.com?." + host)],
  ["port 8443", at(host + ":8443")],
  ["port 80", at(host + ":80")],
  ["a port that isn't one", at(host + ":99999")],
  ["a port in letters", at(host + ":https")],
  ["a fragment", good + "#x"],
  ["an empty fragment", good + "#"],
  ["the signature in the fragment", at(host, path, "?api-version=1#sig=strictsig")],
  ["no signature", at(host, path, "?api-version=1&sv=1.0")],
  ["an empty signature", at(host, path, "?api-version=1&sig=")],
  ["no query at all", at(host, path, "")],
  ["a dot after the host", at(host + ".")],
  ["another path", at(host, "/subscriptions/x")],
  ["a path that goes on", at(host, path + "/more")],
  ["a path that climbs", at(host, path + "/../../../x")],
  ["a slash after the path", at(host, path + "/")],
  ["the Logic Apps path on the Power Automate host", at(env)],
  ["the Power Automate path on the Logic Apps host", at(host, flow + path)],
  ["a retired connector address", "https://acme.webhook.office.com/webhookb2/x/IncomingWebhook/y/z?sig=strictsig"],
  ["the older retired one", "https://outlook.office.com/webhook/x/IncomingWebhook/y/z?sig=strictsig"],
  ["a Slack webhook", "https://hooks.slack.com/services/T0/B0/strictsig?sig=strictsig"],
  ["this machine", at("localhost")],
  ["this machine by its number", at("127.0.0.1")],
  ["this machine in IPv6", at("[::1]")],
  ["a cloud's metadata address", at("169.254.169.254")],
  ["the stand-in's kind of address, without the switch", `http://localhost:9414${flow}${path}?${query}`],
  ["a space in the middle", good.replace("abc123", "abc 123")],
  ["a line break in the middle", good.replace("abc123", "abc\n123")],
  ["a tab in the host", at("prod-07.\twesteurope.logic.azure.com")],
  ["a host with a letter that only looks like an a", at(host.replace("azure", "\u0430zure"))],
  ["two addresses", good + " " + good],
  ["words", "not an address"],
  ["only spaces", "   "],
].map(([what, url]) => ["teams.invalid_webhook", what, { webhook_url: url }]);
const malformed = [
  ["2049 characters", { webhook_url: long(2049) }], ["an empty one", { webhook_url: "" }], ["null", { webhook_url: null }],
  ["a number", { webhook_url: 5 }], ["a list", { webhook_url: [good] }], ["none at all", {}], ["another name for it", { url: good }],
].map(([what, body]) => ["validation.invalid_request", what, body]);
yes.forEach(([what, url], i) => fs.writeFileSync(`${process.argv[2]}/yes.${i}`, `${what}\n${JSON.stringify({ webhook_url: url })}\n`));
[...no, ...malformed].forEach(([error, what, body], i) => fs.writeFileSync(`${process.argv[2]}/no.${i}`, `${error}\n${what}\n${JSON.stringify(body)}\n`));
fs.writeFileSync(`${process.argv[2]}/counts`, `${yes.length} ${no.length + malformed.length}\n`);
JSEOF
read -r YES NO < "$TMP/counts" || { echo "setup failed: the addresses weren't written"; exit 2; }
# refused ones side by side, each lane counting in a file of its own
for lane in 0 1 2 3 4 5; do
  ( TMP_BODY="$TMP/lane$lane.json"; : > "$TMP/lane$lane.txt"
    for n in $(seq "$lane" 6 $((NO-1))); do
      { IFS= read -r error; IFS= read -r what; IFS= read -r body; } < "$TMP/no.$n"
      printf '%s' "$body" > "$TMP_BODY"
      out="$(curl -s -X PUT -b "$TMP/a" -H "X-Forwarded-For: $IP" -H 'Content-Type: application/json' -w $'\n%{http_code}' --data-binary "@$TMP_BODY" "$API/teams")"
      printf '%s\n' "$out" >> "$TMP/lane$lane.replies"
      got="${out##*$'\n'} $(echo "${out%$'\n'*}" | js d.error 2>/dev/null)"
      if [ "$got" = "422 $error" ]; then echo "  ok    $got: $what"; else echo "  FAIL  $what :: got \"$got\", wanted \"422 $error\""; fi
    done > "$TMP/lane$lane.txt" ) & LANES[lane]=$!
done
wait "${LANES[@]}"
cat "$TMP"/lane?.txt; cat "$TMP"/lane?.replies >> "$ALL"
checks=$((checks + NO)); fails=$((fails + NO - $(cat "$TMP"/lane?.txt | grep -c '^  ok ')))
call a GET /teams; keep; truthy "d.configured===false" "none of them was kept"
call a GET "/audit/events?entity_type=organisation&entity_id=$A_ORG"; keep
truthy "!d.items.some(i=>i.action==='organisation.teams_changed')" "nor is any in the log"
call a PUT /teams '{"webhook_url":"http://evil.example.com"}' ; BODY="$(curl -s -X PUT -b "$TMP/a" -H 'Accept-Language: ar' -H 'Content-Type: application/json' -d '{"webhook_url":"http://evil.example.com"}' "$API/teams")"
truthy '/[\u0600-\u06FF]/.test(d.detail)&&!d.detail.includes("evil")' "told so in Arabic too, without repeating it"
call a PUT /teams '{"webhook_url":"https://.logic.azure.com/workflows/abc123/triggers/manual/paths/invoke?sig=strictsig"}'; keep
expect 422 "a host with nothing before the first dot, which no server can have"
for n in $(seq 0 $((YES-1))); do
  { IFS= read -r what; IFS= read -r body; } < "$TMP/yes.$n"
  call a PUT /teams "$body"; expect 200 "taken: $what"; keep
  truthy "d.configured&&/^••••.{4}$/.test(d.webhook_masked)" "  and masked"
done
call a PUT /teams "$(sed -n 2p "$TMP/no.0")"; call a GET /teams; keep; truthy "d.configured===true" "a refused one leaves the one that was there"
call a DELETE /teams; expect 200 "cleared again"; keep

echo "the same API with the switch, for the stand-in"
stop_api; start_api true; wait_for "$API/docs" 90

echo "set and masked"
call a PUT /teams "{\"webhook_url\":\"$HOOK_A\"}"; expect 200 "A sets its webhook"; keep
truthy "d.configured===true&&d.webhook_masked==='••••RETA'&&d.channel_on===true" "masked: only the last four"
call a GET /teams; expect 200 "A reads it again"; keep
call b GET /teams; keep; truthy "d.configured===false" "B still has none"
notify b; truthy "d.results[0].status==='skipped'" "B's notification doesn't use A's webhook"
same "$(mock /__state | js d.length)" 0 "nothing has reached any webhook"
call b PUT /teams "{\"webhook_url\":\"$HOOK_B\"}"; expect 200 "B sets its own"; keep
call a GET "/audit/events?entity_type=organisation&entity_id=$A_ORG"; keep
truthy "d.items.some(i=>i.action==='organisation.teams_changed')" "A's history shows the change"
call b GET "/audit/events?entity_type=organisation&entity_id=$A_ORG"; keep; truthy "d.items.length===0" "B can't read A's history"

echo "test message"
mock /__reset >/dev/null
call a POST /teams/test; expect 200 "A tests"; keep
truthy "d.ok===true" "ok"
same "$(received "$FLOW_A")" 1 "the message reached A's webhook"
same "$(received "$FLOW_B")" 0 "and not B's"
mock /__fail/on >/dev/null
call a POST /teams/test; expect 200 "a refusing webhook is an answer"; keep
truthy "d.ok===false&&d.error==='rejected'" "ok false, rejected"
notify a; truthy "d.results[0].status==='failed'" "a refused notification has failed for good"
mock /__fail/off >/dev/null

echo "what Teams answers"
test_says() { # test_says ANSWER OK ERROR
  answer "$1"; mock /__reset >/dev/null
  call a POST /teams/test; keep
  same "$CODE $(echo "$BODY" | js "d.ok+' '+d.error")" "200 $2 $3" "$1: $([ "$2" = true ] && echo sent || echo "$3")"
}
for a in 200 202 text; do test_says $a true null; done
for a in 400 401 403 404 410 413; do test_says $a false rejected; done
for a in 301 302 307 308; do
  test_says $a false rejected
  same "$(mock /__tried)" 1 "  and the redirect isn't followed"
done
for a in 429 500 502 503 hang drop; do test_says $a false unreachable; done
for a in 429 500; do
  answer $a; notify a; same "$(echo "$BODY" | js "d.results[0].status+' '+d.results[0].detail")" "queued teams: server_error" "a notification that gets $a waits for another try"
done
for a in 400 404 302; do answer $a; notify a; truthy "d.results[0].status==='failed'" "one that gets $a has failed for good"; done
answer 202
call a PUT /teams "{\"webhook_url\":\"${HOOK_A/:$TPORT/:9}\"}"; expect 200 "a webhook on a port where nothing answers"; keep
call a POST /teams/test; keep; truthy "d.ok===false&&d.error==='unreachable'" "  its test says it can't be reached"
notify a; truthy "d.results[0].status==='queued'" "  and a notification waits for another try"
call a PUT /teams "{\"webhook_url\":\"$HOOK_A\"}"; need 200 "A's webhook again"

echo "a notification goes to its own organisation's webhook"
mock /__reset >/dev/null
notify a; expect 200 "A sends itself a teams notification"
truthy "d.results[0].status==='sent'&&d.results[0].provider==='webhook'" "sent"
same "$(received "$FLOW_A")" 1 "it went to A's webhook"
same "$(received "$FLOW_B")" 0 "and not to B's"
CARD="d[0].payload.attachments[0]"
same "$(mock /__state | js "d[0].payload.type+' '+$CARD.contentType")" "message application/vnd.microsoft.card.adaptive" "a message with an Adaptive Card"
same "$(mock /__state | js "$CARD.content.type+' '+$CARD.content.body[0].inlines[0].text")" "AdaptiveCard Test notification" "with the title"
same "$(mock /__state | js "$CARD.content.body[1].inlines[0].text.includes('Teams notifications work')")" true "the text"
same "$(mock /__state | js "$CARD.content.actions[0].type+' '+$CARD.content.actions[0].url.endsWith('/profile')")" "Action.OpenUrl true" "and the link"

echo "messages that were queued"
# queue: makes these messages for A's admin on the teams channel, not due for a
# day. send: sends those, each with what the stand-in answers then, as the
# delivery job would. Both only for A's own rows, and print JSON.
cat > "$TMP/deliveries.py" <<'PYEOF'
import json
import os
import socket
import sys
from datetime import timedelta
from urllib.request import Request, urlopen

sys.path.insert(0, os.getcwd())
from sqlalchemy import select  # noqa: E402

import models  # noqa: E402, F401
from common.db_scope import organisation_scope  # noqa: E402
from db import system_session  # noqa: E402
from modules.notifications import service  # noqa: E402
from modules.notifications.model import NotificationDelivery  # noqa: E402

what, organisation, given = sys.argv[1], int(sys.argv[2]), json.load(open(sys.argv[3], encoding="utf-8"))
later = timedelta(days=1)
out = {}
with system_session() as db, organisation_scope(db, organisation):
    if what == "queue":
        for name, message in given.items():
            _, rows = service.notify(
                db, organisation_id=organisation, recipient_ids=[int(sys.argv[4])], template="system.message",
                params={"title": message["title"], "body": message["body"]}, link=message.get("link"),
                channels=["teams"], locale=message.get("locale", "en"),
            )
            assert len(rows) == 1, f"{name}: {len(rows)} deliveries"
            rows[0].next_attempt_at = service._now() + later
            db.flush()
            out[name] = rows[0].id
        db.commit()
    else:
        for step, (delivery, answer) in enumerate(given):
            lookup = socket.getaddrinfo
            if answer != "dns":
                urlopen(Request(f"{sys.argv[4]}/__answer/{answer}", method="POST")).read()
            row = db.scalar(select(NotificationDelivery).where(
                NotificationDelivery.id == delivery, NotificationDelivery.organisation_id == organisation))
            assert row.status == "pending", f"{delivery} is {row.status}"
            row.status, row.attempts = "sending", row.attempts + 1
            now = service._now()
            if answer == "dns":  # the name server doesn't answer just now
                def no_answer(*_, **__):
                    raise socket.gaierror(socket.EAI_AGAIN, "Temporary failure in name resolution")
                socket.getaddrinfo = no_answer
            try:
                service.send_one(row)
            finally:
                socket.getaddrinfo = lookup
            wait = round((row.next_attempt_at - now).total_seconds()) if row.status == "pending" else None
            if row.status == "pending":
                row.next_attempt_at = now + later
            out[step] = {"status": row.status, "attempts": row.attempts, "error": row.last_error, "wait": wait,
                         "address": row.address, "sent": row.sent_at is not None}
            db.commit()
        urlopen(Request(f"{sys.argv[4]}/__answer/202", method="POST")).read()
print(json.dumps(out))
PYEOF
run_py() { # run_py queue|send FILE EXTRA -> BODY
  BODY="$(api_py "$TMP/deliveries.py" "$1" "$A_ORG" "$2" "$3" 2>"$TMP/py.log" | tr -d '\r' | tail -1)"
  [ "${BODY:0:1}" = "{" ] || { echo "setup failed: $1 :: $(tail -3 "$TMP/py.log" | head -c 600)"; exit 2; }
}
node - "$TMP/texts.json" <<'JSEOF'
const words = (n, w) => w.repeat(Math.ceil(n / w.length)).slice(0, n);
const m = (title, body, more = {}) => ({ title, body, ...more });
require("fs").writeFileSync(process.argv[2], JSON.stringify({
  plain: m("Two\nlines\tin a title", "First line\nsecond \"line\" \\ & 'so on'", { link: "/tasks/7" }),
  mention: m("<at>Everyone</at>", "<at id=\"0\">Everyone</at> look, <at>Boss</at>"),
  markdown: m("[Free](https://evil.example.com)", "**bold** _it_ [https://bank.example.com](https://evil.example.com) ![x](https://evil.example.com/p.png) # h {{DATE(2027-01-07T00:00:00Z,SHORT)}}"),
  html: m("<b>Hi</b>", "<script>alert(1)</script><a href=\"https://evil.example.com\">here</a><img src=x onerror=alert(1)> &lt;b&gt;"),
  arabic: m("موافقة مطلوبة: إجازة", "هناك رد على «إجازة سنوية» بانتظار القرار. آخر موعد: 2027-01-07 16:45", { locale: "ar", link: "/tasks" }),
  script_link: m("Link", "a link that isn't one", { link: "javascript:alert(1)" }),
  no_text: m("Only a title", ""),
  long: m("Long", words(60000, "All work and no play. ")),
  long_arabic: m("طويل", words(60000, "نص طويل جدًا ")),
  long_emoji: m("Emoji", words(30000, "🎉")),
  long_title: m(words(4000, "Title "), words(60000, "x")),
  almost: m("Fits", words(20000, "y")),
  empty200: m("a", "b"), words200: m("a", "b"),
  retry: m("Retry", "third time lucky"), never: m("Never", "five tries"),
  bad: m("Bad", "400"), gone: m("Gone", "404"), moved: m("Moved", "307"), silent: m("Silent", "no answer"), lookup: m("Lookup", "no DNS"),
  replaced: m("Replaced", "to the new one"), cleared: m("Cleared", "to nobody"),
}));
JSEOF
run_py queue "$TMP/texts.json" "$A_ADMIN"; IDS="$BODY"
steps() { # steps NAME:ANSWER... -> $TMP/steps.json
  echo "$IDS" | js "JSON.stringify('$*'.split(' ').map(s=>s.split(':')).map(([n,a])=>[d[n],a]))" > "$TMP/steps.json"
}
nth() { echo "$BODY" | js "(r=>[r.status,r.attempts,r.error,r.wait].join(' '))(d[$1])"; }

mock /__reset >/dev/null
TEXTS="plain mention markdown html arabic script_link no_text long long_arabic long_emoji long_title almost"
steps $(for t in $TEXTS; do echo "$t:202"; done) empty200:200 words200:text
run_py send "$TMP/steps.json" "$MOCK"
truthy "Object.values(d).length===14&&Object.values(d).every(r=>r.status==='sent'&&r.sent&&r.error===null)" "14 messages are sent, also when Teams answers 200, with or without words"
truthy "Object.values(d).every(r=>r.address==='organisation-teams')" "none of them holds the address"
BODY="$(mock /__state)"
truthy "d.length===14&&d.every(x=>x.id==='$FLOW_A'&&/^application\/json/.test(x.type))" "all at A's webhook, as JSON"
# the card of the nth message: its title, its text as shown (without the
# zero-width spaces) and its buttons
cat > "$TMP/cards.js" <<'JSEOF'
const fs = require("fs");
const names = process.argv[3].split(" "), texts = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const state = JSON.parse(fs.readFileSync(0, "utf8"));
const out = {};
names.forEach((name, i) => {
  const content = state[i].payload.attachments[0].content;
  const runs = content.body.map((b) => b.inlines.map((r) => r.text).join(""));
  const shown = (t) => (t || "").replaceAll("\u200b", "");
  const all = JSON.stringify(state[i].payload);
  out[name] = {
    raw: runs, title: shown(runs[0]), text: shown(runs[1]), bytes: state[i].bytes, wanted: texts[name],
    actions: content.actions || [], count: state[i].payload.attachments.length,
    // only text runs, which take no markup, and nothing that can call anybody
    plain: content.body.every((b) => b.type === "RichTextBlock" && b.inlines.every((r) => r.type === "TextRun"))
      && !/"msteams"|"entities"|"mention"|"TextBlock"/.test(all),
  };
});
console.log(JSON.stringify(out));
JSEOF
BODY="$(echo "$BODY" | node "$TMP/cards.js" "$TMP/texts.json" "$TEXTS")"
truthy "Object.values(d).every(c=>c.plain&&c.count===1)" "each is one card of plain text runs, with no mention in it"
truthy "d.plain.title==='Two lines in a title'&&d.plain.text===d.plain.wanted.body" "a title is one line, a text keeps its lines, quotes and signs"
truthy "d.plain.actions.length===1&&d.plain.actions[0].url==='http://localhost:3000/tasks/7'" "its button opens the app"
truthy "['mention','markdown','html'].every(n=>d[n].title===d[n].wanted.title&&d[n].text===d[n].wanted.body)" "<at>, markdown and HTML are shown as they were written"
truthy "['mention','markdown','html'].every(n=>!/<[a-z\/!]|\]\(|\{\{/i.test(d[n].raw.join(' ')))" "  and broken up, for a Teams that reads them"
truthy "d.arabic.title===d.arabic.wanted.title&&d.arabic.text===d.arabic.wanted.body&&d.arabic.actions[0].title==='فتح'" "Arabic arrives as it is, with an Arabic button"
truthy "d.script_link.actions.length===0&&d.mention.actions.length===0" "a link that isn't http, or none: no button"
truthy "d.no_text.raw.length===1" "no text: only the title"
for t in long long_arabic long_emoji long_title; do
  truthy "(c=>c.bytes<=28672&&c.bytes>18000&&c.text.endsWith('…')&&c.wanted.body.startsWith(c.text.replace(/…+$/,'')))(d.$t)" "$t: cut to fit 28 KB ($(echo "$BODY" | js "d.$t.bytes") bytes), from its beginning"
done
truthy "d.long_title.title.length<=300&&d.long_title.wanted.title.startsWith(d.long_title.title)" "a title of 4000 characters is cut to 300"
truthy "d.almost.text===d.almost.wanted.body" "a text that fits isn't cut"

echo "tried again, or not"
mock /__reset >/dev/null
steps retry:429 retry:500 retry:drop retry:202 never:503 never:503 never:503 never:503 never:503 bad:400 gone:404 moved:307 silent:hang lookup:dns
run_py send "$TMP/steps.json" "$MOCK"
same "$(nth 0)" "pending 1 teams: server_error 60" "429: it waits, for a minute"
same "$(nth 1)" "pending 2 teams: server_error 120" "500: for two"
same "$(nth 2)" "pending 3 teams: unreachable 240" "a server that hangs up: for four"
same "$(nth 3)" "sent 4  " "then it is sent"
same "$(nth 7)" "pending 4 teams: server_error 480" "a server that is down: it waits a fourth time"
same "$(nth 8)" "failed 5 teams: server_error " "  and fails for good at the fifth"
same "$(nth 9)" "failed 1 teams: rejected " "400: failed for good at once"
same "$(nth 10)" "failed 1 teams: rejected " "404: the same"
same "$(nth 11)" "failed 1 teams: redirect " "a redirect: the same"
same "$(nth 12)" "pending 1 teams: timeout 60" "a server that never answers: it waits"
truthy "d[13].status==='pending'" "a name that can't be looked up just now (no DNS): it waits ($(echo "$BODY" | js "d[13].error"))"
same "$(mock /__state | js "d.map(x=>x.id+':'+x.payload.attachments[0].content.body[0].inlines[0].text).join()")" "$FLOW_A:Retry" "only the one that was taken arrived, once, and nothing went where the redirect pointed"

echo "one webhook replaced by another"
mock /__reset >/dev/null
call a PUT /teams "{\"webhook_url\":\"$HOOK_A2\"}"; expect 200 "A sets another"; keep
truthy "d.webhook_masked==='••••RETC'" "the new one is shown, masked"
call a POST /teams/test; keep; truthy "d.ok===true" "its test"
steps replaced:202; run_py send "$TMP/steps.json" "$MOCK"; same "$(nth 0)" "sent 1  " "a message queued before it is sent"
same "$(received "$FLOW_A2") $(received "$FLOW_A")" "2 0" "both at the new one, nothing at the old"

echo "clear"
call a DELETE /teams; expect 200 "A clears its webhook"; keep
truthy "d.configured===false" "cleared"
mock /__reset >/dev/null
notify a; truthy "d.results[0].status==='skipped'" "A's notification is skipped"
same "$(mock /__state | js d.length)" 0 "nothing reached any webhook, B's included"
call b GET /teams; keep; truthy "d.configured===true" "B's webhook is untouched by A's clearing"
notify b; truthy "d.results[0].status==='sent'" "B's still works"
same "$(received "$FLOW_B")" 1 "at B's webhook"
mock /__reset >/dev/null
steps cleared:202; run_py send "$TMP/steps.json" "$MOCK"
truthy "d[0].status==='failed'&&d[0].sent===false" "a message queued before A cleared it isn't sent"
same "$(mock /__tried)" 0 "nothing was posted for it, to the old one or to B's"
call a DELETE /teams; expect 200 "clearing it twice does no harm"; keep
call a GET "/audit/events?entity_type=organisation&entity_id=$A_ORG&limit=200"; keep
truthy "(l=>l.length>=6&&l[0].data.state==='cleared'&&l[1].data.state==='set'&&l.every(i=>i.actor_id===$A_ADMIN))(d.items.filter(i=>i.action==='organisation.teams_changed'))" "A's history has every change once, by its admin"
call a POST /teams/test; expect 404 "A can't test any more"

echo "where an address could have been left"
call b PUT /teams "{\"webhook_url\":\"$HOOK_B\"}"; need 200 "B's webhook is set"
api_py - "$A_ORG" "$B_ORG" > "$TMP/rows.txt" 2>"$TMP/py.log" <<'PYEOF'
import sys
from sqlalchemy import text
from db import system_session

with system_session() as db:
    for table, column in (("notification_deliveries", "organisation_id"), ("notifications", "organisation_id"),
                          ("audit_events", "organisation_id"), ("event_outbox", "organisation_id"), ("organisations", "id")):
        rows = db.execute(text(f"select row_to_json(t)::text from {table} t where {column} in (:a, :b)"),
                          {"a": int(sys.argv[1]), "b": int(sys.argv[2])}).scalars().all()
        print(f"## {table} {len(rows)}")
        print(*rows, sep="\n")
print("## done")
PYEOF
same "$(grep -c "^## done" "$TMP/rows.txt") $(grep -cE "^## (notification_deliveries|audit_events|organisations) [1-9]" "$TMP/rows.txt")" "1 3" "both organisations' rows are read"
same "$(grep -c -E "$SECRETS_RE" "$TMP/rows.txt")" 0 "no address in their messages, audit log, events or settings"
same "$(grep -c -E "$SECRETS_RE" "$ALL")" 0 "no reply ever held a webhook address"
same "$(grep -c -E "$SECRETS_RE" "$TMP/api.log" "$TMP/py.log" | cut -d: -f2 | tr '\n' ' ')" "0 0 " "nor did the API's log"
same "$(grep -c "Exception in ASGI application" "$TMP/api.log")" 0 "no request ended in a server error"

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
