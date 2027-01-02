#!/usr/bin/env bash
# The sources of charts that aren't forms (E4.6) with plain curl, against an API
# signed in as cx_app and cx_system: workflow runs and steps, data tables, files,
# JSON behind a URL, and an outside Postgres (and MySQL, given MYSQL_PORT).
# Needs the 4f5a6b7c8d9e migration and a database on this machine: it makes an
# outside database and a user of it there, and refuses to on any other.
#
# Two throwaway organisations (tag dscurl). Checks exact numbers, who sees what,
# what goes when a column does, and attacks: organisation B on everything of A,
# roles that weren't given a dataset, a workflow's anonymous responses and other
# units, addresses inside our network, a database user who can write, names made
# to break out of the SQL, and what answers and the audit log tell of secrets.
#
# Starts its own cx-api on $PORT (default 8042), which may call this machine, and
# one on $PORT2 (8043) that may not, and a JSON server on $JPORT (9431).
#   Usage: bash e2e/data-sources-curl.sh    one line per check; exits 1 on any finding
set -u
PORT="${PORT:-8042}"; PORT2="${PORT2:-8043}"; JPORT="${JPORT:-9431}"; MYSQL_PORT="${MYSQL_PORT:-}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"; PASSWORD='Password123!'; TAG=dscurl
NET="10.239.$((RANDOM % 250 + 1))"; IP="$NET.1"
API_PID=""; API2_PID=""; J_PID=""; A_ORG=""; LN=0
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

outside() { # outside make|drop : the outside database, on this machine only
  api_py - "$1" "$S" "$TMP/outside.json" "${2:-}" <<'PYEOF'
import json, os, sys
import psycopg2
from dotenv import load_dotenv
from sqlalchemy.engine import make_url
load_dotenv(".env")
what, s, out = sys.argv[1:4]
url = make_url(os.environ["MIGRATIONS_DATABASE_URL"])
if url.host not in ("127.0.0.1", "localhost"):
    sys.exit("the database isn't on this machine")
def at(name):
    c = psycopg2.connect(host=url.host, port=url.port, user=url.username, password=url.password, dbname=name)
    c.autocommit = True
    return c.cursor()
if what == "move":
    import psycopg2 as pg
    c = pg.connect(host=url.host, port=url.port, user=url.username, password=url.password, dbname=f"ds_ext_{s}")
    c.autocommit = True
    c.cursor().execute("ALTER TABLE moving RENAME " + sys.argv[4])
    sys.exit()
name, reader, writer = f"ds_ext_{s}", f"ds_reader_{s}", f"ds_writer_{s}"
c = at("postgres")
if what == "drop":
    c.execute(f"DROP DATABASE IF EXISTS {name} WITH (FORCE)")
    for role in (reader, writer, f"ds_part_{s}"):
        c.execute(f"DROP ROLE IF EXISTS {role}")
    sys.exit()
c.execute(f"CREATE DATABASE {name}")
for role in (reader, writer, f"ds_part_{s}"):
    c.execute(f"CREATE ROLE {role} LOGIN PASSWORD 'pw-{role}'")
c = at(name)
c.execute('''CREATE TABLE orders (id int, city text, total numeric(10,2), paid boolean, day date, at timestamptz, "odd""; DROP TABLE orders; --" int, blob json);
INSERT INTO orders VALUES (1,'Cairo',10.50,true,'2026-01-05','2026-01-31 21:00+00',1,'{}'),(2,'Cairo',4.50,false,'2026-02-05','2026-02-01 00:00+00',2,'{}'),
(3,'Muscat',7,true,'2026-02-06',NULL,3,'{}'),(4,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
CREATE TABLE hidden (secret text); INSERT INTO hidden VALUES ('hidden-value');
CREATE TABLE old (n int, d date); INSERT INTO old VALUES (1,'0044-03-15 BC');
CREATE TABLE moving (a text, b int); INSERT INTO moving VALUES ('x',1);
CREATE VIEW slow AS SELECT 1 AS n, pg_sleep(60)::text AS z;''')
c.execute(f"GRANT SELECT ON orders, slow, old, moving TO {reader}; GRANT SELECT, INSERT ON orders TO {writer}")
c.execute(f"GRANT SELECT, UPDATE (total) ON orders TO ds_part_{s}")
json.dump({"host": "127.0.0.1", "port": url.port, "database": name, "username": reader, "password": f"pw-{reader}",
           "table": "orders", "verify_tls": False}, open(out, "w"))
PYEOF
}
cleanup() {
  local status=$?
  [ -n "$J_PID" ] && kill "$J_PID" 2>/dev/null
  [ -n "$A_ORG" ] && { api_py scripts.py e2e:isolation --remove --tag "$TAG" > "$TMP/remove.log" 2>&1 \
    || { echo "  FAIL  the organisations are still there: $(tail -3 "$TMP/remove.log")"; status=1; }; }
  outside drop || status=1
  for p in "$API_PID" "$API2_PID"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done
  rm -rf "$TMP"; exit "$status"
}
wait_for() { for _ in $(seq 1 90); do curl -s -o /dev/null "$1" && return 0; sleep 1; done; stop "$1 didn't answer"; }

S=$(date +%s)
if [ -f "$API_DIR/db-roles/.env" ]; then
  for name in DATABASE_URL SYSTEM_DATABASE_URL; do export "$name=$(sed -n "s/^$name=//p" "$API_DIR/db-roles/.env" | tr -d '\r')"; done
fi
curl -s -o /dev/null --max-time 2 "$API/docs" && stop "something already answers at $API"
trap cleanup EXIT
outside make || stop "no outside database"

echo "start the APIs, the JSON server and the fixture"
(cd "$API_DIR" && CONNECTORS_ALLOW_PRIVATE_URLS=true DATASETS_READS_PER_MINUTE=1000 DASHBOARD_QUERY_TIMEOUT_MS=3000 exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
(cd "$API_DIR" && CONNECTORS_ALLOW_PRIVATE_URLS=false DATASETS_READS_PER_MINUTE=1000 exec "$PY" scripts.py dev --port "$PORT2" --no-reload > "$TMP/api2.log" 2>&1) & API2_PID=$!
JPORT=$JPORT node -e '
let rows=[{sku:"a",price:{net:2.5},tags:["x","y"]},{sku:"b",price:{net:4}}];
require("http").createServer((q,r)=>{
  if(q.url.startsWith("/set")){rows=rows.map(({sku,...x})=>({code:sku,...x}));return r.end("ok")}
  if(q.url.startsWith("/go")){r.writeHead(302,{location:"/data"});return r.end()}
  if(q.url.startsWith("/big")){r.write("[");for(let i=0;i<80;i++)r.write(JSON.stringify({a:"x".repeat(1e5)})+",");return r.end("{}]")}
  r.end(JSON.stringify({meta:1,items:rows}))}).listen(+process.env.JPORT)' & J_PID=$!
FIX="$(api_py scripts.py e2e:isolation --tag "$TAG" 2>"$TMP/fixture.log" | tail -1)"
A_ORG=$(echo "$FIX" | js d.A.org_id 2>/dev/null); [[ "$A_ORG" =~ ^[0-9]+$ ]] || { A_ORG=""; stop "no fixture :: $(tail -3 "$TMP/fixture.log")"; }
A_UNIT=$(echo "$FIX" | js d.A.unit_id)
wait_for "$API/docs"; wait_for "http://localhost:$PORT2/docs"
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A signs in"
login B "$(echo "$FIX" | js d.B.email)"; need 200 "B signs in"

q() { printf '{"query":{"source":%s,"measures":%s,"dimensions":%s%s}%s}' "$1" "${2:-$CNT}" "${3:-[]}" "${4:+,$4}" "${5:+,\"filters\":$5}"; }
CNT='[{"name":"n","agg":"count"}]'
ask() { call "$1" POST /dashboards/query "$2"; }
rows_are() { same "$(printf '%s' "$BODY" | js 'JSON.stringify(d.rows)' 2>/dev/null)" "$1" "$2"; }
chart() { printf '{"schema":"chart/1.0","type":"%s","title":"%s","query":%s}' "$1" "$2" "$(q "$3" "${4:-$CNT}" "${5:-[]}" | js 'JSON.stringify(d.query)')"; }
dash() { printf '{"name":"%s","visibility":"data","definition":{"schema":"dashboard/1.0","widgets":[%s]}}' "$1" "$2"; }
widget() { printf '{"id":"%s","chart":%s}' "$1" "$2"; }
upload() { # upload JAR METHOD PATH FILE [extra -F...]
  local jar="$1" m="$2" p="$3" f="$4"; shift 4
  local out; out="$(cd "$TMP" && curl -s -X "$m" -b "$TMP/$jar" -H "X-Forwarded-For: $IP" -w $'\n%{http_code}' -F "file=@$f" "$@" "$API$p")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
key() { get "d.columns.find(c=>c.name==='$1').key"; }

echo "setup: people"
call A GET /roles/permissions; PERMS="$BODY"
role() { local name="$1" ids; shift; ids="$(printf '%s' "$PERMS" | js "d.filter(p=>'$*'.split(' ').includes(p.resource+':'+p.action)).map(p=>p.id).join(',')")"
  call A POST /roles "{\"name\":\"$name $S\",\"permission_ids\":[$ids]}"; need 201 "role $name"; ROLE_ID=$(get d.id); }
person() { call A POST /employees "{\"first_name\":\"P$1\",\"last_name\":\"L\",\"username\":\"ds_$1_$S\",\"email\":\"ds-$1-$S@example.com\",\"password\":\"secret123\",\"unit_id\":$2,\"role_id\":$3}"
  need 201 "$1"; E[$1]=$(get d.id); login "$1" "ds-$1-$S@example.com" secret123; need 200 "$1 signs in"; }
unit() { call A POST /units "{\"name\":\"$1 $S\",\"organisation_id\":$A_ORG,\"type\":\"$2\",\"parent_unit_id\":$A_UNIT}"; need 201 "unit $1"; ID[$1]=$(get d.id); }
call A PUT /business-calendar '{"timezone":"Asia/Dubai","weekend_days":[5,6],"work_start":"09:00","work_end":"17:00","holidays":[]}'; need 200 calendar
unit north branch; unit south department
# the token lists the units under the admin's own, so it is read again
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A signs in again"
role given dashboards:read dashboards:update datasets:read data_tables:read; R_GIVEN=$ROLE_ID
role other dashboards:read dashboards:update dashboards:delete datasets:read data_tables:read submissions:read; R_OTHER=$ROLE_ID
role flows dashboards:read workflows:read; R_FLOWS=$ROLE_ID
person given "$A_UNIT" "$R_GIVEN"; person other "$A_UNIT" "$R_OTHER"; person flows "${ID[north]}" "$R_FLOWS"

echo "files"
printf 'City;Total;Day;Phone\nCairo;1.5;2026-01-02;0501\nCairo;2.5;2026-02-02;0502\nMuscat;10;2026-02-03;\n' > "$TMP/a.csv"
upload A POST /datasets/file a.csv -F "name=Sales $S" -F "role_ids=$R_GIVEN"; expect 201 "a CSV becomes a dataset"
DS=$(get d.id); CITY=columns.$(key City); TOTAL=columns.$(key Total); DAY=columns.$(key Day)
truthy 'd.row_count===3&&d.columns.map(c=>c.type).join()==="text,number,date,text"' "its rows and the types of its columns"
SRC="{\"type\":\"dataset\",\"dataset_id\":$DS}"
SUM="[{\"name\":\"s\",\"agg\":\"sum\",\"field\":\"$TOTAL\"}]"
ask given "$(q "$SRC" "$SUM" "[{\"field\":\"$CITY\"}]" '"sort":[{"by":"s","direction":"desc"}]')"
rows_are "[{\"$CITY\":\"Muscat\",\"s\":10},{\"$CITY\":\"Cairo\",\"s\":4}]" "a role it was given to charts it"
ask A "$(q "$SRC" "$CNT" "[{\"field\":\"$DAY\",\"bucket\":\"month\"}]" "\"filters\":{\"==\":[{\"var\":\"$CITY\"},\"Cairo\"]}")"
rows_are "[{\"$DAY\":\"2026-01-01\",\"n\":1},{\"$DAY\":\"2026-02-01\",\"n\":1}]" "by month, filtered"
ask A "$(q "$SRC" "$CNT" '[]' '' '[{"dimension":"submitted_at","from":"2026-01-01"},{"dimension":"unit","values":[1]}]')"
truthy 'd.rows[0].n===3&&d.applied_filters.length===0' "filters it has no field for are said not to apply"
ask A "$(q "$SRC" "$CNT" '[]' "\"filters\":{\"==\":[{\"var\":\"$CITY\"},\"x' OR '1'='1\"]}")"; rows_are '[{"n":0}]' "an injected value is a value"
ask A "$(q "$SRC" "$CNT" '[{"field":"organisation_id"}]')"; refused 422 dashboards.unknown_field "a column it doesn't have"
for who in other flows; do ask $who "$(q "$SRC")"; refused 404 datasets.not_found "$who can't chart it"; done
ask B "$(q "$SRC")"; refused 404 datasets.not_found "B can't chart A's"
for c in "GET /datasets/$DS" "GET /dashboards/sources/dataset/$DS" "GET /dashboards/sources/dataset/$DS/broken" "DELETE /datasets/$DS" "POST /datasets/$DS/refresh"; do call B $c; expect 404 "B: $c"; done
call B PATCH "/datasets/$DS" '{"name":"mine"}'; expect 404 "B can't rename it"
upload B PUT "/datasets/$DS/file" a.csv; expect 404 "B can't replace its file"
call B GET /datasets; truthy 'd.items.length===0' "B's list is empty"
call B GET /dashboards/sources; truthy "!JSON.stringify(d).includes('$S')" "nor do B's sources name anything of A"
call other GET /dashboards/sources; truthy "!JSON.stringify(d.others).includes('Sales')" "nor another role's"
call given GET "/datasets/$DS"; truthy 'd.role_ids===null&&d.config===null&&!d.can_edit' "who may only chart it isn't told whose it is"
call given PATCH "/datasets/$DS" '{"name":"x"}'; expect 403 "nor may they change it"
upload A POST /datasets/file a.csv -F "name=sales $S"; refused 409 datasets.name_taken "a name is used once"
BROLE=$(call B GET /roles >/dev/null; call B GET /roles; get '(d.items||d)[0].id')
call A PATCH "/datasets/$DS" "{\"role_ids\":[$BROLE]}"; refused 422 datasets.role_not_found "B's role can't be given it"
call A POST /files '{"purpose":"dataset","name":"a.csv","content_type":"text/csv","size":10}'; [ "$CODE" -ge 400 ] && pass "$CODE the files API takes no dataset" || bad "the files API took a dataset"

echo "dashboards, and a column that goes"
call A POST /dashboards "$(dash "Money $S" "$(widget w1 "$(chart bar "By city" "$SRC" "$SUM" "[{\"field\":\"$CITY\"}]")"),$(widget w2 "$(chart kpi Count "$SRC")")")"; expect 201 "saved on a dataset"; DB=$(get d.id)
call A POST /dashboards/queries "{\"name\":\"Q\",\"definition\":$(chart kpi Count "$SRC")}"; expect 201 "a saved query"
call A GET "/dashboards/queries?source=dataset:$DS"; truthy 'd.items.length===1&&d.items[0].form_id===null' "and found by its source"
call other GET "/dashboards/queries"; truthy 'd.items.length===0' "not by another role"
call other GET "/dashboards/$DB"; expect 404 "who sees no source of it can't open it"
call other GET /dashboards; truthy 'd.items.length===0' "nor find it, though they see every form"
call other POST /dashboards "$(dash X "$(widget w "$(chart kpi C "$SRC")")")"; refused 422 dashboards.source_unavailable "nor save a chart of it"
call given GET "/dashboards/$DB"; truthy 'd.definition.widgets.every(w=>w.chart)' "who may chart it can"
call B GET "/dashboards/$DB/broken"; expect 404 "B can't ask what is broken"
printf 'Town;Total;Day;Phone\nCairo;many;2026-01-02;0501\n' > "$TMP/b.csv"
upload A PUT "/datasets/$DS/file" b.csv; expect 200 "a file with a renamed column"
truthy 'd.drift.map(c=>c.name+":"+c.problem).sort().join()==="City:missing,Total:type"' "marks the dataset"
call A GET "/dashboards/$DB/broken"; truthy 'd.items.length===1&&d.items[0].widget_id==="w1"&&d.items[0].missing[0].label==="City"' "and names the widget and the column"
call A GET "/dashboards/sources/dataset/$DS/broken"; truthy "d.items.length===1&&d.items[0].dashboard_id===$DB" "from the dataset too"
upload A PUT "/datasets/$DS/file" a.csv; truthy '!d.drift.some(c=>c.name==="City"||c.name==="Total")' "until the column is back"

echo "JSON behind a URL"
U="http://127.0.0.1:$JPORT"
call A POST /datasets/url "{\"name\":\"Api $S\",\"connection\":{\"url\":\"$U/data?token=tok-$S\"}}"; expect 201 "read and flattened"
JS=$(get d.id); NET_=columns.$(key price.net)
truthy "d.row_count===2&&!JSON.stringify(d).includes('tok-')" "its rows are kept, and its token never told"
ask A "$(q "{\"type\":\"dataset\",\"dataset_id\":$JS}" "[{\"name\":\"a\",\"agg\":\"avg\",\"field\":\"$NET_\"}]")"; rows_are '[{"a":3.25}]' "charted"
curl -s "$U/set" > /dev/null; call A POST "/datasets/$JS/refresh"; truthy 'd.drift.length===1&&d.drift[0].name==="sku"' "a refresh sees what was renamed"
call A PUT "/datasets/$JS/url" "{\"url\":\"$U/go\"}"; refused 422 datasets.outside_unreachable "a redirect isn't followed"
call A PUT "/datasets/$JS/url" "{\"url\":\"$U/big\"}"; refused 422 datasets.outside_too_large "nor is a huge answer read"


echo "an outside Postgres"
CONN="$(cat "$TMP/outside.json")"
conn() { printf '%s' "$CONN" | js "JSON.stringify({...d,$1})"; }
pgds() { printf '{"name":"%s %s","kind":"%s","connection":%s}' "$1" "$S" "${3:-postgres}" "$2"; }
call A POST /datasets/database "$(pgds Writer "$(conn "username:'ds_writer_$S',password:'pw-ds_writer_$S'")")"; refused 422 datasets.outside_writable "a user who can write is refused"
call A POST /datasets/database "$(pgds Part "$(conn "username:'ds_part_$S',password:'pw-ds_part_$S'")")"; refused 422 datasets.outside_writable "nor one who can write a single column"
call A POST /datasets/database "$(pgds Wrong "$(conn "password:'nope'")")"; refused 422 datasets.outside_unreachable "a wrong password says no more than that"
call A POST /datasets/database "$(pgds Hidden "$(conn "table:'hidden'")")"; expect 422 "a table the user can't read"
call A POST /datasets/database "$(pgds Orders "$CONN")"; expect 201 "a table of it"
EX=$(get d.id); EXS="{\"type\":\"dataset\",\"dataset_id\":$EX}"
truthy "!JSON.stringify(d).includes('pw-')&&d.row_count===null&&!d.columns.some(c=>c.name==='blob')" "no password in the answer, no column of JSON"
ODD=columns.$(get 'd.columns.find(c=>c.name.startsWith("odd")).key'); AT=columns.$(key at)
ask A "$(q "$EXS" '[{"name":"s","agg":"sum","field":"columns.total"},{"name":"n","agg":"count"}]' '[{"field":"columns.city"}]')"
rows_are '[{"columns.city":"Cairo","s":15,"n":2},{"columns.city":"Muscat","s":7,"n":1},{"columns.city":null,"s":null,"n":1}]' "asked when a chart is, its decimals as numbers"
ask A "$(q "$EXS" "$CNT" "[{\"field\":\"$AT\",\"bucket\":\"month\"}]")"; rows_are "[{\"$AT\":\"2026-02-01\",\"n\":2},{\"$AT\":null,\"n\":2}]" "in the organisation's own days"
ask A "$(q "$EXS" "[{\"name\":\"m\",\"agg\":\"max\",\"field\":\"$ODD\"}]")"; rows_are '[{"m":3}]' "a column named to break out of the SQL"
ask A "$(q "$EXS" "$CNT" '[]' '"filters":{"==":[{"var":"columns.paid"},true]}')"; rows_are '[{"n":2}]' "filtered"
ask B "$(q "$EXS")"; refused 404 datasets.not_found "B can't ask it"
call A PUT "/datasets/$EX/database" "$(conn "host:'127.0.0.1',password:''")"; expect 422 "another place needs its password typed"
call A POST /datasets/database "$(pgds Slow "$(conn "table:'slow'")")"; expect 201 "a view that never ends"
T0=$(date +%s); ask A "$(q "{\"type\":\"dataset\",\"dataset_id\":$(get d.id)}" "$CNT" '[{"field":"columns.z"}]')"
refused 504 datasets.outside_timeout "is stopped"; [ $(( $(date +%s) - T0 )) -le 8 ] && pass "in time" || bad "too late"
call A POST /datasets/database "$(pgds Old "$(conn "table:'old'")")"; need 201 old
ask A "$(q "{\"type\":\"dataset\",\"dataset_id\":$(get d.id)}" "$CNT" '[{"field":"columns.d"}]')"; refused 422 datasets.outside_failed "a date before the year 1"
call A POST /datasets/database "$(pgds Moving "$(conn "table:'moving'")")"; need 201 moving; MV=$(get d.id); MQ="$(q "{\"type\":\"dataset\",\"dataset_id\":$MV}" "$CNT" '[{"field":"columns.a"}]')"
ask A "$MQ"; rows_are '[{"columns.a":"x","n":1}]' "a table before it changes"
call A POST /dashboards "$(dash "Moving $S" "$(widget w1 "$(chart bar "By a" "{\"type\":\"dataset\",\"dataset_id\":$MV}" "$CNT" '[{"field":"columns.a"}]')")")"; need 201 dashboard; MD=$(get d.id)
outside move "a TO z"; ask A "$MQ"; refused 422 datasets.outside_changed "a column renamed under a chart"
call A GET "/datasets/$MV"; truthy 'd.drift.length===1&&d.drift[0].name==="a"' "marks the dataset without a refresh"
call A GET "/dashboards/$MD/broken"; truthy 'd.items.length===1&&d.items[0].missing[0].label==="a"' "and its dashboard names the chart"
outside move "z TO a"; ask A "$MQ"; rows_are '[{"columns.a":"x","n":1}]' "once it is back the chart works, by itself"
call A GET "/datasets/$MV"; truthy 'd.drift.length===0' "and the mark is gone"
call A GET "/dashboards/$MD/broken"; truthy 'd.items.length===0' "there too"
if [ -n "$MYSQL_PORT" ]; then
  MY="{\"host\":\"127.0.0.1\",\"port\":$MYSQL_PORT,\"database\":\"shop\",\"username\":\"reader\",\"password\":\"pw-reader\",\"table\":\"orders\",\"verify_tls\":false}"
  call A POST /datasets/database "$(pgds MyWriter "$(printf '%s' "$MY" | js 'JSON.stringify({...d,username:"writer",password:"pw-writer"})')" mysql)"; refused 422 datasets.outside_writable "MySQL: a user who can write is refused"
  call A POST /datasets/database "$(pgds My "$MY" mysql)"; expect 201 "MySQL: a table of it"
  MS="{\"type\":\"dataset\",\"dataset_id\":$(get d.id)}"
  ask A "$(q "$MS" '[{"name":"s","agg":"sum","field":"columns.total"}]' '[{"field":"columns.city"}]' '"sort":[{"by":"s","direction":"desc"}]')"
  rows_are '[{"columns.city":"Cairo","s":15},{"columns.city":"Muscat","s":7},{"columns.city":null,"s":null}]' "MySQL: its numbers, nothing last"
  for b in "week 2026-01-05 2026-02-02" "month 2026-01-01 2026-02-01" "quarter 2026-01-01" "year 2026-01-01"; do set -- $b
    ask A "$(q "$MS" "$CNT" "[{\"field\":\"columns.day\",\"bucket\":\"$1\"}]" '"filters":{"not":[{"empty":[{"var":"columns.day"}]}]}')"
    same "$(get 'd.rows.map(r=>r["columns.day"]).join(" ")')" "${b#* }" "MySQL: by $1"; done
  ask A "$(q "$MS" "$CNT" '[]' '"filters":{">":[{"var":"columns.city"},"D"]}')"; rows_are '[{"n":1}]' "MySQL: texts compared"
fi

echo "addresses inside our network, on an API as in production"
OLD="$API"; API="http://localhost:$PORT2"
for h in 127.0.0.1 localhost 10.0.0.1 169.254.169.254 0.0.0.0; do
  call A POST /datasets/database "$(pgds "In$h" "$(conn "host:'$h'")")"; refused 422 datasets.outside_unsafe "a database at $h"; done
for u in "https://127.0.0.1/x" "https://169.254.169.254/latest" "http://example.com/x" "file:///etc/passwd"; do
  call A POST /datasets/url "{\"name\":\"In\",\"connection\":{\"url\":\"$u\"}}"; refused 422 datasets.outside_unsafe "$u"; done
ask A "$(q "$EXS")"; refused 422 datasets.outside_unsafe "nor is a stored one asked"
API="$OLD"

echo "data tables"
call A POST /data-tables "{\"name\":\"Stock $S\",\"definition\":{\"columns\":[{\"key\":\"item\",\"label\":\"Item\",\"type\":\"text\"},{\"key\":\"left\",\"label\":\"Left\",\"type\":\"number\"}],\"access\":{\"read\":[$R_GIVEN],\"write\":[]}}}"; need 201 table; TB=$(get d.id)
for r in '{"item":"Pen","left":3}' '{"item":"Pen","left":4}' '{"item":"Cup"}'; do call A POST "/data-tables/$TB/rows" "{\"data\":$r}"; need 201 row; done
TS="{\"type\":\"table\",\"table_id\":$TB}"; TQ="$(q "$TS" '[{"name":"s","agg":"sum","field":"columns.left"}]' '[{"field":"columns.item"}]')"
ask given "$TQ"; rows_are '[{"columns.item":"Cup","s":null},{"columns.item":"Pen","s":7}]' "charted by who may read its rows"
for who in other B; do ask $who "$TQ"; refused 404 data_tables.not_found "not by $who"; done

echo "workflows"
call A POST /forms "{\"name\":\"Anon $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"settings\":{\"anonymous\":true},\"fields\":[{\"key\":\"a\",\"question\":\"A\",\"type\":\"number\",\"order\":0}]}"; need 201 form; AF=$(get d.id); AQ=$(get 'd.fields[0].id')
call flows POST /submissions/start "{\"form_id\":$AF}"; need 201 start; AS=$(get d.id)
call flows POST "/submissions/$AS/submit" "{\"answers\":{\"$AQ\":1}}"; need 200 submit
call A POST /workflows "{\"name\":\"Leave $S\"}"; need 201 workflow; WF=$(get d.id)
api_py - "$A_ORG" "$WF" "${ID[north]}" "${ID[south]}" "$AS" "${E[given]}" <<'PYEOF' || stop "no runs"
import json, sys
from sqlalchemy import text
from db import system_session
org, wf, north, south, anon, who = map(int, sys.argv[1:])
with system_session() as db:
    v = db.scalar(text("INSERT INTO workflow_versions (workflow_id, number, document) VALUES (:w, 1, '{}') RETURNING id"), {"w": wf})
    db.execute(text("UPDATE workflows SET status='live', current_version_id=:v WHERE id=:w"), {"v": v, "w": wf})
    def run(unit, status, outcome, hours, sub=None, requester=None):
        return db.scalar(text("""INSERT INTO workflow_instances (organisation_id, workflow_id, version_id, submission_id, requester_id, unit_id, status, outcome, current_node_id, started_at, finished_at)
          VALUES (:o,:w,:v,:s,:r,:u,:st,:oc,'n','2026-03-10T21:00Z', CASE WHEN CAST(:h AS int) IS NULL THEN NULL ELSE timestamptz '2026-03-10T21:00Z' + make_interval(hours => :h) END) RETURNING id"""),
          {"o": org, "w": wf, "v": v, "s": sub, "r": requester, "u": unit, "st": status, "oc": outcome, "h": hours})
    def task(i, n, title, status, outcome, due, done):
        db.execute(text("""INSERT INTO workflow_tasks (organisation_id, instance_id, node_id, title, round, position, kind, status, outcome, assignee_id, opened_at, due_at, decided_at)
          VALUES (:o,:i,'n',:t,:n,0,'approval',:s,:oc,:a,'2026-03-10T21:00Z', timestamptz '2026-03-10T21:00Z' + make_interval(hours => :d), CASE WHEN CAST(:dn AS int) IS NULL THEN NULL ELSE timestamptz '2026-03-10T21:00Z' + make_interval(hours => :dn) END)"""),
          {"o": org, "i": i, "t": title, "n": n, "s": status, "oc": outcome, "a": who, "d": due, "dn": done})
    a = run(north, "completed", "approved", 10); b = run(south, "completed", "rejected", 20); c = run(south, "waiting", None, None)
    d = run(north, "completed", "approved", 5, sub=anon, requester=who)
    task(a, 1, "Manager", "done", "approved", 8, 4); task(b, 1, "Manager", "done", "rejected", 8, 12); task(c, 1, "Finance", "open", None, 8, None)
    task(d, 1, "AnonStep", "done", "approved", 8, 1)
    db.commit()
PYEOF
WS="{\"type\":\"workflow\",\"workflow_id\":$WF}"; WT="{\"type\":\"workflow_tasks\",\"workflow_id\":$WF}"
H='[{"name":"n","agg":"count"},{"name":"h","agg":"avg","field":"run_hours"}]'
ask A "$(q "$WS" "$H" '[{"field":"run_outcome"}]')"
rows_are '[{"run_outcome":"approved","n":2,"h":10},{"run_outcome":"rejected","n":1,"h":20},{"run_outcome":null,"n":1,"h":null}]' "runs by outcome; an anonymous one's hours aren't told"
ask A "$(q "$WS" "$CNT" '[{"field":"started_at","bucket":"day"}]')"; rows_are '[{"started_at":"2026-03-11","n":4}]' "in the organisation's days"
ask A "$(q "$WS" "$CNT" '[{"field":"unit"}]')"; truthy "d.rows.find(r=>r.unit===${ID[north]}).n===1&&d.rows.find(r=>r.unit===null).n===1" "an anonymous sender's unit isn't told"
ask A "$(q "$WS" "$CNT" '[]' '' "[{\"dimension\":\"unit\",\"values\":[${ID[south]}]}]")"; rows_are '[{"n":2}]' "a unit filter applies"
ask A "$(q "$WT" '[{"name":"n","agg":"count"},{"name":"h","agg":"avg","field":"task_hours"}]' '[{"field":"step"},{"field":"deadline"}]')"
rows_are '[{"step":"Finance","deadline":"running","n":1,"h":null},{"step":"Manager","deadline":"met","n":1,"h":4},{"step":"Manager","deadline":"missed","n":1,"h":12}]' "steps, their times and deadlines, without an anonymous response's"
ask flows "$(q "$WT" "$CNT" '[{"field":"step"}]')"; rows_are '[{"step":"Manager","n":1}]' "only their own unit's"; truthy 'd.scope==="units"' "which it says"
ask flows "$(q "$WT" "$CNT" '[]' '' "[{\"dimension\":\"unit\",\"values\":[${ID[south]}]}]")"; rows_are '[]' "a filter on another unit finds nothing"
ask flows "$(q "$WT" "$CNT" '[{"field":"assignee"}]')"; refused 422 dashboards.unknown_field "nobody is named without employees:read"
for who in given B; do for s in "$WS" "$WT"; do ask $who "$(q "$s")"; refused 404 workflows.not_found "$who can't chart it"; done; done

ask flows "$(q "$WS")"; rows_are '[{"n":1}]' "an anonymous run in their unit isn't counted: that would tell where its sender is"

echo "what is logged, and what goes with a dataset"
call A GET "/audit/events?limit=100"; expect 200 "the audit log"; truthy "!/pw-|tok-|127\\.0\\.0\\.1:|ds_reader/.test(JSON.stringify(d))" "the audit log has no secret nor address"
api_py - "$S" <<'PYEOF' && pass "nor has the database" || bad "a secret is in the database as it was typed"
import sys
from sqlalchemy import text
from db import system_session
with system_session() as db:
    sys.exit(any("pw-" in r or "tok-" in r for r in db.scalars(text("SELECT datasets::text FROM datasets"))))
PYEOF
grep -q "pw-ds_\|tok-$S" "$TMP/api.log" "$TMP/api2.log" && bad "a secret is in the API's log" || pass "nor has the API's log"
call A GET /roles; person boss "$A_UNIT" "$(get '(d.items||d).find(r=>r.is_system).id')"
call A DELETE "/datasets/$DS"; expect 204 "deleted"
call boss GET "/dashboards/$DB"; truthy 'd.can_edit&&d.can_delete' "another admin still opens its dashboard, and may mend it"
call boss GET /dashboards; truthy "d.items.some(x=>x.id===$DB)" "and finds it"
call given GET "/dashboards/$DB"; expect 404 "nobody else does"
call A GET "/dashboards/queries?source=dataset:$DS"; truthy 'd.items.length===0' "its saved queries went too"
call A GET "/dashboards/$DB"; expect 200 "its dashboard still opens for who made it"
ask A "$(q "$SRC")"; refused 404 datasets.not_found "and its chart says it is gone"

OK=$(cat "$TMP"/tally.* | grep -c ok); FAILS=$(cat "$TMP"/tally.* | grep -c FAIL)
echo "$OK ok, $FAILS failed"; [ "$FAILS" = 0 ]
