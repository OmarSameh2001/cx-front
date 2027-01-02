# What workflow-deadlines-curl.sh and workflow-deadlines-edge-curl.sh share
# (E3.6): the fixture, the APIs and the stand-in Teams, running the jobs,
# reading what the database has, and moving the times of the script's own tasks.
# Sourced, not run: it starts everything and removes it when the script ends.
#
# The script sets first: SELF (its file name), TAG (of its two organisations),
# PORT and PORT2 (its two APIs), TPORT (the stand-in Teams), NET (an address
# range of its own for the rate limits, 10.NET.x.1), and SLACK and PHONES (the
# providers of Slack and of SMS and WhatsApp, empty for off).
TRIES="${TRIES:-4}"
API="http://localhost:$PORT"
API2="http://localhost:$PORT2"
MOCK="http://localhost:$TPORT"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
IP="10.$NET.$((RANDOM % 250 + 1)).1"
CRON="${JOBS_CRON_SECRET:-$(grep -E '^JOBS_CRON_SECRET=' "$API_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r"')}"
API_PID=""; API2_PID=""; MOCK_PID=""; HELD_PID=""; A_ORG=""; B_ORG=""
declare -A SUB F   # SUB[r1]: a response. F[leave.form], F[leave.start]: a form and its questions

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
api_py() { (cd "$API_DIR" && PYTHONUTF8=1 "$PY" "$@"); }
# together COMMAND...: at the same time. A failed setup in one stops the run
together() {
  local command pid pids=() failed=0
  for command in "$@"; do ( eval "$command"; true ) & pids+=($!); done
  for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
  [ "$failed" = 0 ] || exit 2
}
seen() { # seen FILE PATTERN SECONDS: until a line of the file matches
  local i
  for i in $(seq 1 $(($3 * 5))); do grep -qE "$2" "$1" 2>/dev/null && return 0; sleep 0.2; done
  return 1
}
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
own = ("organisation_id IN :ids AND organisation_id IN (SELECT id FROM organisations WHERE name IN :names)")
with system_session() as db:
    # a workflow's versions, instances and tasks cascade. Nothing else would
    # take the events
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
# kill_worker PID: at once, with no chance to finish anything
kill_worker() { "$PY" -I -c 'import os, signal, sys; os.kill(int(sys.argv[1]), getattr(signal, "SIGKILL", signal.SIGTERM))' "$1"; }
cleanup() {
  local status=$?
  touch "$TMP/let_go"   # a row the script still holds
  # first, as it may stand still in a step and hold what is removed below
  [ -n "$HELD_PID" ] && kill_worker "$HELD_PID" 2>/dev/null
  [ -n "$API2_PID" ] && kill "$API2_PID" 2>/dev/null
  if [ -n "$A_ORG" ]; then
    if [ "${KEEP:-}" = 1 ]; then
      echo "kept: remove them with  bash e2e/$SELF remove $A_ORG $B_ORG"
    elif ! remove_all "$A_ORG" "$B_ORG" > "$TMP/remove.log" 2>&1; then
      # their admins' password is in git, so they mustn't stay unnoticed
      echo "  FAIL  the two test organisations are still in the database: $(tail -3 "$TMP/remove.log" | head -c 600)"
      echo "        bash e2e/$SELF remove $A_ORG $B_ORG"
      status=1
    fi
  fi
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null
  [ -n "$MOCK_PID" ] && kill "$MOCK_PID" 2>/dev/null
  rm -rf "$TMP"
  exit "$status"
}
wait_for() { # wait_for URL SECONDS LOG
  for _ in $(seq 1 "$2"); do curl -s -o /dev/null "$1" && return 0; sleep 1; done
  stop "$1 didn't answer :: $(tail -5 "$3" 2>/dev/null)"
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
    print('migrated' if connection.execute(text('''
        select to_regclass('public.business_calendars') is not null and 4 = (select count(*) from pg_attribute
          where attrelid = to_regclass('public.workflow_tasks') and not attisdropped
          and attname in ('due_at', 'timer_at', 'reminded_at', 'overdue_at'))''')).scalar() else 'old')" 2>"$TMP/who.log" | tr -d '\r' | tr '\n' ' ')"
case "$WHO" in
  "cx_app cx_system migrated ") ;;
  "cx_app cx_system old ") stop "the 4b5c6d7e8f9a migration (business_calendars and deadlines, E3.6) isn't applied to this database. Nothing was written" ;;
  *) stop "the API would sign in as '${WHO% }', not as cx_app and cx_system (scripts.py db:roles) :: $(tail -1 "$TMP/who.log" | head -c 300)" ;;
esac

[ -n "$CRON" ] || stop "no JOBS_CRON_SECRET in the environment or in cx-api/.env: the jobs can't be run"
[ "$(api_py -c "import db; from common.services import secrets; print(secrets.enabled())" 2>/dev/null | tr -d '\r')" = True ] \
  || stop "SECRETS_KEY isn't in cx-api/.env: a Teams webhook can't be saved"
# Jobs claim a Redis key per interval, which the deployed API shares: with a
# prefix of its own each of these APIs ticks when it's asked to.
P1="$TAG-$$:"; P2="$TAG-$$-2:"
export REDIS_KEY_PREFIX="$P1"
api_py -c "
import sys
from common.services.redis_client import get_redis
client = get_redis()
sys.exit(0 if client is not None and client.ping() else 1)" > "$TMP/redis.log" 2>&1 \
  || stop "Redis isn't configured or doesn't answer: a tick would run every job, purges included. Nothing was written"
JOBS="$(api_py -c "from common.worker.registry import JOBS; print(*JOBS)" 2>"$TMP/redis.log" | tail -1 | tr -d '\r')"
[[ " $JOBS " == *" workflows.deadlines "* ]] || stop "this cx-api has no job workflows.deadlines :: $(tail -2 "$TMP/redis.log")"

# the same for both APIs. The job puts off a run it couldn't handle, such as one
# still locked by a killed worker, for 3 seconds instead of 5 minutes
# one admin does here what an organisation does in a day
export WORKFLOW_CHECKS_PER_MINUTE="${WORKFLOW_CHECKS_PER_MINUTE:-1000}" WORKFLOW_SIMULATIONS_PER_MINUTE="${WORKFLOW_SIMULATIONS_PER_MINUTE:-1000}"
export DELEGATIONS_PER_MINUTE="${DELEGATIONS_PER_MINUTE:-1000}" DELEGATIONS_PER_HOUR="${DELEGATIONS_PER_HOUR:-1000}"
export IMPORTS_PER_MINUTE="${IMPORTS_PER_MINUTE:-1000}"
export JOBS_RUNNER=inline WORKFLOWS_DEADLINE_RETRY_SECONDS=3 NOTIFICATIONS_DEFAULT_LOCALE=en
export EMAIL_PROVIDERS=log TEAMS_PROVIDERS=webhook SLACK_PROVIDERS="$SLACK" SMS_PROVIDERS="$PHONES" WHATSAPP_PROVIDERS="$PHONES"
export CONNECTORS_ALLOW_PRIVATE_URLS=true WORKFLOWS_RUN_MAX_SECONDS=100 WORKFLOWS_DEADLINE_MAX_SECONDS=100

# An API like the other, but the reminder and the deadline of the run named in a
# file do everything and then stand still before it is saved. It is killed there.
cat > "$TMP/holding_api.py" <<'PYEOF'
import os
import sys
import time

sys.path.insert(0, os.getcwd())
import uvicorn  # noqa: E402

from main import app  # noqa: E402
from modules.workflows import deadlines  # noqa: E402

port, which = int(sys.argv[1]), sys.argv[2]


def held(real):
    def step_held(step, *args):
        real(step, *args)
        with open(which) as file:
            if file.read().strip() != str(step.instance.id):
                return
        step.db.flush()  # written, not committed
        print("HOLDING", os.getpid(), step.instance.id, flush=True)
        time.sleep(25)  # the server ends it after 30
    return step_held


deadlines._pass, deadlines._remind = held(deadlines._pass), held(deadlines._remind)
uvicorn.run(app, host="127.0.0.1", port=port)
PYEOF
echo 0 > "$TMP/held_run"

echo "start the APIs, the stand-in Teams and the fixture"
# whatever answers there already would be tested in place of these
for url in "$API/docs" "$API2/docs" "$MOCK/health"; do
  curl -s -o /dev/null --max-time 5 "$url" && stop "something already answers at $url"
done
trap cleanup EXIT
MOCK_TEAMS_PORT=$TPORT node "$HERE/mock-teams.mjs" > "$TMP/teams.log" 2>&1 & MOCK_PID=$!
(cd "$API_DIR" && exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
FIX="$(api_py scripts.py e2e:isolation --tag "$TAG" 2>"$TMP/fixture.log" | tail -1)"
A_ORG=$(echo "$FIX" | js d.A.org_id 2>/dev/null); B_ORG=$(echo "$FIX" | js d.B.org_id 2>/dev/null)
[[ "$A_ORG" =~ ^[0-9]+$ && "$B_ORG" =~ ^[0-9]+$ ]] || { A_ORG=""; stop "no fixture (after a KEEP=1 run, use 'remove' first) :: $(tail -3 "$TMP/fixture.log" | head -c 600)"; }
A_UNIT=$(echo "$FIX" | js d.A.unit_id); B_UNIT=$(echo "$FIX" | js d.B.unit_id); B_ADMIN=$(echo "$FIX" | js d.B.employee_id)
wait_for "$API/docs" 90 "$TMP/api.log"
wait_for "$MOCK/health" 15 "$TMP/teams.log"
(cd "$API_DIR" && REDIS_KEY_PREFIX="$P2" PYTHONUTF8=1 exec "$PY" "$TMP/holding_api.py" "$PORT2" "$TMP/held_run" > "$TMP/holding.log" 2>&1) & API2_PID=$!
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in"
login B "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin signs in"
echo "  A is organisation $A_ORG, B is $B_ORG"

# --- running the jobs ----------------------------------------------------------------------

# ready 1|2 JOB...: the next tick of that API runs these jobs. Every other one
# is marked as just run, under that API's own Redis prefix.
ready() {
  local prefix="$P1" try; [ "$1" = 2 ] && prefix="$P2"; shift
  for try in 1 2 3; do   # the network drops now and then
    ( export REDIS_KEY_PREFIX="$prefix"; api_py - "$JOBS" "$@" ) 2>"$TMP/redis.log" <<'PYEOF' && return 0
import sys
from common.services.redis_client import get_redis, key
r = get_redis()
for name in sys.argv[1].split():
    if name in sys.argv[2:]:
        r.delete(key("jobs", "due", name))
    else:
        r.set(key("jobs", "due", name), "1", ex=600)
PYEOF
    sleep 3
  done
  stop "Redis :: $(tail -2 "$TMP/redis.log")"
}
# knock 1|2 JOB...: the tick itself, once these are ready
knock() {
  local url="$API"; [ "$1" = 2 ] && url="$API2"; shift
  local names; names="$(printf "'%s'," "$@")"
  local out; out="$(curl -s --max-time 240 -X POST -H "Authorization: Bearer $CRON" -w $'\n%{http_code}' "$url/internal/jobs/tick")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
  if [ "$CODE" != 200 ]; then bad "$CODE the tick :: $(echo "$BODY" | head -c 300)"
  elif [ "$(get "[$names].every(n=>d.ran.some(j=>j.name===n&&j.ok))")" != true ]; then
    # a dropped connection fails a run and the next one goes on
    printf '  note  a job of this tick did not run or failed: %s\n' "$(get "JSON.stringify(d.ran.filter(j=>!j.ok))" | head -c 300)"
  fi
}
tick() { ready "$@"; knock "$@"; }

# state SUBMISSION...: BODY becomes what the database has of the workflow run of
# each of these responses (of A or B), by the response's id, or by "id/Name" of
# the workflow for a response that started several. Read as the system.
state() {
  local try
  for try in 1 2 3; do
    BODY="$(api_py - "$A_ORG" "$B_ORG" "$@" <<'PYEOF' 2>>"$TMP/state.log" | tr -d '\r' | tail -1
import json
import sys
from collections import Counter
from sqlalchemy import bindparam, text
from db import system_session

TEMPLATES = ("approval", "approval_due", "reminder", "overdue", "escalated", "escalated_to_you", "approved", "rejected",
             "rejected_because", "task", "task_due", "returned")
ACTIONS = ("instance_started", "deadline_reminded", "deadline_passed", "task_reassigned", "task_decided", "instance_finished", "instance_failed")
READ = text("""
select i.submission_id as sub, json_build_object(
  'run', i.id, 'organisation', i.organisation_id, 'workflow', i.workflow_id, 'flow', f.name, 'form', s.form_id, 'status', i.status,
  'outcome', i.outcome, 'node', i.current_node_id, 'error', i.error,
  'tasks', (select coalesce(json_agg(json_build_object(
      'id', t.id, 'kind', t.kind, 'node', t.node_id, 'title', t.title, 'status', t.status, 'assignee', t.assignee_id, 'role', t.role_id,
      'opened', t.opened_at, 'due', t.due_at, 'timer', t.timer_at, 'reminded', t.reminded_at, 'overdue', t.overdue_at,
      'outcome', t.outcome, 'by', t.decided_by) order by t.round, t.position), '[]')
    from workflow_tasks t where t.instance_id = i.id),
  'breaches', (select coalesce(json_agg(e.payload order by e.id), '[]') from event_outbox e
    where e.event_type = 'sla.breached' and e.aggregate_type = 'workflow_instance' and e.aggregate_id = i.id),
  'log', (select coalesce(json_agg(json_build_object('action', a.action, 'actor', a.actor_id, 'data', a.data) order by a.id), '[]')
    from audit_events a where a.entity_type = 'workflow_instance' and a.entity_id = i.id),
  'told', (select coalesce(json_agg(json_build_object('organisation', n.organisation_id, 'to', n.recipient_id,
      'template', n.template, 'link', n.link, 'params', n.params) order by n.id), '[]')
    from notifications n where n.organisation_id in :orgs and n.params->>'submission_id' = i.submission_id::text),
  'sent', (select coalesce(json_agg(json_build_object('organisation', m.organisation_id, 'to', m.recipient_id,
      'channel', m.channel, 'address', m.address, 'template', m.template, 'link', m.link, 'params', m.params, 'locale', m.locale,
      'status', m.status) order by m.id), '[]')
    from notification_deliveries m where m.organisation_id in :orgs and m.params->>'submission_id' = i.submission_id::text)
) as found
from workflow_instances i join workflows f on f.id = i.workflow_id join submissions s on s.id = i.submission_id
where i.organisation_id in :orgs and i.submission_id in :subs
""").bindparams(bindparam("orgs", expanding=True), bindparam("subs", expanding=True))


def by_template(rows):
    found = {name: [] for name in TEMPLATES}
    for row in rows:
        found.setdefault(row["template"].removeprefix("workflow."), []).append(row)
    return found


out = {}
with system_session() as db:
    found = db.execute(READ, {"orgs": [int(o) for o in sys.argv[1:3]], "subs": [int(s) for s in sys.argv[3:]]}).all()
    several = Counter(sub for sub, _ in found)
    for sub, run in found:
        done = [entry["action"].removeprefix("workflow.") for entry in run["log"]]
        run["n"] = {**dict.fromkeys(ACTIONS, 0), **Counter(done), "breached": len(run["breaches"])}
        run["entry"] = {name: {**entry["data"], "actor": entry["actor"]} for name, entry in zip(done, run["log"])}
        run["ports"] = {e["data"]["node"]: e["data"].get("port") for e in run["log"] if e["action"] == "workflow.step"}
        for node in ("ask", "hr"):
            run[node] = next((t for t in reversed(run["tasks"]) if t["node"] == node), None)
        if several[sub] > 1:
            # messages are found by their response, which has several runs here:
            # a run's own name its step, or its workflow where a step has no name
            own = {t["title"] for t in run["tasks"]} | {run["flow"]}
            for kind in ("told", "sent"):
                run[kind] = [m for m in run[kind] if m["params"].get("step") in own]
        run["told"], run["sent"] = by_template(run["told"]), by_template(run["sent"])
        run["flow"] = run["flow"].rpartition(" ")[0]  # without the script's stamp
        out[sub if several[sub] == 1 else f"{sub}/{run['flow']}"] = run
print(json.dumps(out))
PYEOF
)"
    [ "${BODY:0:1}" = "{" ] && return 0
    sleep 3
  done
  stop "the database couldn't be read :: $(tail -2 "$TMP/state.log" | head -c 400)"
}
holds() { # holds SUBMISSION "JS of r, its run" WHAT
  if [ "$(echo "$BODY" | js "(r=>!!($2))(d['$1'])" 2>/dev/null)" = true ]; then pass "$3"
  else bad "$3 :: $(echo "$BODY" | js "(r=>r?JSON.stringify({status:r.status,outcome:r.outcome,node:r.node,error:r.error,n:r.n,ask:r.ask,hr:r.hr,ports:r.ports,entry:r.entry}):'no run')(d['$1'])" 2>&1 | head -c 1500)"; fi
}
# the escalation of the leave workflow, once and whole
ONCE="r.n.breached===1&&r.n.deadline_passed===1&&r.n.task_reassigned===1&&r.told.escalated_to_you.length===1&&r.told.overdue.length===0"
# pass_time reminder|deadline SUBMISSION[/Name][:MINUTES]...: moves the open
# tasks of each run back so far that their reminder or deadline was MINUTES (1) ago.
# Only in this script's two organisations, by their names.
pass_time() {
  local moved; moved="$(api_py - "$TAG" "$A_ORG" "$B_ORG" "$@" <<'PYEOF' 2>>"$TMP/state.log" | tr -d '\r' | tail -1
import sys
from sqlalchemy import bindparam, text
from db import system_session
from scripts import _e2e_isolation_names

tag, a, b, to, *which = sys.argv[1:]
MOVE = text("""
update workflow_tasks t set opened_at = t.opened_at - s.gone, timer_at = t.timer_at - s.gone, due_at = t.due_at - s.gone
from (select w.id, case when :to = 'deadline' then w.due_at else w.timer_at end - now() + make_interval(mins => :minutes) as gone
      from workflow_tasks w join workflow_instances i on i.id = w.instance_id join workflows f on f.id = i.workflow_id
      where (:flow = '' or f.name like :flow || ' %') and i.submission_id = :sub and i.status = 'waiting' and i.round = w.round
        and w.status = 'open' and w.timer_at is not null) s
where t.id = s.id and t.organisation_id in :ids
  and t.organisation_id in (select id from organisations where name in :names)
returning t.instance_id
""").bindparams(bindparam("ids", expanding=True), bindparam("names", expanding=True))
moved = 0
with system_session() as db:
    for one in which:
        run, _, minutes = one.partition(":")
        sub, _, flow = run.partition("/")
        moved += len(set(db.scalars(MOVE, {
            "to": to, "minutes": int(minutes or 1), "sub": int(sub), "flow": flow, "ids": [int(a), int(b)],
            "names": list(_e2e_isolation_names(tag).values()),
        })))
    db.commit()
print(moved)
PYEOF
)"
  [ "$moved" = $(($# - 1)) ] || bad "the times of $(($# - 1)) run(s) were moved ($1): got '$moved' :: $(tail -1 "$TMP/state.log" | head -c 300)"
}
# hold_response SUBMISSION: holds that response's row, which the job and a
# decision both take first, until two wait for it. In $TMP/row.log: HELD, then
# ONE and TWO as they come. They are let go 4 seconds after the first at the
# latest, as the job gives up after 5
hold_response() {
  api_py - "$TAG" "$1" > "$TMP/row.log" 2>>"$TMP/state.log" <<'PYEOF'
import sys
import time
from sqlalchemy import bindparam, text
from db import system_session
from scripts import _e2e_isolation_names

HOLD = text("select id from submissions where id = :sub and organisation_id in "
            "(select id from organisations where name in :names) for update").bindparams(bindparam("names", expanding=True))
# the first waits for this transaction, those behind it for the row's place in the queue
WAITING = text("""
select count(*) from pg_locks where not granted and (
  (locktype = 'transactionid' and transactionid = pg_current_xact_id()::xid)
  or (locktype = 'tuple' and relation = 'public.submissions'::regclass
      and database = (select oid from pg_database where datname = current_database())))
""")
with system_session() as db:
    if db.scalar(HOLD, {"sub": int(sys.argv[2]), "names": list(_e2e_isolation_names(sys.argv[1]).values())}) is None:
        sys.exit("not a response of this script's organisations")
    print("HELD", flush=True)
    started, first = time.monotonic(), None
    while time.monotonic() - started < 40:
        waiting = db.scalar(WAITING)
        if waiting and first is None:
            first = time.monotonic()
            print("ONE", flush=True)
        if waiting >= 2:
            print("TWO", flush=True)
            break
        if first is not None and time.monotonic() - first > 4:
            break
        time.sleep(0.1)
    db.rollback()
PYEOF
}

grab() { # grab SUBMISSION: hold_response beside this shell, as $ROW, once it holds it
  : > "$TMP/row.log"   # here, so that nobody reads what the one before wrote
  hold_response "$1" & ROW=$!
  seen "$TMP/row.log" '^HELD' 30 || stop "the response couldn't be held :: $(tail -2 "$TMP/state.log" | head -c 300)"
}

# --- people, forms, workflows and responses ---------------------------------------------------

S=$(date +%s)
SECRET="Zanzibar$S"    # an answer: never in a message or the audit log
FAMILY="Qutaiba$S"     # everybody's last name: neither
# Is a task's deadline right? Counted again from the calendar, a minute of the
# clock at a time and with nothing of cx-api, to compare to the microsecond.
cat > "$TMP/clock.py" <<'PYEOF'
import json
import sys
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

calendar, sub, node, to_due, to_timer = json.loads(sys.argv[1]), sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5])
every_hour, off_hours = "calendar" in sys.argv[6:], "closed" in sys.argv[6:]
zone, off = ZoneInfo(calendar["timezone"]), {h["date"] for h in calendar["holidays"]}


def working(moment):
    here = moment.astimezone(zone)
    return (
        here.isoweekday() not in calendar["weekend_days"] and here.date().isoformat() not in off
        and calendar["work_start"] <= here.strftime("%H:%M") < calendar["work_end"]
    )


def after(moment, minutes):
    left = timedelta(minutes=minutes)
    if every_hour:
        return moment + left
    while True:
        following = moment.replace(second=0, microsecond=0) + timedelta(minutes=1)
        if working(moment):
            if left <= following - moment:
                return moment + left
            left -= following - moment
        moment = following


run = json.load(sys.stdin)[sub]
task = run[node]
opened, due, timer = (datetime.fromisoformat(task[name]) for name in ("opened", "due", "timer"))
wanted = after(opened, to_due), after(opened, to_timer)
text = wanted[0].astimezone(zone).strftime("%Y-%m-%d %H:%M")
said = [m["params"].get("due") for m in run["told"]["approval_due"] if m["params"]["step"] == task["title"]]
if off_hours and working(opened):
    print(f"opened {opened}, which is in working hours")
elif (due, timer) != wanted:
    print(f"opened {opened}: due {due} and looked at {timer}, wanted {wanted[0]} and {wanted[1]}")
elif said[-1:] != [text]:  # the last, as each turn and round has a message of its own
    print(f"the message says {said}, wanted {text}")
else:
    print("right")
PYEOF
# due_right CALENDAR SUBMISSION[/Name] NODE MINUTES MINUTES_TO_TIMER WHAT [calendar|closed]
# calendar: every hour counts. closed: it was also opened outside working hours
due_right() {
  same "$(echo "$BODY" | PYTHONUTF8=1 "$PY" -I "$TMP/clock.py" "$1" "$2" "$3" "$4" "$5" "${@:7}" 2>&1 | tail -1 | tr -d '\r')" right "$6"
}
publish() { # publish JAR NAME DOCUMENT
  call "$1" POST /workflows "{\"name\":\"$2 $S\",\"document\":$3}"; need 201 "$1's workflow $2"
  call "$1" POST "/workflows/$(get d.id)/publish" "" -H "If-Match: $(get d.draft_etag)"; expect 200 "$1 publishes \"$2\""
  need 200 "$1's workflow $2 is live"
}
hire() { # hire JAR NAME UNIT EXTRA_JSON: signs them in as jar NAME; the id goes to a file
  call "$1" POST /employees "{\"first_name\":\"$2\",\"last_name\":\"$FAMILY\",\"username\":\"wd_$2_$S\",\"email\":\"wd-$2-$S@example.com\",\"password\":\"secret123\",\"unit_id\":$3$4}"
  need 201 "$1's employee $2"; get d.id > "$TMP/id.$2"
  login "$2" "wd-$2-$S@example.com" secret123; need 200 "$2 signs in"
}
make_form() { # make_form JAR KEY NAME [MORE_JSON]: F gets it
  call "$1" POST /forms "{\"name\":\"$3 $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"]${4:-},\"fields\":[
    {\"key\":\"leave_type\",\"question\":\"Leave type\",\"type\":\"single_choice\",\"options\":[\"Annual\",\"Sick\",\"Unpaid\"],\"is_required\":true,\"order\":0},
    {\"key\":\"start_date\",\"question\":\"Start date\",\"type\":\"date\",\"is_required\":true,\"order\":1},
    {\"key\":\"end_date\",\"question\":\"End date\",\"type\":\"date\",\"is_required\":true,\"order\":2},
    {\"key\":\"reason\",\"question\":\"Reason\",\"type\":\"long_text\",\"order\":3}]}"
  need 201 "$1's form $3"
  F[$2.form]=$(get d.id)
  local key; for key in leave_type start_date end_date reason; do F[$2.$key]=$(get "d.fields.find(f=>f.key==='$key').id"); done
}
send() { # send NAME JAR FORM_KEY START END: answers the form; the response's id goes to a file
  call "$2" POST /submissions/start "{\"form_id\":${F[$3.form]}}"; need 201 "$2 starts a response"
  local id; id=$(get d.id)
  call "$2" POST "/submissions/$id/submit" "{\"answers\":{\"${F[$3.leave_type]}\":\"Annual\",\"${F[$3.start_date]}\":\"$4\",\"${F[$3.end_date]}\":\"$5\",\"${F[$3.reason]}\":\"$SECRET\"}}"
  need 200 "$2 submits it"
  echo "$id" > "$TMP/sub.$1"
}
lane() { # lane JAR SPEC...: this person's responses, one after the other
  local jar="$1" spec who rest; shift
  for spec in "$@"; do
    read -r rest who rest <<< "$spec"
    # shellcheck disable=SC2086
    [ "$who" != "$jar" ] || send $spec
  done
}
STARTED="s=>d[s]&&d[s].status==='waiting'&&d[s].ask&&d[s].ask.due"
# launch "NAME JAR FORM_KEY START END"...: SUB[NAME] becomes a response whose
# workflow waits for its first approval, with a deadline. One whose event or step an
# older API took has none, and is sent again
launch() {
  local specs=("$@") try i spec name jar rest pid pids late left list=()
  for try in $(seq 1 "$TRIES"); do
    pids=()
    for jar in $(printf '%s\n' "${specs[@]}" | awk '{print $2}' | sort -u); do ( lane "$jar" "${specs[@]}"; true ) & pids+=($!); done
    for pid in "${pids[@]}"; do wait "$pid" || exit 2; done
    list=()
    for spec in "${specs[@]}"; do read -r name rest <<< "$spec"; SUB[$name]=$(cat "$TMP/sub.$name"); list+=("${SUB[$name]}"); done
    for i in 1 2 3 4 5; do
      tick 1 events.relay workflows.run
      state "${list[@]}"
      late=" $(get "[$(IFS=,; echo "${list[*]}")].filter(s=>!($STARTED)(s)).join(' ')") "
      [ -n "${late// /}" ] || return 0
      sleep 2   # another relay has it, or a backlog is before it
    done
    left=()
    for spec in "${specs[@]}"; do read -r name rest <<< "$spec"; [[ "$late" != *" ${SUB[$name]} "* ]] || left+=("$spec"); done
    echo "  note  no deadline on the runs of$late(another API, of an older version, may have taken them). Sending again ($try of $TRIES)"
    specs=("${left[@]}")
  done
  stop "no run with a deadline for$late:: $(echo "$BODY" | head -c 600) :: if the deployed API keeps taking them, deploy this version or pause its tick"
}
decide() { # decide JAR TASK OUTCOME KEY [COMMENT]
  call "$1" POST "/workflow-tasks/$2/decide" "{\"outcome\":\"$3\",\"decision_key\":\"$4-$S\"${5:+,\"comment\":\"$5\"}}"
}

# posts A's Teams messages to its webhook, and marks the two organisations'
# emails as skipped: the addresses aren't anyone's
post_own() {
  api_py - "$TAG" "$A_ORG" "$B_ORG" <<'PYEOF' >/dev/null 2>"$TMP/post.log" || bad "A's Teams messages were posted :: $(tail -1 "$TMP/post.log" | head -c 300)"
import sys
from sqlalchemy import select
import models  # noqa: F401
from common.db_scope import organisation_scope
from db import system_session
from modules.notifications import service
from modules.notifications.model import NotificationDelivery as Delivery
from modules.organisations.model import Organisation
from scripts import _e2e_isolation_names

names, ids = list(_e2e_isolation_names(sys.argv[1]).values()), [int(o) for o in sys.argv[2:4]]
with system_session() as db:
    own = select(Organisation.id).where(Organisation.id.in_(ids), Organisation.name.in_(names))
    rows = db.scalars(select(Delivery).where(Delivery.organisation_id.in_(own), Delivery.status != "sent").with_for_update()).all()
    for row in rows:
        if row.channel == "teams":
            with organisation_scope(db, row.organisation_id):
                service.send_one(row)
        else:
            row.status = "skipped"
    db.commit()
PYEOF
}

# meet SUBMISSION FIRST SECOND: runs two commands that both need this response,
# the first of them first in the queue for it
meet() {
  local one two
  grab "$1"
  ( eval "$2" ) & one=$!
  seen "$TMP/row.log" '^ONE' 30
  ( eval "$3" ) & two=$!
  wait "$one" "$two" "$ROW"
  grep -q '^TWO' "$TMP/row.log" || echo "  note  the two didn't wait for the same response at once"
}
# catch_worker SUBMISSION reminder|deadline SUBMISSION[:MINUTES]...: the times of
# these pass and the second API's tick comes to the first of them, which has to be
# the longest due, and stands still inside it. False when it never got there
catch_worker() {
  state "$1"; get "d['$1'].run" > "$TMP/held_run"; shift
  ready 2 workflows.deadlines
  pass_time "$@"
  ( curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $CRON" "$API2/internal/jobs/tick" > "$TMP/killed.code" ) & KNOCK=$!
  if seen "$TMP/holding.log" "^HOLDING [0-9]+ $(cat "$TMP/held_run")\b" 25; then
    HELD_PID="$(sed -n 's/^HOLDING \([0-9]*\).*/\1/p' "$TMP/holding.log" | tail -1)"; return 0
  fi
  wait "$KNOCK"
  echo "  note  the worker didn't get to the step before another one did"
  return 1
}
kill_caught() { # the worker that catch_worker caught, and its API in any case
  if [ -z "$HELD_PID" ]; then bad "a worker was caught inside the step :: $(tail -3 "$TMP/holding.log" | head -c 400)"
  elif ! kill_worker "$HELD_PID" 2>"$TMP/kill.log"; then bad "the worker was killed :: $(tail -1 "$TMP/kill.log")"
  else
    wait "$KNOCK"; same "$(cat "$TMP/killed.code")" 000 "the worker was killed there: its tick never answered"
    HELD_PID=""
  fi
  kill "$API2_PID" 2>/dev/null; wait "$API2_PID" 2>/dev/null
  API2_PID=""
}
finish() { # the last checks, and the exit status
  same "$(cat "$TMP/api.log" "$TMP/api2.log" 2>/dev/null | grep -c "Exception in ASGI application")" 0 "no request ended in a server error"
  same "$(cat "$TMP/api.log" "$TMP/api2.log" 2>/dev/null | grep -cE "permission denied for|violates row-level security|InsufficientPrivilege")" 0 "the database refused the API nothing"
  local checks fails; checks=$(cat "$TMP"/tally.* | wc -l); fails=$(cat "$TMP"/tally.* | grep -c FAIL)
  echo "$fails finding(s) in $checks checks"
  [ "$fails" = 0 ]
}
