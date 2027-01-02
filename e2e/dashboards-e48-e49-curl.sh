#!/usr/bin/env bash
# The charts of a form's results and its metrics (E4.8); links, files, schedules
# and snapshots of dashboards (E4.9) with plain curl, against an API signed in as
# cx_app and cx_system. Needs the 6b7c8d9e0f1a migration.
#
# Two throwaway organisations (tag defcurl). In A two branches, one with a team
# under it, and people who each may do something else. Attacks: organisation B on
# everything of A; roles without the permission; nobody signed in; another unit's
# numbers through a link, a file and a snapshot; a forged, expired and revoked
# link; somebody else's file and snapshot, for an admin too; and a snapshot after
# its person lost units, the role or the dashboard, or the form became anonymous.
#
# Starts its own cx-api on $PORT (default 8048). Time is moved by SQL, and the
# job is run by hand. A file is drawn for real in e48-e49-dashboards.spec.ts:
# here there is no page to draw, so it fails, and one is put there by SQL.
#   Usage: bash e2e/dashboards-e48-e49-curl.sh    one line per check; exits 1 on any finding
set -u
PORT="${PORT:-8048}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
CRON="${JOBS_CRON_SECRET:-$(grep -E '^JOBS_CRON_SECRET=' "$API_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r"')}"
TMP="$(mktemp -d)"; PASSWORD='Password123!'; TAG=defcurl
NET="10.240.$((RANDOM % 250 + 1))"; IP="$NET.1"
API_PID=""; A_ORG=""; LN=0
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
stop() { echo "setup failed: $1"; grep -E "^(psycopg2|sqlalchemy|[A-Za-z.]*Error)|^DETAIL|^LINE" "$TMP/api.log" 2>/dev/null | tail -6; exit 2; }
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

cleanup() {
  local status=$?
  [ -n "$A_ORG" ] && { api_py scripts.py e2e:isolation --remove --tag "$TAG" > "$TMP/remove.log" 2>&1 \
    || { echo "  FAIL  the organisations are still there: $(tail -3 "$TMP/remove.log")"; status=1; }; }
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null
  rm -rf "${TMP:?}"; exit "$status"
}
wait_for() { for _ in $(seq 1 90); do curl -s -o /dev/null "$1" && return 0; sleep 1; done; stop "$1 didn't answer"; }

S=$(date +%s)
if [ -f "$API_DIR/db-roles/.env" ]; then
  for name in DATABASE_URL SYSTEM_DATABASE_URL; do export "$name=$(sed -n "s/^$name=//p" "$API_DIR/db-roles/.env" | tr -d '\r')"; done
fi
[ -n "$CRON" ] || stop "no JOBS_CRON_SECRET: the relay can't be run"
curl -s -o /dev/null --max-time 2 "$API/docs" && stop "something already answers at $API"
trap cleanup EXIT
(cd "$API_DIR" && JOBS_RUNNER=inline DASHBOARD_CACHE_SECONDS=0 EMAIL_PROVIDERS=log DASHBOARD_FILES=true APP_URL=http://127.0.0.1:9 exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
FIX="$(api_py scripts.py e2e:isolation --tag "$TAG" 2>"$TMP/fixture.log" | tail -1)"
A_ORG=$(echo "$FIX" | js d.A.org_id 2>/dev/null); [[ "$A_ORG" =~ ^[0-9]+$ ]] || { A_ORG=""; stop "no fixture :: $(tail -3 "$TMP/fixture.log")"; }
A_UNIT=$(echo "$FIX" | js d.A.unit_id); B_ORG=$(echo "$FIX" | js d.B.org_id); B_UNIT=$(echo "$FIX" | js d.B.unit_id)
wait_for "$API/docs"
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A signs in"
login B "$(echo "$FIX" | js d.B.email)"; need 200 "B signs in"

CNT='[{"name":"n","agg":"count"}]'
q() { printf '{"source":%s,"measures":%s,"dimensions":%s%s}' "$1" "${2:-$CNT}" "${3:-[]}" "${4:+,$4}"; }
ask() { call "$1" POST /dashboards/query "{\"query\":$2${3:+,$3}}"; }
behind() { call "$1" POST /dashboards/records "{\"query\":$2${3:+,$3}}"; }
rows_are() { same "$(printf '%s' "$BODY" | js 'JSON.stringify(d.rows)' 2>/dev/null)" "$1" "$2"; }
chart() { printf '{"type":"%s","title":"%s","query":%s}' "$1" "$2" "$3"; }
dash() { printf '{"name":"%s","definition":{"widgets":[{"id":"w1","chart":%s}],"filters":[{"id":"f","dimension":"unit","label":"LABEL-%s"}]}}' "$1" "$2" "$S"; }
[ -n "${SYSTEM_DATABASE_URL:-}" ] || export SYSTEM_DATABASE_URL="$(grep -E '^SYSTEM_DATABASE_URL=' "$API_DIR/.env" | tail -1 | cut -d= -f2- | tr -d '\r"')"
# sql STATEMENT: a change behind the API's back
sql() { api_py - "$1" 2>"$TMP/sql.log" <<'PYEOF' || stop "sql :: $(tail -2 "$TMP/sql.log")"
import os, re, sys
import psycopg2
with psycopg2.connect(re.sub(r"^postgresql\+\w+:", "postgresql:", os.environ["SYSTEM_DATABASE_URL"])) as db, db.cursor() as cursor:
    cursor.execute(sys.argv[1])
    print("|".join(str(v) for row in cursor.fetchall() for v in row) if cursor.description else cursor.rowcount)
PYEOF
}
job() { api_py -c "from common.worker.registry import JOBS; print('RAN', JOBS['$1'].func())" 2>"$TMP/job.log" | grep RAN | tr -d '\r'; }
# denied JAR METHOD PATH [JSON]: whoever can't is told nothing
denied() { local who="$1"; call "$@"; case "$CODE" in 401|403|404) pass "$CODE $who: $2 $3" | sed "s/[0-9]\{6,\}/N/g";; *) bad "$CODE $who: $2 $3 :: $(echo "$BODY" | head -c 200)";; esac; }

echo "setup"
call A GET /roles/permissions; PERMS="$BODY"
role() { local name="$1" ids; shift; ids="$(printf '%s' "$PERMS" | js "d.filter(p=>'$*'.split(' ').includes(p.resource+':'+p.action)).map(p=>p.id).join(',')")"
  call A POST /roles "{\"name\":\"$name $S\",\"permission_ids\":[$ids]}"; need 201 "role $name"; ROLE_ID=$(get d.id); }
person() { call A POST /employees "{\"first_name\":\"P$1\",\"last_name\":\"L$S\",\"username\":\"de_$1_$S\",\"email\":\"de-$1-$S@example.com\",\"password\":\"secret123\",\"unit_id\":$2,\"role_id\":$3}"
  need 201 "$1"; E[$1]=$(get d.id); again "$1"; }
again() { login "$1" "de-$1-$S@example.com" secret123; need 200 "$1 signs in"; }
unit() { call A POST /units "{\"name\":\"$1 $S\",\"organisation_id\":$A_ORG,\"type\":\"$2\",\"parent_unit_id\":$3}"; need 201 "unit $1"; ID[$1]=$(get d.id); }
unit north branch "$A_UNIT"; unit south branch "$A_UNIT"; unit team department "${ID[north]}"
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A signs in again"
role maker dashboards:read dashboards:update submissions:read forms:update employees:read; R_MAKER=$ROLE_ID
role viewer dashboards:read submissions:read; R_VIEWER=$ROLE_ID
role plain dashboards:read dashboards:update; R_PLAIN=$ROLE_ID
role forms forms:update; R_FORMS=$ROLE_ID
role none tasks:read; R_NONE=$ROLE_ID
person maker "$A_UNIT" "$R_MAKER"; person viewer "${ID[north]}" "$R_VIEWER"; person plain "${ID[team]}" "$R_PLAIN"
person forms "$A_UNIT" "$R_FORMS"; person nobody "${ID[south]}" "$R_NONE"; person local "${ID[north]}" "$R_MAKER"
call A POST /forms "{\"name\":\"Visits $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"sections\":[{\"id\":1,\"title\":\"First\",\"order\":0},{\"id\":2,\"title\":\"Second\",\"order\":1}],\"fields\":[
 {\"key\":\"rec\",\"question\":\"Recommend\",\"type\":\"nps\",\"order\":0,\"section_id\":1},{\"key\":\"c\",\"question\":\"Colour\",\"type\":\"single_choice\",\"options\":[\"Red\",\"Blue\"],\"order\":1,\"section_id\":1},
 {\"key\":\"m\",\"question\":\"Many\",\"type\":\"multi_choice\",\"options\":[\"X\",\"Y\"],\"order\":0,\"section_id\":2},{\"key\":\"t\",\"question\":\"Say\",\"type\":\"text\",\"order\":1,\"section_id\":2}]}"
need 201 "the form"; F=$(get d.id); Q=($(get "['rec','c','m'].map(k=>d.fields.find(f=>f.key===k).id).join(' ')"))
answer() { call "$1" POST /submissions/start "{\"form_id\":$F}"; need 201 "start $1"; SUB=$(get d.id)
  call "$1" POST "/submissions/$SUB/submit" "{\"answers\":{\"${Q[0]}\":$2,\"${Q[1]}\":\"$3\",\"${Q[2]}\":[\"X\"]}}"; need 200 "submit $1"; }
answer viewer 10 Red; answer plain 9 Blue; answer nobody 3 Red
SRC="{\"type\":\"form\",\"form_id\":$F}"; COL='[{"field":"answers.c"}]'

echo "the charts of a form's results"
CH="/results/forms/$F/charts"
charts_of() { get "d.questions.find(q=>q.key==='$1').charts.join()"; }
choose() { local jar="$1"; call A GET "$CH"; call "$jar" PUT "$CH" "$2" -H "If-Match: $(get d.etag)"; }
call maker GET "$CH"; truthy 'd.can_edit&&d.questions.length===4&&d.questions.every(q=>q.charts.join()===q.usual.join())&&d.sections.length===2' "the usual ones at first"
choose maker '{"questions":{"c":["pie","table"],"rec":["nps"]},"hidden_sections":[2]}'; expect 200 "chosen by who manages the form"
call viewer GET "$CH"; same "$(charts_of c)" "pie,table" "everybody who sees the results sees them"; truthy '!d.can_edit&&d.sections[1].hidden' "  and who can't change them is told so"
choose viewer '{}'; refused 403 results.charts_denied "a viewer can't choose"
choose maker '{"questions":{"m":["pie"]}}'; refused 422 results.charts_unknown "a pie of several answers"
choose maker '{"questions":{"nothing":["bar"]}}'; refused 422 results.charts_unknown "a question that isn't there"
choose maker '{"hidden_sections":[9]}'; refused 422 results.charts_unknown "a section that isn't there"
call maker PUT "$CH" '{}'; refused 428 results.charts_if_match "without the etag"
call maker PUT "$CH" '{}' -H 'If-Match: old'; refused 409 results.charts_changed "over somebody else's"
for who in plain nobody forms B -; do denied $who GET "$CH"; denied $who PUT "$CH" '{}'; done
kinds() { call maker GET "/dashboards/ready-made/$1"; get "d.definition.widgets.filter(w=>w.chart.query.dimensions.some(x=>x.field.startsWith('answers.'))).map(w=>w.chart.query.dimensions[0].field.slice(8)+':'+w.chart.type).join()"; }
same "$(kinds "$F")" "rec:nps,c:pie,c:table" "the ready-made dashboard shows the same"
call A GET "/forms/$F"; FTAG="$(get 'd.etag||d.draft_etag||""')"
call A POST "/forms/$F/duplicate"; need 201 "a copy"; COPY=$(get d.id); same "$(kinds "$COPY")" "rec:nps,c:pie,c:table" "so does a copy of the form"
call A PATCH "/forms/$F" '{"name":"Visits again '"$S"'"}' ${FTAG:+-H "If-Match: $FTAG"}; expect 200 "the form is changed"
call A POST "/forms/$F/publish"; [ "$CODE" = 200 ] && pass "200 and published again" || pass "$CODE nothing new to publish"
call maker GET "$CH"; same "$(charts_of c)" "pie,table" "they are kept"

echo "a metric in any dashboard"
REDS="{\"source\":$SRC,\"inputs\":[{\"name\":\"red\",\"agg\":\"count\",\"filters\":{\"==\":[{\"var\":\"answers.c\"},\"Red\"]}},{\"name\":\"all\",\"agg\":\"count\"}],\"formula\":{\"round\":[{\"*\":[{\"/\":[{\"var\":\"red\"},{\"var\":\"all\"}]},100]},1]}}"
call maker POST /dashboards/measures "{\"name\":\"Red share $S\",\"definition\":$REDS}"; expect 201 "a named metric of the form"; M=$(get d.id)
MET="[{\"name\":\"v\",\"agg\":\"calculated\",\"measure_id\":$M}]"
ask maker "$(q "$SRC" "$MET")"; rows_are '[{"v":66.7}]' "worked out over every response"
ask viewer "$(q "$SRC" "$MET")"; rows_are '[{"v":50}]' "  and for a viewer over their units'"
ask maker "$(q "$SRC" "$MET" '[]' '"filters":{"and":[{">=":[{"var":"score"},50]}]}')"; expect 200 "with the page's score filter"
ask maker "$(q "$SRC" "$MET")" "\"filters\":[{\"dimension\":\"unit\",\"values\":[${ID[south]}]},{\"dimension\":\"status\",\"values\":[\"submitted\"]}]"; rows_are '[{"v":100}]' "and its others"

echo "links"
W2="{\"id\":\"w2\",\"chart\":$(chart kpi "METRIC-$S" "$(q "$SRC" "$MET")"),\"x\":0,\"y\":4,\"w\":3,\"h\":2}"
call maker POST /dashboards "$(dash "Board $S" "$(chart bar "TITLE-$S" "$(q "$SRC" "$CNT" "$COL")")" | js "JSON.stringify({...d,definition:{...d.definition,widgets:[{...d.definition.widgets[0],x:0,y:0,w:6,h:4},$W2]}})")"; expect 201 "a private dashboard with both"; D=$(get d.id)
truthy 'd.can_export' "which can be saved as a file"
link() { call "$1" POST "/dashboards/$D/links" "{\"days\":${2:-7}}"; }
link maker 1; expect 201 "its maker makes a link"; T=$(get d.token); L=$(get d.id)
call maker GET "/dashboards/$D/links"; truthy "d.items.length===1&&d.items[0].token==='$T'" "and finds it again"
for n in 0 91 '"7"x'; do call maker POST "/dashboards/$D/links" "{\"days\":$n}"; expect 422 "for $n days"; done
for who in viewer plain nobody local B -; do denied $who GET "/dashboards/$D"; denied $who GET "/dashboards/$D/links"; denied $who POST "/dashboards/$D/links" '{"days":1}'; denied $who DELETE "/dashboards/$D/links/$L"; done
call viewer GET "/dashboards/shared/$T"; truthy "d.definition.widgets[0].chart.title==='TITLE-$S'&&!d.can_edit&&!d.can_share&&!d.can_delete&&!d.can_export" "a colleague opens it, only to look"
ask viewer "$(q "$SRC" "$CNT" "$COL" '"sort":[{"by":"answers.c","direction":"desc"}]')"; rows_are '[{"answers.c":"Red","n":1},{"answers.c":"Blue","n":1}]' "  with their own units' numbers"
call plain GET "/dashboards/shared/$T"; truthy "d.definition.widgets.every(w=>w.locked===true)&&!JSON.stringify(d).includes('TITLE-')&&!JSON.stringify(d).includes('METRIC-')&&!JSON.stringify(d).includes('LABEL-')" "who sees no response gets locked places"
ask plain "$(q "$SRC" "$CNT" "$COL")"; [ "$CODE" = 403 ] && pass "403 and no numbers" || bad "$CODE plain :: $BODY"
call viewer PATCH "/dashboards/$D" '{"name":"x"}' -H 'If-Match: x'; expect 403 "the link gives no right to change it"
call viewer GET "/dashboards/$D"; expect 404 "nor to open it without the link"
for who in nobody -; do denied $who GET "/dashboards/shared/$T"; done
call B GET "/dashboards/shared/$T"; refused 404 dashboards.link_not_found "B, with the link"
call viewer GET "/dashboards/shared/${T%??}AA"; refused 404 dashboards.link_not_found "a forged one"
FORGED="$(node -e "const[b,m]='$T'.split('.');const p=JSON.parse(Buffer.from(b,'base64url'));p.exp+=9e6;console.log(Buffer.from(JSON.stringify(p)).toString('base64url')+'.'+m)")"
call viewer GET "/dashboards/shared/$FORGED"; refused 404 dashboards.link_not_found "one made to last longer"
sql "update dashboard_links set expires_at = now() - interval '1 minute' where id = $L" >/dev/null
call viewer GET "/dashboards/shared/$T"; refused 404 dashboards.link_not_found "one that is over"
link A; expect 201 "an admin makes one"; T=$(get d.token); L=$(get d.id)
call viewer GET "/dashboards/shared/$T"; expect 200 "it opens"
call maker DELETE "/dashboards/$D/links/$L"; expect 204 "its maker takes it back"
call viewer GET "/dashboards/shared/$T"; refused 404 dashboards.link_not_found "and it doesn't any more"
link maker; expect 201 "its maker makes another"; T=$(get d.token); L=$(get d.id)
call A PATCH "/employees/${E[maker]}" "{\"role_id\":$R_NONE}"; expect 200 "the maker loses the role"
call viewer GET "/dashboards/shared/$T"; refused 404 dashboards.link_not_found "  and the link stops"
call A GET "/dashboards/$D/links"; truthy "d.items.some(l=>l.id===$L&&l.works===false)" "  which the list says"
call A PATCH "/employees/${E[maker]}" "{\"role_id\":$R_MAKER}"; expect 200 "and has it back"; again maker
call viewer GET "/dashboards/shared/$T"; expect 200 "  the link works again"
share() { call maker GET "/dashboards/$D/sharing"; call maker PUT "/dashboards/$D/sharing" "$1" -H "If-Match: $(get d.etag)"; }
share '{"visibility":"data","shares":[]}'; expect 200 "the dashboard is opened to all who see its data"
call viewer GET "/dashboards/shared/$T"; expect 200 "  the link goes on"
share '{"visibility":"private","shares":[]}'; expect 200 "and made private again"
call viewer GET "/dashboards/shared/$T"; refused 404 dashboards.link_not_found "  which ends the link"
same "$(sql "select count(*) from dashboard_links where dashboard_id = $D and id = $L")" 0 "  for good"

echo "files"
call maker POST "/dashboards/$D/files" '{"format":"pdf","query":"?x=\u0000"}'; expect 422 "filters that are no text"
call maker POST "/dashboards/$D/files" '{"format":"pdf","query":"?unit=1&unit=../../x"}'; expect 202 "asked for"; FILE=$(get d.id)
call maker GET "/dashboards/files/$FILE"; truthy 'd.status==="failed"' "with no page to draw it says so"
call maker GET "/dashboards/files/$FILE/content"; expect 404 "and has nothing to give"
sql "update dashboard_files set status = 'done', content = 'SECRET-$S'::bytea where id = $FILE" >/dev/null
for try in first wrong; do
  call maker GET "/dashboards/files/$FILE/content"
  [ $try = first ] && { same "$BODY" "SECRET-$S" "theirs, once it is there"; GOOD="$(sql "select access from dashboard_files where id = $FILE")"; sql "update dashboard_files set access = 'another' where id = $FILE" >/dev/null; } \
    || { expect 404 "not once their role or units changed"; sql "update dashboard_files set access = '$GOOD' where id = $FILE" >/dev/null; }
done
for who in A viewer plain nobody local B -; do denied $who GET "/dashboards/files/$FILE"; denied $who GET "/dashboards/files/$FILE/content"; done
for who in viewer plain nobody local B -; do denied $who POST "/dashboards/$D/files" '{"format":"png"}'; done
call maker POST "/dashboards/$D/files" '{"format":"exe"}'; expect 422 "another format"
sql "update dashboard_files set created_at = now() - interval '61 minutes' where id = $FILE" >/dev/null
call maker GET "/dashboards/files/$FILE/content"; expect 404 "gone after an hour"

echo "schedules"
SCH="/dashboards/$D/schedules"
plan() { printf '{"frequency":"daily","hour":8,"period":"%s","recipient_ids":[%s]}' "$1" "$2"; }
call maker POST "$SCH" "$(plan day "${E[maker]},${E[viewer]},${E[plain]},${E[nobody]}")"; expect 201 "its maker sends it to four"; P=$(get d.id)
truthy "d.some_skipped===true&&!('skipped' in d)" "  and it is told that some get nothing, not who"
truthy "d.recipients.length===4&&d.recipients.every(r=>r.name)&&d.is_active&&new Date(d.next_run_at)>new Date()" "by name, from tomorrow's hour on"
BEMP=$(call B GET '/employees?limit=1'; get '(d.items||d)[0].id')
call maker POST "$SCH" "$(plan all "$BEMP")"; refused 422 dashboards.recipient_unknown "somebody of B's"
call maker POST "$SCH" "$(plan all 999999999)"; refused 422 dashboards.recipient_unknown "  the same as for nobody"
for bad in '{"frequency":"weekly","hour":8,"recipient_ids":[1]}' '{"frequency":"daily","hour":24,"recipient_ids":[1]}' '{"frequency":"daily","hour":8,"recipient_ids":[]}'; do call maker POST "$SCH" "$bad"; expect 422 "$bad"; done
for who in viewer plain nobody local B -; do denied $who GET "$SCH"; denied $who POST "$SCH" "$(plan all "${E[viewer]}")"; denied $who PUT "$SCH/$P" "$(plan all "${E[viewer]}")"; denied $who DELETE "$SCH/$P"; done

echo "snapshots"
sql "update submission_values set submitted_at = submitted_at - interval '1 day' where form_id = $F" >/dev/null
sql "update submissions set submitted_at = submitted_at - interval '1 day', started_at = started_at - interval '1 day' where form_id = $F" >/dev/null
due() { sql "update dashboard_schedules set next_run_at = now() - interval '3 days' where id = $P" >/dev/null; job dashboards.snapshots; }
snap() { sql "select id from dashboard_snapshots where schedule_id = $P and recipient_id = ${E[$1]} order by id desc limit 1"; }
R="$(due)"; same "${R#RAN }" "{'started': 1, 'sent': 1, 'skipped': 3, 'failed': 0}" "being sent a private dashboard opens it for nobody"
call maker GET "/dashboards/$D/sharing"; call maker PUT "/dashboards/$D/sharing" "{\"visibility\":\"private\",\"shares\":[{\"kind\":\"employee\",\"id\":${E[viewer]}},{\"kind\":\"employee\",\"id\":${E[plain]}},{\"kind\":\"employee\",\"id\":${E[nobody]}}]}" -H "If-Match: $(get d.etag)"; expect 200 "its maker shares it with them"
R="$(due)"; same "${R#RAN }" "{'started': 1, 'sent': 3, 'skipped': 1, 'failed': 0}" "three are taken, and none for who has no dashboards"
R="$(job dashboards.snapshots)"; same "${R#RAN }" "{'started': 0, 'sent': 0, 'skipped': 0, 'failed': 0}" "once"
V=$(snap viewer); K=$(snap maker); PL=$(snap plain); N=$(snap nobody)
call nobody GET /notifications; truthy "!JSON.stringify(d).includes('Board $S')" "they aren't told of it either"
call viewer GET /notifications; truthy "d.items.filter(n=>n.link==='/visualisation/snapshots/$V').length===1" "the viewer is, with a link to their own"
TOLD="$(sql "select coalesce(string_agg(params::text || coalesce(link,''), ' '), '') from notification_deliveries where organisation_id = $A_ORG and template = 'dashboard.snapshot'")"
case "$TOLD" in *66.7*|*Red*|*TITLE-*) bad "the emails hold numbers :: $TOLD";; *) pass "no email holds a number or a chart's title";; esac
opens() { call "$1" GET "/dashboards/snapshots/$2"; }
opens maker "$K"; truthy "d.results.w1.rows.reduce((n,r)=>n+r.n,0)===3&&d.results.w2.rows[0].v===66.7&&d.period_from===d.period_to" "the maker's has every response of the day before"
opens viewer "$V"; truthy "d.results.w1.rows.reduce((n,r)=>n+r.n,0)===2&&d.results.w2.rows[0].v===50&&d.results.w1.scope==='units'" "the viewer's only their units'"
opens plain "$PL"; truthy "d.definition.widgets.every(w=>w.locked)&&Object.keys(d.results).length===0&&!JSON.stringify(d).includes('TITLE-')" "and who sees no response has locked places"
for who in A viewer plain local nobody B -; do denied $who GET "/dashboards/snapshots/$K"; done
for who in A maker B; do opens $who "$V"; refused 404 dashboards.snapshot_not_found "the viewer's, opened by $who"; done
opens nobody "$N"; expect 403 "one that wasn't taken"
answer viewer 1 Blue; opens viewer "$V"; truthy "d.results.w1.rows.reduce((n,r)=>n+r.n,0)===2" "it stays as it was when more is answered"

echo "a snapshot after something was taken away"
call A PATCH "/employees/${E[viewer]}" "{\"unit_id\":${ID[south]}}"; expect 200 "the viewer moves to another unit"; again viewer
opens viewer "$V"; truthy "d.definition.widgets.every(w=>w.locked)&&Object.keys(d.results).length===0&&!JSON.stringify(d).includes('TITLE-')" "the numbers of the old one are closed"
call A PATCH "/employees/${E[viewer]}" "{\"unit_id\":${ID[north]}}"; expect 200 "and back"; again viewer
opens viewer "$V"; truthy "d.results.w2.rows[0].v===50" "open again"
sql "update forms set settings = settings || '{\"anonymous\": true}' where id = $F" >/dev/null
opens maker "$K"; truthy "d.definition.widgets.every(w=>w.locked)" "closed once the form is anonymous"
sql "update forms set settings = settings || '{\"anonymous\": false}' where id = $F" >/dev/null
call A PATCH "/employees/${E[viewer]}" "{\"role_id\":$R_NONE}"; expect 200 "the viewer loses the role"; again viewer
opens viewer "$V"; expect 403 "and the snapshot"
R="$(due)"; same "${R#RAN }" "{'started': 1, 'sent': 2, 'skipped': 2, 'failed': 0}" "the next one isn't taken for them"
call A PATCH "/employees/${E[maker]}" '{"is_active":false}'; expect 200 "the maker leaves"
R="$(due)"; same "${R#RAN }" "{'started': 0, 'sent': 0, 'skipped': 0, 'failed': 0}" "nothing is sent in their name"
call A GET "$SCH"; truthy 'd.items[0].is_active===false&&d.items[0].next_run_at===null' "the schedule says that it stopped"
call A PUT "$SCH/$P" "$(plan all "${E[plain]}")"; expect 200 "an admin takes it over"; truthy "d.some_skipped===false" "  for somebody who gets it"
R="$(due)"; same "${R#RAN }" "{'started': 1, 'sent': 1, 'skipped': 0, 'failed': 0}" "and it goes on"
PL=$(snap plain); sql "update dashboard_snapshots set taken_at = now() - interval '31 days', created_at = now() - interval '31 days' where id = $PL" >/dev/null
opens plain "$PL"; expect 404 "one of a month ago is over"
job dashboards.purge >/dev/null; same "$(sql "select count(*) from dashboard_snapshots where id = $PL")" 0 "and is deleted"
call A GET "/audit/events?limit=100"; truthy "['dashboard.link_created','dashboard.link_revoked','dashboard.exported','dashboard.schedule_created','dashboard.schedule_stopped','form.charts_chosen'].every(a=>JSON.stringify(d).includes(a))" "the audit log has each of them"
truthy "!JSON.stringify(d).includes('$T')" "and no link"
call A DELETE "/dashboards/$D"; expect 204 "deleted"
same "$(sql "select (select count(*) from dashboard_links where dashboard_id=$D)+(select count(*) from dashboard_files where dashboard_id=$D)+(select count(*) from dashboard_schedules where dashboard_id=$D)+(select count(*) from dashboard_snapshots where dashboard_id=$D)")" 0 "with all that hung on it"

FAILED=$(cat "$TMP"/tally.* 2>/dev/null | grep -c FAIL); OK=$(cat "$TMP"/tally.* | grep -c ok)
echo "$OK ok, $FAILED failed"; [ "$FAILED" = 0 ]
