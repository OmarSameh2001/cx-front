#!/usr/bin/env bash
# What the workflow screens read and send (E3.7) with plain curl, against the
# real database and storage and an API signed in as cx_app and cx_system. Needs
# the E3.6 migration (4b5c6d7e8f9a); E3.7 has none.
#
# Two throwaway organisations. In A, people answer five forms and are asked by
# their workflows: two in turn, anyone with a role, one whose task is given to
# somebody else, an anonymous vote, a return to the sender, and a leave
# request. The sections, in the order they run:
#    1-3  B against A's workflow, A's form, and A's ids in a workflow of its own
#    4-5  B against A's task and A's file
#    6    in A: no permission, workflows:update only, workflows:read only
#    7-8  who opens a task and its file, and workflows:publish on its own
#    9    an anonymous response: nobody can tell who sent it, nor that they tried
#         to approve it
#    10   a form made anonymous after a response was sent, returned and sent again
#    11   returns_on_reject, and the way back to the sender (it runs before 10)
#    12   published_by_name, and a form's questions without the answer key
#    13   rules that aren't finished: saved, but not published
#    14   the leave workflow as the builder writes it, with a weekend in the dates
#    15   the worker's health, for people and for a monitor, and its alert
#
# "note" lines are not findings.
#
# BEWARE: a tick isn't limited to these two organisations. It handles the
# pending events, due workflows and (section 15 only) due deadlines of EVERY
# organisation in this shared database, as the deployed API's own tick does each
# minute. See workflow-engine-curl.sh, also for why a response is sent again
# when another API took its event. Deliveries, purges and cleanups never run
# here, and EMAIL_PROVIDERS=log: the alert of section 15 is written to this API's
# log for every platform admin, and sent to none. Its workflows tell people in the
# app only, so they leave no email for the deployed API to send.
#
# Needs both roles' URLs: from cx-api/db-roles/.env (scripts.py db:roles) if
# it's there, or else from cx-api/.env. Needs JOBS_CRON_SECRET, S3_* and Redis.
# Starts its own cx-api on $PORT (default 8038) and stops it at the end.
# Writes: the two organisations of the isolation fixture (tag wfscreens) and
# everything in them. One employee of A is a platform admin during the run, with
# a password made up for it. All of it goes at the end, also after a failure or Ctrl-C, and
# is then looked for again: rows, stored files, and the Redis keys of this
# run's own prefix (KEEP=1 keeps the organisations). What a killed run left goes
# when the next one starts. Only the audit log keeps its entries, as always:
# the database lets nobody delete them.
#   Usage: bash e2e/workflow-screens-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/workflow-screens-curl.sh remove    after a KEEP=1 run
set -u
export WORKFLOW_CHECKS_PER_MINUTE=1000 WORKFLOW_SIMULATIONS_PER_MINUTE=1000 IMPORTS_PER_MINUTE=1000  # one admin does it all
PORT="${PORT:-8038}"
TRIES="${TRIES:-4}"
SELF=workflow-screens-curl.sh
TAG=wfscreens
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
# the stored files of a run, kept until each of them is seen to be gone: once
# their rows are deleted, nothing else knows them
LEFT_BEHIND="${TMPDIR:-/tmp}/cx-$TAG-left.json"
PASSWORD='Password123!'
THIRD=$((RANDOM % 250 + 1))
IP="10.227.$THIRD.1"
CRON="${JOBS_CRON_SECRET:-$(grep -E '^JOBS_CRON_SECRET=' "$API_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r"')}"
API_PID=""; CREATED=""
NOBODY=999999999   # an id that isn't there
declare -A SUB     # SUB[files]: a response

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
get() { printf '%s' "$BODY" | js "$1"; }
keep() { printf '%s\n' "$2" > "$TMP/id.$1"; }
had() { cat "$TMP/id.$1" 2>/dev/null; }
# the address somebody calls from: two people have one of their own
address() { cat "$TMP/ip.$1" 2>/dev/null || echo "$IP"; }
login() { # login JAR EMAIL [PASSWORD]
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -H "X-Forwarded-For: $(address "$1")" -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"${3:-$PASSWORD}\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# call JAR METHOD PATH [JSON] [extra curl args...]; JAR "-" is nobody signed in
call() {
  local jar="$1" method="$2" path="$3" body="$TMP/body.$BASHPID" ip; shift 3
  ip="$(address "$jar")"
  local args=(-s -X "$method" -w $'\n%{http_code}' -H "X-Forwarded-For: $ip")
  [ "$jar" != - ] && args+=(-b "$TMP/$jar")
  if [ $# -ge 1 ] && [ -n "$1" ]; then
    printf '%s' "$1" > "$body"
    args+=(-H 'Content-Type: application/json' --data-binary "@$body")
  fi
  [ $# -ge 1 ] && shift
  local out status try
  for try in 1 2 3; do
    out="$(curl "${args[@]}" "$@" "$API$path")"; status=$?
    [ "$try" -lt 3 ] && lost "$status" "${out##*$'\n'}" "$method" "$path" "$ip" || break
    printf '  again %s %s: the connection was lost\n' "$method" "$path"
  done
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# lost CURL_STATUS CODE METHOD PATH IP: a request worth one more try. Either a
# GET got no answer at all, or the API's log says that this very request failed
# because the database hung up, which undid what it had written. No other error
# is ever tried again.
lost() {
  if [ "$1" != 0 ]; then [ "$3" = GET ]; return; fi
  [ "$2" = 500 ] || return 1
  sleep 1   # it's logged just after the answer
  awk -v request="$5:0 - \"$3 $4 HTTP/1.1\" 500" '
    index($0, request) { mine = 1; errors = hit = 0; next }
    /Exception in ASGI application/ { errors++ }
    mine && errors == 1 && /server closed the connection unexpectedly/ { hit = 1 }
    END { exit !hit }' "$TMP/api.log" || return 1
  echo lost >> "$TMP/lost.$BASHPID"
}
# counted in a file per process, as some checks run beside this shell
pass() { echo ok >> "$TMP/tally.$BASHPID"; printf '  ok    %s\n' "$1"; }
bad() { echo FAIL >> "$TMP/tally.$BASHPID"; printf '  FAIL  %s\n' "$1"; }
note() { printf '  note  %s\n' "$1"; }
stop() { echo "setup failed: $1"; exit 2; }
expect() { # expect STATUS WHAT
  if [ "$CODE" = "$1" ]; then pass "$CODE $2"
  else bad "$CODE (wanted $1) $2 :: $(printf '%s' "$BODY" | head -c 300)"; fi
}
refused() { # refused STATUS ERROR_CODE WHAT
  if [ "$CODE" = "$1" ] && [ "$(get d.error 2>/dev/null)" = "$2" ]; then pass "$CODE $2: $3"
  else bad "$CODE (wanted $1 $2) $3 :: $(printf '%s' "$BODY" | head -c 300)"; fi
}
truthy() {
  if [ "$(printf '%s' "$BODY" | js "!!($1)" 2>/dev/null)" = true ]; then pass "$2"
  else bad "$2 :: $(printf '%s' "$BODY" | head -c 500)"; fi
}
same() { if [ "$1" = "$2" ]; then pass "$3"; else bad "$3 :: got \"$(printf '%s' "$1" | head -c 300)\", wanted \"$(printf '%s' "$2" | head -c 300)\""; fi; }
need() { [ "$CODE" = "$1" ] || stop "$2 -> $CODE $(printf '%s' "$BODY" | head -c 500)"; }
# found WORDS: the first place in BODY with one of them (a|b|c, any case); false when there is none
found() { printf '%s' "$BODY" | tr '\r\n' '  ' | grep -aoiE ".{0,60}($1).{0,60}" | head -1 | grep .; }
without() { # without WORDS WHAT: searches the whole answer
  local at
  if [ -z "$BODY" ]; then bad "$2 :: no answer to search"
  elif at="$(found "$1")"; then bad "$2 :: ...$at..."; else pass "$2"; fi
}
# sweep JAR WORDS "STATUS PATH"...: each GET answers so, with none of the words
# anywhere in what it says, a refusal too
sweep() {
  local jar="$1" words="$2" line at; shift 2
  for line in "$@"; do
    call "$jar" GET "${line#* }"
    if [ "$CODE" != "${line%% *}" ]; then bad "$CODE (wanted ${line%% *}) $jar: ${line#* } :: $(printf '%s' "$BODY" | head -c 300)"
    elif at="$(found "$words")"; then bad "$jar: ${line#* } names them :: ...$at..."
    else pass "$CODE $jar: ${line#* } names nobody it shouldn't"; fi
  done
}
# as_unknown JAR METHOD PATH ID [JSON] [extra curl args...]: with ID in place of
# the @, a 404, and to the letter what an id that isn't there gets
as_unknown() {
  local jar="$1" method="$2" path="$3" id="$4"; shift 4
  call "$jar" "$method" "${path//@/$id}" "$@"
  local code="$CODE" body="$BODY"
  call "$jar" "$method" "${path//@/$NOBODY}" "$@"
  if [ "$code" = 404 ] && [ "$CODE" = 404 ] && [ -n "$body" ] && [ "$body" = "$BODY" ]; then
    pass "404 $jar: $method $path, as for an id that isn't there"
  else bad "$code $jar: $method $path (an id that isn't there: $CODE) :: $(printf '%s' "$body" | head -c 200) / $(printf '%s' "$BODY" | head -c 200)"; fi
}
api_py() { (cd "$API_DIR" && PYTHONUTF8=1 "$PY" "$@"); }
# together COMMAND...: at the same time. A failed setup in one stops the run
together() {
  local command pid pids=() failed=0
  for command in "$@"; do ( eval "$command"; true ) & pids+=($!); done
  for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
  [ "$failed" = 0 ] || exit 2
}

# --- removing it all -------------------------------------------------------------------------

# Everything goes by the names of this tag's two organisations, so that nothing
# of another organisation can match, whatever happened before.
remove_once() {
  # the failed jobs of this very API, by the run ids in its log: they belong to no organisation
  grep -aoE 'inline-[0-9a-f-]{36}\] failed for good' "$TMP/api.log" 2>/dev/null | cut -d']' -f1 | sort -u > "$TMP/failed.ids"
  api_py - "$TAG" "$LEFT_BEHIND" "$TMP/failed.ids" <<'PYEOF' || return 1
import json
import os
import sys

from sqlalchemy import bindparam, text

import models  # noqa: F401
from db import system_session
from modules.files import service as files
from scripts import _e2e_isolation_names

tag, path, failed = sys.argv[1:4]
assert tag.isalnum()
kept = json.load(open(path)) if os.path.exists(path) else {"ids": [], "objects": []}
with system_session() as db:
    names = {"names": list(_e2e_isolation_names(tag).values())}
    ids = list(db.scalars(text("SELECT id FROM organisations WHERE name IN :names").bindparams(
        bindparam("names", expanding=True)), names))
    if ids:
        stored = [[o.provider, o.key, o.content_type] for o in files.stored_objects_of_organisations(db, ids)]
        kept = {"ids": sorted({*kept["ids"], *ids}),
                "objects": kept["objects"] + [o for o in stored if o not in kept["objects"]]}
        with open(path, "w") as file:
            json.dump(kept, file)
        run = lambda sql: db.execute(text(sql).bindparams(bindparam("ids", expanding=True)), {"ids": ids}).rowcount
        # first, and saved by itself: whatever else fails, nobody of theirs runs the platform
        run("UPDATE employees SET is_platform_admin = false WHERE is_platform_admin AND organisation_id IN :ids")
        db.commit()
        # a workflow's versions, instances and tasks cascade, and an event's handlers
        for table in ("workflows", "event_outbox"):
            print("removed", run(f"DELETE FROM {table} WHERE organisation_id IN :ids"), "of", table)
        db.commit()
    runs = open(failed).read().split()
    if runs:
        db.execute(text("DELETE FROM failed_jobs WHERE task_id IN :runs").bindparams(
            bindparam("runs", expanding=True)), {"runs": runs})
        db.commit()
PYEOF
  api_py scripts.py e2e:isolation --remove --tag "$TAG" || return 1
  # and look for it all again
  api_py - "$TAG" "$LEFT_BEHIND" <<'PYEOF'
import json
import os
import sys

from sqlalchemy import bindparam, text

from common.services.storage import get_storage
from db import system_session
from scripts import _e2e_isolation_names

tag, path = sys.argv[1:3]
kept = json.load(open(path)) if os.path.exists(path) else {"ids": [], "objects": []}
left = []
for provider, key, content_type in kept["objects"]:
    storage = get_storage(provider)
    if storage.head(key, content_type=content_type) is not None:
        storage.delete(key, content_type=content_type)
        if storage.head(key, content_type=content_type) is not None:
            left.append(f"the stored file {key}")
with system_session() as db:
    names = {"names": list(_e2e_isolation_names(tag).values())}
    if db.scalar(text("SELECT count(*) FROM organisations WHERE name IN :names").bindparams(
            bindparam("names", expanding=True)), names):
        left.append("an organisation")
    # every table that says whose a row is, but the audit log, which nobody can delete from
    tables = db.scalars(text(
        "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name) "
        "WHERE c.table_schema = 'public' AND c.column_name = 'organisation_id' AND t.table_type = 'BASE TABLE' "
        "AND c.table_name <> 'audit_events' ORDER BY 1")).all()
    for table in tables if kept["ids"] else ():
        rows = db.scalar(text(f'SELECT count(*) FROM public."{table}" WHERE organisation_id IN :ids').bindparams(
            bindparam("ids", expanding=True)), {"ids": kept["ids"]})
        if rows:
            left.append(f"{rows} row(s) of {table}")
if left:
    sys.exit("still there: " + ", ".join(left))
if os.path.exists(path):
    os.remove(path)
print(f"nothing is left: {len(kept['objects'])} stored file(s) and {len(tables)} tables looked at")
PYEOF
}
remove_all() { # the network drops now and then
  local try
  for try in 1 2 3; do remove_once && return 0; [ "$try" = 3 ] || sleep 5; done
  return 1
}
# remove_keys PREFIX: the Redis keys that start so. Some never expire by themselves
remove_keys() {
  local try
  for try in 1 2 3; do
    api_py - "$TAG" "$1" <<'PYEOF' && return 0
import sys
from common.services.redis_client import get_redis
tag, prefix = sys.argv[1:3]
assert tag.isalnum() and prefix.startswith(f"{tag}-")  # never a key of the app itself
client = get_redis()
if client is not None:
    for _ in range(3):
        found = list(client.scan_iter(match=f"{prefix}*", count=1000))
        if not found:
            sys.exit(0)
        client.delete(*found)
    sys.exit("still there: " + ", ".join(str(k) for k in client.scan_iter(match=f"{prefix}*", count=1000)))
PYEOF
    sleep 3
  done
  return 1
}
cleanup() {
  local status=$?
  trap '' INT TERM HUP   # a second Ctrl-C mustn't leave half of it
  # first, so that nothing still writes
  if [ -n "$API_PID" ]; then kill "$API_PID" 2>/dev/null; wait "$API_PID" 2>/dev/null; fi
  if [ -n "$CREATED" ] && [ "${KEEP:-}" = 1 ]; then
    echo "kept: remove them with  bash e2e/$SELF remove"
  elif [ -n "$CREATED" ]; then
    echo "remove it all"
    if remove_all > "$TMP/remove.log" 2>&1; then echo "  $(tail -1 "$TMP/remove.log" | tr -d '\r')"
    else
      # their admins' password is in git, so they mustn't stay unnoticed
      echo "  FAIL  something of the two test organisations is still there: $(tail -3 "$TMP/remove.log" | head -c 800)"
      echo "        bash e2e/$SELF remove"
      status=1
    fi
  fi
  if ! remove_keys "$REDIS_KEY_PREFIX" > "$TMP/keys.log" 2>&1; then
    echo "  FAIL  Redis keys of this run ($REDIS_KEY_PREFIX) are still there: $(tail -1 "$TMP/keys.log" | head -c 300)"
    status=1
  fi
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
  remove_all; status=$?
  remove_keys "$TAG-" || status=1
  rm -rf "$TMP"; exit $status
fi
WHO="$(api_py -c "
from sqlalchemy import text
from db import engine, system_engine
for each in (engine, system_engine):
    with each.connect() as connection:
        print(connection.execute(text('select current_user')).scalar())" 2>/dev/null | tr -d '\r' | tr '\n' ' ')"
[ "$WHO" = "cx_app cx_system " ] || stop "the API would sign in as '${WHO% }', not as cx_app and cx_system (scripts.py db:roles)"
[ -n "$CRON" ] || stop "no JOBS_CRON_SECRET in the environment or in cx-api/.env: the jobs can't be run"

# Jobs claim a Redis key per interval, and write down when the deadline job last
# ran, in keys the deployed API shares: with a prefix of its own this API ticks
# when it's asked to, and its outage is nobody else's.
export REDIS_KEY_PREFIX="$TAG-$$:"
api_py -c "
import sys
from common.services.redis_client import get_redis
client = get_redis()
sys.exit(0 if client is not None and client.ping() else 1)" > "$TMP/redis.log" 2>&1 \
  || stop "Redis isn't configured or doesn't answer: a tick would run every job, purges included. Nothing was written"
# Late after 30 seconds: the longer of this and three times the interval, 15
ALERT_AFTER=30
export JOBS_RUNNER=inline EMAIL_PROVIDERS=log NOTIFICATIONS_DEFAULT_LOCALE=en
# the run takes longer than a sign-in lasts by default
export ACCESS_TOKEN_EXPIRE_MINUTES=120
export WORKFLOWS_DEADLINE_SECONDS=5 WORKFLOWS_DEADLINE_ALERT_SECONDS=$ALERT_AFTER

echo "start the API and the fixture"
# whatever answers there already would be tested in place of this API
curl -s -o /dev/null --max-time 5 "$API/docs" && stop "something already answers at $API"
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
(cd "$API_DIR" && PYTHONUTF8=1 exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
CREATED=1   # from here on they may be there, whatever is heard of them
remove_all > "$TMP/remove.log" 2>&1 || stop "what an earlier run left can't be removed :: $(tail -3 "$TMP/remove.log" | head -c 600)"
FIX="$(api_py scripts.py e2e:isolation --tag "$TAG" 2>"$TMP/fixture.log" | tail -1)"
A_ORG=$(printf '%s' "$FIX" | js d.A.org_id 2>/dev/null); B_ORG=$(printf '%s' "$FIX" | js d.B.org_id 2>/dev/null)
[[ "$A_ORG" =~ ^[0-9]+$ && "$B_ORG" =~ ^[0-9]+$ ]] || stop "no fixture :: $(tail -3 "$TMP/fixture.log" | head -c 600)"
A_UNIT=$(printf '%s' "$FIX" | js d.A.unit_id); B_UNIT=$(printf '%s' "$FIX" | js d.B.unit_id)
A_EMAIL=$(printf '%s' "$FIX" | js d.A.email)
wait_for "$API/docs" 90
BODY="$(curl -s "$API/openapi.json")"
[ "$(get "['/workflows/{workflow_id}/references','/workflows/form-fields/{form_id}','/jobs/health','/internal/jobs/health'].every(p=>d.paths[p])" 2>/dev/null)" = true ] \
  || stop "this cx-api doesn't have the endpoints of E3.7"
login A "$A_EMAIL"; need 200 "A's admin signs in"
login B "$(printf '%s' "$FIX" | js d.B.email)"; need 200 "B's admin signs in"
echo "  A is organisation $A_ORG, B is $B_ORG"

# --- running the jobs ------------------------------------------------------------------------

# tick JOB...: runs these jobs, or none with "-". Every other one is marked as
# just run, under this API's own Redis prefix.
tick() {
  local names try ok=""; names="$(printf "'%s'," "$@")"
  for try in 1 2 3; do
    api_py - "$@" 2>"$TMP/redis.log" <<'PYEOF' && { ok=1; break; }
import sys
from common.services.redis_client import get_redis, key
from common.worker.registry import JOBS
r = get_redis()
for name in JOBS:
    if name in sys.argv[1:]:
        r.delete(key("jobs", "due", name))
    else:
        r.set(key("jobs", "due", name), "1", ex=600)
PYEOF
    sleep 3
  done
  [ -n "$ok" ] || stop "Redis :: $(tail -2 "$TMP/redis.log")"
  local out; out="$(curl -s --max-time 240 -X POST -H "Authorization: Bearer $CRON" -w $'\n%{http_code}' "$API/internal/jobs/tick")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
  if [ "$CODE" != 200 ]; then bad "$CODE the tick :: $(printf '%s' "$BODY" | head -c 300)"
  elif [ "$1" != - ] && [ "$(get "[$names].every(n=>d.ran.some(j=>j.name===n&&j.ok))")" != true ]; then
    # a dropped connection fails a run and the next one goes on
    note "a job of this tick did not run or failed: $(get "JSON.stringify(d.ran.filter(j=>!j.ok))" | head -c 300)"
  fi
}
# state SUBMISSION...: BODY becomes, by response, what became of its event (ours:
# the workflow handler has run for it; theirs: done without it; pending, failed or
# none) and its workflow runs. Read as the system, of these two organisations only.
state() {
  local try
  for try in 1 2 3; do
    BODY="$(api_py - "$A_ORG" "$B_ORG" "$@" <<'PYEOF' 2>>"$TMP/state.log" | tr -d '\r' | tail -1
import json
import sys
from sqlalchemy import bindparam, text
from db import system_session

READ = text("""
select s.id, e.status as event,
  exists (select 1 from processed_events p where p.event_id = e.id and p.handler = 'workflows.start') as ours,
  (select coalesce(json_agg(json_build_object('run', i.id, 'workflow', i.workflow_id, 'status', i.status, 'outcome', i.outcome,
     'node', i.current_node_id, 'error', i.error) order by i.id), '[]') from workflow_instances i where i.submission_id = s.id) as runs
from submissions s left join lateral (select id, status from event_outbox where event_type = 'submission.submitted'
  and aggregate_type = 'submission' and aggregate_id = s.id order by id desc limit 1) e on true
where s.id in :subs and s.organisation_id in :orgs
""").bindparams(bindparam("subs", expanding=True), bindparam("orgs", expanding=True))
with system_session() as db:
    rows = db.execute(READ, {"orgs": [int(o) for o in sys.argv[1:3]], "subs": [int(s) for s in sys.argv[3:]]}).all()
print(json.dumps({r.id: {
    "event": "ours" if r.ours else {None: "none", "done": "theirs"}.get(r.event, r.event), "runs": r.runs,
} for r in rows}))
PYEOF
)"
    [ "${BODY:0:1}" = "{" ] && return 0
    sleep 3
  done
  stop "the database couldn't be read :: $(tail -2 "$TMP/state.log" | head -c 400)"
}
# reaches SUBMISSION WORKFLOW "STATUS OUTCOME NODE" WHAT: ticks the engine until it does
reaches() {
  local i now
  for i in 1 2 3 4 5; do
    state "$1"
    now="$(get "(r=>r?[r.status,r.outcome||'-',r.node].join(' '):'no run')(d[$1].runs.find(r=>r.workflow===$2))")"
    [ "$now" = "$3" ] && break
    [ "$i" = 5 ] || tick workflows.run
  done
  same "$now" "$3" "$4"
}

# --- people, forms, workflows and responses --------------------------------------------------

S=$(date +%s)
FAMILY="Zanzibar$S"                       # in the name of everything A makes
A_NAMES='zanzibar|A HQ|Iso A[^a-z]'       # and of what the fixture made
NOTE="Tamarind$S"                         # an answer
PROOF="$TMP/proof.pdf"; printf '%%PDF-1.4 workflow screens %s\n' "$S" > "$PROOF"

perm_ids() { # perm_ids "RESOURCE:ACTION ...": their ids, as JSON
  js "JSON.stringify('$1'.split(' ').filter(Boolean).map(n=>d.find(p=>p.resource+':'+p.action===n).id))" < "$TMP/permissions"
}
make_role() { # make_role KEY "RESOURCE:ACTION ..."
  call A POST /roles "{\"name\":\"$1 $FAMILY\",\"permission_ids\":$(perm_ids "$2")}"
  need 201 "A's role $1"; keep "role.$1" "$(get d.id)"
}
hire() { # hire JAR NAME UNIT EXTRA_JSON [PASSWORD]: signs them in as jar NAME, but for a password of their own
  local family="$FAMILY"; [ "$1" = A ] || family=Basra
  call "$1" POST /employees "{\"first_name\":\"$2\",\"last_name\":\"$family\",\"username\":\"ws_$2_$S\",\"email\":\"ws-$2-$S@example.com\",\"password\":\"${5:-secret123}\",\"unit_id\":$3$4}"
  need 201 "$1's employee $2"; keep "$2" "$(get d.id)"
  [ -n "${5:-}" ] && return 0
  login "$2" "ws-$2-$S@example.com" secret123; need 200 "$2 signs in"
}
# make_form JAR KEY TYPE FIELDS_JSON [MORE_JSON]: its id and its questions' are kept
make_form() {
  local name="Form $2"; [ "$1" = B ] || name="$name $FAMILY"
  call "$1" POST /forms "{\"name\":\"$name\",\"type\":\"$3\",\"submitter_type\":[\"employee\"],\"fields\":$4${5:-}}"
  need 201 "$1's form $2"; keep "form.$2" "$(get d.id)"
  local key id
  while read -r key id; do keep "field.$2.$key" "$id"; done < <(get "d.fields.map(f=>f.key+' '+f.id).join('\n')" | tr -d '\r')
}
# doc NODES LINKS: a workflow document as the builder writes one, with every
# setting of each step and its place. NODES: [id, type, name, config]; LINKS:
# [source, port, target]. Written as JS. A step nothing leads to is left out.
# People are told in the app only.
doc() {
  node -e '
const [nodes, links] = process.argv.slice(1).map((text) => (0, eval)("(" + text + ")"));
const step = { deadline: null, channels: ["in_app"] };
const defaults = {
  trigger: { events: ["submission.submitted"], form_id: null, filter: null, fields: {} },
  condition: { branches: [] },
  approval: { approvers: [], mode: "any", on_reject: "route", comment_required_on_reject: false, ...step },
  task: { assignees: [], instructions: "", ...step },
  form: { form_id: null, assignee: null },
  sub_workflow: { workflow_id: null, inputs: {} },
  end: { outcome: "completed", channels: ["in_app"] },
};
const used = nodes.filter(([id, type]) => type === "trigger" || links.some((link) => link[2] === id));
console.log(JSON.stringify({
  schema: "workflow/1.0",
  nodes: used.map(([id, type, name, config], i) => ({ id, type, name, position: { x: 40, y: 170 * i }, config: { ...defaults[type], ...config } })),
  edges: links.map(([source, port, target], i) => ({ id: "edge_" + i, source, port, target, max_passes: null })),
}));' "$1" "$2"
}
# asks FORM NAME CONFIG: trigger -> an approval -> approved / rejected
asks() {
  doc "[['t','trigger','',{form_id:$1}],['ask','approval','$2',$3],['ok','end','',{outcome:'approved'}],['no','end','',{outcome:'rejected'}]]"     "[['t','next','ask'],['ask','approved','ok'],['ask','rejected','no']]"
}
publish() { # publish JAR KEY DOCUMENT
  local name="Flow $2"; [ "$1" = B ] || name="$name $FAMILY"
  call "$1" POST /workflows "{\"name\":\"$name\",\"document\":$3}"; need 201 "$1's workflow $2"
  keep "wf.$2" "$(get d.id)"
  call "$1" POST "/workflows/$(get d.id)/publish" "" -H "If-Match: $(get d.draft_etag)"; need 200 "$1's workflow $2 is live"
}
upload() { # upload NAME JAR FORM QUESTION: as the browser does; the file's id is kept
  call "$2" POST /files/uploads "{\"purpose\":\"form_answer\",\"name\":\"proof.pdf\",\"content_type\":\"application/pdf\",\"size\":$(wc -c < "$PROOF" | tr -d ' '),\"form_id\":$(had "form.$3"),\"field_id\":$(had "field.$3.$4")}"
  need 201 "$2 starts an upload"
  local file url type code; file=$(get d.file.id); url="$(get d.upload.url)"; type="$(get "d.upload.headers['Content-Type']")"
  [ "$(get d.upload.method)" = PUT ] || stop "the storage doesn't take a PUT, which is all this script sends"
  code="$(curl -s -o /dev/null -w '%{http_code}' --retry 4 --retry-all-errors --retry-delay 2 -X PUT -H "Content-Type: $type" --data-binary "@$PROOF" "$url")"
  [ "$code" = 200 ] || stop "the storage answered $code to $2's upload"
  call "$2" POST "/files/$file/complete"; need 200 "$2 completes the upload"
  # an anonymous form's file doesn't keep who uploaded it, so it tells nobody
  local owner; owner="$(had "$2")"; [ "$3" != anon ] || owner=null
  truthy "d.owner_employee_id===$owner" "$2's upload to form $3 says it is $([ "$3" = anon ] && echo "nobody's" || echo theirs)"
  keep "file.$1" "$file"
}
answer() { # answer NAME JAR FORM QUESTION=VALUE...: a response, whose id is kept. The value "@" uploads the proof
  local name="$1" jar="$2" form="$3" pair value answers="" sub; shift 3
  for pair in "$@"; do
    value="\"${pair#*=}\""
    if [ "$value" = '"@"' ]; then upload "$name" "$jar" "$form" "${pair%%=*}"; value="{\"file_id\":$(had "file.$name")}"; fi
    answers+="${answers:+,}\"$(had "field.$form.${pair%%=*}")\":$value"
  done
  call "$jar" POST /submissions/start "{\"form_id\":$(had "form.$form")}"; need 201 "$jar starts a response"; sub=$(get d.id)
  call "$jar" POST "/submissions/$sub/submit" "{\"answers\":{$answers}}"; need 200 "$jar submits it"
  keep "sub.$name" "$sub"
}
send() { # send NAME: 2027-03-11 is a Thursday, and Friday and Saturday are A's weekend
  case "$1" in
    files) answer files sender files "note=$NOTE" "proof=@" ;;
    short) answer short sender leave start_date=2027-03-11 end_date=2027-03-15 ;;
    long) answer long sender leave start_date=2027-03-11 end_date=2027-03-16 ;;
    anon) answer anon ghost anon "note=$NOTE" "proof=@" ;;
    later) answer later later later "note=$NOTE" ;;
    b) answer b bsender b "note=B wants it" ;;
  esac
}
# launch LANE...: SUB[name] becomes a response all of whose workflows wait for
# somebody. A lane ("files short long") is sent one after the other, beside the others.
# One whose event another API took, without starting anything, is sent again.
launch() {
  local lanes=("$@") names="$*" try i lane name commands list late
  for try in $(seq 1 "$TRIES"); do
    commands=()
    for lane in "${lanes[@]}"; do
      lane="$(for name in $lane; do [[ " $names " != *" $name "* ]] || echo "$name"; done | tr '\n' ' ')"
      [ -z "${lane// /}" ] || commands+=("for name in $lane; do send \$name; done")
    done
    together "${commands[@]}"
    list=(); for name in $names; do SUB[$name]=$(had "sub.$name"); list+=("${SUB[$name]}"); done
    for i in $(seq 1 8); do
      tick events.relay workflows.run
      state "${list[@]}"
      late=" $(get "Object.keys(d).filter(s=>!(d[s].event==='ours'&&d[s].runs.length&&d[s].runs.every(r=>r.status!=='running'))).join(' ')") "
      [ -n "${late// /}" ] || return 0
      # nothing more will come of these
      [ "$(get "'$late'.trim().split(' ').every(s=>d[s].event==='theirs')")" = true ] && break
      sleep 3   # another relay has it, or a backlog is before it
    done
    names="$(for name in $names; do [[ "$late" != *" ${SUB[$name]} "* ]] || echo "$name"; done | tr '\n' ' ')"; names="${names% }"
    note "no workflow waits for the response(s) $names: another API may have taken the event first. Sending again ($try of $TRIES)"
  done
  stop "no workflow started for $names :: $(printf '%s' "$BODY" | head -c 600) :: if the deployed API keeps taking them, deploy this version or pause its tick"
}
run_id() { get "d[${SUB[$1]}].runs.find(r=>r.workflow===$(had "wf.$2")).run"; }   # run_id RESPONSE WORKFLOW, after state
# open_task RESPONSE WORKFLOW -> TASK, the open one, as A's admin lists them
open_task() {
  call A GET "/workflow-tasks?scope=all&limit=200"; need 200 "A's tasks"
  TASK=$(get "(d.items.find(t=>t.submission_id===${SUB[$1]}&&t.workflow_name==='Flow $2 $FAMILY')||{id:''}).id")
  [[ "$TASK" =~ ^[0-9]+$ ]] || stop "no open task of $2 for $1 :: $(printf '%s' "$BODY" | head -c 400)"
}
decide() { # decide JAR TASK OUTCOME KEY [COMMENT]
  call "$1" POST "/workflow-tasks/$2/decide" "{\"outcome\":\"$3\",\"decision_key\":\"$4-$S\"${5:+,\"comment\":\"$5\"}}"
}
cannot_open() { # cannot_open JAR TASK FILE WHAT: neither the task nor the file of its response
  call "$1" GET "/workflow-tasks/$2"; refused 404 workflow_tasks.not_found "$4: the task"
  call "$1" GET "/files/$3"; refused 404 files.not_found "  the file"
  call "$1" GET "/files/$3/link"; refused 404 files.not_found "  a link to it"
}
# opens JAR TASK FILE RESPONSE WHAT: the task and, to look at only, its file
opens() {
  call "$1" GET "/workflow-tasks/$2"; expect 200 "$5 opens the task"
  truthy "d.request&&d.request.submission_id===$4&&d.request.answers.some(a=>a.answer==='$NOTE')" "  with the answers"
  call "$1" GET "/files/$3"; expect 200 "  and the file"; truthy "d.id===$3&&d.owner_employee_id===null" "  which doesn't say who uploaded it"
  call "$1" GET "/files?attached_type=submission&attached_id=$4"; expect 200 "  also as a list"
  truthy "d.total===1&&d.items[0].id===$3&&d.items[0].owner_employee_id===null" "  of that one file, nor there"
  call "$1" GET "/files/$3/link"; expect 200 "  and gets a link"
}

echo "setup: people"
call A GET /roles/permissions; need 200 "the permissions"; printf '%s' "$BODY" > "$TMP/permissions"
call A GET /roles; need 200 "A's roles"; ADMIN_ROLE=$(get "d.items.find(r=>r.is_system).id")
together "make_role HR ''; make_role Judges ''" "make_role Updater workflows:update; make_role Watcher workflows:read" \
  "make_role Publisher workflows:publish; make_role Reviewer 'submissions:read forms:read forms:create'"
HR=$(had role.HR); JUDGES=$(had role.Judges)
call A POST /units "{\"name\":\"Depot $FAMILY\",\"type\":\"branch\",\"organisation_id\":$A_ORG,\"parent_unit_id\":$A_UNIT}"; need 201 "A's second unit"
DEPOT=$(get d.id)
login A "$A_EMAIL"; need 200 "A's admin signs in again"   # the session knows only the units there were
call A PUT /business-calendar '{"timezone":"Africa/Cairo","weekend_days":[5,6],"work_start":"09:00","work_end":"17:00","holidays":[]}'
need 200 "A's calendar, with the weekend on Friday and Saturday"
PADMIN_PASSWORD="$(node -e 'console.log(require("crypto").randomBytes(18).toString("hex"))')"
hire A boss "$A_UNIT" ""; BOSS=$(had boss)
together "hire A second $A_UNIT ''; hire A moved1 $A_UNIT ''; hire A moved2 $A_UNIT ''; hire A plain $A_UNIT ''" \
  "hire A hr1 $A_UNIT ',\"role_id\":$HR'; hire A hr2 $A_UNIT ',\"role_id\":$HR'; hire A hrfar $DEPOT ',\"role_id\":$HR'; hire A judge $A_UNIT ',\"role_id\":$JUDGES'" \
  "hire A updater $A_UNIT ',\"role_id\":$(had role.Updater)'; hire A watcher $DEPOT ',\"role_id\":$(had role.Watcher)'; hire A publisher $A_UNIT ',\"role_id\":$(had role.Publisher)'" \
  "hire A reviewer $A_UNIT ',\"role_id\":$(had role.Reviewer)'; hire A sender $A_UNIT ',\"manager_id\":$BOSS'; hire A padmin $A_UNIT ',\"role_id\":$ADMIN_ROLE' $PADMIN_PASSWORD; hire B bsender $B_UNIT ''; hire B bboss $B_UNIT ''"
PADMIN_EMAIL="ws-padmin-$S@example.com"
api_py scripts.py platform-admin "$PADMIN_EMAIL" > "$TMP/padmin.log" 2>&1 || stop "no platform admin of A :: $(tail -1 "$TMP/padmin.log" | head -c 300)"
login padmin "$PADMIN_EMAIL" "$PADMIN_PASSWORD"; need 200 "A's platform admin signs in"

# The two who mustn't be found are looked for in whole answers. So they have names
# and addresses nobody else has, and ids far above any the database gives out:
# another row's id can't be taken for theirs.
GHOST=$((1900000000 + (S % 40000000) * 2)); LATER=$((GHOST + 1))
echo "10.228.$THIRD.7" > "$TMP/ip.ghost"; echo "10.228.$THIRD.8" > "$TMP/ip.later"
GHOST_WORDS="zubaydah|thistlewick|wsghost|$GHOST|10\\.228\\.$THIRD\\.7"
LATER_WORDS="quillon|marrowby|wslater|$LATER|10\\.228\\.$THIRD\\.8"
api_py - "$TAG" "$A_ORG" "$A_UNIT" "$JUDGES" "$BOSS" "$GHOST" "$S" > "$TMP/ghost.log" 2>&1 <<'PYEOF' || stop "the two senders :: $(tail -1 "$TMP/ghost.log" | head -c 300)"
import sys
import models  # noqa: F401
from db import system_session
from modules.auth.service import hash_password
from modules.employees.model import Employee
from modules.organisations.model import Organisation
from scripts import _e2e_isolation_names

tag, (org, unit, judges, boss, first, stamp) = sys.argv[1], map(int, sys.argv[2:8])
with system_session() as db:
    if db.get(Organisation, org).name != _e2e_isolation_names(tag)["A"]:
        sys.exit("not this script's organisation")
    for id_, name, family, user, more in (
        (first, "Zubaydah", "Thistlewick", "wsghost", {"role_id": judges}),
        (first + 1, "Quillon", "Marrowby", "wslater", {"manager_id": boss}),
    ):
        db.add(Employee(id=id_, first_name=name, last_name=family, username=f"{user}_{stamp}", email=f"{user}-{stamp}@example.com",
                        password=hash_password("secret123"), is_active=True, organisation_id=org, unit_id=unit, **more))
    db.commit()
PYEOF
keep ghost "$GHOST"; keep later "$LATER"
login ghost "wsghost-$S@example.com" secret123; need 200 "the anonymous sender signs in"
login later "wslater-$S@example.com" secret123; need 200 "the later one signs in"

echo "setup: forms and workflows"
LONG='{"key":"note","question":"Note","type":"long_text","order":0}'
FILE='{"key":"proof","question":"Proof","type":"file","order":1}'
DATES='{"key":"start_date","question":"Start date","type":"date","order":0},{"key":"end_date","question":"End date","type":"date","order":1}'
# An exam with everything that mustn't leave it. Its weight is a number nothing else has
EXAM="[{\"key\":\"colour\",\"question\":\"Which colour?\",\"type\":\"single_choice\",\"options\":[\"Red\",\"Blue\"],\"right_answer\":\"Blue\",\"score_weight\":987.5,\"order\":0,\"help_text\":\"Helptext$S\",\"tags\":[\"tagged$S\"],\"scoring\":{\"feedback\":{\"Blue\":\"Feedback$S\"}}},
 {\"key\":\"capital\",\"question\":\"Which capital?\",\"type\":\"text\",\"right_answer\":\"Answerkey$S\",\"score_weight\":987.5,\"order\":1,\"scoring\":{\"accepted\":[\"Accepted$S\"]},
  \"visible_if\":{\"!=\":[{\"var\":\"q.colour\"},\"Visibleif$S\"]},\"config\":{\"required_if\":{\"==\":[{\"var\":\"q.colour\"},\"Requiredif$S\"]},\"validation\":{\"kind\":\"regex\",\"op\":\"not_matches\",\"value\":\"Pattern$S\",\"message\":\"Validation$S\"}}}]"
together "make_form A files questionnaire '[$LONG,$FILE]'; make_form A leave questionnaire '[$DATES]'" \
  "make_form reviewer anon questionnaire '[$LONG,$FILE]' ',\"settings\":{\"anonymous\":true}'; make_form A later questionnaire '[$LONG]'" \
  "make_form B b questionnaire '[$LONG]'; call B POST \"/forms/\$(had form.b)/duplicate\"; need 201 'a copy, which is never published'; keep form.draft \"\$(get d.id)\""
make_form A exam exam "$EXAM" ',"settings":{"hidden_fields":[{"key":"region","label":"Region"}]},"scoring":{"pass_mark":61.5}'
person() { echo "{kind:'employee',employee_id:$(had "$1")}"; }
IN_HR="{kind:'role',of:'requester',role_id:$HR,unit_id:$A_UNIT}"
# "more than 3 working days", as the builder writes it: the trigger counts them
# once, and the condition compares
WORKING_DAYS="{working_days:{working_days_between:[{var:'q.start_date'},{var:'q.end_date'}]}}"
LEAVE="$(doc "[['t','trigger','',{form_id:$(had form.leave),fields:$WORKING_DAYS}],
  ['c','condition','How long',{branches:[{id:'long',label:'Over 3 working days',when:{'>':[{var:'fields.working_days'},3]}}]}],
  ['hr','approval','HR approval',{approvers:[$IN_HR]}],['ask','approval','Manager approval',{approvers:[{kind:'manager',of:'requester',levels:1}]}],
  ['ok','end','',{outcome:'approved'}],['no','end','',{outcome:'rejected'}]]" \
  "[['t','next','c'],['c','long','hr'],['c','default','ask'],['hr','approved','ask'],['hr','rejected','no'],['ask','approved','ok'],['ask','rejected','no']]")"
# the branch reads the sender's own unit, so its name mustn't be told later
RETURN="$(doc "[['t','trigger','',{form_id:$(had form.later)}],
  ['c','condition','Where',{branches:[{id:'hq',label:'Headquarters$S',when:{'==':[{var:'requester.unit'},$A_UNIT]}}]}],
  ['ask','approval','Approval',{approvers:[{kind:'manager',of:'requester',levels:1}],on_reject:'return',comment_required_on_reject:true}],
  ['ok','end','',{outcome:'approved'}],['no','end','',{outcome:'rejected'}]]" \
  "[['t','next','c'],['c','hq','ask'],['c','default','no'],['ask','approved','ok']]")"
together "publish A turns \"\$(asks $(had form.files) 'In turn' \"{mode:'sequential',approvers:[$(person boss),$(person second)]}\")\"; publish A pool \"\$(asks $(had form.files) 'Anyone in HR' \"{approvers:[$IN_HR]}\")\"" \
  "publish A moved \"\$(asks $(had form.files) 'Moved' \"{approvers:[$(person moved1)]}\")\"; publish A leave \"\$LEAVE\"" \
  "publish A vote \"\$(asks $(had form.anon) 'Vote' \"{approvers:[{kind:'role',role_id:$JUDGES,unit_id:$A_UNIT}]}\")\"; publish A return \"\$RETURN\"; publish B b \"\$(asks $(had form.b) 'Approval' \"{approvers:[$(person bboss)]}\")\""

echo "setup: responses"
launch "files short long" "anon later" "b"
state "${SUB[@]}"
truthy "d[${SUB[files]}].runs.length===3&&Object.values(d).every(s=>s.runs.every(r=>r.status==='waiting'&&!r.error))" "each response's workflows wait for somebody"
truthy "d[${SUB[short]}].runs[0].node==='ask'" "14: Thursday to Monday is 3 working days, 5 with the weekend: only the manager"
truthy "d[${SUB[long]}].runs[0].node==='hr'" "14: Thursday to Tuesday is 4: HR has to approve too"
VOTE_RUN=$(run_id anon vote); RETURN_RUN=$(run_id later return)
FILE_ID=$(had file.files); FILES=${SUB[files]}
open_task files turns; TURN=$TASK; open_task files pool; POOL=$TASK; open_task files moved; MOVED=$TASK
call A GET "/workflow-tasks/$TURN/history"; NEXT=$(get "(d.find(t=>t.status==='pending')||{task_id:''}).task_id")
[[ "$NEXT" =~ ^[0-9]+$ ]] || stop "the second approver has no task yet :: $(printf '%s' "$BODY" | head -c 400)"

# --- the other organisation ------------------------------------------------------------------

echo "1. B against A's workflow"
WF=$(had wf.leave)
call A GET "/workflows/$WF"; need 200 "A's workflow"; ETAG=$(get d.draft_etag); BEFORE="$BODY"
truthy "d.status==='live'&&d.version===1" "it is live, with a version 1"
for path in /workflows/@ /workflows/@/references "/workflows/@/references?version=1" /workflows/@/versions /workflows/@/versions/1; do
  as_unknown B GET "$path" "$WF"
done
as_unknown B POST /workflows/@/check "$WF"
as_unknown B POST /workflows/@/retire "$WF"
for headers in "" "If-Match: $ETAG" "If-Match: \"of-another-draft\""; do   # never a 428, nor a 409
  echo "  with ${headers:-no If-Match}"
  as_unknown B PATCH /workflows/@ "$WF" '{"name":"hacked"}' ${headers:+-H "$headers"}
  as_unknown B PATCH /workflows/@ "$WF" '{"document":{"nodes":[{"id":"t","type":"nothing"}]}}' ${headers:+-H "$headers"}
  as_unknown B POST /workflows/@/publish "$WF" "" ${headers:+-H "$headers"}
done
call A GET "/workflows/$WF"; same "$BODY" "$BEFORE" "A's workflow is as it was"

echo "2. B against A's form"
as_unknown B GET /workflows/form-fields/@ "$(had form.leave)"
call B GET "/workflows/form-fields/$(had form.leave)"; THEIRS="$CODE $BODY"
call B GET "/workflows/form-fields/$(had form.draft)"; refused 404 forms.not_found "B's own, not published yet"
same "$THEIRS" "$CODE $BODY" "  and A's gets the very same answer"
call B GET "/workflows/form-fields/$(had form.b)"; expect 200 "B's own published one"; truthy "d.questions.length===1&&d.questions[0].key==='note'" "  with its question"

echo "3. A's ids in a workflow of B's"
A_FORM=$(had form.leave)
SOMEBODY="{kind:'employee',employee_id:$BOSS}"
STOLEN="$(doc "[['t','trigger','',{form_id:$A_FORM,filter:{'==':[{var:'requester.unit'},$A_UNIT]}}],
  ['c','condition','',{branches:[{id:'x',label:'X',when:{in:[{var:'requester.role'},[$HR]]}}]}],
  ['ask','approval','',{approvers:[{kind:'role',role_id:$HR,unit_id:$A_UNIT},$SOMEBODY,{kind:'unit_head',unit_id:$A_UNIT}],
    deadline:{amount:1,unit:'days',clock:'business',remind_at_percent:75,escalation:{kind:'reassign',to:{kind:'unit_head',of:'requester',unit_id:$DEPOT}}}}],
  ['todo','task','',{assignees:[$SOMEBODY],deadline:{amount:1,unit:'days',clock:'business',remind_at_percent:null,
    escalation:{kind:'notify',recipients:[{kind:'role',role_id:$JUDGES,unit_id:$DEPOT},{kind:'employee',employee_id:$GHOST}]}}}],
  ['fill','form','',{form_id:$A_FORM,assignee:$SOMEBODY}],['other','sub_workflow','',{workflow_id:$WF}],['ok','end','',{}]]" \
  "[['t','next','c'],['c','x','ask'],['c','default','ok'],['ask','approved','todo'],['ask','rejected','ok'],['todo','next','fill'],['fill','next','other'],['other','next','ok']]")"
call B POST /workflows "{\"name\":\"B borrows\",\"document\":$STOLEN}"; expect 201 "B saves a draft with A's ids in its steps, rules and escalations"
MINE=$(get d.id); MINE_ETAG=$(get d.draft_etag); without "$A_NAMES|zubaydah|thistlewick" "  told nothing of A's"
call B GET "/workflows/$MINE/references"; expect 200 "B asks for the names of what it refers to"
truthy "['forms','roles','units','employees','workflows','tables'].every(k=>JSON.stringify(d[k])==='{}')&&Object.keys(d).length===6" "  and gets six empty lists"
call B POST "/workflows/$MINE/check"; expect 200 "B checks it"
THERE="[['form','t','config.form_id',$A_FORM],['unit','t','config.filter',$A_UNIT],['role','c','config.branches.0.when',$HR],
  ['role','ask','config.approvers.0.role_id',$HR],['unit','ask','config.approvers.0.unit_id',$A_UNIT],['employee','ask','config.approvers.1.employee_id',$BOSS],
  ['unit','ask','config.approvers.2.unit_id',$A_UNIT],['unit','ask','config.deadline.escalation.to.unit_id',$DEPOT],
  ['employee','todo','config.assignees.0.employee_id',$BOSS],['role','todo','config.deadline.escalation.recipients.0.role_id',$JUDGES],
  ['unit','todo','config.deadline.escalation.recipients.0.unit_id',$DEPOT],['employee','todo','config.deadline.escalation.recipients.1.employee_id',$GHOST],
  ['form','fill','config.form_id',$A_FORM],['employee','fill','config.assignee.employee_id',$BOSS],['workflow','other','config.workflow_id',$WF]]
  .every(([kind,node,field,id])=>x.some(i=>i.code==='workflow_checks.'+kind+'_not_found'&&i.node_id===node&&i.field===field&&i.message.includes(String(id))))"
truthy "(x=>$THERE)(d.issues)" "  each of them isn't found, by its place"
without "$A_NAMES|zubaydah|thistlewick" "  and nothing says what it is"
call B POST "/workflows/$MINE/publish" "" -H "If-Match: $MINE_ETAG"; refused 422 workflows.not_publishable "B publishes it"
truthy "(x=>$THERE)(d.detail)" "  for the same reasons"; without "$A_NAMES|zubaydah|thistlewick" "  without a name of A's either"

echo "4. B against A's task"
as_unknown B GET /workflow-tasks/@ "$POOL"
as_unknown B GET /workflow-tasks/@/history "$POOL"
as_unknown B GET /workflow-tasks/@/form "$POOL"
as_unknown B POST /workflow-tasks/@/claim "$POOL"
as_unknown B POST /workflow-tasks/@/decide "$POOL" "{\"outcome\":\"approved\",\"decision_key\":\"theirs-$S\"}"
as_unknown B POST /workflow-tasks/@/resubmit "$POOL" "{\"answers\":{},\"decision_key\":\"theirs-$S\"}"
as_unknown B POST /workflow-tasks/@/reassign "$POOL" "{\"employee_id\":$(had bboss)}"
call B GET "/workflow-tasks?scope=all&limit=200"; B_TASK=$(get "d.items.find(t=>t.submission_id===${SUB[b]}).id")
# (more than one when its response was sent again)
truthy "d.total>0&&d.items.every(t=>t.workflow_name==='Flow b'&&t.form_name==='Form b')" "B's list has its own and no other"; without "$A_NAMES" "  nor a name of A's"
call B POST "/workflow-tasks/$B_TASK/reassign" "{\"employee_id\":$BOSS}"; refused 422 workflow_tasks.assignee_invalid "B gives its own task to somebody of A"
THEIRS="$BODY"
call B POST "/workflow-tasks/$B_TASK/reassign" "{\"employee_id\":$NOBODY}"; same "$THEIRS" "$BODY" "  as to somebody who isn't there"

echo "5. B against A's file"
as_unknown B GET /files/@ "$FILE_ID"
as_unknown B GET /files/@/link "$FILE_ID"
as_unknown B GET "/files?attached_type=submission&attached_id=@" "$FILES"
as_unknown B PATCH /files/@ "$FILE_ID" '{"name":"hacked.pdf"}'
as_unknown B PUT /files/@/content "$FILE_ID" '{"name":"hacked.pdf","content_type":"application/pdf","size":10}'
as_unknown B DELETE /files/@ "$FILE_ID"
as_unknown bboss GET /files/@ "$FILE_ID"

# --- within A --------------------------------------------------------------------------------

echo "6. without the permission, or with only one"
NAMED="$(doc "[['t','trigger','',{form_id:$A_FORM}],
  ['ask','approval','',{approvers:[$IN_HR,{kind:'employee',employee_id:$BOSS},{kind:'employee',employee_id:$(had hrfar)},{kind:'unit_head',unit_id:$DEPOT}]}],
  ['other','sub_workflow','',{workflow_id:$WF}],['ok','end','',{}]]" "[['t','next','ask'],['ask','approved','other'],['ask','rejected','ok'],['other','next','ok']]")"
call A POST /workflows "{\"name\":\"Names $FAMILY\",\"document\":$NAMED}"; need 201 "A's workflow that names everything"; NAMES=$(get d.id)
for who in plain updater; do
  call $who GET "/workflows/$NAMES/references"; refused 403 auth.permissions_missing "$who: the names"
  call $who GET "/workflows/form-fields/$A_FORM"; refused 403 auth.permissions_missing "$who: the form's questions"
  cannot_open $who "$POOL" "$FILE_ID" "$who"
done
call - GET "/workflows/$NAMES/references"; expect 401 "nobody signed in: the names"
call - GET "/workflows/form-fields/$A_FORM"; expect 401 "nobody signed in: the form's questions"
call A GET "/workflows/$NAMES/references"; expect 200 "A's admin reads the names"
truthy "d.forms[$A_FORM]&&d.roles[$HR]&&d.units[$A_UNIT]==='A HQ'&&d.units[$DEPOT]&&d.employees[$BOSS]==='boss $FAMILY'&&d.employees[$(had hrfar)]&&d.workflows[$WF]" "  of all of it"
call watcher GET "/workflows/$NAMES/references"; expect 200 "with workflows:read only, in the depot"
truthy "JSON.stringify(Object.keys(d.units))==='[\"$DEPOT\"]'&&JSON.stringify(Object.keys(d.employees))==='[\"$(had hrfar)\"]'" "  only the depot and who works there"
truthy "JSON.stringify(d.forms)==='{}'&&d.roles[$HR]&&d.workflows[$WF]" "  no form, but the role and the workflow"
without 'A HQ|boss|Form leave' "  and no other name anywhere"
call watcher GET "/workflows/form-fields/$A_FORM"; refused 403 auth.permissions_any "  not the form's questions, without forms:read"
call watcher GET "/workflow-tasks/$POOL"; expect 200 "  a task that isn't theirs"
truthy "d.request===null&&d.comment===null&&!d.can_claim&&!d.can_decide&&!d.can_reassign" "  without the answers, nor anything to do with it"
without "$NOTE|proof\\.pdf" "  not in any part of it"
call watcher GET "/files/$FILE_ID"; refused 404 files.not_found "  nor the file"
call watcher GET "/files/$FILE_ID/link"; refused 404 files.not_found "  nor a link to it"
call watcher GET "/files?attached_type=submission&attached_id=$FILES"; refused 403 submissions.view_denied "  nor a list"

echo "7. who opens a task and its file"
opens boss "$TURN" "$FILE_ID" "$FILES" "the first of two approvers"
LINK="$(get d.url)"
curl -s --retry 4 --retry-all-errors --retry-delay 2 -o "$TMP/got.pdf" "$LINK"
cmp -s "$TMP/got.pdf" "$PROOF" && pass "  that downloads the very file" || bad "  that downloads the very file :: $(head -c 200 "$TMP/got.pdf" 2>/dev/null | tr -d '\0')"
call boss PATCH "/files/$FILE_ID" '{"name":"mine.pdf"}'; refused 404 files.not_found "  but can't rename it"
call boss PUT "/files/$FILE_ID/content" '{"name":"mine.pdf","content_type":"application/pdf","size":10}'; refused 404 files.not_found "  nor replace it"
call boss DELETE "/files/$FILE_ID"; refused 404 files.not_found "  nor delete it"
call A GET "/files/$FILE_ID"; expect 200 "A's admin opens it"; truthy "d.name==='proof.pdf'&&d.owner_employee_id===null" "  unchanged, and isn't told who uploaded it"
call A GET "/files?attached_type=submission&attached_id=$FILES"; truthy "d.items.length===1&&d.items[0].owner_employee_id===null" "  nor in the list"
call A GET "/files?limit=200"; truthy "d.items.length>=2&&d.items.every(f=>f.owner_employee_id===null)" "  nor in that of all files"
for path in "/files/$FILE_ID" "/files?attached_type=submission&attached_id=$FILES"; do
  call sender GET "$path"; truthy "(d.items?d.items[0]:d).owner_employee_id===$(had sender)" "who uploaded it is: $path"
done
cannot_open second "$NEXT" "$FILE_ID" "the second approver, before their turn"
decide boss "$TURN" approved turn-boss; expect 200 "the first approves"
reaches "$FILES" "$(had wf.turns)" "waiting - ask" "it waits for the second"
opens second "$NEXT" "$FILE_ID" "$FILES" "now the second"
cannot_open hrfar "$POOL" "$FILE_ID" "HR of another unit"
call hr2 GET "/files/$FILE_ID"; expect 200 "HR of the unit opens the file while nobody has taken the task"
call hr1 POST "/workflow-tasks/$POOL/claim"; expect 200 "one of them takes it"
truthy "d.returns_on_reject===false" "  (11: its rejection doesn't go back to the sender)"
opens hr1 "$POOL" "$FILE_ID" "$FILES" "who took it"
cannot_open hr2 "$POOL" "$FILE_ID" "the other"
call hr2 GET "/files?attached_type=submission&attached_id=$FILES"; refused 403 submissions.view_denied "  nor a list"

echo "8. workflows:publish only"
call moved1 GET "/files/$FILE_ID"; expect 200 "whose task it is opens the file"
cannot_open publisher "$MOVED" "$FILE_ID" "who may only publish"
call publisher POST "/workflow-tasks/$MOVED/reassign" "{\"employee_id\":$(had publisher)}"; refused 403 workflow_tasks.reassign_to_self "they give it to themselves"
cannot_open publisher "$MOVED" "$FILE_ID" "  and still"
call publisher POST "/workflow-tasks/$MOVED/reassign" "{\"employee_id\":$(had moved2)}"; expect 200 "they give it to somebody else"
truthy "d.assignee.id===$(had moved2)&&d.request===null" "  without seeing the answers"; without "$NOTE" "  not in any part of it"
cannot_open publisher "$MOVED" "$FILE_ID" "  nor after it"
cannot_open moved1 "$MOVED" "$FILE_ID" "7: whose task it was"
opens moved2 "$MOVED" "$FILE_ID" "$FILES" "7: who has it now"

# --- who sent it -----------------------------------------------------------------------------

echo "9. an anonymous response with a file"
# The sender is one of those asked, by a role anyone may answer for, which names
# nobody. Named in the workflow, holding the role in "all" or given the task by
# an admin, they would be shown as who has it, and that is on purpose: it says that
# they were asked, not that they sent it. Only what the workflow gave them as the
# sender (a returned response, or the rule "requester") doesn't say whose it is.
VOTE_SUB=${SUB[anon]}; VOTE_FILE=$(had file.anon); open_task anon vote; VOTE=$TASK
LISTED="/files?attached_type=submission&attached_id=$VOTE_SUB"
AS_ASKED=("200 /workflow-tasks/$VOTE" "200 /workflow-tasks/$VOTE/history" "200 /workflow-tasks?limit=200" "200 /files/$VOTE_FILE" "200 /files/$VOTE_FILE/link"
  "200 $LISTED" "200 /notifications?limit=100" "403 /submissions/$VOTE_SUB" "403 /audit/records/workflow_instance/$VOTE_RUN" "403 /audit/records/submission/$VOTE_SUB" "403 /audit/events?limit=200")
AS_REVIEWER=("404 /workflow-tasks/$VOTE" "404 /workflow-tasks/$VOTE/history" "200 /files/$VOTE_FILE" "200 /files/$VOTE_FILE/link" "200 $LISTED"
  "200 /submissions/$VOTE_SUB" "200 /submissions/$VOTE_SUB/detail" "200 /submissions?form_id=$(had form.anon)" "200 /audit/records/submission/$VOTE_SUB"
  "403 /audit/records/workflow_instance/$VOTE_RUN" "403 /audit/events?limit=200" "200 /notifications?limit=100")
AS_ADMIN=("200 /workflow-tasks/$VOTE" "200 /workflow-tasks/$VOTE/history" "200 /workflow-tasks?scope=all&limit=200" "200 /files/$VOTE_FILE" "200 /files/$VOTE_FILE/link"
  "200 $LISTED" "200 /files?limit=200" "200 /submissions/$VOTE_SUB" "200 /submissions/$VOTE_SUB/detail" "200 /submissions?form_id=$(had form.anon)"
  "200 /audit/records/workflow_instance/$VOTE_RUN?limit=100" "200 /audit/records/submission/$VOTE_SUB?limit=100" "200 /audit/events?entity_type=workflow_instance&limit=200"
  "200 /audit/events?entity_type=workflow_instance&entity_id=$VOTE_RUN" "200 /audit/events?entity_type=submission&limit=200" "200 /audit/events?entity_type=form&limit=200" "200 /notifications?limit=100")
nobody_told() { # nobody_told WHEN
  sweep judge "$GHOST_WORDS" "${AS_ASKED[@]}"
  sweep reviewer "$GHOST_WORDS" "${AS_REVIEWER[@]}"
  sweep A "$GHOST_WORDS" "${AS_ADMIN[@]}"
  sweep padmin "$GHOST_WORDS" "${AS_ADMIN[@]}"
  # the log has the sender's sign-in, and that is all
  call A GET "/audit/events?actor_id=$GHOST&limit=200"; expect 200 "A's admin asks the log for what they did, $1"
  truthy "d.items.length>0&&d.items.every(i=>i.action.startsWith('auth.'))" "  they signed in, and nothing else"
  call A GET "/audit/events?limit=200"
  truthy "(about=>about.length>0&&about.every(i=>i.actor_id!==$GHOST&&!d.items.some(j=>j.actor_id===$GHOST&&i.correlation_id&&j.correlation_id===i.correlation_id)))(d.items.filter(i=>(i.entity_type==='submission'&&i.entity_id===$VOTE_SUB)||(i.data&&i.data.submission_id===$VOTE_SUB)))" \
    "  and nothing about the response leads to them, not by the request either"
}
opens judge "$VOTE" "$VOTE_FILE" "$VOTE_SUB" "who is asked"
call judge GET "/workflow-tasks/$VOTE"; truthy "d.requester===null&&d.can_claim" "  and only learns that it is anonymous"
call A GET "/workflow-tasks/$VOTE"; truthy "d.requester===null&&d.request===null" "A's admin sees neither the sender nor the answers"
nobody_told "before it is decided"
call A POST /results/export "{\"form_id\":$(had form.anon),\"format\":\"csv\"}"; expect 200 "A's admin exports the responses"; without "$GHOST_WORDS" "  without the sender"
seen_by_others() { # what those who might notice are told, all of it
  local who path
  for who in judge A padmin; do
    for path in "/workflow-tasks/$VOTE" "/workflow-tasks/$VOTE/history" "/notifications?limit=100" "/audit/records/workflow_instance/$VOTE_RUN?limit=100" "/audit/records/submission/$VOTE_SUB?limit=100"; do
      call "$who" GET "$path"; printf '%s %s %s %s\n' "$who" "$path" "$CODE" "$BODY"
    done
  done
}
# not the notifications of a second workflow or the like: nothing else happens to these three now
UNAWARE="$(seen_by_others | grep -v '^  again ')"
call ghost GET "/workflow-tasks/$VOTE"; expect 200 "the sender has the role that is asked"; truthy "!d.can_claim&&!d.can_decide" "  and is told they can't decide it"
call ghost POST "/workflow-tasks/$VOTE/claim"; refused 403 workflow_tasks.own_request "they take it"
decide ghost "$VOTE" approved ghost-try; refused 403 workflow_tasks.own_request "they approve it"
decide ghost "$VOTE" rejected ghost-try "Thistlewick was here"; refused 403 workflow_tasks.own_request "they reject it"
same "$(seen_by_others | grep -v '^  again ')" "$UNAWARE" "nobody else can see that they tried: every answer is what it was"
nobody_told "after they tried"
call judge POST "/workflow-tasks/$VOTE/claim"; expect 200 "somebody else takes it"
decide judge "$VOTE" approved vote-judge; expect 200 "  and approves"
reaches "$VOTE_SUB" "$(had wf.vote)" "completed approved ok" "it ends approved"
# once it is over, who was asked keeps what they decided and no more
AS_ASKED=("200 /workflow-tasks/$VOTE" "200 /workflow-tasks/$VOTE/history" "200 /workflow-tasks?limit=200" "200 /workflow-tasks?status=done&limit=200" "404 /files/$VOTE_FILE"
  "404 /files/$VOTE_FILE/link" "403 $LISTED" "200 /notifications?limit=100" "403 /submissions/$VOTE_SUB" "403 /audit/records/workflow_instance/$VOTE_RUN"
  "403 /audit/records/submission/$VOTE_SUB" "403 /audit/events?limit=200")
nobody_told "at the end"
call judge GET "/workflow-tasks/$VOTE"; truthy "d.outcome==='approved'&&d.request===null&&d.decided_at" "who decided it reads their decision, no longer the answers"; without "$NOTE" "  not in any part of it"

echo "11. back to the sender, and again"
RETURNED=${SUB[later]}; open_task later return; FIRST=$TASK
call boss GET "/workflow-tasks/$FIRST"
truthy "d.returns_on_reject===true&&d.comment_required_on_reject===true&&d.requester.id===$LATER&&d.why.conditions[0].branch==='Headquarters$S'" "the manager is told that a rejection goes back, who asks, and why them"
call second GET "/workflow-tasks/$NEXT"; truthy "d.returns_on_reject===false" "an approval that ends with a rejection isn't marked so"
decide boss "$FIRST" rejected return-1 "Too short $S"; expect 200 "the manager rejects"
reaches "$RETURNED" "$(had wf.return)" "waiting - ask" "it waits for the sender"
open_task later return; REVISION=$TASK
call later GET "/workflow-tasks/$REVISION"; truthy "d.kind==='revision'&&d.can_resubmit&&d.returns_on_reject===false&&d.why.conditions.length===0" "the sender has it, to change"
call later GET "/workflow-tasks/$REVISION/form"; expect 200 "  and opens the form"
truthy "d.answers['$(had field.later.note)']==='$NOTE'" "  with what they answered"
call later POST "/workflow-tasks/$REVISION/resubmit" "{\"answers\":{\"$(had field.later.note)\":\"$NOTE again\"},\"decision_key\":\"again-$S\"}"; expect 200 "they send it again"
truthy "d.instance_id===$RETURN_RUN" "  into the same run"
reaches "$RETURNED" "$(had wf.return)" "waiting - ask" "it asks the manager again"
truthy "d[$RETURNED].runs.length===1&&d[$RETURNED].runs[0].run===$RETURN_RUN" "  in the same run"
open_task later return; SECOND_ROUND=$TASK
call boss GET "/workflow-tasks/$SECOND_ROUND"; truthy "d.request.answers.some(a=>a.answer==='$NOTE again')&&d.requester.id===$LATER" "  with the new answer"
decide boss "$SECOND_ROUND" approved return-2; expect 200 "the manager approves"
reaches "$RETURNED" "$(had wf.return)" "completed approved ok" "it ends approved"
call boss GET "/workflow-tasks/$FIRST"; truthy "d.outcome==='rejected'&&d.comment==='Too short $S'&&d.request===null&&d.why.conditions.length===0" "the manager still reads what they decided, no longer the answers or the conditions"
without "$NOTE|headquarters" "  not in any part of it"
call later GET "/submissions/$RETURNED"; truthy "d.decision.status==='approved'&&d.decision.reason===null&&d.decision.decided_at" "its sender reads that it was approved"
call boss GET "/audit/records/workflow_instance/$RETURN_RUN"; refused 403 auth.permissions_missing "the manager can't read the run's history"
call watcher GET "/audit/records/workflow_instance/$RETURN_RUN?limit=100"; expect 200 "with workflows:read only, one can"
truthy "(l=>l.length===2&&l.every(i=>i.data.node==='c'&&!('port' in i.data)&&!('branch_index' in i.data)))(d.items.filter(i=>i.data.node_type==='condition'))&&d.items.some(i=>i.data.node_type==='approval'&&i.data.port==='approved')" "  but not which way the condition went, which tells of the answers"
call A GET "/audit/records/workflow_instance/$RETURN_RUN?limit=100"
truthy "(l=>l.length===2&&l.every(i=>i.data.port==='hq'&&i.data.branch_index===0))(d.items.filter(i=>i.data.node_type==='condition'))" "  as an admin, who may read the response, does"

echo "10. the form is made anonymous after all that"
call A GET "/audit/records/workflow_instance/$RETURN_RUN?limit=100"
truthy "d.items.some(i=>i.action==='workflow.task_resubmitted'&&i.actor_id===$LATER)" "until then the run's history names the sender"
REQUEST=$(get "(d.items.find(i=>i.action==='workflow.task_resubmitted')||{}).correlation_id")
call A GET "/audit/events?actor_id=$LATER&limit=200"
truthy "['workflow.task_resubmitted','submission.edited'].every(a=>d.items.some(i=>i.action===a))" "  and the log finds what they did"
call A PATCH "/forms/$(had form.later)" '{"settings":{"anonymous":true}}'; need 200 "A makes the form anonymous"
GONE="$LATER_WORDS|headquarters"   # their unit's branch would tell too
RUN_LOG=("200 /audit/records/workflow_instance/$RETURN_RUN?limit=100" "200 /audit/records/submission/$RETURNED?limit=100"
  "200 /audit/events?entity_type=workflow_instance&limit=200" "200 /audit/events?entity_type=workflow_instance&entity_id=$RETURN_RUN&actor_id=$LATER"
  "200 /audit/events?entity_type=submission&limit=200" "200 /audit/events?entity_type=submission&entity_id=$RETURNED&actor_id=$LATER"
  "200 /audit/events?action_prefix=workflow.&actor_id=$LATER" "200 /audit/events?correlation_id=$REQUEST")
TASKS=(); for task in "$FIRST" "$REVISION" "$SECOND_ROUND"; do TASKS+=("200 /workflow-tasks/$task" "200 /workflow-tasks/$task/history"); done
for task in "$FIRST" "$SECOND_ROUND"; do
  sweep boss "$GONE" "200 /workflow-tasks/$task" "200 /workflow-tasks/$task/history"
  call boss GET "/workflow-tasks/$task"
  truthy "d.requester===null&&d.why.conditions.length===0&&d.why.rule===null&&d.why.path.length===0&&d.why.unit===null" "  nor says why the manager was asked"
done
sweep boss "$GONE" "200 /workflow-tasks?status=done&limit=200" "200 /notifications?limit=100"
sweep A "$GONE" "${TASKS[@]}" "200 /workflow-tasks?scope=all&status=done&limit=200" "${RUN_LOG[@]}"
sweep padmin "$GONE" "${TASKS[@]}" "${RUN_LOG[@]}"
sweep watcher "$GONE" "${TASKS[@]}" "200 /audit/records/workflow_instance/$RETURN_RUN?limit=100"
call A GET "/workflow-tasks/$SECOND_ROUND/history"
truthy "d.length===3&&d.every(t=>t.assignee===null&&t.decided_by===null)" "the history says neither who changed it nor who decided: that was the sender's manager"
call boss GET "/workflow-tasks/$SECOND_ROUND/history"
truthy "d.filter(t=>t.kind==='approval').every(t=>t.decided_by.id===$BOSS&&t.assignee.id===$BOSS)&&d.find(t=>t.kind==='revision').decided_by===null" "  but to the manager, who knows that they did"
for who in A padmin; do
  call $who GET "/audit/records/workflow_instance/$RETURN_RUN?limit=100"
  truthy "(l=>l.length===2&&l.every(i=>i.actor_id===null&&i.ip===null&&i.correlation_id===null))(d.items.filter(i=>i.action==='workflow.task_decided'))" "$who: nor does the run's log"; without "boss $FAMILY" "  in any part of it"
done
call A GET "/audit/events?actor_id=$BOSS&limit=200"
truthy "d.items.length>0&&!d.items.some(i=>i.data&&i.data.submission_id===$RETURNED)" "  nor can it be found by asking what the manager did"
call A GET "/audit/events?actor_id=$LATER&limit=200"
truthy "d.items.length>0&&d.items.every(i=>i.action.startsWith('auth.'))" "asked for what they did, the log has their sign-in and nothing else"
call A GET "/audit/events?correlation_id=$REQUEST"; truthy "d.items.length===0" "nor does it find anything by that request"
for path in "GET /submissions?form_id=$(had form.later)" "GET /submissions/$RETURNED" "GET /submissions/$RETURNED/detail" "POST /results/export"; do
  read -r method path <<< "$path"; json=""; [ "$method" = GET ] || json="{\"form_id\":$(had form.later),\"format\":\"csv\"}"
  call A "$method" "$path" "$json"
  if [ "$CODE" != 200 ]; then bad "$CODE (wanted 200) A: $path :: $(printf '%s' "$BODY" | head -c 200)"
  else without "$LATER_WORDS" "$path doesn't name them either"; fi
done
call A GET "/submissions?form_id=$(had form.later)"; truthy "d.total>0&&d.items.every(s=>s.anonymous&&s.user_id===null&&s.submitter_name===null)" "it is listed as anonymous"
call A GET "/submissions?form_id=$(had form.later)&submitter_search=a"; expect 200 "a search by name"; truthy "d.total===0" "  doesn't find it"
call later GET "/submissions/$RETURNED"; truthy "d.anonymous&&d.user_id===$LATER&&d.decision===null" "its sender still sees it as theirs, without what came of it"

# --- what the builder reads and writes -------------------------------------------------------

echo "14. the leave workflow goes on"
open_task long leave; LONG_HR=$TASK
call hr1 GET "/workflow-tasks/$LONG_HR"; truthy "d.title==='HR approval'&&d.can_claim&&d.why.conditions[0].branch==='Over 3 working days'" "HR is asked about the longer one, and told why"
decide hr1 "$LONG_HR" approved long-hr; expect 200 "HR approves"
reaches "${SUB[long]}" "$WF" "waiting - ask" "then the manager is asked"
for name in short long; do
  open_task $name leave; decide boss "$TASK" approved "$name-boss"; expect 200 "the manager approves the $name one"
  reaches "${SUB[$name]}" "$WF" "completed approved ok" "  and it ends approved"
  call A GET "/workflow-tasks/$TASK/history"; truthy "d.map(t=>t.title).join()==='$([ $name = short ] || echo 'HR approval,')Manager approval'" "  having asked: $([ $name = short ] || echo 'HR and ')the manager"
done

echo "12. who published it, and a form without its answer key"
call A GET "/workflows/$WF/versions"; truthy "d.length===1&&d[0].published_by_name==='Iso A'" "the list of versions says who published each"
call A GET "/workflows/$WF/versions/1"; truthy "d.published_by_name==='Iso A'" "so does the version"
QUIZ=$(had form.exam)
call A GET "/forms/$QUIZ"
truthy "['Helptext','tagged','Feedback','Answerkey','Accepted','Visibleif','Requiredif','Pattern','Validation','987.5','61.5'].every(w=>JSON.stringify(d).includes(w))" "the exam has an answer key, points, feedback and rules"
call A GET "/workflows/form-fields/$QUIZ"; expect 200 "the rule editor reads its questions"
truthy "d.questions.map(q=>q.key).join()==='colour,capital'&&d.questions[0].options.join()==='Red,Blue'&&d.hidden_fields.length===1&&d.hidden_fields[0].key==='region'" "  both, with the options and the hidden field"
truthy "Object.keys(d).sort().join()==='form_id,hidden_fields,name,questions'&&d.questions.every(q=>Object.keys(q).sort().join()==='config,key,options,question,type')" "  with the agreed keys and no other"
without "(Helptext|tagged|Feedback|Answerkey|Accepted|Visibleif|Requiredif|Pattern|Validation)$S|987\\.5|61\\.5" "  and nothing of the rest"
without '"(right_answer|score_weight|scoring|points|accepted|feedback|visible_if|required_if|validation|branching|help_text|tags|pass_mark)"' "  not even a name of it"

echo "13. a rule that isn't finished"
unfinished() { # unfinished NAME DOCUMENT CODE NODE FIELD WHAT
  call A POST /workflows "{\"name\":\"$1 $FAMILY\"}"; need 201 "A's draft $1"; local wf etag; wf=$(get d.id); etag=$(get d.draft_etag)
  call A PATCH "/workflows/$wf" "{\"document\":$2}" -H "If-Match: $etag"; expect 200 "$6 saves as a draft"; etag=$(get d.draft_etag)
  call A POST "/workflows/$wf/check"; truthy "d.issues.length===1&&d.issues[0].code==='workflow_checks.$3'&&d.issues[0].node_id==='$4'&&d.issues[0].field==='$5'" "  the check says $3, where it is, and nothing else"
  call A POST "/workflows/$wf/publish" "" -H "If-Match: $etag"; refused 422 workflows.not_publishable "  it can't be published"
  truthy "d.detail.length===1&&d.detail[0].code==='workflow_checks.$3'&&d.detail[0].field==='$5'" "  for that reason"
  call A GET "/workflows/$wf"; truthy "d.status==='draft'&&d.version===null&&d.draft_etag==='$etag'" "  and the draft is as it was saved"
}
for missing in "[{var:'q.start_date'},null]" "[null,{var:'q.end_date'}]"; do
  unfinished "No date" "$(doc "[['t','trigger','',{form_id:$A_FORM,fields:{working_days:{working_days_between:$missing}}}],['ok','end','',{}]]" "[['t','next','ok']]")" \
    dates_missing t config.fields.working_days "working days with a date not chosen yet"
done
unfinished "No unit" "$(doc "[['t','trigger','',{form_id:$A_FORM}],['c','condition','',{branches:[{id:'x',label:'',when:{'==':[{var:'requester.unit'},0]}}]}],['ok','end','',{}]]" \
  "[['t','next','c'],['c','x','ok'],['c','default','ok']]")" rule_unit_missing c config.branches.0.when "a condition on a unit not chosen yet"

# --- the worker's health ---------------------------------------------------------------------

echo "15. the worker's health"
monitor() { # monitor [SECRET]: as an uptime monitor, signed in as nobody
  local out; out="$(curl -s -w $'\n%{http_code}' ${1:+-H "Authorization: Bearer $1"} "$API/internal/jobs/health")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# The monitor's answer is about the event relay and the messages too. Deliveries
# don't run here: until they first do they have 5 minutes, from the monitor's first look
deadlines_run() { # the deadline job and the relay, and nothing else, until it has gone well
  local try
  for try in 1 2 3; do
    tick events.relay workflows.deadlines
    [ "$(get "d.ran.some(j=>j.name==='workflows.deadlines'&&j.ok)" 2>/dev/null)" = true ] && return 0
  done
  bad "the deadline job ran :: $(printf '%s' "$BODY" | head -c 300)"
}
PULSE_KEYS='deadlines_last_run_at,ok'
HEALTH_KEYS='checked_at,deadlines_alert_after_seconds,deadlines_last_run_at,failed_jobs_24h,ok,queues,runner'
call - GET /jobs/health; expect 401 "nobody signed in"
for who in A plain; do call $who GET /jobs/health; refused 403 auth.platform_admin_required "$who, who isn't a platform admin"; done
monitor; refused 401 jobs.invalid_cron_secret "the monitor without a secret"; without 'deadlines_last_run_at' "  is told nothing"
monitor "not-the-secret"; refused 401 jobs.invalid_cron_secret "the monitor with a wrong one"
call padmin GET /internal/jobs/health; refused 401 jobs.invalid_cron_secret "a platform admin without the secret"

deadlines_run   # as every tick, it looks at the clock too: an outage before this one is over
monitor "$CRON"; expect 200 "the deadline job has just run"
truthy "d.ok===true&&Object.keys(d).sort().join()==='$PULSE_KEYS'&&Math.abs(Date.now()-Date.parse(d.deadlines_last_run_at))<$ALERT_AFTER*1000" "  when it did, and no more"
RAN_AT=$(get d.deadlines_last_run_at)
call padmin GET /jobs/health; expect 200 "a platform admin reads the numbers"
truthy "Object.keys(d).sort().join()==='$HEALTH_KEYS'&&d.queues.every(q=>Object.keys(q).sort().join()==='depth,lag_seconds,name')" "  with the agreed keys and no other"
truthy "d.queues.map(q=>q.name).join()==='events,workflow_steps,deadlines,deliveries'&&d.queues.every(q=>Number.isInteger(q.depth)&&q.depth>=0&&(q.depth?Number.isInteger(q.lag_seconds)&&q.lag_seconds>=0:q.lag_seconds===null))&&Number.isInteger(d.failed_jobs_24h)" "  four queues, each with how many wait and since when"
truthy "d.ok===true&&d.runner==='inline'&&d.deadlines_alert_after_seconds===$ALERT_AFTER" "  on time, and late after $ALERT_AFTER seconds"

ALERT_FROM=$(($(wc -l < "$TMP/api.log") + 1))
alerts() { # alerts -> TOLD, how many emails since ALERT_FROM went to A's platform admin; MOST, the most anybody got; SAID, how often the log said it
  sleep 1   # they are written beside the answer
  tail -n "+$ALERT_FROM" "$TMP/api.log" | tr -d '\r' > "$TMP/alerts.log"
  TOLD=$(grep -acF "email (not sent) to $PADMIN_EMAIL:" "$TMP/alerts.log")
  MOST=$(grep -aoE 'email \(not sent\) to [^ ]+:' "$TMP/alerts.log" | sort | uniq -c | sort -rn | awk 'NR == 1 { print $1 }'); MOST="${MOST:-0}"
  SAID=$(grep -ac 'the workflow deadline job has not finished for' "$TMP/alerts.log")
}
echo "  the job stops for $((ALERT_AFTER + 5)) seconds"
sleep $((ALERT_AFTER + 5))
monitor "$CRON"; expect 503 "it is late"
truthy "d.ok===false&&d.deadlines_last_run_at==='$RAN_AT'&&Object.keys(d).sort().join()==='$PULSE_KEYS'" "  since then"
call padmin GET /jobs/health; expect 200 "a platform admin still reads the numbers"; truthy "d.ok===false&&d.deadlines_last_run_at==='$RAN_AT'" "  that say so"
alerts; same "$TOLD $SAID" "0 0" "asking alerts nobody"
tick -; alerts; same "$TOLD $MOST $SAID" "1 1 1" "the next tick, which runs no job, tells each platform admin once"
grep -aqF "email (not sent) to $PADMIN_EMAIL: " "$TMP/alerts.log" && grep -aq 'background jobs are not running' "$TMP/alerts.log" && pass "  by email" || bad "  by email :: $(head -c 400 "$TMP/alerts.log")"
BODY="$(cat "$TMP/alerts.log")"; without "$A_NAMES|$NOTE|$GHOST_WORDS|$LATER_WORDS" "  and names nobody"
tick -; tick -; alerts; same "$TOLD $MOST $SAID" "1 1 1" "two more ticks tell nobody again"
deadlines_run
monitor "$CRON"; expect 200 "the job ran again"; truthy "d.ok===true&&Date.parse(d.deadlines_last_run_at)>Date.parse('$RAN_AT')" "  and is on time"
call padmin GET /jobs/health; truthy "d.ok===true" "  for the platform admin too"
alerts; same "$TOLD $MOST $SAID" "1 1 1" "  without another email"
# ran JOB SECONDS|never: this API's own note of when that job last went well. The deployed
# API's notes have another prefix
ran() {
  api_py - "$1" "$2" 2>"$TMP/redis.log" <<'PYEOF' || bad "Redis :: $(tail -1 "$TMP/redis.log" | head -c 200)"
import sys
import time
from common.services.redis_client import get_redis, key
job, ago = sys.argv[1:3]
if ago == "never":
    get_redis().hdel(key("jobs", "runs"), f"done:{job}")
else:
    get_redis().hset(key("jobs", "runs"), f"done:{job}", str(int(time.time()) - int(ago)))
PYEOF
}
for job in notifications.deliver events.relay; do
  deadlines_run   # it is late after $ALERT_AFTER seconds
  ran $job 100000; monitor "$CRON"; expect 503 "the deadline job is on time, but $job last ran yesterday"
  truthy "d.ok===false&&Object.keys(d).sort().join()==='$PULSE_KEYS'" "  and the monitor is told no more than that"
  ran $job 5; monitor "$CRON"; expect 200 "  until it runs again"
done
# the last use of it
api_py scripts.py platform-admin "$PADMIN_EMAIL" --revoke > "$TMP/padmin.log" 2>&1 || note "the platform admin of A stays one until the end :: $(tail -1 "$TMP/padmin.log" | head -c 200)"

# --- the end ---------------------------------------------------------------------------------

# those of requests that were tried again, as the database had hung up, aren't findings
lost_ones=$(cat "$TMP"/lost.* 2>/dev/null | wc -l)
same "$(($(grep -ac "Exception in ASGI application" "$TMP/api.log") - lost_ones))" 0 "no request ended in a server error"
same "$(grep -acE "permission denied for|violates row-level security|InsufficientPrivilege" "$TMP/api.log")" 0 "the database refused the API nothing"
checks=$(cat "$TMP"/tally.* | wc -l); fails=$(cat "$TMP"/tally.* | grep -c FAIL)
echo "$fails finding(s) in $((checks)) checks"
[ "$fails" = 0 ]
