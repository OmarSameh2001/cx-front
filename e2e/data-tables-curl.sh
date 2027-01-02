#!/usr/bin/env bash
# Data tables (E3.4, T3.4.5) with plain curl, against the real database and an
# API signed in as cx_app and cx_system. Needs the 1c2d3e4f5a6b migration.
#
# Two organisations: A defines a table and its rows (types, filters, sorting,
# If-Match, changes of columns over rows, access by role, audit); B's admin,
# holding every permission in B, gets a 404 on every route of A's and can't
# name A's roles. Links between tables, their labels, versions, import and
# export (E4.3) the same way, also against a colleague who can't see a table,
# and with rows linked and deleted at the same moment. Then the database is asked directly as cx_app: B can't reach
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
export WORKFLOW_CHECKS_PER_MINUTE=1000 WORKFLOW_SIMULATIONS_PER_MINUTE=1000 IMPORTS_PER_MINUTE=1000  # one admin does it all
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

# --- links, versions, files (E4.3) ---------------------------------------------------------

file() { # file NAME LINES: an Excel file; LINES is JSON, the header first
  local out="$TMP/$1"; command -v cygpath >/dev/null && out="$(cygpath -m "$out")"
  api_py - "$out" "$2" <<'PYEOF'
import json, sys
from openpyxl import Workbook
book = Workbook()
book.active.title = "data"
for line in json.loads(sys.argv[2]):
    book.active.append(line)
book.save(sys.argv[1])
PYEOF
}
cells() { # cells NAME [SHEET]: a file's lines as JSON, in BODY
  local in="$TMP/$1"; command -v cygpath >/dev/null && in="$(cygpath -m "$in")"
  BODY="$(api_py - "$in" "${2:-data}" <<'PYEOF'
import json, sys
from openpyxl import load_workbook
book = load_workbook(sys.argv[1])
print(json.dumps([[c.value for c in line] for line in book[sys.argv[2]].iter_rows()]
                 + [sorted({c.data_type for line in book[sys.argv[2]].iter_rows() for c in line if isinstance(c.value, str)})]))
PYEOF
)"
}
upload() { # upload JAR TABLE FILE COMMIT [KEY_COLUMN]
  local path="$TMP/$3" key=(); command -v cygpath >/dev/null && path="$(cygpath -m "$path")"
  [ -n "${5:-}" ] && key=(--form-string "key_column=$5")
  local out; out="$(curl -s -b "$TMP/$1" -H "X-Forwarded-For: $IP" -w $'\n%{http_code}' \
    -F "file=@$path;type=application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" \
    --form-string "commit=$4" "${key[@]}" "$API/data-tables/$2/import")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
download() { # download JAR PATH FILE
  CODE="$(curl -s -b "$TMP/$1" -H "X-Forwarded-For: $IP" -o "$TMP/$3" -w '%{http_code}' "$API$2")"
  BODY="$([ "$CODE" = 200 ] || cat "$TMP/$3")"
}
# linked READ WRITE COLS: a definition with its own access
linked() { echo "{\"schema\":\"table/1.0\",\"columns\":[$3],\"access\":{\"read\":[$1],\"write\":[$2]}}"; }
redefine() { # redefine TABLE DEFINITION [QUERY]: with the etag last read
  call A GET "/data-tables/$1"; need 200 "A reads table $1"
  call A PATCH "/data-tables/$1${3:-}" "{\"definition\":$2}" -H "If-Match: $(get d.etag)"
}

echo "links"
# suppliers: the reader reads them; orders: the writer and the outsider write them
SUP_COLS='{"key":"rating","type":"number"},{"key":"name","type":"text","required":true},{"key":"note","type":"text"}'
call A POST /data-tables "{\"name\":\"Suppliers $SECRET\",\"definition\":$(linked "$ROLE_reader" "$ROLE_writer" "$SUP_COLS")}"; need 201 "suppliers"
SUP=$(get d.id)
ORD_COLS="{\"key\":\"code\",\"type\":\"text\",\"required\":true},{\"key\":\"supplier\",\"type\":\"link\",\"table_id\":$SUP},{\"key\":\"amount\",\"type\":\"number\"}"
ORD_WRITERS="$ROLE_writer,$ROLE_outsider"
call A POST /data-tables "{\"name\":\"Orders $SECRET\",\"definition\":$(linked "" "$ORD_WRITERS" "$ORD_COLS")}"; expect 201 "a table that links to another"
ORD=$(get d.id)
truthy "d.definition.columns[1].table_id===$SUP&&!('table_id' in d.definition.columns[0])" "  only the link names a table"
[[ "$SUP" =~ ^[0-9]+$ && "$ORD" =~ ^[0-9]+$ ]] || stop "no linked tables"
for bad in '{"key":"x","type":"link"}' "{\"key\":\"x\",\"type\":\"text\",\"table_id\":$SUP}"; do
  call A POST /data-tables "{\"name\":\"Bad\",\"definition\":{\"columns\":[$bad]}}"; expect 422 "refused column $bad"
done
call A POST /data-tables '{"name":"Bad","definition":{"columns":[{"key":"x","type":"link","table_id":2147483647}]}}'; refused 422 data_tables.link_table_not_found "a link to no table"
NO_TABLE="$BODY"
row() { call "$1" POST "/data-tables/$2/rows" "{\"data\":$3}"; }  # row JAR TABLE DATA
row A "$SUP" "{\"name\":\"Acme $SECRET\",\"note\":\"Private$S\",\"rating\":4}"; need 201 "a supplier"; S1=$(get d.id)
row A "$SUP" '{"name":"=Bolts"}'; need 201 "another"; S2=$(get d.id)
row writer "$ORD" "{\"code\":\"A1\",\"supplier\":$S1}"; expect 201 "the writer links a row"; O1=$(get d.id)
row writer "$ORD" '{"code":"A2"}'; expect 201 "and adds one without a link"; O2=$(get d.id)
row writer "$ORD" "{\"code\":\"B\",\"supplier\":$O1}"; refused 422 data_tables.link_not_found "a row of another table"; NO_ROW="$BODY"
row writer "$ORD" '{"code":"B","supplier":2147483647}'; same "$BODY" "$NO_ROW" "  reads like a row that isn't there"
row writer "$ORD" '{"code":"B","supplier":"1"}'; refused 422 data_tables.not_link "a link that isn't an id"
names() { # names QUERY CODES: A's orders
  call A GET "/data-tables/$ORD/rows?$1"; expect 200 "orders ?$1"; truthy "d.items.map(i=>i.data.code).join()==='$2'" "  the right ones"
}
names "filter=supplier:eq:$S1" A1
names "filter=supplier:ne:$S1" A2
names "filter=supplier:empty" A2
names "sort=supplier&order=desc" A1,A2
call A GET "/data-tables/$ORD/rows?filter=supplier:gt:1"; refused 422 data_tables.bad_filter "a link isn't more or less"

echo "labels"
call writer GET "/data-tables/$ORD/rows"; truthy "d.items.every(i=>i.labels===null)" "none unless asked"
call writer GET "/data-tables/$ORD/rows?expand=true"
truthy "d.items[0].data.supplier===$S1&&d.items[0].labels.supplier==='Acme $SECRET'&&!('supplier' in d.items[1].labels)" "the first text of the linked row"
truthy "!JSON.stringify(d).includes('Private$S')" "  and no other column of it"
call writer GET "/data-tables/$ORD/rows/$O1?expand=true"; truthy "d.labels.supplier==='Acme $SECRET'" "  for one row too"

echo "a colleague who can't see the linked table"
for path in "/rows?expand=true" "/rows/$O1?expand=true"; do
  call outsider GET "/data-tables/$ORD$path"; expect 200 "the outsider reads orders $path"
  truthy "!JSON.stringify(d).includes('Acme')&&!JSON.stringify((d.items||[d])[0].labels).includes('supplier')" "  with the id alone"
done
call outsider GET "/data-tables/$SUP"; refused 404 data_tables.not_found "  not the suppliers"
row outsider "$ORD" "{\"code\":\"B\",\"supplier\":$S2}"; same "$CODE $BODY" "422 $NO_ROW" "  a supplier that exists reads like one that doesn't"
call outsider PATCH "/data-tables/$ORD/rows/$O1" "{\"data\":{\"supplier\":$S2}}"; same "$CODE $BODY" "422 $NO_ROW" "  also in a change"
call outsider PATCH "/data-tables/$ORD/rows/$O1" "{\"data\":{\"supplier\":$S1,\"amount\":3}}"; expect 200 "  the link that is there may stay"
file probe.xlsx "[[\"code\",\"supplier\"],[\"x\",$S2],[\"y\",2147483647]]"
upload outsider "$ORD" probe.xlsx false
truthy "d.errors.length===2&&d.errors.every(e=>e.code==='data_tables.link_not_found')&&d.errors[0].message===d.errors[1].message" "  nor does an import tell them apart"

echo "deleting what is linked"
for who in A writer; do
  call $who DELETE "/data-tables/$SUP/rows/$S1"; refused 409 data_tables.row_linked "$who deletes a linked row"
  truthy "!JSON.stringify(d).includes('Orders')" "  without hearing what links to it"
done
call A DELETE "/data-tables/$SUP"; refused 409 data_tables.table_linked "A deletes a linked table"
call A DELETE "/data-tables/$SUP?confirm=true"; refused 409 data_tables.table_linked "  even confirmed"

echo "changing what links"
redefine "$ORD" "$(linked "" "$ORD_WRITERS" "${ORD_COLS/\"table_id\":$SUP/\"table_id\":$T}")"; refused 409 data_tables.column_in_use "another table for a link with values"
redefine "$ORD" "$(linked "" "$ORD_WRITERS" "${ORD_COLS/\"type\":\"number\"/\"type\":\"link\",\"table_id\":$SUP}")"; refused 409 data_tables.column_in_use "numbers that become links"
redefine "$ORD" "$(linked "" "$ORD_WRITERS" "$ORD_COLS,{\"key\":\"parent\",\"type\":\"link\",\"table_id\":$ORD}")"; expect 200 "a link to its own table"
call A PATCH "/data-tables/$ORD/rows/$O1" "{\"data\":{\"parent\":$O1}}"; expect 200 "  a row that links to itself"
call A PATCH "/data-tables/$ORD/rows/$O2" "{\"data\":{\"parent\":$O1}}"; expect 200 "  and one that links to it"
call A DELETE "/data-tables/$ORD/rows/$O1"; refused 409 data_tables.row_linked "  which keeps it"

echo "versions and usage"
call A GET "/data-tables/$ORD/versions"; expect 200 "A reads the versions"
truthy "d.total===2&&d.items[0].number===2&&d.items[0].definition.columns.length===4&&d.items[1].definition.columns.length===3&&d.items[0].changed_by>0" "  one for each change that was made"
call A GET "/data-tables/$ORD/usage"; expect 200 "A asks which workflows use it"; truthy "d.count===0&&d.workflows.length===0" "  none"
for who in writer outsider; do
  for path in versions usage; do call $who GET "/data-tables/$ORD/$path"; expect 403 "$who asks for its $path"; done
done

echo "import"
download writer "/data-tables/$ORD/import/template" template.xlsx; expect 200 "the writer gets the template"
cells template.xlsx; truthy "d[0].join()==='code,supplier,amount,parent'&&d.length===2" "  with the table's columns"
file good.xlsx "[[\"code\",\"supplier\",\"amount\"],[\"I1\",$S2,1.5],[\"I2\",null,null]]"
upload writer "$ORD" good.xlsx false; expect 200 "a preview"; truthy "d.created===2&&!d.committed&&d.errors.length===0&&d.kind==='data_table'" "  that finds no problem"
call A GET "/data-tables/$ORD/rows"; truthy "d.total===2" "  and saves nothing"
upload writer "$ORD" good.xlsx true; truthy "d.committed&&d.created===2" "saved with commit"
file bad.xlsx "[[\"code\",\"supplier\",\"amount\"],[\"J1\",$S2,1],[null,$S2,1],[\"J3\",$O1,1],[\"J4\",null,\"many\"]]"
upload writer "$ORD" bad.xlsx true
truthy "!d.committed&&d.errors.map(e=>e.row+e.column+e.code).join()==='3codeimports.required,4supplierdata_tables.link_not_found,5amountdata_tables.not_number'" "each problem has its row and column"
call A GET "/data-tables/$ORD/rows"; truthy "d.total===4" "  and none of the file is saved"
file keyed.xlsx '[["code","amount"],["I1",9],["I2",null],["I3",7]]'
upload writer "$ORD" keyed.xlsx true code; truthy "d.committed&&d.created===1&&d.updated===1&&d.unchanged===1" "matched by a column"
call A GET "/data-tables/$ORD/rows?filter=code:eq:I1"; truthy "d.total===1&&d.items[0].data.amount===9&&d.items[0].data.supplier===$S2" "  the other values stay"
upload writer "$ORD" keyed.xlsx true ghost; refused 422 data_tables.bad_key_column "matched by no column"
file ids.xlsx "[[\"id\",\"code\"],[$S1,\"x\"],[2147483647,\"y\"]]"
upload writer "$ORD" ids.xlsx true id; truthy "d.errors.length===2&&d.errors.every(e=>e.code==='data_tables.row_not_found')" "ids of no row, or of another table's"
upload reader "$SUP" good.xlsx false; refused 403 data_tables.write_denied "the reader imports"
printf 'nope' > "$TMP/nope.xlsx"; upload writer "$ORD" nope.xlsx false; refused 422 imports.not_a_workbook "a file that is no workbook"
# two files at once with the same new key. An organisation imports one at a time: the others are saved after it, or told to try again
file same.xlsx '[["code","amount"],["ONCE",1]]'
pids=(); for _ in 1 2 3 4; do (upload writer "$ORD" same.xlsx true code; [ "$CODE" = 200 ] || [ "$CODE$(get d.error)" = 503common.busy ] || bad "$CODE the same file at once :: $BODY") & pids+=($!); done; wait "${pids[@]}"
call A GET "/data-tables/$ORD/rows?filter=code:eq:ONCE"; truthy "d.total===1" "the same file four times at once adds one row"

echo "export"
download reader "/data-tables/$SUP/export" sup.xlsx; expect 200 "the reader exports the suppliers"
cells sup.xlsx; truthy "d[0].join()==='id,rating,name,note'&&d[1][0]===$S1&&d[2][2]==='=Bolts'&&d[d.length-1].join()==='s'" "  every row, no text left as a formula"
download outsider "/data-tables/$ORD/export" ord.xlsx; expect 200 "the outsider exports the orders"
cells ord.xlsx; truthy "!JSON.stringify(d).includes('Acme')&&d[1][2]===$S1" "  with the suppliers' ids alone"
upload writer "$ORD" ord.xlsx true id; truthy "d.committed&&d.created===0&&d.updated===0&&d.unchanged>=5" "an export imported again changes nothing"

echo "linking and deleting at the same moment"
lost=0; errors=0
for i in 1 2 3 4 5 6 7 8; do
  row A "$SUP" "{\"name\":\"Race $i\"}"; need 201 "a row to race for"; each=$(get d.id)
  (row writer "$ORD" "{\"code\":\"R$i\",\"supplier\":$each}"; echo "$CODE" > "$TMP/race.link") & one=$!
  (call A DELETE "/data-tables/$SUP/rows/$each"; echo "$CODE" > "$TMP/race.delete") & two=$!
  wait "$one" "$two"
  case "$(cat "$TMP/race.link") $(cat "$TMP/race.delete")" in
    "201 409"|"422 204") ;;
    *5[0-9][0-9]*) errors=$((errors+1)) ;;
    *) lost=$((lost+1)) ;;
  esac
done
same "$lost $errors" "0 0" "either the link or the deletion, never both"
# each row linked to the other, both ways at once
redefine "$SUP" "$(linked "$ROLE_reader" "$ROLE_writer" "$SUP_COLS,{\"key\":\"last\",\"type\":\"link\",\"table_id\":$ORD}")"; expect 200 "tables that link to each other"
errors=0
for i in 1 2 3 4 5 6; do
  (call A PATCH "/data-tables/$SUP/rows/$S1" "{\"data\":{\"last\":$O1,\"rating\":$i}}"; echo "$CODE" > "$TMP/race.link") & one=$!
  (call writer PATCH "/data-tables/$ORD/rows/$O1" "{\"data\":{\"supplier\":$S1,\"amount\":$i}}"; echo "$CODE" > "$TMP/race.delete") & two=$!
  wait "$one" "$two"
  [ "$(cat "$TMP/race.link" "$TMP/race.delete" | tr '\n' ' ')" = "200 200 " ] || errors=$((errors+1))
  for jar in A writer; do call $jar PATCH "/data-tables/$([ $jar = A ] && echo "$SUP/rows/$S1" || echo "$ORD/rows/$O1")" "{\"data\":{\"$([ $jar = A ] && echo last || echo supplier)\":null}}"; done
done
same "$errors" 0 "both can be changed at the same time"

# --- isolation -----------------------------------------------------------------------------

echo "B on A's linked tables"
for path in versions usage import/template export; do
  call B GET "/data-tables/$ORD/$path"; refused 404 data_tables.not_found "B: GET $path"
  call - GET "/data-tables/$ORD/$path"; expect 401 "not signed in: GET $path"
done
upload B "$ORD" good.xlsx true; refused 404 data_tables.not_found "B imports into it"
call B POST /data-tables "{\"name\":\"Spy\",\"definition\":{\"columns\":[{\"key\":\"x\",\"type\":\"link\",\"table_id\":$SUP}]}}"
same "$CODE $BODY" "422 $NO_TABLE" "B's link to A's table reads like one to no table"
call B POST /data-tables '{"name":"B own","definition":{"columns":[{"key":"name","type":"text"}]}}'; need 201 "B's own table"; B_OWN=$(get d.id)
call B POST /data-tables "{\"name\":\"B links\",\"definition\":{\"columns\":[{\"key\":\"supplier\",\"type\":\"link\",\"table_id\":$B_OWN}]}}"; need 201 "B's own link"; B_LINKS=$(get d.id)
row B "$B_LINKS" "{\"supplier\":$S1}"; same "$CODE $BODY" "422 $NO_ROW" "B's link to A's row reads like one to no row"
file theirs.xlsx "[[\"id\",\"name\"],[$S1,\"hacked\"]]"
upload B "$B_OWN" theirs.xlsx true id; truthy "!d.committed&&d.errors[0].code==='data_tables.row_not_found'" "B imports over A's row by its id"
call A GET "/data-tables/$SUP/rows/$S1"; truthy "d.data.name==='Acme $SECRET'" "  which is as it was"
for id in "$B_LINKS" "$B_OWN"; do call B DELETE "/data-tables/$id"; expect 204 "B deletes its own"; done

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
call A GET "/audit/events?entity_type=data_table&entity_id=$ORD&limit=100"; expect 200 "A reads the orders' entries"
truthy "['imported','exported'].every(a=>d.items.some(i=>i.action==='data_table.'+a&&i.data.rows>0))&&!/\"(I1|J1|ONCE)\"/.test(JSON.stringify(d))" "  files with their counts, without values"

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


for table, column in (("data_tables", "id"), ("data_table_rows", "table_id"), ("data_table_versions", "table_id")):
    count = f"select count(*) from public.{table} where {column} = :id"
    got = attempt(B, count, id=T_A)
    check(got == (0, None), f"{table}: B can't read A's", got)
    got = attempt(A, count, id=T_A)
    check(got[1] is None and got[0] >= 1, f"{table}: A reads its own", got)
    got = attempt(None, f"select count(*) from public.{table}")
    check(got == (0, None), f"{table}: nothing with no organisation set", got)
    got = attempt(B, f"delete from public.{table} where {column} = :id", id=T_A)
    if table == "data_table_versions":
        check(denied(got, "permission denied"), f"{table}: nobody deletes one", got)
        continue
    check(got == (0, None), f"{table}: B can't delete A's", got)

got = attempt(A, "update public.data_table_versions set number = 9 where table_id = :id", id=T_A)
check(denied(got, "permission denied"), "data_table_versions: nor changes one, not even its own", got)
version = "insert into public.data_table_versions (organisation_id, table_id, number, definition) values (:o, :t, 99, '{}')"
got = attempt(B, version, o=A, t=T_A)
check(denied(got, "row-level security"), "data_table_versions: B can't add one for A", got)
got = attempt(B, version, o=B, t=T_A)
check(denied(got, "foreign key"), "data_table_versions: nor one of its own for A's table", got)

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

# suppliers and orders link to each other: one has to let go first
call A DELETE "/data-tables/$ORD"; refused 409 data_tables.table_linked "A deletes a table that is linked back"
redefine "$SUP" "$(linked "$ROLE_reader" "$ROLE_writer" "$SUP_COLS")"; expect 200 "  takes the link out"
call A DELETE "/data-tables/$ORD"; expect 204 "  and deletes it"
call A DELETE "/data-tables/$SUP"; expect 204 "then the other, which nothing links to now"
call A DELETE "/data-tables/$T"; expect 204 "A deletes its table"
call A GET "/data-tables/$T/rows"; refused 404 data_tables.not_found "  and its rows are gone with it"

checks=$(cat "$TMP"/tally.* | wc -l); fails=$(cat "$TMP"/tally.* | grep -c FAIL)
echo "$fails finding(s) in $checks checks"
[ "$fails" = 0 ]
