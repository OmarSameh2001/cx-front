#!/usr/bin/env bash
# Approvals and tasks (E3.5) with plain curl, against the real database and an
# API signed in as cx_app and cx_system. Needs the 3a4b5c6d7e8f migration
# (workflow_tasks).
#
# Two organisations. In A, one response starts five workflows: its sender's
# manager approves (gate G1), anyone in HR approves, two people approve in
# turn, a rejection goes back to the sender who changes the response and sends
# it again, and one that is given to somebody else. Its event is replayed and
# starts nothing more. The same decision is sent twice at once, and two people
# take the same task at once. Who decided reads only their own decision once it is
# over, and the sender why it was rejected. B asks for every endpoint with A's ids, and the
# database is asked directly, as cx_app, and rolled back.
#
# BEWARE: a tick isn't limited to these two organisations. It handles the
# pending events and due workflows of EVERY organisation in this shared
# database, as the deployed API's own tick does each minute. See
# workflow-engine-curl.sh, which this shares its first part with, also for why
# a response is sent again when another API took its event.
#
# Needs both roles' URLs: from cx-api/db-roles/.env (scripts.py db:roles) if
# it's there, or else from cx-api/.env. Needs JOBS_CRON_SECRET (cx-api/.env)
# and Redis. Starts its own cx-api on $PORT (default 8031), stopped at the end.
# Writes: the two organisations of the isolation fixture (tag wftasks) and
# everything in them, removed at the end (KEEP=1 keeps them).
#   Usage: bash e2e/workflow-tasks-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/workflow-tasks-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
export WORKFLOW_CHECKS_PER_MINUTE=1000 WORKFLOW_SIMULATIONS_PER_MINUTE=1000 IMPORTS_PER_MINUTE=1000  # one admin does it all
PORT="${PORT:-8031}"
TRIES="${TRIES:-4}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=wftasks
IP="10.222.$((RANDOM % 250 + 1)).1"
CRON="${JOBS_CRON_SECRET:-$(grep -E '^JOBS_CRON_SECRET=' "$API_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r"')}"
API_PID=""; A_ORG=""; B_ORG=""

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
api_py() { (cd "$API_DIR" && PYTHONUTF8=1 "$PY" "$@"); }
# The workflows of these two organisations, and only while they are this
# script's fixture: an id of any other organisation matches nothing.
remove_workflows() { # remove_workflows A_ORG B_ORG
  [[ "$1" =~ ^[0-9]+$ && "$2" =~ ^[0-9]+$ ]] || return 1
  api_py - "$TAG" "$1" "$2" <<'PYEOF'
import sys
from sqlalchemy import bindparam, text
from db import system_session
from scripts import _e2e_isolation_names

tag, ids = sys.argv[1], [int(sys.argv[2]), int(sys.argv[3])]
delete = text(
    "DELETE FROM workflows WHERE organisation_id IN :ids "
    "AND organisation_id IN (SELECT id FROM organisations WHERE name IN :names)"
).bindparams(bindparam("ids", expanding=True), bindparam("names", expanding=True))
with system_session() as db:
    # their versions and instances cascade
    gone = db.execute(delete, {"ids": ids, "names": list(_e2e_isolation_names(tag).values())}).rowcount
    # nothing else would take their events, and the relay would go on looking at them
    db.execute(text(
        "DELETE FROM event_outbox WHERE organisation_id IN :ids "
        "AND organisation_id IN (SELECT id FROM organisations WHERE name IN :names)"
    ).bindparams(bindparam("ids", expanding=True), bindparam("names", expanding=True)),
        {"ids": ids, "names": list(_e2e_isolation_names(tag).values())})
    db.commit()
print(f"removed {gone} workflow(s)")
PYEOF
}
remove_all() { # remove_all A_ORG B_ORG
  [ -z "$1" ] || remove_workflows "$1" "$2" || return 1
  api_py scripts.py e2e:isolation --remove --tag "$TAG"
}
cleanup() {
  local status=$?
  if [ -n "$A_ORG" ]; then
    if [ "${KEEP:-}" = 1 ]; then
      echo "kept: remove them with  bash e2e/workflow-tasks-curl.sh remove $A_ORG $B_ORG"
    elif ! remove_all "$A_ORG" "$B_ORG" > "$TMP/remove.log" 2>&1; then
      # their admins' password is in git, so they mustn't stay unnoticed
      echo "  FAIL  the two test organisations are still in the database: $(tail -3 "$TMP/remove.log" | head -c 600)"
      echo "        bash e2e/workflow-tasks-curl.sh remove $A_ORG $B_ORG"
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
  remove_all "${2:-}" "${3:-}"; status=$?; rm -rf "$TMP"; exit $status
fi
WHO="$(api_py -c "
from sqlalchemy import text
from db import engine, system_engine
for each in (engine, system_engine):
    with each.connect() as connection:
        print(connection.execute(text('select current_user')).scalar())" 2>/dev/null | tr -d '\r' | tr '\n' ' ')"
[ "$WHO" = "cx_app cx_system " ] || stop "the API would sign in as '${WHO% }', not as cx_app and cx_system (scripts.py db:roles)"

[ -n "$CRON" ] || stop "no JOBS_CRON_SECRET in the environment or in cx-api/.env: the jobs can't be run"
# Jobs claim a Redis key per interval, which the deployed API shares: with a
# prefix of its own this API ticks when it's asked to.
export REDIS_KEY_PREFIX="$TAG-$$:"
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

# --- running the jobs ----------------------------------------------------------------------

# tick [JOB...]: runs these jobs, or else the relay and the engine. Every
# other one is marked as just run, under this API's own Redis prefix.
tick() {
  [ $# -gt 0 ] || set -- events.relay workflows.run
  local names; names="$(printf "'%s'," "$@")"
  local try ok=""
  for try in 1 2 3; do   # the network drops now and then
  api_py -c "
import sys
from common.services.redis_client import get_redis, key
from common.worker.registry import JOBS
r = get_redis()
for name in JOBS:
    if name in sys.argv[1:]: r.delete(key('jobs', 'due', name))
    else: r.set(key('jobs', 'due', name), '1', ex=600)" "$@" 2>"$TMP/redis.log" && { ok=1; break; }
    sleep 3
  done
  [ -n "$ok" ] || stop "Redis :: $(tail -2 "$TMP/redis.log")"
  local out; out="$(curl -s -X POST -H "Authorization: Bearer $CRON" -w $'\n%{http_code}' "$API/internal/jobs/tick")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
  if [ "$CODE" != 200 ]; then bad "$CODE the tick :: $(echo "$BODY" | head -c 300)"
  elif [ "$(get "[$names].every(n=>d.ran.some(j=>j.name===n&&j.ok))")" != true ]; then
    # a dropped connection fails a run and the next one goes on
    printf '  note  a job of this tick did not run or failed: %s\n' "$(get "JSON.stringify(d.ran.filter(j=>!j.ok))" | head -c 300)"
  fi
}
# event_state TYPE SUBMISSION -> of the last such event: ours (the workflow
# handler has run for it), theirs (done without it), pending, failed or none
event_state() {
  api_py - "$1" "$2" <<'PYEOF' 2>>"$TMP/state.log" | tr -d '\r' | tail -1
import sys
from sqlalchemy import text
from db import system_session

with system_session() as db:
    row = db.execute(text(
        "SELECT e.status, EXISTS (SELECT 1 FROM processed_events p "
        "  WHERE p.event_id = e.id AND p.handler = 'workflows.start') AS ours "
        "FROM event_outbox e WHERE e.event_type = :type AND e.aggregate_type = 'submission' "
        "AND e.aggregate_id = :id ORDER BY e.id DESC LIMIT 1"
    ), {"type": sys.argv[1], "id": int(sys.argv[2])}).first()
print("none" if row is None else "ours" if row.ours else {"done": "theirs"}.get(row.status, row.status))
PYEOF
}
# relayed TYPE SUBMISSION [JOB...]: ticks (tick JOB...) until the event is
# handled; STATE says by whom
relayed() {
  local type="$1" id="$2" i; shift 2
  for i in $(seq 1 8); do
    tick "$@"
    STATE="$(event_state "$type" "$id")"
    [ "$STATE" = pending ] || return 0
    sleep 3   # another relay has it, or a backlog is before it
  done
}
# runs_of JAR SUBMISSION: BODY becomes what the audit log has of workflow runs
# for this response, as {entries, started: [run ids], finished, failed}
runs_of() {
  call "$1" GET "/audit/events?entity_type=workflow_instance&limit=200"
  BODY="$(echo "$BODY" | js "(items=>{const of=a=>items.filter(i=>i.action==='workflow.'+a);
    return JSON.stringify({entries:items.length,started:of('instance_started').map(i=>i.entity_id),
      finished:of('instance_finished').map(i=>i.entity_id),failed:of('instance_failed').map(i=>i.entity_id),
      run:Object.fromEntries(of('instance_started').map(i=>[i.data.workflow_id,i.entity_id]))})
  })((d.items||[]).filter(i=>i.data&&i.data.submission_id===$2))")"
}
# settled SUBMISSION: ticks until every run of this response finished or failed
settled() {
  local i
  for i in $(seq 1 6); do
    runs_of A "$1"
    [ "$(get "d.started.length>0&&d.started.length===d.finished.length+d.failed.length")" = true ] && return 0
    [ "$i" = 6 ] || { sleep 2; tick; }
  done
}

# --- what the workflows are about ----------------------------------------------------------

S=$(date +%s)
SECRET="Zanzibar$S"   # an answer: it may be in the message, never in the audit log


publish() { # publish JAR NAME DOCUMENT -> WF
  call "$1" POST /workflows "{\"name\":\"$2 $S\",\"document\":$3}"; need 201 "$1's workflow $2"
  WF=$(get d.id)
  call "$1" POST "/workflows/$WF/publish" "" -H "If-Match: $(get d.draft_etag)"; expect 200 "$1 publishes \"$2\""
  need 200 "$1's workflow $2 is live"
}
# asks FORM CONFIG: trigger -> an approval -> approved / rejected
asks() {
  node -e '
const [form, config] = process.argv.slice(1), c = JSON.parse(config);
const nodes = [
  { id: "t", type: "trigger", config: { form_id: +form, events: ["submission.submitted", "submission.graded"], fields: { days: { var: "q.days" } } } },
  { id: "c", type: "condition", name: "How long", config: { branches: [{ id: "long", label: "Over 3 days", when: { ">": [{ var: "fields.days" }, 3] } }] } },
  { id: "ask", type: "approval", name: "Approve", config: c },
  { id: "ok", type: "end", config: { outcome: "approved" } }, { id: "no", type: "end", config: { outcome: "rejected" } },
];
const links = [["t", "next", "c"], ["c", "long", "ask"], ["c", "default", "no"], ["ask", "approved", "ok"]];
if (c.on_reject !== "return") links.push(["ask", "rejected", "no"]);
console.log(JSON.stringify({ schema: "workflow/1.0", nodes, edges: links.map(([source, port, target], i) => ({ id: "e" + i, source, port, target })) }));
' "$1" "$2"
}
hire() { # hire JAR NAME EXTRA_JSON -> ID, and signs them in as jar NAME
  call "$1" POST /employees "{\"first_name\":\"$2\",\"last_name\":\"Test\",\"username\":\"wt_$2_$S\",\"email\":\"wt-$2-$S@example.com\",\"password\":\"secret123\",\"unit_id\":$A_UNIT$3}"
  need 201 "A's employee $2"; ID=$(get d.id)
  login "$2" "wt-$2-$S@example.com" secret123; need 200 "$2 signs in"
}
# task_of JAR WORKFLOW_NAME -> TASK, the one in their inbox (empty: none)
task_of() {
  call "$1" GET "/workflow-tasks?limit=200"
  TASK=$(get "(d.items.find(t=>t.workflow_name==='$2 $S')||{id:''}).id")
}
has_task() { task_of "$1" "$2"; if [[ "$TASK" =~ ^[0-9]+$ ]]; then pass "$1 has \"$2\" in the inbox"; else bad "$1 has \"$2\" in the inbox :: $(echo "$BODY" | head -c 300)"; fi; }
no_task() { task_of "$1" "$2"; same "$TASK" "" "$1 doesn't have \"$2\" in the inbox"; }
decide() { # decide JAR TASK OUTCOME KEY [COMMENT]
  call "$1" POST "/workflow-tasks/$2/decide" "{\"outcome\":\"$3\",\"decision_key\":\"$4-$S\"${5:+,\"comment\":\"$5\"}}"
}
run_state() { # run_state WORKFLOW_ID -> STATE: "status outcome node error", read as the system
  STATE="$(api_py - "$1" "$SUB" <<'PYEOF' 2>>"$TMP/state.log" | tr -d '\r' | tail -1
import sys
from sqlalchemy import text
from db import system_session
with system_session() as db:
    print(*db.execute(text("select status, coalesce(outcome, '-'), current_node_id, coalesce(error, '-') from workflow_instances "
                           "where workflow_id = :w and submission_id = :s"), {"w": int(sys.argv[1]), "s": int(sys.argv[2])}).one())
PYEOF
)"
}
reaches() { # reaches WORKFLOW_ID "STATE" WHAT: ticks the engine until it does
  local i
  for i in 1 2 3 4; do run_state "$1"; [ "$STATE" = "$2" ] && break; tick workflows.run; done
  run_state "$1"; same "$STATE" "$2" "$3"
}

echo "setup"
call A POST /roles '{"name":"HR"}'; need 201 "A's role"; HR=$(get d.id)
hire A boss ""; BOSS=$ID
hire A second ""; SECOND=$ID
hire A hr1 ",\"role_id\":$HR"; HR1=$ID
hire A hr2 ",\"role_id\":$HR"
hire A sender ",\"manager_id\":$BOSS"; SENDER=$ID
call A POST /forms "{\"name\":\"Leave $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"fields\":[{\"key\":\"days\",\"question\":\"Days\",\"type\":\"number\",\"order\":0},{\"key\":\"why\",\"question\":\"Why\",\"type\":\"long_text\",\"order\":1}]}"
need 201 "A's form"; FORM=$(get d.id); DAYS=$(get "d.fields.find(f=>f.key==='days').id"); WHY=$(get "d.fields.find(f=>f.key==='why').id")
MANAGER='{"kind":"manager"}'
publish A Single "$(asks "$FORM" "{\"approvers\":[$MANAGER]}")"; SINGLE=$WF
publish A Pool "$(asks "$FORM" "{\"approvers\":[{\"kind\":\"role\",\"role_id\":$HR}]}")"; POOL=$WF
publish A Turns "$(asks "$FORM" "{\"mode\":\"sequential\",\"approvers\":[$MANAGER,{\"kind\":\"employee\",\"employee_id\":$SECOND}]}")"; TURNS=$WF
publish A Return "$(asks "$FORM" "{\"approvers\":[$MANAGER],\"on_reject\":\"return\",\"comment_required_on_reject\":true}")"; RETURN=$WF
publish A Moved "$(asks "$FORM" "{\"approvers\":[$MANAGER]}")"; MOVED=$WF
publish A Nobody "$(asks "$FORM" '{"approvers":[{"kind":"manager","levels":3}]}')"; NOBODY=$WF

echo "a response starts the workflows"
for try in $(seq 1 "$TRIES"); do
  call sender POST /submissions/start "{\"form_id\":$FORM}"; need 201 "sender starts a response"; SUB=$(get d.id)
  call sender POST "/submissions/$SUB/submit" "{\"answers\":{\"$DAYS\":\"5\",\"$WHY\":\"$SECRET\"}}"; need 200 "sender submits it"
  relayed submission.submitted "$SUB"
  [ "$STATE" = theirs ] || break
  echo "  note  another API took response $SUB's event first. Sending another ($try of $TRIES)"
done
[ "$STATE" = ours ] || stop "no response's event was handled by this version (the last is '$STATE')"
reaches "$SINGLE" "waiting - ask -" "the single approval waits"
reaches "$NOBODY" "failed - ask no_approver" "a manager three levels up isn't there: the step failed"
runs_of A "$SUB"; truthy "d.started.length===6" "one run of each workflow"
RUN=$(get "d.run[$SINGLE]"); NOBODY_RUN=$(get "d.run[$NOBODY]"); RETURN_RUN=$(get "d.run[$RETURN]")
call A GET "/audit/records/workflow_instance/$NOBODY_RUN"
truthy "(m=>m.length===1&&m[0].reason==='no_manager')(d.items.find(i=>i.action==='workflow.instance_failed').data.missing)" "  and the log says why"

echo "gate G1: a single approval"
has_task boss Single; T1=$TASK; no_task sender Single; no_task hr1 Single
call boss GET "/workflow-tasks/$T1"; expect 200 "the manager opens it"
truthy "d.request.answers.some(a=>a.answer==='$SECRET')&&d.requester.id===$SENDER&&d.can_decide&&!d.can_reassign" "  with the answers and who sent it, though they review no forms"
truthy "d.why.rule==='manager'&&d.why.path[0].id===$BOSS&&d.why.conditions[0].branch==='Over 3 days'" "  and why it was routed there"
for i in 1 2; do ( decide boss "$T1" approved single Fine$S; echo "$CODE" > "$TMP/twice.$i" ) & PIDS[i]=$!; done; wait "${PIDS[@]}"
same "$(cat "$TMP"/twice.* | tr '\n' ' ')" "200 200 " "the same decision sent twice at once: both are answered"
decide boss "$T1" rejected single; refused 409 workflow_tasks.key_reused "the same key for another decision"
decide boss "$T1" approved other-key; refused 409 workflow_tasks.already_decided "another key"
reaches "$SINGLE" "completed approved ok -" "the workflow ends approved"
call A GET "/audit/records/workflow_instance/$RUN?limit=50"
truthy "d.items.filter(i=>i.action==='workflow.task_decided').length===1&&d.items.find(i=>i.action==='workflow.task_decided').actor_id===$BOSS" "  decided once, by the manager"
truthy "!JSON.stringify(d).includes('$SECRET')&&!JSON.stringify(d).includes('Fine$S')" "  without the answer or the comment in the log"
truthy "d.items.some(i=>i.data&&i.data.node==='c'&&i.data.port==='long')" "  and which way it went, for an admin who may read the response"
call boss GET "/workflow-tasks/$T1"; expect 200 "the manager opens it again, now that it is over"
truthy "d.outcome==='approved'&&d.comment==='Fine$S'&&d.request===null&&d.why.conditions.length===0&&!JSON.stringify(d).includes('$SECRET')" "  and reads what they decided, no longer the answers or the conditions"
call boss GET "/workflow-tasks/$T1/history"; truthy "d.length===1&&d[0].comment==='Fine$S'" "  their own comment in the history too"
call boss GET "/submissions/$SUB"; refused 403 submissions.view_denied "  nor the response itself"

echo "the event again"
api_py - "$SUB" <<'PYEOF' >/dev/null 2>>"$TMP/state.log" || bad "the event was put back"
import sys
from sqlalchemy import text
from db import system_session
with system_session() as db:
    find = "(select id from event_outbox where event_type = 'submission.submitted' and aggregate_type = 'submission' and aggregate_id = :s)"
    db.execute(text(f"delete from processed_events where handler = 'workflows.start' and event_id in {find}"), {"s": int(sys.argv[1])})
    db.execute(text(f"update event_outbox set status = 'pending', processed_at = null, available_at = now() where id in {find}"), {"s": int(sys.argv[1])})
    db.commit()
PYEOF
relayed submission.submitted "$SUB"
runs_of A "$SUB"; truthy "d.started.length===6" "still one run of each workflow"
no_task boss Single

echo "anyone in HR"
has_task hr1 Pool; T2=$TASK; has_task hr2 Pool; no_task second Pool
PIDS=(); for who in hr1 hr2; do ( call $who POST "/workflow-tasks/$T2/claim"; echo "$CODE" > "$TMP/claim.$who" ) & PIDS+=($!); done; wait "${PIDS[@]}"
same "$(cat "$TMP"/claim.* | sort | tr '\n' ' ')" "200 409 " "both take it at once: one gets it"
[ "$(cat "$TMP/claim.hr1")" = 200 ] && { MINE=hr1; OTHER=hr2; } || { MINE=hr2; OTHER=hr1; }
no_task $OTHER Pool
decide $OTHER "$T2" approved pool-other; refused 409 workflow_tasks.already_claimed "the other can't decide it"
decide $MINE "$T2" rejected pool-mine "Full house $S"; expect 200 "the one who took it rejects, and says why"
reaches "$POOL" "completed rejected no -" "it ends rejected"
call sender GET "/notifications?limit=100&locale=en"
truthy "(l=>l.length===1&&l[0].template==='workflow.rejected_because'&&l[0].link==='/submissions/mine')(d.items.filter(n=>n.body.includes('Full house $S')))&&!JSON.stringify(d).includes('Fine$S')" "the sender is told why, once, and never what somebody wrote who approved"
call sender GET "/submissions/$SUB"; truthy "d.decision.status==='pending'&&d.decision.reason===null&&d.decision.decided_at===null" "  on the response it is still open: other workflows are at it"
call A GET "/submissions/$SUB"; truthy "d.decision===null&&d.review.by_workflow===true" "  which the admin isn't told, but that a workflow has it"
call A PUT "/submissions/$SUB/review" '{"status":"in_review"}'; refused 409 submissions.review_by_workflow "  so the admin can't review it by hand"

echo "in turn"
has_task boss Turns; T3=$TASK; no_task second Turns
decide boss "$T3" approved turn-one; expect 200 "the first approves"
reaches "$TURNS" "waiting - ask -" "it waits for the next"
has_task second Turns; decide second "$TASK" approved turn-two; expect 200 "the second approves"
reaches "$TURNS" "completed approved ok -" "it ends approved"

echo "back to the sender"
has_task boss Return; T4=$TASK
decide boss "$T4" rejected return-1; refused 422 workflow_tasks.comment_required "a rejection without a comment"
decide boss "$T4" rejected return-1 "Too long $S"; expect 200 "the manager rejects, with one"
reaches "$RETURN" "waiting - ask -" "it waits for the sender"
has_task sender Return; T5=$TASK
call sender GET "/workflow-tasks/$T5/history"; truthy "d.some(h=>h.comment==='Too long $S')" "the sender reads why"
call sender GET "/workflow-tasks/$T5/form"; expect 200 "the sender opens the form"; truthy "d.answers['$DAYS']!==undefined" "  with what they answered"
call boss GET "/workflow-tasks/$T5/form"; refused 404 workflow_tasks.not_found "the manager can't"
call sender POST "/submissions/$SUB/edit" "{\"answers\":{\"$DAYS\":\"4\"}}"; refused 409 submissions.not_editable "a plain edit stays closed: the form has no edit window"
call sender POST "/workflow-tasks/$T5/resubmit" "{\"answers\":{\"$DAYS\":\"lots\"},\"decision_key\":\"resubmit-$S\"}"
[ "$CODE" = 400 ] || [ "$CODE" = 422 ] && pass "$CODE bad answers are refused" || bad "$CODE bad answers are refused"
for i in 1 2; do call sender POST "/workflow-tasks/$T5/resubmit" "{\"answers\":{\"$DAYS\":\"4\",\"$WHY\":\"$SECRET\"},\"decision_key\":\"resubmit-$S\"}"; expect 200 "the sender sends it again ($i)"; done
reaches "$RETURN" "waiting - ask -" "the same run asks again"
has_task boss Return; decide boss "$TASK" approved return-2; expect 200 "the manager approves"
reaches "$RETURN" "completed approved ok -" "it ends approved"
call sender GET "/workflow-tasks/$T5/history"; truthy "d.filter(h=>h.comment!==null).map(h=>h.comment).join()==='Too long $S'" "the sender can still read why it came back, and nothing else"
call A GET "/audit/records/workflow_instance/$RETURN_RUN?limit=50"
truthy "d.items.filter(i=>i.action==='workflow.instance_started').length===1&&d.items.filter(i=>i.action==='workflow.task_resubmitted').length===1" "  one run, sent again once"

echo "given to someone else"
has_task boss Moved; T6=$TASK
call boss POST "/workflow-tasks/$T6/reassign" "{\"employee_id\":$SECOND}"; expect 403 "the manager can't reassign"
call A POST "/workflow-tasks/$T6/reassign" "{\"employee_id\":$SENDER}"; refused 422 workflow_tasks.assignee_is_requester "not to the sender"
B_EMP=$(echo "$FIX" | js d.B.employee_id)
call A POST "/workflow-tasks/$T6/reassign" "{\"employee_id\":$B_EMP}"; refused 422 workflow_tasks.assignee_invalid "nor to someone of B"

# --- the other organisation, while there is an open task ----------------------------------

echo "B's side"
for path in "GET " "GET /history" "GET /form" "POST /claim" "POST /decide {\"outcome\":\"approved\",\"decision_key\":\"theirs-$S\"}" \
            "POST /resubmit {\"answers\":{},\"decision_key\":\"theirs-$S\"}" "POST /reassign {\"employee_id\":$B_EMP}"; do
  read -r method sub json <<< "$path"
  call B "$method" "/workflow-tasks/$T6$sub" "$json"; refused 404 workflow_tasks.not_found "B: $method $sub on A's task"
  call - "$method" "/workflow-tasks/$T6$sub" "$json"; expect 401 "nobody signed in: $method $sub"
done
for scope in mine all; do call B GET "/workflow-tasks?scope=$scope&limit=200"; truthy "d.total===0&&d.items.length===0" "B lists none ($scope)"; done
call B GET "/workflow-tasks/$T6" "" -H 'Accept-Language: ar'; truthy '/[\u0600-\u06FF]/.test(d.detail)' "told so in Arabic too"
call A GET "/workflow-tasks?scope=all&limit=200"; truthy "d.items.some(t=>t.id===$T6)" "A's admin lists it"
call A GET "/workflow-tasks/$T6"; truthy "d.request===null&&d.can_reassign" "  without the answers"
call second GET "/workflow-tasks?scope=all"; expect 403 "someone without workflows:read can't list all"

call A POST "/workflow-tasks/$T6/reassign" "{\"employee_id\":$SECOND}"; expect 200 "A's admin gives it to another"
no_task boss Moved; decide boss "$T6" approved moved-boss; refused 404 workflow_tasks.not_found "the manager no longer has it"
has_task second Moved; decide second "$T6" approved moved-second; expect 200 "the other approves"
reaches "$MOVED" "completed approved ok -" "it ends approved"

echo "what came of it all"
# five have ended, one of them rejected; the sixth failed, which says nothing
call sender GET "/submissions/$SUB"
truthy "d.decision.status==='rejected'&&d.decision.reason==='Full house $S'&&d.decision.decided_at" "one of them rejected it: that is what its sender reads, with the reason"
call sender GET "/submissions?limit=50"; truthy "d.items.find(i=>i.id===$SUB).decision.reason==='Full house $S'" "  in the list of their own responses too"
call A GET "/submissions/$SUB"; truthy "d.decision===null&&d.review.by_workflow===false&&!JSON.stringify(d).includes('Full house')" "nobody else reads it there, and no workflow has it any more"
call A PUT "/submissions/$SUB/review" '{"status":"in_review"}'; expect 200 "so now the admin can review it"
call sender GET "/submissions/$SUB"; truthy "d.decision.status==='pending'&&d.decision.reason===null" "  and its sender reads that it is open again"

echo "the database itself, as cx_app (rolled back)"
api_py - "$A_ORG" "$B_ORG" "$T6" "$SUB" > "$TMP/probe.log" 2>&1 <<'PYEOF'
import sys
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
import models  # noqa: F401
from common.db_scope import enter_organisation
from db import SessionLocal
from modules.retention import repository as retention

A, B, TASK, SUB = map(int, sys.argv[1:5])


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


T = "public.workflow_tasks"
one = f"select count(*) from {T} where id = :id"
for organisation, wanted, what in ((A, 1, "A reads its own task"), (B, 0, "B can't read A's"), (None, 0, "nothing with no organisation set")):
    got = attempt(organisation, one, id=TASK)
    check(got == (wanted, None), what, got)
got = attempt(B, f"update {T} set status = status where id = :id", id=TASK)
check(got == (0, None), "B can't change A's", got)
add = (f"insert into {T} (organisation_id, instance_id, node_id, round, position, kind) "
       "select :o, :i, 'x', 999, 0, 'task'")
RUN = attempt(A, f"select instance_id from {T} where id = :id", id=TASK)[0]
got = attempt(B, add, o=A, i=RUN)
check(got[1] is not None and "row-level security" in got[1], "B can't add one for A", got)
got = attempt(B, add, o=B, i=RUN)
check(got[1] is not None and "foreign key" in got[1], "nor its own on A's run", got)
got = attempt(A, f"insert into {T} (organisation_id, instance_id, node_id, round, position, kind) "
                 f"select organisation_id, instance_id, node_id, round, position, kind from {T} where id = :id", id=TASK)
check(got[1] is not None and "uq_workflow_tasks_instance_round_position" in got[1], "the same place in a round twice is refused", got)
got = attempt(A, f"delete from {T} where id = :id", id=TASK)
check(got[1] is not None and "permission denied" in got[1], "cx_app can't delete any", got)
with SessionLocal() as db:
    enter_organisation(db, A)
    retention.clear_workflow_data(db, organisation_id=A, submission_ids=[SUB])
    left = db.execute(text(f"select count(*), count(comment), count(decided_by) from {T} t join workflow_instances i "
                           "on i.id = t.instance_id where i.submission_id = :s"), {"s": SUB}).one()
    db.rollback()
check(left[0] > 5 and tuple(left[1:]) == (0, 0), "retention takes the comments and names out of all of them", tuple(left))
print("done")
PYEOF
code=$?
grep -E "^  (ok|FAIL)" "$TMP/probe.log"
grep -oE "^  (ok|FAIL)" "$TMP/probe.log" | tr -d ' ' > "$TMP/tally.probe"
grep -q "^done" "$TMP/probe.log" || bad "the probe stopped early (exit $code) :: $(tail -3 "$TMP/probe.log" | head -c 600)"
errors=$(grep -c "Exception in ASGI application" "$TMP/api.log")
same "$errors" 0 "no request ended in a server error"

checks=$(cat "$TMP"/tally.* | wc -l); fails=$(cat "$TMP"/tally.* | grep -c FAIL)
echo "$fails finding(s) in $checks checks"
[ "$fails" = 0 ]
