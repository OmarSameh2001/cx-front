#!/usr/bin/env bash
# Data tables (E3.4, T3.4.5) with plain curl, against the real database and an
# API signed in as cx_app and cx_system. Needs the 2f3a4b5c6d7e migration.
#
# Two organisations: A defines a table and its rows (types, filters, sorting,
# If-Match, changes of columns over rows, access by role, audit); B's admin,
# holding every permission in B, gets a 404 on every route of A's and can't
# name A's roles. Then the database is asked directly as cx_app: B can't reach
# A's tables or rows, and a row can't be in another organisation than its
# table. All of that is rolled back.
#
# Needs both roles' URLs: from cx-api/db-roles/.env (scripts.py db:roles) if
# it's there, or else from cx-api/.env.
# Starts its own cx-api on $PORT (default 8028) and stops it at the end.
# Writes: the two organisations of the isolation fixture (tag dtcurl) and
# everything in them, removed at the end (KEEP=1 keeps them).
#   Usage: bash e2e/data-tables-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/data-tables-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
PORT="${PORT:-8028}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=dtcurl
NET="10.221.$((RANDOM % 250 + 1))"
IP="$NET.1"      # each group gets its own, so the API's log tells them apart
API_PID=""; GROUPS_PIDS=""; A_ORG=""; B_ORG=""

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
get() { echo "$BODY" | js "$1"; }
login() { # login JAR EMAIL [PASSWORD]
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -H "X-Forwarded-For: $IP" -w $'\n%{http_code}' \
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
# lost CURL_STATUS CODE PATH: a GET worth one more try. Either curl got no
# answer, or the API's log says this very request failed because the database
# hung up. No other error is ever tried again.
lost() {
  [ "$1" != 0 ] && return 0
  [ "$2" = 500 ] || return 1
  sleep 1   # it's logged just after the answer
  awk -v request="$IP:0 - \"GET $3 HTTP/1.1\" 500" '
    index($0, request) { mine = 1; errors = hit = 0; next }
    /Exception in ASGI application/ { errors++ }
    mine && errors == 1 && /server closed the connection unexpectedly/ { hit = 1 }
    END { exit !hit }' "$TMP/api.log"
}
# counted in a file per process, as most checks run beside this shell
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
  if [ "$(echo "$BODY" | js "!!($1)" 2>/dev/null)" = true ]; then pass "$2"
  else bad "$2 :: $(echo "$BODY" | head -c 400)"; fi
}
same() { if [ "$1" = "$2" ]; then pass "$3"; else bad "$3 :: got \"$(echo "$1" | head -c 200)\", wanted \"$(echo "$2" | head -c 200)\""; fi; }
need() { [ "$CODE" = "$1" ] || stop "$2 -> $CODE $BODY"; }
# spread N FUNC ITEM...: FUNC on every item, N at a time. For requests that don't need each other
spread() {
  local lanes="$1" func="$2" lane pid pids=(); shift 2
  for lane in $(seq 0 $((lanes-1))); do
    ( IP="$NET.$((20+lane))"; i=0; for item in "$@"; do [ $((i % lanes)) != "$lane" ] || "$func" "$item"; i=$((i+1)); done; true ) & pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid" || bad "a group of requests ended early"; done
}
api_py() { (cd "$API_DIR" && PYTHONUTF8=1 "$PY" "$@"); }
# tables and their rows go with their organisation
remove_all() { api_py scripts.py e2e:isolation --remove --tag "$TAG"; }
cleanup() {
  local status=$?
  # nothing may still be writing when the organisations go
  [ -n "$GROUPS_PIDS" ] && wait $GROUPS_PIDS 2>/dev/null
  if [ -n "$A_ORG" ]; then
    if [ "${KEEP:-}" = 1 ]; then
      echo "kept: remove them with  bash e2e/data-tables-curl.sh remove $A_ORG $B_ORG"
    elif ! remove_all > "$TMP/remove.log" 2>&1; then
      # their admins' password is in git, so they mustn't stay unnoticed
      echo "  FAIL  the two test organisations are still in the database: $(tail -3 "$TMP/remove.log" | head -c 600)"
      echo "        bash e2e/data-tables-curl.sh remove $A_ORG $B_ORG"
      status=1
    fi
  fi
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null
  rm -rf "$TMP"
  exit "$status"
}
wait_for() { # wait_for URL SECONDS
  for _ in $(seq 1 "$2"); do curl -s -o /dev/null "$1" && return 0; sleep 1; done
  stop "$1 didn't answer :: $(tail -5 "$TMP/api.log" 2>/dev/null)"
}

echo "which roles"
# never printed: they hold the passwords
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
# whatever answers there already would be tested in place of this API
curl -s -o /dev/null --max-time 5 "$API/docs" && stop "something already answers at $API"
trap cleanup EXIT
(cd "$API_DIR" && exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
FIX="$(api_py scripts.py e2e:isolation --tag "$TAG" 2>"$TMP/fixture.log" | tail -1)"
A_ORG=$(echo "$FIX" | js d.A.org_id 2>/dev/null); B_ORG=$(echo "$FIX" | js d.B.org_id 2>/dev/null)
[[ "$A_ORG" =~ ^[0-9]+$ && "$B_ORG" =~ ^[0-9]+$ ]] || { A_ORG=""; stop "no fixture (after a KEEP=1 run, use 'remove' first) :: $(tail -3 "$TMP/fixture.log" | head -c 600)"; }
A_UNIT=$(echo "$FIX" | js d.A.unit_id)
wait_for "$API/docs" 90
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in"
login B "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin signs in"
echo "  A is organisation $A_ORG, B is $B_ORG"

# --- the roles and the people --------------------------------------------------------------

S=$(date +%s)
SECRET="Zanzibar$S"   # a word only A's data holds

call A GET /roles/permissions; need 200 "the permission catalogue"
READ=$(get "d.find(p=>p.resource==='data_tables'&&p.action==='read').id")
[[ "$READ" =~ ^[0-9]+$ ]] || stop "no data_tables:read in the catalogue (is 2f3a4b5c6d7e applied?)"
B_ROLE=""
call B POST /roles "{\"name\":\"B role\",\"permission_ids\":[$READ]}"; need 201 "B's role"; B_ROLE=$(get d.id)

# person KEY: a role that may read data tables, and someone who holds it
person() {
  call A POST /roles "{\"name\":\"$1 $SECRET\",\"permission_ids\":[$READ]}"; need 201 "A's $1 role"
  local role; role=$(get d.id); eval "ROLE_$1=$role"
  call A POST /employees "{\"first_name\":\"$1\",\"last_name\":\"$SECRET\",\"username\":\"dt_$1_$S\",\"email\":\"dt-$1-$S@example.com\",\"password\":\"secret123\",\"unit_id\":$A_UNIT,\"role_id\":$role}"
  need 201 "A's $1"
  login "$1" "dt-$1-$S@example.com" secret123; need 200 "$1 signs in"
}
echo "setup"
person reader; person writer; person outsider

# --- definitions ---------------------------------------------------------------------------

COLS='{"key":"name","type":"text","required":true},{"key":"amount","type":"number"},{"key":"open","type":"boolean"},{"key":"due","type":"date"},{"key":"at","type":"datetime"}'
definition() { # definition COLS -> with the reader and writer roles
  echo "{\"schema\":\"table/1.0\",\"columns\":[$1],\"access\":{\"read\":[$ROLE_reader],\"write\":[$ROLE_writer]}}"
}
change() { # change JSON: A changes its table, with the etag last read
  call A GET "/data-tables/$T"; need 200 "A reads its table"
  call A PATCH "/data-tables/$T" "$1" -H "If-Match: $(get d.etag)"
}

echo "tables"
call A POST /data-tables "{\"name\":\"Stock $SECRET\",\"definition\":$(definition "$COLS")}"; expect 201 "A creates a table"
T=$(get d.id); ETAG=$(get d.etag)
[[ "$T" =~ ^[0-9]+$ ]] || stop "no table :: $(echo "$BODY" | head -c 400)"
call A POST /data-tables "{\"name\":\"STOCK $SECRET\",\"definition\":$(definition "$COLS")}"; refused 409 data_tables.name_taken "the same name in other letters"
call A POST /data-tables "{\"name\":\"Bad\",\"definition\":{\"columns\":[{\"key\":\"a\",\"type\":\"text\"}],\"access\":{\"read\":[$B_ROLE]}}}"; refused 422 data_tables.unknown_roles "B's role in A's access"
call A PATCH "/data-tables/$T" '{"description":"one"}'; refused 428 data_tables.if_match_required "a change without If-Match"
call A PATCH "/data-tables/$T" '{"description":"one"}' -H "If-Match: $ETAG"; expect 200 "a change with it"
call A PATCH "/data-tables/$T" '{"description":"two"}' -H "If-Match: $ETAG"; refused 409 data_tables.changed "a change with an old one"

# --- rows ----------------------------------------------------------------------------------

echo "rows and types"
add() { call "$1" POST "/data-tables/$T/rows" "{\"data\":$2}"; }
add A "{\"name\":\"Bolt $SECRET\",\"amount\":5,\"open\":true,\"due\":\"2026-01-31\",\"at\":\"2026-01-31T14:00:00+02:00\"}"; expect 201 "A adds a row"
R=$(get d.id); truthy "d.data.at==='2026-01-31T12:00:00.000000Z'" "  the time kept in UTC"
add A '{"name":"Nut 50%","amount":12.5,"open":false,"due":"2026-03-01"}'; expect 201 "A adds another"
add A '{"name":"Washer"}'; expect 201 "and one with only its name"
for bad in 'value_required:{}' 'unknown_column:{"name":"a","ghost":1}' 'not_number:{"name":"a","amount":true}' \
  'not_number:{"name":"a","amount":"5"}' 'not_number:{"name":"a","amount":NaN}' 'not_boolean:{"name":"a","open":1}' \
  'not_date:{"name":"a","due":"2026-02-30"}' 'not_datetime:{"name":"a","at":"2026-01-31T14:00:00"}' 'not_text:{"name":5}'; do
  add A "${bad#*:}"; refused 422 "data_tables.${bad%%:*}" "${bad#*:}"
done
call A PATCH "/data-tables/$T/rows/$R" '{"data":{"amount":6,"open":null}}'; expect 200 "A changes part of a row"
truthy "d.data.amount===6&&!('open' in d.data)&&d.data.name==='Bolt $SECRET'" "  the rest is kept"

echo "filters, sorting, paging"
listed() { # listed QUERY JS: A's rows, with their names
  call A GET "/data-tables/$T/rows?$1"; expect 200 "rows ?$1"; truthy "(n=>$2)(d.items.map(i=>i.data.name.split(' ')[0]).join())" "  the right ones"
}
listed "" "n==='Bolt,Nut,Washer'&&d.total===3"
listed "filter=amount:gt:6" "n==='Nut'"
listed "filter=amount:eq:6" "n==='Bolt'"
listed "filter=amount:ne:6" "n==='Nut,Washer'"
listed "filter=name:contains:50%25" "n==='Nut'"
listed "filter=name:contains:_" "n===''"
listed "filter=due:empty" "n==='Washer'"
listed "filter=due:empty:false&filter=due:lt:2026-02-01" "n==='Bolt'"
listed "filter=at:eq:2026-01-31T12:00:00Z" "n==='Bolt'"
listed "sort=amount&order=desc" "n==='Nut,Bolt,Washer'"
listed "sort=due" "n==='Bolt,Nut,Washer'"
listed "sort=name&limit=1&offset=1" "n==='Nut'&&d.total===3"
for q in "filter=ghost:eq:1" "filter=amount:contains:1" "filter=amount:eq:abc" "sort=ghost"; do
  call A GET "/data-tables/$T/rows?$q"; expect 422 "refused ?$q"
done
call A GET "/data-tables/$T/rows?limit=101"; expect 422 "no more than 100 at once"

echo "changes of columns over rows"
NO_AMOUNT=$(echo "$COLS" | sed 's/{"key":"amount","type":"number"},//')
change "{\"definition\":$(definition "$NO_AMOUNT")}"; refused 409 data_tables.column_in_use "removing a column with values"
change "{\"definition\":$(definition "${COLS/\"type\":\"number\"/\"type\":\"text\"}")}"; refused 409 data_tables.column_in_use "changing its type"
change "{\"definition\":$(definition "${COLS/\"type\":\"date\"/\"type\":\"date\",\"required\":true}")}"; refused 409 data_tables.rows_lack_value "requiring a column rows lack"
change "{\"definition\":$(definition "$COLS,{\"key\":\"note\",\"type\":\"text\"}")}"; expect 200 "adding a column"

# --- access by role ------------------------------------------------------------------------

echo "access by role"
for who in reader writer; do
  call $who GET /data-tables; truthy "d.items.map(i=>i.id).join()==='$T'&&d.items[0].can_write===('$who'==='writer')" "$who lists it"
  call $who GET "/data-tables/$T/rows/$R"; expect 200 "$who reads a row"
done
add reader '{"name":"no"}'; refused 403 data_tables.write_denied "the reader adds a row"
call reader PATCH "/data-tables/$T/rows/$R" '{"data":{"amount":1}}'; refused 403 data_tables.write_denied "the reader changes one"
call reader DELETE "/data-tables/$T/rows/$R"; refused 403 data_tables.write_denied "the reader deletes one"
add writer '{"name":"Screw"}'; expect 201 "the writer adds a row"
W_ROW=$(get d.id)
call writer PATCH "/data-tables/$T/rows/$W_ROW" '{"data":{"amount":1}}'; expect 200 "the writer changes it"
call writer DELETE "/data-tables/$T/rows/$W_ROW"; expect 204 "the writer deletes it"
call writer PATCH "/data-tables/$T" '{"name":"no"}' -H "If-Match: x"; expect 403 "the writer can't change the table"
call writer DELETE "/data-tables/$T"; expect 403 "or delete it"
call outsider GET /data-tables; truthy "d.items.length===0" "a role the table doesn't name sees none"
for path in "/data-tables/$T" "/data-tables/$T/rows" "/data-tables/$T/rows/$R"; do
  call outsider GET "$path"; refused 404 data_tables.not_found "  and gets no $path"
done
add outsider '{"name":"no"}'; refused 404 data_tables.not_found "  nor adds a row"

# --- isolation -----------------------------------------------------------------------------

call A GET "/data-tables/$T"; need 200 "A reads it again"
ETAG=$(get d.etag); ROWS_BEFORE=""
call A GET "/data-tables/$T/rows"; need 200 "A reads the rows"; ROWS_BEFORE="$BODY"

echo "B on A's table"
for route in "GET||" "PATCH||{\"name\":\"hacked\"}" "DELETE||" "GET|/rows|" "POST|/rows|{\"data\":{\"name\":\"x\"}}" \
  "GET|/rows/$R|" "PATCH|/rows/$R|{\"data\":{\"name\":\"x\"}}" "DELETE|/rows/$R|"; do
  IFS='|' read -r method path body <<< "$route"
  call B "$method" "/data-tables/$T$path" "$body" -H "If-Match: $ETAG"; refused 404 data_tables.not_found "B: $method $path"
  call - "$method" "/data-tables/$T$path" "$body"; expect 401 "not signed in: $method $path"
done
call B GET /data-tables; truthy "d.total===0&&!JSON.stringify(d).includes('$SECRET')" "B's list has none of A's"
call B POST /data-tables "{\"name\":\"Stock $SECRET\",\"definition\":{\"columns\":[{\"key\":\"name\",\"type\":\"text\"}],\"access\":{\"read\":[$ROLE_reader]}}}"
refused 422 data_tables.unknown_roles "B names A's role"
call B POST /data-tables "{\"name\":\"Stock $SECRET\",\"definition\":{\"columns\":[{\"key\":\"name\",\"type\":\"text\"}]}}"; expect 201 "B may use the same name"
B_T=$(get d.id)
call B GET "/data-tables/$B_T/rows/$R"; refused 404 data_tables.row_not_found "B asks for A's row in its own table"
call A GET "/data-tables/$T/rows"; same "$BODY" "$ROWS_BEFORE" "A's rows are as they were"

# --- audit ---------------------------------------------------------------------------------

call A GET "/audit/events?entity_type=data_table&entity_id=$T&limit=100"; expect 200 "A reads the table's audit entries"
truthy "['created','updated','row_created','row_updated','row_deleted'].every(a=>d.items.some(i=>i.action==='data_table.'+a))" "  tables and rows are logged"
truthy "!/Bolt|Screw|Washer|2026-01-31/.test(JSON.stringify(d.items.filter(i=>i.action.startsWith('data_table.row'))))" "  rows without their values"

# --- the database, directly ----------------------------------------------------------------

echo "the database asked directly as cx_app"
api_py - "$A_ORG" "$B_ORG" "$T" "$B_T" > "$TMP/probe.log" 2>&1 <<'PYEOF'
import sys

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from common.db_scope import enter_organisation
from db import SessionLocal

A, B, T_A, T_B = map(int, sys.argv[1:5])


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


for table, column in (("data_tables", "id"), ("data_table_rows", "table_id")):
    count = f"select count(*) from public.{table} where {column} = :id"
    got = attempt(B, count, id=T_A)
    check(got == (0, None), f"{table}: B can't read A's", got)
    got = attempt(A, count, id=T_A)
    check(got[1] is None and got[0] >= 1, f"{table}: A reads its own", got)
    got = attempt(None, f"select count(*) from public.{table}")
    check(got == (0, None), f"{table}: nothing with no organisation set", got)
    got = attempt(B, f"delete from public.{table} where {column} = :id", id=T_A)
    check(got == (0, None), f"{table}: B can't delete A's", got)

add = "insert into public.data_table_rows (organisation_id, table_id, data) values (:o, :t, '{}')"
got = attempt(B, add, o=A, t=T_A)
check(denied(got, "row-level security"), "data_table_rows: B can't add one for A", got)
got = attempt(B, add, o=B, t=T_A)
check(denied(got, "foreign key"), "data_table_rows: nor one of its own in A's table", got)
got = attempt(B, add, o=B, t=T_B)
check(got == (1, None), "data_table_rows: B can add to its own", got)
print("done")
PYEOF
code=$?
grep -E "^  (ok|FAIL)" "$TMP/probe.log"
grep -oE "^  (ok|FAIL)" "$TMP/probe.log" | tr -d ' ' > "$TMP/tally.probe"
if ! grep -q "^done" "$TMP/probe.log"; then bad "the probe stopped early (exit $code) :: $(tail -3 "$TMP/probe.log" | head -c 600)"; fi

# --- deleting ------------------------------------------------------------------------------

call A DELETE "/data-tables/$T"; expect 204 "A deletes its table"
call A GET "/data-tables/$T/rows"; refused 404 data_tables.not_found "  and its rows are gone with it"

checks=$(cat "$TMP"/tally.* | wc -l); fails=$(cat "$TMP"/tally.* | grep -c FAIL)
echo "$fails finding(s) in $checks checks"
[ "$fails" = 0 ]
