#!/usr/bin/env bash
# Ship review, area "public": what an anonymous visitor or a customer with a
# link can do, probed with plain curl against the running API.
# One line per check; "ok" is correct behaviour, "FINDING" is a defect (and
# makes the script exit 1). Findings known on 11 Dec 2026 are listed in
# findings-public.md; each one prints FINDING until it is fixed.
#
#   cx-api must be running on $API (default :8000).
#   Usage: bash e2e/ship-public-curl.sh        (KEEP=1 keeps the fixture)
set -u
API="${API:-http://localhost:8000}"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
JAR="$(mktemp -d)"
PASSWORD='Password123!'
TAG=shippub
IP="10.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
findings=0; checks=0
BODY=""; CODE=""

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
# call JAR METHOD PATH [JSON] -> sets CODE and BODY (JAR "-" = anonymous)
call() {
  local jar="$1"; shift
  local args=(-s -X "$1" -w $'\n%{http_code}' -H "X-Forwarded-For: $IP")
  [ "$jar" != "-" ] && args+=(-b "$JAR/$jar")
  if [ $# -ge 3 ]; then
    printf '%s' "$3" > "$JAR/body.json"
    args+=(-H 'Content-Type: application/json' --data-binary "@$JAR/body.json")
  fi
  local out; out="$(curl "${args[@]}" "$API$2")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
pass() { checks=$((checks+1)); printf '  ok       %s\n' "$1"; }
bad() { checks=$((checks+1)); findings=$((findings+1)); printf '  FINDING  %s :: %s %s\n' "$1" "$CODE" "$(echo "$BODY" | head -c 140)"; }
want() { # want "code code" label
  checks=$((checks+1))
  if [[ " $1 " == *" $CODE "* ]]; then printf '  ok       %s (%s)\n' "$2" "$CODE"; else checks=$((checks-1)); bad "$2 (wanted $1)"; fi
}
has() { echo "$BODY" | js "$1" 2>/dev/null; }
login() { curl -s -o /dev/null -w "%{http_code}" -c "$JAR/$1" -H 'Content-Type: application/json' -H "X-Forwarded-For: $IP" \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login"; }
newform() { # newform SETTINGS_JSON FIELDS_JSON [extra json members] -> FID TOKEN
  call A POST /forms "{\"name\":\"ship $RANDOM\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"settings\":$1,\"fields\":$2${3:-}}"
  [[ "$CODE" == 201 ]] || { echo "setup failed: $CODE $BODY" >&2; exit 2; }
  FID=$(has d.id); TOKEN=$(has d.public_token)
}
fid_of() { echo "$BODY" | js "d.fields.find(f=>f.key==='$1').id"; }
cust() { echo "{\"email\":\"$1@example.com\",\"first_name\":\"Pub\",\"last_name\":\"Lic\"}"; }

cleanup() { [ "${KEEP:-}" = 1 ] || (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag $TAG >/dev/null 2>&1); rm -rf "$JAR"; }
trap cleanup EXIT

echo "fixture"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag $TAG 2>/dev/null | tail -1)"
A_ORG=$(echo "$FIX" | js d.A.org_id); A_UNIT=$(echo "$FIX" | js d.A.unit_id)
[ "$(login A "isolation-a-$TAG@example.com")" = 200 ] || { echo "login failed" >&2; exit 2; }
[ "$(login B "isolation-b-$TAG@example.com")" = 200 ] || { echo "login failed" >&2; exit 2; }
echo "  orgs $A_ORG, $(echo "$FIX" | js d.B.org_id)"

# ---------------------------------------------------------------------------------
echo "links, tokens and what is served"
F='[{"key":"name","question":"Name","type":"text","order":0,"is_required":true},{"key":"why","question":"Why","type":"text","order":1,"visible_if":{"==":[{"var":"q.name"},"show"]}},{"key":"pick","question":"Pick","type":"single_choice","options":["A","B"],"order":2,"right_answer":"A","score_weight":5}]'
newform '{"allow_resume":true,"edit_window_minutes":10}' "$F"
call A GET "/forms/$FID"; NAME=$(fid_of name); WHY=$(fid_of why); PICK=$(fid_of pick)
call - GET "/public/forms/$TOKEN"; want 200 "public form loads"
[[ "$BODY" != *right_answer* && "$BODY" != *score_weight* ]] && pass "no answer key or weights served" || bad "answer key served"
call - GET "/public/forms/nope-$RANDOM"; want 404 "unknown token"
call - GET "/public/forms/x$(printf 'a%.0s' $(seq 1 500))"; want 404 "very long token"
call - POST "/public/forms/$TOKEN/submit" "{\"customer\":$(cust hid),\"answers\":{\"$NAME\":\"x\",\"$WHY\":\"HIDDEN\",\"$PICK\":\"A\"},\"score\":100}"; want 201 "submit with a hidden answer and a score field"
SID=$(has d.submission_id); ET=$(has d.edit_token)
call A GET "/submissions/$SID/detail"
[[ "$BODY" != *HIDDEN* ]] && pass "answer to a question hidden by logic was dropped" || bad "hidden answer stored"
[[ "$(has d.score)" != 100 ]] && pass "client score ignored" || bad "client score used"
call - PUT "/public/forms/$TOKEN/responses/$ET" "{\"answers\":{\"$NAME\":\"y\",\"$WHY\":\"HIDDEN2\"}}"; want 200 "edit inside the window"
call A GET "/submissions/$SID/detail"
[[ "$BODY" != *HIDDEN2* ]] && pass "edit drops hidden answers too" || bad "edit stored a hidden answer"
call - POST "/public/forms/$TOKEN/drafts" '{"answers":{}}'; RT=$(has d.resume_token); FIRSTTOK=$TOKEN
newform '{}' "$F"; OTHER=$TOKEN
call - GET "/public/forms/$OTHER/drafts/$RT"; want "404 409" "resume link of another form"
call - GET "/public/forms/$OTHER/responses/$ET"; want 404 "edit link of another form"
call - GET "/public/forms/$FIRSTTOK/drafts/${RT%%.*}.AAAA"; want 404 "forged resume link"
call A POST "/forms/$FID/public-token"; NEWTOK=$(has d.public_token)
call - GET "/public/forms/$OTHER"; want 404 "rotated-away token is dead"
call A POST "/forms/$FID/deactivate"
call - POST "/public/forms/$NEWTOK/submit" "{\"customer\":$(cust cl),\"answers\":{\"$NAME\":\"x\"}}"; want 409 "deactivated form takes nothing"
call A DELETE "/forms/$FID/public-token"
call - GET "/public/forms/$NEWTOK"; want 404 "revoked token is dead"

# ---------------------------------------------------------------------------------
echo "closed, not yet open, full"
PAST=$(node -e "console.log(new Date(Date.now()-864e5).toISOString())"); FUT=$(node -e "console.log(new Date(Date.now()+864e5).toISOString())")
FL='[{"key":"t","question":"T","type":"text","order":0},{"key":"fl","question":"F","type":"file","order":1}]'
newform "{\"closes_at\":\"$PAST\"}" "$FL"; call A GET "/forms/$FID"; T=$(fid_of t); FF=$(fid_of fl); CL=$TOKEN
call - POST "/public/forms/$CL/submit" "{\"customer\":$(cust c1),\"answers\":{\"$T\":\"x\"}}"; want 409 "closed form refuses a response"
call - POST "/public/forms/$CL/uploads" "{\"field_id\":$FF,\"name\":\"a.png\",\"content_type\":\"image/png\",\"size\":10}"
if [[ "$CODE" == 409 ]]; then pass "closed form gives no upload slot"; else bad "closed form hands out an upload slot"; fi
newform "{\"opens_at\":\"$FUT\"}" "$FL"; call A GET "/forms/$FID"; FF=$(fid_of fl)
call - POST "/public/forms/$TOKEN/uploads" "{\"field_id\":$FF,\"name\":\"a.png\",\"content_type\":\"image/png\",\"size\":10}"
if [[ "$CODE" == 409 ]]; then pass "not-yet-open form gives no upload slot"; else bad "not-yet-open form hands out an upload slot"; fi
newform '{"response_limit":1}' "$FL"; call A GET "/forms/$FID"; T=$(fid_of t)
call - POST "/public/forms/$TOKEN/submit" "{\"customer\":$(cust l1),\"answers\":{\"$T\":\"x\"}}"; want 201 "first response"
call - POST "/public/forms/$TOKEN/submit" "{\"customer\":$(cust l2),\"answers\":{\"$T\":\"x\"}}"; want 409 "response limit holds"

# ---------------------------------------------------------------------------------
echo "one response per person"
newform '{"one_response_per_person":true}' "$FL"; call A GET "/forms/$FID"; T=$(fid_of t)
call - POST "/public/forms/$TOKEN/submit" "{\"customer\":$(cust op),\"answers\":{\"$T\":\"x\"}}"; want 201 "first"
for v in "OP@example.com" " op@example.com" "op@EXAMPLE.com"; do
  call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"$v\",\"first_name\":\"a\",\"last_name\":\"b\"},\"answers\":{\"$T\":\"x\"}}"; want 409 "same person as '$v'"
done
newform '{"anonymous":true,"one_response_per_person":true,"allow_resume":true}' "$FL"; call A GET "/forms/$FID"; T=$(fid_of t)
call - POST "/public/forms/$TOKEN/submit" "{\"answers\":{\"$T\":\"x\"}}"; want 422 "anonymous, no device id"
call - POST "/public/forms/$TOKEN/submit" "{\"answers\":{\"$T\":\"x\"},\"device_id\":\"device-0000001\"}"; want 201 "anonymous first"
call - POST "/public/forms/$TOKEN/submit" "{\"answers\":{\"$T\":\"x\"},\"device_id\":\"device-0000001\"}"; want 409 "anonymous same device"
ok=0
for i in 1 2 3; do
  call - POST "/public/forms/$TOKEN/drafts" "{\"answers\":{\"$T\":\"d\"}}"; R=$(has d.resume_token)
  [[ "$CODE" == 201 ]] || continue
  call - POST "/public/forms/$TOKEN/submit" "{\"answers\":{\"$T\":\"v$i\"},\"resume_token\":\"$R\"}"
  [[ "$CODE" == 201 ]] && ok=$((ok+1))
done
if [ "$ok" -le 1 ]; then pass "drafts without a device id cannot multiply one person ($ok kept)"; else CODE=201; BODY="$ok responses kept from drafts with no device id"; bad "one-response-per-person bypassed through drafts"; fi

# ---------------------------------------------------------------------------------
echo "odd input must be a 4xx, never a 500"
newform '{}' '[{"key":"t","question":"T","type":"text","order":0},{"key":"n","question":"N","type":"number","order":1}]'; call A GET "/forms/$FID"; T=$(fid_of t); N=$(fid_of n)
raw() { # raw EMAIL ANSWERS_JSON_TEXT [first_name]
  call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"$1@example.com\",\"first_name\":\"${3:-a}\",\"last_name\":\"b\"},\"answers\":$2}"; }
raw o1 "{\"$T\":\"a\\u0000b\"}"; [[ "$CODE" != 500 ]] && pass "NUL in an answer ($CODE)" || bad "NUL in an answer is a 500"
raw o2 "{\"$T\":\"\\ud800\"}"; [[ "$CODE" != 500 ]] && pass "lone surrogate in an answer ($CODE)" || bad "lone surrogate in an answer is a 500"
raw o3 "{\"$T\":\"x\"}" 'a\u0000b'; [[ "$CODE" != 500 ]] && pass "NUL in the customer name ($CODE)" || bad "NUL in the customer name is a 500"
raw o4 "{\"$N\":1$(printf '0%.0s' $(seq 1 400))}"; [[ "$CODE" != 500 ]] && pass "400-digit number ($CODE)" || bad "400-digit number is a 500"
call - GET "/public/forms/a%00b"; [[ "$CODE" != 500 ]] && pass "NUL in the link token ($CODE)" || bad "NUL in the link token is a 500"
call - GET "/public/forms/$TOKEN/lookup-options/99999999999999999999"; want 404 "huge field id"
call - POST "/public/forms/$TOKEN/submit" 'not json'; want 422 "not json"
raw o5 "{\"$N\":1e308}"; raw o6 "{\"$N\":1e308}"; raw o7 "{\"$N\":1e308}"
call A POST /results/summary "{\"form_id\":$FID}"
[[ "$CODE" != 500 ]] && pass "results summary survives huge number answers ($CODE)" || bad "three 1e308 answers make /results/summary a 500"

# ---------------------------------------------------------------------------------
echo "public uploads"
newform '{}' "$FL"; call A GET "/forms/$FID"; FF=$(fid_of fl); T=$(fid_of t)
up() { call - POST "/public/forms/$TOKEN/uploads" "{\"field_id\":$FF,\"name\":\"$2\",\"content_type\":\"$1\",\"size\":${3:-100}}"; }
for ct in image/svg+xml text/html "IMAGE/SVG+XML" "text/html; charset=utf-8" application/javascript application/octet-stream "*/*"; do up "$ct" a.png; want 415 "type $ct refused"; done
up image/png a.png 99999999999; want 413 "oversize refused"
up image/png ../../etc/passwd; [[ "$CODE" == 201 && "$(has d.file.name)" != */* ]] && pass "path traversal in name is flattened" || bad "name keeps path characters"
call - POST "/public/forms/$TOKEN/uploads" "{\"field_id\":$T,\"name\":\"a.png\",\"content_type\":\"image/png\",\"size\":10}"; want 422 "upload against a non-file question"
up image/png a.png; FILEID=$(has d.file.id); FT=$(has d.file_token)
call - POST "/public/forms/$TOKEN/uploads/$FILEID/complete" "{\"file_token\":\"$(printf 'z%.0s' $(seq 1 24))\"}"; want 404 "complete with a wrong file token"
call B GET "/files/$FILEID"; want 404 "other organisation cannot read a public upload"
call - GET "/files/$FILEID"; want 401 "anonymous cannot read a file"
newform '{}' "$FL"; call - POST "/public/forms/$TOKEN/uploads/$FILEID/complete" "{\"file_token\":\"$FT\"}"; want 404 "file token used through another form"

# ---------------------------------------------------------------------------------
echo "kiosk tablet"
call A POST /units "{\"name\":\"k branch\",\"type\":\"branch\",\"organisation_id\":$A_ORG,\"parent_unit_id\":$A_UNIT}"; BR=$(has d.id)
newform '{"anonymous":true}' '[{"key":"t","question":"T","type":"text","order":0,"is_required":true}]'; call A GET "/forms/$FID"; T=$(fid_of t)
call A POST /kiosks "{\"name\":\"k\",\"form_id\":$FID,\"unit_id\":$BR}"; KID=$(has d.id)
call A POST "/kiosks/$KID/pairing"; CODEK=$(has d.code)
call - POST /public/kiosk/pair '{"code":"AAAAAAAA"}'; want 404 "wrong pairing code"
call - POST /public/kiosk/pair "{\"code\":\"$CODEK\"}"; KT=$(has d.device_token); want 200 "pair"
call - POST /public/kiosk/pair "{\"code\":\"$CODEK\"}"; want 404 "code works once"
kc() { curl -s -w $'\n%{http_code}' -X "$1" -H "X-Forwarded-For: $IP" -H "X-Kiosk-Token: ${KT}" -H 'Content-Type: application/json' ${3:+-d "$3"} "$API$2"; }
out="$(kc POST /public/kiosk/submit "{\"client_id\":\"c-ship-$RANDOM$RANDOM\",\"answers\":{\"$T\":\"hi\"}}")"; CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; want 201 "kiosk submit"
FUTK=$(node -e "console.log(new Date(Date.now()+2*864e5).toISOString())")
out="$(kc POST /public/kiosk/submit "{\"client_id\":\"c-ship-f$RANDOM\",\"answers\":{\"$T\":\"hi\"},\"answered_at\":\"$FUTK\"}")"; CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; want 422 "kiosk answer dated in the future"
call A POST "/forms/$FID/public-token"
out="$(kc GET /public/kiosk)"; CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; want 200 "kiosk follows a rotated token"
call A DELETE "/kiosks/$KID"
out="$(kc GET /public/kiosk)"; CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; want 401 "deleted kiosk is unpaired"

# ---------------------------------------------------------------------------------
echo "outbound addresses an admin can type (SSRF)"
for u in https://127.0.0.1 https://localhost https://169.254.169.254/latest https://10.0.0.1 'https://[::1]' 'https://[::ffff:127.0.0.1]' http://example.com 'https://u:p@example.com' file:///etc/passwd https://0.0.0.0; do
  call A POST /connectors "{\"provider\":\"odoo\",\"name\":\"x\",\"url\":\"$u\",\"secret\":\"0123456789\",\"config\":{\"database\":\"d\",\"login\":\"l@example.com\"}}"; want 422 "connector url $u"
done
for u in https://127.0.0.1/services/x https://hooks.slack.com.evil.io/services/a 'https://hooks.slack.com@127.0.0.1/services/x' http://hooks.slack.com/services/a; do
  call A PUT /slack "{\"webhook_url\":\"$u\"}"; want 422 "slack webhook $u"
done

# ---------------------------------------------------------------------------------
echo "scheduler endpoint"
call - GET /internal/jobs/tick; want "401 404" "tick without the secret"
call - GET /internal/jobs/tick; call - GET "/public/../forms" ; want "401 404" "dot-dot out of /public is not public"

echo
echo "$checks checks, $findings findings"
[ "$findings" -eq 0 ] || exit 1
