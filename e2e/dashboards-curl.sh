#!/usr/bin/env bash
# Dashboards on form data (E3.8) with plain curl, against the real database and
# an API signed in as cx_app and cx_system. Needs the 5c6d7e8f9a0b migration.
#
# Two throwaway organisations (tag dbcurl). In A: units with sub-units and two
# branches, an admin, a manager of one unit (submissions:read), an editor of
# another (submissions:read, dashboards:update), a colleague with every
# dashboards permission and no submissions permission, a form's creator without
# submissions:read, and five people who answer. Forms: one with every chartable
# question and some that can't be charted, an exam with an attempt policy, an
# anonymous form and the creator's own. Their responses are backdated to known
# moments (the organisation's calendar is UTC+4, so one is a minute either side
# of its midnight). Then:
#   - exact numbers: counts, aggregates, multiple choice, two dimensions, every
#     bucket, "na", unanswered, score, the attempt policies, and the totals of
#     /results/overview and /results/summary
#   - every filter operator, global filters, sorting, limits
#   - the query timeout, on a second API started with DASHBOARD_QUERY_TIMEOUT_MS=1
#   - ready-made dashboards, every widget of them
#   - dashboards and saved queries: saving, If-Match, a deleted form, an ended
#     subscription, the audit log
#   - attacks: organisation B on A's data, each person on what they may not see,
#     the anonymous sender's unit, text answers, SQL injection strings, and the
#     database asked directly as cx_app
#
# Needs both roles' URLs: from cx-api/db-roles/.env (scripts.py db:roles) if
# it's there, or else from cx-api/.env.
# Starts its own cx-api on $PORT (default 8040), and a second one on $PORT2
# (default 8041) for the timeout, and stops them at the end.
# Writes: the two organisations of the isolation fixture and everything in
# them, removed at the end (KEEP=1 keeps them). platform@acme.com ends and
# restores A's subscription.
# Makes up to 300 chart queries a minute from one person, the API's limit. A
# ready-made dashboard counts as one of them. This script is far slower than that:
# each request takes a few tenths of a second, and none is sent beside another by
# the same person.
#   Usage: bash e2e/dashboards-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/dashboards-curl.sh remove     after a KEEP=1 run
set -u
PORT="${PORT:-8040}"
PORT2="${PORT2:-8041}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=dbcurl
NET="10.238.$((RANDOM % 250 + 1))"
IP="$NET.1"
API_PID=""; API2_PID=""; A_ORG=""; B_ORG=""; LN=0
declare -A ID E

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
get() { printf '%s' "$BODY" | js "$1"; }
login() { # login JAR EMAIL [PASSWORD]   (each from an address of its own: logins are limited per address)
  LN=$((LN+1))
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -H "X-Forwarded-For: $NET.$((100 + LN % 150))" -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"${3:-$PASSWORD}\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# call JAR METHOD PATH [JSON] [extra curl args...]; JAR "-" is nobody signed in
call() {
  local jar="$1" method="$2" path="$3" body="$TMP/body.$BASHPID"; shift 3
  local args=(-s -X "$method" -w $'\n%{http_code}' -H "X-Forwarded-For: $IP")
  [ "$jar" != - ] && args+=(-b "$TMP/$jar")
  if [ $# -ge 1 ] && [ -n "$1" ]; then
    printf '%s' "$1" > "$body"
    args+=(-H 'Content-Type: application/json' --data-binary "@$body")
  fi
  [ $# -ge 1 ] && shift
  local out status; out="$(curl "${args[@]}" "$@" "$API$path")"; status=$?
  if [ "$method" = GET ] && lost "$status" "${out##*$'\n'}" "$path"; then
    printf '  again GET %s: the connection was lost\n' "$path"
    out="$(curl "${args[@]}" "$@" "$API$path")"
  fi
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# lost CURL_STATUS CODE PATH: a GET worth one more try (no answer, or the database hung up on it)
lost() {
  [ "$1" != 0 ] && return 0
  [ "$2" = 500 ] || return 1
  sleep 1
  awk -v request="$IP:0 - \"GET $3 HTTP/1.1\" 500" '
    index($0, request) { mine = 1; errors = hit = 0; next }
    /Exception in ASGI application/ { errors++ }
    mine && errors == 1 && /server closed the connection unexpectedly/ { hit = 1 }
    END { exit !hit }' "$TMP/api.log"
}
pass() { echo ok >> "$TMP/tally.$BASHPID"; printf '  ok    %s\n' "$1"; }
bad() { echo FAIL >> "$TMP/tally.$BASHPID"; printf '  FAIL  %s\n' "$1"; }
stop() { echo "setup failed: $1"; exit 2; }
expect() { # expect STATUS WHAT
  if [ "$CODE" = "$1" ]; then pass "$CODE $2"
  else bad "$CODE (wanted $1) $2 :: $(echo "$BODY" | head -c 300)"; fi
}
refused() { # refused STATUS ERROR_CODE WHAT
  if [ "$CODE" = "$1" ] && [ "$(get d.error 2>/dev/null)" = "$2" ]; then pass "$CODE $2: $3"
  else bad "$CODE (wanted $1 $2) $3 :: $(echo "$BODY" | head -c 300)"; fi
}
truthy() {
  if [ "$(printf '%s' "$BODY" | js "!!($1)" 2>/dev/null)" = true ]; then pass "$2"
  else bad "$2 :: $(echo "$BODY" | head -c 500)"; fi
}
same() { if [ "$1" = "$2" ]; then pass "$3"; else bad "$3 :: got \"$(echo "$1" | head -c 300)\", wanted \"$(echo "$2" | head -c 300)\""; fi; }
need() { [ "$CODE" = "$1" ] || stop "$2 -> $CODE $BODY"; }
api_py() { (cd "$API_DIR" && PYTHONUTF8=1 "$PY" "$@"); }

# --- cleanup -------------------------------------------------------------------------------

remove_all() {
  # the dashboard tables go with their organisation; this makes sure of it before the fixture is removed
  api_py - "$TAG" <<'PYEOF' || return 1
import sys
from sqlalchemy import bindparam, text
from db import system_session
from scripts import _e2e_isolation_names

names = list(_e2e_isolation_names(sys.argv[1]).values())
with system_session() as db:
    for table in ("dashboards", "saved_queries", "data_sources"):
        db.execute(
            text(f"DELETE FROM {table} WHERE organisation_id IN (SELECT id FROM organisations WHERE name IN :n)")
            .bindparams(bindparam("n", expanding=True)), {"n": names},
        )
    db.commit()
PYEOF
  api_py scripts.py e2e:isolation --remove --tag "$TAG"
}
cleanup() {
  local status=$?
  if [ -n "$A_ORG" ]; then
    # A's subscription is put back whatever happened
    if [ -f "$TMP/plat" ]; then
      curl -s -o /dev/null -X PATCH -b "$TMP/plat" -H 'Content-Type: application/json' -H "X-Forwarded-For: $IP" \
        -d '{"subscription_end":null}' "$API/organisations/$A_ORG"
    fi
    if [ "${KEEP:-}" = 1 ]; then
      echo "kept: remove them with  bash e2e/dashboards-curl.sh remove"
    elif ! remove_all > "$TMP/remove.log" 2>&1; then
      echo "  FAIL  the two test organisations are still in the database: $(tail -3 "$TMP/remove.log" | head -c 600)"
      echo "        bash e2e/dashboards-curl.sh remove"
      status=1
    fi
  fi
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null
  [ -n "$API2_PID" ] && kill "$API2_PID" 2>/dev/null
  rm -rf "$TMP"
  exit "$status"
}
wait_for() { # wait_for URL SECONDS
  for _ in $(seq 1 "$2"); do curl -s -o /dev/null "$1" && return 0; sleep 1; done
  stop "$1 didn't answer :: $(tail -5 "$TMP/api.log" 2>/dev/null)"
}

echo "which roles"
if [ -f "$API_DIR/db-roles/.env" ]; then
  for name in DATABASE_URL SYSTEM_DATABASE_URL; do
    export "$name=$(sed -n "s/^$name=//p" "$API_DIR/db-roles/.env" | tr -d '\r')"
  done
fi
if [ "${1:-}" = remove ]; then
  remove_all; status=$?; rm -rf "$TMP"; exit $status
fi
WHO="$(api_py -c "
from sqlalchemy import text
from db import engine, system_engine
for each in (engine, system_engine):
    with each.connect() as connection:
        print(connection.execute(text('select current_user')).scalar())" 2>/dev/null | tr -d '\r' | tr '\n' ' ')"
[ "$WHO" = "cx_app cx_system " ] || stop "the API would sign in as '${WHO% }', not as cx_app and cx_system (scripts.py db:roles)"

echo "start the API and the fixture"
curl -s -o /dev/null --max-time 5 "$API/docs" && stop "something already answers at $API"
curl -s -o /dev/null --max-time 5 "http://localhost:$PORT2/docs" && stop "something already answers at port $PORT2"
trap cleanup EXIT
(cd "$API_DIR" && exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
FIX="$(api_py scripts.py e2e:isolation --tag "$TAG" 2>"$TMP/fixture.log" | tail -1)"
A_ORG=$(echo "$FIX" | js d.A.org_id 2>/dev/null); B_ORG=$(echo "$FIX" | js d.B.org_id 2>/dev/null)
[[ "$A_ORG" =~ ^[0-9]+$ && "$B_ORG" =~ ^[0-9]+$ ]] || { A_ORG=""; stop "no fixture (after a KEEP=1 run, use 'remove' first) :: $(tail -3 "$TMP/fixture.log" | head -c 600)"; }
A_UNIT=$(echo "$FIX" | js d.A.unit_id); B_UNIT=$(echo "$FIX" | js d.B.unit_id)
wait_for "$API/docs" 90
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in"
login B "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin signs in"
echo "  A is organisation $A_ORG, B is $B_ORG"

S=$(date +%s)
SECRET="Zanzibar$S"     # in names only A's data holds
QTXT="Zq$S"             # in every question's text
TTXT="Tt$S"             # in titles and descriptions
VTXT="Vv$S"             # in filter labels and filter values

# --- helpers for documents -----------------------------------------------------------------

CNT='[{"name":"n","agg":"count"}]'
M() { printf '{"name":"%s","agg":"%s"%s}' "$3" "$1" "${2:+,\"field\":\"$2\"}"; }   # M AGG FIELD NAME
D() { printf '{"field":"%s"%s}' "$1" "${2:+,\"bucket\":\"$2\"}"; }                    # D FIELD [BUCKET]
QI() { printf '{"source":{"type":"form","form_id":%s},"measures":%s,"dimensions":%s%s}' "$1" "$2" "${3:-[]}" "${4:+,$4}"; }
Q() { printf '{"query":%s%s}' "$(QI "$1" "$2" "${3:-[]}" "${4:-}")" "${5:+,\"filters\":$5}"; }   # Q FORM MEASURES [DIMS] [EXTRA QUERY FIELDS] [GLOBAL FILTERS]
chart() { printf '{"schema":"chart/1.0","type":"%s","title":"%s","query":%s}' "$1" "$2" "$(QI "$3" "$4" "${5:-[]}" "${6:-}")"; }   # chart TYPE TITLE FORM MEASURES [DIMS] [EXTRA]
widget() { printf '{"id":"%s","x":%s,"y":%s,"w":%s,"h":%s,"chart":%s}' "$1" "$2" "$3" "$4" "$5" "$6"; }
dash() { printf '{"name":"%s","visibility":"data","definition":{"schema":"dashboard/1.0","widgets":[%s],"filters":[%s]}}' "$1" "$2" "${3:-}"; }
dq() { call "$1" POST /dashboards/query "$2"; }   # dq JAR REQUEST
# the rows as they are, in order / in any order
rows_are() { same "$(printf '%s' "$BODY" | js 'JSON.stringify(d.rows)' 2>/dev/null)" "$(printf '%s' "$1" | js 'JSON.stringify(d)')" "$2"; }
rows_set() { same "$(printf '%s' "$BODY" | js 'JSON.stringify(d.rows.map(r=>JSON.stringify(r)).sort())' 2>/dev/null)" "$(printf '%s' "$1" | js 'JSON.stringify(d.map(r=>JSON.stringify(r)).sort())')" "$2"; }
# all of a form's responses counted under a rule: rule RULE_JSON WANT WHAT
rule() { dq A "$(Q "$F" "$CNT" '[]' "\"filters\":$1")"; rows_are "[{\"n\":$2}]" "rule $3: $2"; }

mkform() { # mkform JAR PREFIX JSON: ID[PREFIX] and ID[PREFIX.key] for each question
  call "$1" POST /forms "$3"; need 201 "form $2"
  ID[$2]=$(get d.id)
  local pair
  for pair in $(get "d.fields.map(f=>f.key+'='+f.id).join(' ')"); do ID[$2.${pair%%=*}]=${pair#*=}; done
}
ans() { # ans PREFIX key value_json key value_json ...: the answers of a form, by field id
  local prefix="$1" out=""; shift
  while [ $# -ge 2 ]; do out+="${out:+,}\"${ID[$prefix.$1]}\":$2"; shift 2; done
  printf '{%s}' "$out"
}
respond() { # respond JAR FORM ANSWERS [EXTRA START FIELDS]: SID is the response
  call "$1" POST /submissions/start "{\"form_id\":${ID[$2]}${4:+,$4}}"; need 201 "$1 starts $2"
  SID=$(get d.id)
  call "$1" POST "/submissions/$SID/submit" "{\"answers\":$3}"; need 200 "$1 submits to $2"
}

# --- the permission catalogue, the calendar, the units, the roles and the people ---------------

echo "setup: the catalogue, the calendar, units and people"
call A GET /roles/permissions; need 200 "the permission catalogue"; PERMS="$BODY"
printf '%s' "$PERMS" | js "d.some(p=>p.resource==='dashboards'&&p.action==='read')" | grep -q true \
  || stop "no dashboards:read in the catalogue (is 5c6d7e8f9a0b applied?)"
perm_ids() { # perm_ids resource:action ...
  local want="$*" ids
  ids="$(printf '%s' "$PERMS" | js "d.filter(p=>'$want'.split(' ').includes(p.resource+':'+p.action)).map(p=>p.id).join(',')")"
  [ "$(echo "$ids" | tr ',' '\n' | grep -c .)" = "$#" ] || stop "a permission of '$want' isn't in the catalogue"
  echo "$ids"
}
role() { # role NAME PERMISSIONS...: ROLE_ID
  local name="$1"; shift
  call A POST /roles "{\"name\":\"$name $S\",\"permission_ids\":[$(perm_ids "$@")]}"; need 201 "role $name"; ROLE_ID=$(get d.id)
}
# the organisation's calendar: Dubai, UTC+4 all year, so its midnight is 20:00 UTC
call A PUT /business-calendar '{"timezone":"Asia/Dubai","weekend_days":[5,6],"work_start":"09:00","work_end":"17:00","holidays":[]}'; need 200 "A's calendar"

unit() { # unit KEY NAME TYPE PARENT
  call A POST /units "{\"name\":\"$2 $S\",\"organisation_id\":$A_ORG,\"type\":\"$3\",\"parent_unit_id\":$4}"; need 201 "unit $2"
  ID[u.$1]=$(get d.id)
}
unit north "Un-North" department "$A_UNIT"
unit n1 "Un-North1" team "${ID[u.north]}"
unit n2 "Un-North2" team "${ID[u.north]}"
unit south "Un-South" department "$A_UNIT"
unit bay "Un-Bay" branch "${ID[u.n1]}"
unit port "Un-Port" branch "${ID[u.south]}"
# the token lists the units under the admin's own, so it is read again
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in again"
UN=${ID[u.north]}; UN1=${ID[u.n1]}; UN2=${ID[u.n2]}; US=${ID[u.south]}; UBAY=${ID[u.bay]}; UPORT=${ID[u.port]}

role submitter forms:read; R_SUB=$ROLE_ID
role manager submissions:read dashboards:read; R_MGR=$ROLE_ID
role editor submissions:read dashboards:read dashboards:update; R_ED=$ROLE_ID
role colleague dashboards:read dashboards:update dashboards:delete; R_COL=$ROLE_ID
role creator forms:read forms:create forms:update dashboards:read dashboards:update dashboards:delete; R_CRE=$ROLE_ID

person() { # person KEY UNIT ROLE
  call A POST /employees "{\"first_name\":\"P$1\",\"last_name\":\"$SECRET\",\"username\":\"db_$1_$S\",\"email\":\"db-$1-$S@example.com\",\"password\":\"secret123\",\"unit_id\":$2,\"role_id\":$3}"
  need 201 "A's $1"; E[$1]=$(get d.id)
  login "$1" "db-$1-$S@example.com" secret123; need 200 "$1 signs in"
}
# they answer in the units: Sub-units of North, a branch under one and one under South
person n1 "$UN1" "$R_SUB"; person n2 "$UN2" "$R_SUB"; person bay "$UBAY" "$R_SUB"
person s "$US" "$R_SUB"; person port "$UPORT" "$R_SUB"
# the manager of North (and so of the units under it), the editor of South
person mgr "$UN" "$R_MGR"; person ed "$US" "$R_ED"
person col "$A_UNIT" "$R_COL"; person cre "$A_UNIT" "$R_CRE"
login plat platform@acme.com; need 200 "platform signs in"

# --- forms and responses -------------------------------------------------------------------

echo "setup: forms and responses"
mkform A F1 "{\"name\":\"All $SECRET\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],
 \"settings\":{\"subject\":{\"employee\":\"optional\",\"unit\":\"optional\"}},\"fields\":[
 {\"key\":\"q_color\",\"question\":\"Colour $QTXT\",\"type\":\"single_choice\",\"options\":[\"Red\",\"Green\",\"Blue\"],\"config\":{\"allow_other\":true},\"order\":0},
 {\"key\":\"q_tags\",\"question\":\"Tags $QTXT\",\"type\":\"multi_choice\",\"options\":[\"A\",\"B\",\"C\"],\"order\":1},
 {\"key\":\"q_drop\",\"question\":\"Drop $QTXT\",\"type\":\"dropdown\",\"options\":[\"X\",\"Y\"],\"order\":2},
 {\"key\":\"q_yes\",\"question\":\"Yes $QTXT\",\"type\":\"boolean\",\"order\":3},
 {\"key\":\"q_when\",\"question\":\"When $QTXT\",\"type\":\"date\",\"order\":4},
 {\"key\":\"q_scale\",\"question\":\"Scale $QTXT\",\"type\":\"scale\",\"config\":{\"min\":1,\"max\":5,\"allow_na\":true},\"order\":5},
 {\"key\":\"q_nps\",\"question\":\"Nps $QTXT\",\"type\":\"nps\",\"order\":6},
 {\"key\":\"q_rate\",\"question\":\"Rate $QTXT\",\"type\":\"rating\",\"order\":7},
 {\"key\":\"q_num\",\"question\":\"Number $QTXT\",\"type\":\"number\",\"order\":8},
 {\"key\":\"q_cash\",\"question\":\"Cash $QTXT\",\"type\":\"currency\",\"order\":9},
 {\"key\":\"q_slide\",\"question\":\"Slide $QTXT\",\"type\":\"slider\",\"order\":10},
 {\"key\":\"q_country\",\"question\":\"Country $QTXT\",\"type\":\"lookup\",\"config\":{\"source\":\"country\"},\"order\":11},
 {\"key\":\"q_note\",\"question\":\"Note $QTXT\",\"type\":\"text\",\"order\":12},
 {\"key\":\"q_mail\",\"question\":\"Mail $QTXT\",\"type\":\"email\",\"order\":13}]}"
F1=${ID[F1]}

# the answers, by key; the moment they were given (UTC), and the day in Dubai
WHEN=()
subject() { [ "$1" = - ] && echo "" || echo "\"subject_employee_id\":${E[$1]}"; }
r_() { # r_ JAR WHEN ABOUT key value ...
  local jar="$1" when="$2" about="$3"; shift 3
  respond "$jar" F1 "$(ans F1 "$@")" "$(subject "$about")"
  WHEN+=("$SID=$when")
}
#  R1  Dubai 03-10 14:00
r_ n1 2026-03-10T10:00:00Z n1 q_color '"Red"' q_tags '["A","B"]' q_drop '"X"' q_yes true q_when '"2026-01-05"' q_scale 5 q_nps 10 q_rate 4 q_num 10 q_cash 100 q_slide 20 q_country '"OM"' q_note '"hello"' q_mail '"a@example.com"'
#  R2  23:59 on 03-10
r_ n1 2026-03-10T19:59:00Z n1 q_color '"Green"' q_tags '["B"]' q_drop '"Y"' q_yes false q_when '"2026-01-20"' q_scale 3 q_nps 9 q_rate 5 q_num 20 q_cash 50.5 q_slide 40 q_country '"EG"' q_note '"fine"' q_mail '"b@example.com"'
#  R3  00:00 on 03-11, an unreachable "na"
r_ n2 2026-03-10T20:00:00Z n2 q_color '"Red"' q_tags '["A","C"]' q_drop '"X"' q_yes true q_when '"2026-02-02"' q_scale '"na"' q_nps 6 q_rate 3 q_num 30 q_cash 10 q_slide 60 q_country '"OM"'
#  R4  03-11, "Other" typed
r_ bay 2026-03-11T08:00:00Z - q_color '"Purple"' q_tags '["C"]' q_drop '"Y"' q_yes true q_scale 1 q_nps 0 q_rate 1 q_num 40
#  R5  03-12
r_ s 2026-03-12T08:00:00Z - q_color '"Blue"' q_tags '["A"]' q_yes false q_scale 4 q_nps 8 q_rate 2 q_num 50 q_slide 80 q_country '"OM"'
#  R6  03-17, another "Other"
r_ port 2026-03-17T08:00:00Z - q_color '"Orange"' q_drop '"X"' q_yes true q_scale 2 q_nps 7 q_num 5
#  R7  04-05
r_ n1 2026-04-05T08:00:00Z - q_color '"Red"' q_tags '["A","B","C"]' q_scale 5 q_nps 10 q_rate 5 q_num 60
#  R8  31 Dec 21:00 UTC is 01:00 on 1 Jan in Dubai
r_ s 2025-12-31T21:00:00Z - q_color '"Green"' q_drop '"Y"' q_scale 3
#  R9  03-12, nothing but a note
r_ s 2026-03-12T09:00:00Z - q_note '"only a note"'

mkform A F3 "{\"name\":\"Exam $SECRET\",\"type\":\"exam\",\"submitter_type\":[\"employee\"],\"max_attempts\":3,\"fields\":[
 {\"key\":\"pick\",\"question\":\"Pick A $QTXT\",\"type\":\"single_choice\",\"options\":[\"A\",\"B\"],\"right_answer\":\"A\",\"score_weight\":1,\"order\":0}]}"
F3=${ID[F3]}
respond n1 F3 "$(ans F3 pick '"B"')"; respond n1 F3 "$(ans F3 pick '"A"')"; respond n1 F3 "$(ans F3 pick '"B"')"
respond n2 F3 "$(ans F3 pick '"A"')"

mkform A FA "{\"name\":\"Anonymous $SECRET\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"settings\":{\"anonymous\":true},\"fields\":[
 {\"key\":\"q_pick\",\"question\":\"Pick $QTXT\",\"type\":\"single_choice\",\"options\":[\"Y\",\"N\"],\"order\":0}]}"
FA=${ID[FA]}
respond n1 FA "$(ans FA q_pick '"Y"')"; respond n2 FA "$(ans FA q_pick '"N"')"; respond s FA "$(ans FA q_pick '"Y"')"

mkform cre FC "{\"name\":\"Creator $SECRET\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"fields\":[
 {\"key\":\"q_c\",\"question\":\"Pick $QTXT\",\"type\":\"single_choice\",\"options\":[\"U\",\"V\"],\"order\":0}]}"
FC=${ID[FC]}
respond n1 FC "$(ans FC q_c '"U"')"; respond s FC "$(ans FC q_c '"V"')"

# forms for what results show of a sender who may not be told (round 2)
mkform A FA2 "{\"name\":\"Anon subject $SECRET\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"settings\":{\"anonymous\":true,\"subject\":{\"employee\":\"off\",\"unit\":\"optional\"}},\"fields\":[
 {\"key\":\"q_pick\",\"question\":\"Pick $QTXT\",\"type\":\"single_choice\",\"options\":[\"Y\",\"N\"],\"order\":0}]}"
FA2=${ID[FA2]}
# North1 and Bay answer with no subject; South answers about Port
respond n1 FA2 "$(ans FA2 q_pick '"Y"')"; respond bay FA2 "$(ans FA2 q_pick '"N"')"
respond s FA2 "$(ans FA2 q_pick '"Y"')" "\"subject_unit_id\":$UPORT"
mkform A FL "{\"name\":\"Made anonymous $SECRET\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"fields\":[
 {\"key\":\"q_pick\",\"question\":\"Pick $QTXT\",\"type\":\"single_choice\",\"options\":[\"Y\",\"N\"],\"order\":0}]}"
FL=${ID[FL]}
respond n1 FL "$(ans FL q_pick '"Y"')"; respond n2 FL "$(ans FL q_pick '"N"')"
mkform A FR "{\"name\":\"Anonymised $SECRET\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"fields\":[
 {\"key\":\"q_pick\",\"question\":\"Pick $QTXT\",\"type\":\"single_choice\",\"options\":[\"Y\",\"N\"],\"order\":0}]}"
FR=${ID[FR]}
respond n1 FR "$(ans FR q_pick '"Y"')"; FR_ANON=$SID
respond n2 FR "$(ans FR q_pick '"N"')"


# B's own form
mkform B FB "{\"name\":\"B form $SECRET\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"fields\":[
 {\"key\":\"q_pick\",\"question\":\"Pick $QTXT\",\"type\":\"single_choice\",\"options\":[\"P\",\"Q\"],\"order\":0}]}"
FB=${ID[FB]}
respond B FB "$(ans FB q_pick '"P"')"; respond B FB "$(ans FB q_pick '"Q"')"

# the moments of the responses: nothing in the API sets them
api_py - "${WHEN[@]}" > "$TMP/backdate.log" 2>&1 <<'PYEOF' || stop "the responses weren't dated :: $(tail -3 "$TMP/backdate.log")"
import sys
from datetime import datetime

from sqlalchemy import text
from db import system_session

with system_session() as db:
    for pair in sys.argv[1:]:
        submission, when = pair.split("=")
        moment = datetime.fromisoformat(when.replace("Z", "+00:00"))
        params = {"t": moment, "i": int(submission)}
        db.execute(text("update submissions set submitted_at = :t, started_at = :t where id = :i"), params)
        db.execute(text("update submission_values set submitted_at = :t where submission_id = :i"), params)
    db.commit()
PYEOF
F=$F1
# retention's anonymising of one response of FR: nobody is kept, and the key is gone
api_py - "$FR_ANON" > "$TMP/anonymise.log" 2>&1 <<'PYEOF' || stop "no response was anonymised :: $(tail -3 "$TMP/anonymise.log")"
import sys
from sqlalchemy import text
from db import system_session
with system_session() as db:
    db.execute(text("update submissions set anonymised_at = now(), user_id = null, respondent_key = null where id = :i"), {"i": int(sys.argv[1])})
    db.commit()
PYEOF


# --- the totals ------------------------------------------------------------------------------

echo "counts and aggregates (admin)"
dq A "$(Q "$F" "$CNT")"; expect 200 "count of responses"
rows_are '[{"n":9}]' "9 responses, each counted once"
truthy "d.scope==='organisation'&&d.timezone==='Asia/Dubai'&&d.truncated===false&&d.applied_filters.length===0&&d.columns.length===1&&d.columns[0].key==='n'&&d.columns[0].kind==='measure'&&d.columns[0].type==='number'" "  scope, timezone, columns"
dq A "$(Q "$F" "[$(M count answers.q_drop n)]")"; rows_are '[{"n":6}]' "count of a question: the 6 that answered it"
dq A "$(Q "$F" "[$(M count answers.q_scale n)]")"; rows_are '[{"n":8}]' "a scale's \"na\" is an answer (8) ..."
stats() { # stats FIELD AVG MIN MAX SUM COUNT WHAT
  dq A "$(Q "$F" "[$(M avg "$1" avg),$(M min "$1" lo),$(M max "$1" hi),$(M sum "$1" total),$(M count "$1" c)]")"
  truthy "d.rows.length===1&&Math.abs(d.rows[0].avg-($2))<1e-9&&d.rows[0].lo===$3&&d.rows[0].hi===$4&&Math.abs(d.rows[0].total-($5))<1e-9&&d.rows[0].c===$6" "$7"
}
stats answers.q_scale 23/7 1 5 23 8 "scale: avg 23/7, min 1, max 5, sum 23 (\"na\" isn't a number)"
stats answers.q_num 215/7 5 60 215 7 "number: avg 215/7, min 5, max 60, sum 215"
stats answers.q_cash 53.5 10 100 160.5 3 "currency: avg 53.5, sum 160.5"
stats answers.q_slide 50 20 80 200 4 "slider: avg 50, sum 200"
stats answers.q_rate 20/6 1 5 20 6 "rating: avg 20/6, sum 20"
stats answers.q_nps 50/7 0 10 50 7 "nps: avg 50/7, 0 to 10"

echo "multiple choice, unanswered, two dimensions, Other"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_tags)]")"
rows_are '[{"answers.q_tags":"A","n":4},{"answers.q_tags":"B","n":3},{"answers.q_tags":"C","n":3},{"answers.q_tags":null,"n":3}]' "tags: a response counts under each option it picked; 3 picked none"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_drop)]")"
rows_are '[{"answers.q_drop":"X","n":3},{"answers.q_drop":"Y","n":3},{"answers.q_drop":null,"n":3}]' "dropdown: X 3, Y 3, unanswered 3"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_scale)]")"
rows_are '[{"answers.q_scale":1,"n":1},{"answers.q_scale":2,"n":1},{"answers.q_scale":3,"n":2},{"answers.q_scale":4,"n":1},{"answers.q_scale":5,"n":2},{"answers.q_scale":null,"n":2}]' "scale as a dimension: \"na\" and unanswered are both no value (2)"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_nps)]")"
rows_are '[{"answers.q_nps":0,"n":1},{"answers.q_nps":6,"n":1},{"answers.q_nps":7,"n":1},{"answers.q_nps":8,"n":1},{"answers.q_nps":9,"n":1},{"answers.q_nps":10,"n":2},{"answers.q_nps":null,"n":2}]' "nps as a dimension"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_yes)]")"
rows_are '[{"answers.q_yes":false,"n":2},{"answers.q_yes":true,"n":4},{"answers.q_yes":null,"n":3}]' "yes/no: false before true, unanswered last"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_country)]")"
rows_are '[{"answers.q_country":"EG","n":1},{"answers.q_country":"OM","n":3},{"answers.q_country":null,"n":5}]' "a picker's codes"
truthy "d.columns[0].type==='choice'&&d.columns[0].options.every(o=>o.label&&o.label!==o.value)&&d.columns[0].options.length===2" "  named in the answer, only those found"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_when month)]")"
rows_are '[{"answers.q_when":"2026-01-01","n":2},{"answers.q_when":"2026-02-01","n":1},{"answers.q_when":null,"n":6}]' "a date question by month"
dq A "$(Q "$F" "$CNT" "[$(D unit),$(D answers.q_yes)]")"; expect 200 "two dimensions: unit and yes/no"
rows_set "[{\"unit\":$UN1,\"answers.q_yes\":false,\"n\":1},{\"unit\":$UN1,\"answers.q_yes\":true,\"n\":1},{\"unit\":$UN1,\"answers.q_yes\":null,\"n\":1},{\"unit\":$UN2,\"answers.q_yes\":true,\"n\":1},{\"unit\":$UBAY,\"answers.q_yes\":true,\"n\":1},{\"unit\":$US,\"answers.q_yes\":false,\"n\":1},{\"unit\":$US,\"answers.q_yes\":null,\"n\":2},{\"unit\":$UPORT,\"answers.q_yes\":true,\"n\":1}]" "  every pair counted"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_color)]")"
rows_set '[{"answers.q_color":"Red","n":3},{"answers.q_color":"Green","n":2},{"answers.q_color":"Blue","n":1},{"answers.q_color":"__other__","n":2},{"answers.q_color":null,"n":1}]' "\"Other\": the two typed answers are one group"
truthy "!/Purple|Orange/.test(JSON.stringify(d))" "  and the texts typed are nowhere in the answer"
truthy "d.columns[0].options.some(o=>o.value==='__other__'&&o.label==='Other answers')&&d.columns[0].options.length===4" "  the group is named, with the form's three options"
dq A "$(Q "$F" "$CNT" "[$(D unit)]")"
rows_set "[{\"unit\":$UN1,\"n\":3},{\"unit\":$UN2,\"n\":1},{\"unit\":$UBAY,\"n\":1},{\"unit\":$US,\"n\":3},{\"unit\":$UPORT,\"n\":1}]" "by unit"
truthy "d.labels.unit['$UN1']==='Un-North1 $S'&&d.labels.unit['$UPORT']==='Un-Port $S'&&Object.keys(d.labels.unit).length===5" "  the ids are named, by this organisation's units"
dq A "$(Q "$F" "$CNT" "[$(D branch)]")"
rows_set "[{\"branch\":$UBAY,\"n\":1},{\"branch\":$UPORT,\"n\":1},{\"branch\":null,\"n\":7}]" "by branch: only a unit of type branch"
dq A "$(Q "$F" "$CNT" "[$(D employee)]")"
rows_set "[{\"employee\":${E[n1]},\"n\":2},{\"employee\":${E[n2]},\"n\":1},{\"employee\":null,\"n\":6}]" "by the employee a response is about"
dq A "$(Q "$F" "$CNT" "[$(D status)]")"; rows_are '[{"status":"submitted","n":9}]' "by status"

echo "buckets, in the organisation's calendar (UTC+4)"
bucket() { dq A "$(Q "$F" "$CNT" "[$(D submitted_at "${1:-}")]")"; rows_are "$2" "${1:-default}: $3"; }
DAYS='[{"submitted_at":"2026-01-01","n":1},{"submitted_at":"2026-03-10","n":2},{"submitted_at":"2026-03-11","n":2},{"submitted_at":"2026-03-12","n":2},{"submitted_at":"2026-03-17","n":1},{"submitted_at":"2026-04-05","n":1}]'
bucket "" "$DAYS" "a day, as the organisation has it"
truthy "d.columns[0].bucket==='day'&&d.columns[0].type==='date'" "  the default is a day"
bucket day "$DAYS" "23:59 and 00:00 are two days; 21:00 UTC on 31 December is 1 January"
bucket week '[{"submitted_at":"2025-12-29","n":1},{"submitted_at":"2026-03-09","n":6},{"submitted_at":"2026-03-16","n":1},{"submitted_at":"2026-03-30","n":1}]' "weeks start on Monday"
bucket month '[{"submitted_at":"2026-01-01","n":1},{"submitted_at":"2026-03-01","n":7},{"submitted_at":"2026-04-01","n":1}]' "months"
bucket quarter '[{"submitted_at":"2026-01-01","n":8},{"submitted_at":"2026-04-01","n":1}]' "quarters"
bucket year '[{"submitted_at":"2026-01-01","n":9}]' "years (31 December in UTC is 2026 here)"

echo "score, and the attempt policies (an exam)"
SC="[$(M count '' n),$(M avg score avg),$(M min score lo),$(M max score hi),$(M sum score total)]"
for policy in all:4:50:0:100:200 best:2:100:100:100:200 latest:2:50:0:100:100 average:4:66.6667:0:100:200; do
  IFS=: read -r name n avg lo hi total <<< "$policy"
  call A PATCH "/forms/$F3" "{\"settings\":{\"attempt_policy\":\"$name\"}}"; need 200 "the policy $name"
  dq A "$(Q "$F3" "$SC")"
  truthy "d.rows.length===1&&d.rows[0].n===$n&&Math.abs(d.rows[0].avg-$avg)<0.01&&d.rows[0].lo===$lo&&d.rows[0].hi===$hi&&Math.abs(d.rows[0].total-$total)<0.01" "policy $name: $n responses, average $avg, min $lo, max $hi, sum $total"
  call A POST /results/overview "{\"form_id\":$F3}"
  truthy "d.responses===$n&&Math.abs(d.average_score-$avg)<0.01" "  /results/overview says the same ($n, $avg)"
  call A POST /results/summary "{\"form_id\":$F3}"
  truthy "d.questions.find(q=>q.key==='pick').answered===$n" "  and /results/summary ($n answers)"
done
call A PATCH "/forms/$F3" '{"settings":{"attempt_policy":"all"}}'; need 200 "back to every attempt"

echo "totals equal /results/overview and /results/summary"
call A POST /results/overview "{\"form_id\":$F1}"; OV="$BODY"
dq A "$(Q "$F" "$CNT")"; WANT_N=$(printf '%s' "$OV" | js d.responses)
same "$(get 'd.rows[0].n')" "$WANT_N" "the dashboard counts the overview's $WANT_N responses (admin)"
call A POST /results/summary "{\"form_id\":$F1}"; SUM="$BODY"
dq A "$(Q "$F" "[$(M avg answers.q_num avg),$(M count answers.q_drop answered)]")"
same "$(get 'd.rows[0].answered')" "$(printf '%s' "$SUM" | js "d.questions.find(q=>q.key==='q_drop').answered")" "the answers to a question: the summary's"
truthy "Math.abs(d.rows[0].avg-$(printf '%s' "$SUM" | js "d.questions.find(q=>q.key==='q_num').avg"))<1e-6" "the average of a number: the summary's"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_drop)]")"
same "$(get "d.rows.filter(r=>r['answers.q_drop']!==null).map(r=>r['answers.q_drop']+':'+r.n).join()")" "$(printf '%s' "$SUM" | js "d.questions.find(q=>q.key==='q_drop').distribution.map(v=>v.value+':'+v.count).sort().join()")" "a dropdown's counts: the summary's"
call mgr POST /results/overview "{\"form_id\":$F1}"; MOV="$BODY"
dq mgr "$(Q "$F" "$CNT")"
same "$(get 'd.rows[0].n')" "$(printf '%s' "$MOV" | js d.responses)" "the manager's count is the overview's for them"
same "$(printf '%s' "$MOV" | js d.scope)" "$(get d.scope)" "  and the same scope"

echo "every filter operator (a stored rule), on 9 responses"
NUM='{"var":"answers.q_num"}'; CLR='{"var":"answers.q_color"}'; TAGS='{"var":"answers.q_tags"}'; YES='{"var":"answers.q_yes"}'
WHENQ='{"var":"answers.q_when"}'
rule "{\">\":[$NUM,30]}" 3 "> 30"
rule "{\"<\":[$NUM,30]}" 3 "< 30"
rule "{\">=\":[$NUM,30]}" 4 ">= 30"
rule "{\"<=\":[$NUM,30]}" 4 "<= 30"
rule "{\"==\":[$NUM,30]}" 1 "== 30"
rule "{\"!=\":[$NUM,30]}" 8 "!= 30 includes the 2 who didn't answer"
rule "{\"<\":[30,$NUM]}" 3 "30 < the number (the sides swapped)"
rule "{\"empty\":[$NUM]}" 2 "empty"
rule "{\"not\":[{\"empty\":[$NUM]}]}" 7 "not empty"
rule "{\"in\":[$CLR,[\"Red\",\"Green\"]]}" 5 "in a list"
rule "{\"in\":[$CLR,[\"Blue\",null]]}" 2 "in a list that has null: Blue, and unanswered"
rule "{\"any_of\":[$TAGS,[\"A\",\"C\"]]}" 5 "any_of on several answers"
rule "{\"any_of\":[$CLR,[\"Blue\"]]}" 1 "any_of on one"
rule "{\"and\":[{\">\":[$NUM,10]},{\"==\":[$YES,true]}]}" 2 "and"
rule "{\"or\":[{\"==\":[$CLR,\"Red\"]},{\"<\":[$NUM,10]}]}" 4 "or"
rule "{\"not\":[{\"==\":[$CLR,\"Red\"]}]}" 6 "not (unanswered is not Red)"
rule "{\"!=\":[$CLR,\"Red\"]}" 6 "!= (the same)"
rule "{\"==\":[$CLR,\"Purple\"]}" 0 "a typed text can't be asked for: == \"Purple\""
rule "{\"==\":[$CLR,\"__other__\"]}" 2 "but the group can: == \"__other__\""
rule "{\"==\":[$YES,true]}" 4 "== true"
rule "{\"==\":[$YES,false]}" 2 "== false"
rule "{\"!=\":[$YES,true]}" 5 "!= true includes unanswered"
rule "{\"empty\":[$YES]}" 3 "empty yes/no"
rule "{\"<\":[$WHENQ,\"2026-02-01\"]}" 2 "a date question before a day"
rule "{\">=\":[$WHENQ,\"2026-02-01\"]}" 1 "a date question from a day"
rule "{\">=\":[{\"var\":\"submitted_at\"},\"2026-03-11\"]}" 6 "submitted from a day (in the organisation's calendar)"
rule "{\"==\":[{\"var\":\"unit\"},$UN1]}" 3 "unit =="
rule "{\"in\":[{\"var\":\"unit\"},[$UN1,$UN2]]}" 4 "unit in"
rule "{\"!=\":[{\"var\":\"unit\"},$UN1]}" 6 "unit !="
rule "{\"==\":[{\"var\":\"status\"},\"submitted\"]}" 9 "status =="
rule "{\"==\":[{\"var\":\"employee\"},${E[n1]}]}" 2 "employee =="
rule "{\"==\":[{\"var\":\"branch\"},$UBAY]}" 1 "branch =="
rule "{\"empty\":[{\"var\":\"branch\"}]}" 7 "no branch"
echo "  what a filter can't say"
bad_rule() { # bad_rule RULE ERROR WHAT
  dq A "$(Q "$F" "$CNT" '[]' "\"filters\":$1")"; refused 422 "$2" "$3"
  truthy "String(d.detail).includes('query.filters')" "  with the path of the part"
}
bad_rule "{\"in\":[$TAGS,[\"A\"]]}" dashboards.filter_unsupported "in on several answers"
bad_rule "{\"==\":[$TAGS,\"A\"]}" dashboards.filter_unsupported "== on several answers"
bad_rule "{\"==\":[$NUM,{\"var\":\"answers.q_nps\"}]}" dashboards.filter_unsupported "two fields compared"
bad_rule '{"==":[1,2]}' dashboards.filter_unsupported "two values compared"
bad_rule "{\"==\":[$NUM,\"abc\"]}" dashboards.filter_unsupported "a text for a number"
bad_rule "{\"<\":[$YES,true]}" dashboards.filter_unsupported "an order on yes/no"
bad_rule "{\"==\":[{\"var\":\"answers.q_note\"},\"hello\"]}" dashboards.unknown_field "a text question is refused like an unknown one"
bad_rule "{\"empty\":[{\"var\":\"answers.q_mail\"}]}" dashboards.unknown_field "an email question too"
bad_rule "{\"==\":[{\"var\":\"answers.ghost\"},1]}" dashboards.unknown_field "a question the form hasn't"

echo "what can't be grouped or measured"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_num)]")"; refused 422 dashboards.not_a_dimension "a number question as a dimension"
dq A "$(Q "$F" "$CNT" "[$(D score)]")"; refused 422 dashboards.not_a_dimension "the score as a dimension"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_note)]")"; refused 422 dashboards.unknown_field "a text question as a dimension"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_mail)]")"; refused 422 dashboards.unknown_field "an email question"
dq A "$(Q "$F" "[$(M sum answers.q_note total)]")"; refused 422 dashboards.unknown_field "summing a text question"
dq A "$(Q "$F" "[$(M count answers.q_note n)]")"; refused 422 dashboards.unknown_field "even counting one"
dq A "$(Q "$F" "[$(M sum answers.q_color total)]")"; refused 422 dashboards.not_a_measure "summing a choice"
dq A "$(Q "$F" "$CNT" "[$(D unit day)]")"; refused 422 dashboards.bucket_not_date "a bucket on a unit"
dq A "$(Q "$F" "[$(M count '' unit)]" "[$(D unit)]")"; refused 422 dashboards.duplicate_column "a measure named like a dimension"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_num)]" '"sort":[{"by":"ghost"}]')"; expect 422 "sorting by something that isn't there"
dq A "$(Q "$F" "$CNT" '[]' '"limit":10001')"; expect 422 "a limit past 10,000"
dq A "$(Q 999999999 "$CNT")"; refused 404 forms.not_found "a form that doesn't exist"
dq A "{\"query\":{\"source\":{\"type\":\"form\",\"form_id\":$F},\"measures\":[],\"dimensions\":[]}}"; expect 422 "no measure"

echo "global filters"
gf() { # gf FILTERS_JSON WANT_N WHAT [APPLIED]
  dq A "$(Q "$F" "$CNT" '[]' '' "$1")"
  truthy "d.rows.length===1&&d.rows[0].n===$2&&d.applied_filters.join()==='${4:-}'" "$3: $2${4:+ (applied: $4)}"
}
gf "[{\"dimension\":\"unit\",\"values\":[$UN]}]" 5 "a unit takes its sub-units with it" unit
gf "[{\"dimension\":\"unit\",\"values\":[$UN1]}]" 4 "a unit takes the branch under it too (3 and Bay's 1)" unit
gf "[{\"dimension\":\"unit\",\"values\":[$UN1,$US]}]" 8 "two units, each with its branch (4 and 4)" unit
gf "[{\"dimension\":\"unit\",\"values\":[$A_UNIT]}]" 9 "the top unit is everything" unit
gf '[{"dimension":"submitted_at","from":"2026-03-10","to":"2026-03-10"}]' 2 "one day, both ends included" submitted_at
gf '[{"dimension":"submitted_at","from":"2026-03-11","to":"2026-03-11"}]' 2 "the next day starts at the organisation's midnight (20:00 UTC)" submitted_at
gf '[{"dimension":"submitted_at","from":"2026-03-10","to":"2026-03-11"}]' 4 "two days" submitted_at
gf '[{"dimension":"submitted_at","from":"2026-03-17"}]' 2 "from a day, no end" submitted_at
gf '[{"dimension":"submitted_at","to":"2026-01-01"}]' 1 "to a day, no start (the day itself is in)" submitted_at
gf '[{"dimension":"submitted_at","from":"2026-05-01","to":"2026-05-02"}]' 0 "a day with nothing" submitted_at
gf "[{\"dimension\":\"unit\",\"values\":[$UN]},{\"dimension\":\"submitted_at\",\"from\":\"2026-03-10\",\"to\":\"2026-03-10\"}]" 2 "a unit and a day" "unit,submitted_at"
gf '[{"dimension":"answers.q_color","values":["Red"]}]' 3 "a choice" answers.q_color
gf '[{"dimension":"answers.q_color","values":["__other__"]}]' 2 "the Other group" answers.q_color
gf '[{"dimension":"answers.q_color","values":["Purple"]}]' 0 "a typed text isn't a value" answers.q_color
gf '[{"dimension":"answers.q_tags","values":["B","C"]}]' 5 "several answers: any of them" answers.q_tags
gf '[{"dimension":"status","values":["submitted"]}]' 9 "status" status
gf '[{"dimension":"status","values":["late"]}]' 0 "no late ones" status
gf "[{\"dimension\":\"employee\",\"values\":[${E[n1]}]}]" 2 "employee" employee
gf "[{\"dimension\":\"branch\",\"values\":[$UBAY]}]" 1 "branch" branch
gf '[{"dimension":"answers.ghost","values":["x"]}]' 9 "a question the form hasn't is skipped" ""
gf '[{"dimension":"answers.q_note","values":["hello"]}]' 9 "a text question is skipped too, never searched" ""
gf '[{"dimension":"score","values":[1]}]' 9 "a field that isn't a dimension is skipped" ""
dq A "$(Q "$FC" "$CNT" '[]' '' "[{\"dimension\":\"unit\",\"values\":[$UN1]},{\"dimension\":\"answers.q_color\",\"values\":[\"Red\"]}]")"
truthy "d.rows[0].n===1&&d.applied_filters.join()==='unit'" "another form: the one it hasn't is skipped and the response names those applied"
echo "  what a request may hold"
dq A "$(Q "$F" "$CNT" '[]' '' '[{"dimension":"unit","values":["x"]}]')"; refused 422 dashboards.filter_unsupported "a text for a unit"
dq A "$(Q "$F" "$CNT" '[]' '' '[{"dimension":"submitted_at","values":[1]}]')"; expect 422 "values on a date"
dq A "$(Q "$F" "$CNT" '[]' '' '[{"dimension":"unit","from":"2026-01-01"}]')"; expect 422 "a date range on a unit"
dq A "$(Q "$F" "$CNT" '[]' '' '[{"dimension":"submitted_at","from":"1800-01-01"}]')"; expect 422 "a year before 1900"
dq A "$(Q "$F" "$CNT" '[]' '' '[{"dimension":"submitted_at","from":"2026-02-30"}]')"; expect 422 "a day that doesn't exist"
dq A "$(Q "$F" "$CNT" '[]' '' '[{"dimension":"unit","values":[]}]')"; expect 422 "no values"
MANY="$(node -e "console.log(JSON.stringify(Array.from({length:11},()=>({dimension:'status',values:['late']}))))")"
dq A "$(Q "$F" "$CNT" '[]' '' "$MANY")"; expect 422 "11 filters"
TEN="$(node -e "console.log(JSON.stringify(Array.from({length:10},()=>({dimension:'status',values:['late']}))))")"
dq A "$(Q "$F" "$CNT" '[]' '' "$TEN")"; expect 200 "10 are fine"
LOTS="$(node -e "console.log(JSON.stringify([{dimension:'answers.q_color',values:Array.from({length:201},(_, i)=>'v'+i)}]))")"
dq A "$(Q "$F" "$CNT" '[]' '' "$LOTS")"; expect 422 "201 values"

echo "sort, limit, truncated"
UNITS_BY_COUNT="$(node -e "const ids=[$UN2,$UBAY,$UPORT].sort((a,b)=>a-b);console.log(JSON.stringify([...[$UN1,$US].sort((a,b)=>a-b),...ids]))")"
dq A "$(Q "$F" "$CNT" "[$(D unit)]" '"sort":[{"by":"n","direction":"desc"}]')"
truthy "JSON.stringify(d.rows.map(r=>r.unit))==='$UNITS_BY_COUNT'&&d.rows[0].n===3&&d.rows[4].n===1" "sorted by the count, largest first; ties by the unit"
dq A "$(Q "$F" "$CNT" "[$(D unit)]" '"sort":[{"by":"n","direction":"asc"},{"by":"unit","direction":"desc"}]')"
truthy "d.rows[0].n===1&&d.rows[0].unit===Math.max($UN2,$UBAY,$UPORT)&&d.rows[4].n===3" "sorted by two: the count, then the unit, largest first"
dq A "$(Q "$F" "$CNT" "[$(D unit)]" '"limit":2')"
truthy "d.rows.length===2&&d.truncated===true" "a limit of 2 of 5 groups: 2 rows, truncated"
dq A "$(Q "$F" "$CNT" "[$(D unit)]" '"limit":5')"
truthy "d.rows.length===5&&d.truncated===false" "a limit of exactly the 5 groups: not truncated"
dq A "$(Q "$F" "$CNT" "[$(D unit)]" '"limit":4')"
truthy "d.rows.length===4&&d.truncated===true" "4 of 5: truncated"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_tags)]" '"sort":[{"by":"n","direction":"desc"}],"limit":1')"
truthy "d.rows.length===1&&d.rows[0]['answers.q_tags']==='A'&&d.rows[0].n===4&&d.truncated===true" "the largest option of several answers"

# --- the manager, the editor ---------------------------------------------------------------

echo "the manager of North: their units only"
dq mgr "$(Q "$F" "$CNT")"; expect 200 "the manager counts"
truthy "d.rows.length===1&&d.rows[0].n===5&&d.scope==='units'" "5 of the 9, scope units"
dq mgr "$(Q "$F" "$CNT" "[$(D unit)]")"
rows_set "[{\"unit\":$UN1,\"n\":3},{\"unit\":$UN2,\"n\":1},{\"unit\":$UBAY,\"n\":1}]" "by unit: North's three"
truthy "!JSON.stringify(d).includes('Un-South')&&!JSON.stringify(d).includes('Un-Port')&&Object.keys(d.labels.unit).sort().join()==='$UN1,$UN2,$UBAY'.split(',').sort().join()" "  no name of another unit"
dq mgr "$(Q "$F" "$CNT" "[$(D branch)]")"; rows_set "[{\"branch\":$UBAY,\"n\":1},{\"branch\":null,\"n\":4}]" "by branch: Bay, not Port"
dq mgr "$(Q "$F" "$CNT" "[$(D employee)]")"; rows_set "[{\"employee\":${E[n1]},\"n\":2},{\"employee\":${E[n2]},\"n\":1},{\"employee\":null,\"n\":2}]" "by employee"
echo "  asking for the other units, every way"
mgr_gf() { dq mgr "$(Q "$F" "$CNT" '[]' '' "$1")"; }
mgr_gf "[{\"dimension\":\"unit\",\"values\":[$US]}]"; truthy "d.rows.length===0&&d.scope==='units'" "a global filter on South: no row at all"
mgr_gf "[{\"dimension\":\"unit\",\"values\":[$UPORT]}]"; truthy "d.rows.length===0" "on Port"
mgr_gf "[{\"dimension\":\"unit\",\"values\":[$US,$UN1]}]"; truthy "d.rows.length===1&&d.rows[0].n===4" "on South and North1: only North1's, with Bay (4)"
mgr_gf "[{\"dimension\":\"unit\",\"values\":[$A_UNIT]}]"; truthy "d.rows[0].n===5" "on the top unit: still only theirs"
mgr_gf "[{\"dimension\":\"unit\",\"values\":[$UN]}]"; truthy "d.rows[0].n===5" "on North: theirs"
mgr_gf "[{\"dimension\":\"branch\",\"values\":[$UPORT]}]"; truthy "d.rows.length===1&&d.rows[0].n===0" "a global filter on the branch Port: nothing"
mgr_gf "[{\"dimension\":\"employee\",\"values\":[${E[s]}]}]"; truthy "d.rows[0].n===0" "on an employee of South: nothing"
mgr_rule() { dq mgr "$(Q "$F" "$CNT" '[]' "\"filters\":$1")"; truthy "d.rows.length===1&&d.rows[0].n===$2" "$3: $2"; }
mgr_rule "{\"==\":[{\"var\":\"unit\"},$US]}" 0 "a rule: unit == South"
mgr_rule "{\"in\":[{\"var\":\"unit\"},[$US,$UPORT]]}" 0 "unit in South and Port"
mgr_rule "{\"!=\":[{\"var\":\"unit\"},$US]}" 5 "unit != South: theirs, never South's"
mgr_rule "{\"not\":[{\"==\":[{\"var\":\"unit\"},$UN1]}]}" 2 "not North1: North2 and Bay"
mgr_rule "{\"or\":[{\"==\":[{\"var\":\"unit\"},$US]},{\"==\":[{\"var\":\"unit\"},$UN2]}]}" 1 "South or North2"
mgr_rule "{\"empty\":[{\"var\":\"answers.q_color\"}]}" 0 "an unanswered question: South's R9 isn't theirs"
mgr_rule "{\"==\":[{\"var\":\"branch\"},$UPORT]}" 0 "branch == Port"
dq mgr "$(Q "$F3" "$SC")"; truthy "d.rows[0].n===4" "the exam: both takers are in their units (4)"
dq mgr "$(Q "$FC" "$CNT")"; truthy "d.rows[0].n===1&&d.scope==='units'" "the creator's form: only North1's response"
dq mgr "$(Q "$FA" "$CNT")"; rows_are '[{"n":2}]' "the anonymous form: the 2 in their units"
call mgr GET "/dashboards/sources/forms/$F1"; expect 200 "the manager reads the form's fields"
truthy "!JSON.stringify(d).includes('Un-')" "  with no unit in them"
echo "the editor of South: the others' units"
dq ed "$(Q "$F" "$CNT" "[$(D unit)]")"
rows_set "[{\"unit\":$US,\"n\":3},{\"unit\":$UPORT,\"n\":1}]" "South's and Port's, nothing of North's"
dq ed "$(Q "$F" "$CNT")"; same "$(get 'd.rows[0].n')" 4 "4 responses; 5 and 4 are the 9"
call ed POST /results/overview "{\"form_id\":$F1}"; truthy "d.responses===4" "  /results/overview says 4 too"
dq ed "$(Q "$F" "$CNT" '[]' '' "[{\"dimension\":\"unit\",\"values\":[$UN1]}]")"; truthy "d.rows.length===0" "North1 as a global filter: nothing"

# --- the colleague and the creator ----------------------------------------------------------

echo "a colleague with every dashboards permission and no submissions permission"
call col GET /dashboards/sources; expect 200 "the colleague lists sources"; truthy "d.items.length===0" "  none: they can see no form"
call col GET "/dashboards/sources/forms/$F1"; refused 403 results.view_denied "the fields of a form"
dq col "$(Q "$F" "$CNT")"; refused 403 results.view_denied "a query on it"
call col GET "/dashboards/ready-made/$F1"; refused 403 results.view_denied "its ready-made dashboard"
dq col "$(Q "$FB" "$CNT")"; refused 404 forms.not_found "another organisation's form: the same as no form"
NO_FORM_WIDGET="$(widget w1 0 0 4 2 "$(chart kpi "x" "$F" "$CNT")")"
call col POST /dashboards "$(dash "Nope $S" "$NO_FORM_WIDGET")"; refused 422 dashboards.form_unavailable "saving a chart of a form they can't see"
truthy "String(d.detail).includes('definition.widgets[0].chart.query.source.form_id')" "  with the path of the part"
call col POST /dashboards/queries "{\"name\":\"nope\",\"definition\":$(chart kpi x "$F" "$CNT")}"; refused 422 dashboards.form_unavailable "saving a query on it"
call col POST /dashboards "$(dash "Empty $S" "")"; expect 201 "an empty dashboard of their own"
COL_D=$(get d.id)
call col GET /dashboards; truthy "d.items.map(i=>i.id).join()==='$COL_D'&&d.total===1&&d.items[0].created_by_me===true&&d.items[0].can_edit&&d.items[0].can_delete" "  they see just that one"
call col GET /dashboards/queries; truthy "d.items.length===0" "their saved queries: none"
call mgr GET /dashboards; truthy "d.items.some(i=>i.id===$COL_D)" "an empty dashboard is seen by a holder of submissions:read"
call cre GET "/dashboards/$COL_D"; refused 404 dashboards.not_found "and not by the creator of a form"

echo "dashboards: saving, reading, changing, deleting (admin)"
W1="$(widget w1 0 0 4 2 "$(chart kpi "Total $TTXT" "$F" "$CNT")")"
W2="$(widget w2 4 0 8 4 "$(chart bar "By unit $TTXT" "$F" "$CNT" "[$(D unit)]")")"
FILTERS="{\"id\":\"f1\",\"dimension\":\"submitted_at\"},{\"id\":\"f2\",\"dimension\":\"unit\"}"
call A POST /dashboards "$(dash "Main $SECRET" "$W1,$W2" "$FILTERS")"; expect 201 "A saves a dashboard"
D1=$(get d.id); ETAG1=$(get d.etag)
truthy "d.definition.widgets.length===2&&d.definition.filters.length===2&&d.can_edit===true&&d.can_delete===true&&d.name==='Main $SECRET'&&!!d.etag" "  with its widgets, filters and rights"
call A GET "/dashboards/$D1"; same "$(get d.etag)" "$ETAG1" "reading it again gives the same etag"
call A GET "/dashboards?q=Main%20$SECRET"; truthy "d.total===1&&d.items[0].widget_count===2&&d.items[0].created_by_me===true" "the list finds it by name"
call A PATCH "/dashboards/$D1" '{"name":"Renamed"}'; refused 428 dashboards.if_match_required "a change without If-Match"
call A PATCH "/dashboards/$D1" '{"name":"Renamed"}' -H "If-Match: $ETAG1"; expect 200 "a change with it"
ETAG2=$(get d.etag); truthy "d.name==='Renamed'&&d.definition.widgets.length===2" "  the rest is kept"
call A PATCH "/dashboards/$D1" '{"name":"Again"}' -H "If-Match: $ETAG1"; refused 409 dashboards.changed "a change with the old etag"
call A PATCH "/dashboards/$D1" '{"name":"Again"}' -H "If-Match: ' OR 1=1 --"; refused 409 dashboards.changed "a made-up etag"
call A PATCH "/dashboards/$D1" "{\"description\":\"$TTXT note\"}" -H "If-Match: $ETAG2"; expect 200 "a description"
ETAG3=$(get d.etag); [ "$ETAG3" != "$ETAG2" ] && pass "  the etag changes with every change" || bad "  the etag didn't change"
W3="$(widget w3 0 2 4 2 "$(chart kpi "Cash" "$F" "[$(M sum answers.q_cash total)]")")"
call A PATCH "/dashboards/$D1" "{\"definition\":$(dash x "$W1,$W2,$W3" "$FILTERS" | js 'JSON.stringify(d.definition)')}" -H "If-Match: $ETAG3"; expect 200 "a widget added"
truthy "d.definition.widgets.length===3" "  3 widgets"
call A GET "/dashboards?q=Renamed"; truthy "d.items[0].widget_count===3" "  the list counts them"
echo "  what is refused on saving"
badsave() { # badsave WIDGETS ERROR WHAT [FILTERS]
  call A POST /dashboards "$(dash "Bad $S" "$1" "${4:-}")"; refused 422 "$2" "$3"
}
badsave "$(widget w1 0 0 4 2 "$(chart kpi k "$F" "$CNT" "[$(D unit)]")")" dashboards.chart_shape "a number chart with a dimension"
truthy "String(d.detail).includes('definition.widgets[0].chart')" "  with the path"
badsave "$(widget w1 0 0 4 2 "$(chart pie p "$F" "$CNT" "[$(D answers.q_tags)]")")" dashboards.chart_shape "a pie of several answers"
badsave "$(widget w1 0 0 4 2 "$(chart line l "$F" "$CNT" "[$(D unit)]")")" dashboards.chart_shape "a line whose first dimension isn't a date"
badsave "$(widget w1 0 0 4 2 "$(chart bar b "$F" "[$(M count '' n),$(M count answers.q_drop m)]" "[$(D unit),$(D answers.q_yes)]")")" dashboards.chart_shape "a bar of two dimensions and two numbers"
badsave "$(widget w1 0 0 4 2 "$(chart bar b "$F" "$CNT" "[$(D answers.q_note)]")")" dashboards.unknown_field "a chart of a text question"
badsave "$(widget w1 0 0 4 2 "$(chart bar b 999999999 "$CNT")")" dashboards.form_unavailable "a form that doesn't exist"
badsave "$W1" dashboards.unknown_field "a filter on a field that isn't one" '{"id":"f1","dimension":"ghost"}'
call A POST /dashboards "$(dash "Bad $S" "$W1,$W1")"; expect 422 "two widgets with one id"
call A POST /dashboards "$(dash "Bad $S" "$(widget w1 10 0 4 2 "$(chart kpi k "$F" "$CNT")")")"; expect 422 "a widget past the 12th column"
call A POST /dashboards "$(dash "$(node -e "console.log('x'.repeat(121))")" "")"; expect 422 "a name of 121 letters"
call A POST /dashboards '{"description":"no name"}'; expect 422 "no name"
call A POST /dashboards '{"name":"x","extra":1}'; expect 422 "a field that isn't one"
call A DELETE "/dashboards/$D1"; expect 204 "A deletes it"
call A GET "/dashboards/$D1"; refused 404 dashboards.not_found "  and it is gone"
call A DELETE "/dashboards/$D1"; refused 404 dashboards.not_found "  and can't be deleted twice"

echo "saved queries"
call A POST /dashboards/queries "{\"name\":\"Q one $SECRET\",\"definition\":$(chart bar "By unit $TTXT" "$F" "$CNT" "[$(D unit)]")}"; expect 201 "A saves a query"
QA=$(get d.id); truthy "d.form_id===$F&&d.created_by_me===true&&d.can_delete===true&&d.definition.type==='bar'" "  its form, its chart type, and that it is theirs"
call A GET "/dashboards/queries?form_id=$F"; truthy "d.items.some(i=>i.id===$QA)" "listed by form"
call A GET "/dashboards/queries?form_id=$F3"; truthy "!d.items.some(i=>i.id===$QA)" "  not under another form"
call A POST /dashboards/queries "{\"name\":\"bad\",\"definition\":$(chart kpi x "$F" "$CNT" "[$(D unit)]")}"; refused 422 dashboards.chart_shape "a query that can't be drawn"
call mgr DELETE "/dashboards/queries/$QA"; expect 403 "the manager can't delete another's query (no dashboards permission)"
call ed DELETE "/dashboards/queries/$QA"; refused 403 dashboards.query_delete_denied "the editor sees the form but didn't make it, and holds no delete"
call col DELETE "/dashboards/queries/$QA"; refused 404 dashboards.query_not_found "the colleague can't see its form: as if it weren't there"
call cre DELETE "/dashboards/queries/$QA"; refused 404 dashboards.query_not_found "the creator can't either"
call A DELETE "/dashboards/queries/$QA"; expect 204 "A deletes it"
call A DELETE "/dashboards/queries/$QA"; refused 404 dashboards.query_not_found "  and not twice"
call ed POST /dashboards/queries "{\"name\":\"Ed's $S\",\"definition\":$(chart kpi k "$F" "$CNT")}"; expect 201 "the editor saves one"
QED=$(get d.id)
call A GET /dashboards/queries; truthy "d.items.some(i=>i.id===$QED&&i.created_by_me===false&&i.can_delete===true)" "an admin sees it, as not theirs, and may delete it"
call ed DELETE "/dashboards/queries/$QED"; expect 204 "its maker deletes it with dashboards:update"

echo "the creator of a form without submissions:read, and a dashboard that mixes forms"
call cre GET /dashboards/sources; truthy "d.items.map(i=>i.form_id).join()==='$FC'" "they can chart their own form only"
dq cre "$(Q "$FC" "$CNT")"; truthy "d.rows[0].n===2&&d.scope==='organisation'" "their form: both responses, every unit"
dq cre "$(Q "$F" "$CNT")"; refused 403 results.view_denied "another form: the results rule"
call cre GET "/dashboards/ready-made/$F"; refused 403 results.view_denied "its ready-made dashboard"
MIXED_FILTERS="{\"id\":\"f1\",\"dimension\":\"submitted_at\",\"label\":\"Dates $VTXT\"},{\"id\":\"f2\",\"dimension\":\"answers.q_color\",\"label\":\"Colour $VTXT\"},{\"id\":\"f3\",\"dimension\":\"unit\"}"
MIXED_W="$(widget w1 0 0 6 3 "$(chart kpi "Hidden $TTXT" "$F" "$CNT")"),$(widget w2 6 0 6 3 "$(chart kpi "Creator $TTXT" "$FC" "$CNT")")"
call A POST /dashboards "$(dash "Mixed $SECRET" "$MIXED_W" "$MIXED_FILTERS")"; expect 201 "A saves a dashboard of both forms"
DM=$(get d.id); ADMIN_ETAG=$(get d.etag)
call cre GET "/dashboards/$DM"; expect 200 "the creator opens it"
CRE_VIEW_ETAG=$(get d.etag)
truthy "(w=>w.locked===true&&Object.keys(w).join()==='id,x,y,w,h,locked'&&w.id==='w1'&&w.x===0&&w.y===0&&w.w===6&&w.h===3)(d.definition.widgets[0])" "the other form's widget is only a place: no title, no query, no form"
truthy "d.definition.widgets.length===2&&d.definition.widgets[1].chart.title==='Creator $TTXT'&&d.definition.widgets[1].chart.query.source.form_id===$FC" "their own widget is whole"
truthy "d.definition.filters.map(f=>f.id+':'+f.dimension+':'+f.label).join('|')==='f1:submitted_at:|f3:unit:'" "a filter on a question of the hidden form is gone, and no label is left"
truthy "!/Hidden|q_color|Colour|$VTXT/.test(JSON.stringify(d))&&!('form_ids' in d)&&d.definition.widgets.every(w=>w.locked||w.chart.query.source.form_id!==$F)" "  nothing of the hidden form is anywhere in it"
truthy "d.can_edit===false&&d.can_delete===false&&d.etag!=='$ADMIN_ETAG'" "  they may change nothing, and the etag is of what they see"
call cre GET /dashboards; truthy "d.items.length===1&&d.items[0].id===$DM&&d.items[0].widget_count===1&&d.items[0].can_edit===false" "their list holds it, with 1 widget (the one they see)"
call cre PATCH "/dashboards/$DM" '{"name":"mine now"}' -H "If-Match: $CRE_VIEW_ETAG"; refused 403 dashboards.hidden_widgets "a change by someone a widget is hidden from"
call cre DELETE "/dashboards/$DM"; refused 403 dashboards.hidden_widgets "a delete by them"
call A GET "/dashboards/$DM"; truthy "d.definition.widgets.length===2&&d.definition.widgets.every(w=>!w.locked)&&d.definition.filters.length===3" "the admin still has all of it"
call mgr GET "/dashboards/$DM"; truthy "d.definition.widgets.every(w=>!w.locked)&&d.can_edit===false" "the manager sees every widget (they review every form), and can't change it"
dq mgr "$(Q "$FC" "$CNT")"; truthy "d.rows[0].n===1" "  with their own numbers"
call cre POST /dashboards "$(dash "Creator's $S" "$(widget w1 0 0 4 2 "$(chart kpi "Own $TTXT" "$FC" "$CNT")")")"; expect 201 "the creator saves a dashboard on their form"
CRE_D=$(get d.id); CRE_ETAG=$(get d.etag)
call cre PATCH "/dashboards/$CRE_D" '{"name":"Creator renamed"}' -H "If-Match: $CRE_ETAG"; expect 200 "  and changes it"
call cre POST /dashboards "$(dash "Bad $S" "$NO_FORM_WIDGET")"; refused 422 dashboards.form_unavailable "a chart of the form they don't see: refused"
call cre DELETE "/dashboards/$CRE_D"; expect 204 "  and deletes it"

echo "a form deleted afterwards"
mkform A FD "{\"name\":\"Short $SECRET\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"fields\":[{\"key\":\"q_d\",\"question\":\"D $QTXT\",\"type\":\"single_choice\",\"options\":[\"a\",\"b\"],\"order\":0}]}"
FD=${ID[FD]}
call A POST /dashboards "$(dash "Short $SECRET" "$(widget w1 0 0 4 2 "$(chart kpi k "$FD" "$CNT")")")"; need 201 "a dashboard of the short-lived form"
DD=$(get d.id)
call A POST /dashboards/queries "{\"name\":\"Short $S\",\"definition\":$(chart kpi k "$FD" "$CNT")}"; need 201 "and a saved query"
QD=$(get d.id)
call A POST "/forms/$FD/deactivate"; need 200 "the form is deactivated"
call A DELETE "/forms/$FD"; expect 204 "the form is deleted"
call A GET "/dashboards/$DD"; expect 200 "the dashboard is still there"; ETD=$(get d.etag); DDEF=$(get 'JSON.stringify(d.definition)')
dq A "$(Q "$FD" "$CNT")"; refused 404 forms.not_found "  its chart can't run: the form isn't there"
call A PATCH "/dashboards/$DD" "{\"definition\":$DDEF}" -H "If-Match: $ETD"; refused 422 dashboards.form_unavailable "  and can't be saved again"
call A PATCH "/dashboards/$DD" '{"name":"Short, renamed"}' -H "If-Match: $ETD"; expect 200 "a rename needs no form"
call A DELETE "/dashboards/queries/$QD"; refused 404 dashboards.query_not_found "its saved query went with the form"
call A DELETE "/dashboards/$DD"; expect 204 "the dashboard can be deleted"
mkform A FX "{\"name\":\"Archived $SECRET\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"fields\":[{\"key\":\"q_x\",\"question\":\"X\",\"type\":\"single_choice\",\"options\":[\"a\",\"b\"],\"order\":0}]}"
call A GET /dashboards/sources; truthy "d.items.some(i=>i.form_id===${ID[FX]})" "a form is offered as a source"
call A PATCH "/forms/${ID[FX]}" '{"is_archived":true}'; need 200 "archived"
call A GET /dashboards/sources; truthy "!d.items.some(i=>i.form_id===${ID[FX]})&&d.items.some(i=>i.form_id===$F)" "an archived form isn't"

echo "the fields of a form"
call A GET "/dashboards/sources/forms/$F"; expect 200 "the source of the big form"
truthy "(by=>by['answers.q_num']&&by['answers.q_num'].measure===true&&by['answers.q_num'].dimension===false&&by['answers.q_scale'].dimension&&by['answers.q_scale'].measure&&by['answers.q_tags'].multiple===true&&by['answers.q_color'].options.some(o=>o.value==='__other__')&&by['answers.q_color'].label==='Colour $QTXT'&&by.score.measure===true&&by.score.dimension===false&&by.submitted_at.type==='date'&&by.branch.type==='branch')(Object.fromEntries(d.fields.map(x=>[x.field,x])))" "dimensions, measures, several answers, Other, shared fields"
truthy "!d.fields.some(x=>x.field==='answers.q_note'||x.field==='answers.q_mail')" "a text and an email question aren't offered at all"
truthy "d.fields.filter(x=>x.field.startsWith('answers.')).map(x=>x.field).join()==='answers.q_color,answers.q_tags,answers.q_drop,answers.q_yes,answers.q_when,answers.q_scale,answers.q_nps,answers.q_rate,answers.q_num,answers.q_cash,answers.q_slide,answers.q_country'" "  the others, in the order they are asked"

echo "ready-made dashboards: every widget runs"
every_widget() { # every_widget JAR FORM WHAT
  call "$1" GET "/dashboards/ready-made/$2"; expect 200 "$3: its ready-made dashboard"
  READY="$BODY"
  truthy "d.definition.widgets.length>=2&&d.definition.widgets.length<=30&&d.definition.widgets.every((a,i)=>a.x>=0&&a.x+a.w<=12&&d.definition.widgets.every((b,j)=>i===j||a.x>=b.x+b.w||b.x>=a.x+a.w||a.y>=b.y+b.h||b.y>=a.y+a.h))" "  between 2 and 30 widgets, on the grid, none over another"
  local line count=0 failed=0
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    count=$((count+1))
    call "$1" POST /dashboards/query "$line"
    [ "$CODE" = 200 ] || { failed=$((failed+1)); printf '        widget %s: %s %s\n' "$count" "$CODE" "$(echo "$BODY" | head -c 200)"; }
  done < <(printf '%s' "$READY" | js "d.definition.widgets.map(w=>JSON.stringify({query:w.chart.query,filters:[]})).join('\n')")
  [ "$failed" = 0 ] && [ "$count" -ge 2 ] && pass "  all $count widgets ran" || bad "  $failed of $count widgets failed"
}
every_widget A "$F" "admin, the big form"
BODY="$READY"
truthy "d.name==='All $SECRET'&&d.definition.widgets[0].chart.title==='Number of responses'&&d.definition.widgets[0].chart.type==='kpi'" "  named after the form, the first widget counts responses"
truthy "d.definition.widgets[1].chart.title==='Responses over time'&&d.definition.widgets[1].chart.type==='line'&&d.definition.widgets.some(w=>w.chart.title==='Responses by branch')&&d.definition.widgets.some(w=>w.chart.title==='Responses by employee')" "  then over time, by branch and by employee (they exist)"
truthy "d.definition.widgets.some(w=>w.chart.title==='Colour $QTXT'&&w.chart.type==='bar')&&d.definition.widgets.some(w=>w.chart.title==='Number $QTXT'&&w.chart.type==='kpi')&&!d.definition.widgets.some(w=>/Note|Mail/.test(w.chart.title))" "  a chart for each chartable question, by its own text; none for text or email"
truthy "d.definition.filters.map(f=>f.dimension).join()==='submitted_at,branch,employee'" "  filters: date, branch, employee"
call A GET "/dashboards/ready-made/$F" '' -H 'Accept-Language: ar'; truthy "d.definition.widgets[0].chart.title&&d.definition.widgets[0].chart.title!=='Number of responses'" "  the other titles come in the request's language"
call A GET /dashboards; truthy "!d.items.some(i=>/^All /.test(i.name))" "  nothing was saved"
every_widget A "$F3" "admin, the exam"
BODY="$READY"; truthy "d.definition.widgets.some(w=>w.chart.title==='Average final score')" "  a scored form has its average score"
every_widget A "$FA" "admin, the anonymous form"
every_widget mgr "$F" "the manager, the big form"
every_widget ed "$F" "the editor"
every_widget cre "$FC" "the creator, their form"
call mgr GET "/dashboards/ready-made/$F"
truthy "d.definition.widgets.some(w=>w.chart.title==='Responses by branch')" "the manager's has a branch chart (Bay)"
call ed GET "/dashboards/ready-made/$FA"; truthy "!d.definition.widgets.some(w=>w.chart.title==='Responses by branch'||w.chart.title==='Responses by unit')" "the anonymous form has no chart by unit or branch"

# --- the anonymous form: the sender's own unit is nobody's ------------------------------------

echo "the anonymous form never says where a sender is from"
dq A "$(Q "$FA" "$CNT")"; rows_are '[{"n":3}]' "admin: 3 responses"
dq A "$(Q "$FA" "$CNT" "[$(D unit)]")"; rows_are '[{"unit":null,"n":3}]' "by unit: none has one"
dq A "$(Q "$FA" "$CNT" "[$(D branch)]")"; rows_are '[{"branch":null,"n":3}]' "by branch: none"
dq A "$(Q "$FA" "$CNT" "[$(D employee)]")"; rows_are '[{"employee":null,"n":3}]' "by employee: none"
dq A "$(Q "$FA" "$CNT" "[$(D answers.q_pick)]")"; rows_set '[{"answers.q_pick":"Y","n":2},{"answers.q_pick":"N","n":1}]' "the answers themselves are there"
fa_rule() { dq A "$(Q "$FA" "$CNT" '[]' "\"filters\":$1")"; truthy "d.rows.length===1&&d.rows[0].n===$2" "a rule $3: $2"; }
fa_rule "{\"==\":[{\"var\":\"unit\"},$UN1]}" 0 "unit == the sender's own"
fa_rule "{\"in\":[{\"var\":\"unit\"},[$UN1,$UN2,$US]]}" 0 "unit in all three senders' units"
fa_rule "{\"!=\":[{\"var\":\"unit\"},$UN1]}" 3 "unit != the sender's own: all (it was never theirs)"
fa_rule "{\"empty\":[{\"var\":\"unit\"}]}" 3 "unit empty: all"
fa_rule "{\"==\":[{\"var\":\"branch\"},$UBAY]}" 0 "branch =="
dq A "$(Q "$FA" "$CNT" '[]' '' "[{\"dimension\":\"unit\",\"values\":[$UN1]}]")"; truthy "d.rows.length===1&&d.rows[0].n===0" "a global filter on the sender's unit: nothing"
dq A "$(Q "$FA" "$CNT" '[]' '' "[{\"dimension\":\"unit\",\"values\":[$UN]}]")"; truthy "d.rows[0].n===0" "on North, with the sub-units: nothing"
dq A "$(Q "$FA" "$CNT" '[]' '' "[{\"dimension\":\"unit\",\"values\":[$A_UNIT]}]")"; truthy "d.rows[0].n===0" "on the top unit: nothing (a unit filter tests the unit shown)"
dq mgr "$(Q "$FA" "$CNT" "[$(D unit)]")"; rows_are '[{"unit":null,"n":2}]' "the manager: their two, with no unit"
truthy "!JSON.stringify(d).includes('Un-')&&Object.keys(d.labels.unit||{}).length===0" "  and no unit named"
dq mgr "$(Q "$FA" "$CNT" '[]' '' "[{\"dimension\":\"unit\",\"values\":[$UN1]}]")"; truthy "d.rows[0].n===0" "the manager filtering by North1: nothing, so they can't tell who sent which"
dq mgr "$(Q "$FA" "$CNT" '[]' "\"filters\":{\"==\":[{\"var\":\"unit\"},$UN1]}")"; truthy "d.rows[0].n===0" "or with a rule"

# --- results and the units of a sender who may not be told ------------------------------------------

echo "results show an anonymous sender's unit nowhere (round 2)"
rq() { call "$1" POST /results/query "$2"; }   # rq JAR JSON
ru() { # ru JAR FORM FILTERS_JSON: responses by unit_id, with these filters
  rq "$1" "{\"form_id\":$2,\"group_by\":[\"unit_id\"],\"measures\":[\"submissions\"],\"filters\":$3}"
}
resp() { call "$1" POST "$2" "{\"form_id\":$3,\"filters\":$4}"; }   # resp JAR /results/overview FORM FILTERS
none_found() { # none_found FORM FILTERS WHAT: nothing is found by it, in every results route
  ru A "$1" "$2"; truthy "d.rows.length===0" "results/query finds nothing by $3"
  resp A /results/overview "$1" "$2"; truthy "d.responses===0" "  overview: 0 ($3)"
  resp A /results/summary "$1" "$2"; truthy "d.questions.find(q=>q.key==='q_pick').answered===0" "  summary: 0 answers ($3)"
  call A POST /results/export "{\"form_id\":$1,\"format\":\"csv\",\"filters\":$2}"; expect 200 "  export ($3)"
  same "$(printf '%s' "$BODY" | grep -c .)" 1 "  the export holds only its header ($3)"
}
echo "  an anonymous form: Bay, North1 without a subject unit, South about Port"
ru A "$FA2" '{}'
rows_set "[{\"unit_id\":null,\"submissions\":2},{\"unit_id\":$UPORT,\"submissions\":1}]" "by unit_id: only the unit the response is about; the others have none"
none_found "$FA2" "{\"unit_ids\":[$UN1]}" "the sender's unit (North1)"
none_found "$FA2" "{\"unit_ids\":[$UBAY]}" "the sender's unit (Bay)"
none_found "$FA2" "{\"unit_ids\":[$UN],\"include_sub_units\":true}" "North with its sub-units"
none_found "$FA2" "{\"branch_ids\":[$UBAY]}" "the sender's branch"
none_found "$FA2" "{\"unit_ids\":[$US]}" "South, where the sender of the one about Port is"
ru A "$FA2" "{\"unit_ids\":[$UPORT]}"; rows_are "[{\"unit_id\":$UPORT,\"submissions\":1}]" "the unit it is about finds it"
ru A "$FA2" "{\"unit_ids\":[$A_UNIT],\"include_sub_units\":true}"; rows_are "[{\"unit_id\":$UPORT,\"submissions\":1}]" "the top unit, with all under it, finds only that one"
ru A "$FA2" "{\"branch_ids\":[$UPORT]}"; rows_are "[{\"unit_id\":$UPORT,\"submissions\":1}]" "the branch it is about finds it"
resp A /results/overview "$FA2" '{}'; truthy "d.responses===3" "overview: 3 responses in all"
resp A /results/overview "$FA2" "{\"unit_ids\":[$UPORT]}"; truthy "d.responses===1" "overview by the unit it is about: 1"
resp A /results/summary "$FA2" '{}'; truthy "d.questions.find(q=>q.key==='q_pick').answered===3" "summary: 3 answers in all"
resp A /results/summary "$FA2" "{\"unit_ids\":[$UPORT]}"; truthy "d.questions.find(q=>q.key==='q_pick').answered===1" "summary by the unit it is about: 1"
call A POST /results/export "{\"form_id\":$FA2,\"format\":\"csv\"}"; expect 200 "the whole export"
same "$(printf '%s' "$BODY" | grep -c .)" 4 "  a header and 3 responses"
bad_names="$(printf "%s" "$BODY" | grep -c -e Un-North1 -e Un-Bay -e Un-South)"
same "$bad_names" 0 "  with no sender's unit in it"
same "$(printf '%s' "$BODY" | grep -c "Un-Port $S")" 1 "  and the unit it is about, once"
call A POST /results/export "{\"form_id\":$FA2,\"format\":\"csv\",\"filters\":{\"unit_ids\":[$UPORT]}}"; same "$(printf '%s' "$BODY" | grep -c .)" 2 "an export by the unit it is about: its header and 1 response"
call A GET "/results/forms/$FA2/filter-options"; expect 200 "the filter options of the form"
truthy "d.units.map(u=>u.id).sort().join()===[$A_UNIT,$US,$UPORT].sort().join()&&d.branches.map(u=>u.id).join()=='$UPORT'&&!JSON.stringify(d).includes('Un-North')&&!JSON.stringify(d).includes('Un-Bay')" "  Port as a unit and the only branch, with the units above it (HQ, South); no North, no Bay"
sub() { call A GET "/submissions?form_id=$FA2&limit=100&$1"; }
sub ""; truthy "d.total===3" "the submissions list: 3"
sub "unit_id=$UN1"; truthy "d.total===0" "  by the sender's unit: 0"
sub "unit_id=$UN"; truthy "d.total===0" "  by North, with its sub-units: 0"
sub "branch_id=$UBAY"; truthy "d.total===0" "  by the sender's branch: 0"
sub "unit_id=$UPORT"; truthy "d.total===1" "  by the unit it is about: 1"
sub "unit_id=$A_UNIT"; truthy "d.total===1" "  by the top unit: 1 (the others have no unit)"
sub "branch_id=$UPORT"; truthy "d.total===1" "  by the branch it is about: 1"
echo "  the manager of North still counts every response of their units"
ru mgr "$FA2" '{}'; rows_are '[{"unit_id":null,"submissions":2}]' "by unit_id: their 2, with no unit"
resp mgr /results/overview "$FA2" '{}'; truthy "d.responses===2&&d.scope==='units'" "overview: 2"
resp mgr /results/summary "$FA2" '{}'; truthy "d.questions.find(q=>q.key==='q_pick').answered===2" "summary: 2"
ru mgr "$FA2" "{\"unit_ids\":[$UN1]}"; truthy "d.rows.length===0" "asking for North1: nothing, so who sent which can't be told"
ru mgr "$FA2" "{\"unit_ids\":[$UPORT]}"; truthy "d.rows.length===0" "the unit of the one about Port isn't theirs: nothing"
call mgr GET "/submissions?form_id=$FA2&limit=100"; truthy "d.total===2" "the submissions list: 2"
call mgr GET "/submissions?form_id=$FA2&unit_id=$UN1"; truthy "d.total===0" "  by North1: 0"
call mgr GET "/results/forms/$FA2/filter-options"; truthy "d.units.length===0&&d.branches.length===0" "the filter options: no unit"
echo "  the dashboards and the results agree"
dq A "$(Q "$FA2" "$CNT" "[$(D unit)]")"; rows_set "[{\"unit\":null,\"n\":2},{\"unit\":$UPORT,\"n\":1}]" "dashboards, admin: the same groups"
dq mgr "$(Q "$FA2" "$CNT" "[$(D unit)]")"; rows_are '[{"unit":null,"n":2}]' "dashboards, manager: the same"
dq A "$(Q "$FA2" "$CNT" '[]' '' "[{\"dimension\":\"unit\",\"values\":[$UN1]}]")"; truthy "d.rows[0].n===0" "dashboards filtered by North1: 0, as results"
dq A "$(Q "$FA2" "$CNT" '[]' '' "[{\"dimension\":\"unit\",\"values\":[$UPORT]}]")"; truthy "d.rows[0].n===1" "dashboards filtered by Port: 1, as results"
dq A "$(Q "$FA2" "$CNT")"; same "$(get 'd.rows[0].n')" 3 "dashboards count 3, as the overview"

echo "  a form made anonymous afterwards"
ru A "$FL" '{}'; rows_set "[{\"unit_id\":$UN1,\"submissions\":1},{\"unit_id\":$UN2,\"submissions\":1}]" "before: named as always"
ru A "$FL" "{\"unit_ids\":[$UN1]}"; rows_are "[{\"unit_id\":$UN1,\"submissions\":1}]" "  and found by its unit"
call A GET "/results/forms/$FL/filter-options"; truthy "d.units.map(u=>u.id).sort().join()===[$A_UNIT,$UN,$UN1,$UN2].sort().join()" "  its filter options name both units, with those above them"
call A PATCH "/forms/$FL" '{"settings":{"anonymous":true}}'; need 200 "the form is made anonymous"
ru A "$FL" '{}'; rows_are '[{"unit_id":null,"submissions":2}]' "after: by unit_id, none"
none_found "$FL" "{\"unit_ids\":[$UN1]}" "North1, now an anonymous sender's"
none_found "$FL" "{\"unit_ids\":[$UN2]}" "North2"
none_found "$FL" "{\"unit_ids\":[$UN],\"include_sub_units\":true}" "North with its sub-units"
resp A /results/overview "$FL" '{}'; truthy "d.responses===2" "overview: still 2"
resp mgr /results/overview "$FL" '{}'; truthy "d.responses===2&&d.scope==='units'" "the manager still counts both"
ru mgr "$FL" '{}'; rows_are '[{"unit_id":null,"submissions":2}]' "  with no unit"
call A GET "/results/forms/$FL/filter-options"; truthy "d.units.length===0&&d.branches.length===0" "the filter options: no unit"
call A GET "/submissions?form_id=$FL&unit_id=$UN1&limit=100"; truthy "d.total===0" "the submissions list by North1: 0"
call A GET "/submissions?form_id=$FL&limit=100"; truthy "d.total===2" "  unfiltered: 2"
dq A "$(Q "$FL" "$CNT" "[$(D unit)]")"; rows_are '[{"unit":null,"n":2}]' "dashboards agree"
call A POST /results/export "{\"form_id\":$FL,\"format\":\"csv\"}"; same "$(printf '%s' "$BODY" | grep -c 'Un-North')" 0 "the export has no unit of theirs"

echo "  a response anonymised by retention"
ru A "$FR" '{}'; rows_set "[{\"unit_id\":null,\"submissions\":1},{\"unit_id\":$UN2,\"submissions\":1}]" "by unit_id: the anonymised one has none, the other keeps North2"
ru A "$FR" "{\"unit_ids\":[$UN1]}"; truthy "d.rows.length===0" "North1 finds nothing"
ru A "$FR" "{\"unit_ids\":[$UN2]}"; rows_are "[{\"unit_id\":$UN2,\"submissions\":1}]" "North2 finds only the named one"
resp A /results/overview "$FR" "{\"unit_ids\":[$UN1]}"; truthy "d.responses===0" "overview by North1: 0"
resp mgr /results/overview "$FR" '{}'; truthy "d.responses===2" "the manager counts both"
dq A "$(Q "$FR" "$CNT" "[$(D unit)]")"; rows_set "[{\"unit\":null,\"n\":1},{\"unit\":$UN2,\"n\":1}]" "dashboards agree"
echo "  named responses, as before"
ru A "$F1" '{}'; rows_set "[{\"unit_id\":$UN1,\"submissions\":3},{\"unit_id\":$UN2,\"submissions\":1},{\"unit_id\":$UBAY,\"submissions\":1},{\"unit_id\":$US,\"submissions\":3},{\"unit_id\":$UPORT,\"submissions\":1}]" "by unit_id on the named form"
ru A "$F1" "{\"unit_ids\":[$UN1],\"include_sub_units\":true}"; rows_set "[{\"unit_id\":$UN1,\"submissions\":3},{\"unit_id\":$UBAY,\"submissions\":1}]" "North1 and the branch under it"
resp A /results/overview "$F1" "{\"unit_ids\":[$UN1],\"include_sub_units\":true}"; truthy "d.responses===4" "overview: 4"
dq A "$(Q "$F1" "$CNT" '[]' '' "[{\"dimension\":\"unit\",\"values\":[$UN1]}]")"; truthy "d.rows[0].n===4" "the dashboard agrees: 4"
call A GET "/results/forms/$F1/filter-options"; truthy "d.units.map(u=>u.id).sort().join()===[$A_UNIT,$UN,$UN1,$UN2,$US,$UBAY,$UPORT].sort().join()&&d.branches.map(u=>u.id).sort().join()===[$UBAY,$UPORT].sort().join()" "filter options: the 5 units with those above them, 2 branches"
call A GET "/submissions?form_id=$F1&unit_id=$UN1&limit=100"; truthy "d.total===4" "the submissions list by North1: 4"
call mgr GET "/submissions?form_id=$F1&limit=100"; truthy "d.total===5" "the manager's list: 5"
resp mgr /results/overview "$F1" '{}'; truthy "d.responses===5" "the manager's overview: 5"


# --- text answers --------------------------------------------------------------------------

echo "text answers can't be read through any dimension, filter or measure"
for field in answers.q_note answers.q_mail; do
  dq A "$(Q "$F" "$CNT" "[$(D $field)]")"; refused 422 dashboards.unknown_field "$field as a dimension"
  dq A "$(Q "$F" "[$(M count $field n)]")"; refused 422 dashboards.unknown_field "$field as a measure"
  dq A "$(Q "$F" "$CNT" '[]' "\"sort\":[{\"by\":\"$field\"}]")"; expect 422 "$field as a sort"
done
dq A "$(Q "$F" "$CNT" '[]' '' '[{"dimension":"answers.q_note","values":["hello"]}]')"; truthy "d.rows[0].n===9&&d.applied_filters.length===0" "a text as a global filter is skipped, never searched"
call A GET "/dashboards/sources/forms/$F"; truthy "!/hello|a@example.com|only a note/.test(JSON.stringify(d))" "the fields of the form hold no answer"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_color)]")"; truthy "!/Purple|Orange/.test(JSON.stringify(d))" "\"Other\" texts aren't in a chart of the question"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_color),$(D answers.q_drop)]")"; truthy "!/Purple|Orange/.test(JSON.stringify(d))" "nor in a chart of two dimensions"
dq A "$(Q "$F" "$CNT" "[$(D answers.q_color)]" '' "[{\"dimension\":\"answers.q_color\",\"values\":[\"__other__\"]}]")"; truthy "!/Purple|Orange/.test(JSON.stringify(d))&&d.rows.length===1&&d.rows[0]['answers.q_color']==='__other__'" "nor when they are filtered for"
dq A "$(Q "$F" "$CNT" '[]' "\"filters\":{\"in\":[$CLR,[\"Purple\",\"Orange\"]]}")"; truthy "d.rows[0].n===0" "nor asked for by a rule (in a list)"
dq A "$(Q "$F" "$CNT" '[]' "\"filters\":{\"any_of\":[$CLR,[\"Purple\"]]}")"; truthy "d.rows[0].n===0" "or by any_of"

# --- SQL injection -----------------------------------------------------------------------------

echo "SQL injection strings"
INJ1="'; DROP TABLE dashboards; --"
INJ3="x') OR ('1'='1"
INJ_JSON1="$(node -e "console.log(JSON.stringify(process.argv[1]))" "$INJ1")"
INJ_JSON3="$(node -e "console.log(JSON.stringify(process.argv[1]))" "$INJ3")"
INJ_W="$(widget w1 0 0 4 2 "$(printf '{"schema":"chart/1.0","type":"kpi","title":%s,"query":{"source":{"type":"form","form_id":%s},"measures":[{"name":"n","agg":"count","label":%s}],"dimensions":[]}}' "$INJ_JSON1" "$F" "$INJ_JSON3")")"
call A POST /dashboards "{\"name\":$INJ_JSON1,\"description\":$INJ_JSON3,\"definition\":{\"schema\":\"dashboard/1.0\",\"widgets\":[$INJ_W],\"filters\":[{\"id\":\"f1\",\"dimension\":\"unit\",\"label\":$INJ_JSON1}]}}"
expect 201 "a name, description, title, measure label and filter label made of SQL"
DI=$(get d.id)
same "$(get d.name)" "$INJ1" "  the name is kept as plain text"
same "$(get 'd.definition.filters[0].label')" "$INJ1" "  and a filter's label"
same "$(get 'd.definition.widgets[0].chart.query.measures[0].label')" "$INJ3" "  and a measure's label"
same "$(get 'd.definition.widgets[0].chart.title')" "$INJ1" "  and a title"
same "$(get d.description)" "$INJ3" "  and the description"
call A GET /dashboards; expect 200 "the table is still there"
call A GET "/dashboards?q=$(node -e "console.log(encodeURIComponent(process.argv[1]))" "' OR 1=1 --")"; truthy "d.total===0" "a search of ' OR 1=1 -- finds nothing (not everything)"
call A GET "/dashboards?q=$(node -e "console.log(encodeURIComponent(process.argv[1]))" "%")"; truthy "d.total===0" "a search of % is a % (no dashboard has one)"
call A GET "/dashboards?q=$(node -e "console.log(encodeURIComponent(process.argv[1]))" "DROP TABLE")"; truthy "d.total===1&&d.items[0].id===$DI" "a search for words in it finds it"
call A GET "/dashboards/queries"; expect 200 "saved queries answer"
call A POST /dashboards/queries "{\"name\":$INJ_JSON1,\"definition\":$(chart kpi k "$F" "$CNT")}"; expect 201 "a saved query named with SQL"; QI1=$(get d.id)
same "$(get d.name)" "$INJ1" "  kept as plain text"
call A DELETE "/dashboards/queries/$QI1"; expect 204 "  and deleted"
for value in "$INJ1" "$INJ3" "' OR 1=1 --" '\' ; do
  J="$(node -e "console.log(JSON.stringify(process.argv[1]))" "$value")"
  dq A "$(Q "$F" "$CNT" '[]' '' "[{\"dimension\":\"status\",\"values\":[$J]},{\"dimension\":\"answers.q_color\",\"values\":[$J]}]")"
  truthy "d.rows.length===1&&d.rows[0].n===0" "global filter value $(printf '%s' "$value" | head -c 14): no response (not all)"
  dq A "$(Q "$F" "$CNT" '[]' "\"filters\":{\"or\":[{\"==\":[$CLR,$J]},{\"in\":[$CLR,[$J]]},{\"any_of\":[$TAGS,[$J]]}]}")"
  truthy "d.rows.length===1&&d.rows[0].n===0" "rule value $(printf '%s' "$value" | head -c 14): none"
done
dq A "$(Q "$F" "$CNT" "[{\"field\":\"answers.q_color') OR 1=1 --\"}]")"; expect 422 "a field name with SQL in it"
dq A "$(Q "$F" "[{\"name\":\"n; DROP TABLE x\",\"agg\":\"count\"}]")"; expect 422 "a measure name with SQL in it"
dq A "$(Q "$F" "$CNT" "[$(D submitted_at)]" "\"sort\":[{\"by\":\"submitted_at; --\"}]")"; expect 422 "a sort with SQL in it"
dq A "$(Q "$F" "$CNT" "[$(D submitted_at "day; drop")]")"; expect 422 "a bucket with SQL in it"
dq A "$(Q "$F" "$CNT" '[]' '' '[{"dimension":"unit; --","values":[1]}]')"; expect 422 "a filter's dimension with SQL in it"
dq A "$(Q "$F" "$CNT" '[]' '' '[{"dimension":"unit","values":["1 OR 1=1"]}]')"; refused 422 dashboards.filter_unsupported "a unit that is SQL"
dq A "$(Q "$F" "$CNT" '[]' '' '[{"dimension":"submitted_at","from":"2026-01-01'"'"' OR 1=1 --"}]')"; expect 422 "a date that is SQL"
call A DELETE "/dashboards/$DI"; expect 204 "the dashboard of SQL is deleted"
call A GET /dashboards; expect 200 "every table still answers after all that"

# --- the audit log -------------------------------------------------------------------------------

echo "the audit log"
call A POST /dashboards "$(dash "Audited $SECRET" "$(widget w1 0 0 4 2 "$(chart bar "Title $TTXT" "$F" "$CNT" "[$(D answers.q_color)]" "\"filters\":{\"==\":[$CLR,\"$VTXT\"]}")"),$W2" "{\"id\":\"f1\",\"dimension\":\"answers.q_color\",\"label\":\"Label $VTXT\"}")"
need 201 "a dashboard to audit"; DA=$(get d.id); EA=$(get d.etag)
call A PATCH "/dashboards/$DA" '{"name":"Audited again"}' -H "If-Match: $EA"; need 200 "changed"
call A DELETE "/dashboards/$DA"; need 204 "deleted"
call A POST /dashboards/queries "{\"name\":\"Audited q $S\",\"definition\":$(chart bar "Title $TTXT" "$F" "$CNT" "[$(D answers.q_color)]" "\"filters\":{\"==\":[$CLR,\"$VTXT\"]}")}"; need 201 "a query to audit"; QAU=$(get d.id)
call A DELETE "/dashboards/queries/$QAU"; need 204 "deleted"
call A GET "/audit/events?entity_type=dashboard&entity_id=$DA&limit=100"; expect 200 "the dashboard's entries"
truthy "['created','updated','deleted'].every(a=>d.items.some(i=>i.action==='dashboard.'+a))" "  created, updated and deleted are logged"
truthy "d.items.find(i=>i.action==='dashboard.created').data.widgets===2&&d.items.find(i=>i.action==='dashboard.created').data.title==='Audited $SECRET'" "  with its name and its number of widgets"
truthy "!/$TTXT|$QTXT|$VTXT|q_color|Colour/.test(JSON.stringify(d.items))" "  and no title, question, filter or value"
call A GET "/audit/events?entity_type=saved_query&entity_id=$QAU&limit=100"; expect 200 "the saved query's entries"
truthy "['created','deleted'].every(a=>d.items.some(i=>i.action==='saved_query.'+a))&&!/$TTXT|$QTXT|$VTXT|q_color|Colour/.test(JSON.stringify(d.items))" "  created and deleted, with no question text"
call A GET "/audit/events?action=dashboard.created&limit=100"; truthy "!/$QTXT|$VTXT/.test(JSON.stringify(d.items))" "the log by action: the same"

# --- an ended subscription -------------------------------------------------------------------------

echo "an ended subscription"
YESTERDAY="$(node -e "const d=new Date();d.setUTCDate(d.getUTCDate()-1);console.log(d.toISOString().slice(0,10))")"
call plat PATCH "/organisations/$A_ORG" "{\"subscription_end\":\"$YESTERDAY\"}"; need 200 "platform ends A's subscription"
dq A "$(Q "$F" "$CNT")"; truthy "d.rows[0].n===9" "a query still runs (it reads only)"
call A GET /dashboards; expect 200 "the list too"
call A POST /dashboards "$(dash "Late $S" "")"; refused 403 organisations.subscription_expired "but a dashboard can't be saved"
call A POST /dashboards/queries "{\"name\":\"late\",\"definition\":$(chart kpi k "$F" "$CNT")}"; refused 403 organisations.subscription_expired "nor a query"
call plat PATCH "/organisations/$A_ORG" '{"subscription_end":null}'; need 200 "and restores it"
call A POST /dashboards "$(dash "Back $S" "")"; expect 201 "saving works again"

# --- B against A -----------------------------------------------------------------------------------

echo "organisation B on A's data"
call A POST /dashboards "$(dash "A's $SECRET" "$W1,$W2" "$FILTERS")"; need 201 "A's dashboard"; DA1=$(get d.id); EA1=$(get d.etag)
call A POST /dashboards/queries "{\"name\":\"A's query $SECRET\",\"definition\":$(chart kpi k "$F" "$CNT")}"; need 201 "A's query"; QA1=$(get d.id)
twin() { # twin METHOD PATH_OF_A PATH_OF_NOTHING JSON WHAT: B gets what it gets for an id nobody has
  call B "$1" "$2" "$4" -H "If-Match: $EA1"; local mine="$CODE $BODY"
  call B "$1" "$3" "$4" -H "If-Match: $EA1"
  if [ "$CODE" = 404 ] && [ "$mine" = "$CODE $BODY" ]; then pass "404 the same as no id: $5"
  else bad "$5: A's id gave \"$(echo "$mine" | head -c 160)\", an unknown one \"$(echo "$CODE $BODY" | head -c 160)\""; fi
}
twin GET "/dashboards/$DA1" /dashboards/999999999 "" "read a dashboard"
twin PATCH "/dashboards/$DA1" /dashboards/999999999 '{"name":"hacked"}' "change a dashboard"
twin DELETE "/dashboards/$DA1" /dashboards/999999999 "" "delete a dashboard"
twin GET "/dashboards/sources/forms/$F" /dashboards/sources/forms/999999999 "" "the fields of a form"
twin GET "/dashboards/ready-made/$F" /dashboards/ready-made/999999999 "" "a form's ready-made dashboard"
twin DELETE "/dashboards/queries/$QA1" /dashboards/queries/999999999 "" "delete a saved query"
call B POST /dashboards/query "$(Q "$F" "$CNT")"; A_FORM_ANSWER="$CODE $BODY"
call B POST /dashboards/query "$(Q 999999999 "$CNT")"; same "$A_FORM_ANSWER" "$CODE $BODY" "a query on A's form is the query on no form"
expect 404 "  a 404"
call B POST /dashboards "$(dash "B $S" "$W1")"; BAD1="$CODE $BODY"; refused 422 dashboards.form_unavailable "B saves a chart of A's form"
call B POST /dashboards "$(dash "B $S" "$(widget w1 0 0 4 2 "$(chart kpi "x" 999999999 "$CNT")")")"; same "$BAD1" "$CODE $BODY" "  the same as for a form that doesn't exist"
call B POST /dashboards/queries "{\"name\":\"b\",\"definition\":$(chart kpi k "$F" "$CNT")}"; refused 422 dashboards.form_unavailable "B saves a query on it"
call B POST /dashboards "$(dash "B $S" "$(widget w1 0 0 4 2 "$(chart kpi "x" "$FB" "$CNT")")")"; need 201 "B saves a dashboard of its own form"; DB=$(get d.id)
call B PATCH "/dashboards/$DB" "{\"definition\":$(dash x "$W1" | js 'JSON.stringify(d.definition)')}" -H "If-Match: $(get d.etag)"; refused 422 dashboards.form_unavailable "B changes its own to hold A's form"
call B POST /dashboards/queries "{\"name\":\"B's query $SECRET\",\"definition\":$(chart kpi k "$FB" "$CNT")}"; need 201 "B's query"; QB=$(get d.id)
call B GET /dashboards; truthy "d.total===1&&d.items[0].id===$DB&&!JSON.stringify(d).includes('$SECRET')" "B lists only its own dashboard"
truthy "!JSON.stringify(d).includes('Main')&&!JSON.stringify(d).includes('Mixed')" "  none of A's"
call B GET "/dashboards?q=$SECRET"; truthy "d.items.every(i=>i.id===$DB)" "searching for A's word finds none of A's"
call B GET /dashboards/queries; truthy "d.items.map(i=>i.id).join()==='$QB'" "B's saved queries: only its own"
call B GET "/dashboards/queries?form_id=$F"; truthy "d.items.length===0" "  none by A's form id"
call B GET /dashboards/sources; truthy "d.items.map(i=>i.form_id).join()==='$FB'&&d.items.length===1" "B's sources: its form only"
call A GET "/dashboards/$DB"; refused 404 dashboards.not_found "A can't read B's dashboard"
dq A "$(Q "$FB" "$CNT")"; refused 404 forms.not_found "or query B's form"
call A DELETE "/dashboards/queries/$QB"; refused 404 dashboards.query_not_found "or delete B's query"
for route in "GET|/dashboards" "POST|/dashboards/query" "GET|/dashboards/sources" "GET|/dashboards/$DA1" "GET|/dashboards/queries" "GET|/dashboards/ready-made/$F"; do
  IFS='|' read -r method path <<< "$route"
  call - "$method" "$path" "$([ "$method" = POST ] && Q "$F" "$CNT")"; expect 401 "not signed in: $method $path"
done
echo "  planting A's ids in B's queries and filters"
dq B "$(Q "$FB" "$CNT")"; truthy "d.rows[0].n===2&&d.scope==='organisation'" "B's own count"
dq B "$(Q "$FB" "$CNT" '[]' '' "[{\"dimension\":\"unit\",\"values\":[$UN1,$UN2,$US,$A_UNIT,$UN]}]")"; truthy "d.rows.length===0||d.rows[0].n===0" "A's units as B's unit filter: no response counted"
dq B "$(Q "$FB" "$CNT" '[]' '' "[{\"dimension\":\"unit\",\"values\":[$B_UNIT,$A_UNIT]}]")"; truthy "d.rows.length===1&&d.rows[0].n===2" "B's unit with A's: only B's own is looked at"
dq B "$(Q "$FB" "$CNT" '[]' '' "[{\"dimension\":\"employee\",\"values\":[${E[n1]},${E[mgr]}]}]")"; truthy "d.rows[0].n===0" "A's employees as an employee filter"
dq B "$(Q "$FB" "$CNT" '[]' '' "[{\"dimension\":\"branch\",\"values\":[$UBAY,$UPORT]}]")"; truthy "d.rows[0].n===0" "A's branches"
dq B "$(Q "$FB" "$CNT" '[]' "\"filters\":{\"in\":[{\"var\":\"unit\"},[$UN1,$US,$UPORT]]}")"; truthy "d.rows[0].n===0" "A's units in a stored rule"
dq B "$(Q "$FB" "$CNT" '[]' "\"filters\":{\"or\":[{\"==\":[{\"var\":\"employee\"},${E[n1]}]},{\"==\":[{\"var\":\"branch\"},$UBAY]}]}")"; truthy "d.rows[0].n===0" "A's employee and branch in a stored rule"
dq B "$(Q "$FB" "$CNT" "[$(D unit),$(D employee),$(D branch)]")"; truthy "!/Un-|Zanzibar|Pn1/.test(JSON.stringify(d))&&Object.keys(d.labels.unit||{}).every(k=>k==='$B_UNIT')" "B's units, employees and branches: none of A's named"
dq B "$(Q "$FB" "$CNT" '[]' '' "[{\"dimension\":\"answers.q_color\",\"values\":[\"Red\"]}]")"; truthy "d.rows[0].n===2&&d.applied_filters.length===0" "A's question key as a global filter: skipped"
dq B "$(Q "$FB" "$CNT" '[]' "\"filters\":{\"==\":[$CLR,\"Red\"]}")"; refused 422 dashboards.unknown_field "and in a rule: not a field of B's form"
# a subject that is A's
mkform B FBS "{\"name\":\"B subjects $SECRET\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"settings\":{\"subject\":{\"employee\":\"optional\",\"unit\":\"optional\"}},\"fields\":[{\"key\":\"q_x\",\"question\":\"X\",\"type\":\"single_choice\",\"options\":[\"a\",\"b\"],\"order\":0}]}"
call B POST /submissions/start "{\"form_id\":${ID[FBS]},\"subject_unit_id\":$UN1}"; refused 404 submissions.subject_not_found "B can't make a response about A's unit"
call B POST /submissions/start "{\"form_id\":${ID[FBS]},\"subject_employee_id\":${E[n1]}}"; refused 404 submissions.subject_not_found "or about A's employee"
call A GET "/dashboards/$DA1"; truthy "d.definition.widgets.length===2&&d.name==='A\'s $SECRET'" "A's dashboard is as it was"
call A GET /dashboards; truthy "d.items.some(i=>i.id===$DA1)" "A's list still has it"

# --- how long the charts take on a form of 20,000 responses -------------------------------------------

echo "timing: one throwaway form with 20,000 responses"
mkform A FT "{\"name\":\"Timing $SECRET\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"fields\":[
 {\"key\":\"q_choice\",\"question\":\"Choice\",\"type\":\"single_choice\",\"options\":[\"A\",\"B\",\"C\",\"D\"],\"order\":0},
 {\"key\":\"q_multi\",\"question\":\"Several\",\"type\":\"multi_choice\",\"options\":[\"A\",\"B\",\"C\",\"D\"],\"order\":1},
 {\"key\":\"q_num\",\"question\":\"Number\",\"type\":\"number\",\"order\":2}]}"
FT=${ID[FT]}
call A GET "/forms/$FT"; FT_VERSION=$(get d.current_version.id)
call A GET /auth/session; ADMIN_ID=$(get d.user.id)
START=$(date +%s)
# as cx_system, in bulk, in the throwaway organisation; five units' people answer in turn
timeout 300 bash -c 'cd "$0" && PYTHONUTF8=1 "$1" - "${@:2}"' "$API_DIR" "$PY" "$A_ORG" "$FT" "$FT_VERSION" "${ID[FT.q_choice]}" "${ID[FT.q_multi]}" "${ID[FT.q_num]}" "${E[n1]}" "${E[n2]}" "${E[bay]}" "${E[s]}" "${E[port]}" > "$TMP/bulk.log" 2>&1 <<'PYEOF'
import sys
from sqlalchemy import text
from db import system_session

org, form, version, f_choice, f_multi, f_num, *people = map(int, sys.argv[1:])
with system_session() as db:
    db.execute(text("""
        with ins as (
          insert into submissions (form_id, organisation_id, form_version_id, user_id, status, answers, started_at, submitted_at, attempt_number)
          select :form, :org, :version, (:people)[1 + i % 5], 'submitted', '{}'::json, t, t, 1
          from (select i, now() - (i % 400) * interval '1 day' - (i % 86400) * interval '1 second' as t from generate_series(1, 20000) i) g
          returning id, user_id, submitted_at
        ), q as (
          select * from (values (:f_choice, 'q_choice', 'single_choice'), (:f_multi, 'q_multi', 'multi_choice'), (:f_num, 'q_num', 'number')) v(field_id, k, type)
        )
        insert into submission_values (submission_id, organisation_id, form_id, form_version_id, field_id, question_key, question_type,
                                       value_text, value_number, value_json, unit_id, submitted_at)
        select ins.id, :org, :form, :version, q.field_id, q.k, q.type,
               case when q.k = 'q_choice' then (array['A','B','C','D'])[1 + ins.id % 4] end,
               case when q.k = 'q_num' then (ins.id % 100) end,
               case when q.k = 'q_multi' then (case when ins.id % 3 = 0 then '["A","B"]' when ins.id % 3 = 1 then '["C"]' else '["A","B","C","D"]' end)::jsonb end,
               e.unit_id, ins.submitted_at
        from ins join q on true join employees e on e.id = ins.user_id
    """), {"form": form, "org": org, "version": version, "people": people, "f_choice": f_choice, "f_multi": f_multi, "f_num": f_num})
    db.commit()
    print(db.execute(text("select count(*) from submissions where form_id = :f"), {"f": form}).scalar())
PYEOF
BULK_CODE=$?
echo "  inserted in $(( $(date +%s) - START )) s (exit $BULK_CODE): $(tail -1 "$TMP/bulk.log" | head -c 300)"
if [ "$BULK_CODE" = 0 ] && [ "$(tail -1 "$TMP/bulk.log")" = 20000 ]; then
  pass "20,000 responses inserted for the timing"
  # Postgres refreshes its statistics itself a minute or so after a bulk insert; until
  # then it may plan for an empty form (minutes instead of 0.2 s), so do it now, as the tables' owner
  api_py - <<'PYEOF' > /dev/null 2>&1 || bad "the statistics weren't refreshed: the timings below may be far too high"
import os
import db  # noqa: F401  reads .env
from sqlalchemy import create_engine, text
with create_engine(os.environ["MIGRATIONS_DATABASE_URL"], isolation_level="AUTOCOMMIT").connect() as c:
    c.execute(text("analyze submissions"))
    c.execute(text("analyze submission_values"))
PYEOF
  # the statement's own time, in the API's code with the caller's units: not the internet's
  api_py - "$A_ORG" "$FT" "$ADMIN_ID" "${E[mgr]}" "$UN" "$UN1" "$UN2" "$UBAY" > "$TMP/timing.log" 2>&1 <<'PYEOF'
import statistics, sys, time

import models  # noqa: F401
from sqlalchemy import text

from common.db_scope import enter_organisation
from db import SessionLocal
from modules.auth.dto import EmployeePrincipal
from config import DashboardsEnv
from modules.dashboards import repository, service
from common.errors import AppError
from modules.dashboards.dto import QueryRun

org, form, admin_id, manager_id, north, n1, n2, bay = map(int, sys.argv[1:9])
admin = EmployeePrincipal(id=admin_id, jti="t", organisation_id=org, is_admin=True, permissions=["dashboards:read"])
manager = EmployeePrincipal(
    id=manager_id, jti="t", organisation_id=org, permissions=["submissions:read", "dashboards:read"],
    unit_id=north, assigned_unit_ids=[north, n1, n2, bay],
)
source = {"type": "form", "form_id": form}
count = [{"name": "n", "agg": "count"}]
charts = {
    "KPI (count)": {"source": source, "measures": count},
    "daily line": {"source": source, "measures": count, "dimensions": [{"field": "submitted_at", "bucket": "day"}], "limit": 10000},
    "two-dimension bar (unit x choice)": {"source": source, "measures": count, "dimensions": [{"field": "unit"}, {"field": "answers.q_choice"}]},
    "multi-choice bar": {"source": source, "measures": count, "dimensions": [{"field": "answers.q_multi"}]},
}
# measured past the API's own 10 s limit, to see how long a chart that is refused would take
DashboardsEnv.DASHBOARD_QUERY_TIMEOUT_MS = 180_000
spent = []
original = repository.run_chart


def timed(db, statement, *, timeout_ms):
    start = time.perf_counter()
    try:
        return original(db, statement, timeout_ms=timeout_ms)
    finally:
        spent.append(time.perf_counter() - start)


repository.run_chart = timed
with SessionLocal() as db:
    enter_organisation(db, org)
    trips = []
    for _ in range(7):
        start = time.perf_counter()
        db.execute(text("select 1"))
        trips.append(time.perf_counter() - start)
    print(f"  one empty round trip to the database: {min(trips) * 1000:.0f} ms (the internet's share of each figure)")
    for who, person in (("admin", admin), ("unit manager", manager)):
        for name, query in charts.items():
            spent.clear()
            rows = 0
            for _ in range(3):
                try:
                    result = service.run_query(db, QueryRun.model_validate({"query": query}), person, locale="en")
                    rows = len(result.rows)
                    if spent and spent[-1] > 5:
                        break
                except AppError as exc:
                    print(f"  {who:12} {name:34} refused: {exc.status_code}")
                    db.rollback()
                    break
            ms = [s * 1000 for s in spent] or [0]
            print(f"  {who:12} {name:34} {rows:6} rows  statement {min(ms):7.0f} ms best, {statistics.median(ms):7.0f} ms median of 3")
print("done")
PYEOF
  cat "$TMP/timing.log" | sed 's/^/  /' | head -30
  grep -q "^done" "$TMP/timing.log" && pass "the timings ran" || bad "the timings stopped :: $(tail -3 "$TMP/timing.log" | head -c 500)"
else
  bad "the 20,000 responses weren't inserted in time :: $(tail -3 "$TMP/bulk.log" | head -c 400)"
fi
# the responses are taken away at once, not left for the organisation's removal
api_py - "$FT" <<'PYEOF' > /dev/null 2>&1
import sys
from sqlalchemy import text
from db import system_session
with system_session() as db:
    db.execute(text("delete from submission_values where form_id = :f"), {"f": int(sys.argv[1])})
    db.execute(text("delete from submissions where form_id = :f"), {"f": int(sys.argv[1])})
    db.commit()
PYEOF


# --- the database, directly -----------------------------------------------------------------------------

echo "the database asked directly as cx_app"
api_py - "$A_ORG" "$B_ORG" "$DA1" "$DB" "$QA1" "$QB" "$F" "$FB" > "$TMP/probe.log" 2>&1 <<'PYEOF'
import sys

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from common.db_scope import enter_organisation
from db import SessionLocal

A, B, D_A, D_B, Q_A, Q_B, F_A, F_B = map(int, sys.argv[1:9])


def attempt(organisation, sql, **params):
    """Runs it as cx_app and rolls it back: (what it returned or changed, None)
    or (None, the database's refusal)."""
    with SessionLocal() as db:
        if organisation is not None:
            enter_organisation(db, organisation)
        try:
            result = db.execute(text(sql), params)
            return (result.scalar() if result.returns_rows else result.rowcount), None
        except DBAPIError as exc:
            return None, str(exc.orig).splitlines()[0]
        finally:
            db.rollback()


def check(ok, what, got):
    print(f"  ok    {what}" if ok else f"  FAIL  {what} :: {got}", flush=True)


def denied(got, reason):
    return got[1] is not None and reason in got[1]


# the table, the column to find a row of A's by, and that row
for table, column, a_id in (("dashboards", "id", D_A), ("saved_queries", "id", Q_A), ("data_sources", "form_id", F_A)):
    count = f"select count(*) from public.{table} where {column} = :id"
    got = attempt(B, count, id=a_id)
    check(got == (0, None), f"{table}: B can't read A's", got)
    got = attempt(A, count, id=a_id)
    check(got[1] is None and got[0] >= 1, f"{table}: A reads its own", got)
    got = attempt(None, f"select count(*) from public.{table}")
    check(got == (0, None), f"{table}: nothing with no organisation set", got)
    got = attempt(B, f"select count(*) from public.{table} where organisation_id = :a", a=A)
    check(got == (0, None), f"{table}: B asking for A's organisation by its id", got)
    got = attempt(B, f"delete from public.{table} where {column} = :id", id=a_id)
    check(got == (0, None), f"{table}: B can't delete A's", got)
    got = attempt(B, f"update public.{table} set organisation_id = organisation_id where {column} = :id", id=a_id)
    check(got == (0, None), f"{table}: B can't change A's", got)
    got = attempt(None, f"delete from public.{table} where {column} = :id", id=a_id)
    check(got == (0, None), f"{table}: no organisation set can't delete A's", got)

dash = "insert into public.dashboards (organisation_id, name, definition, form_ids) values (:o, 'x', '{}'::jsonb, '{}')"
got = attempt(B, dash, o=A)
check(denied(got, "row-level security"), "dashboards: B can't add one for A", got)
got = attempt(B, dash, o=B)
check(got == (1, None), "dashboards: B can add to its own", got)
got = attempt(None, dash, o=B)
check(denied(got, "row-level security"), "dashboards: nor with no organisation set", got)
query = "insert into public.saved_queries (organisation_id, name, form_id, definition) values (:o, 'x', :f, '{}'::jsonb)"
got = attempt(B, query, o=A, f=F_A)
check(denied(got, "row-level security"), "saved_queries: B can't add one for A", got)
got = attempt(B, query, o=B, f=F_B)
check(got == (1, None), "saved_queries: B can add to its own", got)
source = "insert into public.data_sources (organisation_id, form_id, snapshot) values (:o, :f, '{}'::jsonb)"
got = attempt(B, source, o=A, f=F_A)
check(denied(got, "row-level security"), "data_sources: B can't add one for A", got)
got = attempt(B, source + " on conflict (organisation_id, form_id) do nothing", o=B, f=F_B)
check(got is not None and got[1] is None, "data_sources: B can add to its own", got)
print("done")
PYEOF
code=$?
grep -E "^  (ok|FAIL)" "$TMP/probe.log"
grep -oE "^  (ok|FAIL)" "$TMP/probe.log" | tr -d ' ' > "$TMP/tally.probe"
if ! grep -q "^done" "$TMP/probe.log"; then bad "the probe stopped early (exit $code) :: $(tail -3 "$TMP/probe.log" | head -c 600)"; fi

# --- the timeout ---------------------------------------------------------------------------------------

echo "the query timeout: a second API with DASHBOARD_QUERY_TIMEOUT_MS=1"
(cd "$API_DIR" && DASHBOARD_QUERY_TIMEOUT_MS=1 exec "$PY" scripts.py dev --port "$PORT2" --no-reload > "$TMP/api2.log" 2>&1) & API2_PID=$!
wait_for "http://localhost:$PORT2/docs" 90
# the run is long: the sign-ins of the first minutes have run out
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in again"
MAIN_API="$API"; API="http://localhost:$PORT2"
login A2 "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in on the second API"
HEAVY="$(Q "$F" "[$(M avg answers.q_num avg),$(M count answers.q_scale c)]" "[$(D unit),$(D answers.q_tags),$(D answers.q_color),$(D submitted_at week)]")"
dq A2 "$HEAVY"; refused 504 dashboards.query_timeout "a chart query past 1 ms: 504, with its code"
call A2 GET /dashboards; expect 200 "the next ordinary request works"
call A2 GET /dashboards/sources; expect 200 "and another"
call A2 POST /results/overview "{\"form_id\":$F}"; expect 200 "the results queries aren't limited by it"
dq A2 "$HEAVY"; refused 504 dashboards.query_timeout "the same chart again: the same answer"
call A2 GET "/dashboards/ready-made/$F"; refused 504 dashboards.query_timeout "a ready-made dashboard asks the database too"
call A2 POST /dashboards "$(dash "Timeout $S" "$W1,$W2" "$FILTERS")"; expect 201 "saving a dashboard compiles but never runs a query: it works"
call A2 GET /auth/session; expect 200 "the session is fine"
API="$MAIN_API"
call A GET /dashboards; expect 200 "and the normal API is as it was"
dq A "$HEAVY"; expect 200 "the same chart runs with the normal limit"

checks=$(cat "$TMP"/tally.* | wc -l); fails=$(cat "$TMP"/tally.* | grep -c FAIL)
echo "$fails finding(s) in $checks checks"
[ "$fails" = 0 ]
