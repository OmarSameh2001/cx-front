#!/usr/bin/env bash
# Row-level security (E3.2, T3.2.4) with plain curl, against the real database
# and an API signed in as the two restricted roles, cx_app and cx_system.
#
# The API's own filters already hide other organisations, so requests alone
# can't show that the database does too. Hence three parts:
#   a) the admins of two organisations use every kind of route on their own
#      data and it works: cx_app has the rights the code needs, and no route
#      lost its organisation on the way (that would show as an empty list);
#   b) each other's data, wrong or missing public tokens and no login get
#      nothing. isolation-curl.sh runs against this API for the first of these;
#   c) the database is asked directly, as cx_app and past the API: working for
#      B, A's rows can't be read, changed, deleted or written in any table, and
#      with no organisation set every table is empty. All of it rolled back.
#
# A request takes about a second, so both organisations, isolation-curl.sh and
# the longer lists run at the same time: at most four requests at once.
#
# Needs both roles' URLs: from cx-api/db-roles/.env (scripts.py db:roles) if
# it's there, or else from cx-api/.env. SECRETS_KEY must be in cx-api/.env.
# Starts its own cx-api on $PORT (default 8025) and a stand-in Vercel, and
# stops both at the end.
# Writes: the two organisations of the isolation fixture (tag rlscurl) and
# everything in them, removed at the end (KEEP=1 keeps them). isolation-curl.sh
# does the same with its own two (tag isocurl), so any kept from before are
# replaced: don't run it at the same time.
# Not called: the AI routes and linking an outside account (they need an
# outside provider), and the jobs tick (it works for every organisation).
#   Usage: bash e2e/rls-curl.sh          one line per check; exits 1 on any finding
set -u
export WORKFLOW_CHECKS_PER_MINUTE=1000 WORKFLOW_SIMULATIONS_PER_MINUTE=1000 IMPORTS_PER_MINUTE=1000  # one admin does it all
PORT="${PORT:-8025}"
VPORT="${MOCK_VERCEL_PORT:-9414}"
API="http://localhost:$PORT"
VERCEL="http://localhost:$VPORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=rlscurl
NET="10.218.$((RANDOM % 250 + 1))"
IP="$NET.1"      # A and B get their own (sides), so the API's log tells them apart
API_PID=""; VERCEL_PID=""
SIDES=""; ISO_PID=""   # what runs beside this shell
declare -A ID   # what each organisation made: ID[a.form], ID[b.form]...

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() { # login JAR EMAIL [PASSWORD]
  [ -e "$TMP/stop" ] && exit 2
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -H "X-Forwarded-For: $IP" -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"${3:-$PASSWORD}\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# call JAR METHOD PATH [JSON] [extra curl args...]; JAR "-" is nobody signed in
call() {
  [ -e "$TMP/stop" ] && exit 2   # the other organisation's setup failed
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
upload() { # upload JAR KIND FILE [PASSWORD]: import a spreadsheet and save it
  # Git Bash would rewrite a /tmp path inside "file=@...;type=...": give curl a Windows one
  local file="$3"; command -v cygpath >/dev/null && file="$(cygpath -m "$file")"
  local args=(-s -X POST -w $'\n%{http_code}' -b "$TMP/$1" -H "X-Forwarded-For: $IP" "$API/$2/import"
    -F "file=@$file;type=application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" --form-string commit=true)
  [ $# -ge 4 ] && args+=(--form-string "password=$4")
  local out; out="$(curl "${args[@]}")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
sheet() { # sheet FILE HEADER ROW... (cells split on |)
  local out="$1"; shift
  command -v cygpath >/dev/null && out="$(cygpath -w "$out")"
  "$PY" -I -c '
import sys
from openpyxl import Workbook
wb = Workbook(); ws = wb.active; ws.title = "data"
for line in sys.argv[2:]:
    ws.append([c if c != "" else None for c in line.split("|")])
wb.save(sys.argv[1])' "$out" "$@"
}
put_to_storage() { # put_to_storage UPLOAD_JSON FILE -> http code of the direct upload
  local url ctype
  url="$(echo "$1" | js d.upload.url)"; ctype="$(echo "$1" | js "d.upload.headers['Content-Type']")"
  curl -s -o /dev/null -w "%{http_code}" -X PUT -H "Content-Type: $ctype" --data-binary "@$2" "$url"
}
# counted in a file per process, as most checks run beside this shell
pass() { echo ok >> "$TMP/tally.$BASHPID"; printf '  ok    %s\n' "$1"; }
bad() { echo FAIL >> "$TMP/tally.$BASHPID"; printf '  FAIL  %s\n' "$1"; }
skip() { printf '  skip  %s\n' "$1"; }
stop() { echo "setup failed: $1"; touch "$TMP/stop"; exit 2; }   # and whatever runs beside this stops too
expect() { # expect STATUS WHAT
  if [ "$CODE" = "$1" ]; then pass "$CODE $2"
  else bad "$CODE (wanted $1) $2 :: $(echo "$BODY" | head -c 300)"; fi
}
truthy() {
  if [ "$(echo "$BODY" | js "!!($1)" 2>/dev/null)" = true ]; then pass "$2"
  else bad "$2 :: $(echo "$BODY" | head -c 400)"; fi
}
same() { if [ "$1" = "$2" ]; then pass "$3"; else bad "$3 :: got \"$1\", wanted \"$2\""; fi; } # same ACTUAL WANTED WHAT
need() { [ "$CODE" = "$1" ] || stop "$2 -> $CODE $BODY"; }
made() { # made KEY WHAT [JS]: it was created; remember its id
  expect 201 "$N: $2"
  ID[$J.$1]="$(echo "$BODY" | js "${3:-d.id}" 2>/dev/null)"
  [[ "${ID[$J.$1]}" =~ ^[0-9]+$ ]] || stop "$N's $1 has no id :: $(echo "$BODY" | head -c 300)"
}
# sides FUNC: for A and B at the same time. A failed setup in either stops the run
sides() {
  local a b failed=0
  (IP="$NET.2"; "$1" a A) & a=$!
  (IP="$NET.3"; "$1" b B) & b=$!
  SIDES="$a $b"
  wait "$a" || failed=1; wait "$b" || failed=1
  SIDES=""
  [ "$failed" = 0 ] || exit 2
}
# spread N FUNC ITEM...: FUNC on every item, N at a time. For reads that don't need each other
spread() {
  local lanes="$1" func="$2" lane pid pids=(); shift 2
  for lane in $(seq 0 $((lanes-1))); do
    ( i=0; for item in "$@"; do [ $((i % lanes)) != "$lane" ] || "$func" "$item"; i=$((i+1)); done; true ) & pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid" || stop "a group of reads ended early"; done
}
api_py() { (cd "$API_DIR" && PYTHONUTF8=1 "$PY" "$@"); }
cleanup() {
  local status=$?
  # nothing may still be writing when the organisations go. isolation-curl.sh
  # removes its own when it's stopped
  touch "$TMP/stop"
  [ -n "$ISO_PID" ] && kill "$ISO_PID" 2>/dev/null
  [ -n "$SIDES$ISO_PID" ] && wait $SIDES $ISO_PID 2>/dev/null
  if [ "${KEEP:-}" != 1 ] && ! api_py scripts.py e2e:isolation --remove --tag "$TAG" >/dev/null 2>&1; then
    # their admins' password is in git, so they mustn't stay unnoticed
    echo "  FAIL  the two test organisations are still in the database. In cx-api, run:"
    echo "        python scripts.py e2e:isolation --remove --tag $TAG"
    status=1
  fi
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null
  [ -n "$VERCEL_PID" ] && kill "$VERCEL_PID" 2>/dev/null
  rm -rf "$TMP"
  exit "$status"
}
wait_for() { # wait_for URL SECONDS
  for _ in $(seq 1 "$2"); do curl -s -o /dev/null "$1" && return 0; sleep 1; done
  echo "setup failed: $1 didn't answer"; exit 2
}

echo "which roles"
# never printed: they hold the passwords
if [ -f "$API_DIR/db-roles/.env" ]; then
  for name in DATABASE_URL SYSTEM_DATABASE_URL; do
    export "$name=$(sed -n "s/^$name=//p" "$API_DIR/db-roles/.env" | tr -d '\r')"
  done
fi
WHO="$(api_py -c "
from sqlalchemy import text
from db import engine, system_engine
for each in (engine, system_engine):
    with each.connect() as connection:
        print(connection.execute(text('select current_user')).scalar())" 2>/dev/null | tr -d '\r' | tr '\n' ' ')"
if [ "$WHO" != "cx_app cx_system " ]; then
  echo "setup failed: the API would sign in as '${WHO% }', not as cx_app and cx_system."
  echo "Run scripts.py db:roles in cx-api, or set DATABASE_URL and SYSTEM_DATABASE_URL (ENVIRONMENT.md)."
  exit 2
fi
echo "  the API signs in as cx_app, and as cx_system for work across organisations"
[ "$(api_py -c "import db; from config import SecretsEnv; print(bool(SecretsEnv.SECRETS_KEY))" 2>/dev/null | tr -d '\r')" = True ] \
  || { echo "setup failed: SECRETS_KEY isn't in cx-api/.env"; exit 2; }

echo "start the stand-in Vercel and the API"
# whatever answers there already would be tested in place of this API
for url in "$API/docs" "$VERCEL/health"; do
  curl -s -o /dev/null --max-time 5 "$url" && { echo "setup failed: something already answers at $url"; exit 2; }
done
trap cleanup EXIT
MOCK_VERCEL_PORT=$VPORT node "$HERE/mock-vercel.mjs" > "$TMP/vercel.log" 2>&1 & VERCEL_PID=$!
wait_for "$VERCEL/health" 15
(cd "$API_DIR" && VERCEL_API_URL="$VERCEL" VERCEL_API_TOKEN=e2e-vercel-token VERCEL_PROJECT_ID=prj_e2e \
  CONNECTORS_ALLOW_PRIVATE_URLS=true PUBLIC_FORM_LOADS_PER_MINUTE_PER_IP=1000 PUBLIC_SUBMITS_PER_MINUTE_PER_IP=1000 \
  exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90
# part of b), started now as it's slow. It has two organisations of its own
API="$API" bash "$HERE/isolation-curl.sh" > "$TMP/isolation.log" 2>&1 & ISO_PID=$!

echo "sign in"
FIX="$(api_py scripts.py e2e:isolation --tag "$TAG" | tail -1)"
S=$(date +%s)
WORD_a="Zanzibar$S"; WORD_b="Quokka$S"   # a word only that organisation's data holds
for side in a:A b:B; do
  J="${side%:*}"
  ID[$J.org]=$(echo "$FIX" | js "d.${side#*:}.org_id"); ID[$J.unit]=$(echo "$FIX" | js "d.${side#*:}.unit_id")
  ID[$J.me]=$(echo "$FIX" | js "d.${side#*:}.employee_id")
  ID[$J.email]="$(echo "$FIX" | js "d.${side#*:}.email")"
  login "$J" "${ID[$J.email]}"; need 200 "${side#*:}'s admin signs in"
done
echo "  A is organisation ${ID[a.org]}, B is ${ID[b.org]}"
printf '%%PDF-1.4 e2e rls one\n' > "$TMP/one.pdf"; PDF_SIZE=$(wc -c < "$TMP/one.pdf" | tr -d ' ')

# --- a) each organisation on its own data --------------------------------------------------

# make JAR NAME: one of everything, changing it, and deleting a spare
make() {
  J="$1"; N="$2"
  local word="WORD_$1"; local W="${!word}" O="${ID[$1.org]}" U="${ID[$1.unit]}" ME="${ID[$1.me]}"
  local spare perm1 perm2 upl fid ftok edit resume code device email password link emp_jar="e$1"

  call "$J" GET /auth/session; expect 200 "$N: its session"
  call "$J" PUT /auth/me/preferences '{"locale":"en"}'; expect 200 "$N: saves its language"
  call "$J" PUT /auth/sso/settings '{}'; expect 200 "$N: saves the sign-in settings"
  call "$J" PATCH "/organisations/$O" "{\"industry\":\"$W\",\"branding\":{\"primary_color\":\"#0F766E\"}}"; expect 200 "$N: changes its organisation"
  call "$J" PUT /business-calendar "{\"timezone\":\"Africa/Cairo\",\"weekend_days\":[5,6],\"work_start\":\"09:00\",\"work_end\":\"17:00\",\"holidays\":[{\"date\":\"2027-01-07\",\"name\":\"$W\"}]}"; expect 200 "$N: sets its business calendar"

  call "$J" POST /units "{\"name\":\"Child $W\",\"organisation_id\":$O,\"parent_unit_id\":$U}"; made child "adds a unit"
  call "$J" POST /units "{\"name\":\"Branch $W\",\"type\":\"branch\",\"organisation_id\":$O,\"parent_unit_id\":$U}"; made branch "adds a branch"
  call "$J" POST /units "{\"name\":\"Spare $W\",\"organisation_id\":$O}"; made spare "adds a spare unit"
  call "$J" DELETE "/units/${ID[$J.spare]}"; expect 204 "$N: deletes it"
  # the token names an admin's units as they were at sign-in
  login "$J" "${ID[$J.email]}"; need 200 "$N signs in again"

  call "$J" GET /roles/permissions; expect 200 "$N: the permission catalogue"
  perm1=$(echo "$BODY" | js "d[0].id"); perm2=$(echo "$BODY" | js "d[1].id")
  call "$J" POST /roles "{\"name\":\"Role $W\",\"permission_ids\":[$perm1]}"; made role "adds a role"
  call "$J" PATCH "/roles/${ID[$J.role]}" "{\"name\":\"Role two $W\"}"; expect 200 "$N: renames it"
  call "$J" PUT "/roles/${ID[$J.role]}/permissions" "{\"permission_ids\":[$perm1]}"; expect 200 "$N: replaces its permissions"
  call "$J" POST "/roles/${ID[$J.role]}/permissions" "{\"permission_ids\":[$perm2]}"; expect 200 "$N: adds one"
  call "$J" DELETE "/roles/${ID[$J.role]}/permissions/$perm2"; expect 204 "$N: takes it away"
  call "$J" POST /roles "{\"name\":\"Spare $W\",\"permission_ids\":[$perm1]}"; made spare "adds a spare role"
  call "$J" DELETE "/roles/${ID[$J.spare]}"; expect 204 "$N: deletes it"

  email="rls-$J-$S@example.com"
  call "$J" POST /employees "{\"first_name\":\"Emp\",\"last_name\":\"$W\",\"username\":\"rls_${J}_$S\",\"email\":\"$email\",\"password\":\"secret123\",\"unit_id\":${ID[$J.branch]},\"manager_id\":$ME,\"assigned_units\":[${ID[$J.child]}]}"
  made emp "adds an employee"
  call "$J" PATCH "/employees/${ID[$J.emp]}" '{"phone":"+201000000000"}'; expect 200 "$N: changes them"
  call "$J" PATCH "/units/${ID[$J.child]}" "{\"contact_info\":\"x\",\"head_employee_id\":${ID[$J.emp]}}"; expect 200 "$N: makes them head of a unit"
  call "$J" POST /employees "{\"first_name\":\"Spare\",\"last_name\":\"$W\",\"username\":\"rls_s${J}_$S\",\"email\":\"rls-s$J-$S@example.com\",\"password\":\"secret123\",\"unit_id\":$U}"
  made spare "adds a spare employee"
  # a delegation (E4.2): one to keep, and one that is ended
  call "$J" POST /delegations "{\"employee_id\":${ID[$J.emp]},\"delegate_id\":$ME,\"ends_at\":\"$(date -u -d '+1 day' +%Y-%m-%dT%H:%M:%SZ)\"}"; made delegation "delegates the employee's tasks"
  call "$J" POST /delegations "{\"delegate_id\":${ID[$J.emp]},\"ends_at\":\"$(date -u -d '+1 day' +%Y-%m-%dT%H:%M:%SZ)\"}"; made ended "and its own"
  call "$J" POST "/delegations/${ID[$J.ended]}/end"; expect 200 "$N: ends that one"
  call "$J" DELETE "/employees/${ID[$J.spare]}"; expect 204 "$N: deletes them"

  call "$J" POST /assignments "{\"user_id\":${ID[$J.emp]},\"unit_id\":${ID[$J.branch]},\"description\":\"$W\"}"; made assignment "assigns them to a branch"
  call "$J" PATCH "/assignments/${ID[$J.assignment]}" "{\"description\":\"again $W\"}"; expect 200 "$N: changes the assignment"
  call "$J" DELETE "/units/${ID[$J.branch]}"; expect 409 "$N: can't delete a branch that's in use"
  call "$J" POST /assignments "{\"user_id\":$ME,\"unit_id\":${ID[$J.child]}}"; made spare "adds a spare assignment"
  call "$J" DELETE "/assignments/${ID[$J.spare]}"; expect 204 "$N: deletes it"

  call "$J" POST /lookup-lists "{\"name\":\"List $W\",\"items\":[{\"code\":\"one\",\"en\":\"$W\"}]}"; made list "adds an answer list"
  call "$J" PATCH "/lookup-lists/${ID[$J.list]}" "{\"name\":\"List two $W\"}"; expect 200 "$N: renames it"
  call "$J" POST /lookup-lists "{\"name\":\"Spare $W\",\"items\":[{\"code\":\"one\",\"en\":\"x\"}]}"; made spare "adds a spare list"
  call "$J" DELETE "/lookup-lists/${ID[$J.spare]}"; expect 204 "$N: deletes it"

  call "$J" POST /customers "{\"first_name\":\"Cara\",\"last_name\":\"$W\",\"email\":\"rls-c$J-$S@example.com\"}"; made customer "adds a customer"
  call "$J" PATCH "/customers/${ID[$J.customer]}" '{"phone":"+201000000001"}'; expect 200 "$N: changes them"
  call "$J" POST /customers "{\"first_name\":\"Spare\",\"last_name\":\"$W\",\"email\":\"rls-cs$J-$S@example.com\"}"; made customer2 "adds a second customer"
  call "$J" POST /customers "{\"first_name\":\"Spare\",\"last_name\":\"$W\",\"email\":\"rls-cd$J-$S@example.com\"}"; made spare "adds a spare customer"
  call "$J" DELETE "/customers/${ID[$J.spare]}"; expect 204 "$N: deletes them"

  for kind in units employees customers; do
    call "$J" GET "/$kind/import/template" "" -o /dev/null; expect 200 "$N: the $kind import template"
  done
  sheet "$TMP/$J-units.xlsx" "external_id|name|parent" "imp-$J-$S|Imported unit $W|$N HQ"
  upload "$J" units "$TMP/$J-units.xlsx"; expect 200 "$N: imports units"; truthy "d.committed&&d.created===1" "$N:   saved"
  login "$J" "${ID[$J.email]}"; need 200 "$N signs in again, for the imported unit"
  sheet "$TMP/$J-people.xlsx" "email|first_name|last_name|unit" "rls-i$J-$S@example.com|Imported|$W|imp-$J-$S"
  upload "$J" employees "$TMP/$J-people.xlsx" Welcome123; expect 200 "$N: imports employees"; truthy "d.committed&&d.created===1" "$N:   saved"
  sheet "$TMP/$J-customers.xlsx" "email|first_name|last_name" "rls-ic$J-$S@example.com|Imported|$W" "rls-c$J-$S@example.com|Changed|$W"
  upload "$J" customers "$TMP/$J-customers.xlsx"; expect 200 "$N: imports customers"; truthy "d.committed&&d.created===1&&d.updated===1" "$N:   one added, one changed"

  call "$J" POST /forms "{\"name\":\"Form $W\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\",\"customer\"],\"scoring\":{\"enabled\":true},
    \"settings\":{\"edit_window_minutes\":30,\"allow_resume\":true,\"subject\":{\"unit\":\"optional\"},\"hidden_fields\":[{\"key\":\"source\",\"label\":\"Source\"}]},
    \"fields\":[{\"question\":\"Pick $W\",\"type\":\"single_choice\",\"options\":[\"Good\",\"Bad\"],\"right_answer\":\"Good\",\"score_weight\":1,\"order\":0},
      {\"question\":\"Why\",\"type\":\"text\",\"order\":1},
      {\"question\":\"Where\",\"type\":\"lookup\",\"order\":2,\"config\":{\"source\":\"list\",\"list_id\":${ID[$J.list]}}},
      {\"question\":\"Report\",\"type\":\"file\",\"order\":3,\"options\":[\"types=application/pdf\"]}]}"
  made form "adds a form"
  local F="${ID[$J.form]}"
  ID[$J.token]=$(echo "$BODY" | js d.public_token); local T="${ID[$J.token]}"
  for q in pick:0 why:1 where:2 report:3; do ID[$J.${q%:*}]=$(echo "$BODY" | js "d.fields.find(f=>f.order===${q#*:}).id"); done
  local PICK="${ID[$J.pick]}" WHY="${ID[$J.why]}" WHERE="${ID[$J.where]}" REPORT="${ID[$J.report]}"
  call "$J" PATCH "/forms/$F" "$(echo "$BODY" | reworded "Why exactly")"; expect 200 "$N: changes a question"
  call "$J" PATCH "/forms/$F" "{\"description\":\"About $W\"}"; expect 200 "$N: and the description"
  call "$J" POST "/forms/$F/publish"; expect 200 "$N: publishes it"
  # a workflow on it, published: both its tables get a row
  call "$J" POST /workflows "{\"name\":\"$W\",\"document\":{\"nodes\":[{\"id\":\"t\",\"type\":\"trigger\",\"config\":{\"form_id\":$F}},{\"id\":\"e\",\"type\":\"end\"}],\"edges\":[{\"id\":\"e1\",\"source\":\"t\",\"target\":\"e\"}]}}"
  expect 201 "$N: adds a workflow"; local FLOW; FLOW=$(echo "$BODY" | js d.id)
  call "$J" POST "/workflows/$FLOW/publish" "" -H "If-Match: $(echo "$BODY" | js d.draft_etag)"; expect 200 "$N:   and publishes it"
  # a data table and a row, so both tables get one; a spare of each goes again
  local cols='"definition":{"columns":[{"key":"note","type":"text"}]}'
  call "$J" POST /data-tables "{\"name\":\"Table $W\",$cols}"; made table "adds a data table"
  call "$J" PATCH "/data-tables/${ID[$J.table]}" "{\"description\":\"About $W\"}" -H "If-Match: $(echo "$BODY" | js d.etag)"; expect 200 "$N: changes it"
  call "$J" POST "/data-tables/${ID[$J.table]}/rows" "{\"data\":{\"note\":\"$W\"}}"; made row "adds a row"
  call "$J" PATCH "/data-tables/${ID[$J.table]}/rows/${ID[$J.row]}" "{\"data\":{\"note\":\"again $W\"}}"; expect 200 "$N: changes it"
  call "$J" POST "/data-tables/${ID[$J.table]}/rows" '{"data":{}}'; made spare "adds a spare row"
  call "$J" DELETE "/data-tables/${ID[$J.table]}/rows/${ID[$J.spare]}"; expect 204 "$N: deletes it"
  call "$J" POST /data-tables "{\"name\":\"Spare $W\",$cols}"; made spare "adds a spare table"
  call "$J" DELETE "/data-tables/${ID[$J.spare]}"; expect 204 "$N: deletes it"
  # a dataset and its rows (E4.6)
  printf 'note\n%s\n' "$W" > "$TMP/data.csv"
  call "$J" POST /datasets/file "" -F "name=Data $W" -F "file=@$(cygpath -m "$TMP/data.csv" 2>/dev/null || echo "$TMP/data.csv")"; made dataset "adds a dataset"
  call "$J" PATCH "/datasets/${ID[$J.dataset]}" "{\"name\":\"Dataset $W\"}"; expect 200 "$N: changes it"
  # dashboards (E3.8): each save also keeps the form's snapshot in data_sources
  local chart="{\"schema\":\"chart/1.0\",\"type\":\"kpi\",\"title\":\"Chart $W\",\"query\":{\"schema\":\"query/1.0\",\"source\":{\"type\":\"form\",\"form_id\":$F},\"measures\":[{\"name\":\"n\",\"agg\":\"count\"}]}}"
  call "$J" POST /dashboards "{\"name\":\"Dashboard $W\",\"definition\":{\"schema\":\"dashboard/1.0\",\"widgets\":[{\"id\":\"w1\",\"chart\":$chart}]}}"; made dashboard "adds a dashboard"
  call "$J" POST /dashboards/queries "{\"name\":\"Saved $W\",\"definition\":$chart}"; made query "saves a chart"
  # a calculated measure, and whom the dashboard is shared with (E4.7)
  call "$J" POST /dashboards/measures "{\"name\":\"Measure $W\",\"definition\":{\"source\":{\"type\":\"form\",\"form_id\":$F},\"inputs\":[{\"name\":\"n\",\"agg\":\"count\"}],\"formula\":{\"var\":\"n\"}}}"; made measure "adds a calculated measure"
  call "$J" GET "/dashboards/${ID[$J.dashboard]}/sharing"; expect 200 "$N: reads whom a dashboard is shared with"
  call "$J" PUT "/dashboards/${ID[$J.dashboard]}/sharing" "{\"visibility\":\"private\",\"shares\":[{\"kind\":\"unit\",\"id\":${ID[$J.branch]}}]}" -H "If-Match: $(echo "$BODY" | js d.etag)"; expect 200 "$N: shares it with a unit"
  call "$J" POST "/forms/$F/dry-run" "{\"answers\":{}}"; expect 200 "$N: tries its logic"
  call "$J" GET "/forms/$F/logic-check"; expect 200 "$N: checks its logic"
  call "$J" POST "/forms/$F/prefill-links" "{\"hidden\":{\"source\":\"x\"},\"subject_unit_id\":${ID[$J.branch]}}"; expect 201 "$N: makes a prefilled link"
  call - GET "/public/forms/$T?prefill=$(echo "$BODY" | js d.token)"; expect 200 "$N:   which opens"

  call "$J" POST "/forms/$F/duplicate"; made copy "copies the form"
  local C="${ID[$J.copy]}"
  call "$J" POST "/forms/$C/publish"; expect 200 "$N: publishes the copy"
  call "$J" PATCH "/forms/$C" "$(echo "$BODY" | reworded "Why this time")"; expect 200 "$N: changes a question in it"
  call "$J" POST "/forms/$C/publish"; expect 200 "$N: publishes it again"
  call "$J" GET "/forms/$C/versions"; truthy "(d.items||d).length===2" "$N: the copy has two versions"
  call "$J" GET "/forms/$C/versions/1"; expect 200 "$N: opens the first"
  call "$J" GET "/forms/$C/versions/2/diff"; expect 200 "$N: compares them"
  call "$J" POST "/forms/$C/versions/1/restore"; expect 200 "$N: restores the first"
  call "$J" POST "/forms/$C/public-token"; expect 200 "$N: gives the copy a link"
  call "$J" DELETE "/forms/$C/public-token"; expect 200 "$N: takes the link away"
  call "$J" POST "/forms/$C/activate"; expect 200 "$N: opens the copy"
  call "$J" POST "/forms/$C/deactivate"; expect 200 "$N: closes it, as an open form can't be deleted"
  call "$J" DELETE "/forms/$C"; expect 204 "$N: deletes it"

  call "$J" POST "/forms/$F/customer-assignments" "{\"customer_ids\":[${ID[$J.customer]},${ID[$J.customer2]}]}"
  made ca "asks two customers to answer" "d.items.find(i=>i.customer_id===${ID[$J.customer]}).id"
  spare=$(echo "$BODY" | js "d.items.find(i=>i.customer_id===${ID[$J.customer2]}).id")
  call "$J" DELETE "/forms/$F/customer-assignments/$spare"; expect 204 "$N: takes one back"
  call "$J" POST "/forms/$F/customer-assignments/invitations" '{}'
  if [ "$CODE" = 409 ]; then truthy "d.error==='customer_assignments.email_off'" "$N: invitations need email, which is off on this API"
  else expect 202 "$N: emails the other an invitation"; fi

  call "$J" PUT /files/limits/form_answer '{"max_mb":5}'; expect 200 "$N: sets its upload limit"
  call "$J" GET /files/limits/form_answer; truthy "d.max_mb===5" "$N:   which applies"
  call "$J" PUT /files/limits/org_logo '{"max_mb":1}'; expect 200 "$N: sets another limit"
  call "$J" DELETE /files/limits/org_logo; expect 204 "$N: goes back to the platform's"
  call "$J" GET "/files/limits/question?form_id=$F&field_id=$REPORT"; expect 200 "$N: a question's limits"
  call "$J" POST /files/uploads "{\"purpose\":\"form_answer\",\"name\":\"$W.pdf\",\"content_type\":\"application/pdf\",\"size\":$PDF_SIZE,\"form_id\":$F,\"field_id\":$REPORT}"
  upl="$BODY"; made file "starts an upload" d.file.id
  same "$(put_to_storage "$upl" "$TMP/one.pdf")" 200 "$N: the file goes to storage"
  call "$J" POST "/files/${ID[$J.file]}/complete"; expect 200 "$N: finishes the upload"
  call "$J" PUT "/files/${ID[$J.file]}/content" "{\"name\":\"$W.pdf\",\"content_type\":\"application/pdf\",\"size\":$PDF_SIZE}"; expect 200 "$N: replaces the file"
  same "$(put_to_storage "$BODY" "$TMP/one.pdf")" 200 "$N:   the new one goes to storage"
  call "$J" POST "/files/${ID[$J.file]}/complete"; expect 200 "$N:   finished"
  call "$J" PATCH "/files/${ID[$J.file]}" "{\"name\":\"Renamed $W.pdf\"}"; expect 200 "$N: renames it"
  call "$J" GET "/files/${ID[$J.file]}/link"; expect 200 "$N: gets a download link"
  call "$J" POST /files/uploads "{\"purpose\":\"org_logo\",\"name\":\"spare.png\",\"content_type\":\"image/png\",\"size\":100}"; made spare "starts another upload" d.file.id
  call "$J" DELETE "/files/${ID[$J.spare]}"; expect 204 "$N: deletes it"

  call "$J" POST /submissions/start "{\"form_id\":$F}"; made sub "starts a response"
  local SUB="${ID[$J.sub]}"
  call "$J" GET "/submissions/$SUB/subject-options?kind=unit"; truthy "d.some(u=>u.id===${ID[$J.branch]})" "$N: picks a unit it's about"
  call "$J" PATCH "/submissions/$SUB/draft" "{\"answers\":{\"$PICK\":\"Good\",\"$REPORT\":{\"file_id\":${ID[$J.file]}}},\"subject\":{\"unit_id\":${ID[$J.branch]}}}"; expect 200 "$N: saves the draft"
  call "$J" POST "/submissions/$SUB/submit" "{\"answers\":{\"$PICK\":\"Good\",\"$WHY\":\"$W\",\"$WHERE\":\"one\",\"$REPORT\":{\"file_id\":${ID[$J.file]}}}}"; expect 200 "$N: submits it"
  call "$J" POST "/submissions/$SUB/edit" "{\"answers\":{\"$PICK\":\"Bad\",\"$WHY\":\"edited $W\",\"$REPORT\":{\"file_id\":${ID[$J.file]}}}}"; expect 200 "$N: changes it afterwards"
  call "$J" POST /submissions/start "{\"form_id\":$F}"; made spare "starts another"
  call "$J" DELETE "/submissions/${ID[$J.spare]}"; expect 204 "$N: gives it up"

  call - GET "/public/forms/$T"; expect 200 "$N: its public form opens"; truthy "JSON.stringify(d).includes('$W')" "$N:   with its questions"
  call - GET "/public/forms/$T/lookup-options/$WHERE"; truthy "JSON.stringify(d).includes('$W')" "$N:   and its answer list"
  call - GET "/public/forms/$T/fields/$REPORT/limits"; truthy "d.max_mb===5" "$N:   and its upload limit"
  call - POST "/public/forms/$T/uploads" "{\"field_id\":$REPORT,\"name\":\"p.pdf\",\"content_type\":\"application/pdf\",\"size\":$PDF_SIZE}"; expect 201 "$N: a visitor starts an upload"
  upl="$BODY"; fid=$(echo "$upl" | js d.file.id); ftok=$(echo "$upl" | js d.file_token)
  same "$(put_to_storage "$upl" "$TMP/one.pdf")" 200 "$N:   it goes to storage"
  call - POST "/public/forms/$T/uploads/$fid/complete" "{\"file_token\":\"$ftok\"}"; expect 200 "$N:   finished"
  call - POST "/public/forms/$T/submit" "{\"customer\":{\"email\":\"rls-p$J-$S@example.com\",\"first_name\":\"Pub\",\"last_name\":\"$W\"},\"answers\":{\"$PICK\":\"Good\",\"$WHY\":\"public $W\"}}"
  made pub "a visitor answers" d.submission_id
  ID[$J.edit]=$(echo "$BODY" | js d.edit_token); edit="${ID[$J.edit]}"
  call - GET "/public/forms/$T/responses/$edit"; expect 200 "$N: opens their edit link"
  call - PUT "/public/forms/$T/responses/$edit" "{\"answers\":{\"$PICK\":\"Bad\",\"$WHY\":\"public $W\"}}"; expect 200 "$N: changes the answers"
  call - POST "/public/forms/$T/drafts" "{\"answers\":{\"$PICK\":\"Good\"},\"customer\":{\"email\":\"rls-d$J-$S@example.com\",\"first_name\":\"Dee\"}}"; expect 201 "$N: another saves for later"
  resume=$(echo "$BODY" | js d.resume_token)
  call - GET "/public/forms/$T/drafts/$resume"; expect 200 "$N: opens it again"
  call - PUT "/public/forms/$T/drafts/$resume" "{\"answers\":{\"$PICK\":\"Bad\"},\"customer\":{\"email\":\"rls-d$J-$S@example.com\",\"first_name\":\"Dee\",\"last_name\":\"$W\"}}"; expect 200 "$N: saves it again"
  call - POST "/public/forms/$T/submit" "{\"customer\":{\"email\":\"rls-d$J-$S@example.com\",\"first_name\":\"Dee\",\"last_name\":\"$W\"},\"answers\":{\"$PICK\":\"Good\"},\"resume_token\":\"$resume\"}"; expect 201 "$N: and finishes it"

  local PUB="${ID[$J.pub]}"
  call "$J" PUT "/submissions/$PUB/review" "{\"status\":\"in_review\",\"assignee_id\":$ME}"; expect 200 "$N: takes the visitor's response into review"
  call "$J" PUT "/submissions/$PUB/grading" "{\"questions\":{\"$PICK\":{\"points\":1}}}"; expect 200 "$N: grades it"
  call "$J" POST /submissions/grading/bulk "{\"items\":[{\"submission_id\":$PUB,\"questions\":{\"$PICK\":{\"points\":0}}}]}"; truthy "d.graded===1&&d.failed===0" "$N: and in bulk"
  call "$J" POST "/submissions/$PUB/reveal"; expect 200 "$N: shares its result"
  call "$J" POST "/forms/$F/regrade"; expect 202 "$N: asks for a regrade"
  call "$J" POST "/forms/$F/reveal-results"; expect 200 "$N: shares every result"

  call "$J" POST /forms "{\"name\":\"Kiosk form $W\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"settings\":{\"anonymous\":true},\"fields\":[{\"question\":\"How was it?\",\"type\":\"text\",\"order\":0}]}"
  made kform "adds a form for a tablet"
  ID[$J.kq]=$(echo "$BODY" | js "d.fields[0].id")
  call "$J" POST /kiosks "{\"name\":\"Kiosk $W\",\"form_id\":${ID[$J.kform]},\"unit_id\":${ID[$J.branch]}}"; made kiosk "adds a kiosk"
  call "$J" PATCH "/kiosks/${ID[$J.kiosk]}" '{"reset_seconds":20}'; expect 200 "$N: changes it"
  call "$J" POST "/kiosks/${ID[$J.kiosk]}/pairing"; expect 200 "$N: gets a pairing code"
  code=$(echo "$BODY" | js d.code)
  call - POST /public/kiosk/pair "{\"code\":\"$code\"}"; expect 200 "$N: the tablet pairs"
  device=$(echo "$BODY" | js d.device_token)
  call - GET /public/kiosk "" -H "X-Kiosk-Token: $device"; expect 200 "$N: and loads its form"
  call - POST /public/kiosk/submit "{\"client_id\":\"rls-$J-$S\",\"answers\":{\"${ID[$J.kq]}\":\"tablet $W\"}}" -H "X-Kiosk-Token: $device"; made ksub "a visitor answers on it" d.submission_id
  call "$J" POST /kiosks "{\"name\":\"Spare $W\",\"form_id\":${ID[$J.kform]},\"unit_id\":${ID[$J.branch]}}"; made spare "adds a spare kiosk"
  call "$J" DELETE "/kiosks/${ID[$J.spare]}"; expect 204 "$N: deletes it"

  # for the anonymous form only, so the event relay never queues a response for it
  local connection="\"provider\":\"odoo\",\"url\":\"http://127.0.0.1:9\",\"secret\":\"key-$S\",\"config\":{\"database\":\"e2e\",\"login\":\"admin@example.com\"},\"form_ids\":[${ID[$J.kform]}]"
  call "$J" POST /connectors "{\"name\":\"Odoo $W\",$connection}"; made connection "adds a connection"
  call "$J" PATCH "/connectors/${ID[$J.connection]}" "{\"name\":\"Odoo two $W\"}"; expect 200 "$N: renames it"
  call "$J" POST "/connectors/${ID[$J.connection]}/test"; truthy "d.ok===false" "$N: tests it (nothing answers there)"
  call "$J" POST /connectors "{\"name\":\"Spare $W\",$connection}"; made spare "adds a spare connection"
  call "$J" DELETE "/connectors/${ID[$J.spare]}"; expect 204 "$N: deletes it"

  call "$J" POST /slack/test; expect 404 "$N: has no Slack webhook yet"
  call "$J" PUT /slack '{"webhook_url":"http://127.0.0.1:9/services/T0/B0/x"}'; expect 200 "$N: sets one"
  call "$J" POST /slack/test; truthy "d.ok===false" "$N: tests it (nothing answers there)"
  call "$J" DELETE /slack; expect 200 "$N: clears it"

  # never verified, so nothing is served on them
  call "$J" POST /custom-domains "{\"hostname\":\"spare-$J-$S.cx-e2e.test\"}"; made spare "adds a domain"
  call "$J" POST "/custom-domains/${ID[$J.spare]}/check"; expect 200 "$N: checks it"
  call "$J" DELETE "/custom-domains/${ID[$J.spare]}"; expect 204 "$N: deletes it"
  call "$J" POST /custom-domains "{\"hostname\":\"rls-$J-$S.cx-e2e.test\"}"; made domain "adds another"

  call "$J" POST /notifications/test '{"channels":["in_app","email"]}'; expect 200 "$N: sends itself a test notification"
  call "$J" GET /notifications; ID[$J.note]=$(echo "$BODY" | js "d.items[0].id" 2>/dev/null); expect 200 "$N: reads its notifications"
  call "$J" POST "/notifications/${ID[$J.note]}/read"; expect 200 "$N: marks it read"
  call "$J" POST "/notifications/${ID[$J.note]}/unread"; expect 200 "$N: and unread"
  call "$J" POST /notifications/read-all; expect 200 "$N: marks all read"

  call "$J" PUT /retention/settings '{"retention_days":3650,"retention_action":"anonymise"}'; expect 200 "$N: sets how long responses are kept"
  call - POST "/public/forms/$T/submit" "{\"customer\":{\"email\":\"rls-cs$J-$S@example.com\",\"first_name\":\"Spare\",\"last_name\":\"$W\"},\"answers\":{\"$PICK\":\"Good\",\"$WHY\":\"forget me\"}}"; expect 201 "$N: the second customer answers"
  call "$J" GET "/retention/customers/${ID[$J.customer2]}/export"; expect 200 "$N: exports what it holds on them"; truthy "JSON.stringify(d).includes('forget me')" "$N:   the answer is in it"
  call "$J" POST "/retention/customers/${ID[$J.customer2]}/erase" '{"mode":"delete"}'; expect 200 "$N: erases them"
  call "$J" GET "/customers/${ID[$J.customer2]}"; expect 404 "$N:   they're gone"

  # what no route here can make: linked accounts, a response waiting for a connection, a
  # tenant, an email (none is queued while email is off) and a workflow's run with a task and a row it found. The email is
  # already "skipped" and the run "completed", so no job ever picks them up
  api_py - "$O" "$ME" "${ID[$J.emp]}" "${ID[$J.connection]}" "${ID[$J.ksub]}" "$W" "${ID[$J.table]}" "${ID[$J.row]}" <<'PYEOF' || stop "$N's extra rows"
import sys
from sqlalchemy import text
from db import system_session
o, me, emp, connection, submission = map(int, sys.argv[1:6]); word = sys.argv[6]
table, row = map(int, sys.argv[7:9])
with system_session() as db:
    for who in (me, emp):
        db.execute(text("insert into user_identities (organisation_id, employee_id, provider, subject, email) "
                        "values (:o, :e, 'google', :s, :m)"), {"o": o, "e": who, "s": f"{word}-{who}", "m": f"{word}@example.com"})
    db.execute(text("insert into connector_links (organisation_id, connection_id, submission_id, status) "
                    "values (:o, :c, :s, 'failed')"), {"o": o, "c": connection, "s": submission})
    db.execute(text("insert into tenants (name, email, is_active, organisation_id) "
                    "values (:n, :m, true, :o)"), {"n": word, "m": f"{word}@example.com", "o": o})
    db.execute(text("insert into notification_deliveries (organisation_id, recipient_id, channel, address, template, locale, status) "
                    "values (:o, :e, 'email', :m, 'system.test', 'en', 'skipped')"),
               {"o": o, "e": me, "m": f"{word}@example.com"})
    db.execute(text("insert into workflow_instances (organisation_id, workflow_id, version_id, submission_id, status, current_node_id) "
                    "select w.organisation_id, w.id, w.current_version_id, :s, 'completed', 'e' from workflows w "
                    "where w.organisation_id = :o and w.name = :n"), {"o": o, "s": submission, "n": word})
    db.execute(text("insert into workflow_tasks (organisation_id, instance_id, node_id, title, round, position, kind, status, "
                    "assignee_id, decided_by, outcome, decided_at) select i.organisation_id, i.id, 'e', :n, 1, 0, 'task', 'done', :e, :e, 'done', now() "
                    "from workflow_instances i where i.organisation_id = :o and i.submission_id = :s"),
               {"o": o, "s": submission, "n": word, "e": me})
    # the row of a data table it found, and the response that was in it (E4.3)
    db.execute(text("insert into workflow_table_rows (organisation_id, instance_id, node_id, root_id, path, table_id, row_id, created, "
                    "step_number, is_current) select i.organisation_id, i.id, 'f', i.id, 'f', :t, :r, false, 1, true "
                    "from workflow_instances i where i.organisation_id = :o and i.submission_id = :s"),
               {"o": o, "s": submission, "t": table, "r": row})
    db.execute(text("insert into workflow_sources (organisation_id, table_row_id, submission_id) select organisation_id, id, :s "
                    "from workflow_table_rows where organisation_id = :o"), {"o": o, "s": submission})
    # a dashboard's link, file, schedule and snapshot (E4.9): over or off, so no job picks them up
    for table_of, names, values in (
        ("links", "created_by, expires_at", ":e, now()"),
        ("files", "employee_id, format, query, locale, status", ":e, 'pdf', '', 'en', 'failed'"),
        ("schedules", "created_by, frequency, hour, period, recipient_ids, is_active, next_run_at", ":e, 'daily', 3, 'all', array[:e], false, now()"),
        ("snapshots", "recipient_id, status, attempts, next_attempt_at", ":e, 'skipped', 0, now()"),
    ):
        db.execute(text(f"insert into dashboard_{table_of} (organisation_id, dashboard_id, {names}) "
                        f"select organisation_id, id, {values} from dashboards where organisation_id = :o"), {"o": o, "e": me})
    db.commit()
PYEOF
  call "$J" GET /auth/sso/identities; truthy "d.length===1&&d[0].email==='$W@example.com'" "$N: sees its linked account"
  call "$J" DELETE "/auth/sso/identities/$(echo "$BODY" | js "d[0].id")"; expect 204 "$N: unlinks it"
  call "$J" GET "/connectors/${ID[$J.connection]}/links"; truthy "d.length===1&&d[0].status==='failed'" "$N: sees a response that failed to send"
  call "$J" POST "/connectors/${ID[$J.connection]}/links/$(echo "$BODY" | js "d[0].id")/retry"; expect 200 "$N: retries it"

  login "$emp_jar" "$email" secret123; expect 200 "$N: the employee signs in"
  call "$emp_jar" GET /forms/assigned-to-me; truthy "JSON.stringify(d).includes('Form $W')" "$N: and finds the form to answer"
  call "$emp_jar" POST /passwords/change '{"current_password":"secret123","new_password":"Changed-pw-1"}'; expect 200 "$N: changes their password"
  call "$emp_jar" POST /auth/logout-all; expect 200 "$N: signs out everywhere"
  call "$J" POST "/passwords/employees/${ID[$J.emp]}/reset-link"; expect 200 "$N: the admin sends them a reset link"
  password=Changed-pw-1
  link="$(api_py scripts.py password-reset:link "$email" 2>&1 | grep -E 'token=|Error' | tail -1 | tr -d '\r')"
  if [ -z "$link" ]; then skip "$N: using the reset link: none was queued, as EMAIL_PROVIDERS isn't set in cx-api/.env"
  else
    password="Reset-pw-$S"
    call - POST /passwords/reset "{\"token\":\"${link#*token=}\",\"password\":\"$password\"}"; expect 200 "$N: which sets a new password"
  fi
  login "$emp_jar" "$email" "$password"; expect 200 "$N: they sign in again"
  call "$emp_jar" POST /auth/refresh; expect 200 "$N: their session is renewed"
  call "$emp_jar" POST /auth/logout; expect 200 "$N: and signed out"
  call - POST /passwords/forgot "{\"email\":\"$email\"}"; expect 202 "$N: they ask for another link, signed out"

  # this ran beside the main shell: hand it the ids
  for spare in "${!ID[@]}"; do [[ "$spare" != "$J."* ]] || echo "$spare ${ID[$spare]}"; done > "$TMP/ids.$J"
}
# the form in stdin with its text question reworded: what the builder would send
reworded() { js "JSON.stringify({fields:d.fields.map(f=>f.order===1?{...f,question:'$1'}:f)})"; }

# shows "PATH[|WORD]": the list opens, holds this organisation's word and never the other's
shows() {
  local path="${1%%|*}" mine="$W"; [[ "$1" != *"|"* ]] || mine="${1#*|}"
  call "$J" GET "$path"
  if [ "$CODE" != 200 ]; then bad "$CODE $N: GET $path :: $(echo "$BODY" | head -c 200)"; return; fi
  case "$BODY" in
    *"$OTHER"*) bad "$N: GET $path shows the other organisation's data" ;;
    *"$mine"*) pass "200 $N: GET $path" ;;
    *) bad "$N: GET $path leaves out its own data :: $(echo "$BODY" | head -c 200)" ;;
  esac
}
opens() { call "$J" GET "$1"; expect 200 "$N: GET $1"; }

# read_all JAR NAME: every list and detail, once both organisations have data
read_all() {
  J="$1"; N="$2"
  local word="WORD_$1" other="WORD_b"; [ "$1" = b ] && other="WORD_a"
  W="${!word}"; OTHER="${!other}"
  local F="${ID[$J.form]}"
  spread 2 shows "/organisations" "/organisations/${ID[$J.org]}" "/units?limit=200" "/units/${ID[$J.child]}" "/lookups/units?limit=50" \
    "/employees?limit=200" "/employees/${ID[$J.emp]}" "/employees/${ID[$J.me]}/reports" "/lookups/employees?scope=organisation" \
    "/roles?limit=200" "/roles/${ID[$J.role]}" "/lookups/roles" "/assignments?limit=200" "/assignments/${ID[$J.assignment]}" \
    "/customers?limit=200" "/customers/${ID[$J.customer]}" "/lookups/customers" "/lookup-lists" \
    "/workflow-tasks?scope=all&status=done" "/workflow-tasks?status=done" \
    "/delegations" "/delegations?scope=all" "/delegations?scope=all&ended=true" "/delegations/workflows" \
    "/dashboards" "/dashboards/${ID[$J.dashboard]}" "/dashboards/queries" "/dashboards/sources" "/dashboards/sources/forms/$F" "/data-tables" "/data-tables/${ID[$J.table]}" "/data-tables/${ID[$J.table]}/rows" "/data-tables/${ID[$J.table]}/rows/${ID[$J.row]}" "/lookup-lists/${ID[$J.list]}" \
    "/forms?limit=100" "/forms/$F" "/lookups/forms" "/forms/$F/versions/1" "/forms/$F/lookup-options/${ID[$J.where]}" \
    "/forms/$F/customer-assignments" "/submissions?limit=100" "/submissions?form_id=$F" "/submissions/mine" \
    "/submissions/${ID[$J.sub]}/detail" "/submissions/${ID[$J.sub]}/form" "/submissions/${ID[$J.pub]}/detail" "/submissions/${ID[$J.ksub]}/detail" \
    "/kiosks" "/kiosks/${ID[$J.kiosk]}" "/connectors" "/files?limit=100" "/files/${ID[$J.file]}" \
    "/audit/events?limit=100" \
    "/business-calendar" "/custom-domains|rls-$J-$S.cx-e2e.test" "/customers/${ID[$J.customer]}/form-assignments|\"form_id\":$F" \
    "/results/forms/$F/filter-options|Branch $W" "/audit/records/form/$F|\"form.published\"" \
    "/employees/${ID[$J.emp]}/chain|\"id\":${ID[$J.me]}" "/notifications|\"id\":" "/submissions/${ID[$J.pub]}|\"form_id\":$F"
  spread 2 opens /auth/me /auth/session /auth/sso/settings /forms/assigned-to-me "/customers/${ID[$J.customer]}/responses" /connectors/providers \
    /retention/settings /slack /audit/catalogue /notifications/unread-count /notifications/channels
  call "$J" POST /results/query "{\"form_id\":$F,\"measures\":[\"submissions\"]}"; truthy "Math.max(...d.rows.map(r=>r.submissions))===3" "$N: results count its three responses"
  call "$J" POST /results/query '{"group_by":["unit_id"],"measures":["submissions"]}'; truthy "d.rows.length>0" "$N: and across its forms"
  call "$J" POST /results/summary "{\"form_id\":$F}"; expect 200 "$N: results summary"; truthy "JSON.stringify(d).includes('$W')" "$N:   of its form"
  call "$J" POST /results/overview "{\"form_id\":$F}"; expect 200 "$N: results overview"
  call "$J" POST /results/export "{\"form_id\":$F,\"format\":\"csv\"}"; expect 200 "$N: exports a CSV"
  case "$BODY" in *"$OTHER"*) bad "$N:   with the other's answers" ;; *"public $W"*) pass "$N:   with its answers" ;; *) bad "$N:   without its answers" ;; esac
  call "$J" POST /results/export "{\"form_id\":$F,\"format\":\"xlsx\"}" -o /dev/null; expect 200 "$N: and an Excel file"
}

echo "a) A and B each make, change and delete their own"; sides make
while read -r key value; do ID[$key]="$value"; done < <(cat "$TMP/ids.a" "$TMP/ids.b")
echo "a) each reads its own, and only that"; sides read_all

echo "a) the platform admin still sees every organisation"
login p platform@acme.com; need 200 "the platform admin signs in"
call p GET "/organisations?limit=200"; truthy "[${ID[a.org]},${ID[b.org]}].every(o=>d.items.some(i=>i.id===o))" "the list has both"
call p GET "/organisations/${ID[a.org]}"; expect 200 "opens A"
call p GET /subscription-plans; expect 200 "the plans"
call p GET /audit/platform-events; expect 200 "the platform's audit log"

# --- b) nothing for anyone else ------------------------------------------------------------

echo "b) no login"
closed() { call - GET "$1"; expect 401 "GET $1"; }
spread 4 closed /auth/me /auth/session /organisations /units /employees /roles /roles/permissions /assignments /customers /lookup-lists \
  /forms "/forms/${ID[a.form]}" /forms/assigned-to-me /submissions /submissions/mine "/submissions/${ID[a.sub]}/detail" \
  "/results/forms/${ID[a.form]}/filter-options" /kiosks /connectors /custom-domains /files "/files/${ID[a.file]}/link" /audit/events \
  /notifications /delegations "/delegations?scope=all" /delegations/workflows /business-calendar /retention/settings /slack /lookups/employees /lookups/customers /subscription-plans
call - POST /results/query "{\"form_id\":${ID[a.form]}}"; expect 401 "POST /results/query"
call - POST /results/export "{\"form_id\":${ID[a.form]},\"format\":\"csv\"}"; expect 401 "POST /results/export"

echo "b) wrong or missing public tokens"
wrong_token() {
  call - GET "/public/forms/$1"; expect 404 "GET /public/forms/${1:0:12}"
  call - POST "/public/forms/$1/submit" '{"answers":{}}'; expect 404 "  submit to ${1:0:12}"
  call - POST "/public/forms/$1/drafts" '{"answers":{}}'; expect 404 "  save for later on ${1:0:12}"
}
spread 3 wrong_token not-a-token "${ID[a.token]}x" "%20"
call - GET /public/forms/; expect 404 "no token at all"
call - GET "/public/forms/${ID[a.token]}/lookup-options/${ID[b.where]}"; expect 404 "B's question through A's link"
call - GET "/public/forms/${ID[a.token]}/fields/2147483647/limits"; expect 422 "a file question that doesn't exist, through A's link"
missing="$CODE $BODY"
call - GET "/public/forms/${ID[a.token]}/fields/${ID[b.report]}/limits"; same "$CODE $BODY" "$missing" "B's file question gets the same answer"
call - GET "/public/forms/${ID[a.token]}/responses/${ID[b.edit]}"; expect 404 "B's edit link through A's form"
call - GET "/public/forms/${ID[a.token]}/drafts/${ID[a.sub]}.forged"; expect 404 "a forged resume link"
call - POST /public/kiosk/pair '{"code":"ZZZZZZZZ"}'; expect 404 "a wrong pairing code"
call - GET /public/kiosk "" -H "X-Kiosk-Token: not-a-token"; expect 401 "a wrong tablet token"
call - GET /public/kiosk; expect 401 "no tablet token"
call - POST /passwords/reset '{"token":"abc.def","password":"Another-pw-1"}'; expect 400 "a made-up reset link"

echo "b) B goes after everything of A's (isolation-curl.sh, on this API)"
wait "$ISO_PID"; code=$?; ISO_PID=""
grep -E "LEAK|setup failed|finding" "$TMP/isolation.log" | sed 's/^/  /'
same "$code" 0 "isolation-curl.sh found nothing"

echo "a) nothing failed in the background either"
# a missing right, or a write to another organisation, in the API's own log
DENIED="$(grep -E "permission denied for|violates row-level security|InsufficientPrivilege" "$TMP/api.log" | sort | uniq -c | head -5)"
same "$DENIED" "" "the database refused the API nothing"

# --- c) the database itself -----------------------------------------------------------------

echo "c) the database, asked directly as cx_app"
api_py - "${ID[a.org]}" "${ID[b.org]}" > "$TMP/probe.log" 2>&1 <<'PYEOF'
import sys
from concurrent.futures import ThreadPoolExecutor
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from common.db_scope import enter_organisation
from db import SessionLocal, system_session
from migrations import rls

A, B = int(sys.argv[1]), int(sys.argv[2])
# Postgres checks the policy before the columns that can't be null, so a row
# with only its owner is enough to see which one refuses it
POLICY, RIGHT, NO_FORM = "row-level security", "permission denied for table", "form that does not exist"
INCOMPLETE = [f"violates {kind} constraint" for kind in ("not-null", "check", "unique", "foreign key")]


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


def report(ok, what, got):
    return f"  ok    {what}" if ok else f"  FAIL  {what} :: {got}"


def check(ok, what, got):
    print(report(ok, what, got))


with system_session() as db:
    tables = db.execute(text(
        "select tablename::text from pg_policies where schemaname = 'public' and policyname = :p order by 1"
    ), {"p": rls.POLICY}).scalars().all()
    rows = {
        (table, org): db.execute(text(
            f"select id::text from public.{table} where {rls.owner_of(table)} = :o order by id desc limit 1"
        ), {"o": org}).scalar()
        for table in tables for org in (A, B)
    }
    rights = {
        table: {right for right in rls.ALL if db.execute(text(
            "select has_table_privilege('cx_app', :t, :r)"), {"t": f"public.{table}", "r": right}).scalar()}
        for table in tables
    }
check(len(tables) >= 26, f"{len(tables)} tables have a policy", tables)

def probe(table):
    """Every check on one table, as lines to print."""
    lines = []

    def check(ok, what, got):
        lines.append(report(ok, what, got))

    theirs, own, can = rows[table, A], rows[table, B], rights[table]
    if theirs is None or own is None:
        check(False, f"{table}: both organisations have a row to try", (theirs, own))
        return lines

    def refused(result, *reasons):
        return result[1] is not None and any(reason in result[1] for reason in reasons)

    if "SELECT" in can:
        find = f"select count(*) from public.{table} where id::text = :id"
        got = attempt(B, find, id=theirs)
        check(got == (0, None), f"{table}: B can't read A's row", got)
        got = attempt(B, find, id=own)
        check(got == (1, None), f"{table}: B reads its own", got)
        got = attempt(None, f"select count(*) from public.{table}")
        check(got == (0, None), f"{table}: nothing with no organisation set", got)
    else:
        got = attempt(B, f"select count(*) from public.{table}")
        check(refused(got, RIGHT), f"{table}: cx_app can't read it at all", got)

    # the column that says whose row it is, and what makes it A's
    if table == "submissions":
        column, parent = "form_id", "forms"  # its organisation comes from the form
    else:
        column, parent = rls.PARENTS.get(table, (rls.owner_of(table).split(".")[1], None))
    value = {org: int(rows[parent, org]) if parent else org for org in (A, B)}
    wrong_owner = NO_FORM if table == "submissions" else POLICY

    move = f"update public.{table} set {column} = :v where id::text = :id"
    if "UPDATE" in can:
        got = attempt(B, f"update public.{table} set id = id where id::text = :id", id=theirs)
        check(got == (0, None), f"{table}: B can't change A's row", got)
        got = attempt(B, f"update public.{table} set id = id where id::text = :id", id=own)
        check(got == (1, None), f"{table}: B can change its own", got)
        got = attempt(B, move, v=value[A], id=own)
        check(refused(got, wrong_owner), f"{table}: B can't give its row to A", got)
    else:
        got = attempt(B, move, v=value[A], id=own)
        check(refused(got, RIGHT), f"{table}: cx_app can't change rows at all", got)

    add = f"insert into public.{table} ({column}) values (:v)"
    if "INSERT" in can:
        got = attempt(B, add, v=value[A])
        check(refused(got, wrong_owner), f"{table}: B can't add a row for A", got)
        # the same row for itself gets past the policy, and is saved or lacks
        # something a constraint asks for. Any other error proves nothing
        got = attempt(B, add, v=value[B])
        check(got[1] is None or refused(got, *INCOMPLETE), f"{table}: B can add its own", got)
        got = attempt(None, add, v=value[A])
        check(refused(got, wrong_owner), f"{table}: nor can anyone with no organisation set", got)
    else:
        got = attempt(B, add, v=value[B])
        check(refused(got, RIGHT), f"{table}: cx_app can't add rows at all", got)

    remove = f"delete from public.{table} where id::text = :id"
    if "DELETE" in can:
        got = attempt(B, remove, id=theirs)
        check(got == (0, None), f"{table}: B can't delete A's row", got)
    else:
        got = attempt(B, remove, id=own)
        check(refused(got, RIGHT), f"{table}: cx_app can't delete rows at all", got)
    return lines


# each check is a transaction of its own that is rolled back, so tables can't
# get in each other's way
with ThreadPoolExecutor(4) as pool:
    for lines in pool.map(probe, tables):
        print("\n".join(lines), flush=True)

# the two the general checks don't reach
with system_session() as db:
    org = db.execute(text("select organisation_id from submissions where id::text = :id"), {"id": rows["submissions", B]}).scalar()
    check(org == B, "submissions: the trigger filled in the form's organisation", org)
got = attempt(B, "insert into submissions (form_id, organisation_id) values (:f, :o) returning organisation_id",
              f=int(rows["forms", B]), o=A)
check(got == (B, None), "submissions: naming A in the insert still files it under B", got)
got = attempt(B, "insert into file_limits (organisation_id, purpose) values (null, 'rls_probe')")
check(got[1] is not None and POLICY in got[1], "file_limits: B can't set the platform's default", got)
for table in ("processed_events", "failed_jobs", "alembic_version"):
    got = attempt(B, f"select count(*) from public.{table}")
    check(got[1] is not None and RIGHT in got[1], f"{table}: cx_app can't read it at all", got)
print("done")
PYEOF
code=$?
grep -E "^  (ok|FAIL)" "$TMP/probe.log"
grep -oE "^  (ok|FAIL)" "$TMP/probe.log" | tr -d ' ' > "$TMP/tally.probe"
if ! grep -q "^done" "$TMP/probe.log"; then bad "the probe stopped early (exit $code) :: $(tail -3 "$TMP/probe.log" | head -c 600)"; fi

checks=$(cat "$TMP"/tally.* | wc -l); fails=$(cat "$TMP"/tally.* | grep -c FAIL)
echo "$fails finding(s) in $checks checks"
[ "$fails" = 0 ]
