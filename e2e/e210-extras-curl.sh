#!/usr/bin/env bash
# E2.10 T2.10.16-T2.10.19 end to end with plain curl, against the real database.
#
# T2.10.16: an organisation's colours reach its own respondent pages, and only
# its own. T2.10.17: a custom domain is added through Vercel (a stand-in,
# e2e/mock-vercel.mjs), verified by its DNS, opens only its organisation's
# forms, gets CORS on /public/ only, and is gone once removed. T2.10.18-19:
# a kiosk is paired once with a code, loads only its own form, sends each
# response once (a resend is a duplicate), refuses clocks it can't believe,
# is limited per device, stops on re-pairing, pausing and removal; another
# organisation can't see or use any of it.
#
# Starts its own cx-api on $PORT (default 8011, with VERCEL_API_URL set to the
# stand-in on 9410) against cx-api/.env's database, and stops both at the end.
# Writes: the two organisations of the isolation fixture (tag e210x) and
# everything in them, all removed at the end (KEEP=1 keeps them).
#   Usage: bash e2e/e210-extras-curl.sh
set -u
PORT="${PORT:-8011}"
VPORT="${MOCK_VERCEL_PORT:-9410}"
API="http://localhost:$PORT"
VERCEL="http://localhost:$VPORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
IP="10.211.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
fails=0; checks=0
API_PID=""; VERCEL_PID=""

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() {
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# call JAR METHOD PATH [JSON] [extra curl args...]; JAR "-" is nobody signed in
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
header() { grep -i "^$1:" "$TMP/headers" | head -1 | cut -d' ' -f2- | tr -d '\r'; }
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
cleanup() {
  if [ "${KEEP:-}" != 1 ]; then
    (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag e210x >/dev/null 2>&1)
  fi
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null
  [ -n "$VERCEL_PID" ] && kill "$VERCEL_PID" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

wait_for() { # wait_for URL SECONDS
  for _ in $(seq 1 "$2"); do curl -s -o /dev/null "$1" && return 0; sleep 1; done
  echo "setup failed: $1 didn't answer"; exit 2
}

echo "start the stand-in Vercel and an API that uses it"
MOCK_VERCEL_PORT=$VPORT node "$HERE/mock-vercel.mjs" > "$TMP/vercel.log" 2>&1 & VERCEL_PID=$!
wait_for "$VERCEL/health" 15
(cd "$API_DIR" && VERCEL_API_URL="$VERCEL" VERCEL_API_TOKEN=e2e-vercel-token VERCEL_PROJECT_ID=prj_e2e \
  KIOSK_SUBMITS_PER_MINUTE=12 KIOSK_PAIRS_PER_MINUTE_PER_IP=50 PUBLIC_FORM_LOADS_PER_MINUTE_PER_IP=1000 \
  PUBLIC_SUBMITS_PER_MINUTE_PER_IP=1000 \
  exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90

echo "sign in"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag e210x | tail -1)"
A_ORG=$(echo "$FIX" | js d.A.org_id); B_ORG=$(echo "$FIX" | js d.B.org_id)
login a "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in"
login b "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin signs in"
login agent agent@acme.com; need 200 "an agent signs in"
AGENT_ORG=$(echo "$BODY" | js d.user.organisation_id)
S=$(date +%s)

# a form with a public link, answered without details (anonymous)
form() { # form JAR NAME FIELDS_JSON
  call "$1" POST /forms "{\"name\":\"E2E extras $2 $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"settings\":{\"anonymous\":true},\"fields\":$3}"
}
FIELDS='[{"question":"How was your visit?","type":"single_choice","options":["Good","Bad"],"order":0,"is_required":true},{"question":"Anything else?","type":"text","order":1}]'
form a visit "$FIELDS"; need 201 "A's form"
A_FORM=$(echo "$BODY" | js d.id); A_TOKEN=$(echo "$BODY" | js d.public_token)
A_Q=$(echo "$BODY" | js "d.fields.find(f=>f.order===0).id")
form b visit "$FIELDS"; need 201 "B's form"
B_FORM=$(echo "$BODY" | js d.id); B_TOKEN=$(echo "$BODY" | js d.public_token)
B_Q=$(echo "$BODY" | js "d.fields.find(f=>f.order===0).id")
call a POST /units "{\"name\":\"E2E kiosk branch $S\",\"type\":\"branch\",\"organisation_id\":$A_ORG}"; need 201 "A's branch"
A_BRANCH=$(echo "$BODY" | js d.id)
call b POST /units "{\"name\":\"E2E B branch $S\",\"type\":\"branch\",\"organisation_id\":$B_ORG}"; need 201 "B's branch"
B_BRANCH=$(echo "$BODY" | js d.id)

echo "T2.10.16: brand colours"
call a PATCH "/organisations/$A_ORG" '{"branding":{"primary_color":"red"}}'; expect 422 "a colour that isn't #rrggbb"
call a PATCH "/organisations/$A_ORG" '{"branding":{"primary_color":"#0F766E","background_color":"#F0FDFA","font":"x"}}'; expect 422 "only the colours it knows"
call a PATCH "/organisations/$A_ORG" '{"branding":{"primary_color":"#0F766E","background_color":"#F0FDFA"}}'; expect 200 "A sets its colours"
call - GET "/public/forms/$A_TOKEN"; expect 200 "A's public form"
truthy "d.brand&&d.brand.primary_color.toLowerCase()==='#0f766e'&&d.brand.background_color.toLowerCase()==='#f0fdfa'&&d.brand.name.length>0" "it carries A's colours and name"
A_NAME=$(echo "$BODY" | js d.brand.name)
call - GET "/public/forms/$B_TOKEN"
truthy "d.brand&&d.brand.name!=='$A_NAME'&&!d.brand.primary_color" "B's form has B's name and none of A's colours"
call b PATCH "/organisations/$A_ORG" '{"branding":{"primary_color":"#000000"}}'; expect 404 "B can't change A's colours"
call agent PATCH "/organisations/$AGENT_ORG" '{"branding":{"primary_color":"#000000"}}'; expect 403 "an agent can't change the colours"
call a GET "/audit/records/organisation/$A_ORG"
truthy "(d.items||[]).some(i=>JSON.stringify(i).includes('branding'))" "the change is in the organisation's history"

echo "T2.10.17: custom domains"
HOST="forms-$S.cx-e2e.test"
call agent POST /custom-domains "{\"hostname\":\"forms-agent-$S.cx-e2e.test\"}"; expect 403 "only the admin adds domains"
call a POST /custom-domains '{"hostname":"https://forms.example.com/x"}'; expect 422 "a URL isn't a domain"
call a POST /custom-domains '{"hostname":"cx.localhost"}'; expect 422 "the app's own hosts are reserved"
call a POST /custom-domains "{\"hostname\":\"taken-$S.cx-e2e.test\"}"; expect 409 "a domain on another Vercel account"
call a POST /custom-domains "{\"hostname\":\"$HOST\"}"; expect 201 "A adds its domain"
DOMAIN=$(echo "$BODY" | js d.id)
truthy "d.status==='pending'&&d.records.some(r=>r.type==='CNAME'&&r.value==='cname.vercel-dns.com')&&d.records.some(r=>r.type==='TXT')" "it waits for a CNAME and a TXT record"
call b POST /custom-domains "{\"hostname\":\"$HOST\"}"; expect 409 "B can't take A's domain"
call b POST "/custom-domains/$DOMAIN/check"; expect 404 "B can't check A's domain"
call b DELETE "/custom-domains/$DOMAIN"; expect 404 "B can't remove A's domain"
call b GET /custom-domains; truthy "!d.some(x=>x.id===$DOMAIN)" "B's list leaves it out"

# not verified yet: the domain means nothing
call - GET "/public/forms/$B_TOKEN" "" -H "Origin: https://$HOST"; expect 200 "a pending domain doesn't hide other forms"
same "$(header access-control-allow-origin)" "" "and gets no CORS"
call a POST "/custom-domains/$DOMAIN/check"; expect 200 "checked before the DNS is there"
truthy "d.status==='pending'" "still waiting"
curl -s -o /dev/null -X POST "$VERCEL/__dns/$HOST"
call a POST "/custom-domains/$DOMAIN/check"; expect 200 "checked once the DNS is there"
truthy "d.status==='verified'&&d.verified_at&&d.records.length===0" "verified, nothing left to add"

call - GET "/public/forms/$A_TOKEN" "" -H "Origin: https://$HOST"; expect 200 "A's form opens on A's domain"
same "$(header access-control-allow-origin)" "https://$HOST" "with CORS for that domain"
call - GET "/public/forms/$B_TOKEN" "" -H "Origin: https://$HOST"; expect 404 "B's form is a 404 on A's domain"
call - OPTIONS "/public/forms/$A_TOKEN/submit" "" -H "Origin: https://$HOST" -H "Access-Control-Request-Method: POST" -H "Access-Control-Request-Headers: content-type"
expect 200 "the browser's preflight from A's domain"
same "$(header access-control-allow-origin)" "https://$HOST" "  allows it"
same "$(header access-control-allow-credentials)" "" "  never with cookies"
call a GET /auth/me "" -H "Origin: https://$HOST"
same "$(header access-control-allow-origin)" "" "app endpoints get no CORS on the domain"
call - POST "/public/forms/$A_TOKEN/submit" "{\"answers\":{\"$A_Q\":\"Good\"}}" -H "Origin: https://$HOST"; expect 201 "answered on A's domain"
call a GET /custom-domains; truthy "d.some(x=>x.id===$DOMAIN&&x.status==='verified')" "A's list shows it verified"
call a DELETE "/custom-domains/$DOMAIN"; expect 204 "A removes it"
call - GET "/public/forms/$B_TOKEN" "" -H "Origin: https://$HOST"; expect 200 "once removed, the domain hides nothing"
call a GET "/audit/events?entity_type=custom_domain&entity_id=$DOMAIN"
truthy "['custom_domain.added','custom_domain.status_changed','custom_domain.removed'].every(a=>d.items.some(i=>i.action===a))" "added, verified and removed are audited"

echo "T2.10.18: kiosks"
call agent POST /kiosks "{\"name\":\"x\",\"form_id\":1,\"unit_id\":1}"; expect 403 "an agent can't add kiosks"
call a POST /kiosks "{\"name\":\"Front desk\",\"form_id\":$B_FORM,\"unit_id\":$A_BRANCH}"; expect 404 "A can't use B's form"
call a POST /kiosks "{\"name\":\"Front desk\",\"form_id\":$A_FORM,\"unit_id\":$B_BRANCH}"; expect 404 "A can't use B's branch"
call a POST /kiosks "{\"name\":\"Front desk\",\"form_id\":$A_FORM,\"unit_id\":$(echo "$FIX" | js d.A.unit_id)}"; expect 422 "a kiosk stands in a branch, not the head office"
form a files '[{"question":"A photo","type":"file","order":0}]'; need 201 "a form with a file question"
FILE_FORM=$(echo "$BODY" | js d.id)
call a POST /kiosks "{\"name\":\"Front desk\",\"form_id\":$FILE_FORM,\"unit_id\":$A_BRANCH}"; expect 422 "a form that asks for files"
call a POST /kiosks "{\"name\":\"Front desk\",\"form_id\":$A_FORM,\"unit_id\":$A_BRANCH,\"reset_seconds\":5}"; expect 201 "A adds a kiosk"
KIOSK=$(echo "$BODY" | js d.id)
truthy "d.paired===false&&d.unit_name&&d.form_name" "not paired yet"
call b GET "/kiosks/$KIOSK"; expect 404 "B can't open A's kiosk"
call b PATCH "/kiosks/$KIOSK" '{"is_active":false}'; expect 404 "B can't pause it"
call b POST "/kiosks/$KIOSK/pairing"; expect 404 "B can't make a pairing code for it"
call b DELETE "/kiosks/$KIOSK"; expect 404 "B can't remove it"
call b GET /kiosks; truthy "!d.some(k=>k.id===$KIOSK)" "B's list leaves it out"

call a POST "/kiosks/$KIOSK/pairing"; expect 200 "a pairing code"
CODE1=$(echo "$BODY" | js d.code)
call - POST /public/kiosk/pair '{"code":"ZZZZZZZZ"}'; expect 404 "a wrong code"
call - POST /public/kiosk/pair "{\"code\":\"$(echo "$CODE1" | tr 'A-Z' 'a-z')\"}"; expect 200 "the code, typed in lower case"
DEVICE=$(echo "$BODY" | js d.device_token)
call - POST /public/kiosk/pair "{\"code\":\"$CODE1\"}"; expect 404 "the code works once"
call a GET "/kiosks/$KIOSK"; truthy "d.paired===true&&d.paired_at" "the kiosk shows paired"

call - GET /public/kiosk; expect 401 "no device token"
call - GET /public/kiosk "" -H "X-Kiosk-Token: not-a-token"; expect 401 "a wrong device token"
call - GET /public/kiosk "" -H "X-Kiosk-Token: $DEVICE"; expect 200 "the tablet loads its form"
truthy "d.kiosk.form_token==='$A_TOKEN'&&d.kiosk.reset_seconds===5&&d.form.captcha==null&&d.form.brand&&d.form.brand.primary_color" "its own form, no CAPTCHA, A's colours"

echo "T2.10.19: each response kept once"
CID="e2e-$S-one"
ksubmit() { call - POST /public/kiosk/submit "$1" -H "X-Kiosk-Token: ${2:-$DEVICE}"; }
ksubmit "{\"client_id\":\"$CID\",\"answers\":{\"$A_Q\":\"Good\"}}"; expect 201 "a response"
FIRST=$(echo "$BODY" | js d.submission_id)
truthy "d.duplicate===false" "  new"
ksubmit "{\"client_id\":\"$CID\",\"answers\":{\"$A_Q\":\"Bad\"}}"; expect 201 "sent again (lost reply)"
truthy "d.duplicate===true&&d.submission_id===$FIRST" "  the first one, not a second"
call a GET "/submissions/$FIRST"; expect 200 "A reads it"
truthy "d.subject_unit_id===$A_BRANCH" "  about the kiosk's branch"
call a GET "/submissions/$FIRST/detail"; truthy "d.subject_source==='kiosk'" "  from the kiosk"
call a GET "/submissions?form_id=$A_FORM&limit=100"
truthy "d.items.filter(s=>s.id===$FIRST).length===1" "  listed once"
call b GET "/submissions/$FIRST"; expect 404 "B can't read it"
AGO=$(node -e "console.log(new Date(Date.now()-3*3600e3).toISOString())")
ksubmit "{\"client_id\":\"e2e-$S-late\",\"answered_at\":\"$AGO\",\"answers\":{\"$A_Q\":\"Bad\"}}"; expect 201 "answered offline 3 hours ago"
LATE=$(echo "$BODY" | js d.submission_id)
call a GET "/submissions/$LATE"
truthy "Math.abs(new Date(d.submitted_at)-new Date('$AGO'))<5000" "  counts for when it was answered"
FUTURE=$(node -e "console.log(new Date(Date.now()+3600e3).toISOString())")
ksubmit "{\"client_id\":\"e2e-$S-future\",\"answered_at\":\"$FUTURE\",\"answers\":{\"$A_Q\":\"Good\"}}"; expect 422 "answered in the future"
OLD=$(node -e "console.log(new Date(Date.now()-30*864e5).toISOString())")
ksubmit "{\"client_id\":\"e2e-$S-old\",\"answered_at\":\"$OLD\",\"answers\":{\"$A_Q\":\"Good\"}}"; expect 422 "kept offline for a month"
ksubmit "{\"client_id\":\"bad id!\",\"answers\":{\"$A_Q\":\"Good\"}}"; expect 422 "an id the tablet can't have made"
ksubmit "{\"client_id\":\"e2e-$S-b\",\"answers\":{\"$B_Q\":\"Good\"}}"; expect 422 "answers to B's question"
ksubmit "{\"client_id\":\"e2e-$S-none\",\"answers\":{}}"; expect 422 "the required question left out"

echo "T2.10.18: B's kiosk is B's"
call b POST /kiosks "{\"name\":\"B desk\",\"form_id\":$B_FORM,\"unit_id\":$B_BRANCH}"; need 201 "B's kiosk"
call b POST "/kiosks/$(echo "$BODY" | js d.id)/pairing"; need 200 "B's code"
call - POST /public/kiosk/pair "{\"code\":\"$(echo "$BODY" | js d.code)\"}"; need 200 "B's tablet pairs"
B_DEVICE=$(echo "$BODY" | js d.device_token)
call - GET /public/kiosk "" -H "X-Kiosk-Token: $B_DEVICE"; truthy "d.kiosk.form_token==='$B_TOKEN'" "B's tablet loads B's form only"
ksubmit "{\"client_id\":\"e2e-$S-ba\",\"answers\":{\"$A_Q\":\"Good\"}}" "$B_DEVICE"; expect 422 "B's tablet can't answer A's question"

echo "T2.10.18: limited per device"
limited=0
for i in $(seq 1 14); do
  ksubmit "{\"client_id\":\"e2e-$S-r$i\",\"answers\":{\"$A_Q\":\"Good\"}}"
  [ "$CODE" = 429 ] && { limited=1; break; }
done
same "$limited" 1 "A's tablet is stopped past its limit (12 a minute here)"
ksubmit "{\"client_id\":\"e2e-$S-bok\",\"answers\":{\"$B_Q\":\"Good\"}}" "$B_DEVICE"; expect 201 "B's tablet isn't"

echo "T2.10.18: paused, paired again, removed"
call a PATCH "/kiosks/$KIOSK" '{"is_active":false}'; expect 200 "paused"
call - GET /public/kiosk "" -H "X-Kiosk-Token: $DEVICE"; expect 409 "the tablet says it's paused"
call a PATCH "/kiosks/$KIOSK" '{"is_active":true}'; expect 200 "resumed"
call a POST "/kiosks/$KIOSK/pairing"; expect 200 "a new pairing code"
CODE2=$(echo "$BODY" | js d.code)
call - GET /public/kiosk "" -H "X-Kiosk-Token: $DEVICE"; expect 401 "the old tablet stops working"
call - POST /public/kiosk/pair "{\"code\":\"$CODE2\"}"; expect 200 "the new tablet pairs"
DEVICE2=$(echo "$BODY" | js d.device_token)
call a GET "/audit/events?entity_type=kiosk&entity_id=$KIOSK"
truthy "['kiosk.pairing_started','kiosk.paired'].every(a=>d.items.some(i=>i.action===a))" "pairing is audited"
call b GET "/audit/events?entity_type=kiosk&entity_id=$KIOSK"; truthy "d.items.length===0" "B's audit log has none of it"
call a DELETE "/kiosks/$KIOSK"; expect 204 "removed"
call - GET /public/kiosk "" -H "X-Kiosk-Token: $DEVICE2"; expect 401 "its tablet stops working"
call a GET "/submissions/$FIRST"; expect 200 "its responses stay"

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
