#!/usr/bin/env bash
# Roles, units and employees: what the admin screens do, with plain curl
# (the screens themselves are e2e/gaps-admin-screens.spec.ts).
#
# Roles: made with permissions, renamed, permissions replaced and added,
# names unique, a role in use or the system role can't be deleted. Units:
# made, nested, renamed, a unit can't sit under itself, a unit in use stays.
# Employees: made with a role and unit, sign in with the role's permissions
# only, emails and usernames unique, changed, turned off (sign-in refused),
# deleted. And the other organisation can't read, change, delete or reuse
# any of it. (Escalation by people who hold roles:update but aren't admins is
# in e2e/ship-isolation-curl.sh.)
#
#   Starts its own API on $PORT (default 8023) and stops it at the end.
#   Writes: roles, units and employees in the isolation fixture (tag gapsadm),
#   removed at the end (KEEP=1 keeps them).
#   Usage: bash e2e/gaps-admin-curl.sh
set -u
PORT="${PORT:-8023}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=gapsadm
IP="10.233.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
fails=0; checks=0
API_PID=""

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
error_is() {
  checks=$((checks+1))
  local got; got="$(echo "$BODY" | js "d.error" 2>/dev/null)"
  if [ "$got" = "$1" ]; then printf '  ok    %s\n' "$2"
  else fails=$((fails+1)); printf '  FAIL  %s (wanted error %s, got %s)\n' "$2" "$1" "$got"; fi
}
truthy() {
  checks=$((checks+1))
  if [ "$(echo "$BODY" | js "!!($1)")" = true ]; then printf '  ok    %s\n' "$2"
  else fails=$((fails+1)); printf '  FAIL  %s :: %s\n' "$2" "$(echo "$BODY" | head -c 500)"; fi
}
refused() { # the other organisation: 404 (403 accepted only where noted)
  checks=$((checks+1))
  if [[ "$CODE" == 404 || ( "${2:-}" == or403 && "$CODE" == 403 ) ]]; then printf '  ok    %s %s\n' "$CODE" "$1"
  else fails=$((fails+1)); printf '  LEAK  %s %s :: %s\n' "$CODE" "$1" "$(echo "$BODY" | head -c 300)"; fi
}
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }
cleanup() {
  [ "${KEEP:-}" = 1 ] || (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag "$TAG" >/dev/null 2>&1)
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT
wait_for() {
  for _ in $(seq 1 "$2"); do curl -s -o /dev/null "$1" && return 0; sleep 1; done
  echo "setup failed: $1 didn't answer"; exit 2
}

echo "start the API on :$PORT"
(cd "$API_DIR" && LOGINS_PER_MINUTE_PER_IP=1000 exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90

echo "sign in"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag "$TAG" | tail -1)"
login a "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin"
login b "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin"
A_ORG=$(echo "$FIX" | js d.A.org_id); B_ORG=$(echo "$FIX" | js d.B.org_id)
B_UNIT=$(echo "$FIX" | js d.B.unit_id)
A_UNIT=$(echo "$FIX" | js d.A.unit_id)
S=$(date +%s)
call a GET /roles/permissions; need 200 "the catalogue"
perm() { echo "$CATALOGUE" | js "d.find(p=>p.resource==='$1'&&p.action==='$2').id"; }
CATALOGUE="$BODY"
FORMS_READ=$(perm forms read); SUBS_READ=$(perm submissions read); UNITS_READ=$(perm units read); ROLES_CREATE=$(perm roles create)

echo "roles"
call a POST /roles "{\"name\":\"\",\"permission_ids\":[$FORMS_READ]}"; expect 422 "a role needs a name"
call a POST /roles "{\"name\":\"Gap reviewer $S\",\"permission_ids\":[999999999]}"; expect 404 "an unknown permission is refused"
call a POST /roles "{\"name\":\"Gap reviewer $S\",\"permission_ids\":[$FORMS_READ,$SUBS_READ]}"; expect 201 "a role with two permissions"
ROLE=$(echo "$BODY" | js d.id)
truthy "d.is_system===false && d.permissions.map(p=>p.id).sort().join()===[$FORMS_READ,$SUBS_READ].sort().join()" "  holds exactly them"
call a POST /roles "{\"name\":\"gap REVIEWER $S\",\"permission_ids\":[$FORMS_READ]}"
[[ "$CODE" == 409 ]] && { expect 409 "a name already taken (another case) is refused"; error_is roles.name_taken "  named roles.name_taken"; } \
  || { expect 201 "a name in another case is a different role"; call a DELETE "/roles/$(echo "$BODY" | js d.id)"; }
call a PATCH "/roles/$ROLE" "{\"name\":\"Gap reviewer $S renamed\"}"; expect 200 "renamed"
call a PUT "/roles/$ROLE/permissions" "{\"permission_ids\":[$FORMS_READ]}"; expect 200 "permissions replaced"
truthy "d.permissions.length===1 && d.permissions[0].id===$FORMS_READ" "  now one"
call a POST "/roles/$ROLE/permissions" "{\"permission_ids\":[$UNITS_READ]}"; expect 200 "a permission added"
truthy "d.permissions.map(p=>p.id).includes($UNITS_READ) && d.permissions.length===2" "  now two"
call a DELETE "/roles/$ROLE/permissions/$UNITS_READ"; expect 204 "one taken away"
call a GET "/roles/$ROLE"; truthy "d.permissions.length===1" "  back to one"
call a POST "/roles/$ROLE/permissions" "{\"permission_ids\":[$UNITS_READ]}"; expect 200 "  and added again"
call a GET "/roles?limit=200"
SYSTEM=$(echo "$BODY" | js "(d.items.find(r=>r.is_system)||{}).id")
truthy "d.items.some(r=>r.id===$ROLE && r.name==='Gap reviewer $S renamed')" "the list shows it"
if [ -n "$SYSTEM" ] && [ "$SYSTEM" != undefined ]; then
  call a DELETE "/roles/$SYSTEM"; expect 403 "the system role can't be deleted"; error_is roles.system_not_deletable "  named"
fi

echo "units"
call a POST /units "{\"name\":\"\",\"organisation_id\":$A_ORG}"; expect 422 "a unit needs a name"
call a POST /units "{\"name\":\"Gap region $S\",\"type\":\"department\",\"organisation_id\":$A_ORG,\"parent_unit_id\":$A_UNIT}"; expect 201 "a region under the admin's HQ"
REGION=$(echo "$BODY" | js d.id)
call a POST /units "{\"name\":\"Gap branch $S\",\"type\":\"branch\",\"organisation_id\":$A_ORG,\"parent_unit_id\":$REGION}"; expect 201 "a branch inside it"
BRANCH=$(echo "$BODY" | js d.id)
truthy "d.parent_unit_id===$REGION && d.organisation_id===$A_ORG" "  under the region"
call a PATCH "/units/$REGION" "{\"parent_unit_id\":$REGION}"; expect 400 "a unit can't sit under itself"
call a PATCH "/units/$REGION" "{\"parent_unit_id\":$BRANCH}"; expect 400 "  nor under its own child"
call a PATCH "/units/$BRANCH" "{\"name\":\"Gap branch $S renamed\"}"; expect 200 "renamed"
call a GET "/units?organisation_id=$A_ORG&limit=200"
truthy "d.items.some(u=>u.id===$BRANCH && u.name==='Gap branch $S renamed')" "the list shows it"
call a POST /units "{\"name\":\"Gap top $S\",\"organisation_id\":$A_ORG}"; expect 201 "a top-level unit, outside the admin's own"
TOP=$(echo "$BODY" | js d.id)

# the token lists the admin's descendant units as it was issued: sign in again so the new units count
login a "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin, signed in again"

echo "the units an employee can be put in (the employee dialog's list)"
call a GET "/lookups/units?scope=assignable&limit=100"; expect 200 "the admin asks for them"
truthy "d.some(u=>u.id===$REGION) && d.some(u=>u.id===$BRANCH) && d.some(u=>u.id===$A_UNIT)" "  their unit and the units under it"
truthy "!d.some(u=>u.id===$TOP)" "  not the top-level unit outside it"
call a GET "/lookups/units?limit=100"
truthy "d.some(u=>u.id===$TOP)" "  though the admin still sees it in the ordinary lookup"
call a POST /employees "{\"first_name\":\"Tia\",\"last_name\":\"Top$S\",\"username\":\"gapsadm_t_$S\",\"email\":\"gapsadm-t-$S@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$TOP}"
expect 403 "and an employee can't be put there"; error_is employees.unit_not_assigned "  named employees.unit_not_assigned"
call b GET "/lookups/units?scope=assignable&limit=100"
truthy "!d.some(u=>[$REGION,$BRANCH,$TOP,$A_UNIT].includes(u.id))" "B's list holds none of A's units"
call a DELETE "/units/$TOP"; expect 204 "the top-level unit is removed"

echo "employees"
NEW="{\"first_name\":\"Gina\",\"last_name\":\"Gap$S\",\"username\":\"gapsadm_g_$S\",\"email\":\"gapsadm-g-$S@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$BRANCH,\"role_id\":$ROLE}"
call a POST /employees "$NEW"; expect 201 "an employee with the role, in the branch"
EMP=$(echo "$BODY" | js d.id)
truthy "d.role_id===$ROLE && d.unit_id===$BRANCH && d.is_active===true" "  as asked"
truthy "!('password' in d) && !JSON.stringify(d).includes('$PASSWORD')" "  and no password comes back"
call a POST /employees "${NEW/gapsadm_g_/gapsadm_h_}"; expect 409 "the same email twice"; error_is employees.email_in_use "  named"
call a POST /employees "${NEW/gapsadm-g-/gapsadm-h-}"; expect 409 "the same username twice"; error_is employees.username_in_use "  named"
login g "gapsadm-g-$S@example.com"; expect 200 "the employee signs in"
call g GET /auth/session
truthy "JSON.stringify(d).includes('forms:read') && JSON.stringify(d).includes('units:read') && !JSON.stringify(d).includes('roles:create')" "  holding the role's permissions only"
call g GET /roles; expect 403 "  so the roles list is refused"
call g POST /roles "{\"name\":\"Mine $S\",\"permission_ids\":[$ROLES_CREATE]}"; expect 403 "  and so is making a role"
call a GET "/employees?limit=200"
truthy "d.items.some(e=>e.id===$EMP && e.unit_name==='Gap branch $S renamed')" "the list shows them in their unit"
call a DELETE "/units/$BRANCH"; expect 409 "a unit with an employee stays"; error_is units.in_use "  named units.in_use"
call a DELETE "/roles/$ROLE"; expect 409 "a role someone holds stays"; error_is roles.in_use "  named roles.in_use"
call a PATCH "/employees/$EMP" "{\"last_name\":\"Gap$S changed\",\"unit_id\":$REGION}"; expect 200 "changed and moved"
truthy "d.unit_id===$REGION && d.last_name==='Gap$S changed'" "  as asked"
call a PATCH "/employees/$EMP" '{"is_active":false}'; expect 200 "turned off"
login g2 "gapsadm-g-$S@example.com"; expect 403 "  can't sign in any more"; error_is auth.account_disabled "  named auth.account_disabled"
call a PATCH "/employees/$EMP" '{"is_active":true}'; expect 200 "turned on again"
login g3 "gapsadm-g-$S@example.com"; expect 200 "  signs in again"

echo "the other organisation"
call b GET "/roles/$ROLE"; refused "B can't read A's role"
call b PATCH "/roles/$ROLE" '{"name":"taken"}'; refused "  nor rename it"
call b PUT "/roles/$ROLE/permissions" "{\"permission_ids\":[$FORMS_READ]}"; refused "  nor change its permissions"
call b DELETE "/roles/$ROLE"; refused "  nor delete it"
call b GET "/roles?limit=200"; truthy "!d.items.some(r=>r.id===$ROLE)" "  nor list it"
call b GET "/units/$BRANCH"; refused "B can't read A's unit"
call b PATCH "/units/$BRANCH" '{"name":"taken"}'; refused "  nor rename it"
call b DELETE "/units/$REGION"; refused "  nor delete it"
call b POST /units "{\"name\":\"Into A $S\",\"organisation_id\":$A_ORG}"; refused "  nor make a unit in A" or403
call b POST /units "{\"name\":\"Under A $S\",\"organisation_id\":$B_ORG,\"parent_unit_id\":$REGION}"
checks=$((checks+1)); if [[ "$CODE" == 400 || "$CODE" == 404 || "$CODE" == 422 ]]; then echo "  ok    $CODE  nor put its own unit under A's"; else fails=$((fails+1)); echo "  LEAK  $CODE B's unit under A's :: $BODY"; fi
call b GET "/units?organisation_id=$A_ORG&limit=200"
checks=$((checks+1)); if [[ "$CODE" == 403 || "$CODE" == 404 ]] || [ "$(echo "$BODY" | js "!d.items.some(u=>u.id===$REGION||u.id===$BRANCH)")" = true ]; then echo "  ok    $CODE  nor list A's units"; else fails=$((fails+1)); echo "  LEAK  $CODE B lists A's units :: $(echo "$BODY" | head -c 300)"; fi
call b GET "/employees/$EMP"; refused "B can't read A's employee"
call b PATCH "/employees/$EMP" '{"is_active":false}'; refused "  nor turn them off"
call b DELETE "/employees/$EMP"; refused "  nor delete them"
call b GET "/employees?limit=200"; truthy "!d.items.some(e=>e.id===$EMP)" "  nor list them"
call b POST /employees "{\"first_name\":\"Bo\",\"last_name\":\"B$S\",\"username\":\"gapsadm_b_$S\",\"email\":\"gapsadm-b-$S@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$B_UNIT,\"role_id\":$ROLE}"
checks=$((checks+1)); if [[ "$CODE" == 400 || "$CODE" == 403 || "$CODE" == 404 || "$CODE" == 422 ]]; then echo "  ok    $CODE  nor give its employee A's role"; else fails=$((fails+1)); echo "  LEAK  $CODE B's employee got A's role :: $BODY"; fi
call b POST /employees "{\"first_name\":\"Bo\",\"last_name\":\"B$S\",\"username\":\"gapsadm_c_$S\",\"email\":\"gapsadm-c-$S@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$BRANCH}"
checks=$((checks+1)); if [[ "$CODE" == 400 || "$CODE" == 403 || "$CODE" == 404 || "$CODE" == 422 ]]; then echo "  ok    $CODE  nor put its employee in A's unit"; else fails=$((fails+1)); echo "  LEAK  $CODE B's employee in A's unit :: $BODY"; fi
call a GET "/employees/$EMP"; truthy "d.is_active===true" "A's employee is still on"

echo "deleting"
call a DELETE "/employees/$EMP"; expect 204 "the employee is deleted"
call a GET "/employees/$EMP"; expect 404 "  and gone"
login g4 "gapsadm-g-$S@example.com"; expect 401 "  and can't sign in"
call a DELETE "/units/$BRANCH"; expect 204 "the empty branch is deleted"
call a DELETE "/units/$REGION"; expect 204 "  then its region"
call a DELETE "/roles/$ROLE"; expect 204 "the role nobody holds is deleted"
call a GET "/roles/$ROLE"; expect 404 "  and gone"

echo
echo "$checks checks, $fails failed"
[ "$fails" -eq 0 ]
