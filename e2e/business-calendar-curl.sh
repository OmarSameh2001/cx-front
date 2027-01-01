#!/usr/bin/env bash
# The business calendar (T3.6.1) and working_days_between (T3.6.2) with plain
# curl, against the real database and an API signed in as cx_app and cx_system.
# Needs the 4b5c6d7e8f9a (business_calendars) and 0b1c2d3e4f5a (a unit's own,
# E4.2a) migrations.
#
# Two organisations. First the endpoint: the defaults, who reads and who
# writes, several first saves at once, every rule about what a calendar may
# hold, what the audit log keeps, and that neither organisation sees or changes
# the other's. Then the same dates are sent to the same workflow in both, whose
# conditions count working days: each counts on its own calendar. Last a unit
# of A with its own calendar: who reads and writes it, and that a response's
# deadline and working days go by its unit's, an anonymous one's never.
#
# BEWARE: a tick isn't limited to these two organisations. It handles the
# pending events and due workflows of EVERY organisation in this shared
# database, as the deployed API's own tick does each minute, with this version
# of the code. See workflow-engine-curl.sh, which this shares its first part
# with, also for why a response is sent again when another API took its event.
#
# Needs both roles' URLs: from cx-api/db-roles/.env (scripts.py db:roles) if
# it's there, or else from cx-api/.env. Needs JOBS_CRON_SECRET (cx-api/.env)
# and Redis. Starts its own cx-api on $PORT (default 8034), stopped at the end.
# Writes: the two organisations of the isolation fixture (tag bizcal) and
# everything in them, removed at the end (KEEP=1 keeps them). Only the audit
# log keeps its entries, as always.
#   Usage: bash e2e/business-calendar-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/business-calendar-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
PORT="${PORT:-8034}"
TRIES="${TRIES:-4}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=bizcal
IP="10.224.$((RANDOM % 250 + 1)).1"
CRON="${JOBS_CRON_SECRET:-$(grep -E '^JOBS_CRON_SECRET=' "$API_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r"')}"
API_PID=""; A_ORG=""; B_ORG=""

# js CODE [ARG...]: d is what comes in, process.argv.slice(1) the rest
js() { local code="$1"; shift; node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($code)" -- "$@"; }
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
  # a GET, and a PUT of the whole calendar, may be sent again when the
  # connection was lost: neither does more the second time
  if [ "$method" = GET ] || [[ "$method $path" == "PUT /business-calendar"* ]]; then
    if lost "$status" "${out##*$'\n'}" "$method $path"; then
      printf '  again %s %s: the connection was lost\n' "$method" "$path"
      out="$(curl "${args[@]}" "$@" "$API$path")"
    fi
  fi
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# lost CURL_STATUS CODE "METHOD PATH": worth one more try. Either curl got no
# answer, or the API's log says this very request failed because the database
# hung up. No other error is ever tried again.
lost() {
  [ "$1" != 0 ] && return 0
  [ "$2" = 500 ] || return 1
  sleep 1   # it's logged just after the answer
  awk -v request="$IP:0 - \"$3 HTTP/1.1\" 500" '
    index($0, request) { mine = 1; errors = hit = 0; next }
    /Exception in ASGI application/ { errors++ }
    mine && errors == 1 && /server closed the connection unexpectedly/ { hit = 1 }
    END { exit !hit }' "$TMP/api.log"
}
# counted in a file per process, as many checks run beside this shell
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
same() { if [ "$1" = "$2" ]; then pass "$3"; else bad "$3 :: got \"$(echo "$1" | head -c 300)\", wanted \"$(echo "$2" | head -c 300)\""; fi; }
need() { [ "$CODE" = "$1" ] || stop "$2 -> $CODE $BODY"; }
# spread N FUNC ITEM...: FUNC on every item, N at a time
spread() {
  local lanes="$1" func="$2" lane pid pids=(); shift 2
  for lane in $(seq 0 $((lanes-1))); do
    ( i=0; for item in "$@"; do [ $((i % lanes)) != "$lane" ] || "$func" "$item"; i=$((i+1)); done; true ) & pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid" || bad "a group of requests ended early"; done
}
api_py() { (cd "$API_DIR" && PYTHONUTF8=1 "$PY" "$@"); }
# What these two organisations' workflows left, and only while they are this
# script's fixture: an id of any other organisation matches nothing.
remove_workflows() { # remove_workflows A_ORG B_ORG
  [[ "$1" =~ ^[0-9]+$ && "$2" =~ ^[0-9]+$ ]] || return 1
  api_py - "$TAG" "$1" "$2" <<'PYEOF'
import sys
from sqlalchemy import bindparam, text
from db import system_session
from scripts import _e2e_isolation_names

tag, ids = sys.argv[1], [int(sys.argv[2]), int(sys.argv[3])]
own = "organisation_id IN :ids AND organisation_id IN (SELECT id FROM organisations WHERE name IN :names)"
with system_session() as db:
    # a workflow's versions and instances cascade; nothing else takes the events
    for table in ("workflows", "event_outbox"):
        statement = text(f"DELETE FROM {table} WHERE {own}").bindparams(
            bindparam("ids", expanding=True), bindparam("names", expanding=True))
        gone = db.execute(statement, {"ids": ids, "names": list(_e2e_isolation_names(tag).values())}).rowcount
        print(f"removed {gone} of {table}")
    db.commit()
PYEOF
}
remove_all() { # remove_all A_ORG B_ORG
  [ -z "$1" ] || remove_workflows "$1" "$2" || return 1
  api_py scripts.py e2e:isolation --remove --tag "$TAG"
}
cleanup() {
  local status=$? try gone=""
  if [ -n "$A_ORG" ]; then
    if [ "${KEEP:-}" = 1 ]; then
      echo "kept: remove them with  bash e2e/business-calendar-curl.sh remove $A_ORG $B_ORG"
    else
      for try in 1 2 3; do   # the network drops now and then
        remove_all "$A_ORG" "$B_ORG" > "$TMP/remove.log" 2>&1 && { gone=1; break; }
        sleep 3
      done
      if [ -z "$gone" ]; then
        # their admins' password is in git, so they mustn't stay unnoticed
        echo "  FAIL  the two test organisations are still in the database: $(tail -3 "$TMP/remove.log" | head -c 600)"
        echo "        bash e2e/business-calendar-curl.sh remove $A_ORG $B_ORG"
        status=1
      fi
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
  remove_all "${2:-}" "${3:-}"; status=$?; rm -rf "$TMP"; exit $status
fi
WHO="$(api_py -c "
from sqlalchemy import text
from db import engine, system_engine
for each in (engine, system_engine):
    with each.connect() as connection:
        print(connection.execute(text('select current_user')).scalar())
with system_engine.connect() as connection:
    print(connection.execute(text('''select count(*) = 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'business_calendars' and column_name = 'unit_id' ''')).scalar())" 2>"$TMP/who.log" | tr -d '\r' | tr '\n' ' ')"
[ "$WHO" = "cx_app cx_system True " ] \
  || stop "the API would sign in as '${WHO% }' (wanted cx_app and cx_system, with the 0b1c2d3e4f5a migration) :: $(tail -1 "$TMP/who.log" | head -c 300)"

[ -n "$CRON" ] || stop "no JOBS_CRON_SECRET in the environment or in cx-api/.env: the jobs can't be run"
# Jobs claim a Redis key per interval, which the deployed API shares: with a
# prefix of its own this API ticks when it's asked to.
export REDIS_KEY_PREFIX="$TAG-$$:" JOBS_RUNNER=inline
api_py -c "
import sys
from common.services.redis_client import get_redis
client = get_redis()
sys.exit(0 if client is not None and client.ping() else 1)" > "$TMP/redis.log" 2>&1 \
  || stop "Redis isn't configured or doesn't answer: a tick would run every job, purges included. Nothing was written"

echo "start the API and the fixture"
# whatever answers there already would be tested in place of this API
curl -s -o /dev/null --max-time 5 "$API/docs" && stop "something already answers at $API"
trap cleanup EXIT
(cd "$API_DIR" && exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
FIX="$(api_py scripts.py e2e:isolation --tag "$TAG" 2>"$TMP/fixture.log" | tail -1)"
A_ORG=$(echo "$FIX" | js d.A.org_id 2>/dev/null); B_ORG=$(echo "$FIX" | js d.B.org_id 2>/dev/null)
[[ "$A_ORG" =~ ^[0-9]+$ && "$B_ORG" =~ ^[0-9]+$ ]] || { A_ORG=""; stop "no fixture (after a KEEP=1 run, use 'remove' first) :: $(tail -3 "$TMP/fixture.log" | head -c 600)"; }
A_UNIT=$(echo "$FIX" | js d.A.unit_id); A_ADMIN=$(echo "$FIX" | js d.A.employee_id)
wait_for "$API/docs" 90
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in"
login B "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin signs in"
echo "  A is organisation $A_ORG, B is $B_ORG"

S=$(date +%s)
CAL=/business-calendar
DEFAULTS='{"timezone":"Africa/Cairo","weekend_days":[5,6],"work_start":"09:00","work_end":"17:00","holidays":[],"is_default":true}'
# what a calendar says, whatever the order of its keys
whole() { get "JSON.stringify([d.timezone,d.weekend_days,d.work_start,d.work_end,(d.holidays||[]).map(h=>[h.date,h.name]),d.is_default])" 2>/dev/null; }
whole_of() { BODY="$1" whole; }
changes_of() { # changes_of JAR ORG: BODY is the calendar_changed entries of its log
  call "$1" GET "/audit/events?entity_type=organisation&entity_id=$2&limit=200"
  BODY="$(echo "$BODY" | js "JSON.stringify((d.items||[]).filter(i=>i.action==='organisation.calendar_changed'))")"
}

# --- who reads and who writes ---------------------------------------------------------------

echo "nothing saved yet"
for who in A B; do call $who GET $CAL; expect 200 "$who reads its calendar"; same "$(whole)" "$(whole_of "$DEFAULTS")" "  the defaults, and it says so"; done

echo "who reads and who writes"
call A GET "/roles?limit=200"; need 200 "A's roles"
ROLES="$(get "(d.items||d).filter(r=>r.name!=='admin').map(r=>r.name+':'+r.id).join(' ')")"
hire() { # hire NAME:ROLE_ID ("none:" has no role)
  local name="${1%%:*}" role="${1#*:}"
  call A POST /employees "{\"first_name\":\"$name\",\"last_name\":\"Test\",\"username\":\"bc_${name}_$S\",\"email\":\"bc-$name-$S@example.com\",\"password\":\"secret123\",\"unit_id\":$A_UNIT${role:+,\"role_id\":$role}}"
  [ "$CODE" = 201 ] || { bad "A's employee ($name) -> $CODE $BODY"; return; }
  login "as_$name" "bc-$name-$S@example.com" secret123
  call "as_$name" GET $CAL; expect 200 "$name reads it"; truthy "d.timezone==='Africa/Cairo'" "  ($name) with what is in it"
  call "as_$name" PUT $CAL "$DEFAULTS"; refused 403 calendars.admin_only "$name can't change it"
}
[ -n "$ROLES" ] || bad "A has roles other than admin :: $BODY"
spread 4 hire $ROLES none:
call - GET $CAL; expect 401 "nobody signed in reads it"
call - PUT $CAL "$DEFAULTS"; expect 401 "nobody signed in changes it"
for method in POST PATCH; do call A $method $CAL "$DEFAULTS"; expect 405 "$method isn't there"; done
call A DELETE $CAL; expect 422 "DELETE without a unit"
call A GET $CAL; truthy "d.is_default===true" "it is still the default"

# --- the first save, several at once ----------------------------------------------------------

echo "four first saves at once"
first() { # first HOUR
  call B PUT $CAL "{\"timezone\":\"UTC\",\"weekend_days\":[7],\"work_start\":\"0$1:00\",\"work_end\":\"18:00\",\"holidays\":[]}"
  expect 200 "the one from 0$1:00"; truthy "d.work_start==='0$1:00'&&d.is_default===false" "  answered with its own"
}
spread 4 first 6 7 8 9
call B GET $CAL; truthy "/^0[6-9]:00\$/.test(d.work_start)&&d.timezone==='UTC'&&d.is_default===false" "one of them is what is kept"
changes_of B "$B_ORG"; truthy "d.length===4&&new Set(d.map(i=>i.data.work_start)).size===4" "each is in the log"
call A GET $CAL; same "$(whole)" "$(whole_of "$DEFAULTS")" "A still has the defaults"

# --- saving, and what the log keeps -------------------------------------------------------------

echo "saving"
NAME="رأس السنة $S"
A_CAL="{\"timezone\":\"Africa/Cairo\",\"weekend_days\":[6,5],\"work_start\":\"08:30\",\"work_end\":\"16:45\",\"holidays\":[{\"date\":\"2028-02-29\",\"name\":\"Leap $S\"},{\"date\":\"2027-01-07\",\"name\":\"$NAME\"},{\"date\":\"2026-12-31\"}]}"
A_KEPT="{\"timezone\":\"Africa/Cairo\",\"weekend_days\":[5,6],\"work_start\":\"08:30\",\"work_end\":\"16:45\",\"holidays\":[{\"date\":\"2026-12-31\",\"name\":\"\"},{\"date\":\"2027-01-07\",\"name\":\"$NAME\"},{\"date\":\"2028-02-29\",\"name\":\"Leap $S\"}],\"is_default\":false}"
A_WHOLE="$(whole_of "$A_KEPT")"
call A PUT $CAL "$A_CAL"; expect 200 "A saves its calendar"; same "$(whole)" "$A_WHOLE" "  the reply: days and dates in order"
call A GET $CAL; same "$(whole)" "$A_WHOLE" "  and the same when it is read back"
changes_of A "$A_ORG"
truthy "d.length===1&&d[0].actor_id===$A_ADMIN" "the log has it once, by A's admin"
truthy "(x=>x.timezone==='Africa/Cairo'&&x.weekend_days.join()==='5,6'&&x.work_start==='08:30'&&x.work_end==='16:45'&&x.holidays===3)(d[0].data)" "  with the hours and how many holidays"
truthy "!/رأس|Leap/.test(JSON.stringify(d))" "  and none of their names"

# --- what a calendar may hold ------------------------------------------------------------------

# One line for each: whom, what is wanted, what it is, the body. All of the
# refused ones go to A, whose calendar must stay as it is.
node - "$TMP" <<'JSEOF'
const fs = require("fs");
const base = { timezone: "Africa/Cairo", weekend_days: [5, 6], work_start: "09:00", work_end: "17:00", holidays: [] };
const no = (error, field, label, change) => [`${error} ${field}`, label, JSON.stringify({ ...base, ...change })];
const own = (code, label, change) => no(`calendars.${code}`, "-", label, change);
const bad = (field, label, change) => no("validation.invalid_request", field, label, change);
const day = (date, name) => ({ holidays: [name === undefined ? { date } : { date, name }] });
const many = (n) => Array.from({ length: n }, (_, i) => ({ date: new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10), name: `Day ${i}` }));
const refused = [
  own("unknown_timezone", "an unknown timezone", { timezone: "Mars/Olympus" }),
  own("unknown_timezone", "a timezone in lower case", { timezone: "africa/cairo" }),
  own("unknown_timezone", "a timezone in capitals", { timezone: "AFRICA/CAIRO" }),
  own("unknown_timezone", "a timezone with a space before it", { timezone: " Africa/Cairo" }),
  own("unknown_timezone", "an offset for a timezone", { timezone: "+02:00" }),
  own("unknown_timezone", "a path for a timezone", { timezone: "../../etc/passwd" }),
  bad("timezone", "an empty timezone", { timezone: "" }),
  bad("timezone", "no timezone (null)", { timezone: null }),
  bad("timezone", "a timezone of 65 characters", { timezone: "A".repeat(65) }),
  bad("weekend_days", "a weekend of all seven days", { weekend_days: [1, 2, 3, 4, 5, 6, 7] }),
  bad("weekend_days", "day 0", { weekend_days: [0, 6] }),
  bad("weekend_days", "day 8", { weekend_days: [5, 8] }),
  bad("weekend_days", "day -1", { weekend_days: [-1] }),
  bad("weekend_days", "half a day", { weekend_days: [5.5] }),
  bad("weekend_days", "a day by its name", { weekend_days: ["friday"] }),
  bad("weekend_days", "a day as null", { weekend_days: [null] }),
  bad("weekend_days", "a weekend that isn't a list", { weekend_days: 5 }),
  own("weekend_repeated", "a day twice", { weekend_days: [5, 5] }),
  own("hours_order", "a day that ends when it starts", { work_start: "09:00", work_end: "09:00" }),
  own("hours_order", "a day that ends before it starts (a night shift)", { work_start: "22:00", work_end: "06:00" }),
  bad("work_end", "24:00", { work_end: "24:00" }),
  bad("work_end", "17:60", { work_end: "17:60" }),
  bad("work_end", "17:00:30, with seconds", { work_end: "17:00:30" }),
  bad("work_end", "17:00 with a line break", { work_end: "17:00\n" }),
  bad("work_start", "9:00, without its zero", { work_start: "9:00" }),
  bad("work_start", "9 am", { work_start: "09:00 AM" }),
  bad("work_start", "Arabic digits", { work_start: "٠٩:٠٠" }),
  bad("work_start", "a number for a time", { work_start: 9 }),
  bad("work_start", "an empty time", { work_start: "" }),
  bad("holidays", "29 February in a year that has none", day("2027-02-29", "x")),
  bad("holidays", "30 February", day("2028-02-30", "x")),
  bad("holidays", "month 13", day("2027-13-01", "x")),
  bad("holidays", "a date the other way round", day("07/01/2027", "x")),
  bad("holidays", "a word for a date", day("soon", "x")),
  bad("holidays", "an empty date", day("", "x")),
  bad("holidays", "a date with a time", day("2027-01-07T10:30:00", "x")),
  bad("holidays", "a holiday without its date", { holidays: [{ name: "x" }] }),
  bad("holidays", "a holiday that is only a date", { holidays: ["2027-01-07"] }),
  bad("holidays", "a name of 121 characters", day("2027-01-07", "n".repeat(121))),
  bad("holidays", "an Arabic name of 121 characters", day("2027-01-07", "ع".repeat(121))),
  bad("holidays", "a name that is null", day("2027-01-07", null)),
  bad("holidays", "501 holidays", { holidays: many(501) }),
  bad("holidays", "holidays that are null", { holidays: null }),
  own("holiday_repeated", "a date twice, with two names", { holidays: [{ date: "2027-01-07", name: "One" }, { date: "2027-01-08" }, { date: "2027-01-07", name: "Two" }] }),
];
for (const field of Object.keys(base)) {
  const { [field]: _, ...rest } = base;
  refused.push([`validation.invalid_request ${field}`, `no ${field}`, JSON.stringify(rest)]);
}
// a NUL is found in the whole body, before any field
refused.push(["validation.invalid_request -", "a name with a NUL in it", JSON.stringify({ ...base, ...day("2027-01-07", "a\u0000b") })]);
for (const [label, body] of [["an empty body", "{}"], ["a list for a body", "[]"], ["null for a body", "null"], ["a body that isn't JSON", "{timezone"]])
  refused.push(["validation.invalid_request *", label, body]);

const kept = (label, change, wanted = {}) => {
  const all = { ...base, ...change, ...wanted, is_default: false };
  return [label, JSON.stringify({ ...base, ...change }), JSON.stringify(all)];
};
const accepted = [
  kept("no weekend at all", { weekend_days: [] }),
  kept("a weekend of six days, not in order", { weekend_days: [7, 1, 3, 2, 6, 5] }, { weekend_days: [1, 2, 3, 5, 6, 7] }),
  kept("a day from 00:00 to 23:59", { work_start: "00:00", work_end: "23:59" }),
  kept("a day of one minute", { work_start: "12:00", work_end: "12:01" }),
  kept("UTC", { timezone: "UTC" }),
  kept("a timezone of three parts", { timezone: "America/Argentina/Buenos_Aires" }),
  kept("29 February in a leap year", day("2028-02-29", "Leap")),
  kept("a name of 120 characters", day("2027-01-07", "n".repeat(120))),
  kept("an Arabic name of 120 characters", day("2027-01-07", "ع".repeat(120))),
  kept("an empty name", day("2027-01-07", "")),
  kept("a holiday without a name", day("2027-01-07"), day("2027-01-07", "")),
  kept("markup and emoji in a name, as they are", day("2027-01-07", "<b>عيد</b> \"🎉\" \\ '")),
  kept("holidays not in order", { holidays: [{ date: "2027-06-01", name: "c" }, { date: "2026-01-01", name: "a" }, { date: "2027-01-07", name: "b" }] },
    { holidays: [{ date: "2026-01-01", name: "a" }, { date: "2027-01-07", name: "b" }, { date: "2027-06-01", name: "c" }] }),
  kept("a holiday on a weekend", day("2027-01-08", "Friday")),
  kept("500 holidays, backwards", { holidays: many(500).reverse() }, { holidays: many(500) }),
];
refused.forEach(([want, label, body], i) => fs.writeFileSync(`${process.argv[2]}/no.${i}`, `${want}\n${label}\n${body}`));
accepted.forEach(([label, body, want], i) => fs.writeFileSync(`${process.argv[2]}/yes.${i}`, `${label}\n${body}\n${want}`));
fs.writeFileSync(`${process.argv[2]}/counts`, `${refused.length} ${accepted.length}\n`);
JSEOF
read -r NO YES < "$TMP/counts" || stop "the bodies weren't written"

echo "refused calendars"
refuse() { # refuse NUMBER
  local want label body got; { IFS= read -r want; IFS= read -r label; IFS= read -r body; } < "$TMP/no.$1"
  call A PUT $CAL "$body"
  got="$CODE $(get "d.error+' '+(Array.isArray(d.detail)?((l=>typeof l==='string'?l:'-')(d.detail[0].loc[1])):'-')" 2>/dev/null)"
  [[ "$want" == *" *" ]] && got="${got% *} *"
  if [ "$got" = "422 $want" ]; then pass "$got: $label"; else bad "$label :: got \"$got\", wanted \"422 $want\" :: $(echo "$BODY" | head -c 300)"; fi
}
spread 6 refuse $(seq 0 $((NO-1)))
call A PUT $CAL "${DEFAULTS/Africa\/Cairo/Mars\/Olympus}" -H 'Accept-Language: ar'; truthy '/[\u0600-\u06FF]/.test(d.detail)' "told so in Arabic too"
call A GET $CAL; same "$(whole)" "$A_WHOLE" "A's calendar is what it was"
changes_of A "$A_ORG"; truthy "d.length===1" "and its log has nothing new"

echo "accepted calendars"
for i in $(seq 0 $((YES-1))); do
  { IFS= read -r label; IFS= read -r body; IFS= read -r want; } < "$TMP/yes.$i"
  call B PUT $CAL "$body"; expect 200 "$label"; same "$(whole)" "$(whole_of "$want")" "  kept as it should be"
done
call B GET $CAL; same "$(whole)" "$(whole_of "$want")" "the last one is read back whole"
truthy "d.holidays.length===500" "  with all 500 holidays"

echo "values of another kind"
# refused, or else taken for what they plainly say: never for something else
other_kind() { # other_kind WHAT CHANGE [KEPT_AS]
  call B PUT $CAL "$(echo "$DEFAULTS" | js "JSON.stringify({...d,...$2})")"
  if [ "$CODE" = 422 ]; then pass "422 $1"
  elif [ "$CODE" = 200 ] && [ -n "${3:-}" ] && [ "$(get "!!($3)")" = true ]; then pass "200 $1: read as what it says"
  else bad "$CODE $1 was read as something else :: $(echo "$BODY" | head -c 300)"; fi
}
other_kind 'a day as a string, "5"' '{weekend_days:["5"]}' 'd.weekend_days.join()==="5"'
other_kind 'a day as 5.0' '{weekend_days:[5.0]}' 'd.weekend_days.join()==="5"'
other_kind 'a date with midnight' '{holidays:[{date:"2027-01-07T00:00:00",name:"x"}]}' 'd.holidays[0].date==="2027-01-07"'
other_kind 'a date without its dashes' '{holidays:[{date:"20270107",name:"x"}]}' 'd.holidays[0].date==="2027-01-07"'
other_kind 'true for a day' '{weekend_days:[true]}'
other_kind 'a number for a date' '{holidays:[{date:86400,name:"x"}]}'
call B PUT $CAL "$(sed -n 2p "$TMP/yes.$((YES-1))")"; need 200 "B's calendar again"

# --- one organisation and the other ------------------------------------------------------------

echo "one organisation and the other"
B_CAL='{"timezone":"Asia/Dubai","weekend_days":[6,7],"work_start":"10:00","work_end":"18:00","holidays":[{"date":"2027-01-04","name":"B only"},{"date":"2027-01-01","name":"B new year"}]'
call B PUT "$CAL?organisation_id=$A_ORG" "$B_CAL,\"organisation_id\":$A_ORG,\"id\":1,\"is_default\":true,\"surprise\":[1]}"
case "$CODE" in
  200) pass "200 A's id in the body and the query, and fields nobody knows: left out"; truthy "d.is_default===false&&!('organisation_id' in d)&&!('surprise' in d)" "  not in the reply either" ;;
  422) pass "422 A's id in the body, and fields nobody knows: refused" ;;
  *) bad "$CODE A's id in B's request :: $(echo "$BODY" | head -c 300)" ;;
esac
call A GET $CAL; same "$(whole)" "$A_WHOLE" "A's calendar is what it was"
call B PUT $CAL "$B_CAL}"; need 200 "B's calendar"
call B GET "$CAL?organisation_id=$A_ORG"; truthy "d.timezone==='Asia/Dubai'&&d.holidays.length===2&&!JSON.stringify(d).includes('$S')" "B asks for A's: it gets its own"
call A GET "$CAL?organisation_id=$B_ORG"; same "$(whole)" "$A_WHOLE" "A asks for B's: it gets its own"
changes_of A "$A_ORG"; truthy "d.length===1" "nothing of B's saves is in A's log"
changes_of B "$A_ORG"; truthy "d.length===0" "and B can't read A's"

echo "the database itself, as cx_app (rolled back)"
api_py - "$A_ORG" "$B_ORG" > "$TMP/probe.log" 2>&1 <<'PYEOF'
import sys
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
import models  # noqa: F401
from common.db_scope import enter_organisation
from db import SessionLocal, system_session

A, B = map(int, sys.argv[1:3])
T = "public.business_calendars"


def check(ok, what, got):
    print(f"  ok    {what}" if ok else f"  FAIL  {what} :: {got}", flush=True)


def attempt(organisation, sql, **params):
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


with system_session() as db:
    rows = db.execute(text(f"select organisation_id, count(*) from {T} where organisation_id in (:a, :b) group by 1"),
                      {"a": A, "b": B}).all()
check(sorted(map(tuple, rows)) == sorted([(A, 1), (B, 1)]), "one row for each, after all those saves", rows)
one = f"select count(*) from {T} where organisation_id = :o and unit_id is null"
for organisation, wanted, what in ((A, 1, "A reads its own row"), (B, 0, "B can't read A's"), (None, 0, "nothing with no organisation set")):
    got = attempt(organisation, one, o=A)
    check(got == (wanted, None), what, got)
got = attempt(B, f"update {T} set timezone = 'UTC' where organisation_id = :o", o=A)
check(got == (0, None), "B can't change A's", got)
got = attempt(B, f"delete from {T} where organisation_id = :o", o=A)
check(got[0] == 0 or (got[1] or "").startswith("permission denied"), "nor delete it", got)
add = (f"insert into {T} (organisation_id, timezone, weekend_days, work_start, work_end, holidays) "
       "values (:o, 'UTC', '[]', :s, :e, '[]')")
got = attempt(B, add, o=A, s="09:00", e="17:00")
check(got[1] is not None and "row-level security" in got[1], "nor add one for A", got)
got = attempt(A, f"update {T} set work_end = work_start where organisation_id = :o", o=A)
check(got[1] is not None and "ck_business_calendars_hours" in got[1], "a day that ends when it starts is refused here too", got)
print("done")
PYEOF
code=$?
grep -E "^  (ok|FAIL)" "$TMP/probe.log"
grep -oE "^  (ok|FAIL)" "$TMP/probe.log" | tr -d ' ' > "$TMP/tally.probe"
grep -q "^done" "$TMP/probe.log" || bad "the probe stopped early (exit $code) :: $(tail -3 "$TMP/probe.log" | head -c 600)"

# --- running the jobs --------------------------------------------------------------------------

# tick: runs the relay and the engine. Every other job is marked as just run,
# under this API's own Redis prefix.
tick() {
  local try ok=""
  for try in 1 2 3; do   # the network drops now and then
    api_py -c "
from common.services.redis_client import get_redis, key
from common.worker.registry import JOBS
r = get_redis()
for name in JOBS:
    if name in ('events.relay', 'workflows.run'): r.delete(key('jobs', 'due', name))
    else: r.set(key('jobs', 'due', name), '1', ex=600)" 2>"$TMP/redis.log" && { ok=1; break; }
    sleep 3
  done
  [ -n "$ok" ] || stop "Redis :: $(tail -2 "$TMP/redis.log")"
  local out; out="$(curl -s --max-time 120 -X POST -H "Authorization: Bearer $CRON" -w $'\n%{http_code}' "$API/internal/jobs/tick")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
  if [ "$CODE" != 200 ]; then bad "$CODE the tick :: $(echo "$BODY" | head -c 300)"
  elif [ "$(get "['events.relay','workflows.run'].every(n=>d.ran.some(j=>j.name===n&&j.ok))")" != true ]; then
    # a dropped connection fails a run and the next one goes on
    printf '  note  a job of this tick did not run or failed: %s\n' "$(get "JSON.stringify(d.ran.filter(j=>!j.ok))" | head -c 300)"
  fi
}
# events_of SUBMISSION...: BODY becomes {submission: ours | theirs | pending |
# failed | none} of the submitted event of each: ours means the workflow
# handler has run for it, theirs that it was done without it
events_of() {
  local try
  for try in 1 2 3; do
    BODY="$(api_py - "$@" <<'PYEOF' 2>>"$TMP/state.log" | tr -d '\r' | tail -1
import json
import sys
from sqlalchemy import bindparam, text
from db import system_session

ids = [int(i) for i in sys.argv[1:]]
with system_session() as db:
    rows = db.execute(text(
        "SELECT e.aggregate_id AS id, e.status, EXISTS (SELECT 1 FROM processed_events p "
        "  WHERE p.event_id = e.id AND p.handler = 'workflows.start') AS ours FROM event_outbox e "
        "WHERE e.event_type = 'submission.submitted' AND e.aggregate_type = 'submission' AND e.aggregate_id IN :ids"
    ).bindparams(bindparam("ids", expanding=True)), {"ids": ids}).all()
found = {r.id: "ours" if r.ours else {"done": "theirs"}.get(r.status, r.status) for r in rows}
print(json.dumps({i: found.get(i, "none") for i in ids}))
PYEOF
)"
    [ "${BODY:0:1}" = "{" ] && return 0
    sleep 3
  done
  stop "the events couldn't be read :: $(tail -2 "$TMP/state.log" | head -c 400)"
}

# --- working days, in a workflow -------------------------------------------------------------

echo "the workflow that counts working days, in both"
# "name from to|A: days|B: days". A: Friday and Saturday off, and 31 Dec, 7 Jan
# and 29 Feb 2028. B: Saturday and Sunday off, and 1 and 4 Jan. "-" isn't
# answered. 3 January 2027 is a Sunday.
CASES=(
  "weekend 2027-01-08 2027-01-09|0|1"
  "holiday-of-A 2027-01-07 2027-01-07|0|1"
  "holiday-of-B 2027-01-04 2027-01-04|1|0"
  "Sunday-to-Thursday 2027-01-03 2027-01-07|4|3"
  "exactly-three 2027-01-10 2027-01-12|3|2"
  "exactly-four 2027-01-11 2027-01-14|4|4"
  "over-the-year-end 2026-12-29 2027-01-05|5|4"
  "leap-day 2028-02-28 2028-03-01|2|3"
  "backwards 2027-01-14 2027-01-11|0|0"
  "no-last-day 2027-01-11 -|none|none"
  "no-first-day - 2027-01-11|none|none"
  "neither - -|none|none"
)
# One response holds the dates of every case, as each run of a workflow takes a
# while: from0, to0, from1... The trigger counts them all, and a message to
# the sender has a digit for each case after a 1: 9 is null. Then each of the
# three conditions counts one pair itself, and takes "over" above 3 days.
OVER=(3 4 5)   # Sunday-to-Thursday, exactly-three, exactly-four
# work_doc FORM [RULE]: with RULE for that of the first condition
work_doc() {
  node -e '
const [form, count, over, title, rule] = process.argv.slice(1);
const days = (i) => ({ working_days_between: [{ var: "q.from" + i }, { var: "q.to" + i }] });
const cases = Array.from({ length: +count }, (_, i) => i);
const field = (i) => ({ var: "fields.d" + i });
const digits = { "+": [10 ** cases.length, ...cases.map((i) => ({ "*": [{ if: [{ "==": [field(i), null] }, 9, field(i)] }, 10 ** (cases.length - 1 - i)] }))] };
const nodes = [
  { id: "t", type: "trigger", config: { form_id: +form, events: ["submission.submitted"], fields: Object.fromEntries(cases.map((i) => ["d" + i, days(i)])) } },
  { id: "tell", type: "notify", config: { recipients: [{ kind: "requester" }], template: "system.message", params: { title, body: digits } } },
  ...over.split(" ").map((i, n) => ({ id: "over" + i, type: "condition", config: { branches: [{ id: "over", label: "Over 3 days", when: rule && !n ? JSON.parse(rule) : { ">": [days(i), 3] } }] } })),
  { id: "e", type: "end", config: { outcome: "completed" } },
];
const links = [["t", "next", "tell"], ["tell", "next", nodes[2].id]];
nodes.slice(2, -1).forEach((n, i) => links.push([n.id, "over", nodes[i + 3].id], [n.id, "default", nodes[i + 3].id]));
console.log(JSON.stringify({ schema: "workflow/1.0", nodes, edges: links.map(([source, port, target], i) => ({ id: "e" + i, source, port, target })) }));
' "$1" "${#CASES[@]}" "${OVER[*]}" "Days $S" "${2:-}"
}
declare -A FORM WF SUB
FIELDS="$(node -e 'console.log(JSON.stringify(Array.from({length:+process.argv[1]*2},(_,n)=>{const key=(n%2?"to":"from")+(n>>1);return {key,question:key,type:"date",order:n,required:false}})))' "${#CASES[@]}")"
for who in A B; do
  call $who POST /forms "{\"name\":\"Dates $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"fields\":$FIELDS}"
  need 201 "$who's form"
  FORM[$who]=$(get d.id); echo "$BODY" > "$TMP/form.$who"
  call $who POST /workflows "{\"name\":\"Days $S\",\"document\":$(work_doc "${FORM[$who]}")}"; need 201 "$who's workflow"; WF[$who]=$(get d.id)
  call $who POST "/workflows/${WF[$who]}/publish" "" -H "If-Match: $(get d.draft_etag)"; expect 200 "$who publishes rules with working_days_between"
  need 200 "$who's workflow is live"
done

# send WHO: one response with every case's dates -> SUB[WHO]
send() {
  local who="$1" answers
  answers="$(js "JSON.stringify({answers:Object.fromEntries(process.argv.slice(1).flatMap((c,i)=>{const [,from,to]=c.split('|')[0].split(' ');
    return [['from'+i,from],['to'+i,to]]}).filter(([,v])=>v!=='-').map(([k,v])=>[d.fields.find(f=>f.key===k).id,v]))})" "${CASES[@]}" < "$TMP/form.$who")"
  call "$who" POST /submissions/start "{\"form_id\":${FORM[$who]}}"; need 201 "$who starts a response"
  SUB[$who]=$(get d.id)
  call "$who" POST "/submissions/${SUB[$who]}/submit" "$answers"; need 200 "$who sends the dates"
}
# count: sends a response in both and ticks until their runs have ended. One
# whose event an API of an older version took is sent again.
count() {
  local try i who todo="A B"
  for try in $(seq 1 "$TRIES"); do
    for who in $todo; do send $who; done
    for i in $(seq 1 8); do
      tick; events_of "${SUB[A]}" "${SUB[B]}"
      [ "$(get "Object.values(d).includes('pending')")" = true ] || break
      sleep 2   # another relay has it, or a backlog is before it
    done
    todo="$(for who in A B; do [ "$(get "d['${SUB[$who]}']")" = theirs ] && echo $who; done)"
    [ -n "$todo" ] || break
    echo "  note  another API, of an older version, took the event of" $todo "first. Sending it again ($try of $TRIES)"
  done
  for i in $(seq 1 8); do
    runs A; runs B
    [[ "$(run_of A)" == "not ended"* || "$(run_of B)" == "not ended"* ]] || break
    tick
  done
}
# runs WHO: $TMP/run.WHO is {node: port, status} of the last response's run, from
# the database: the admins sent these responses, and a sender isn't told by the
# API which way their own went (checked here too)
runs() {
  call "$1" GET "/audit/events?entity_type=workflow_instance&limit=200"
  [ "$(get "(d.items||[]).some(i=>i.data&&i.data.submission_id===${SUB[$1]}&&('port' in i.data||'branch_index' in i.data)&&i.data.node_type==='condition')")" = false ] \
    || bad "the log tells $1 which way their own response went"
  api_py - "${SUB[$1]}" <<'PYEOF' 2>>"$TMP/state.log" | tr -d '\r' | tail -1 > "$TMP/run.$1"
import json
import sys
from sqlalchemy import text
from db import system_session

run = {}
with system_session() as db:
    for action, data in db.execute(text(
        "SELECT a.action, a.data FROM audit_events a JOIN workflow_instances i ON i.id = a.entity_id "
        "AND i.organisation_id = a.organisation_id WHERE a.entity_type = 'workflow_instance' AND i.submission_id = :s ORDER BY a.id"
    ), {"s": int(sys.argv[1])}):
        if action == "workflow.step":
            run[data["node"]] = data.get("port")
        elif action == "workflow.instance_finished":
            run["status"] = "finished"
        elif action == "workflow.instance_failed":
            run["status"] = f"failed {data.get('error')}"
print(json.dumps(run))
PYEOF
}
run_of() { js "(d.status||'not ended')+' '+process.argv.slice(1).map(i=>d['over'+i]).join(' ')" "${OVER[@]}" < "$TMP/run.$1"; }
# counted WHO WANTED...: the digits of the newest message, a check for each case
counted() {
  local who="$1" digits i want; shift
  call "$who" GET "/notifications?limit=20"
  digits="$(get "((d.items||[]).find(n=>n.title==='Days $S')||{body:'no message'}).body")"
  if [[ ! "$digits" =~ ^1[0-9]{${#CASES[@]}}$ ]]; then bad "$who's message has a digit for each case :: got \"$digits\""; return; fi
  for i in "${!CASES[@]}"; do
    want="$1"; shift; [ "$want" = none ] && want=9
    local dates="${CASES[i]%%|*}"; same "${digits:i+1:1}" "$want" "$who, ${dates/ /: }: $([ "$want" = 9 ] && echo 'no number' || echo "$want")"
  done
}
column() { local each; for each in "${CASES[@]}"; do echo "$each" | cut -d'|' -f"$1"; done; }
count
counted A $(column 2); counted B $(column 3)
same "$(run_of A)" "finished over default over" "A's conditions: 4 days is over 3, 3 is not, 4 is"
same "$(run_of B)" "finished default default over" "B's, on the same dates: 3 is not, 2 is not, 4 is"

echo "a calendar changed since"
call A PUT $CAL '{"timezone":"Africa/Cairo","weekend_days":[],"work_start":"09:00","work_end":"17:00","holidays":[]}'; need 200 "A has no weekend and no holidays now"
count
counted A 2 1 1 5 3 4 8 3 0 none none none; counted B $(column 3)
same "$(run_of A)" "finished over default over" "A's conditions"

# --- a unit's own calendar (E4.2a) -----------------------------------------------------------------

echo "a unit's own calendar"
new_unit() { # new_unit WHAT NAME [PARENT] -> the id in BODY
  call A POST /units "{\"name\":\"$2 $S\",\"organisation_id\":$A_ORG${3:+,\"parent_unit_id\":$3}}"; need 201 "A's unit $1"
}
# under the admin's own unit, and in a new token: only then may they add people to it
new_unit own "Own" "$A_UNIT"; U=$(get d.id)
new_unit child "Child" "$U"; CHILD=$(get d.id)
B_UNIT=$(echo "$FIX" | js d.B.unit_id)
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in again"
# a member of the unit, who sends, and one of the fixture's unit, who approves
member() { # member JAR UNIT
  local role="${ROLES%% *}"; role="${role#*:}"
  call A POST /employees "{\"first_name\":\"$1\",\"last_name\":\"Test\",\"username\":\"bc_$1_$S\",\"email\":\"bc-$1-$S@example.com\",\"password\":\"secret123\",\"unit_id\":$2${role:+,\"role_id\":$role}}"
  need 201 "A's employee $1"; MEMBER_ID=$(get d.id)
  login "$1" "bc-$1-$S@example.com" secret123; need 200 "$1 signs in"
}
member inunit "$U"; member boss "$A_UNIT"; BOSS=$MEMBER_ID
call A PUT $CAL "$A_CAL"; need 200 "A's own calendar again"
ORG_WHOLE="$(whole)"
# every day of the week, round the clock: nothing like the organisation's
U_CAL='{"timezone":"UTC","weekend_days":[],"work_start":"00:00","work_end":"23:59","holidays":[]}'

call A GET "$CAL?unit_id=$U"; expect 200 "a unit with none of its own"
same "$(whole)" "$ORG_WHOLE" "  takes the organisation's"; truthy "d.inherited===true&&d.unit_id===$U" "  and says so"
changes_of A "$A_ORG"; ORG_CHANGES=$(get d.length)
first_of_unit() { call A PUT "$CAL?unit_id=$U" "$U_CAL"; expect 200 "a first save of the unit's, one of four at once"; }
spread 4 first_of_unit 1 2 3 4
call A GET "$CAL?unit_id=$U"; truthy "d.inherited===false&&d.timezone==='UTC'&&d.weekend_days.length===0" "the unit has its own"
U_WHOLE="$(whole)"
call A GET $CAL; same "$(whole)" "$ORG_WHOLE" "the organisation's is what it was"
truthy "d.unit_id===null&&d.inherited===false" "  and is no unit's"
changes_of A "$A_ORG"; truthy "d.length===$ORG_CHANGES" "a unit's save isn't logged as the organisation's"
call A GET "$CAL?unit_id=$CHILD"; same "$(whole)" "$ORG_WHOLE" "the unit under it takes the organisation's, not its parent's"
call A GET "$CAL/units"; expect 200 "A lists the units with their own"
truthy "d.length===1&&d[0].id===$U&&d[0].name==='Own $S'" "  only that one"
call A GET "/audit/events?entity_type=unit&entity_id=$U&limit=200"
truthy "d.items.filter(i=>i.action==='unit.calendar_changed').length===4" "each save is logged against the unit"

echo "who reads a unit's"
call inunit GET "$CAL?unit_id=$U"; expect 200 "a member reads their unit's"; same "$(whole)" "$U_WHOLE" "  as it is"
call inunit GET "$CAL?unit_id=999999999"; refused 404 units.not_found "a unit there isn't"
NONE="$BODY"
for other in "$CHILD" "$A_UNIT" "$B_UNIT"; do
  call inunit GET "$CAL?unit_id=$other"; refused 404 units.not_found "a member, another unit ($other)"; same "$BODY" "$NONE" "  reads like one there isn't"
done
call inunit PUT "$CAL?unit_id=$U" "$U_CAL"; refused 403 calendars.admin_only "a member can't change their unit's"
call inunit DELETE "$CAL?unit_id=$U"; refused 403 calendars.admin_only "nor remove it"
call inunit GET "$CAL/units"; refused 403 calendars.admin_only "nor list them"
call - GET "$CAL?unit_id=$U"; expect 401 "nobody signed in reads it"
call - DELETE "$CAL?unit_id=$U"; expect 401 "nor removes it"
call - GET "$CAL/units"; expect 401 "nor lists them"
call B GET "$CAL?unit_id=$U"; refused 404 units.not_found "B's admin reads A's unit"; same "$BODY" "$NONE" "  like one there isn't"
call B PUT "$CAL?unit_id=$U" "$B_CAL}"; refused 404 units.not_found "B's admin writes it"
call B DELETE "$CAL?unit_id=$U"; refused 404 units.not_found "B's admin removes it"
call A GET "$CAL?unit_id=$B_UNIT"; refused 404 units.not_found "A's admin reads B's unit"
call B GET "$CAL/units"; truthy "d.length===0" "B's list has nothing of A's"
call A GET "$CAL?unit_id=$U"; same "$(whole)" "$U_WHOLE" "A's unit kept its own through all that"
call A DELETE "$CAL"; expect 422 "the organisation's can't be removed"

echo "the database itself: a unit's row (rolled back)"
api_py - "$A_ORG" "$B_ORG" "$U" > "$TMP/probe2.log" 2>&1 <<'PYEOF'
import sys
from sqlalchemy import text
from common.db_scope import enter_organisation
from db import SessionLocal

A, B, U = map(int, sys.argv[1:4])
for organisation, wanted, what in ((B, 0, "B can't delete A's unit's row"), (None, 0, "nor can no organisation"),
                                   (A, 1, "A can, as the API does")):
    with SessionLocal() as db:
        if organisation is not None:
            enter_organisation(db, organisation)
        got = db.execute(text("delete from public.business_calendars where unit_id = :u"), {"u": U}).rowcount
        db.rollback()
    print(f"  ok    {what}" if got == wanted else f"  FAIL  {what} :: {got}")
print("done")
PYEOF
code=$?
grep -E "^  (ok|FAIL)" "$TMP/probe2.log"
grep -oE "^  (ok|FAIL)" "$TMP/probe2.log" | tr -d ' ' > "$TMP/tally.probe2"
grep -q "^done" "$TMP/probe2.log" || bad "the probe stopped early (exit $code) :: $(tail -3 "$TMP/probe2.log" | head -c 600)"

# --- a unit's calendar, in a workflow ---------------------------------------------------------------

echo "deadlines and working days by unit"
# 3 to 9 January 2027, Sunday to Saturday: 5 working days for the organisation
# (7 January, a holiday of its own, leaves 4), 7 for the unit. Above 5 days the
# run asks at "long", else at "short": 48 business hours either way.
unit_doc() { # unit_doc FORM
  node -e '
const [form, boss] = process.argv.slice(1);
const ask = (id) => ({ id, type: "approval", name: "Ask " + id, config: { approvers: [{ kind: "employee", employee_id: +boss }],
  channels: ["in_app"], deadline: { amount: 48, unit: "hours", clock: "business", remind_at_percent: null } } });
const nodes = [
  { id: "t", type: "trigger", config: { form_id: +form, events: ["submission.submitted"] } },
  { id: "c", type: "condition", config: { branches: [{ id: "long", label: "Over 5", when: { ">": [{ working_days_between: [{ var: "q.from" }, { var: "q.to" }] }, 5] } }] } },
  ask("long"), ask("short"), { id: "e", type: "end", config: { outcome: "completed" } },
];
const links = [["t", "next", "c"], ["c", "long", "long"], ["c", "default", "short"]];
for (const id of ["long", "short"]) links.push([id, "approved", "e"], [id, "rejected", "e"]);
console.log(JSON.stringify({ schema: "workflow/1.0", nodes, edges: links.map(([source, port, target], i) => ({ id: "e" + i, source, port, target })) }));
' "$1" "$BOSS"
}
SPAN_FIELDS='[{"key":"from","question":"from","type":"date","order":0,"required":true},{"key":"to","question":"to","type":"date","order":1,"required":true}]'
declare -A SPAN
for kind in named anonymous; do
  extra=""; [ $kind = anonymous ] && extra=',"settings":{"anonymous":true}'
  call A POST /forms "{\"name\":\"Span $kind $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"fields\":$SPAN_FIELDS$extra}"
  need 201 "A's $kind form"; SPAN[$kind]=$(get d.id); echo "$BODY" > "$TMP/span.$kind"
  call A POST /workflows "{\"name\":\"Span $kind $S\",\"document\":$(unit_doc "${SPAN[$kind]}")}"; need 201 "A's $kind workflow"
  call A POST "/workflows/$(get d.id)/publish" "" -H "If-Match: $(get d.draft_etag)"; expect 200 "A publishes it ($kind)"
done
# asked JAR KIND: sends a response and waits for its task -> "node calendar",
# the calendar being the one whose 48 business hours give the task's deadline
asked() {
  local jar="$1" kind="$2" answers sub got try
  answers="$(js "JSON.stringify({answers:{[d.fields.find(f=>f.key==='from').id]:'2027-01-03',[d.fields.find(f=>f.key==='to').id]:'2027-01-09'}})" < "$TMP/span.$kind")"
  call "$jar" POST /submissions/start "{\"form_id\":${SPAN[$kind]}}"; need 201 "$jar starts a response"
  sub=$(get d.id)
  call "$jar" POST "/submissions/$sub/submit" "$answers"; need 200 "$jar sends it"
  for try in 1 2 3 4 5 6 7 8; do
    tick
    got="$(api_py - "$sub" "$A_CAL" "$U_CAL" <<'PYEOF' 2>>"$TMP/state.log" | tr -d '\r' | tail -1
import json
import sys
from datetime import date, time
from sqlalchemy import text
from common.services import business_time as bt
from db import system_session

with system_session() as db:
    row = db.execute(text(
        "SELECT t.node_id, t.opened_at, t.due_at FROM workflow_tasks t JOIN workflow_instances i ON i.id = t.instance_id "
        "WHERE i.submission_id = :s"), {"s": int(sys.argv[1])}).first()
if row is None:
    raise SystemExit
found = []
for name, written in (("organisation", sys.argv[2]), ("unit", sys.argv[3])):
    c = json.loads(written)
    calendar = bt.Calendar(
        c["timezone"], frozenset(c["weekend_days"]), time.fromisoformat(c["work_start"]),
        time.fromisoformat(c["work_end"]), frozenset(date.fromisoformat(h["date"]) for h in c["holidays"]))
    if bt.add_business_time(calendar, row.opened_at, 48, "hours") == row.due_at:
        found.append(name)
print(row.node_id, "+".join(found) or f"neither({row.due_at})")
PYEOF
)"
    [ -n "$got" ] && break
    sleep 2
  done
  ASKED="$got"
}
asked inunit named; same "$ASKED" "long unit" "a response of the unit: its working days and its deadline"
asked A named; same "$ASKED" "short organisation" "one of a unit without its own: the organisation's"
asked inunit anonymous; same "$ASKED" "short organisation" "an anonymous one: never the sender's unit's"

echo "back to the organisation's"
call A DELETE "$CAL?unit_id=$U"; expect 200 "A returns the unit to the organisation's"
same "$(whole)" "$ORG_WHOLE" "  answered with it"; truthy "d.inherited===true&&d.unit_id===$U" "  inherited"
call A DELETE "$CAL?unit_id=$U"; expect 200 "once more"
call A GET "/audit/events?entity_type=unit&entity_id=$U&limit=200"
truthy "d.items.filter(i=>i.action==='unit.calendar_removed').length===1" "removed once in the log"
call A GET "$CAL/units"; truthy "d.length===0" "no unit has its own now"
asked inunit named; same "$ASKED" "short organisation" "the unit's responses count with the organisation's again"

# --- rules that can't be published ----------------------------------------------------------------

echo "rules that can't be published"
for rule in '{"working_days_between":[{"var":"q.from"}]}' '{"working_days_between":[]}' \
            '{"working_days_between":[{"var":"q.from"},{"var":"q.to"},1]}'; do
  call A POST /workflows "{\"name\":\"Bad $S\",\"document\":$(work_doc "${FORM[A]}" "{\">\":[$rule,3]}")}"
  refused 422 validation.invalid_request "not even saved: $rule"
done
unreadable() { # unreadable PATH
  call A POST /workflows "{\"name\":\"Bad $1 $S\",\"document\":$(work_doc "${FORM[A]}" "{\"==\":[{\"var\":\"$1\"},5]}")}"
  [ "$CODE" = 201 ] || { bad "$CODE a draft that reads \"$1\" is saved :: $(echo "$BODY" | head -c 300)"; return; }
  local id; id=$(get d.id)
  call A POST "/workflows/$id/publish" "" -H "If-Match: $(get d.draft_etag)"
  refused 422 workflows.not_publishable "a rule that reads \"$1\""
  truthy "JSON.stringify(d).includes('rule_unknown_reference')" "  ($1) because a workflow doesn't have that"
}
spread 2 unreadable calendar calendar.weekend calendar.holidays.0

errors=$(grep -c "Exception in ASGI application" "$TMP/api.log")
again=$(grep -c "server closed the connection unexpectedly" "$TMP/api.log")
[ "$errors" -le "$again" ] && pass "no request ended in a server error of its own" || bad "$errors request(s) ended in a server error :: $(grep -A40 'Exception in ASGI application' "$TMP/api.log" | grep -E '^[A-Za-z_.]+(Error|Exception)' | sort | uniq -c | head -5)"

checks=$(cat "$TMP"/tally.* | wc -l); fails=$(cat "$TMP"/tally.* | grep -c FAIL)
echo "$fails finding(s) in $checks checks"
[ "$fails" = 0 ]
