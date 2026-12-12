#!/usr/bin/env bash
# Password reset, change and the admin's "send a reset link" with plain curl.
#
# Checks: "forgot password" answers the same for known and unknown emails
# (and never leaks through limits); the emailed link sets a new password once,
# ends every session and dies; bad, expired-looking and foreign tokens are
# refused; change keeps this session and ends the others, counts wrong
# current passwords; the admin's link needs employees:update, stays inside the
# organisation (404 across, 401 signed out, 403 without the permission) and
# never shows the link to the admin; the other organisation can't reach any of
# it. The emailed link is read the only way a test can: the newest queued
# delivery (scripts.py password-reset:link). No backdoor in the API.
#
#   cx-api must be running on $API (default :8000) with EMAIL_PROVIDERS=log and
#   LOGINS_PER_MINUTE_PER_IP high enough. Writes: two throwaway organisations
#   (tag pwreset) and an employee in each, removed at the end (KEEP=1 keeps).
#   Usage: API=http://localhost:8004 bash e2e/password-reset-curl.sh
set -u
API="${API:-http://localhost:8000}"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=pwreset
IP="10.217.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
S=$(date +%s)
fails=0; checks=0

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
# call JAR METHOD PATH [JSON]: JAR "-" sends no cookies. Sets CODE and BODY.
call() {
  local jar="$1" method="$2" path="$3"
  local args=(-s -X "$method" -w $'\n%{http_code}' -H "X-Forwarded-For: ${CALL_IP:-$IP}" -H "Accept-Language: ${LANG_HDR:-en}")
  [ "$jar" != - ] && args+=(-b "$TMP/$jar" -c "$TMP/$jar")
  if [ $# -ge 4 ]; then
    printf '%s' "$4" > "$TMP/body.json"
    args+=(-H 'Content-Type: application/json' --data-binary "@$TMP/body.json")
  fi
  local out; out="$(curl "${args[@]}" "$API$path")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
login() { # JAR EMAIL PASSWORD -> CODE
  rm -f "$TMP/$1"
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -H "X-Forwarded-For: $IP" -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"$3\"}" "$API/auth/employee/login")"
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
check() { # DESCRIPTION CONDITION(0 = true)
  checks=$((checks+1))
  if [ "$2" = 0 ]; then printf '  ok    %s\n' "$1"
  else fails=$((fails+1)); printf '  FAIL  %s\n' "$1"; fi
}
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }
cleanup() {
  [ "${KEEP:-}" = 1 ] || (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag "$TAG" >/dev/null 2>&1)
  rm -rf "$TMP"
}
trap cleanup EXIT

# the newest emailed link for ADDRESS; prints it, or nothing
latest_link() { (cd "$API_DIR" && PYTHONUTF8=1 "$PY" scripts.py password-reset:link "$1" 2>/dev/null | tail -1 | tr -d '\r'); }
# wait_link ADDRESS PREVIOUS: waits (the email is queued after the answer) until a link other than PREVIOUS exists
wait_link() {
  LINK=""
  for _ in $(seq 1 20); do
    LINK="$(latest_link "$1")"
    [ -n "$LINK" ] && [ "$LINK" != "${2:-}" ] && return 0
    sleep 1
  done
  LINK=""; return 1
}
token_of() { echo "${1#*token=}"; }

echo "fixture"
FX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag "$TAG" | tail -1)"
A_EMAIL="$(echo "$FX" | js d.A.email)"; B_EMAIL="$(echo "$FX" | js d.B.email)"
A_UNIT=$(echo "$FX" | js d.A.unit_id); B_UNIT=$(echo "$FX" | js d.B.unit_id)
login a "$A_EMAIL" "$PASSWORD"; need 200 "A's admin"
login b "$B_EMAIL" "$PASSWORD"; need 200 "B's admin"
E_EMAIL="pwreset-e-$S@example.com"; F_EMAIL="pwreset-f-$S@example.com"
call a POST /employees "{\"first_name\":\"Mona\",\"last_name\":\"Reset\",\"username\":\"pwreset_e_$S\",\"email\":\"$E_EMAIL\",\"password\":\"secret123\",\"unit_id\":$A_UNIT}"
need 201 "employee in A"; E_ID=$(echo "$BODY" | js d.id)
call b POST /employees "{\"first_name\":\"Omar\",\"last_name\":\"Other\",\"username\":\"pwreset_f_$S\",\"email\":\"$F_EMAIL\",\"password\":\"secret123\",\"unit_id\":$B_UNIT}"
need 201 "employee in B"; F_ID=$(echo "$BODY" | js d.id)
OLDPW=secret123

echo "forgot password says the same whoever asks"
call - POST /passwords/forgot "{\"email\":\"$E_EMAIL\"}"; expect 202 "a real account"; KNOWN="$BODY"
call - POST /passwords/forgot "{\"email\":\"nobody-$S@example.com\"}"; expect 202 "an unknown email"
check "  the two answers are identical" "$([ "$KNOWN" = "$BODY" ] && echo 0 || echo 1)"
call - POST /passwords/forgot '{"email":"not-an-email"}'; expect 422 "a malformed email is a plain validation error"
wait_link "$E_EMAIL" ""; check "  the account gets a link by email" "$([ -n "$LINK" ] && echo 0 || echo 1)"
LINK1="$LINK"
check "  none is queued for the unknown email" "$([ -z "$(latest_link "nobody-$S@example.com")" ] && echo 0 || echo 1)"
case "$LINK1" in */reset-password?token=*) r=0;; *) r=1;; esac
check "  the link is <APP_URL>/reset-password?token=..." "$r"

echo "an access token or a made-up token is no reset token"
login e1 "$E_EMAIL" "$OLDPW"; need 200 "employee signs in (session 1)"
login e2 "$E_EMAIL" "$OLDPW"; need 200 "employee signs in (session 2)"
ACCESS="$(grep -E 'access_token' "$TMP/e1" | awk '{print $NF}' | head -1)"
call - POST /passwords/reset "{\"token\":\"$ACCESS\",\"password\":\"Another-pw-1\"}"; expect 400 "an access token"
truthy "d.error==='passwords.invalid_token'" "  with the catalogue code"
call - POST /passwords/reset '{"token":"abc.def","password":"Another-pw-1"}'; expect 400 "a made-up token"
TOKEN1="$(token_of "$LINK1")"
call - POST /passwords/reset "{\"token\":\"${TOKEN1}x\",\"password\":\"Another-pw-1\"}"; expect 400 "a token with a changed signature"
LANG_HDR=ar call - POST /passwords/reset '{"token":"abc.def","password":"Another-pw-1"}'; expect 400 "in Arabic"
truthy "/[؀-ۿ]/.test(d.detail)" "  the message is in Arabic"
call - POST /passwords/reset "{\"token\":\"$TOKEN1\",\"password\":\"abc\"}"; expect 422 "a too short password"
truthy "d.error==='passwords.too_short'" "  with its code"
login e3 "$E_EMAIL" "$OLDPW"; expect 200 "the old password still works after those refusals"

echo "reset with the emailed link"
NEWPW="Brand-new-pw-$S"
call - POST /passwords/reset "{\"token\":\"$TOKEN1\",\"password\":\"$NEWPW\"}"; expect 200 "the new password is set"
truthy "d.ok===true&&d.revoked>=2" "  the account's sessions were ended"
login x "$E_EMAIL" "$OLDPW"; expect 401 "the old password no longer signs in"
login x "$E_EMAIL" "$NEWPW"; expect 200 "the new one does"
call e1 GET /auth/session; expect 401 "session 1 died with the reset"
call e2 GET /auth/session; expect 401 "session 2 died with the reset"
call - POST /passwords/reset "{\"token\":\"$TOKEN1\",\"password\":\"Third-pw-$S\"}"; expect 400 "the same link again is refused (single use)"
login x "$E_EMAIL" "$NEWPW"; expect 200 "and the password is unchanged"

echo "change password"
login c1 "$E_EMAIL" "$NEWPW"; need 200 "session A"
login c2 "$E_EMAIL" "$NEWPW"; need 200 "session B"
call - POST /passwords/change "{\"current_password\":\"$NEWPW\",\"new_password\":\"Changed-pw-$S\"}"; expect 401 "signed out"
call c1 POST /passwords/change "{\"current_password\":\"wrong-one\",\"new_password\":\"Changed-pw-$S\"}"; expect 400 "a wrong current password"
truthy "d.error==='passwords.wrong_current'" "  with its code"
call c1 POST /passwords/change "{\"current_password\":\"$NEWPW\",\"new_password\":\"$NEWPW\"}"; expect 400 "the same password again"
call c1 POST /passwords/change "{\"current_password\":\"$NEWPW\",\"new_password\":\"abc\"}"; expect 422 "a too short one"
call c1 POST /passwords/change "{\"current_password\":\"$NEWPW\",\"new_password\":\"Changed-pw-$S\"}"; expect 200 "changed"
truthy "d.revoked>=1" "  other sessions ended"
call c1 GET /auth/session; expect 200 "this session goes on"
call c2 GET /auth/session; expect 401 "the other session died"
login x "$E_EMAIL" "$NEWPW"; expect 401 "the previous password is gone"
login x "$E_EMAIL" "Changed-pw-$S"; expect 200 "the changed one signs in"
CURRENT="Changed-pw-$S"

echo "the admin's reset link"
call - POST "/passwords/employees/$E_ID/reset-link"; expect 401 "signed out"
call b POST "/passwords/employees/$E_ID/reset-link"; expect 404 "B's admin on A's employee"
call a POST "/passwords/employees/$F_ID/reset-link"; expect 404 "A's admin on B's employee"
call a POST "/passwords/employees/99999999/reset-link"; expect 404 "an id nobody has"
login x "$E_EMAIL" "$CURRENT"; expect 200 "(A's employee still signs in, nothing changed)"
call x POST "/passwords/employees/$E_ID/reset-link"; expect 403 "an employee without employees:update"
LINK_BEFORE="$(latest_link "$E_EMAIL")"
call a POST "/passwords/employees/$E_ID/reset-link"; expect 200 "A's admin sends it"
check "  the answer holds no link" "$(echo "$BODY" | grep -qi 'token\|reset-password' && echo 1 || echo 0)"
wait_link "$E_EMAIL" "$LINK_BEFORE"; check "  the employee is emailed a new link" "$([ -n "$LINK" ] && echo 0 || echo 1)"
LINK2="$LINK"
call - POST /passwords/reset "{\"token\":\"$(token_of "$LINK2")\",\"password\":\"Admin-sent-pw-$S\"}"; expect 200 "the link works"
login x "$E_EMAIL" "Admin-sent-pw-$S"; expect 200 "the employee signs in with it"
call a PATCH "/employees/$E_ID" '{"is_active":false}'; need 200 "A's admin disables the employee"
call a POST "/passwords/employees/$E_ID/reset-link"; expect 409 "no link for a disabled account"
call - POST /passwords/forgot "{\"email\":\"$E_EMAIL\"}"; expect 202 "forgot for a disabled account looks the same"
LINK_D="$(latest_link "$E_EMAIL")"
check "  and queues nothing" "$([ "$LINK_D" = "$LINK2" ] && echo 0 || echo 1)"

echo "a link dies when the account is disabled"
call a PATCH "/employees/$E_ID" '{"is_active":true}'; need 200 "re-enabled"
LB="$(latest_link "$E_EMAIL")"
call a POST "/passwords/employees/$E_ID/reset-link"; expect 200 "a new link"
wait_link "$E_EMAIL" "$LB"; LINK3="$LINK"
call a PATCH "/employees/$E_ID" '{"is_active":false}'; need 200 "disabled again"
call - POST /passwords/reset "{\"token\":\"$(token_of "$LINK3")\",\"password\":\"Late-pw-$S\"}"; expect 400 "its link is refused"
call a PATCH "/employees/$E_ID" '{"is_active":true}'; need 200 "re-enabled"
call a POST "/passwords/employees/$E_ID/reset-link"; expect 200 "a fresh link"
wait_link "$E_EMAIL" "$LINK3"
call - POST /passwords/reset "{\"token\":\"$(token_of "$LINK")\",\"password\":\"Late-pw-$S\"}"; expect 200 "the fresh link works"

echo "B's employee is untouched by all this"
login x "$F_EMAIL" "$OLDPW"; expect 200 "B's employee still has the old password"

echo "limits"
for i in 1 2 3 4; do call - POST /passwords/forgot "{\"email\":\"pwreset-lim-$S@example.com\"}"; done
expect 202 "the 4th ask for one email still answers 202"
CALL_IP="10.218.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
last=0
for i in $(seq 1 22); do
  call - POST /passwords/forgot "{\"email\":\"pwreset-ip-$i-$S@example.com\"}"
  [ "$CODE" = 429 ] && { last=$i; break; }
done
check "  one IP asking again and again is refused (429) after $((last-1)) asks" "$([ "$last" -ge 15 ] && echo 0 || echo 1)"
unset CALL_IP
login w "$E_EMAIL" "Late-pw-$S"; need 200 "a session for the wrong-password limit"
for i in 1 2 3 4 5; do call w POST /passwords/change "{\"current_password\":\"wrong-$i\",\"new_password\":\"Zed-pw-$S\"}"; done
call w POST /passwords/change "{\"current_password\":\"Late-pw-$S\",\"new_password\":\"Zed-pw-$S\"}"; expect 429 "after 5 wrong current passwords even the right one waits"
login x "$E_EMAIL" "Late-pw-$S"; expect 200 "(and the password is unchanged)"

echo "$fails failure(s) in $checks checks"
[ "$fails" = 0 ]
