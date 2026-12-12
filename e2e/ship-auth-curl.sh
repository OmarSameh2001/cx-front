#!/usr/bin/env bash
# Ship review, authentication and sessions, with plain curl.
#
# Uses its own two-organisation fixture (tag shipauth) and a throwaway
# employee made by A's admin; never touches admin@/platform@/agent@acme.com.
# Each check prints one line; a "FINDING" line is a defect that is present
# today (it flips to "ok" once fixed). Exits 1 on any finding.
#
#   cx-api must be running on $API (default :8000).
#   Usage: bash e2e/ship-auth-curl.sh        (KEEP=1 keeps the fixture)
set -u
API="${API:-http://localhost:8000}"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=shipauth
IP="10.215.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
SUF="$RANDOM"
findings=0; checks=0

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
cleanup() {
  [ "${KEEP:-}" = 1 ] || (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag "$TAG" >/dev/null 2>&1)
  rm -rf "$TMP"
}
trap cleanup EXIT

# expect NAME WANT GOT: ok when equal
expect() {
  checks=$((checks+1))
  if [ "$2" = "$3" ]; then printf '  ok       %s (%s)\n' "$1" "$3"
  else findings=$((findings+1)); printf '  FINDING  %s (wanted %s, got %s)\n' "$1" "$2" "$3"; fi
}
code() { curl -s -o /dev/null -w '%{http_code}' -H "X-Forwarded-For: ${XFF:-$IP}" "$@"; }
# login EMAIL [PASSWORD] [XFF] -> writes $TMP/h (headers) $TMP/b (body); prints status
login() {
  curl -s -D "$TMP/h" -o "$TMP/b" -w '%{http_code}' -H 'Content-Type: application/json' \
    -H "X-Forwarded-For: ${3:-$IP}" -d "{\"email\":\"$1\",\"password\":\"${2:-$PASSWORD}\"}" "$API/auth/employee/login"
}
cookie() { grep -i "^set-cookie: $1=" "$TMP/h" | head -1 | sed -E "s/^[^=]*=([^;]*);.*/\1/" | tr -d '\r'; }
me() { code -H "Authorization: Bearer $1" "$API/auth/me"; }
refresh() { code -X POST -b "refresh_token=$1" "$API/auth/refresh"; }

echo "== fixture"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag "$TAG" 2>/dev/null | tail -1)" || exit 2
AEMAIL="$(echo "$FIX" | js 'd.A.email')"; UNIT="$(echo "$FIX" | js 'd.A.unit_id')"
[ "$(login "$AEMAIL")" = 200 ] || { echo "fixture login failed"; exit 2; }
ADMIN_AT="$(cookie access_token)"
ROLE="$(curl -s -H "Authorization: Bearer $ADMIN_AT" "$API/auth/me" | js 'd.role_id')"
admin() { # METHOD PATH [json]
  local args=(-s -X "$1" -H "Authorization: Bearer $ADMIN_AT" -H "X-Forwarded-For: $IP" -w $'\n%{http_code}')
  [ $# -ge 3 ] && { printf '%s' "$3" > "$TMP/req.json"; args+=(-H 'Content-Type: application/json' --data-binary "@$TMP/req.json"); }
  curl "${args[@]}" "$API$2"
}
mkemp() { # email -> id
  local out; out="$(admin POST /employees "{\"first_name\":\"S\",\"last_name\":\"A\",\"username\":\"sa$SUF$2\",\"email\":\"$1\",\"password\":\"$PASSWORD\",\"unit_id\":$UNIT,\"role_id\":$ROLE}")"
  [ "${out##*$'\n'}" = 201 ] || { echo "setup failed: $out" >&2; exit 2; }
  echo "${out%$'\n'*}" | js d.id
}
E1="shipauth-e1-$SUF@example.com"; ID1="$(mkemp "$E1" 1)"
E2="shipauth-e2-$SUF@example.com"; ID2="$(mkemp "$E2" 2)"

echo "== token verification"
SECRET_DEFAULT="dev-insecure-change-me"
forge() { # exp-flag -> token signed with the built-in secret, claiming platform admin of org A
  JWT_SECRET="$SECRET_DEFAULT" "$PY" -I -c "
import jwt,time,os,sys
n=int(time.time())
c=dict(principal='employee',id=1,sub='employee:1',organisation_id=1,role='admin',is_admin=True,is_platform_admin=True,permissions=[],assigned_unit_ids=[],jti='x',iss='cx-api',typ='access')
if sys.argv[1]=='exp': c.update(iat=n,exp=n+600)
print(jwt.encode(c,os.environ['JWT_SECRET'],algorithm='HS256'))" "$1" 2>/dev/null
}
expect "token forged with the built-in default secret is refused" 401 "$(me "$(forge exp)")"
expect "token without exp is refused" 401 "$(me "$(forge noexp)")"
B64() { printf '%s' "$1" | base64 | tr -d '=\n' | tr '/+' '_-'; }
NONE="$(B64 '{"alg":"none","typ":"JWT"}').$(B64 '{"principal":"employee","id":1,"organisation_id":1,"jti":"x","iss":"cx-api","typ":"access","exp":4102444800}')."
expect "alg=none token is refused" 401 "$(me "$NONE")"
expect "no token is refused" 401 "$(code "$API/employees")"
expect "garbage token is refused" 401 "$(me garbage)"

echo "== cookies and headers"
login "$E1" >/dev/null
RC="$(grep -i '^set-cookie: refresh_token=' "$TMP/h")"; AC="$(grep -i '^set-cookie: access_token=' "$TMP/h")"
expect "refresh cookie is HttpOnly" yes "$(echo "$RC" | grep -qi httponly && echo yes || echo no)"
expect "access cookie is HttpOnly" yes "$(echo "$AC" | grep -qi httponly && echo yes || echo no)"
expect "refresh cookie is limited to /auth" yes "$(echo "$RC" | grep -qi 'path=/auth' && echo yes || echo no)"
expect "login body carries no token" no "$(grep -q 'eyJ' "$TMP/b" && echo yes || echo no)"
# local default is Secure off (COOKIE_SECURE); production must set it (see ENVIRONMENT.md)
printf '  note     Secure flag on cookies here: %s\n' "$(echo "$AC" | grep -qi secure && echo yes || echo 'no (COOKIE_SECURE=false)')"
expect "CORS: evil origin gets no allow-origin" none "$(curl -s -i -X OPTIONS -H 'Origin: https://evil.example' -H 'Access-Control-Request-Method: POST' "$API/auth/refresh" | grep -qi '^access-control-allow-origin' && echo some || echo none)"
expect "API sends X-Content-Type-Options: nosniff" yes "$(curl -s -i "$API/" | grep -qi '^x-content-type-options: nosniff' && echo yes || echo no)"

echo "== sign-in"
expect "sign-in works with the email in another case" 200 "$(login "$(echo "$E1" | tr a-z A-Z)")"
expect "unknown email: 401" 401 "$(login "nobody-$SUF@example.com" bad)"; U_BODY="$(cat "$TMP/b")"
expect "wrong password: 401" 401 "$(login "$E1" bad)"
expect "unknown and wrong-password answers are identical" same "$([ "$U_BODY" = "$(cat "$TMP/b")" ] && echo same || echo different)"
expect "creating an employee with an existing email in another case is a 409" 409 \
  "$(admin POST /employees "{\"first_name\":\"S\",\"last_name\":\"A\",\"username\":\"dup$SUF\",\"email\":\"$(echo "$E1" | tr a-z A-Z)\",\"password\":\"$PASSWORD\",\"unit_id\":$UNIT}" | tail -1)"

echo "== refresh rotation, logout"
login "$E1" >/dev/null; R1="$(cookie refresh_token)"; A1="$(cookie access_token)"
curl -s -D "$TMP/h" -o /dev/null -X POST -b "refresh_token=$R1" -H "X-Forwarded-For: $IP" "$API/auth/refresh"; R2="$(cookie refresh_token)"
expect "a rotated refresh token is refused when replayed" 401 "$(refresh "$R1")"
expect "after a replay, the newest refresh token is revoked too (theft detection)" 401 "$(refresh "$R2")"
login "$E1" >/dev/null; R3="$(cookie refresh_token)"; A3="$(cookie access_token)"
expect "logout answers 200" 200 "$(code -X POST -b "refresh_token=$R3" "$API/auth/logout")"
expect "refresh token is dead after logout" 401 "$(refresh "$R3")"
expect "access token is dead after logout" 401 "$(me "$A3")"
login "$E1" >/dev/null; R4="$(cookie refresh_token)"; A4="$(cookie access_token)"
expect "a refresh token is not accepted as an access token" 401 "$(me "$R4")"
expect "an access token is not accepted as a refresh token" 401 "$(refresh "$A4")"
# parallel refreshes of one token: exactly one wins
login "$E1" >/dev/null; R5="$(cookie refresh_token)"
for i in 1 2 3 4; do (refresh "$R5" > "$TMP/par$i") & done; wait
expect "four parallel refreshes of one token: exactly one succeeds" 1 "$(cat "$TMP"/par? | grep -c 200)"

echo "== stale sessions after account changes"
login "$E2" >/dev/null; A_E2="$(cookie access_token)"; R_E2="$(cookie refresh_token)"
expect "employee can list employees before deactivation" 200 "$(code -H "Authorization: Bearer $A_E2" "$API/employees")"
admin PATCH "/employees/$ID2" '{"is_active":false}' >/dev/null
expect "refresh is refused once deactivated" 401 "$(refresh "$R_E2")"
expect "sign-in is refused once deactivated" 403 "$(login "$E2")"
expect "the access token of a deactivated employee is refused (not 15 more minutes)" 401 "$(code -H "Authorization: Bearer $A_E2" "$API/employees")"
login "$E1" >/dev/null; : # keep E1 session separate
# reactivation must not revive sessions from before
admin PATCH "/employees/$ID2" '{"is_active":true}' >/dev/null
login "$E2" >/dev/null; R_OLD="$(cookie refresh_token)"
admin PATCH "/employees/$ID2" '{"is_active":false}' >/dev/null
admin PATCH "/employees/$ID2" '{"is_active":true}' >/dev/null
expect "a refresh token from before a deactivation stays dead after reactivation" 401 "$(refresh "$R_OLD")"
# role removal
login "$E2" >/dev/null; A_ROLE="$(cookie access_token)"
admin PATCH "/employees/$ID2" '{"role_id":null}' >/dev/null
expect "after the role is removed, the old access token is refused at once" 401 "$(code -H "Authorization: Bearer $A_ROLE" "$API/employees")"
expect "(and so is /auth/session with it)" 401 "$(code -H "Authorization: Bearer $A_ROLE" "$API/auth/session")"
# delete
login "$E1" >/dev/null; A_DEL="$(cookie access_token)"
admin DELETE "/employees/$ID1" >/dev/null
expect "the access token of a deleted employee is refused" 401 "$(code -H "Authorization: Bearer $A_DEL" "$API/employees")"

echo "== brute force"
E3="shipauth-e3-$SUF@example.com"; mkemp "$E3" 3 >/dev/null
for i in $(seq 1 10); do XFF="10.216.$i.$((RANDOM % 250 + 1))" login "$E3" bad "10.216.$i.9" >/dev/null; done
for i in $(seq 1 10); do login "$E3" bad 10.216.97.9 >/dev/null; done
expect "the 11th wrong guess from one IP is rate limited" 429 "$(login "$E3" bad 10.216.97.9)"
expect "after 10 guesses by others, the real owner can still sign in" 200 "$(login "$E3" "$PASSWORD" 10.216.98.9)"

echo
echo "checks: $checks, findings: $findings"
[ "$findings" -eq 0 ]
