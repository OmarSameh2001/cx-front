#!/usr/bin/env bash
# Dashboard completion (E4.7) with plain curl, against an API signed in as cx_app
# and cx_system: calculated measures, the new kinds of charts, where units are,
# what is behind a mark of a chart, sharing, the answers kept in Redis and a
# workflow's ready-made dashboard. Needs the 5a6b7c8d9e0f migration and Redis.
#
# Two throwaway organisations (tag dccurl). In A two branches, one with a team
# under it, and people who each may do something else. Attacks: organisation B on
# everything of A; roles without the permission; another unit's responses behind
# a chart; an anonymous sender; a dashboard that is private, and one shared with
# somebody who may not see its data; ids tried to learn who there is; and an
# answer kept for one person asked for by another.
#
# Starts its own cx-api on $PORT (default 8044). That an answer was
# kept is seen by changing a row behind its back.
#   Usage: bash e2e/dashboards-e47-curl.sh    one line per check; exits 1 on any finding
set -u
PORT="${PORT:-8044}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
CRON="${JOBS_CRON_SECRET:-$(grep -E '^JOBS_CRON_SECRET=' "$API_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r"')}"
TMP="$(mktemp -d)"; PASSWORD='Password123!'; TAG=dccurl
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
(cd "$API_DIR" && JOBS_RUNNER=inline DASHBOARD_CACHE_SECONDS=600 exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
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
etag() { call "$1" GET "/dashboards/$2/sharing"; ETAG=$(get d.etag 2>/dev/null); }
share() { # share JAR ID VISIBILITY SHARES
  local jar="$1" id="$2"; etag A "$id"; call "$jar" PUT "/dashboards/$id/sharing" "{\"visibility\":\"$3\",\"shares\":[$4]}" -H "If-Match: $ETAG"; }

echo "setup"
call A GET /roles/permissions; PERMS="$BODY"
role() { local name="$1" ids; shift; ids="$(printf '%s' "$PERMS" | js "d.filter(p=>'$*'.split(' ').includes(p.resource+':'+p.action)).map(p=>p.id).join(',')")"
  call A POST /roles "{\"name\":\"$name $S\",\"permission_ids\":[$ids]}"; need 201 "role $name"; ROLE_ID=$(get d.id); }
person() { call A POST /employees "{\"first_name\":\"P$1\",\"last_name\":\"L$S\",\"username\":\"dc_$1_$S\",\"email\":\"dc-$1-$S@example.com\",\"password\":\"secret123\",\"unit_id\":$2,\"role_id\":$3}"
  need 201 "$1"; E[$1]=$(get d.id); login "$1" "dc-$1-$S@example.com" secret123; need 200 "$1 signs in"; }
unit() { call A POST /units "{\"name\":\"$1 $S\",\"organisation_id\":$A_ORG,\"type\":\"$2\",\"parent_unit_id\":$3${4:-}}"; need 201 "unit $1"; ID[$1]=$(get d.id); }
unit north branch "$A_UNIT" ',"latitude":30.04,"longitude":31.24'; unit south branch "$A_UNIT"; unit team department "${ID[north]}"
call A PATCH "/units/${ID[south]}?organisation_id=$A_ORG" '{"latitude":24.7}'; expect 422 "half a place"
call A PATCH "/units/${ID[south]}?organisation_id=$A_ORG" '{"latitude":124.7,"longitude":46.7}'; expect 422 "a place that isn't on earth"
call A PATCH "/units/${ID[south]}?organisation_id=$A_ORG" '{"latitude":24.7,"longitude":46.7}'; truthy 'd.latitude===24.7&&d.longitude===46.7' "a unit's place is set"
call B PATCH "/units/${ID[south]}?organisation_id=$B_ORG" '{"latitude":1,"longitude":1}'; expect 404 "not by B"
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A signs in again"
role maker dashboards:read dashboards:update dashboards:delete submissions:read; R_MAKER=$ROLE_ID
role viewer dashboards:read dashboards:update submissions:read; R_VIEWER=$ROLE_ID
role plain dashboards:read dashboards:update dashboards:delete; R_PLAIN=$ROLE_ID
role flows dashboards:read workflows:read; R_FLOWS=$ROLE_ID
role none tasks:read; R_NONE=$ROLE_ID
person maker "$A_UNIT" "$R_MAKER"; person viewer "${ID[north]}" "$R_VIEWER"; person plain "${ID[team]}" "$R_PLAIN"
person flows "${ID[north]}" "$R_FLOWS"; person nobody "${ID[south]}" "$R_NONE"
FIELDS='[{"key":"rec","question":"Recommend","type":"nps","order":0},{"key":"c","question":"Colour","type":"single_choice","options":["Red","Blue"],"order":1},{"key":"t","question":"Say","type":"text","order":2}]'
form() { call A POST /forms "{\"name\":\"$1 $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"settings\":{\"anonymous\":$2},\"fields\":$FIELDS}"; need 201 "form $1"; FORM=$(get d.id)
  Q=($(get "['rec','c','t'].map(k=>d.fields.find(f=>f.key===k).id).join(' ')")); }
answer() { # answer JAR FORM POINT COLOUR
  call "$1" POST /submissions/start "{\"form_id\":$2}"; need 201 "start $1"; SUB=$(get d.id)
  call "$1" POST "/submissions/$SUB/submit" "{\"answers\":{\"${Q[0]}\":$3,\"${Q[1]}\":\"$4\",\"${Q[2]}\":\"typed-$S\"}}"; need 200 "submit $1"; }
form Visits false; F=$FORM
answer viewer "$F" 10 Red; S1=$SUB; answer plain "$F" 9 Blue; S2=$SUB; answer nobody "$F" 3 Red; S3=$SUB; VISITS=("${Q[@]}")
SRC="{\"type\":\"form\",\"form_id\":$F}"
REC='[{"field":"answers.rec"}]'; COL='[{"field":"answers.c"}]'; UNIT='[{"field":"unit"}]'

echo "calculated measures"
HAPPY="{\"source\":$SRC,\"inputs\":[{\"name\":\"good\",\"agg\":\"count\",\"filters\":{\">=\":[{\"var\":\"answers.rec\"},9]}},{\"name\":\"bad\",\"agg\":\"count\",\"filters\":{\"<=\":[{\"var\":\"answers.rec\"},6]}},{\"name\":\"all\",\"agg\":\"count\",\"field\":\"answers.rec\"}],\"formula\":{\"round\":[{\"*\":[100,{\"/\":[{\"-\":[{\"var\":\"good\"},{\"var\":\"bad\"}]},{\"var\":\"all\"}]}]},1]}}"
call maker POST /dashboards/measures "{\"name\":\"Net $S\",\"definition\":$HAPPY}"; expect 201 "made by who may make charts"; M=$(get d.id); MTAG=$(get d.etag)
NET_M="[{\"name\":\"net\",\"agg\":\"calculated\",\"measure_id\":$M}]"
ask maker "$(q "$SRC" "$NET_M")"; rows_are '[{"net":33.3}]' "its number"; truthy "d.columns[0].label==='Net $S'" "and its name"
ask viewer "$(q "$SRC" "$NET_M")"; rows_are '[{"net":100}]' "of the viewer's own units only"
ask maker "$(q "$SRC" "$NET_M" "$COL" '"sort":[{"by":"net","direction":"desc"}],"limit":1')"; rows_are '[{"answers.c":"Blue","net":100}]' "sorted by it before it is cut"; truthy 'd.truncated===true' "which it says"
call viewer GET "/dashboards/sources/forms/$F"; truthy "d.measures.length===1&&d.measures[0].can_edit===false" "found with the source's fields, by who may not change it"
call viewer PATCH "/dashboards/measures/$M" '{"name":"x"}' -H "If-Match: $MTAG"; refused 403 dashboards.measure_denied "nor do they"
call viewer DELETE "/dashboards/measures/$M"; refused 403 dashboards.measure_denied "nor delete it"
for who in plain nobody; do ask $who "$(q "$SRC" "$NET_M")"; [ "$CODE" = 403 ] || [ "$CODE" = 404 ] && pass "$CODE $who gets nothing of it" || bad "$CODE $who :: $BODY"; done
call plain POST /dashboards/measures "{\"name\":\"x\",\"definition\":$HAPPY}"; refused 422 dashboards.measure_source "nor is one made on responses they can't see"
call B POST /dashboards/measures "{\"name\":\"x\",\"definition\":$HAPPY}"; refused 422 dashboards.measure_source "nor by B"
call B PATCH "/dashboards/measures/$M" '{"name":"x"}' -H "If-Match: $MTAG"; refused 404 dashboards.measure_not_found "B can't change it"
call B DELETE "/dashboards/measures/$M?confirm=true"; refused 404 dashboards.measure_not_found "nor delete it"
call B POST /forms "{\"name\":\"B $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"fields\":$FIELDS}"; need 201 "B's form"; BF=$(get d.id)
ask B "$(q "{\"type\":\"form\",\"form_id\":$BF}" "$NET_M")"; refused 422 dashboards.measure_unavailable "nor use it on its own form"
TYPED="{\"source\":$SRC,\"inputs\":[{\"name\":\"a\",\"agg\":\"count\",\"filters\":{\"==\":[{\"var\":\"answers.t\"},\"typed-$S\"]}}],\"formula\":{\"var\":\"a\"}}"
call A POST /dashboards/measures "{\"name\":\"x\",\"definition\":$TYPED}"; refused 422 dashboards.unknown_field "a written answer can't be guessed through one"
for f in '"x"' '[1,2]' '{">":[{"var":"a"},1]}' '{"var":"nothing"}' '{"lower":["x"]}' '{"var":""}'; do call A POST /dashboards/measures "{\"name\":\"x\",\"definition\":{\"source\":$SRC,\"inputs\":[{\"name\":\"a\",\"agg\":\"count\"}],\"formula\":$f}}"; expect 422 "the formula $f"; done

echo "new kinds of charts"
keep() { call maker POST /dashboards/queries "{\"name\":\"K $1\",\"definition\":$(chart "$1" t "$2")}"; }
keep nps "$(q "$SRC" "$CNT" "$REC")"; expect 201 "an NPS gauge"
keep stacked_bar "$(q "$SRC" "$CNT" '[{"field":"unit"},{"field":"answers.c"}]')"; expect 201 "stacked bars"
keep heatmap "$(q "$SRC" "$NET_M" '[{"field":"unit"},{"field":"answers.c"}]')"; expect 201 "a heatmap of a calculated measure"
keep funnel "$(q "$SRC" "$CNT" "$COL")"; expect 201 "a funnel"
keep scatter "$(q "$SRC" '[{"name":"a","agg":"count"},{"name":"b","agg":"avg","field":"answers.rec"}]' "$UNIT")"; expect 201 "a scatter"
keep map "$(q "$SRC" "$CNT" '[{"field":"branch"}]')"; expect 201 "a map"
keep map "$(q "$SRC" "$CNT" "$COL")"; refused 422 dashboards.chart_shape "a map of colours"
keep nps "$(q "$SRC" "$CNT" "$COL")"; refused 422 dashboards.chart_shape "an NPS of colours"
ask maker "$(q "$SRC" "$CNT" '[{"field":"branch"}]')" '"places":true'
truthy "d.places['${ID[north]}'].latitude===30.04&&d.places['${ID[south]}'].longitude===46.7" "where the branches are"
ask viewer "$(q "$SRC" "$CNT" '[{"field":"branch"}]')" '"places":true'; truthy "!d.places['${ID[south]}']" "not one the viewer has no responses of"

echo "what is behind a chart"
ids() { get 'd.items.map(i=>i.id).sort((a,b)=>a-b).join()'; }
behind maker "$(q "$SRC")"; same "$(ids)" "$S1,$S2,$S3" "every response, for who sees every unit"
behind viewer "$(q "$SRC")"; same "$(ids)" "$S1,$S2" "a viewer's own units only, their team's too"
for i in $S1 $S2; do call viewer GET "/submissions/$i"; expect 200 "  and each opens"; done
call viewer GET "/submissions/$S3"; expect 404 "  the other wouldn't"
behind viewer "$(q "$SRC" "$CNT" "$UNIT")" "\"at\":[{\"field\":\"unit\",\"value\":${ID[south]}}]"; same "$(ids)" "" "nothing at another unit"
behind maker "$(q "$SRC" "$CNT" "$COL")" '"at":[{"field":"answers.c","value":"Red"}]'; same "$(ids)" "$S1,$S3" "one bar's"
behind maker "$(q "$SRC" "$CNT" "$COL")" '"at":[{"field":"answers.c","value":"Red"}],"filters":[{"dimension":"unit","values":['"${ID[north]}"']}]'; same "$(ids)" "$S1" "with the dashboard's filters"
behind maker "$(q "$SRC" "[{\"name\":\"m\",\"agg\":\"max\",\"field\":\"answers.rec\"}]" "$COL")" '"at":[{"field":"answers.c","value":"Blue"}]'; same "$(ids)" "$S2" "of a highest"
behind maker "$(q "$SRC")" '"limit":1,"offset":1'; truthy 'd.items.length===1&&d.total===3' "a page of them"
behind maker "$(q "$SRC" "$CNT" '[{"field":"submitted_at","bucket":"month"}]')" "\"at\":[{\"field\":\"submitted_at\",\"value\":\"$(date -u +%Y-%m)-01\"}]"; same "$(ids)" "$S1,$S2,$S3" "one month's"
for who in plain nobody B flows; do behind $who "$(q "$SRC")"; [ "$CODE" = 403 ] || [ "$CODE" = 404 ] && pass "$CODE $who is told nothing" || bad "$CODE $who :: $BODY"; done
call - POST /dashboards/records "{\"query\":$(q "$SRC")}"; expect 401 "nor is somebody who isn't signed in"
behind maker "$(q "$SRC" "$CNT" "$UNIT")" '"at":[{"field":"unit","value":"1) OR (1=1"}]'; refused 422 dashboards.filter_unsupported "an injected value"
behind maker "$(q "$SRC" "$CNT" "$UNIT")" '"at":[{"field":"answers.t","value":"x"}]'; refused 422 dashboards.unknown_field "a mark the chart doesn't have"
behind A "$(q '{"type":"table","table_id":1}')"; refused 422 dashboards.no_records "a data table has nothing to open"

echo "an anonymous form"
form Hush true; H=$FORM; answer nobody "$H" 2 Red; HS=$SUB
HSRC="{\"type\":\"form\",\"form_id\":$H}"
behind maker "$(q "$HSRC")"; truthy "d.items.length===1&&d.items[0].anonymous&&d.items[0].sender===null&&!JSON.stringify(d).includes('Pnobody')" "its sender isn't named"
behind maker "$(q "$HSRC" "$CNT" "$UNIT")" "\"at\":[{\"field\":\"unit\",\"value\":${ID[south]}}]"; same "$(ids)" "" "nor found by their unit"
behind maker "$(q "$HSRC" "$CNT" "$UNIT")" '"at":[{"field":"unit","value":null}]'; same "$(ids)" "$HS" "which counts as none"

echo "sharing"
call maker POST /dashboards "$(dash "Board $S" "$(chart bar "TITLE-$S" "$(q "$SRC" "$CNT" "$COL")")")"; expect 201 "a new dashboard"; D=$(get d.id); DTAG=$(get d.etag)
truthy 'd.visibility==="private"&&d.can_share' "is private"
for who in viewer plain flows B; do call $who GET "/dashboards/$D"; refused 404 dashboards.not_found "$who can't open it"; call $who GET /dashboards; truthy "!JSON.stringify(d).includes('Board $S')" "  nor find it"; done
call viewer GET "/dashboards/$D/broken"; expect 404 "nor ask what is broken on it"
call A GET "/dashboards/$D"; expect 200 "an admin can"
call viewer GET "/dashboards/$D/sharing"; expect 404 "who can't open it isn't told whom it is shared with"
call maker GET "/dashboards/$D/sharing"; truthy 'd.visibility==="private"&&d.shares.length===0&&d.kinds.length===0' "its maker is, and may add nobody they can't read"
share maker "$D" private "{\"kind\":\"employee\",\"id\":${E[viewer]}}"; refused 422 dashboards.share_unknown "a person by their id, without employees:read"
share maker "$D" private '{"kind":"employee","id":999999999}'; refused 422 dashboards.share_unknown "  the same as for one that isn't there"
share A "$D" private "{\"kind\":\"unit\",\"id\":$B_UNIT}"; refused 422 dashboards.share_unknown "B's unit"
BROLE=$(call B GET /roles; get '(d.items||d)[0].id'); share A "$D" private "{\"kind\":\"role\",\"id\":$BROLE}"; refused 422 dashboards.share_unknown "B's role"
share B "$D" data ''; expect 404 "B can't share it"
share viewer "$D" data ''; expect 404 "nor somebody who can't open it"
share A "$D" private "{\"kind\":\"unit\",\"id\":${ID[north]}}"; expect 200 "shared with a unit"
call viewer GET "/dashboards/$D"; truthy "d.definition.widgets[0].chart.title==='TITLE-$S'&&!d.can_edit&&!d.can_share&&!d.can_delete" "somebody in it opens it, to look"
call viewer GET /dashboards; truthy "d.items.some(x=>x.id===$D&&x.shared_with_me&&!x.can_edit)" "and finds it"
call plain GET "/dashboards/$D"; truthy "d.definition.widgets[0].locked===true&&d.definition.widgets[0].chart===undefined" "a team under it too, whose charts are locked"
truthy "!JSON.stringify(d).includes('TITLE-')&&!JSON.stringify(d).includes('LABEL-')" "with no title and no label"
call nobody GET "/dashboards/$D"; expect 403 "the permission is needed all the same"
call flows GET "/dashboards/$D"; truthy "d.definition.widgets[0].locked===true" "and for who sees workflows only"
VTAG="$(call viewer GET "/dashboards/$D"; get d.etag)"
call viewer PATCH "/dashboards/$D" '{"name":"Mine"}' -H "If-Match: $VTAG"; expect 403 "looking isn't editing"
share viewer "$D" data ''; refused 403 dashboards.share_denied "nor sharing it on"
share A "$D" private "{\"kind\":\"role\",\"id\":$R_VIEWER,\"can_edit\":true},{\"kind\":\"employee\",\"id\":${E[plain]},\"can_edit\":true}"; expect 200 "shared with a role and a person, to edit"
truthy "d.shares.every(s=>s.name)" "an admin sees their names"
call maker GET "/dashboards/$D/sharing"; truthy "d.shares.length===2&&d.shares.every(s=>s.name===null)" "its maker that there are two, and no name they may not read"
call viewer PATCH "/dashboards/$D" '{"description":"Edited"}' -H "If-Match: $VTAG"; expect 200 "the role edits it"
PTAG="$(call plain GET "/dashboards/$D"; get d.etag)"; call plain PATCH "/dashboards/$D" '{"name":"x"}' -H "If-Match: $PTAG"; refused 403 dashboards.hidden_widgets "not who can't see what is on it"
call viewer DELETE "/dashboards/$D"; expect 403 "nor is it theirs to delete"
call plain DELETE "/dashboards/$D"; expect 403 "nor a person's with dashboards:delete"
call flows GET "/dashboards/$D"; expect 404 "who it is no longer shared with can't open it"
call A PUT "/dashboards/$D/sharing" '{"visibility":"data","shares":[]}' -H 'If-Match: old'; refused 409 dashboards.changed "a change over a newer one"
share maker "$D" data ''; expect 200 "its maker opens it to who sees its data"
call viewer GET "/dashboards/$D"; expect 200 "which the viewer does"; for who in plain flows B; do call $who GET "/dashboards/$D"; expect 404 "and $who doesn't"; done
call A GET "/audit/events?limit=100"; truthy "d.items.some(e=>e.action==='dashboard.shared')&&!JSON.stringify(d).includes('TITLE-')" "the audit log says that it was shared"

echo "answers that are kept"
KQ="$(q "$SRC" "$CNT" "$COL")"; ALL='[{"answers.c":"Blue","n":1},{"answers.c":"Red","n":2}]'; HERS='[{"answers.c":"Blue","n":1},{"answers.c":"Red","n":1}]'
ask maker "$KQ"; rows_are "$ALL" "asked once"; ask viewer "$KQ"; rows_are "$HERS" "the viewer's own, not the one just kept"
colour() { api_py - "$1" "$2" <<'PYEOF'
import sys
from sqlalchemy import text
from db import system_session
with system_session() as db:
    db.execute(text("UPDATE submission_values SET value_text=:c WHERE submission_id=:s AND question_key='c'"), {"c": sys.argv[2], "s": int(sys.argv[1])}); db.commit()
PYEOF
}
colour "$S3" Blue
ask maker "$KQ"; rows_are "$ALL" "kept: a change that no event tells isn't seen yet"
ask A "$KQ"; rows_are '[{"answers.c":"Blue","n":2},{"answers.c":"Red","n":1}]' "the admin, whose units have no limit, isn't given theirs"
ask viewer "$KQ"; rows_are "$HERS" "the viewer still has their own"
ask B "$KQ"; expect 404 "B is refused, whatever is kept"; ask plain "$KQ"; [ "$CODE" = 403 ] || [ "$CODE" = 404 ] && pass "$CODE so is who may not see responses" || bad "$CODE plain :: $BODY"
relay() { api_py - "$A_ORG" <<'PYEOF'
import sys
from common.services.redis_client import get_redis, key
get_redis().delete(key("jobs", "due", "events.relay"))
PYEOF
  curl -s --max-time 100 -X POST -H "Authorization: Bearer $CRON" "$API/internal/jobs/tick" > "$TMP/tick.json"; }
Q=("${VISITS[@]}"); answer flows "$F" 7 Red; S4=$SUB
SEEN=""; for _ in $(seq 1 8); do relay; ask maker "$KQ"; SEEN="$(get 'JSON.stringify(d.rows)')"; [ "$SEEN" = '[{"answers.c":"Blue","n":2},{"answers.c":"Red","n":2}]' ] && break; sleep 2; done
same "$SEEN" '[{"answers.c":"Blue","n":2},{"answers.c":"Red","n":2}]' "a response's event clears it"
api_py - "$A_ORG" "$S" <<'PYEOF' && pass "nothing written or named is kept in Redis" || bad "a name or a written answer is kept in Redis"
import sys
from common.services.redis_client import get_redis, key
r = get_redis(); found = [r.get(k) or b"" for k in r.scan_iter(key("dashboards", "rows", sys.argv[1], "*"))]
sys.exit(0 if found and not any(sys.argv[2].encode() in v for v in found) else 1)
PYEOF

echo "a workflow"
call A POST /workflows "{\"name\":\"Leave $S\"}"; need 201 workflow; WF=$(get d.id)
RUNS="$(api_py - "$A_ORG" "$WF" "${ID[north]}" "${ID[south]}" "$HS" "${E[plain]}" <<'PYEOF'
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
    print(a, b, c, d)
PYEOF
)"; read -r RA RB RC RD <<< "$(echo "$RUNS" | tail -1 | tr -d '\r')"; [[ "$RD" =~ ^[0-9]+$ ]] || stop "no runs :: $RUNS"
WS="{\"type\":\"workflow\",\"workflow_id\":$WF}"; WT="{\"type\":\"workflow_tasks\",\"workflow_id\":$WF}"
behind A "$(q "$WT" "$CNT" '[{"field":"deadline"}]')" '"at":[{"field":"deadline","value":"missed"}]'; truthy "d.kind==='workflow_instance'&&d.items.map(i=>i.id).join()==='$RB'" "the run behind a missed deadline"
behind A "$(q "$WT")"; same "$(ids)" "$RA,$RB,$RC" "none of an anonymous response behind a chart of steps"
behind flows "$(q "$WS")"; same "$(ids)" "$RA" "their own unit's runs only, without the anonymous one"
behind flows "$(q "$WT" "$CNT" '[{"field":"assignee"}]')" "\"at\":[{\"field\":\"assignee\",\"value\":${E[plain]}}]"; refused 422 dashboards.unknown_field "nobody is looked for without employees:read"
for who in maker B; do behind $who "$(q "$WS")"; refused 404 workflows.not_found "$who can't ask"; done
call flows GET "/dashboards/ready-made/workflows/$WF"; expect 200 "its ready-made dashboard"; READY="$BODY"
truthy "!JSON.stringify(d).includes('assignee')" "with nobody's name, without employees:read"
for who in maker B; do call $who GET "/dashboards/ready-made/workflows/$WF"; refused 404 workflows.not_found "not for $who"; done
call A GET "/dashboards/ready-made/workflows/$WF"; READY="$BODY"; N=$(get d.definition.widgets.length)
for i in $(seq 0 $((N-1))); do W="$(printf '%s' "$READY" | js "JSON.stringify(d.definition.widgets[$i].chart.query)")"; T="$(printf '%s' "$READY" | js "d.definition.widgets[$i].chart.title")"
  ask A "$W"; [ "$CODE" = 200 ] && pass "  $T: $(get 'JSON.stringify(d.rows)' | head -c 110)" || bad "  $T: $CODE $BODY"; done
number() { ask A "$(printf '%s' "$READY" | js "JSON.stringify(d.definition.widgets.find(w=>w.chart.title==='$1').chart.query)")"; rows_are "[{\"value\":$2}]" "$1"; }
number "Open tasks" 1; number "Deadlines missed" 1; number "Average approval time (hours)" 8
call A POST /dashboards "$(printf '%s' "$READY" | js 'JSON.stringify({name:"Saved",definition:d.definition})')"; expect 201 "and can be saved"

echo "what goes with what"
keep kpi "$(q "$SRC" "$NET_M")"; need 201 "a saved query that uses the measure"
call maker DELETE "/dashboards/measures/$M"; refused 409 dashboards.measure_in_use "a measure that is used isn't deleted unasked"
call maker DELETE "/dashboards/measures/$M?confirm=true"; expect 204 "asked, it is"
ask maker "$(q "$SRC" "$NET_M")"; refused 422 dashboards.measure_unavailable "and its charts say so"
call maker DELETE "/dashboards/$D"; expect 204 "its maker deletes a dashboard"

OK=$(cat "$TMP"/tally.* | grep -c ok); FAILS=$(cat "$TMP"/tally.* | grep -c FAIL)
echo "$OK ok, $FAILS failed"; [ "$FAILS" = 0 ]
