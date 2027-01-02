#!/usr/bin/env bash
# The workflow engine (E3.4) with plain curl, against the real database and an
# API signed in as cx_app and cx_system. Needs the 1e2f3a4b5c6d migration
# (workflow_instances).
#
# Two organisations. In A, an employee sends a response that two live
# workflows wait for: one goes through a condition, sets the review status,
# tells the employee and ends; the other asks the manager of someone who has
# none, and fails with its reason. Both run once: not again with another tick, nor when
# the response is graded, which both wait for too. What happened is read from
# the review status, the bell and the audit log. B has a live workflow of its
# own that A's response doesn't start, and sees nothing of A's. The database
# is asked directly, as cx_app, and rolled back. Last, two engines run the same
# workflow at the same time and one is killed in the middle of a step.
#
# BEWARE: a tick isn't limited to these two organisations. It handles the
# pending events and due workflows of EVERY organisation in this shared
# database, as the deployed API's own tick does each minute: connectors are
# called and workflows go on for all of them, with this version of the code.
#
# The jobs run when this script calls the tick, right after each response. The
# deployed API ticks the same database every minute, and while it is an older
# version it may take an event first and mark it as done without starting
# anything. The script sees that (the event was handled without this handler),
# says so and sends another response, up to $TRIES times. Only the relay and
# the engine run here: the other jobs are left to the deployed API. That takes
# Redis: without it a tick runs every job, purges and retention included, so
# the script stops before it writes anything.
#
# Needs both roles' URLs: from cx-api/db-roles/.env (scripts.py db:roles) if
# it's there, or else from cx-api/.env. Needs JOBS_CRON_SECRET (cx-api/.env).
# Starts its own cx-api on $PORT (default 8029) and stops it at the end.
# Writes: the two organisations of the isolation fixture (tag wfengine) and
# everything in them, removed at the end (KEEP=1 keeps them).
#   Usage: bash e2e/workflow-engine-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/workflow-engine-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
export WORKFLOW_CHECKS_PER_MINUTE=1000 WORKFLOW_SIMULATIONS_PER_MINUTE=1000 IMPORTS_PER_MINUTE=1000  # one admin does it all
PORT="${PORT:-8029}"
TRIES="${TRIES:-4}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=wfengine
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
      echo "kept: remove them with  bash e2e/workflow-engine-curl.sh remove $A_ORG $B_ORG"
    elif ! remove_all "$A_ORG" "$B_ORG" > "$TMP/remove.log" 2>&1; then
      # their admins' password is in git, so they mustn't stay unnoticed
      echo "  FAIL  the two test organisations are still in the database: $(tail -3 "$TMP/remove.log" | head -c 600)"
      echo "        bash e2e/workflow-engine-curl.sh remove $A_ORG $B_ORG"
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
EMAIL="wf-sender-$S@example.com"

# make_form JAR -> FORM, DAYS, WHY: "why" waits for a grader, so the score
# isn't final, and submission.graded not sent, before somebody grades it
make_form() {
  call "$1" POST /forms "{\"name\":\"Leave $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"scoring\":{\"enabled\":true},\"fields\":[{\"key\":\"days\",\"question\":\"Days\",\"type\":\"number\",\"order\":0},{\"key\":\"why\",\"question\":\"Why\",\"type\":\"long_text\",\"score_weight\":1,\"order\":1}]}"
  need 201 "$1's form"
  FORM=$(get d.id); DAYS=$(get "d.fields.find(f=>f.key==='days').id"); WHY=$(get "d.fields.find(f=>f.key==='why').id")
}
# answer JAR DAYS -> SUB
answer() {
  call "$1" POST /submissions/start "{\"form_id\":$FORM}"; need 201 "$1 starts a response"
  SUB=$(get d.id)
  call "$1" POST "/submissions/$SUB/submit" "{\"answers\":{\"$DAYS\":\"$2\",\"$WHY\":\"$SECRET\"}}"; need 200 "$1 submits it"
}
# publish JAR NAME DOCUMENT -> WF
publish() {
  call "$1" POST /workflows "{\"name\":\"$2 $S\",\"document\":$3}"; need 201 "$1's workflow $2"
  WF=$(get d.id)
  local etag; etag=$(get d.draft_etag)
  call "$1" POST "/workflows/$WF/publish" "" -H "If-Match: $etag"; expect 200 "$1 publishes the workflow \"$2\""
  need 200 "$1's workflow $2 is live"
}
# leave_doc FORM: condition, review status, message, end
leave_doc() {
  node -e '
const [form, s] = process.argv.slice(1);
const node = (id, type, config) => ({ id, type, name: id, config });
const nodes = [
  node("t", "trigger", { form_id: +form, events: ["submission.submitted", "submission.graded"], fields: { days: { var: "q.days" } } }),
  node("c", "condition", { branches: [{ id: "long", label: "Long", when: { ">": [{ var: "fields.days" }, 3] } }] }),
  node("act", "action", { run: { action: "submission.set_review_status", status: "approved" } }),
  node("tell", "notify", { recipients: [{ kind: "requester" }], template: "system.message",
    params: { title: "Leave decided " + s, body: { var: "q.why" } } }),
  node("ok", "end", { outcome: "approved" }), node("no", "end", { outcome: "rejected" }),
];
const links = [["t", "next", "c"], ["c", "long", "act"], ["c", "default", "no"], ["act", "next", "tell"], ["tell", "next", "ok"]];
console.log(JSON.stringify({ schema: "workflow/1.0", nodes, edges: links.map(([source, port, target], i) => ({ id: "e" + i, source, port, target })) }));
' "$1" "$S"
}
# stuck_doc FORM: an approval by the sender's manager, and the sender has none. It can
# be published, as the next sender may have one
stuck_doc() {
  node -e '
const [form] = process.argv.slice(1);
const nodes = [
  { id: "t", type: "trigger", config: { form_id: +form, events: ["submission.submitted", "submission.graded"] } },
  { id: "todo", type: "approval", config: { approvers: [{ kind: "manager" }] } },
  { id: "e", type: "end" },
];
const edges = [{ id: "e0", source: "t", target: "todo" }, { id: "e1", source: "todo", port: "approved", target: "e" },
  { id: "e2", source: "todo", port: "rejected", target: "e" }];
console.log(JSON.stringify({ schema: "workflow/1.0", nodes, edges }));
' "$1"
}

echo "setup"
make_form B; B_FORM=$FORM
publish B "B own" "$(leave_doc "$B_FORM")"; B_WF=$WF
call A POST /employees "{\"first_name\":\"Leave\",\"last_name\":\"Sender\",\"username\":\"wf_sender_$S\",\"email\":\"$EMAIL\",\"password\":\"secret123\",\"unit_id\":$A_UNIT}"
need 201 "A's employee"
login sender "$EMAIL" secret123; need 200 "A's employee signs in"
make_form A
publish A "Leave" "$(leave_doc "$FORM")"; LEAVE=$WF
publish A "Stuck" "$(stuck_doc "$FORM")"; STUCK=$WF
for v in B_FORM B_WF FORM DAYS WHY LEAVE STUCK; do [[ "${!v}" =~ ^[0-9]+$ ]] || stop "$v='${!v}'"; done

# --- a response starts each workflow once --------------------------------------------------

echo "a response starts the workflows"
STATE=""
for try in $(seq 1 "$TRIES"); do
  answer sender 5
  relayed submission.submitted "$SUB"
  [ "$STATE" = theirs ] || break
  echo "  note  response $SUB started nothing: another API, of an older version, took its event first. Sending another ($try of $TRIES)"
done
[ "$STATE" = ours ] || stop "no response's event was handled by this version (the last is '$STATE'). If the deployed API keeps taking them, deploy this version or pause its tick"
settled "$SUB"
RUNS="$BODY"
truthy "d.started.length===2&&d.run[$LEAVE]&&d.run[$STUCK]" "response $SUB started each of the two workflows once"
RUN=$(get "d.run[$LEAVE]"); STUCK_RUN=$(get "d.run[$STUCK]"); ENTRIES=$(get d.entries)
[[ "$RUN" =~ ^[0-9]+$ && "$STUCK_RUN" =~ ^[0-9]+$ ]] || stop "no runs to look at :: $RUNS"
truthy "d.finished.join()==='$RUN'&&d.failed.join()==='$STUCK_RUN'" "one finished, the other failed"

echo "what the finished one did"
call A GET "/submissions/$SUB"; expect 200 "A reads the response"
truthy "d.review&&d.review.status==='approved'&&d.review.reviewed_by===null&&d.review.reviewed_at" "  approved, by nobody in person"
MESSAGE="n.title==='Leave decided $S'"
call sender GET "/notifications?limit=50"; expect 200 "the employee reads the bell"
truthy "d.items.filter(n=>$MESSAGE).length===1&&d.items.find(n=>$MESSAGE).body==='$SECRET'" "  told once, with the answer the message asks for"
call A GET "/audit/records/workflow_instance/$RUN?limit=50"; expect 200 "A reads the run's history"
truthy "(l=>l.map(i=>i.action.slice(9)).join()==='instance_started,step,step,step,step,instance_finished'&&l.filter(i=>i.action==='workflow.step').map(i=>i.data.node).join()==='c,act,tell,ok')([...d.items].reverse())" "  started, each step in order, finished"
truthy "d.items.every(i=>i.actor_id===null&&i.data.workflow_id===$LEAVE&&i.data.version===1&&i.data.submission_id===$SUB)" "  by nobody, naming the workflow, its version and the response"
truthy "(s=>s.find(i=>i.data.node==='c').data.port==='long'&&s.find(i=>i.data.node==='c').data.branch_index===0&&s.find(i=>i.data.node==='tell').data.recipients===1)(d.items.filter(i=>i.action==='workflow.step'))" "  with the branch taken and how many were told"
truthy "!JSON.stringify(d).includes('$SECRET')" "  without the answer"
call A GET "/audit/records/submission/$SUB?limit=50"; expect 200 "A reads the response's history"
truthy "(r=>r.length===1&&r[0].actor_id===null&&r[0].data.workflow_instance_id===$RUN)(d.items.filter(i=>i.action==='submission.review_changed'))" "  its review was changed once, by that run"

echo "the step that finds nobody to ask"
call A GET "/audit/records/workflow_instance/$STUCK_RUN"; expect 200 "A reads the failed run's history"
truthy "(f=>f.data.error==='no_approver'&&f.data.node==='todo'&&f.data.node_type==='approval'&&f.data.missing.length===1&&f.data.missing[0].reason==='no_manager'&&f.severity==='warning')(d.items.find(i=>i.action==='workflow.instance_failed'))" "  it names the reason, the step and why nobody was found"
truthy "d.items.length===2" "  and it was not tried again"

# --- and never again -----------------------------------------------------------------------

unchanged() { # unchanged WHAT: the same two runs, with nothing added to their history
  runs_of A "$SUB"; truthy "d.started.length===2&&d.entries===$ENTRIES" "$1: no new run and no new step"
  call sender GET "/notifications?limit=50"; truthy "d.items.filter(n=>$MESSAGE).length===1" "  and no new message"
}
echo "a second tick, and a later grading"
tick; unchanged "after another tick"
# graded is sent when the score becomes final: taking the points back and
# giving them again sends it again
for try in $(seq 1 "$TRIES"); do
  call A PUT "/submissions/$SUB/grading" "{\"questions\":{\"$WHY\":{\"points\":1}}}"; expect 200 "A grades the response"
  relayed submission.graded "$SUB"
  [ "$STATE" = theirs ] || break
  echo "  note  another API took the graded event first: grading again ($try of $TRIES)"
  call A PUT "/submissions/$SUB/grading" '{"questions":{}}'; need 200 "A takes the points back"
done
same "$STATE" ours "the graded event reached the workflows"
unchanged "after grading, which both wait for"

# --- the other organisation ----------------------------------------------------------------

echo "B's side"
call B GET "/audit/events?entity_type=workflow_instance&limit=200"; expect 200 "B reads its own log"
truthy "d.items.length===0" "  no run in it: A's response didn't start B's workflow"
for run in "$RUN" "$STUCK_RUN"; do
  call B GET "/audit/records/workflow_instance/$run"; refused 404 workflows.instance_not_found "B asks for A's run"
done
call B GET "/audit/records/workflow_instance/$RUN" "" -H 'Accept-Language: ar'; truthy '/[\u0600-\u06FF]/.test(d.detail)' "  told so in Arabic too"
call sender GET "/audit/records/workflow_instance/$RUN"; expect 403 "an employee of A without workflows:read asks for it"
call - GET "/audit/records/workflow_instance/$RUN"; expect 401 "nobody signed in asks for it"
call B GET "/notifications?limit=50"; truthy "!d.items.some(n=>$MESSAGE)" "B's bell has no message of A's"

echo "the database itself, as cx_app (rolled back)"
api_py - "$A_ORG" "$B_ORG" "$RUN" "$B_WF" > "$TMP/probe.log" 2>&1 <<'PYEOF'
import sys
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from common.db_scope import enter_organisation
from db import SessionLocal

A, B, RUN, WF_B = map(int, sys.argv[1:5])


def check(ok, what, got):
    print(f"  ok    {what}" if ok else f"  FAIL  {what} :: {got}", flush=True)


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


def denied(got, reason):
    return got[1] is not None and reason in got[1]


T = "public.workflow_instances"
got = attempt(A, f"select count(*) from {T} where id = :id", id=RUN)
check(got == (1, None), "A reads its own run", got)
got = attempt(B, f"select count(*) from {T} where id = :id", id=RUN)
check(got == (0, None), "B can't read A's", got)
got = attempt(None, f"select count(*) from {T}")
check(got == (0, None), "nothing with no organisation set", got)
got = attempt(B, f"update {T} set status = status where id = :id", id=RUN)
check(got == (0, None), "B can't change A's", got)
add = (f"insert into {T} (organisation_id, workflow_id, version_id, current_node_id) "
       "select :o, workflow_id, id, 'x' from public.workflow_versions where workflow_id = :w")
got = attempt(B, add, o=A, w=WF_B)
check(denied(got, "row-level security"), "B can't add one for A", got)
got = attempt(B, add, o=B, w=WF_B)
check(got == (1, None), "B can add its own", got)
again = (f"insert into {T} (organisation_id, workflow_id, version_id, submission_id, current_node_id) "
         f"select organisation_id, workflow_id, version_id, submission_id, 'x' from {T} where id = :id")
got = attempt(A, again, id=RUN)
check(denied(got, "uq_workflow_instances_workflow_submission"), "a second run for the same response is refused", got)
mixed = (f"insert into {T} (organisation_id, workflow_id, version_id, current_node_id) "
         f"select organisation_id, :w, version_id, 'x' from {T} where id = :id")
got = attempt(A, mixed, id=RUN, w=WF_B)
check(denied(got, "foreign key constraint"), "nor can A run B's workflow, though both exist", got)
got = attempt(B, "delete from public.notifications where organisation_id = :o", o=A)
check(got == (0, None), "B can't delete A's messages", got)
got = attempt(A, f"delete from {T} where id = :id", id=RUN)
check(denied(got, "permission denied for table"), "cx_app can't delete any", got)
print("done")
PYEOF
code=$?
grep -E "^  (ok|FAIL)" "$TMP/probe.log"
grep -oE "^  (ok|FAIL)" "$TMP/probe.log" | tr -d ' ' > "$TMP/tally.probe"
if ! grep -q "^done" "$TMP/probe.log"; then bad "the probe stopped early (exit $code) :: $(tail -3 "$TMP/probe.log" | head -c 600)"; fi

# --- two engines, one of them killed -------------------------------------------------------

# Prints how each of two engines did with one instance, started together as
# processes of their own. An engine that gets the action's turn does it and
# then stands still in the step's transaction; it is killed there. Then two
# more, which do nothing unusual, until the workflow is over.
cat > "$TMP/engine.py" <<'PYEOF'
import os
import sys
import time

sys.path.insert(0, os.getcwd())
from db import SessionLocal  # noqa: E402,F401
import models  # noqa: F401  -- every table's mapper, as the worker loads them
from modules.workflows import engine  # noqa: E402

instance, organisation, hold = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3] == "hold"
real = engine.EXECUTORS["action"]


def held(step):
    result = real(step)
    step.db.flush()  # written, not committed
    print("HOLDING", os.getpid(), flush=True)
    time.sleep(25)  # the server ends it after 30
    return result


if hold:
    engine.EXECUTORS["action"] = held
print("READY", flush=True)
sys.stdin.readline()  # both have loaded: go
print("RAN", engine.run([(instance, organisation)]), flush=True)
PYEOF
# engines HOW -> two at once; prints each one's lines, after "1 " or "2 "
engines() {
  api_py - "$1" "$TMP/engine.py" "$RUN" "$A_ORG" <<'PYEOF' 2>>"$TMP/engines.log" | tr -d '\r'
import os
import signal
import subprocess
import sys
import threading

how, script, run, organisation = sys.argv[1:5]
# a short lease, so the killed one's step is soon free again
env = {**os.environ, "WORKFLOWS_LEASE_SECONDS": "10", "PYTHONUTF8": "1"}
workers = [
    subprocess.Popen(
        [sys.executable, script, run, organisation, how], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env,
    )
    for _ in range(2)
]
for worker in workers:
    while (line := worker.stdout.readline()) and not line.startswith("READY"):
        pass


def follow(number, worker):
    for line in worker.stdout:
        print(number, line.strip(), flush=True)
        if line.startswith("HOLDING"):
            others = [w for w in workers if w is not worker]
            others[0].wait(timeout=20)  # it has to leave the step alone meanwhile
            # the process that runs it: on Windows the one started is only its launcher
            os.kill(int(line.split()[1]), getattr(signal, "SIGKILL", signal.SIGTERM))
            print(number, "KILLED", flush=True)


threads = [threading.Thread(target=follow, args=(i, w)) for i, w in enumerate(workers, 1)]
for thread in threads:
    thread.start()
for worker in workers:
    worker.stdin.write("go\n")
    worker.stdin.flush()
for thread in threads:
    thread.join(timeout=60)
PYEOF
}

echo "two engines at once, and one is killed in a step"
OUT=""
for try in $(seq 1 "$TRIES"); do
  answer sender 5
  # started but not run: the engine is left out of this tick
  relayed submission.submitted "$SUB" events.relay
  [ "$STATE" = ours ] || { echo "  note  another API took response $SUB's event first ($try of $TRIES)"; continue; }
  runs_of A "$SUB"; RUN=$(get "d.run[$LEAVE]")
  [[ "$RUN" =~ ^[0-9]+$ ]] || stop "no run for response $SUB :: $BODY"
  sleep 2   # due by the database's clock; the engine goes by this machine's
  OUT="$(engines hold)"
  [ "$(echo "$OUT" | grep -c KILLED)" = 1 ] && break
  # a deployed API that has this version runs it as well
  echo "  note  neither engine got to the step before another one did ($try of $TRIES)"
  OUT=""
done
if [ -z "$OUT" ]; then bad "an engine was caught in the step :: $(tail -3 "$TMP/engines.log" | head -c 400)"
else
  same "$(echo "$OUT" | grep -c HOLDING)" 1 "only one of the two took the step"
  same "$(echo "$OUT" | grep -c "'failed': 0, 'retrying': 0.*'broken': 0")" 1 "the other left it alone, without an error"
  call A GET "/submissions/$SUB"; truthy "!d.review||!d.review.status" "the killed one's review status is not saved"
  call sender GET "/notifications?limit=50"; TOLD=$(get "d.items.filter(n=>$MESSAGE).length")
  for i in $(seq 1 12); do   # until its lease is over and the server has let go of its locks
    engines plain >> "$TMP/engines.log"
    call A GET "/audit/records/workflow_instance/$RUN?limit=50"
    [ "$(get "d.items.some(i=>/instance_(finished|failed)$/.test(i.action))")" = true ] && break
    sleep 5
  done
  truthy "(l=>l.map(i=>i.action.slice(9)).join()==='instance_started,step,step,step,step,instance_finished'&&l.filter(i=>i.action==='workflow.step').map(i=>i.data.node).join()==='c,act,tell,ok')([...d.items].reverse())" "started once, each step once, finished once"
  call A GET "/submissions/$SUB"; truthy "d.review&&d.review.status==='approved'" "the response is approved"
  call A GET "/audit/records/submission/$SUB?limit=50"
  truthy "d.items.filter(i=>i.action==='submission.review_changed').length===1" "its review was changed once"
  call sender GET "/notifications?limit=50"
  truthy "d.items.filter(n=>$MESSAGE).length===$((TOLD + 1))" "and the employee was told once"
fi

checks=$(cat "$TMP"/tally.* | wc -l); fails=$(cat "$TMP"/tally.* | grep -c FAIL)
echo "$fails finding(s) in $checks checks"
[ "$fails" = 0 ]
