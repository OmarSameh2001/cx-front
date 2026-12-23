#!/usr/bin/env bash
# E2.10 T2.10.20 connectors end to end with plain curl, against the real
# database.
#
# An organisation's admin connects Odoo (address, database, login, API key);
# the key is stored encrypted and never comes back; every customer response
# to a covered form is queued once, and the delivery job posts a note on the
# customer's Odoo contact (made when missing) and opens a lead below a score;
# a transient failure is retried, a refused login is not; another
# organisation can't see, change, test or retry any of it, and its responses
# never reach this one's connection; the address can't point at a private
# network.
#
# Two stand-ins and two APIs, all started and stopped by the script:
#   - e2e/mock-odoo.mjs on :9412, reached by an API on $PORT2 (default 8015)
#     with CONNECTORS_ALLOW_PRIVATE_URLS=true (the test-only switch);
#   - an API on $PORT (default 8014) WITHOUT it: the address rules (https
#     only, no private addresses) and, when ODOO_TEST_URL, ODOO_TEST_DB,
#     ODOO_TEST_LOGIN and ODOO_TEST_KEY are in cx-api/.env, a real Odoo.
# The relay and the delivery job are run by calling the services for the
# fixture's own organisations (never for the others in the database).
# Writes: the two organisations of the isolation fixture (tag e210c) and
# everything in them, removed at the end (KEEP=1 keeps them); in the real
# Odoo, one contact, its note and its lead, deleted at the end.
#   Usage: bash e2e/e210-connectors-curl.sh
set -u
PORT="${PORT:-8014}"
PORT2="${PORT2:-8015}"
OPORT="${MOCK_ODOO_PORT:-9412}"
STRICT="http://localhost:$PORT"
OPEN="http://localhost:$PORT2"
API="$STRICT"
MOCK="http://localhost:$OPORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
IP="10.214.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
MOCK_KEY="e2e-odoo-key"
fails=0; checks=0
API_PID=""; API2_PID=""; ODOO_PID=""; LIVE_EMAIL=""

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() {
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$STRICT/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# call JAR METHOD PATH [JSON] [extra curl args...]; JAR "-" is nobody signed in; API picks the server
call() {
  local jar="$1" method="$2" path="$3"; shift 3
  local args=(-s -X "$method" -w $'\n%{http_code}' -H "X-Forwarded-For: $IP" -D "$TMP/headers")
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
same() { # same ACTUAL WANTED WHAT
  checks=$((checks+1))
  if [ "$1" = "$2" ]; then printf '  ok    %s\n' "$3"
  else fails=$((fails+1)); printf '  FAIL  %s :: got "%s", wanted "%s"\n' "$3" "$1" "$2"; fi
}
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }
error_is() { truthy "d.error==='$1'" "$2"; }
cleanup() {
  [ -n "$LIVE_EMAIL" ] && odoo_live clean "$LIVE_EMAIL" >/dev/null 2>&1
  if [ "${KEEP:-}" != 1 ]; then
    (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag e210c >/dev/null 2>&1)
  fi
  for pid in "$API_PID" "$API2_PID" "$ODOO_PID"; do [ -n "$pid" ] && kill "$pid" 2>/dev/null; done
  [ -n "${PIPELINE_LOG_OUT:-}" ] && cp "$TMP/pipeline.log" "$PIPELINE_LOG_OUT" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT
wait_for() { # wait_for URL SECONDS
  for _ in $(seq 1 "$2"); do curl -s -o /dev/null "$1" && return 0; sleep 1; done
  echo "setup failed: $1 didn't answer"; exit 2
}

# the relay (events -> queued links) and the delivery job for one organisation; PRIV=true for the stand-in
pipeline() { # pipeline ORG PRIV
  (cd "$API_DIR" && PIPELINE_LOG="$TMP/pipeline.log" CONNECTORS_ALLOW_PRIVATE_URLS="$2" "$PY" -c "
import sys, json
import models
from db import system_session
from modules.events import service as events
from modules.connectors import service
import os, time
from sqlalchemy import text
log = open(os.environ.get('PIPELINE_LOG', os.devnull), 'a')
# the response's event is written in its own transaction: wait until it is there
waited = 0.0
while len(sys.argv) > 2 and waited < 60:
    with system_session() as db:
        found = db.execute(text(\"select count(*) from event_outbox where aggregate_type = 'submission' and aggregate_id = :s and event_type in ('submission.submitted', 'submission.late')\"), {'s': int(sys.argv[2])}).scalar()
    if found:
        break
    time.sleep(1); waited += 1
print('waited for the event', waited, file=log, flush=True)
# the relay is global and each run is time-limited: go on until the outbox is empty
for _ in range(40):
    with system_session() as db:
        counts = events.relay(db)
    print('relay', counts, file=log, flush=True)
    if not any(counts.values()):
        break
with system_session() as db:
    out = service.deliver_due(db, organisation_id=int(sys.argv[1]))
print('deliver', out, file=log, flush=True)
print(json.dumps(out))
" "$1" ${LAST_SUB:+"$LAST_SUB"} | tail -1)
  LAST_SUB=""
}
# make a waiting response due now (its retry delay is minutes)
due_now() { (cd "$API_DIR" && "$PY" -c "
import sys
from sqlalchemy import text
from db import system_session
with system_session() as db:
    db.execute(text(\"update connector_links set next_attempt_at = now() - interval '1 second' where connection_id = :c and status in ('pending','sending')\"), {'c': int(sys.argv[1])})
    db.commit()
" "$1"); }
# what the database holds for a connection, as JSON, never the key itself
stored() { (cd "$API_DIR" && "$PY" -c "
import sys, json
import models
from sqlalchemy import text
from common.services import secrets
from db import system_session
with system_session() as db:
    row = db.execute(text('select organisation_id, secret_encrypted from connections where id = :c'), {'c': int(sys.argv[1])}).one()
org, token = row
key = sys.argv[2]
def reads(context):
    try: return secrets.decrypt(token, context=context) == key
    except secrets.SecretsInvalid: return False
print(json.dumps({'plain': key in token, 'looks_encrypted': token.startswith('gAAAA'),
  'reads_in_its_own_row': reads(f'connection:{org}:{sys.argv[1]}'),
  'reads_in_another_organisation': reads(f'connection:{org + 1}:{sys.argv[1]}')}))
" "$1" "$2" | tail -1); }
mock() { curl -s "$MOCK$1" "${@:2}"; }
# the real Odoo: find EMAIL prints what is there; clean EMAIL deletes it (never reads or prints the key)
odoo_live() { (cd "$API_DIR" && "$PY" - "$1" "$2" <<'EOF'
import sys, os, json, requests
from dotenv import load_dotenv
load_dotenv(".env")
url, db, login, key = (os.environ[k] for k in ("ODOO_TEST_URL", "ODOO_TEST_DB", "ODOO_TEST_LOGIN", "ODOO_TEST_KEY"))
def rpc(service, method, *args):
    r = requests.post(url.rstrip("/") + "/jsonrpc", json={"jsonrpc": "2.0", "method": "call", "id": 1,
                      "params": {"service": service, "method": method, "args": list(args)}}, timeout=30)
    d = r.json()
    if "error" in d: raise SystemExit("odoo: " + d["error"]["data"]["message"][:200])
    return d["result"]
uid = rpc("common", "authenticate", db, login, key, {})
x = lambda model, method, args, kw=None: rpc("object", "execute_kw", db, uid, key, model, method, args, kw or {})
op, email = sys.argv[1], sys.argv[2]
partners = x("res.partner", "search", [[["email", "=", email]]])
if op == "find":
    notes = x("mail.message", "search_read", [[["model", "=", "res.partner"], ["res_id", "in", partners], ["message_type", "=", "comment"]]], {"fields": ["body"]})
    leads = x("crm.lead", "search_read", [[["partner_id", "in", partners]]], {"fields": ["name", "email_from"]})
    print(json.dumps({"partners": len(partners), "notes": [n["body"] for n in notes], "leads": leads}))
elif op == "clean":
    leads = x("crm.lead", "search", [[["partner_id", "in", partners]]])
    if leads: x("crm.lead", "unlink", [leads])
    if partners: x("res.partner", "unlink", [partners])
    print(json.dumps({"left": x("res.partner", "search_count", [[["email", "=", email]]])}))
EOF
) | tail -1; }
live_env() { (cd "$API_DIR" && "$PY" -c "
import os
from dotenv import load_dotenv
load_dotenv('.env')
print(1 if all(os.getenv(k) for k in ('ODOO_TEST_URL','ODOO_TEST_DB','ODOO_TEST_LOGIN','ODOO_TEST_KEY','SECRETS_KEY')) else 0)
"); }
live_value() { (cd "$API_DIR" && "$PY" -c "
import os, sys
from dotenv import load_dotenv
load_dotenv('.env')
print(os.environ[sys.argv[1]])
" "$1"); }

echo "start the stand-in Odoo and the two APIs"
MOCK_ODOO_PORT=$OPORT node "$HERE/mock-odoo.mjs" > "$TMP/odoo.log" 2>&1 & ODOO_PID=$!
wait_for "$MOCK/health" 15
(cd "$API_DIR" && PUBLIC_FORM_LOADS_PER_MINUTE_PER_IP=1000 PUBLIC_SUBMITS_PER_MINUTE_PER_IP=1000 \
  CONNECTORS_TESTS_PER_MINUTE=1000 exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
(cd "$API_DIR" && CONNECTORS_ALLOW_PRIVATE_URLS=true PUBLIC_FORM_LOADS_PER_MINUTE_PER_IP=1000 \
  PUBLIC_SUBMITS_PER_MINUTE_PER_IP=1000 CONNECTORS_TESTS_PER_MINUTE=1000 \
  exec "$PY" scripts.py dev --port "$PORT2" --no-reload > "$TMP/api2.log" 2>&1) & API2_PID=$!
wait_for "$STRICT/docs" 90
wait_for "$OPEN/docs" 90
(cd "$API_DIR" && "$PY" -c "from common.worker.registry import JOBS; assert JOBS['connectors.deliver'].every_seconds > 0") \
  || { echo "setup failed: the delivery job isn't registered"; exit 2; }
[ "$(live_value SECRETS_KEY | wc -c)" -gt 1 ] || { echo "setup failed: SECRETS_KEY isn't in cx-api/.env"; exit 2; }

echo "sign in"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag e210c | tail -1)"
A_ORG=$(echo "$FIX" | js d.A.org_id); B_ORG=$(echo "$FIX" | js d.B.org_id)
login a "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in"
login b "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin signs in"
login agent agent@acme.com; need 200 "an agent signs in"
S=$(date +%s)

# a questionnaire with a public link and a scored question: "A" scores 100, "B" scores 0
mkform() { # mkform JAR NAME
  call "$1" POST /forms "{\"name\":\"E2E connectors $2 $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"scoring\":{\"enabled\":true},\"fields\":[{\"question\":\"Pick\",\"type\":\"single_choice\",\"options\":[\"A\",\"B\"],\"right_answer\":\"A\",\"score_weight\":1,\"order\":0,\"is_required\":true}]}"
  need 201 "$2 form"
}
API=$OPEN
mkform a one; A_FORM=$(echo "$BODY" | js d.id); A_TOKEN=$(echo "$BODY" | js d.public_token); A_Q=$(echo "$BODY" | js "d.fields[0].id")
mkform a two; A_FORM2=$(echo "$BODY" | js d.id); A_TOKEN2=$(echo "$BODY" | js d.public_token); A_Q2=$(echo "$BODY" | js "d.fields[0].id")
mkform b one; B_FORM=$(echo "$BODY" | js d.id); B_TOKEN=$(echo "$BODY" | js d.public_token); B_Q=$(echo "$BODY" | js "d.fields[0].id")
answer() { # answer TOKEN Q CHOICE EMAIL NAME
  call - POST "/public/forms/$1/submit" "{\"customer\":{\"email\":\"$4\",\"first_name\":\"$5\",\"last_name\":\"Tester\",\"phone\":\"+2010$S\"},\"answers\":{\"$2\":\"$3\"}}"
  need 201 "$5 answers $3"; SUB=$(echo "$BODY" | js d.submission_id); LAST_SUB=$SUB
}
conn() { # conn CONNECTION_ID -> its row from the list in $BODY
  echo "$BODY" | js "JSON.stringify(d.find(c=>c.id===$1))"
}
MOCK_CFG="{\"database\":\"e2e\",\"login\":\"admin@example.com\",\"lead_below_score\":60}"
mkconn() { # mkconn JAR NAME KEY [FORM_IDS_JSON]
  local forms=""; [ -n "${4:-}" ] && forms=",\"form_ids\":$4"
  call "$1" POST /connectors "{\"provider\":\"odoo\",\"name\":\"$2\",\"url\":\"$MOCK/\",\"secret\":\"$3\",\"config\":$MOCK_CFG$forms}"
}

echo "who may manage connections"
call agent GET /connectors; expect 403 "an agent can't list them"
call agent POST /connectors "{\"provider\":\"odoo\",\"name\":\"x\",\"url\":\"$MOCK\",\"secret\":\"k\",\"config\":$MOCK_CFG}"; expect 403 "or add one"
call agent GET /connectors/providers; expect 403 "or read the providers"
call - GET /connectors; expect 401 "nobody signed in is refused"
call a GET /connectors/providers; expect 200 "the admin reads the providers"
truthy "d.some(p=>p.key==='odoo'&&p.fields.some(f=>f.name==='lead_below_score'))" "Odoo and its settings are there"
call a GET /connectors; expect 200 "the admin lists connections"
truthy "d.length===0" "none yet"

echo "the address rules (an API without the test-only switch)"
API=$STRICT
for u in "$MOCK" "https://127.0.0.1" "https://localhost" "https://169.254.169.254/latest" "https://[::1]" "https://10.0.0.5" "https://user:pw@omar.example.com"; do
  call a POST /connectors "{\"provider\":\"odoo\",\"name\":\"bad\",\"url\":\"$u\",\"secret\":\"k\",\"config\":$MOCK_CFG}"
  expect 422 "refused: $u"
done
call a POST /connectors "{\"provider\":\"odoo\",\"name\":\"bad\",\"url\":\"$MOCK\",\"secret\":\"k\",\"config\":$MOCK_CFG}"; error_is connectors.url_https_only "  http needs the test-only switch"
call a POST /connectors "{\"provider\":\"odoo\",\"name\":\"bad\",\"url\":\"https://localhost\",\"secret\":\"k\",\"config\":$MOCK_CFG}"; error_is connectors.url_private_address "  loopback is a private address"
call a POST /connectors "{\"provider\":\"odoo\",\"name\":\"bad\",\"url\":\"https://no-such-host-e210c.invalid\",\"secret\":\"k\",\"config\":$MOCK_CFG}"; expect 422 "an unknown host is refused"
call a GET /connectors; truthy "d.length===0" "nothing was saved"
API=$OPEN

echo "adding a connection"
call a POST /connectors "{\"provider\":\"odoo\",\"name\":\"bad\",\"url\":\"$MOCK\",\"secret\":\"k\",\"config\":{\"database\":\"e2e\"}}"; expect 422 "settings missing a login are refused"
call a POST /connectors "{\"provider\":\"odoo\",\"name\":\"bad\",\"url\":\"$MOCK\",\"secret\":\"k\",\"config\":{\"database\":\"e2e\",\"login\":\"a@b.c\",\"lead_below_score\":150}}"; expect 422 "a threshold over 100 is refused"
call a POST /connectors "{\"provider\":\"sap\",\"name\":\"bad\",\"url\":\"$MOCK\",\"secret\":\"k\",\"config\":{}}"; error_is connectors.unknown_provider "an unknown provider is refused"
call a POST /connectors "{\"provider\":\"odoo\",\"name\":\"bad\",\"url\":\"$MOCK\",\"secret\":\"k\",\"config\":$MOCK_CFG,\"form_ids\":[$B_FORM]}"; expect 404 "B's form can't be named in A's connection"
mkconn a "Odoo A" "$MOCK_KEY" "[$A_FORM]"; expect 201 "A adds a connection for its first form"
A_CONN=$(echo "$BODY" | js d.id)
truthy "d.secret_masked==='••••-key'&&!JSON.stringify(d).includes('$MOCK_KEY')&&d.url==='$MOCK'&&d.enabled===true" "its key comes back masked, not at all"
call a GET /connectors; expect 200 "list"
truthy "!JSON.stringify(d).includes('$MOCK_KEY')&&!('secret_encrypted' in d[0])&&d[0].counts.sent===0" "the list never holds the key"
OUT="$(stored "$A_CONN" "$MOCK_KEY")"
same "$(echo "$OUT" | js "d.plain+','+d.looks_encrypted")" "false,true" "stored encrypted, not as the key"
same "$(echo "$OUT" | js "d.reads_in_its_own_row+','+d.reads_in_another_organisation")" "true,false" "and sealed to its organisation: the same token reads nowhere else"
call a POST /connectors "{\"provider\":\"odoo\",\"name\":\"Odoo A (org in body)\",\"url\":\"$MOCK\",\"secret\":\"$MOCK_KEY\",\"config\":$MOCK_CFG,\"organisation_id\":$B_ORG}"; expect 201 "an organisation in the body is ignored"
EXTRA=$(echo "$BODY" | js d.id)
call b GET /connectors; truthy "d.length===0" "B sees neither"
call a DELETE "/connectors/$EXTRA"; expect 204 "A removes the extra one"

echo "testing a connection"
call a POST "/connectors/$A_CONN/test"; expect 200 "A tests it"
truthy "d.ok===true&&d.info.leads===true" "it signs in and sees the CRM app"
call a PATCH "/connectors/$A_CONN" '{"secret":"wrong-key-value"}'; expect 200 "A enters a wrong key"
truthy "d.secret_masked==='••••alue'&&d.last_check_ok===null" "the last check is forgotten"
call a POST "/connectors/$A_CONN/test"; expect 200 "tests again"
truthy "d.ok===false&&d.error==='auth_failed'&&!JSON.stringify(d).includes('wrong-key-value')" "a refused login is an answer, not an error"
call a PATCH "/connectors/$A_CONN" "{\"secret\":\"$MOCK_KEY\"}"; expect 200 "the right key again"
call a PATCH "/connectors/$A_CONN" "{\"url\":\"http://127.0.0.1:$OPORT\"}"; expect 422 "a new host without the key again is refused"
error_is connectors.secret_required_for_new_address "  the stored key is never sent somewhere new"
call a PATCH "/connectors/$A_CONN" "{\"url\":\"$MOCK/odoo\"}"; expect 200 "the same host, another path, is fine"
call a PATCH "/connectors/$A_CONN" "{\"url\":\"$MOCK\"}"; expect 200 "and back"

echo "another organisation can't touch it"
call b GET "/connectors/$A_CONN/links"; expect 404 "B can't read its queue"
call b PATCH "/connectors/$A_CONN" '{"name":"hijacked","enabled":false}'; expect 404 "or change it"
call b POST "/connectors/$A_CONN/test"; expect 404 "or test it"
call b POST "/connectors/$A_CONN/links/1/retry"; expect 404 "or retry its responses"
call b DELETE "/connectors/$A_CONN"; expect 404 "or delete it"
call agent PATCH "/connectors/$A_CONN" '{"name":"x"}'; expect 403 "an agent can't change it"
call a GET /connectors; truthy "d.length===1&&d[0].name==='Odoo A'&&d[0].enabled===true" "it is as A left it"

echo "a response reaches Odoo"
EMAIL="sam-$S@example.com"
answer "$A_TOKEN" "$A_Q" B "$EMAIL" Sam; S1=$SUB
same "$(pipeline "$A_ORG" true | js "d.sent+','+d.failed+','+d.retrying")" "1,0,0" "the relay queues it and the job sends it"
call a GET "/connectors/$A_CONN/links"; expect 200 "A reads the queue"
truthy "d.length===1&&d[0].submission_id===$S1&&d[0].status==='sent'&&d[0].external.partner_created===true&&d[0].external.note_id>0&&d[0].external.lead_id>0" "sent: a contact was made, a note posted and a lead opened (score 0 is under 60)"
STATE="$(mock /__state)"
same "$(echo "$STATE" | js "d.partners.filter(p=>p.email==='$EMAIL').length+','+d.notes.length+','+d.leads.length")" "1,1,1" "Odoo holds one contact, one note and one lead"
BODY="$STATE"
truthy "d.notes[0].subtype_xmlid==='mail.mt_note'&&d.notes[0].body.includes('Score: 0%')&&d.leads[0].partner_id===d.partners.find(p=>p.email==='$EMAIL').id" "an internal note with the score; the lead is on that contact"
call a GET /connectors; truthy "d[0].counts.sent===1&&d[0].counts.pending===0" "the list counts it"
same "$(pipeline "$A_ORG" true | js "d.sent+d.failed+d.retrying+d.skipped")" 0 "a second run sends nothing again"

answer "$A_TOKEN" "$A_Q" A "$EMAIL" Sam; S2=$SUB
same "$(pipeline "$A_ORG" true | js d.sent)" 1 "the same customer answers again with a good score"
BODY="$(mock /__state)"
truthy "d.partners.filter(p=>p.email==='$EMAIL').length===1&&d.notes.length===2&&d.leads.length===1" "the contact is found, not made again; a second note; no lead above 60"

echo "forms and organisations it doesn't cover"
answer "$A_TOKEN2" "$A_Q2" B "other-form-$S@example.com" Fay
pipeline "$A_ORG" true >/dev/null
call a GET "/connectors/$A_CONN/links?limit=50"; truthy "d.length===2&&d.every(l=>l.submission_id!==$SUB)" "a form the connection doesn't cover is not queued"
answer "$B_TOKEN" "$B_Q" B "b-customer-$S@example.com" Bea; B_SUB=$SUB
pipeline "$B_ORG" true >/dev/null
call a GET "/connectors/$A_CONN/links?limit=50"; truthy "d.length===2&&d.every(l=>l.submission_id!==$B_SUB)" "B's response never reaches A's connection"
BODY="$(mock /__state)"
truthy "!d.partners.some(p=>String(p.email).includes('b-customer-$S'))&&!d.partners.some(p=>String(p.email).includes('other-form-$S'))" "and Odoo never heard of either customer"
mkconn b "Odoo B" "$MOCK_KEY"; expect 201 "B adds its own connection (all forms)"
B_CONN=$(echo "$BODY" | js d.id)
answer "$B_TOKEN" "$B_Q" A "b2-customer-$S@example.com" Bo; B_SUB2=$SUB
same "$(pipeline "$B_ORG" true | js d.sent)" 1 "B's response goes through B's connection"
call b GET "/connectors/$B_CONN/links"; truthy "d.length===1&&d[0].submission_id===$B_SUB2" "B's queue holds only B's response"
call a GET "/connectors/$A_CONN/links"; truthy "d.length===2" "A's queue is as it was"
call a GET "/connectors/$B_CONN/links"; expect 404 "A can't read B's queue"
call a DELETE "/connectors/$B_CONN"; expect 404 "or delete its connection"
call b DELETE "/connectors/$B_CONN"; expect 204 "B deletes its own"

echo "no CRM app: the note still goes"
mock /__crm/off -X POST >/dev/null
answer "$A_TOKEN" "$A_Q" B "nocrm-$S@example.com" Nora; S3=$SUB
same "$(pipeline "$A_ORG" true | js d.sent)" 1 "sent"
call a GET "/connectors/$A_CONN/links?limit=1"; truthy "d[0].status==='sent'&&d[0].external.lead_skipped==='crm_missing'&&d[0].external.note_id>0&&!d[0].external.lead_id" "a note, no lead, and why"
mock /__crm/on -X POST >/dev/null

echo "Odoo is down: retried, then sent"
mock /__down/on -X POST >/dev/null
answer "$A_TOKEN" "$A_Q" B "down-$S@example.com" Dan; S4=$SUB
same "$(pipeline "$A_ORG" true | js "d.sent+','+d.retrying")" "0,1" "it fails and waits for another try"
call a GET "/connectors/$A_CONN/links?status=pending"; truthy "d.length===1&&d[0].attempts===1&&d[0].last_error==='server_error'" "one attempt, the reason is a code"
call a GET /connectors; truthy "d[0].counts.pending===1" "the list shows it waiting"
same "$(pipeline "$A_ORG" true | js "d.sent+d.retrying")" 0 "not due yet: nothing is tried"
mock /__down/off -X POST >/dev/null
due_now "$A_CONN"
same "$(pipeline "$A_ORG" true | js "d.sent")" 1 "Odoo is back: sent"
call a GET "/connectors/$A_CONN/links?limit=1"; truthy "d[0].status==='sent'&&d[0].attempts===2&&d[0].last_error===null" "on the second attempt"

echo "a refused login fails at once and can be sent again"
call a PATCH "/connectors/$A_CONN" '{"secret":"revoked-key-value"}'; expect 200 "the key is revoked in Odoo"
answer "$A_TOKEN" "$A_Q" B "revoked-$S@example.com" Rex; S5=$SUB
same "$(pipeline "$A_ORG" true | js "d.failed+','+d.retrying")" "1,0" "failed at once, no retry"
call a GET "/connectors/$A_CONN/links?status=failed"; truthy "d.length===1&&d[0].last_error==='auth_failed'&&d[0].attempts===1" "with its reason"
FAILED=$(echo "$BODY" | js "d[0].id")
call b POST "/connectors/$A_CONN/links/$FAILED/retry"; expect 404 "B can't send it again"
call a PATCH "/connectors/$A_CONN" "{\"secret\":\"$MOCK_KEY\"}"; expect 200 "A enters the new key"
call a POST "/connectors/$A_CONN/links/$FAILED/retry"; expect 200 "A sends the failed response again"
truthy "d.status==='pending'&&d.attempts===0&&d.last_error===null" "it waits again"
call a POST "/connectors/$A_CONN/links/$FAILED/retry"; expect 409 "only a failed one can be sent again"
same "$(pipeline "$A_ORG" true | js d.sent)" 1 "sent"

echo "turned off, then on"
call a PATCH "/connectors/$A_CONN" '{"enabled":false}'; expect 200 "A turns it off"
answer "$A_TOKEN" "$A_Q" A "off-$S@example.com" Omar; S6=$SUB
same "$(pipeline "$A_ORG" true | js "d.sent+d.failed+d.retrying")" 0 "a response while it is off sends nothing"
call a PATCH "/connectors/$A_CONN" '{"enabled":true}'; expect 200 "turned on"
same "$(pipeline "$A_ORG" true | js d.sent)" 0 "nothing is sent for the response made while it was off"
call a GET "/connectors/$A_CONN/links?limit=100"; truthy "!d.some(l=>l.submission_id===$S6)" "a connection that is off takes no responses: it was never queued"

echo "the audit log"
call a GET "/audit/events?actions=connector.created&actions=connector.updated&actions=connector.secret_changed&actions=connector.deleted&actions=connector.link_retried&limit=100"
truthy "['connector.created','connector.updated','connector.secret_changed','connector.deleted','connector.link_retried'].every(a=>d.items.some(i=>i.action===a))" "A's log has every kind of change"
truthy "!JSON.stringify(d).includes('$MOCK_KEY')&&!JSON.stringify(d).includes('wrong-key-value')&&!JSON.stringify(d).includes('revoked-key-value')&&!JSON.stringify(d).includes('admin@example.com')" "and neither a key nor the login in any of it"
call b GET "/audit/events?actions=connector.updated&actions=connector.secret_changed&limit=100"; truthy "d.items.length===0" "B's log has none of A's"

echo "deleting a connection"
call a DELETE "/connectors/$A_CONN"; expect 204 "A deletes it"
call a GET "/connectors/$A_CONN/links"; expect 404 "its queue goes with it"
call a GET /connectors; truthy "d.length===0" "A has none"

echo "a real Odoo (the strict API: https, public addresses only)"
if [ "$(live_env)" != 1 ]; then
  echo "  skip  ODOO_TEST_URL, ODOO_TEST_DB, ODOO_TEST_LOGIN, ODOO_TEST_KEY aren't all in cx-api/.env"
else
  API=$STRICT
  L_URL=$(live_value ODOO_TEST_URL); L_DB=$(live_value ODOO_TEST_DB); L_LOGIN=$(live_value ODOO_TEST_LOGIN); L_KEY=$(live_value ODOO_TEST_KEY)
  LIVE_EMAIL="e210c-$S@example.com"
  call a POST /connectors "{\"provider\":\"odoo\",\"name\":\"Live Odoo\",\"url\":\"$L_URL\",\"secret\":\"$L_KEY\",\"config\":{\"database\":\"$L_DB\",\"login\":\"$L_LOGIN\",\"lead_below_score\":60}}"
  expect 201 "A connects the real Odoo"
  LIVE=$(echo "$BODY" | js d.id)
  truthy "!JSON.stringify(d).includes('$L_KEY')&&d.secret_masked.startsWith('••••')" "its key comes back masked"
  call a POST "/connectors/$LIVE/test"; expect 200 "tested"
  truthy "d.ok===true&&typeof d.info.server_version==='string'" "it signs in; the server version is reported"
  call a PATCH "/connectors/$LIVE" '{"secret":"not-the-key-at-all"}'; expect 200 "a wrong key"
  call a POST "/connectors/$LIVE/test"; truthy "d.ok===false&&d.error==='auth_failed'" "is refused by the real Odoo"
  call a PATCH "/connectors/$LIVE" "{\"secret\":\"$L_KEY\"}"; expect 200 "the right key again"
  OUT="$(stored "$LIVE" "$L_KEY")"
  same "$(echo "$OUT" | js "d.plain+','+d.reads_in_another_organisation")" "false,false" "stored encrypted, sealed to A"
  API=$OPEN
  mkform a live; LF=$(echo "$BODY" | js d.id); LT=$(echo "$BODY" | js d.public_token); LQ=$(echo "$BODY" | js "d.fields[0].id")
  API=$STRICT
  call a PATCH "/connectors/$LIVE" "{\"form_ids\":[$LF]}"; expect 200 "covers the live form only"
  API=$OPEN; answer "$LT" "$LQ" B "$LIVE_EMAIL" Livia; API=$STRICT
  OUT="$(pipeline "$A_ORG" false)"
  same "$(echo "$OUT" | js "d.sent+','+d.failed")" "1,0" "the job sends it to the real Odoo"
  call a GET "/connectors/$LIVE/links"; truthy "d[0].status==='sent'&&d[0].external.partner_created===true&&d[0].external.note_id>0&&d[0].external.lead_id>0" "with the ids it made"
  FOUND="$(odoo_live find "$LIVE_EMAIL")"
  same "$(echo "$FOUND" | js "d.partners+','+d.notes.length+','+d.leads.length")" "1,1,1" "Odoo holds the contact, a note and a lead"
  BODY="$FOUND"
  truthy "d.notes[0].includes('Score: 0%')&&d.leads[0].email_from==='$LIVE_EMAIL'" "the note has the score; the lead is for this customer"
  API=$OPEN; answer "$LT" "$LQ" A "$LIVE_EMAIL" Livia; API=$STRICT
  same "$(pipeline "$A_ORG" false | js d.sent)" 1 "a second response from the same customer"
  FOUND="$(odoo_live find "$LIVE_EMAIL")"
  same "$(echo "$FOUND" | js "d.partners+','+d.notes.length+','+d.leads.length")" "1,2,1" "the contact is reused: a second note, no second lead"
  same "$(odoo_live clean "$LIVE_EMAIL" | js d.left)" 0 "cleanup: the contact, its notes and its lead are deleted from Odoo"
  LIVE_EMAIL=""
  call a DELETE "/connectors/$LIVE"; expect 204 "the live connection is removed"
fi

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
