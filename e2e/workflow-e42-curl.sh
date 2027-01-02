#!/usr/bin/env bash
# Delegation and paused deadlines (E4.2) with plain curl, against the real
# database and an API signed in as cx_app and cx_system. Needs the 9a0b1c2d3e4f
# migration: it stops without it, before it writes anything.
#
# Two organisations. In A, what is checked:
#   deleg    create, list and end a delegation, and every refusal: one and the
#            same answer for a delegate who is unknown, inactive, of another
#            organisation or not to be found by name
#   tasks    any, all, majority, sequential, a form step, a sub-workflow; each
#            reason a task stays with its owner; nobody with two votes; what the
#            delegate may open, and the owner not; who the history names
#   end      over, ended, the delegate deleted, the owner deleted: access is gone
#            before the job runs, and the task is back after it
#   pause    4 business hours move the deadline by exactly those, also across a
#            weekend; the calendar clock; no reminder or escalation meanwhile
#   races    overlapping delegations, an end while a task opens, a decision
#            against the end and the return, a pause against the deadline job
#   leaks    every endpoint as B, without a token, with one permission only, as
#            who the response is about; anonymous responses; the database's policy
#
# The API the script starts takes the events, runs, deadlines and returns of these
# two organisations only, and puts off what it makes to send by 30 days. An API
# of an older version that ticks the same database would open tasks without
# looking for a delegate, and doesn't know a pause: pause its tick first.
#
# Needs both roles' URLs: from cx-api/db-roles/.env (scripts.py db:roles) if
# it's there, or else from cx-api/.env. Needs JOBS_CRON_SECRET, SECRETS_KEY and
# the file storage (cx-api/.env) and Redis. Ports: $PORT (default 8056), $PORT2
# (8057, only while it starts), stand-in Teams $MOCK_TEAMS_PORT (9423), all
# stopped at the end.
# Writes: the two organisations of the isolation fixture (tag wfe42) and
# everything in them, their event_outbox rows too, removed at the end, also when
# the script fails (KEEP=1 keeps them). Only the audit log keeps its entries.
#   Usage: bash e2e/workflow-e42-curl.sh    one line per check; exits 1 on any finding
#          PARTS="pause races" bash e2e/workflow-e42-curl.sh    only these
#          bash e2e/workflow-e42-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
PORT="${PORT:-8056}"
PORT2="${PORT2:-8057}"
TPORT="${MOCK_TEAMS_PORT:-9423}"
export ACCESS_TOKEN_EXPIRE_MINUTES=180  # a run is longer than the 15 minutes of a sign-in
PARTS="${PARTS:-deleg tasks end pause races leaks}"
want() { [[ " $PARTS " == *" $1 "* ]]; }
SELF=workflow-e42-curl.sh TAG="${TAG:-wfe42}" NET="${NET:-242}" SLACK="" PHONES=""
HERE_E42="$(cd "$(dirname "$0")" && pwd)"

# before anything is written: the lib only knows of older migrations
if [ "${1:-}" != remove ]; then
  API_DIR_E42="$HERE_E42/../../cx-api"
  PY_E42="${E2E_API_PYTHON:-$API_DIR_E42/venv/Scripts/python.exe}"
  [ -x "$PY_E42" ] || PY_E42="$API_DIR_E42/venv/bin/python"
  MIGRATED="$( (cd "$API_DIR_E42" && PYTHONUTF8=1 "$PY_E42" -c "
from sqlalchemy import text
from db import system_engine
with system_engine.connect() as c:
    print(c.execute(text('''select to_regclass('public.task_delegations') is not null and 3 = (select count(*) from pg_attribute
      where attrelid = to_regclass('public.workflow_tasks') and not attisdropped
      and attname in ('delegated_from_id', 'delegation_id', 'paused_at'))''')).scalar())") 2>/dev/null | tr -d '\r' | tail -1)"
  [ "$MIGRATED" = True ] || { echo "setup failed: the 9a0b1c2d3e4f migration (E4.2) isn't applied to this database, or it didn't answer. Nothing was written"; exit 2; }
fi

# the fixture, the helpers, the clean-up
# shellcheck source=workflow-deadlines-lib.sh
. "$HERE_E42/workflow-deadlines-lib.sh" || exit 2
unset SUB; SUB=""   # here one response at a time
export LOGINS_PER_MINUTE_PER_IP=1000   # everybody signs in from this one address

# Nothing of the two organisations stays in the outbox, also what was made while
# they were removed: only for ids that no organisation has any more
remove_all() { # remove_all A_ORG B_ORG
  [ -z "$1" ] || remove_workflows "$1" "$2" || return 1
  api_py scripts.py e2e:isolation --remove --tag "$TAG" || return 1
  [ -n "$1" ] || return 0
  api_py - "$1" "$2" <<'PYEOF'
import sys
from sqlalchemy import bindparam, text
from db import system_session
with system_session() as db:
    gone = db.execute(text(
        "DELETE FROM event_outbox e WHERE e.organisation_id IN :ids "
        "AND NOT EXISTS (SELECT 1 FROM organisations o WHERE o.id = e.organisation_id)"
    ).bindparams(bindparam("ids", expanding=True)), {"ids": [int(a) for a in sys.argv[1:3]]}).rowcount
    db.commit()
print(f"removed {gone} more of event_outbox")
PYEOF
}

# --- the API: the lib's, with its jobs finding only the work of these organisations --------

cat > "$TMP/e42_api.py" <<'PYEOF'
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.getcwd())
import uvicorn  # noqa: E402
from sqlalchemy import event, select  # noqa: E402

from main import app  # noqa: E402
from modules.events import repository as events  # noqa: E402
from modules.events.model import OutboxEvent  # noqa: E402
from modules.notifications import service  # noqa: E402
from modules.notifications.model import NotificationDelivery  # noqa: E402
from modules.workflow_tasks import repository as tasks  # noqa: E402
from modules.workflows import repository as workflows  # noqa: E402

port, own = int(sys.argv[1]), {int(o) for o in sys.argv[2:4]}


@event.listens_for(NotificationDelivery, "before_insert")
def put_off(_mapper, _connection, row):
    if row.organisation_id in own:
        row.next_attempt_at = datetime.now(timezone.utc) + timedelta(days=30)


def own_events(db, *, now, limit):
    return list(db.scalars(
        select(OutboxEvent.id)
        .where(OutboxEvent.organisation_id.in_(own), OutboxEvent.status == "pending", OutboxEvent.available_at <= now)
        .order_by(OutboxEvent.available_at, OutboxEvent.id).limit(limit)
    ))


def own_of(find):  # these give (id, organisation id)
    return lambda db, *, now, limit: [one for one in find(db, now=now, limit=100_000) if one[1] in own][:limit]


service.deliver_due = lambda *_a, **_k: {"sent": 0, "failed": 0, "retrying": 0}
events.pending_event_ids = own_events
workflows.due_instances, tasks.due_timers = own_of(workflows.due_instances), own_of(tasks.due_timers)
tasks.delegations_over = own_of(tasks.delegations_over)
uvicorn.run(app, host="127.0.0.1", port=port)
PYEOF
kill "$API_PID" "$API2_PID" 2>/dev/null; wait "$API_PID" "$API2_PID" 2>/dev/null; API_PID="" API2_PID=""  # nothing here needs the second
for _ in $(seq 1 60); do curl -s -o /dev/null --max-time 2 "$API/docs" || break; sleep 0.5; done
curl -s -o /dev/null --max-time 2 "$API/docs" && stop "the lib's API at $API didn't stop"
(cd "$API_DIR" && PYTHONUTF8=1 exec "$PY" "$TMP/e42_api.py" "$PORT" "$A_ORG" "$B_ORG" > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90 "$TMP/api.log"

# --- the database, only in these two organisations -------------------------------------------

cat > "$TMP/e42_db.py" <<'PYEOF'
import json
import os
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.getcwd())
from sqlalchemy import bindparam, text  # noqa: E402

from db import system_session  # noqa: E402
from scripts import _e2e_isolation_names  # noqa: E402

tag, a, b, what, *rest = sys.argv[1:]
ids = [int(a), int(b)]


def sql(statement):
    return text(statement).bindparams(bindparam("orgs", expanding=True)) if ":orgs" in statement else text(statement)


def moved(table, allowed, where, times, **params):
    """Sets these times of a row; null for none."""
    given = json.loads(times)
    assert given and set(given) <= allowed
    sets = ", ".join(f"{name} = cast(:{name} as timestamptz)" for name in given)
    return run(f"update {table} set {sets} where organisation_id in :orgs and {where}", **given, **params).rowcount


with system_session() as db:
    names = _e2e_isolation_names(tag)
    if [db.scalar(text("select name from organisations where id = :o"), {"o": o}) for o in ids] != [names["A"], names["B"]]:
        sys.exit("not this script's organisations")

    def run(statement, **params):
        return db.execute(sql(statement), {"orgs": ids, **params})

    if what == "runs":  # of one response, oldest first, with their tasks and history
        out = run("""
            select coalesce(json_agg(json_build_object(
              'id', i.id, 'workflow', i.workflow_id, 'status', i.status, 'node', i.current_node_id, 'error', i.error,
              'outcome', i.outcome, 'parent', i.parent_id,
              'tasks', (select coalesce(json_agg(json_build_object('id', t.id, 'kind', t.kind, 'node', t.node_id,
                  'status', t.status, 'assignee', t.assignee_id, 'role', t.role_id, 'from', t.delegated_from_id,
                  'delegation', t.delegation_id, 'opened', t.opened_at, 'due', t.due_at, 'timer', t.timer_at,
                  'paused', t.paused_at, 'reminded', t.reminded_at, 'overdue', t.overdue_at, 'by', t.decided_by,
                  'answer', t.answer_submission_id, 'trace', t.trace) order by t.round, t.position, t.id), '[]')
                from workflow_tasks t where t.instance_id = i.id),
              'log', (select coalesce(json_agg(json_build_object('action', replace(e.action, 'workflow.', ''), 'actor', e.actor_id,
                  'data', e.data) order by e.id), '[]')
                from audit_events e where e.entity_type = 'workflow_instance' and e.entity_id = i.id)
            ) order by i.id), '[]') from workflow_instances i
            where i.organisation_id in :orgs and i.submission_id = :s""", s=int(rest[0])).scalar_one()
        print(json.dumps(out))
    elif what == "left":  # events to hand out and runs between two steps
        print(run("""
            select (select count(*) from event_outbox where status = 'pending' and organisation_id in :orgs
                      and available_at <= now() + interval '10 minutes')
                 + (select count(*) from workflow_instances where status = 'running' and organisation_id in :orgs)""").scalar_one())
    elif what == "task":  # the times of the open tasks of a run's step
        print(moved("workflow_tasks", {"opened_at", "due_at", "timer_at", "paused_at"}, "instance_id = :i and status = 'open'",
                    rest[1], i=int(rest[0])))
    elif what == "delegation":  # the times of a delegation
        print(moved("task_delegations", {"starts_at", "ends_at"}, "id = :d", rest[1], d=int(rest[0])))
    elif what == "delegated":  # a delegation's row and its entries in the audit log
        print(json.dumps(run("""
            select json_build_object('row', (select row_to_json(t) from task_delegations t where t.id = :d and t.organisation_id in :orgs),
              'log', (select coalesce(json_agg(json_build_object('action', e.action, 'actor', e.actor_id, 'severity', e.severity,
                 'data', e.data, 'changes', e.changes, 'org', e.organisation_id) order by e.id), '[]')
              from audit_events e where e.entity_type = 'task_delegation' and e.entity_id = :d and e.organisation_id in :orgs))""",
              d=int(rest[0])).scalar_one()))
    elif what == "queued":  # whether the deadline job finds this run, and the returns job
        from modules.workflow_tasks import repository as tasks
        now = datetime.now(timezone.utc)
        print(*(sum(1 for i, _ in find(db, now=now, limit=100_000) if i == int(rest[0])) for find in (tasks.due_timers, tasks.delegations_over)))
    db.commit()
PYEOF
db_() { # once more when the connection was lost
  local out; out="$(api_py "$TMP/e42_db.py" "$TAG" "$A_ORG" "$B_ORG" "$@" 2>>"$TMP/state.log" | tr -d '\r' | tail -1)"
  [ -n "$out" ] || { sleep 2; out="$(api_py "$TMP/e42_db.py" "$TAG" "$A_ORG" "$B_ORG" "$@" 2>>"$TMP/state.log" | tr -d '\r' | tail -1)"; }
  echo "$out"
}

# settle: ticks until no event waits and no run is between two steps
settle() {
  local i left=""
  for i in $(seq 1 12); do
    tick 1 events.relay workflows.run
    left="$(db_ left)"
    [ "$left" = 0 ] && return 0
    sleep 2
  done
  bad "the events and steps were all handled: '$left' left :: $(tail -1 "$TMP/state.log" | head -c 300)"
}
job() { tick 1 workflows.deadlines; }   # returns, reminders and deadlines
look() { LOOK="$(db_ runs "$1")"; [ "${LOOK:0:1}" = "[" ] || stop "the database couldn't be read :: $(tail -2 "$TMP/state.log" | head -c 300)"; }
# of KEY "JS of r, its last run, and t, that run's last task" -> the value
of() { echo "$LOOK" | js "((r,t)=>$2)(...(r=>[r,r.tasks.at(-1)||{}])(d.filter(x=>x.workflow===${WF[$1]}).at(-1)||{tasks:[],log:[]}))"; }
is() { # is KEY "JS" WHAT
  if [ "$(of "$1" "!!($2)" 2>/dev/null)" = true ]; then pass "$3"
  else bad "$3 :: $(of "$1" "JSON.stringify({...r,log:r.log.slice(-4)})" 2>/dev/null | head -c 1200)"; fi
}
run_id() { local id; id="$(of "$1" "r.id||''")"; [[ "$id" =~ ^[0-9]+$ ]] || stop "no run of workflow $1 :: $(echo "$LOOK" | head -c 500)"; echo "$id"; }
# task_id KEY [JS of x, a task]: the last one that holds
task_id() { local id; id="$(of "$1" "(r.tasks.filter(x=>${2:-true}).at(-1)||{id:''}).id")"; [[ "$id" =~ ^[0-9]+$ ]] || stop "no task (${2:-any}) of workflow $1 :: $(of "$1" "JSON.stringify(r)" | head -c 700)"; echo "$id"; }

nowhere() { # nowhere WORDS WHAT: none of them (a|b) anywhere in the answer
  if [ -z "$BODY" ]; then bad "$2 :: no answer to search"
  elif printf '%s' "$BODY" | tr '\r\n' '  ' | grep -qE "$1"; then bad "$2 :: found $(printf '%s' "$BODY" | tr '\r\n' '  ' | grep -oE ".{60}($1).{40}" | head -2 | tr '\n' ' ')"
  else pass "$2"; fi
}
iso() { node -e 'console.log(new Date(Date.now()+Number(process.argv[1])*6e4).toISOString())' -- "$1"; }   # in MINUTES

# --- people, forms, workflows, delegations -----------------------------------------------------

# lanes N COMMAND...: N at a time. What they make goes to files, which `gather` reads
lanes() {
  local n="$1" lane i one pid pids=() failed=0; shift
  for lane in $(seq 0 $((n - 1))); do
    ( i=0; for one in "$@"; do [ $((i % n)) != "$lane" ] || eval "$one"; i=$((i + 1)); done; true ) & pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
  [ "$failed" = 0 ] || exit 2
  gather
}
declare -A ID FORM Q WF DG
gather() {
  local file
  for file in "$TMP"/id.*; do [ -e "$file" ] && ID[${file##*/id.}]="$(<"$file")"; done
  for file in "$TMP"/wf.*; do [ -e "$file" ] && WF[${file##*/wf.}]="$(<"$file")"; done
  for file in "$TMP"/dg.*; do [ -e "$file" ] && DG[${file##*/dg.}]="$(<"$file")"; done
}
perm_ids() { js "JSON.stringify('$1'.split(' ').filter(Boolean).map(n=>d.find(p=>p.resource+':'+p.action===n).id))" < "$TMP/permissions"; }
make_role() { call A POST /roles "{\"name\":\"$1 $S\",\"permission_ids\":$(perm_ids "$2")}"; need 201 "the role $1"; ROLE=$(get d.id); }
unit() { call A POST /units "{\"name\":\"$1 $S\",\"type\":\"branch\",\"organisation_id\":$A_ORG,\"parent_unit_id\":$A_UNIT}"; need 201 "the unit $1"; UNIT_ID=$(get d.id); }
# form KEY FIELDS_JSON [MORE_JSON]: FORM[KEY], and Q[KEY.<question key>]
form() {
  call A POST /forms "{\"name\":\"$1 $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"]${3:-},\"fields\":$2}"; need 201 "A's form $1"
  FORM[$1]=$(get d.id)
  local key; for key in $(get "d.fields.map(f=>f.key).join(' ')"); do Q[$1.$key]=$(get "d.fields.find(f=>f.key==='$key').id"); done
}
TRIGGER_FIELDS='[{"key":"days","question":"Days","type":"number","order":0},{"key":"why","question":"Why","type":"long_text","order":1},{"key":"proof","question":"Proof","type":"file","order":2}]'
tform() { form "$1" "$TRIGGER_FIELDS" "${2:-}"; }
PROOF="$TMP/proof.pdf"; printf '%%PDF-1.4 workflow e42 %s\n' "$S" > "$PROOF"
upload() { # upload JAR FORM_KEY: as the browser does; FILE is its id
  call "$1" POST /files/uploads "{\"purpose\":\"form_answer\",\"name\":\"proof.pdf\",\"content_type\":\"application/pdf\",\"size\":$(wc -c < "$PROOF" | tr -d ' '),\"form_id\":${FORM[$2]},\"field_id\":${Q[$2.proof]}}"
  need 201 "$1 starts an upload"
  local url type code; FILE=$(get d.file.id); url="$(get d.upload.url)"; type="$(get "d.upload.headers['Content-Type']")"
  code="$(curl -s -o /dev/null -w '%{http_code}' --retry 4 --retry-all-errors --retry-delay 2 -X PUT -H "Content-Type: $type" --data-binary "@$PROOF" "$url")"
  [ "$code" = 200 ] || stop "the storage answered $code to $1's upload"
  call "$1" POST "/files/$FILE/complete"; need 200 "$1 completes the upload"
}
# respond JAR FORM_KEY [file|-] [ABOUT]: SUB, and FILE
respond() {
  local about="" proof=""
  [ -z "${4:-}" ] || about=",\"subject_employee_id\":$4"
  [ "${3:-}" != file ] || { upload "$1" "$2"; proof=",\"${Q[$2.proof]}\":{\"file_id\":$FILE}"; }
  call "$1" POST /submissions/start "{\"form_id\":${FORM[$2]}$about}"; need 201 "$1 starts a response"
  SUB=$(get d.id)
  call "$1" POST "/submissions/$SUB/submit" "{\"answers\":{\"${Q[$2.days]}\":5,\"${Q[$2.why]}\":\"$SECRET\"$proof}}"; need 200 "$1 submits it"
}
# doc NODES LINKS: a document. NODES: [id, type, config]; LINKS: [source, port, target].
# Written as JS. Steps tell in the app unless they say otherwise
doc() {
  node -e '
const [nodes, links] = process.argv.slice(1).map((t) => (0, eval)("(" + t + ")"));
const told = { channels: ["in_app"] };
const defaults = { trigger: { events: ["submission.submitted"] }, approval: told, task: told, form: told, end: told };
console.log(JSON.stringify({
  schema: "workflow/1.0",
  nodes: nodes.map(([id, type, config], i) => ({ id, type, name: id, position: { x: 40, y: 170 * i }, config: { ...defaults[type], ...config } })),
  edges: links.map(([source, port, target], i) => ({ id: "e" + i, source, port, target })),
}));' "$1" "$2"
}
# line FORM_ID|- "[id,type,config]"...: one step after the other, then an end that
# approves; an approval goes on the same way whatever is decided. "-": no form,
# started by another workflow only
line() {
  local form="$1" nodes links="" prev=t type="" one id; shift
  if [ "$form" = - ]; then nodes="['t','trigger',{events:[]}]"; else nodes="['t','trigger',{form_id:$form}]"; fi
  to() { # from the step before to this one
    if [ "$type" = approval ]; then links+="['$prev','approved','$1'],['$prev','rejected','$1'],"
    else links+="['$prev','next','$1'],"; fi
  }
  for one in "$@"; do
    id="${one:2}"; id="${id%%\'*}"   # the id between the first quotes
    nodes+=",$one"; to "$id"; prev="$id"
    case "$one" in *"'approval'"*) type=approval ;; *) type="" ;; esac
  done
  to z
  doc "[$nodes,['z','end',{outcome:'approved'}]]" "[$links]"
}
flow() { # flow KEY DOCUMENT [JAR]: publishes it, as "KEY <stamp>"
  local by="${3:-A}"
  call "$by" POST /workflows "{\"name\":\"$1 $S\",\"document\":$2}"; need 201 "$by's workflow $1"
  get d.id > "$TMP/wf.$1"
  # a few at a time in one organisation (common/at_once.py), and these are published side by side
  local id etag try; id="$(get d.id)"; etag="$(get d.draft_etag)"
  for try in 1 2 3 4 5 6 7 8 9 10; do
    call "$by" POST "/workflows/$id/publish" "" -H "If-Match: $etag"
    [ "$CODE" = 503 ] || break
    sleep 1
  done
  need 200 "$1 is published"
}
emp() { echo "{kind:'employee',employee_id:${ID[$1]}}"; }
# ask MODE "NAME..." [MORE]: an approval step by these people
ask() { local mode="$1" list="" one; for one in $2; do list+="$(emp "$one"),"; done; echo "['ask','approval',{mode:'$mode',approvers:[$list]${3:-}}]"; }
asks() { flow "$1" "$(line "${FORM[$2]}" "$(ask "$3" "$4" "${5:-}")")"; }   # asks KEY FORM_KEY MODE "NAME..." [MORE]
# wants DELEGATE_ID ENDS [OWNER_ID|-] ["WF_ID,..."|-] [STARTS]: the request's body
wants() {
  local more=""
  [ "${3:--}" = - ] || more+=",\"employee_id\":$3"
  [ "${4:--}" = - ] || more+=",\"workflow_ids\":[$4]"
  [ -z "${5:-}" ] || more+=",\"starts_at\":\"$5\""
  echo "{\"delegate_id\":$1,\"ends_at\":\"$2\"$more}"
}
# deleg KEY OWNER DELEGATE WORKFLOW_KEY|- [STARTS_IN_MINUTES]: by A's admin, for a day
deleg() {
  local flows=- starts=""
  [ "$4" = - ] || flows="$(cat "$TMP/wf.$4")"
  [ -z "${5:-}" ] || starts="$(iso "$5")"
  call A POST /delegations "$(wants "${ID[$3]}" "$(iso 1440)" "${ID[$2]}" "$flows" "$starts")"; need 201 "$2's tasks of $4 go to $3"
  get d.id > "$TMP/dg.$1"
}
finish_() { call "${2:-A}" POST "/delegations/${DG[$1]}/end"; }   # finish_ KEY [JAR]
told() { # told JAR TEMPLATE [LINK]: how many such messages
  call "$1" GET "/notifications?limit=100&locale=en"; need 200 "$1's bell"
  get "d.items.filter(n=>n.template==='$2'&&(!'${3:-}'||n.link==='${3:-}')).length"
}
# went KEY OWNER DELEGATE WHAT: the last task is the delegate's for the owner, and the log says so
went() {
  is "$1" "t.status==='open'&&t.assignee===${ID[$3]}&&t.from===${ID[$2]}&&t.delegation===${DG[$1]}&&r.log.filter(e=>e.action==='task_delegated'&&e.data.task_id===t.id&&e.actor===null&&e.data.from_employee===${ID[$2]}&&e.data.to_employee===${ID[$3]}&&e.data.delegation_id===${DG[$1]}).length===1" "$4"
}
# stays KEY OWNER WHAT: their task is theirs, and nothing in the log hints at why
stays() {
  is "$1" "r.tasks.some(x=>x.assignee===${ID[$2]}&&x.from===null&&x.delegation===null&&x.status==='open')&&!r.log.some(e=>e.action==='task_delegated'&&e.data.from_employee===${ID[$2]})" "$3"
}
in_list() { # in_list JAR TASK true|false WHAT
  call "$1" GET "/workflow-tasks?limit=200"; need 200 "$1's inbox"; truthy "d.items.some(x=>x.id===$2)===$3" "$4"
}
# reads JAR TASK FILE OWNER WHAT: the task, its response and the file, done for OWNER
reads() {
  call "$1" GET "/workflow-tasks/$2"; expect 200 "$5"
  truthy "d.request&&d.request.answers.some(a=>a.answer==='$SECRET')&&d.assignee.id===${ID[$1]}&&(${4:-0}?d.on_behalf_of&&d.on_behalf_of.id===${4:-0}:d.on_behalf_of===null)" "  with the answers, and whose it is"
  call "$1" GET "/workflow-tasks/$2/history"; expect 200 "  the history"
  call "$1" GET "/files/$3"; expect 200 "  the file"
  call "$1" GET "/files/$3/link"; expect 200 "  a link to it"
  in_list "$1" "$2" true "  and it is in their inbox"
}
# shut JAR TASK FILE|- WHAT: nothing of it. "-": another task of theirs opens the file
shut() {
  local one method path body
  for one in "GET " "GET /history" "POST /claim" "POST /answer" "POST /pause" "POST /resume" "POST /decide"; do
    read -r method path <<< "$one"; body=""
    [ "$path" != /decide ] || body="{\"outcome\":\"approved\",\"decision_key\":\"shut-$RANDOM$RANDOM$S\"}"
    call "$1" "$method" "/workflow-tasks/$2$path" "$body"; refused 404 workflow_tasks.not_found "$4: $method ${path:-the task}"
  done
  if [ "$3" != - ]; then
    call "$1" GET "/files/$3"; refused 404 files.not_found "  nor the file"
    call "$1" GET "/files/$3/link"; refused 404 files.not_found "  nor a link to it"
  fi
  in_list "$1" "$2" false "  nor is it in their inbox"
}

# all_pages JAR STATUS WHAT: everyone's tasks, a page of 7 at a time, come to the same as at once
all_pages() {
  local whole pages="" total offset=0
  call "$1" GET "/workflow-tasks?scope=all&status=$2&limit=200"; expect 200 "$3"; whole="$(get "d.items.map(i=>i.id).join()")"; total="$(get d.total)"
  while [ "$offset" -lt "${total:-0}" ]; do
    call "$1" GET "/workflow-tasks?scope=all&status=$2&limit=7&offset=$offset"; [ "$CODE" = 200 ] || { bad "$CODE page at $offset :: $BODY"; return; }
    pages+="${pages:+,}$(get "d.items.map(i=>i.id).join()")"; offset=$((offset + 7))
  done
  same "$pages" "$whole" "  page by page the same $total, each once"
}

# --- setup -----------------------------------------------------------------------------------

echo "setup: people"
call A GET /roles/permissions; need 200 "the permissions"; printf '%s' "$BODY" > "$TMP/permissions"
make_role HR ''; HR=$ROLE
make_role Watcher workflows:read; WATCHES=$ROLE
make_role PubOnly workflows:publish; PUBONLY=$ROLE
make_role Publisher "workflows:read workflows:publish"; PUBLISHES=$ROLE
make_role Auditor audit:read; AUDITS=$ROLE
unit Shop; SHOP=$UNIT_ID; unit Elsewhere; ELSE=$UNIT_ID
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in again"
ADMIN=$(echo "$FIX" | js d.A.employee_id)
hire A lead "$SHOP" ""; gather
lanes 3 "hire A sender $SHOP ',\"manager_id\":${ID[lead]}'" "hire A head $SHOP ''" "hire A own $SHOP ''" "hire A del $SHOP ''" \
  "hire A own2 $SHOP ''" "hire A x $SHOP ''" "hire A y $SHOP ''" "hire A planner $SHOP ''" "hire A far $ELSE ''" \
  "hire A gone $SHOP ''" "hire A late $SHOP ''" "hire A temp $SHOP ''" "hire A temp2 $SHOP ''" "hire A other $SHOP ''" \
  "hire A hr1 $SHOP ',\"role_id\":$HR'" "hire A hr2 $SHOP ',\"role_id\":$HR'" "hire A watcher $SHOP ',\"role_id\":$WATCHES'" \
  "hire A pubonly $SHOP ',\"role_id\":$PUBONLY'" "hire A publisher $SHOP ',\"role_id\":$PUBLISHES'" \
  "hire A auditor $SHOP ',\"role_id\":$AUDITS'" "hire B bemp $B_UNIT ''"
call A PATCH "/units/$SHOP" "{\"head_employee_id\":${ID[head]}}"; need 200 "the head of the shop"
call A PATCH "/employees/${ID[gone]}" '{"is_active":false}'; need 200 "somebody is deactivated"
NOBODY=2147483000   # an id that no row has
ROUND_THE_CLOCK='{"timezone":"Africa/Cairo","weekend_days":[],"work_start":"00:00","work_end":"23:59","holidays":[]}'

# === delegations ===============================================================================

if want deleg; then
echo "delegations: which workflows one may choose"
tform plan
asks plana plan any planner; asks planb plan any x
call A POST /workflows "{\"name\":\"draft $S\",\"document\":$(line "${FORM[plan]}" "$(ask any x)")}"; need 201 "a draft"; DRAFT=$(get d.id)
call B POST /workflows "{\"name\":\"foreign $S\",\"document\":$(line - "['n','notify',{}]")}"; need 201 "B's workflow"; FOREIGN=$(get d.id)
gather; PA=${WF[plana]}; PB=${WF[planb]}
call planner GET /delegations/workflows; expect 200 "nobody asked them anything yet"; truthy "d.length===0" "  so there is nothing to choose"
respond sender plan; settle
call planner GET /delegations/workflows; truthy "d.length===1&&d[0].id===$PA&&d[0].name==='plana $S'" "once a workflow asked them, that one and no other"
call watcher GET /delegations/workflows; truthy "[$PA,$PB].every(i=>d.some(w=>w.id===i))&&!d.some(w=>[$DRAFT,$FOREIGN].includes(w.id))" "workflows:read chooses from all that are published, no draft"
call A GET "/delegations/workflows?employee_id=${ID[planner]}"; truthy "[$PA,$PB].every(i=>d.some(w=>w.id===i))&&!d.some(w=>[$DRAFT,$FOREIGN].includes(w.id))" "an admin for somebody else too"
call planner GET "/delegations/workflows?employee_id=${ID[x]}"; refused 403 delegations.admin_only "nobody else asks for somebody else"
call watcher GET "/delegations/workflows?employee_id=${ID[x]}"; refused 403 delegations.admin_only "nor with workflows:read"

echo "delegations: refused"
DAY=$(iso 1440); P=planner
one_answer() { # one_answer JAR ERROR WHAT BODY...: each is refused with the very same answer
  local jar="$1" error="$2" what="$3" first="" one n=0; shift 3
  for one in "$@"; do
    call "$jar" POST /delegations "$one"; n=$((n + 1))
    if [ "$n" = 1 ]; then refused 422 "$error" "$what"; first="$CODE $BODY"; else same "$CODE $BODY" "$first" "  the same answer, word for word ($n)"; fi
  done
}
one_answer $P delegations.delegate_invalid "a delegate who is unknown, inactive, of B, of a unit they can't look in, or themselves" \
  "$(wants $NOBODY "$DAY")" "$(wants "${ID[gone]}" "$DAY")" "$(wants "$B_ADMIN" "$DAY")" "$(wants "${ID[bemp]}" "$DAY")" "$(wants "${ID[far]}" "$DAY")" "$(wants "${ID[planner]}" "$DAY")"
one_answer A delegations.delegate_invalid "for the admin: unknown, inactive, of B, or whose tasks they are" \
  "$(wants $NOBODY "$DAY" "${ID[planner]}")" "$(wants "${ID[gone]}" "$DAY" "${ID[planner]}")" "$(wants "${ID[bemp]}" "$DAY" "${ID[planner]}")" "$(wants "${ID[planner]}" "$DAY" "${ID[planner]}")"
one_answer A delegations.employee_invalid "tasks of somebody unknown, inactive or of B" \
  "$(wants "${ID[x]}" "$DAY" $NOBODY)" "$(wants "${ID[x]}" "$DAY" "${ID[gone]}")" "$(wants "${ID[x]}" "$DAY" "${ID[bemp]}")"
one_answer $P delegations.workflows_invalid "a workflow that doesn't exist, that didn't ask them, a draft, B's, one of several, or one twice" \
  "$(wants "${ID[x]}" "$DAY" - $NOBODY)" "$(wants "${ID[x]}" "$DAY" - "$PB")" "$(wants "${ID[x]}" "$DAY" - "$DRAFT")" "$(wants "${ID[x]}" "$DAY" - "$FOREIGN")" "$(wants "${ID[x]}" "$DAY" - "$PA,$PB")" "$(wants "${ID[x]}" "$DAY" - "$PA,$PA")"
for who in $P watcher pubonly publisher auditor; do
  call $who POST /delegations "$(wants "${ID[x]}" "$DAY" "${ID[own]}")"; refused 403 delegations.admin_only "$who for somebody else"
done
call $P POST /delegations "$(wants "${ID[x]}" "$(iso -5)")"; refused 422 delegations.ends_too_early "ends in the past"
call $P POST /delegations "$(wants "${ID[x]}" "$(iso 60)" - - "$(iso 120)")"; refused 422 delegations.ends_too_early "ends before it starts"
call $P POST /delegations "$(wants "${ID[x]}" "$(iso 528500)")"; refused 422 delegations.too_long "a day too long"
call $P POST /delegations "$(wants "${ID[x]}" "$(iso 528600)" - - "$(iso 528500)")"; refused 422 delegations.starts_too_late "starts in more than a year"
for body in "{\"delegate_id\":${ID[x]},\"ends_at\":\"2027-02-01T10:00:00\"}" "{\"delegate_id\":${ID[x]}}" "{\"ends_at\":\"$DAY\"}" "{\"delegate_id\":${ID[x]},\"ends_at\":\"$DAY\",\"workflow_ids\":[]}" \
  "{\"delegate_id\":${ID[x]},\"ends_at\":\"$DAY\",\"workflow_ids\":[$(seq -s, 1 51)]}" "{\"delegate_id\":${ID[x]},\"ends_at\":\"$DAY\",\"organisation_id\":$B_ORG}" \
  "{\"delegate_id\":${ID[x]},\"ends_at\":\"$DAY\",\"created_by\":$ADMIN}" "{\"delegate_id\":0,\"ends_at\":\"$DAY\"}" "{\"delegate_id\":99999999999,\"ends_at\":\"$DAY\"}" \
  "{\"delegate_id\":${ID[x]},\"ends_at\":\"$DAY\",\"workflow_ids\":[99999999999]}" "{\"delegate_id\":${ID[x]},\"ends_at\":\"9999-12-31T23:59:59Z\"}" "[]"; do
  call $P POST /delegations "$body"; expect 422 "$(echo "$body" | head -c 110)"
done
call $P POST /delegations "$(wants "${ID[gone]}" "$DAY")" -H 'Accept-Language: ar'; truthy '/[\u0600-\u06FF]/.test(d.detail)' "told so in Arabic too"
call $P GET "/delegations?limit=200"; truthy "d.total===0" "and none of it was saved"

echo "delegations: one's own"
call $P POST /delegations "$(wants "${ID[x]}" "$DAY" - "$PA")"; expect 201 "for one workflow"; D1=$(get d.id)
truthy "d.employee.id===${ID[planner]}&&d.employee.name==='planner $FAMILY'&&d.delegate.id===${ID[x]}&&d.delegate.name==='x $FAMILY'&&d.status==='active'&&d.ended_at===null&&d.can_end===true&&d.created_by.id===${ID[planner]}&&d.workflows.length===1&&d.workflows[0].id===$PA&&Date.parse(d.ends_at)===Date.parse('$DAY')&&Math.abs(Date.parse(d.starts_at)-Date.now())<6e4" "  from now on, with both names"
call x GET "/notifications?limit=100&locale=en"; truthy "d.items.filter(n=>n.template==='delegation.received'&&n.title==='You have the tasks of planner $FAMILY'&&n.link==='/tasks/delegation').length===1" "the delegate is told, once"
same "$(told planner delegation.set_for_you)" 0 "who set it isn't"
call $P POST /delegations "$(wants "${ID[y]}" "$(iso 60)")"; refused 409 delegations.overlaps "every workflow, while one of them is delegated"
call $P POST /delegations "$(wants "${ID[y]}" "$(iso 60)" - "$PA")"; refused 409 delegations.overlaps "the same workflow to somebody else"
call $P POST /delegations "$(wants "${ID[y]}" "$(iso 2000)" - "$PA" "$(iso 1439)")"; refused 409 delegations.overlaps "also when it begins a minute before the first ends"
call $P POST /delegations "$(wants "${ID[y]}" "$(iso 2000)" - "$PA" "$DAY")"; expect 201 "beginning the moment the first ends"; D2=$(get d.id); truthy "d.status==='scheduled'" "  it is scheduled"
echo "delegations: by an admin"
call A POST /delegations "$(wants "${ID[y]}" "$DAY" "${ID[planner]}" "$PB")"; expect 201 "another workflow at the same time"; D3=$(get d.id)
truthy "d.created_by.id===$ADMIN&&d.can_end===true&&d.employee.id===${ID[planner]}" "  the admin set it"
call planner GET "/notifications?limit=100&locale=en"; truthy "d.items.filter(n=>n.template==='delegation.set_for_you'&&n.title==='y $FAMILY gets your tasks').length===1" "whose tasks they are is told"
call A POST /delegations "$(wants "${ID[y]}" "$DAY" "${ID[planner]}")"; refused 409 delegations.overlaps "every workflow: not either"
call A POST /delegations "$(wants "${ID[far]}" "$DAY" "${ID[other]}")"; expect 201 "an admin finds somebody of another unit"; D4=$(get d.id)
echo "delegations: lists"
call $P GET /delegations; expect 200 "mine"; truthy "d.total===3&&d.items.map(i=>i.id).sort((a,b)=>a-b).join()==='$D1,$D2,$D3'&&d.items.every(i=>i.can_end)" "  all three that I gave"
call x GET /delegations; truthy "d.total===1&&d.items[0].id===$D1&&d.items[0].can_end===false" "the delegate sees the one they got, and can't end it"
call other GET /delegations; truthy "d.total===1&&d.items[0].id===$D4" "nobody sees somebody else's"
call watcher GET /delegations; truthy "d.total===0" "also not with workflows:read"
for who in $P watcher pubonly publisher auditor; do call $who GET "/delegations?scope=all"; refused 403 delegations.admin_only "everyone's, as $who"; done
call A GET "/delegations?scope=all&limit=200"; expect 200 "everyone's, as the admin"; truthy "[$D1,$D2,$D3,$D4].every(i=>d.items.some(x=>x.id===i))&&d.items.every(x=>x.can_end)" "  has them"
call $P GET "/delegations?limit=1&offset=1"; truthy "d.items.length===1&&d.total===3" "a page at a time"
echo "delegations: end"
call x POST "/delegations/$D1/end"; refused 403 delegations.not_yours_to_end "the delegate can't"
call x POST "/delegations/$NOBODY/end"; refused 404 delegations.not_found "one that doesn't exist"; MISSING="$CODE $BODY"
for who in other watcher pubonly publisher auditor B bemp; do call $who POST "/delegations/$D1/end"; same "$CODE $BODY" "$MISSING" "to $who it doesn't exist"; done
call $P POST "/delegations/$D1/end"; expect 200 "whose tasks they are can"; truthy "d.status==='ended'&&d.ended_at&&d.can_end===false" "  it is ended"; ENDED=$(get d.ended_at)
call $P POST "/delegations/$D1/end"; expect 200 "again"; truthy "d.ended_at==='$ENDED'" "  changes nothing"
call A POST "/delegations/$D2/end"; expect 200 "the admin ends the one that hasn't begun"
call $P GET "/delegations?ended=true"; truthy "d.total===2&&d.items.every(i=>[$D1,$D2].includes(i.id)&&i.status==='ended')" "the ended ones"
call $P GET "/delegations"; truthy "d.total===1&&d.items[0].id===$D3" "and the others"
call $P POST /delegations "$(wants "${ID[y]}" "$(iso 60)" - "$PA")"; expect 201 "the workflow is free again"
LOG="$(db_ delegated "$D1")"
same "$(echo "$LOG" | js "d.log.map(e=>e.action+':'+e.actor).join()")" "delegation.created:${ID[planner]},delegation.ended:${ID[planner]}" "the audit log has each once, by whom"
same "$(echo "$LOG" | js "d.log.every(e=>e.data.employee_id===${ID[planner]}&&e.data.delegate_id===${ID[x]}&&!/$FAMILY|plana/.test(JSON.stringify(e)))")" true "  with ids, no names"
call A GET "/audit/events?entity_type=task_delegation&entity_id=$D1"; expect 200 "an admin reads them"; truthy "d.items.length===2&&d.items.every(i=>i.severity==='notice')" "  as notices"
truthy "d.names.employee['${ID[planner]}']==='planner $FAMILY'&&d.names.employee['${ID[x]}']==='x $FAMILY'" "  with the names of both"
fi

# === what goes to the delegate =================================================================

if want tasks; then
echo "tasks: workflows and delegations"
tform main
form answer "[{\"key\":\"verdict\",\"question\":\"Verdict\",\"type\":\"single_choice\",\"options\":[\"Yes\",\"No\"],\"is_required\":true,\"order\":0},{\"key\":\"branch\",\"question\":\"Branch\",\"type\":\"lookup\",\"order\":1,\"config\":{\"source\":\"branch\"}}]" ",\"assigned_to_units\":[$ELSE]"
PICK="/forms/${FORM[answer]}/lookup-options/${Q[answer.branch]}"
TO_HEAD=",deadline:{amount:8,unit:'hours',clock:'calendar',remind_at_percent:null,escalation:{kind:'reassign',to:{kind:'unit_head',of:'requester'}}}"
M="${FORM[main]}"
lanes 3 "asks any main any own" "asks all main all 'own x'" "asks major main majority 'own x y'" "asks turns main sequential 'x own'" \
  "asks given main sequential 'x y'" "asks seated main all 'own del'" "asks queued main sequential 'own del'" "asks double main all 'own own2'" \
  "asks hop main any own2" "asks soon main any own" "asks past main any own" "asks idle main any own" "asks sent main any own" \
  "asks free main any own" "asks moved main any own" "asks votes main any 'head x' \"\$TO_HEAD\"" "asks voted main sequential 'head x' \"\$TO_HEAD\"" "asks toh main any x \"\$TO_HEAD\"" \
  "flow pool \"\$(line $M \"['ask','approval',{approvers:[{kind:'role',role_id:$HR,unit_id:$SHOP}]}]\")\"" \
  "flow todo \"\$(line $M \"['ask','task',{assignees:[$(emp own)]}]\")\"" \
  "flow sendown \"\$(line $M \"['ask','task',{assignees:[{kind:'requester'}]}]\")\"" \
  "flow fill \"\$(line $M \"['f','form',{form_id:${FORM[answer]},assignee:$(emp own)}]\")\"" \
  "flow child \"\$(line - \"$(ask any own)\")\"" "flow child2 \"\$(line - \"$(ask any own)\")\""
lanes 2 "flow parent \"\$(line $M \"['s','sub_workflow',{workflow_id:${WF[child]}}]\")\"" "flow parent2 \"\$(line $M \"['s','sub_workflow',{workflow_id:${WF[child2]}}]\")\""
lanes 3 "deleg any own del any" "deleg all own del all" "deleg major own del major" "deleg given own del given" "deleg seated own del seated" \
  "deleg queued own del queued" "deleg double own del double" "deleg double2 own2 del double" "deleg hop own2 del hop" "deleg hop2 del x hop" \
  "deleg soon own del soon 60" "deleg past own del past" "deleg idle own late idle" "deleg sent own sender sent" "deleg moved own del moved" \
  "deleg votes head del votes" "deleg voted head del voted" "deleg toh head del toh" "deleg pool hr1 del pool" "deleg todo own sender todo" "deleg sendown sender del sendown" \
  "deleg fill own del fill" "deleg child own del child" "deleg parent2 own del parent2"
finish_ past; need 200 "one is ended before anything opens"
call A PATCH "/employees/${ID[late]}" '{"is_active":false}'; need 200 "a delegate is deactivated"
respond sender main file; MAIN=$SUB; PROOF1=$FILE; settle; look "$MAIN"

echo "tasks: each opens where it should"
went any own del "any: it goes to the delegate"
is all "r.tasks.length===2&&r.tasks[0].assignee===${ID[del]}&&r.tasks[0].from===${ID[own]}&&r.tasks[1].assignee===${ID[x]}&&r.tasks[1].from===null" "all: one seat goes, the other stays"
is major "r.tasks.length===3&&r.tasks[0].assignee===${ID[del]}&&r.tasks[0].from===${ID[own]}&&r.tasks.slice(1).every(x=>x.from===null)" "majority: the same"
went todo own sender "a task, not an approval, may go to who sent the response"
went fill own del "a form step"
went child own del "the sub-workflow's task, when the delegation is for the sub-workflow"
stays child2 own "but not when it is only for the workflow that starts it"
stays free own "a workflow the delegation isn't for"
stays soon own "a delegation that hasn't begun"
stays past own "one that is over"
stays idle own "the delegate is inactive"
stays sent own "the delegate sent the response to approve"
stays seated own "the delegate is asked already"
is queued "r.tasks[0].assignee===${ID[own]}&&r.tasks[0].from===null&&r.tasks[0].status==='open'&&r.tasks[1].assignee===${ID[del]}&&r.tasks[1].status==='pending'" "  also when their own turn hasn't come"
is double "r.tasks.filter(x=>x.assignee===${ID[del]}).length===1&&r.tasks.filter(x=>x.from===null).length===1&&[${ID[own]},${ID[own2]}].includes(r.tasks.find(x=>x.from===null).assignee)" "two people with one delegate: one seat goes, the other stays"
is hop "t.assignee===${ID[del]}&&t.from===${ID[own2]}&&r.log.filter(e=>e.action==='task_delegated').length===1" "one hop: not on to the delegate's own delegate"
stays sendown sender "what the workflow asks its sender"
is pool "t.assignee===null&&t.from===null&&t.role===$HR" "a role's task that nobody has taken"
same "$(echo "$LOOK" | js "d.every(r=>r.status==='waiting'&&!r.error)")" true "every run waits, none failed"

echo "tasks: what the delegate may open, and the owner not"
T=$(task_id any)
reads del "$T" "$PROOF1" "${ID[own]}" "the delegate reads the task"
call del GET "/workflow-tasks/$T"; truthy "d.on_behalf_of.name==='own $FAMILY'&&d.can_decide&&!d.can_reassign&&!d.can_pause" "  by name, to decide and no more"
shut own "$T" - "the owner, while it is the delegate's"
same "$(told del workflow.approval "/tasks/$T")" 1 "the delegate is told of it"
same "$(told own workflow.approval "/tasks/$T")" 0 "the owner isn't"
for path in "/submissions/$MAIN" "/submissions/$MAIN/detail" "/workflow-instances/$(run_id any)" "/audit/records/workflow_instance/$(run_id any)"; do
  call del GET "$path"; expect 403 "being the delegate opens nothing else: $path"
done
call watcher GET "/workflow-tasks/$T"; truthy "d.assignee.id===${ID[del]}&&d.on_behalf_of.id===${ID[own]}&&d.request===null&&d.can_decide===false" "workflows:read sees both names, not the answers"
T2=$(task_id free); reads own "$T2" "$PROOF1" 0 "the owner reads the ones that stayed"
decide del "$T" approved any1 "Fine by me"; expect 200 "the delegate approves"; truthy "d.status==='done'&&d.on_behalf_of.id===${ID[own]}&&d.assignee.id===${ID[del]}" "  for the owner"
decide del "$T" approved any1 "Fine by me"; expect 200 "the same request again"
settle; look "$MAIN"
is any "r.status==='completed'&&t.by===${ID[del]}&&t.from===${ID[own]}&&r.log.filter(e=>e.action==='task_decided'&&e.actor===${ID[del]}).length===1" "decided by the delegate, and whose it was is kept"
call watcher GET "/workflow-tasks/$T/history"; truthy "d.length===1&&d[0].decided_by.id===${ID[del]}&&d[0].on_behalf_of.id===${ID[own]}&&d[0].on_behalf_of.name==='own $FAMILY'" "the history names both"
call A GET "/audit/records/workflow_instance/$(run_id any)?limit=50"; truthy "d.items.some(e=>e.action==='workflow.task_delegated'&&e.data.from_employee===${ID[own]}&&e.data.to_employee===${ID[del]}&&e.severity==='notice')" "and so does the audit log, by id"
nowhere "$SECRET|Fine by me" "  without an answer or a comment"
call del GET "/workflow-tasks?status=done&limit=200"; truthy "d.items.some(i=>i.id===$T&&i.on_behalf_of&&i.on_behalf_of.id===${ID[own]})" "it is among what they decided"
call del GET "/workflow-tasks/$T"; truthy "d.request===null&&d.comment==='Fine by me'" "the run ended: they keep what they wrote, not the response"
shut own "$T" - "nor can the owner open it afterwards"

echo "tasks: one vote each"
TA=$(task_id all "x.assignee===${ID[x]}"); TD=$(task_id all "x.assignee===${ID[del]}")
for who in own del; do call A POST "/workflow-tasks/$TA/reassign" "{\"employee_id\":${ID[$who]}}"; refused 422 workflow_tasks.already_asked "the other seat can't be given to $who"; done
decide del "$TD" approved all1; expect 200 "the delegate votes"
call A POST "/workflow-tasks/$TA/reassign" "{\"employee_id\":${ID[own]}}"; refused 422 workflow_tasks.already_asked "nor to the owner once the delegate has voted for them"
settle; look "$MAIN"; is all "r.status==='waiting'" "one vote of two isn't enough"
call x GET "/workflow-tasks/$TA/history"; truthy "d.some(e=>e.on_behalf_of&&e.on_behalf_of.id===${ID[own]}&&e.decided_by.id===${ID[del]})" "the other approver sees for whom it was"
decide x "$TA" approved all2; expect 200 "the other one votes"
T=$(task_id major "x.assignee===${ID[del]}"); decide del "$T" approved maj1; expect 200 "majority: the delegate votes"
decide y "$(task_id major "x.assignee===${ID[y]}")" approved maj2; expect 200 "  and one more"
T=$(task_id child); decide del "$T" approved ch1; expect 200 "the delegate decides in the sub-workflow"
T=$(task_id todo); decide sender "$T" done td1; expect 200 "who sent the response does the task for the owner"
call A POST "/workflow-tasks/$(task_id given "x.assignee===${ID[y]}")/reassign" "{\"employee_id\":${ID[own]}}"; expect 200 "the admin gives somebody's coming turn to the owner by name"
lanes 1 "deleg turns own del turns"   # only now: the round has begun, and the owner's turn hasn't come
decide x "$(task_id turns "x.assignee===${ID[x]}")" approved trn1; expect 200 "in turn: the first approves"
decide x "$(task_id given "x.assignee===${ID[x]}")" approved gvn1; expect 200 "  and in the other workflow"
settle; look "$MAIN"
is all "r.status==='completed'" "all: two votes, one of them for the owner"
is major "r.status==='completed'&&r.tasks.filter(x=>x.status==='cancelled').length===1" "majority: settled by two"
is child "r.status==='completed'" "the sub-workflow ended"; is parent "r.status==='completed'" "  and the one that started it"
is todo "r.status==='completed'&&t.by===${ID[sender]}&&t.from===${ID[own]}" "the task is done"
went turns own del "in turn: the owner's turn opens in the delegation's time, and goes to the delegate"
stays given own "what an admin gave them by name stays with them"
T=$(task_id turns); call x GET "/workflow-tasks/$(task_id turns "x.assignee===${ID[x]}")/history"; truthy "d.some(e=>e.task_id===$T&&e.assignee.id===${ID[del]}&&e.on_behalf_of.id===${ID[own]})" "  and the history says so"

echo "tasks: taken, given on, escalated"
T=$(task_id pool)
call hr1 GET "/workflow-tasks/$T"; truthy "d.can_claim===true" "whose delegation it is may take their role's task"
call hr1 POST "/workflow-tasks/$T/claim"; expect 200 "and takes it"; settle; look "$MAIN"
is pool "t.assignee===${ID[hr1]}&&t.from===null" "it stays theirs: a delegation is for what opens"
call del GET "/workflow-tasks/$T"; refused 404 workflow_tasks.not_found "and isn't the delegate's"
T=$(task_id moved)
call A POST "/workflow-tasks/$T/reassign" "{\"employee_id\":${ID[y]}}"; expect 200 "the admin gives a delegated task to somebody else"; truthy "d.assignee.id===${ID[y]}&&d.on_behalf_of===null" "  who has it for nobody"
look "$MAIN"; is moved "t.assignee===${ID[y]}&&t.from===null&&t.delegation===null&&r.log.some(e=>e.action==='task_reassigned'&&e.data.from_employee===${ID[del]}&&e.data.to_employee===${ID[y]})" "  the log says from whom to whom"
for who in own del; do call $who GET "/workflow-tasks/$T"; refused 404 workflow_tasks.not_found "  $who can't open it"; done
decide y "$T" approved mov1; expect 200 "  and they decide"
decide del "$(task_id voted "x.from===${ID[head]}")" approved voted1; expect 200 "in turn: the delegate votes for the head, and the next one's deadline begins"; settle
pass_time deadline "$MAIN/votes" "$MAIN/voted" "$MAIN/toh"; job; look "$MAIN"
is voted "t.status==='open'&&t.assignee===${ID[x]}&&!r.log.some(e=>e.action==='task_reassigned')&&r.log.some(e=>e.action==='deadline_passed'&&e.data.reason==='already_asked')" "a deadline passes: the head, for whom the delegate voted, doesn't get another's vote"
is votes "r.tasks.length===2&&r.tasks[0].assignee===${ID[del]}&&r.tasks[0].from===${ID[head]}&&r.tasks[1].assignee===${ID[x]}&&!r.log.some(e=>e.action==='task_reassigned')&&r.log.some(e=>e.action==='deadline_passed'&&e.data.reason==='already_asked')" "  nor while the delegate is still asked for them"
is toh "t.assignee===${ID[head]}&&t.from===null&&t.delegation===null&&r.log.filter(e=>e.action==='task_reassigned').length===1" "an escalation goes to the head themselves, whatever they delegated"
call del GET "/workflow-tasks/$(task_id toh)"; refused 404 workflow_tasks.not_found "  not to their delegate"

echo "tasks: a form step"
T=$(task_id fill)
call own POST "/workflow-tasks/$T/answer"; refused 404 workflow_tasks.not_found "the owner can't fill it in"
call del GET "$PICK"; refused 403 submissions.not_your_unit "a form of another unit: no pickers before the delegate begins"
call del POST "/workflow-tasks/$T/answer"; expect 200 "the delegate begins it"; ANSWER=$(get d.submission_id)
call del GET "$PICK"; expect 200 "  its pickers work"
call own GET "$PICK"; refused 403 submissions.not_your_unit "  not for the owner"
call del POST "/submissions/$ANSWER/submit" "{\"answers\":{\"${Q[answer.verdict]}\":\"Yes\"}}"; expect 200 "  and sends it"
settle; look "$MAIN"; is fill "r.status==='completed'&&t.by===${ID[del]}&&t.from===${ID[own]}&&r.log.some(e=>e.action==='task_answered'&&e.actor===null)" "the run goes on"
call watcher GET "/workflow-tasks/$T/history"; truthy "d[0].on_behalf_of.id===${ID[own]}&&d[0].decided_by.id===${ID[del]}" "  the history names both"

echo "tasks: the delegation begins"
same "$(db_ delegation "${DG[soon]}" "{\"starts_at\":\"$(iso -1)\"}")" 1 "the one that hadn't begun has now"
settle; job; look "$MAIN"; stays soon own "what opened before stays"
respond sender main; settle; look "$SUB"; went soon own del "what opens now goes"
fi

# === the end of a delegation ===================================================================

if want end; then
echo "end: workflows"
tform endf; form plain '[{"key":"verdict","question":"Verdict","type":"single_choice","options":["Yes","No"],"is_required":true,"order":0}]'
E="${FORM[endf]}"; CLOCK=",deadline:{amount:8,unit:'hours',clock:'calendar',remind_at_percent:50}"
lanes 3 "asks etime endf any own" "asks ehand endf any own" "asks eall endf all 'own x y'" "asks egone endf any own" "asks eowner endf any temp2" "asks edone endf all 'temp2 x y'" "asks epause endf any own \"\$CLOCK\"" \
  "flow ebegun \"\$(line $E \"['f','form',{form_id:${FORM[plain]},assignee:$(emp own)}]\")\"" \
  "flow esent \"\$(line $E \"['f','form',{form_id:${FORM[plain]},assignee:$(emp own2)}]\")\""
# who fills in both forms is two people, as one has one open attempt at a form
lanes 3 "deleg etime own del etime" "deleg ehand own del ehand" "deleg eall own del eall" "deleg egone own temp egone" "deleg eowner temp2 del eowner" "deleg edone temp2 del edone" "deleg epause own del epause" \
  "deleg ebegun own del ebegun" "deleg esent own2 other esent"
respond sender endf file; EP=$FILE; ES=$SUB; settle; look "$ES"
for one in "etime own del" "ehand own del" "egone own temp" "eowner temp2 del" "epause own del" "ebegun own del" "esent own2 other"; do read -r key a b <<< "$one"; went "$key" "$a" "$b" "$key: it went to the delegate"; done
TTIME=$(task_id etime); THAND=$(task_id ehand); TGONE=$(task_id egone); TOWNER=$(task_id eowner); TPAUSE=$(task_id epause); TBEGUN=$(task_id ebegun); TSENT=$(task_id esent); TALL=$(task_id eall "x.from===${ID[own]}")
decide del "$TALL" approved eall1 "My own words"; expect 200 "in \"all\" the delegate votes"
decide x "$(task_id eall "x.assignee===${ID[x]}")" approved eall2 "Words of x"; expect 200 "  and another"
TDONE=$(task_id edone "x.from===${ID[temp2]}"); TDONEY=$(task_id edone "x.assignee===${ID[y]}")
decide del "$TDONE" approved edone1 "Mine for them"; expect 200 "they vote for another owner too"
decide x "$(task_id edone "x.assignee===${ID[x]}")" approved edone2 "Words of x again"; expect 200 "  and another there"
call del GET "/workflow-tasks/$TDONE"; truthy "d.request&&d.comment==='Mine for them'&&d.on_behalf_of.id===${ID[temp2]}" "  they read that response as well"
call del POST "/workflow-tasks/$TPAUSE/pause"; expect 200 "the delegate pauses a deadline"; truthy "d.paused&&d.can_resume&&!d.can_pause" "  it stands still"
call del POST "/workflow-tasks/$TBEGUN/answer"; expect 200 "the delegate begins a form"; BEGUN=$(get d.submission_id)
call other POST "/workflow-tasks/$TSENT/answer"; expect 200 "another begins theirs"; SENT=$(get d.submission_id)
call other POST "/submissions/$SENT/submit" "{\"answers\":{\"${Q[plain.verdict]}\":\"Yes\"}}"; expect 200 "  and sends it, before the relay hears of it"
call del GET "/workflow-tasks/$TALL"; truthy "d.request&&d.comment==='My own words'" "while it holds, the delegate still reads the response they voted on"
call del GET "/workflow-tasks/$TALL/history"; truthy "d.some(e=>e.comment==='Words of x')" "  and what the other wrote"
look "$ES"; PAUSED_DUE="$(of epause "t.due+' '+t.timer+' '+t.paused")"

echo "end: access is gone at once, before the job runs"
same "$(db_ delegation "${DG[etime]}" "{\"ends_at\":\"$(iso -0.02)\",\"starts_at\":\"$(iso -60)\"}")" 1 "one delegation's time has passed"
finish_ ehand own; expect 200 "the owner ends one"
lanes 3 "finish_ eall; expect 200 'the admin ends one'" "finish_ epause; expect 200 'and one'" "finish_ ebegun own; expect 200 'the owner another'" "finish_ esent own2; expect 200 'and another'"
call A DELETE "/employees/${ID[temp]}"; expect 204 "a delegate is deleted"
call A DELETE "/employees/${ID[temp2]}"; expect 204 "an owner is deleted"
look "$ES"; is edone "(x=>x.status==='done'&&x.by===${ID[del]}&&x.from===null&&x.trace.delegation_gone===true&&x.trace.kind==='employee'&&x.trace.rule===0)(r.tasks[0])" "  the vote their delegate cast keeps its trace, and says that they are gone"
is edone "r.tasks.slice(1).every(x=>!('delegation_gone' in x.trace))" "  nobody else's does"
call del GET "/workflow-tasks/$TDONE"; expect 200 "the delegate still finds that vote"; truthy "d.request===null&&d.comment==='Mine for them'&&d.on_behalf_of===null&&d.why.conditions.length===0" "  with their own words, not the response"; nowhere "$SECRET|temp2" "  nowhere in it"
call del GET "/workflow-tasks/$TDONE/history"; truthy "d.length===3&&d.every(e=>e.task_id===$TDONE||e.comment===null)" "  nor what others wrote"; nowhere "Words of x" "  nowhere in it"
call del GET "/workflow-tasks?status=done&limit=200"; truthy "d.items.some(i=>i.id===$TDONE&&i.on_behalf_of===null)" "  it is still among what they decided"
call A POST "/workflow-tasks/$TDONEY/reassign" "{\"employee_id\":${ID[del]}}"; refused 422 workflow_tasks.already_asked "  and they don't get a second vote"
shut del "$TTIME" "$EP" "its time passed"
shut del "$THAND" "$EP" "ended by its owner"
for one in "$TPAUSE epause" "$TBEGUN ebegun" "$TOWNER eowner"; do read -r id what <<< "$one"; call del GET "/workflow-tasks/$id"; refused 404 workflow_tasks.not_found "$what: the task"; done
call del GET "/files/$EP/link"; refused 404 files.not_found "no task of theirs opens the file any more"
call del GET "/files?attached_type=submission&attached_id=$ES"; refused 403 submissions.view_denied "  nor lists it"
call del POST "/workflow-tasks/$TPAUSE/resume"; refused 404 workflow_tasks.not_found "nor can they resume the deadline they paused"
call del POST "/workflow-tasks/$TBEGUN/answer"; refused 404 workflow_tasks.not_found "nor go on with the form as the task's"
call del GET "/workflow-tasks/$TALL"; expect 200 "what they decided they still find"; truthy "d.request===null&&d.comment==='My own words'&&d.why.conditions.length===0" "  with their own words, not the response"
call del GET "/workflow-tasks/$TALL/history"; truthy "d.every(e=>e.task_id===$TALL||e.comment===null)" "  nor what others wrote"
call del GET "/workflow-tasks?limit=200"; truthy "!d.items.some(i=>[$TTIME,$THAND,$TGONE,$TOWNER,$TPAUSE,$TBEGUN,$TALL].includes(i.id))" "their inbox has none of them"
call own GET "/workflow-tasks/$THAND"; refused 404 workflow_tasks.not_found "until the job comes it is nobody's: not yet the owner's"
decide own "$THAND" approved early1; refused 404 workflow_tasks.not_found "  to decide either"
call A GET "/workflow-tasks/$THAND"; expect 200 "an admin still finds it"
same "$(db_ queued "$(run_id ehand)")" "0 1" "the job's queue has it, and no deadline"

echo "end: the job gives them back"
job; look "$ES"
back() { # back KEY OWNER FROM|null WHAT
  is "$1" "t.status==='open'&&t.assignee===${ID[$2]}&&t.from===null&&t.delegation===null&&r.log.filter(e=>e.action==='task_undelegated'&&e.data.task_id===t.id&&e.actor===null&&(e.data.from_employee??null)===$3&&e.data.to_employee===${ID[$2]}).length===1" "$4"
}
back etime own "${ID[del]}" "its time passed: back with the owner"
back ehand own "${ID[del]}" "ended: back with the owner"
back egone own null "the delegate was deleted: back with the owner"
back ebegun own "${ID[del]}" "a form begun: back with the owner"; is ebegun "t.answer===null" "  without what the delegate began"
back epause own "${ID[del]}" "a paused one: back with the owner"
same "$(of epause "t.due+' '+t.timer+' '+t.paused")" "$PAUSED_DUE" "  still paused, with the same deadline"
is eowner "t.status==='open'&&t.assignee===null&&t.from===null" "the owner was deleted: nobody's"
is eall "r.tasks[0].by===${ID[del]}&&r.tasks[0].from===${ID[own]}&&!r.log.some(e=>e.action==='task_undelegated')" "a vote that was cast stays"
is esent "t.assignee===${ID[other]}&&t.status==='open'" "a form already sent is left for the relay"
reads own "$THAND" "$EP" 0 "the owner reads it again"
same "$(told own workflow.approval "/tasks/$THAND")" 1 "the owner was told, once"
same "$(told own workflow.approval "/tasks/$TPAUSE")" 1 "of the paused one without a date"
shut del "$THAND" "$EP" "after the job, the delegate"
call A GET "/workflow-instances/stuck?limit=200"; truthy "d.items.some(i=>i.id===$(run_id eowner)&&i.reason==='nobody')" "the run whose task is nobody's is listed as stuck"
call A POST "/workflow-tasks/$TOWNER/reassign" "{\"employee_id\":${ID[y]}}"; expect 200 "  and an admin gives it to somebody"
call A GET "/audit/events?entity_type=workflow_instance&entity_id=$(run_id eowner)&limit=50"; truthy "d.items.some(i=>i.action==='workflow.task_reassigned'&&i.data.to_employee===${ID[y]})&&d.names.employee['${ID[y]}']==='y $FAMILY'" "  whom the log names"
decide y "$TDONEY" approved edone3; expect 200 "the last one votes where the owner is gone"
decide own "$THAND" approved hand1; expect 200 "the owner decides"
call own POST "/workflow-tasks/$TPAUSE/resume"; expect 200 "the owner resumes the deadline"; truthy "d.paused===false&&d.can_pause" "  it runs again"
call own POST "/workflow-tasks/$TBEGUN/answer"; expect 200 "the owner begins the form"; OWNS=$(get d.submission_id); [ "$OWNS" != "$BEGUN" ] && pass "  an attempt of their own" || bad "  the delegate's attempt"
call del POST "/submissions/$BEGUN/submit" "{\"answers\":{\"${Q[plain.verdict]}\":\"No\"}}"; expect 200 "what the delegate began they can still send"
settle; look "$ES"
is ebegun "r.status==='waiting'&&t.status==='open'" "  but it answers nothing"
is edone "r.status==='completed'" "the vote cast for somebody who is gone counts"
is esent "r.status==='completed'&&t.by===${ID[other]}&&t.from===${ID[own2]}" "the form sent in time counts, by the delegate for the owner"
is ehand "r.status==='completed'&&t.by===${ID[own]}&&t.from===null" "the owner's decision counts as theirs"
job; look "$ES"; is etime "r.log.filter(e=>e.action==='task_undelegated').length===1" "a second run of the job does nothing more"
respond sender endf; settle; look "$SUB"; is etime "t.assignee===${ID[own]}&&t.from===null" "the next one stays with the owner"
fi

# === pause and resume ==========================================================================

# Is a moment right? Counted from the calendar a minute of the clock at a time,
# with nothing of cx-api, to compare to the microsecond.
cat > "$TMP/moved.py" <<'PYEOF'
import json
import sys
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

calendar, pairs, how = json.loads(sys.argv[1]), json.loads(sys.argv[2]), sys.argv[3]
zone, off = ZoneInfo(calendar["timezone"]), {h["date"] for h in calendar["holidays"]}
read = datetime.fromisoformat


def working(moment):
    here = moment.astimezone(zone)
    return (here.isoweekday() not in calendar["weekend_days"] and here.date().isoformat() not in off
            and calendar["work_start"] <= here.strftime("%H:%M") < calendar["work_end"])


def minutes(moment):
    while True:
        following = moment.replace(second=0, microsecond=0) + timedelta(minutes=1)
        yield moment, following
        moment = following


def after(moment, left):
    if not left or calendar.get("every_hour"):
        return moment + left
    for start, following in minutes(moment):
        if working(start):
            if left <= following - start:
                return start + left
            left -= following - start


def between(start, end):
    if calendar.get("every_hour"):
        return end - start
    passed = timedelta(0)
    for one, following in minutes(start):
        if one >= end:
            return passed
        if working(one):
            passed += min(following, end) - one


if how == "exact":
    low = high = timedelta(minutes=float(sys.argv[4]))
else:  # between the pause and the resume, which came between two moments
    low, high = (between(read(sys.argv[4]), read(at)) for at in sys.argv[5:7])
wrong = [f"{a} became {b}, wanted {after(read(a), low)}" for a, b in pairs if not after(read(a), low) <= read(b) <= after(read(a), high)]
print("; ".join(wrong) or "right")
PYEOF
right() { same "$(PYTHONUTF8=1 "$PY" -I "$TMP/moved.py" "$1" "$2" "${@:4}" 2>&1 | tail -1 | tr -d '\r')" right "$3"; }   # right CALENDAR PAIRS WHAT HOW...
calendar() { call A PUT /business-calendar "$1"; need 200 "A's calendar"; }

if want pause; then
echo "pause: workflows"
calendar "$ROUND_THE_CLOCK"
tform pausef; P="${FORM[pausef]}"
DAYLONG=",deadline:{amount:8,unit:'hours',clock:'calendar',remind_at_percent:50,escalation:{kind:'reassign',to:{kind:'unit_head',of:'requester'}}}"
lanes 3 "asks pbiz pausef all 'own x' \",deadline:{amount:8,unit:'hours',clock:'business',remind_at_percent:50}\"" "asks pcal pausef any own \"\$DAYLONG\"" \
  "asks pnone pausef any own" \
  "flow prole \"\$(line $P \"['ask','approval',{approvers:[{kind:'role',role_id:$HR,unit_id:$SHOP}]$DAYLONG}]\")\""
respond sender pausef; PS=$SUB; settle; look "$PS"
TB=$(task_id pbiz "x.assignee===${ID[own]}"); TX=$(task_id pbiz "x.assignee===${ID[x]}"); TC=$(task_id pcal); TN=$(task_id pnone); TR=$(task_id prole)
RB=$(run_id pbiz); RC=$(run_id pcal)

echo "pause: refused"
call own POST "/workflow-tasks/$TN/pause"; refused 409 workflow_tasks.no_deadline "a task without a deadline"
call own POST "/workflow-tasks/$TN/resume"; expect 200 "  resuming it changes nothing"
call own GET "/workflow-tasks/$TN"; truthy "d.can_pause===false&&d.can_resume===false" "  and neither is offered"
call hr1 GET "/workflow-tasks/$TR"; truthy "d.can_claim===true&&d.can_pause===false" "a role's task that nobody has taken: to take, not to pause"
call hr1 POST "/workflow-tasks/$TR/pause"; refused 404 workflow_tasks.not_found "  pausing it"
call hr1 POST "/workflow-tasks/$TR/claim"; expect 200 "  once taken"
call hr2 POST "/workflow-tasks/$TR/pause"; refused 404 workflow_tasks.not_found "  not by another of the role"
call hr1 POST "/workflow-tasks/$TR/pause"; expect 200 "  but by who took it"
call hr2 POST "/workflow-tasks/$TR/resume"; refused 404 workflow_tasks.not_found "  nor is it resumed by the other"
for who in x other sender watcher pubonly auditor; do
  call $who POST "/workflow-tasks/$TC/pause"; refused 404 workflow_tasks.not_found "$who pauses somebody's task"
  call $who POST "/workflow-tasks/$TC/resume"; refused 404 workflow_tasks.not_found "  or resumes it"
done
call own POST "/workflow-tasks/$NOBODY/pause"; refused 404 workflow_tasks.not_found "one that doesn't exist"
call own POST "/workflow-tasks/0/pause"; expect 422 "no id"
respond publisher pausef; look "$SUB"; settle; look "$SUB"
call publisher POST "/workflow-tasks/$(task_id pcal)/pause"; refused 403 workflow_tasks.own_request "who looks after the workflows, on the approval of what they sent"
look "$PS"

echo "pause: the step's clock, for everybody asked"
call own POST "/workflow-tasks/$TB/pause"; expect 200 "one of two pauses"; truthy "d.paused&&d.can_resume&&!d.can_pause&&d.due_at" "  paused"
call x GET "/workflow-tasks/$TX"; truthy "d.paused&&d.can_resume" "the other's is paused too"
call x GET "/workflow-tasks?limit=200"; truthy "d.items.find(i=>i.id===$TX).paused===true" "  also in the list"
call watcher GET "/workflow-tasks/$TB/history"; truthy "d.every(e=>e.paused===true)&&!/paused_at/.test(JSON.stringify(d))" "  and the history, which doesn't say since when"
look "$PS"; AT="$(of pbiz "r.tasks.map(x=>x.paused).join()")"
call x POST "/workflow-tasks/$TX/pause"; expect 200 "pausing again"; look "$PS"
same "$(of pbiz "r.tasks.map(x=>x.paused).join()")" "$AT" "  changes nothing"
is pbiz "r.log.filter(e=>e.action==='deadline_paused').length===1&&r.log.find(e=>e.action==='deadline_paused').actor===${ID[own]}&&r.log.find(e=>e.action==='deadline_paused').data.node==='ask'" "  and the log has it once, by whom"

echo "pause: 4 business hours"
# today is a day off in these, so that nothing passes between the pause being set back and the resume
# back_to DAYS HH:MM -> that time of the clock in Cairo, so many days ago. day_ DAYS -> that weekday
back_to() { "$PY" -I -c '
import sys
from datetime import datetime, timedelta, time
from zoneinfo import ZoneInfo
zone = ZoneInfo("Africa/Cairo")
day = datetime.now(zone).date() - timedelta(days=int(sys.argv[1]))
print(day.isoweekday() if sys.argv[2] == "day" else datetime.combine(day, time.fromisoformat(sys.argv[2]), zone).isoformat())' "$1" "$2" | tr -d '\r'; }
times_() { of pbiz "JSON.stringify(r.tasks.map(x=>[x.due,x.timer]))"; }
# four_hours CALENDAR PAUSED_AT MINUTES WHAT: pbiz is paused then, and resumed now
four_hours() {
  calendar "$1"
  look "$PS"; [ "$(of pbiz "!!r.tasks[0].paused")" = true ] || { call own POST "/workflow-tasks/$TB/pause"; need 200 "paused again"; }
  same "$(db_ task "$RB" "{\"paused_at\":\"$2\"}")" 2 "the pause is set back to $2"
  look "$PS"; local before; before="$(times_)"
  call own POST "/workflow-tasks/$TB/resume"; expect 200 "resumed"; truthy "d.paused===false&&d.can_pause===true" "  it runs"
  look "$PS"; is pbiz "r.tasks.every(x=>x.paused===null&&x.due===r.tasks[0].due&&x.timer===r.tasks[0].timer)" "  for both, with one deadline"
  right "$1" "$(node -e 'const [a,b]=process.argv.slice(1).map(x=>JSON.parse(x)[0]);console.log(JSON.stringify([[a[0],b[0]],[a[1],b[1]]]))' "$before" "$(times_)")" "$4" exact "$3"
  BEFORE="$before"
}
TODAY=$(back_to 0 day)
cal_() { echo "{\"timezone\":\"Africa/Cairo\",\"weekend_days\":[$1],\"work_start\":\"$2\",\"work_end\":\"$3\",\"holidays\":[${4:-}]}"; }
four_hours "$(cal_ "$TODAY" 09:00 17:00)" "$(back_to 1 13:00)" 240 "4 business hours, yesterday 13:00 to closing: the deadline and the reminder move by exactly 4"
WEEKEND="$TODAY,$(back_to 2 day),$(back_to 3 day)"
four_hours "$(cal_ "$WEEKEND" 09:00 11:00)" "$(back_to 4 08:00)" 240 "across a weekend: 2 hours before it and 2 after, moved by exactly 4"
four_hours "$(cal_ "$TODAY" 09:00 17:00 "{\"date\":\"$(back_to 1 00:00 | cut -c1-10)\",\"name\":\"\"}")" "$(back_to 2 13:00)" 240 "across a holiday: moved by exactly 4"
echo "pause: no working time passes"
NEXT="$(back_to -1 17:00)"
call own POST "/workflow-tasks/$TB/pause"; expect 200 "paused on a day off"
same "$(db_ task "$RB" "{\"due_at\":\"$NEXT\",\"timer_at\":\"$NEXT\"}")" 2 "due tomorrow, exactly at closing"
four_hours "$(cal_ "$TODAY" 09:00 17:00)" "$(iso -5)" 0 "nothing moves"
same "$(of pbiz "Date.parse(t.due)===Date.parse('$NEXT')")" true "  it is still due at closing, not at the next opening"
echo "pause: in working hours, to the second"
calendar "$ROUND_THE_CLOCK"
same "$(db_ task "$RB" "{\"due_at\":\"$(iso 300)\",\"timer_at\":\"$(iso 100)\"}")" 2 "due in 5 hours"
call x POST "/workflow-tasks/$TX/pause"; expect 200 "paused"
SINCE="$(iso -200)"; db_ task "$RB" "{\"paused_at\":\"$SINCE\"}" > /dev/null; look "$PS"; BEFORE="$(times_)"
FROM="$(iso 0)"; call x POST "/workflow-tasks/$TX/resume"; UNTIL="$(iso 0.02)"; expect 200 "resumed after 200 minutes"
look "$PS"; right "$ROUND_THE_CLOCK" "$(node -e 'const [a,b]=process.argv.slice(1).map(x=>JSON.parse(x)[0]);console.log(JSON.stringify([[a[0],b[0]],[a[1],b[1]]]))' "$BEFORE" "$(times_)")" "  moved by the working time that passed" between "$SINCE" "$FROM" "$UNTIL"
is pbiz "r.log.filter(e=>e.action==='deadline_resumed').length===5&&Date.parse(r.log.filter(e=>e.action==='deadline_resumed').at(-1).data.due_at)===Date.parse(t.due)&&r.log.filter(e=>e.action==='deadline_resumed').at(-1).actor===${ID[x]}" "the log says by whom, and the new deadline"
call x POST "/workflow-tasks/$TX/resume"; expect 200 "resuming what runs"; BEFORE="$(times_)"; look "$PS"; same "$(times_)" "$BEFORE" "  changes nothing"

echo "pause: the calendar clock, and no reminder or escalation meanwhile"
call publisher GET "/workflow-tasks/$TC"; truthy "d.can_pause===true&&d.request===null" "workflows:read and workflows:publish may pause somebody's"
call publisher POST "/workflow-tasks/$TC/pause"; expect 200 "  and do"; nowhere "$SECRET" "  without being told an answer"
SINCE="$(iso -120)"
same "$(db_ task "$RC" "{\"opened_at\":\"$(iso -600)\",\"due_at\":\"$(iso -1)\",\"timer_at\":\"$(iso -30)\",\"paused_at\":\"$SINCE\"}")" 1 "paused 2 hours ago; its reminder and its deadline would have come since"
same "$(db_ queued "$RC")" "0 0" "the job's queue doesn't have it"
look "$PS"; BEFORE="$(of pcal "JSON.stringify([t.due,t.timer])")"; TOLD="$(told own workflow.reminder) $(told head workflow.escalated_to_you)"; job; look "$PS"
is pcal "t.reminded===null&&t.overdue===null&&t.assignee===${ID[own]}&&t.paused&&!r.log.some(e=>/reminded|passed|reassigned/.test(e.action))" "the job comes: no reminder, no escalation"
same "$(told own workflow.reminder) $(told head workflow.escalated_to_you)" "$TOLD" "  and nobody is told anything"
FROM="$(iso 0)"; call own POST "/workflow-tasks/$TC/resume"; UNTIL="$(iso 0.02)"; expect 200 "whose task it is resumes what another paused"
look "$PS"; right '{"timezone":"Africa/Cairo","weekend_days":[],"work_start":"00:00","work_end":"23:59","holidays":[],"every_hour":true}' "$(node -e 'const [a,b]=process.argv.slice(1).map(x=>JSON.parse(x));console.log(JSON.stringify(a.map((x,i)=>[x,b[i]])))' "$BEFORE" "$(of pcal "JSON.stringify([t.due,t.timer])")")" "  moved by the time that passed" between "$SINCE" "$FROM" "$UNTIL"
job; look "$PS"; is pcal "t.reminded===null&&t.overdue===null" "  nothing is due now"
pass_time reminder "$PS/pcal"; job; look "$PS"; is pcal "t.reminded&&t.overdue===null&&t.assignee===${ID[own]}" "then the reminder comes"
pass_time deadline "$PS/pcal"
call own POST "/workflow-tasks/$TC/pause"; refused 409 workflow_tasks.deadline_passed "too late to pause, also before the job has seen it"
job; look "$PS"; is pcal "t.overdue&&t.assignee===${ID[head]}&&r.log.filter(e=>e.action==='deadline_passed').length===1&&r.log.filter(e=>e.action==='task_reassigned').length===1" "and the deadline escalates, once"
call head POST "/workflow-tasks/$TC/pause"; refused 409 workflow_tasks.deadline_passed "the head can't pause what has passed"
call head GET "/workflow-tasks/$TC"; truthy "d.can_pause===false&&d.can_resume===false" "  nor is it offered"
decide head "$TC" approved pcal1; expect 200 "they decide"
call head POST "/workflow-tasks/$TC/pause"; refused 409 workflow_tasks.closed "what is done can't be paused"
call head POST "/workflow-tasks/$TC/resume"; refused 409 workflow_tasks.closed "  nor resumed"

echo "pause: everything else goes on"
db_ task "$RB" "{\"due_at\":\"$(iso 300)\",\"timer_at\":\"$(iso 100)\"}" > /dev/null
call own POST "/workflow-tasks/$TB/pause"; expect 200 "paused once more"
call A POST "/workflow-tasks/$TX/reassign" "{\"employee_id\":${ID[y]}}"; expect 200 "a paused task is given to somebody else"; truthy "d.paused===true" "  and stays paused"
call x POST "/workflow-tasks/$TX/resume"; refused 404 workflow_tasks.not_found "  who had it can't resume it"
decide own "$TB" approved pbiz1; expect 200 "a paused task is decided"; truthy "d.paused===false" "  and isn't paused then"
call y POST "/workflow-tasks/$TX/resume"; expect 200 "who has the other one now resumes it"
look "$PS"; is pbiz "r.tasks[0].paused===null||r.tasks[0].status==='done'" "the done one is left as it is"
decide y "$TX" approved pbiz2; expect 200 "and decides"; settle; look "$PS"; is pbiz "r.status==='completed'" "the run ends"
call A POST "/workflow-instances/$(run_id prole)/cancel"; expect 200 "a run is cancelled while its deadline is paused"
call hr1 POST "/workflow-tasks/$TR/resume"; CODES="$CODE"; [[ "$CODES" =~ ^40[49]$ ]] && pass "$CODES nothing is left to resume" || bad "$CODES nothing is left to resume :: $BODY"
fi

# === races =====================================================================================

if want races; then
cat > "$TMP/engine.py" <<'PYEOF'
import os
import sys
import time

sys.path.insert(0, os.getcwd())
import models  # noqa: E402,F401
from modules.workflows import engine  # noqa: E402

instance, organisation, hold = int(sys.argv[1]), int(sys.argv[2]), float(sys.argv[3])
if hold:
    real = engine.EXECUTORS["approval"]

    def held(step):
        result = real(step)
        step.db.flush()  # written, not committed
        print("HOLDING", flush=True)
        time.sleep(hold)
        return result

    engine.EXECUTORS["approval"] = held
print("RAN", engine.run([(instance, organisation)]), flush=True)
PYEOF
cat > "$TMP/end_held.py" <<'PYEOF'
# ends a delegation, and saves it only once somebody waits for its row
import os
import sys
import time

sys.path.insert(0, os.getcwd())
from sqlalchemy import text  # noqa: E402

from db import system_session  # noqa: E402

with system_session() as db:
    db.execute(text("select id from task_delegations where id = :d for update"), {"d": int(sys.argv[1])})  # as the service does
    n = db.execute(text("update task_delegations set ended_at = now() where id = :d and organisation_id = :o"),
                   {"d": int(sys.argv[1]), "o": int(sys.argv[2])}).rowcount
    db.scalar(text("select pg_current_xact_id()"))
    print("HELD", n, flush=True)
    for _ in range(400):
        if db.scalar(text("select count(*) from pg_locks where not granted and locktype = 'transactionid' "
                          "and transactionid = pg_current_xact_id()::xid")):
            print("WAITED", flush=True)
            break
        time.sleep(0.1)
    db.commit()
print("ENDED", flush=True)
PYEOF
# started FORM_KEY KEY: a response whose run is made and not yet run
started() {
  respond sender "$1"; local i
  for i in 1 2 3 4 5; do
    tick 1 events.relay; look "$SUB"
    [ "$(echo "$LOOK" | js d.length)" -gt 0 ] && return 0; sleep 2
  done
  stop "no run for response $SUB"
}
into() { "${@:2}"; echo "$CODE $(get "d.error||d.status||''" 2>/dev/null)" > "$TMP/$1"; }   # into FILE COMMAND...

echo "races: two overlapping delegations at once"
DAY=$(iso 1440)
for i in 1 2 3; do
  together "into two.1 call hr2 POST /delegations '$(wants "${ID[del]}" "$DAY")'" "into two.2 call A POST /delegations '$(wants "${ID[x]}" "$DAY" "${ID[hr2]}")'"
  same "$(sort "$TMP/two.1" "$TMP/two.2" | tr '\n' ' ')" "201 active 409 delegations.overlaps " "one is made, the other refused ($i)"
  call hr2 GET "/delegations?limit=200"; ONE=$(get "d.items.filter(i=>i.employee.id===${ID[hr2]}&&i.workflows===null).map(i=>i.id).join()")
  [[ "$ONE" =~ ^[0-9]+$ ]] && pass "  and there is one" || bad "  and there is one :: $ONE"
  together "into two.1 call hr2 POST /delegations/$ONE/end" "into two.2 call A POST /delegations/$ONE/end"
  same "$(cat "$TMP/two.1" "$TMP/two.2" | tr '\n' ' ')" "200 ended 200 ended " "ended twice at once"
  same "$(db_ delegated "$ONE" | js "d.log.filter(e=>e.action==='delegation.ended').length")" 1 "  which the log has once"
done

echo "races: a delegation ends while a task opens"
tform openf; asks ropen openf any own; gather; lanes 1 "deleg ropen own del ropen"
started openf; RS=$SUB; RR=$(run_id ropen)
: > "$TMP/race.log"
(api_py "$TMP/engine.py" "$RR" "$A_ORG" 3 > "$TMP/race.log" 2>&1) & ENGINE_PID=$!
seen "$TMP/race.log" '^HOLDING' 60 || stop "the engine didn't get to the step :: $(tail -3 "$TMP/race.log" | head -c 300)"
finish_ ropen own; expect 200 "ended while the task was being written"
wait "$ENGINE_PID"; look "$RS"; T=$(task_id ropen)
is ropen "t.status==='open'&&t.assignee===${ID[del]}&&t.from===${ID[own]}" "the task had gone to the delegate"
call del GET "/workflow-tasks/$T"; refused 404 workflow_tasks.not_found "  who can't open it"
job; look "$RS"; is ropen "t.assignee===${ID[own]}&&t.from===null" "  and it comes back"
lanes 1 "deleg ropen own del ropen"; started openf; RS=$SUB; RR=$(run_id ropen)
: > "$TMP/held.log"; (api_py "$TMP/end_held.py" "${DG[ropen]}" "$A_ORG" > "$TMP/held.log" 2>&1) & HOLDER=$!
seen "$TMP/held.log" '^HELD 1' 60 || stop "the end wasn't held :: $(tail -2 "$TMP/held.log" | head -c 300)"
api_py "$TMP/engine.py" "$RR" "$A_ORG" 0 > "$TMP/race.log" 2>&1; wait "$HOLDER"
settle; look "$RS"; T=$(task_id ropen)
is ropen "t.status==='open'&&r.status==='waiting'" "the other way round: the end is being saved as the task opens"
grep -q '^WAITED' "$TMP/held.log" && pass "  the task waited for it" || echo "  note  the task didn't wait for the end"
call del GET "/workflow-tasks/$T"; refused 404 workflow_tasks.not_found "  the delegate can't open it"
job; look "$RS"; is ropen "t.assignee===${ID[own]}&&t.from===null" "  and it is the owner's"

echo "races: a decision against the end and the return"
tform racef; lanes 2 "asks rdec racef any own" "asks rrem racef any own \",deadline:{amount:8,unit:'hours',clock:'calendar',remind_at_percent:50}\""
lanes 1 "deleg rdec own del rdec"
respond sender racef; R1=$SUB; respond sender racef; R2=$SUB; settle
look "$R1"; T1=$(task_id rdec); went rdec own del "the delegate has it"
look "$R2"; T2=$(task_id rdec)
grab "$R1"
( into dec.1 decide del "$T1" approved racedec1 ) & ONE=$!
seen "$TMP/row.log" '^ONE' 30 || echo "  note  the decision didn't wait for the response"
finish_ rdec own; expect 200 "the owner ends it while the delegate's decision waits for its turn"
wait "$ONE" "$ROW"; same "$(cat "$TMP/dec.1")" "404 workflow_tasks.not_found" "the decision comes too late"
look "$R1"; is rdec "t.status==='open'&&t.by===null" "  and wasn't saved"
ready 1 workflows.deadlines
meet "$R1" "into dec.1 decide own $T1 approved racedec2" "knock 1 workflows.deadlines"
same "$(cat "$TMP/dec.1")" "404 workflow_tasks.not_found" "the owner decides just before it comes back: not theirs yet"
job; look "$R1"; is rdec "t.assignee===${ID[own]}&&t.status==='open'&&r.log.filter(e=>e.action==='task_undelegated').length===1" "  it came back, once"
look "$R2"; is rdec "t.assignee===${ID[own]}&&t.from===null" "  and the other response's too"
# one that is still out, for the return to come first
lanes 1 "deleg rdec own del rdec"; respond sender racef; R3=$SUB; settle; look "$R3"; T3=$(task_id rdec); went rdec own del "another goes out"
finish_ rdec; need 200 "ended"; ready 1 workflows.deadlines
meet "$R3" "knock 1 workflows.deadlines" "into dec.1 decide own $T3 approved racedec3"
same "$(cat "$TMP/dec.1")" "200 done" "the return comes just before the owner's decision, which then counts"
settle; look "$R3"; is rdec "r.status==='completed'&&t.by===${ID[own]}&&t.from===null&&r.log.filter(e=>e.action==='task_undelegated').length===1" "  once back, once decided"

echo "races: a pause against the deadline job"
look "$R1"; T1=$(task_id rrem); look "$R2"; T2=$(task_id rrem)
pass_time reminder "$R1/rrem"; ready 1 workflows.deadlines
meet "$R1" "into pau.1 call own POST /workflow-tasks/$T1/pause" "knock 1 workflows.deadlines"
look "$R1"; same "$(cat "$TMP/pau.1")" "200 open" "the pause comes first"; is rrem "t.paused&&t.reminded===null&&!r.log.some(e=>e.action==='deadline_reminded')" "  and the job sends nothing"
pass_time reminder "$R2/rrem"; ready 1 workflows.deadlines
meet "$R2" "knock 1 workflows.deadlines" "into pau.1 call own POST /workflow-tasks/$T2/pause"
look "$R2"; same "$(cat "$TMP/pau.1")" "200 open" "the job comes first"; is rrem "t.paused&&t.reminded&&t.timer===t.due&&r.log.filter(e=>e.action==='deadline_reminded').length===1" "  reminded once, then paused"
call own POST "/workflow-tasks/$T2/resume"; expect 200 "resumed"; pass_time deadline "$R2/rrem"; ready 1 workflows.deadlines
meet "$R2" "knock 1 workflows.deadlines" "into pau.1 call own POST /workflow-tasks/$T2/pause"
look "$R2"; same "$(cat "$TMP/pau.1")" "409 workflow_tasks.deadline_passed" "the deadline passes first"; is rrem "t.overdue&&t.paused===null&&r.log.filter(e=>e.action==='deadline_passed').length===1" "  and is handled once"
together "into pau.1 call own POST /workflow-tasks/$T1/resume" "into pau.2 call A POST /workflow-tasks/$T1/resume"
look "$R1"; same "$(cat "$TMP/pau.1" "$TMP/pau.2" | tr '\n' ' ')" "200 open 200 open " "resumed twice at once"; is rrem "t.paused===null&&r.log.filter(e=>e.action==='deadline_resumed').length===1" "  moved once"
fi

# === leaks =====================================================================================

if want leaks; then
echo "leaks: what there is to find"
DAYLONG=",deadline:{amount:8,unit:'hours',clock:'calendar',remind_at_percent:50}"
tform leakf; tform aboutf ',"settings":{"subject":{"employee":"optional","unit":"off"}}'; tform anonf ',"settings":{"anonymous":true}'; tform laterf
lanes 3 "asks lk leakf any own \"\$DAYLONG\"" "asks lab aboutf any own \"\$DAYLONG\"" "asks lan anonf any own \"\$DAYLONG\"" \
  "flow llat \"\$(line ${FORM[laterf]} \"['ask','approval',{mode:'all',approvers:[{kind:'manager'},$(emp x)]$DAYLONG}]\")\""
lanes 3 "deleg lk own del lk" "deleg lab own del lab" "deleg lan own del lan" "deleg llat lead del llat"
respond sender leakf file; LS=$SUB; LF=$FILE; settle; look "$LS"; went lk own del "one of A's tasks is with a delegate"
shut own "$(task_id lk)" "$LF" "its owner, for as long"
LT=$(task_id lk); LR=$(run_id lk); LD=${DG[lk]}; LW=${WF[lk]}; DAY=$(iso 1440)

echo "leaks: B with A's ids"
call B POST /delegations "$(wants "${ID[bemp]}" "$DAY")"; expect 201 "B's admin delegates in B"; BD=$(get d.id)
for path in "/delegations?scope=all&limit=200" "/delegations?scope=all&limit=200&organisation_id=$A_ORG" "/delegations?scope=all&employee_id=${ID[own]}" "/delegations?employee_id=${ID[own]}" "/delegations?scope=mine&delegate_id=${ID[del]}"; do
  call B GET "$path"; truthy "d.total===1&&d.items[0].id===$BD" "GET $path: only B's own"; nowhere "own $FAMILY|del $FAMILY" "  no name of A's"
done
call B GET "/delegations?scope=all&ended=true&limit=200"; truthy "d.total===0" "  nor the ended ones"
call B GET /delegations/workflows; expect 200 "B's workflows"; truthy "!d.some(w=>$(node -e 'console.log(JSON.stringify(process.argv.slice(1).map(Number)))' "${WF[@]}").includes(w.id))" "  none of A's"
call B GET "/delegations/workflows?employee_id=$NOBODY"; refused 422 delegations.employee_invalid "somebody who doesn't exist"; MISSING="$CODE $BODY"
call B GET "/delegations/workflows?employee_id=${ID[own]}"; same "$CODE $BODY" "$MISSING" "  the same answer for A's employee"
alike() { # alike JAR WHAT BODY_WITH_NOBODY BODY_WITH_A'S
  call "$1" POST /delegations "$3"; local missing="$CODE $BODY"; [ "$CODE" = 422 ] || bad "$CODE (wanted 422) $2 :: $BODY"
  call "$1" POST /delegations "$4"; same "$CODE $BODY" "$missing" "$2: the same answer as for one that doesn't exist"
}
alike B "A's employee as the owner" "$(wants "$B_ADMIN" "$DAY" $NOBODY)" "$(wants "$B_ADMIN" "$DAY" "${ID[own]}")"
alike B "A's employee as the delegate" "$(wants $NOBODY "$DAY" "${ID[bemp]}")" "$(wants "${ID[del]}" "$DAY" "${ID[bemp]}")"
alike B "both of A" "$(wants $NOBODY "$DAY" $NOBODY)" "$(wants "${ID[del]}" "$DAY" "${ID[own]}")"
alike B "A's workflow" "$(wants "$B_ADMIN" "$DAY" "${ID[bemp]}" $NOBODY)" "$(wants "$B_ADMIN" "$DAY" "${ID[bemp]}" "$LW")"
alike bemp "A's employee, for B's employee" "$(wants $NOBODY "$DAY")" "$(wants "${ID[del]}" "$DAY")"
call B POST /delegations "{\"organisation_id\":$A_ORG,\"employee_id\":${ID[own]},\"delegate_id\":${ID[del]},\"ends_at\":\"$DAY\"}"; expect 422 "with A's organisation in the body"
call B POST "/delegations?organisation_id=$A_ORG" "$(wants "${ID[del]}" "$DAY" "${ID[own]}")"; refused 422 delegations.employee_invalid "  or in the query"
DECIDE="{\"outcome\":\"approved\",\"decision_key\":\"leak-$S-000\"}"; GIVE="{\"employee_id\":$B_ADMIN}"
ENDPOINTS=("GET /workflow-tasks/@" "GET /workflow-tasks/@/history" "GET /workflow-tasks/@/form" "POST /workflow-tasks/@/claim" "POST /workflow-tasks/@/answer" "POST /workflow-tasks/@/pause" "POST /workflow-tasks/@/resume" "POST /workflow-tasks/@/decide $DECIDE" "POST /workflow-tasks/@/reassign $GIVE")
for one in "$LD POST /delegations/@/end" "${ENDPOINTS[@]/#/$LT }" "$LF GET /files/@" "$LF GET /files/@/link" "$LR GET /workflow-instances/@" "$LR GET /audit/records/workflow_instance/@" "$LD GET /audit/records/task_delegation/@"; do
  read -r id method path body <<< "$one"
  call B "$method" "${path/@/$NOBODY}" "$body"; MISSING="$CODE $BODY"; [ "$CODE" = 404 ] || bad "$CODE (wanted 404) $method $path of nobody's"
  call B "$method" "${path/@/$id}" "$body"; same "$CODE $BODY" "$MISSING" "$method $path: as if it didn't exist"
done
call B GET "/audit/events?entity_type=task_delegation&entity_id=$LD"; truthy "d.items.length===0" "A's delegation isn't in B's audit log"
call B GET "/audit/events?actor_id=${ID[own]}&limit=200"; truthy "d.items.length===0" "  nor what A's people did"
call B GET "/audit/events?limit=200"; nowhere "own $FAMILY|del $FAMILY|\"delegation_id\":$LD|\"delegate_id\":${ID[del]}[,}]" "  nor anything of it at all"
call A POST "/delegations/$BD/end"; refused 404 delegations.not_found "and A can't end B's"
call A GET "/delegations?scope=all&limit=200"; truthy "!d.items.some(i=>i.id===$BD)" "  nor see it"

echo "leaks: nobody signed in"
for one in "$LD GET /delegations" "$LD GET /delegations?scope=all" "$LD GET /delegations/workflows" "$LD POST /delegations $(wants "${ID[del]}" "$DAY")" "$LD POST /delegations/@/end" "${ENDPOINTS[@]/#/$LT }"; do
  read -r id method path body <<< "$one"; call - "$method" "${path/@/$id}" "$body"; expect 401 "$method $path"
done

echo "leaks: one permission only"
for who in watcher pubonly auditor other; do
  call $who GET "/delegations?scope=all"; refused 403 delegations.admin_only "$who: everyone's delegations"
  call $who GET "/delegations?limit=200"; truthy "!d.items.some(i=>[$LD,${DG[lab]},${DG[lan]},${DG[llat]}].includes(i.id))" "  nor among their own"
  call $who GET "/delegations/workflows?employee_id=${ID[own]}"; refused 403 delegations.admin_only "  what somebody else could choose"
  call $who POST /delegations "$(wants "${ID[del]}" "$DAY" "${ID[own]}")"; refused 403 delegations.admin_only "  delegate somebody else's tasks"
  call $who POST "/delegations/$LD/end"; refused 404 delegations.not_found "  end somebody else's"
  for what in pause resume; do call $who POST "/workflow-tasks/$LT/$what"; refused 404 workflow_tasks.not_found "  $what"; done
  decide $who "$LT" approved "perm-$who"; refused 404 workflow_tasks.not_found "  decide"
  call $who GET "/files/$LF"; refused 404 files.not_found "  the file"
done
call watcher GET "/workflow-tasks/$LT"; expect 200 "workflows:read reads the task"; truthy "d.request===null&&d.comment===null&&!d.can_pause&&!d.can_resume&&!d.can_decide" "  with nothing to do"; nowhere "$SECRET" "  and no answer"
for who in pubonly auditor other; do call $who GET "/workflow-tasks/$LT"; refused 404 workflow_tasks.not_found "$who doesn't"; call $who GET "/workflow-tasks/$LT/history"; refused 404 workflow_tasks.not_found "  nor the history"; done
call pubonly GET "/delegations/workflows"; truthy "d.length===0" "workflows:publish alone isn't told the names of the workflows"
for who in watcher pubonly other; do call $who GET "/audit/events?entity_type=task_delegation"; expect 403 "$who and the audit log"; done
call auditor GET "/audit/events?entity_type=task_delegation&entity_id=$LD"; expect 200 "audit:read reads that it was set up"; truthy "d.items.length===1&&d.items[0].action==='delegation.created'" "  once"
truthy "d.names.employee['${ID[own]}']==='own $FAMILY'&&d.names.employee['${ID[del]}']==='del $FAMILY'" "  with the names of both"
call auditor GET "/audit/events?entity_type=workflow_instance&entity_id=$LR"; truthy "d.items.some(i=>i.action==='workflow.task_delegated'&&i.data.from_employee===${ID[own]}&&i.data.to_employee===${ID[del]})&&d.names.employee['${ID[own]}']==='own $FAMILY'&&d.names.employee['${ID[del]}']==='del $FAMILY'" "  and that a task went from the one to the other, by name"
look "$LS"; is lk "t.status==='open'&&t.assignee===${ID[del]}&&t.from===${ID[own]}&&t.paused===null&&r.log.filter(e=>!/instance_started|step|task_delegated/.test(e.action)).length===0" "and after all that nothing has changed"

echo "leaks: who the response is about"
respond sender aboutf file "${ID[del]}"; S1=$SUB; F1=$FILE
respond sender aboutf file "${ID[publisher]}"; S2=$SUB; F2=$FILE
respond sender aboutf file "${ID[auditor]}"; S3=$SUB; settle
look "$S1"; stays lab own "about the delegate: it stays with its owner"; T=$(task_id lab); R=$(run_id lab)
shut del "$T" "$F1" "the delegate it is about"
call own GET "/workflow-tasks/$T"; truthy "d.on_behalf_of===null&&d.why.reassigned.length===0" "the owner isn't told why"
call A GET "/audit/records/workflow_instance/$R?limit=50"; truthy "!d.items.some(i=>/delegat/.test(i.action))" "nor does the audit log say so"
look "$S2"; went lab own del "about somebody else: it goes"; T=$(task_id lab); R=$(run_id lab)
for one in "GET " "GET /history" "POST /pause" "POST /resume" "POST /reassign"; do read -r method path <<< "$one"
  body=""; [ "$path" != /reassign ] || body="{\"employee_id\":${ID[y]}}"
  call publisher "$method" "/workflow-tasks/$T$path" "$body"; refused 404 workflow_tasks.not_found "workflows:read and workflows:publish, about themselves: $method $path"
done
call publisher GET "/workflow-tasks?scope=all&limit=200"; truthy "!d.items.some(i=>i.id===$T||i.submission_id===$S2)" "  nor in the list of everyone's"
call publisher GET "/audit/records/workflow_instance/$R"; expect 404 "  nor the run's history"
look "$S3"; went lab own del "about who reads the audit log: it goes"; R=$(run_id lab)
call del POST "/workflow-tasks/$(task_id lab)/pause"; expect 200 "  and the delegate pauses it"
for path in "/audit/events?limit=200" "/audit/events?entity_type=workflow_instance&entity_id=$R" "/audit/events?action_prefix=workflow.&limit=200" "/audit/events?actor_id=${ID[del]}&limit=200" "/audit/events?actions=workflow.task_delegated&limit=200" "/audit/events?actions=workflow.deadline_paused&limit=200"; do
  call auditor GET "$path"; expect 200 "their $path"; truthy "!d.items.some(i=>i.entity_id===$R&&i.entity_type==='workflow_instance'||i.entity_type==='submission'&&i.entity_id===$S3||i.data&&i.data.submission_id===$S3)" "  has nothing of it"
done
call A GET "/audit/events?entity_type=workflow_instance&entity_id=$R"; truthy "d.items.some(i=>i.action==='workflow.task_delegated')&&d.items.some(i=>i.action==='workflow.deadline_paused'&&i.actor_id===${ID[del]})" "  which an admin finds"

echo "leaks: an anonymous form"
respond sender anonf file; S4=$SUB; F4=$FILE; settle; look "$S4"; stays lan own "nothing about an anonymous response is delegated"
T=$(task_id lan); shut del "$T" "$F4" "the delegate"
call own POST "/workflow-tasks/$T/pause"; expect 200 "its owner pauses it"; call own POST "/workflow-tasks/$T/resume"; expect 200 "  and resumes it"
call own GET "/workflow-tasks/$T"; truthy "d.requester===null&&d.on_behalf_of===null" "nobody is named"; nowhere "sender $FAMILY" "  also not who sent it"
call A GET "/workflow-tasks/$T"; truthy "d.assignee.id===${ID[own]}&&d.requester===null&&!/T00:00:00/.test(d.opened_at)" "the workflow never knew its sender, so the admin is told whose task it is, and since when"
decide own "$T" approved lan1; expect 200 "  who decides"
call watcher GET "/workflow-tasks/$T/history"; truthy "d[0].decided_by.id===${ID[own]}&&!/T00:00:00/.test(d[0].decided_at)" "  the history says who and when"
R=$(run_id lan); call A GET "/audit/events?entity_type=workflow_instance&entity_id=$R&actor_id=${ID[own]}"; truthy "d.items.filter(i=>/task_decided|deadline_paused|deadline_resumed/.test(i.action)).length===3&&d.names.employee['${ID[own]}']==='own $FAMILY'" "  and so does the log, also asked by them"

echo "leaks: made anonymous after it went to the delegate"
L="${FORM[laterf]}"
lanes 3 "asks lany laterf any own" "asks lturn laterf sequential 'lead x'" "asks lwat laterf any watcher"
lanes 1 "deleg lany own del lany"
respond sender laterf file; S5=$SUB; F5=$FILE; respond sender laterf; S6=$SUB; settle
look "$S6"; TURN6=$(task_id lturn "x.assignee===${ID[lead]}"); ANY6=$(task_id lany); WAT6=$(task_id lwat); look "$S5"; ANY5=$(task_id lany); WAT5=$(task_id lwat)
TURN5=$(task_id lturn "x.assignee===${ID[lead]}"); NEXT5=$(task_id lturn "x.assignee===${ID[x]}"); RT=$(run_id lturn); RANY=$(run_id lany)
T=$(task_id llat "x.from===${ID[lead]}"); TX=$(task_id llat "x.assignee===${ID[x]}"); R=$(run_id llat)
is llat "r.tasks[0].assignee===${ID[del]}&&r.tasks[0].delegation===${DG[llat]}" "the sender's manager's task is with their delegate"
call del POST "/workflow-tasks/$T/pause"; expect 200 "who pauses it"; call del POST "/workflow-tasks/$T/resume"; expect 200 "  and resumes it"; call del POST "/workflow-tasks/$T/pause"; expect 200 "  and pauses it"
# made in this order: the later response is decided first, somebody else's task opens, the first one is decided
decide lead "$TURN6" approved turn6 "Words of lead"; expect 200 "in turn: the manager decides on the later response"; settle
respond sender leakf; SN=$SUB; settle; look "$SN"; BETWEEN=$(task_id lk)
decide lead "$TURN5" approved turn5 "Words of lead"; expect 200 "  and then on the first"; settle
decide watcher "$WAT5" approved wat5; expect 200 "  and somebody who may read every task, on theirs"; settle
look "$S5"; WHEN="$(of lturn "r.tasks.find(x=>x.id===$TURN5)&&r.log.filter(e=>e.action==='task_decided').length")"; same "$WHEN" 1 "  it is in the log"
call watcher GET "/workflow-tasks/$T"; truthy "d.on_behalf_of.id===${ID[lead]}&&d.requester.id===${ID[sender]}" "while it is named, the names are there"
call A GET "/workflow-tasks?scope=all&status=done&limit=200"; truthy "(l=>l.indexOf($TURN5)<l.indexOf($TURN6)&&l.indexOf($TURN6)>=0)(d.items.map(i=>i.id))&&!/T00:00:00/.test(d.items.find(i=>i.id===$TURN5).decided_at)" "  and the list has the last decided first, to the second"
LAST="$(get "d.items.find(i=>i.id===$TURN5).decided_at")"
around() { node -e 'console.log(new Date(Math.floor(Date.parse(process.argv[1])/1000+Number(process.argv[2]))*1000).toISOString().replace(".000",""))' -- "$LAST" "$1"; }
call auditor GET "/audit/events?entity_type=workflow_instance&entity_id=$RT&actions=workflow.task_decided&occurred_from=$(around 0)&occurred_to=$(around 2)"; truthy "d.items.length===1" "  as does the log's time filter"
call A GET "/employees/${ID[x]}/open-tasks"; XOPEN=$(get d.count)
call A PATCH "/forms/${FORM[laterf]}" '{"settings":{"anonymous":true}}'; need 200 "the form is made anonymous"
NAMES="lead $FAMILY|sender $FAMILY"; IDS="\"id\":(${ID[lead]}|${ID[sender]})[,}]"
ALL="(lead|sender|own|del|x|y|watcher) $FAMILY"
DAY="(v=>v===null||/T00:00:00(\.0+)?(Z|\+00:00)$/.test(v))"
call del GET "/workflow-tasks/$T"; expect 200 "the delegate still has it"; truthy "d.assignee.id===${ID[del]}&&d.on_behalf_of===null&&d.requester===null&&d.why.path.length===0" "  and isn't told for whom any more"; nowhere "$NAMES|$IDS" "  nowhere in it"
call del GET "/workflow-tasks/$T/history"; truthy "d.find(i=>i.task_id===$T).assignee.id===${ID[del]}&&d.filter(i=>i.task_id!==$T).every(i=>i.assignee===null&&i.decided_by===null)" "  the history has their own name alone"; nowhere "$NAMES|$IDS|x $FAMILY" "  nowhere another"
call del GET "/workflow-tasks?limit=200"; truthy "d.items.find(i=>i.id===$T).on_behalf_of===null&&d.items.find(i=>i.id===$T).requester===null" "  nor does their list"
for who in A watcher publisher; do
  for id in "$T" "$TX" "$TURN5" "$NEXT5" "$ANY5"; do
    call $who GET "/workflow-tasks/$id"; expect 200 "$who reads task $id"
    truthy "d.assignee===null&&d.on_behalf_of===null&&d.requester===null&&d.why.path.length===0&&d.why.reassigned.length===0&&[d.opened_at,d.due_at,d.overdue_at,d.decided_at].every($DAY)" "  nobody is named, and times are days"; nowhere "$ALL|$IDS" "  nowhere in it"
    call $who GET "/workflow-tasks/$id/history"; truthy "d.length>0&&d.every(i=>i.assignee===null&&i.on_behalf_of===null&&i.decided_by===null&&i.comment===null&&[i.opened_at,i.due_at,i.decided_at].every($DAY))" "  nor in its history"; nowhere "$ALL" "  nowhere in it"
  done
  for status in open "done"; do
    call $who GET "/workflow-tasks?scope=all&status=$status&limit=200"
    truthy "(l=>l.length>1&&l.every(i=>i.assignee===null&&i.on_behalf_of===null&&i.requester===null&&[i.opened_at,i.due_at,i.decided_at].every($DAY)))(d.items.filter(i=>[$S5,$S6].includes(i.submission_id)&&!('$who'==='watcher'&&[$WAT5,$WAT6].includes(i.id))))" "  nor in the list ($status)"
  done
done
call watcher GET "/workflow-tasks/$WAT5"; truthy "d.assignee.id===${ID[watcher]}&&!($DAY)(d.decided_at)" "who decided one still reads that it was them, and when"
call A GET "/workflow-tasks/$WAT5"; truthy "d.assignee===null&&($DAY)(d.decided_at)" "  which the admin isn't told"
call x GET "/workflow-tasks/$TX/history"; truthy "d.find(i=>i.task_id===$TX).assignee.id===${ID[x]}&&d.filter(i=>i.task_id!==$TX).every(i=>i.assignee===null&&i.on_behalf_of===null)" "another who is asked: their own name alone"; nowhere "$NAMES|del $FAMILY|$IDS" "  nowhere another"
call A GET "/employees/${ID[x]}/open-tasks"; same "$(get d.count)" "$((XOPEN - 4))" "the number of somebody's open tasks leaves these out"

echo "leaks: the order of the lists"
SORTED="(t,up)=>d.items.every((i,n,l)=>n===0||((a,b)=>a===b?(up?l[n-1].id<i.id:l[n-1].id>i.id):(up?a<b:a>b))(Date.parse(l[n-1][t]),Date.parse(i[t])))"
for who in A watcher; do
  all_pages $who "done" "$who: everyone's that are done"
  call $who GET "/workflow-tasks?scope=all&status=done&limit=200"
  truthy "(l=>l.indexOf($TURN6)<l.indexOf($TURN5)&&l.indexOf($TURN6)>=0)(d.items.map(i=>i.id))" "  the later response comes first, though it was decided before the other"
  truthy "($SORTED)('decided_at',false)" "  the order says no more than the times that are told"
  all_pages $who open "$who: everyone's that are open"
done
call watcher GET "/workflow-tasks?scope=all&status=done&limit=200"; truthy "d.items.find(i=>i.id===$WAT5).decided_at>d.items.find(i=>i.id===$TURN5).decided_at" "one's own among them has its time"
call A GET "/workflow-tasks?scope=all&status=open&limit=200"; truthy "(l=>l.indexOf($NEXT5)<l.indexOf($BETWEEN)&&l.indexOf($NEXT5)>=0)(d.items.map(i=>i.id))" "open: that a turn came after somebody else's task, so when the one before decided, isn't told by its place"

echo "leaks: given on once it is anonymous"
call A POST "/workflow-tasks/$ANY5/reassign" "{\"employee_id\":${ID[y]}}"; expect 200 "the admin gives a task to somebody"; truthy "d.assignee===null&&d.on_behalf_of===null&&d.requester===null&&d.why.path.length===0&&d.why.reassigned.length===0" "  the answer names nobody"; nowhere "$ALL|\"id\":${ID[y]}[,}]" "  nowhere in it"
GIVEN="$(get "JSON.stringify({...d,id:0,instance_id:0,submission_id:0})")"
call A POST "/workflow-tasks/$ANY6/reassign" "{\"employee_id\":${ID[del]}}"; expect 200 "  and one to who has it already"
same "$(get "JSON.stringify({...d,id:0,instance_id:0,submission_id:0})")" "$GIVEN" "  which the answer doesn't tell"
for who in del y x "lead"; do call A POST "/workflow-tasks/$TX/reassign" "{\"employee_id\":${ID[$who]}}"; refused 409 workflow_tasks.not_reassignable "where each has a vote it goes to nobody ($who)"; done
call publisher POST "/workflow-tasks/$NEXT5/reassign" "{\"employee_id\":${ID[lead]}}"; refused 409 workflow_tasks.not_reassignable "  in turn neither, also not saying that they voted"
call del GET "/workflow-tasks/$ANY5"; refused 404 workflow_tasks.not_found "who had it doesn't any more"
call y GET "/workflow-tasks/$ANY5"; truthy "d.assignee.id===${ID[y]}&&d.can_decide&&d.requester===null" "who got it knows that it is theirs"; nowhere "$NAMES|own $FAMILY" "  and not for whom it was done before"

in_log() { # in_log: in every view of the audit log
  local who path
  for who in "A /audit/events?entity_type=workflow_instance&entity_id=$R&limit=200" "auditor /audit/events?entity_type=workflow_instance&entity_id=$R&limit=200" "A /audit/records/workflow_instance/$R?limit=100" "watcher /audit/records/workflow_instance/$R?limit=100"; do
    read -r who path <<< "$who"; call "$who" GET "$path"; expect 200 "$who: $path"
    truthy "d.items.length>0&&!d.items.some(i=>/delegated/.test(i.action)||i.data&&(i.data.delegation_id||i.data.from_employee||i.data.to_employee))" "  doesn't say that it was delegated"
    truthy "d.items.filter(i=>/deadline_(paused|resumed)/.test(i.action)).length===3&&d.items.filter(i=>/deadline_(paused|resumed)/.test(i.action)).every(i=>i.actor_id===null&&!i.ip&&!i.correlation_id)" "  nor who paused it"
    nowhere "$NAMES|(del|x|own) $FAMILY" "  and names nobody"
  done
  for who in A auditor; do for path in "actor_id=${ID[del]}" "actor_id=${ID[lead]}" "actions=workflow.task_delegated" "actions=workflow.task_undelegated" "actions=workflow.deadline_paused&actor_id=${ID[del]}"; do
    call $who GET "/audit/events?$path&limit=200"; truthy "!d.items.some(i=>i.entity_type==='workflow_instance'&&[$R,$RT,$RANY].includes(i.entity_id))" "$who can't find it by $path"
  done; done
}
in_log
for who in A auditor; do
  call $who GET "/audit/events?entity_type=workflow_instance&entity_id=$RT&limit=200"; truthy "(l=>l.length===1&&l[0].actor_id===null&&!l[0].ip&&!l[0].correlation_id)(d.items.filter(i=>i.action==='workflow.task_decided'))&&d.items.every(i=>($DAY)(i.occurred_at))" "$who: that it was decided, not by whom, and on which day"; nowhere "$ALL" "  nowhere a name"
  call $who GET "/audit/events?entity_type=workflow_instance&entity_id=$RANY&limit=200"; truthy "d.items.some(i=>i.action==='workflow.task_reassigned'&&!i.data.from_employee&&!i.data.to_employee)" "  that one was given on, not to whom"; nowhere "(lead|sender|own|del|x|y) $FAMILY" "  nor in the names beside it"
  for id in lead x watcher y; do call $who GET "/audit/events?actor_id=${ID[$id]}&action_prefix=workflow.&limit=200"; truthy "!d.items.some(i=>i.data&&[$S5,$S6].includes(i.data.submission_id))" "  nor is it found by asking for $id"; done
done
# the exact time, by other ways than the entry's own
call auditor GET "/audit/events?entity_type=workflow_instance&entity_id=$RT&actions=workflow.task_decided&occurred_from=$(around 0)&occurred_to=$(around 2)"; truthy "d.items.length===0" "the log's time filter doesn't find the very second of a decision it dates by the day"
call auditor GET "/audit/events?entity_type=workflow_instance&entity_id=$RT&actions=workflow.task_decided&actions=workflow.step&limit=1"; CURSOR="$(get "d.next_cursor||''")"
if [ -n "$CURSOR" ]; then
  PLAIN="$CURSOR $(node -e 'console.log(Buffer.from(process.argv[1],"base64url").toString("latin1"))' -- "$CURSOR")"
  echo "$PLAIN" | grep -qE "T[0-9]{2}:[0-9]{2}:[0-9]{2}" && ! echo "$PLAIN" | grep -q "T00:00:00" && bad "nor does the link to the next page hold the time :: $PLAIN" || pass "nor does the link to the next page hold the time"
else echo "  note  no second page to ask for"; fi

finish_ llat lead; expect 200 "the delegation ends"
shut del "$T" "$F5" "the delegate, at once"
job; look "$S5"; is llat "r.tasks[0].assignee===${ID[lead]}&&r.tasks[0].from===null" "it goes back to the manager"
call lead GET "/workflow-tasks/$T"; expect 200 "who reads it"; truthy "d.requester===null&&d.can_resume" "  without who sent it"; nowhere "sender $FAMILY" "  nowhere in it"
call A GET "/workflow-tasks/$T"; truthy "d.assignee===null&&d.on_behalf_of===null" "the admin isn't told whose it is"; nowhere "$NAMES|del $FAMILY" "  nowhere in it"
in_log

echo "leaks: the database, asked directly as cx_app"
api_py - "$A_ORG" "$B_ORG" "$LD" "$BD" "${ID[own]}" "${ID[del]}" "$B_ADMIN" "${ID[bemp]}" > "$TMP/probe.log" 2>&1 <<'PYEOF'
import sys
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from common.db_scope import enter_organisation
from db import SessionLocal

A, B, theirs, own, a1, a2, b1, b2 = map(int, sys.argv[1:])


def attempt(organisation, sql, **params):
    """Runs it as cx_app and rolls it back: what it returned or changed, or the database's refusal."""
    with SessionLocal() as db:
        if organisation is not None:
            enter_organisation(db, organisation)
        try:
            result = db.execute(text(sql), params)
            return result.scalar() if result.returns_rows else result.rowcount
        except DBAPIError as exc:
            return str(exc.orig).splitlines()[0]
        finally:
            db.rollback()


def check(ok, what, got):
    print(f"  ok    {what}" if ok else f"  FAIL  {what} :: {got}")


find = "select count(*) from task_delegations where id = :id"
change = "update task_delegations set ended_at = now() where id = :id"
move = "update task_delegations set organisation_id = :o where id = :id"
add = ("insert into task_delegations (organisation_id, employee_id, delegate_id, starts_at, ends_at) "
       "values (:o, :e, :d, now(), now() + interval '1 day')")
POLICY, RIGHT = "row-level security", "permission denied"
for what, got, wanted in (
    ("B can't read A's delegation", attempt(B, find, id=theirs), 0),
    ("B reads its own", attempt(B, find, id=own), 1),
    ("A reads its own", attempt(A, find, id=theirs), 1),
    ("B sees no other organisation's at all", attempt(B, "select count(*) from task_delegations where organisation_id <> :o", o=B), 0),
    ("nobody's session sees any", attempt(None, "select count(*) from task_delegations"), 0),
    ("B can't end A's", attempt(B, change, id=theirs), 0),
    ("B ends its own", attempt(B, change, id=own), 1),
    ("B can't add one for A", attempt(B, add, o=A, e=a1, d=a2), POLICY),
    ("nor can anyone with no organisation set", attempt(None, add, o=A, e=a1, d=a2), POLICY),
    ("B adds its own", attempt(B, add, o=B, e=b1, d=b2), 1),
    ("B can't give its own to A", attempt(B, move, o=A, id=own), POLICY),
    ("nobody deletes one, also not their own", attempt(B, "delete from task_delegations where id = :id", id=own), RIGHT),
):
    check(wanted in got if isinstance(wanted, str) and isinstance(got, str) else got == wanted, what, got)
print("done")
PYEOF
grep -E "^  (ok|FAIL)" "$TMP/probe.log"; grep -oE "^  (ok|FAIL)" "$TMP/probe.log" | tr -d ' ' > "$TMP/tally.probe"
grep -q "^done" "$TMP/probe.log" || bad "the probe stopped early :: $(tail -2 "$TMP/probe.log" | head -c 500)"
fi
finish
