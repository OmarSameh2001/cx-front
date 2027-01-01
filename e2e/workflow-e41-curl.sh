#!/usr/bin/env bash
# Engine completion (E4.1) with plain curl, against the real database and an API
# signed in as cx_app and cx_system. Needs the 8f9a0b1c2d3e migration: it stops
# without it, before it writes anything.
#
# Two organisations. In A, what is checked:
#   failed       a run that finds no manager, the alert to the admins and whoever
#                published (once), the list, the cause put right, the retry; a
#                decision already made isn't asked for again
#   cancel       no open task, no timer, no wake time left, also in the runs it
#                started; twice; a parent that waits for a cancelled run
#   stuck        failed, late, nobody
#   wait         a duration, a date, graded, reviewed, the timeout, and an event
#                that came before the wait
#   sub-workflow the outcome in the parent, the same workflow twice for one
#                response, a replayed event, a child that fails, a cycle
#   form step    answered and read by a condition, a role's task, the pickers of
#                a form of another unit, reassigned, late after it was sent,
#                answered after the run ended
#   races        a cancel while a step runs, two engines, two retries
#   leaks        every new endpoint as B, without a token, without permission,
#                who the response is about, and a form made anonymous later
# B asks for A's runs and tasks and gets nothing.
#
# The API the script starts takes the events, runs and deadlines of these two
# organisations only, and puts off what it makes to send by 30 days. An API of
# an older version that ticks the same database (the deployed one, each minute)
# can still take a due run of these and fail it (node_not_supported): deploy this
# version with the migration, or pause its tick, before running this. An event it
# took without the handlers of this version is handed out again.
#
# Needs both roles' URLs: from cx-api/db-roles/.env (scripts.py db:roles) if
# it's there, or else from cx-api/.env. Needs JOBS_CRON_SECRET and SECRETS_KEY
# (cx-api/.env) and Redis. Ports: $PORT (default 8052), $PORT2 (8053), stand-in
# Teams $MOCK_TEAMS_PORT (9421), all stopped at the end.
# Writes: the two organisations of the isolation fixture (tag wfe41) and
# everything in them, their event_outbox rows too, removed at the end, also when
# the script fails (KEEP=1 keeps them). Only the audit log keeps its entries.
#   Usage: bash e2e/workflow-e41-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/workflow-e41-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
PORT="${PORT:-8052}"
PORT2="${PORT2:-8053}"
TPORT="${MOCK_TEAMS_PORT:-9421}"
# PARTS: basics, wait, sub and form, all by default. Two runs with different
# parts, PORT, PORT2, MOCK_TEAMS_PORT and TAG can go side by side
export ACCESS_TOKEN_EXPIRE_MINUTES=120  # a run is longer than the 15 minutes of a sign-in
PARTS="${PARTS:-basics wait sub form}"
want() { [[ " $PARTS " == *" $1 "* ]]; }
SELF=workflow-e41-curl.sh TAG="${TAG:-wfe41}" NET="${NET:-241}" SLACK="" PHONES=""
HERE_E41="$(cd "$(dirname "$0")" && pwd)"

# before anything is written: the lib only knows of older migrations
if [ "${1:-}" != remove ]; then
  API_DIR_E41="$HERE_E41/../../cx-api"
  PY_E41="${E2E_API_PYTHON:-$API_DIR_E41/venv/Scripts/python.exe}"
  [ -x "$PY_E41" ] || PY_E41="$API_DIR_E41/venv/bin/python"
  MIGRATED="$( (cd "$API_DIR_E41" && PYTHONUTF8=1 "$PY_E41" -c "
from sqlalchemy import text
from db import system_engine
with system_engine.connect() as c:
    print(c.execute(text('''select 4 = (select count(*) from pg_attribute where attrelid = to_regclass('public.workflow_instances')
      and not attisdropped and attname in ('wake_at', 'parent_id', 'parent_step', 'depth'))''')).scalar())") 2>/dev/null | tr -d '\r' | tail -1)"
  [ "$MIGRATED" = True ] || { echo "setup failed: the 8f9a0b1c2d3e migration (E4.1) isn't applied to this database, or it didn't answer. Nothing was written"; exit 2; }
fi

# the fixture, the helpers, the clean-up
# shellcheck source=workflow-deadlines-lib.sh
. "$HERE_E41/workflow-deadlines-lib.sh" || exit 2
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

cat > "$TMP/e41_api.py" <<'PYEOF'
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
uvicorn.run(app, host="127.0.0.1", port=port)
PYEOF
kill "$API2_PID" 2>/dev/null; wait "$API2_PID" 2>/dev/null; API2_PID=""
kill "$API_PID" "$API2_PID" 2>/dev/null; wait "$API_PID" "$API2_PID" 2>/dev/null; API_PID="" API2_PID=""  # nothing here needs the second
for _ in $(seq 1 60); do curl -s -o /dev/null --max-time 2 "$API/docs" || break; sleep 0.5; done
curl -s -o /dev/null --max-time 2 "$API/docs" && stop "the lib's API at $API didn't stop"
(cd "$API_DIR" && PYTHONUTF8=1 exec "$PY" "$TMP/e41_api.py" "$PORT" "$A_ORG" "$B_ORG" > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90 "$TMP/api.log"

# --- the database, only in these two organisations -------------------------------------------

cat > "$TMP/e41_db.py" <<'PYEOF'
import json
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.getcwd())
from sqlalchemy import bindparam, text  # noqa: E402

from db import system_session  # noqa: E402
from scripts import _e2e_isolation_names  # noqa: E402

tag, a, b, what, *rest = sys.argv[1:]
ids = [int(a), int(b)]


def sql(statement):
    return text(statement).bindparams(bindparam("orgs", expanding=True)) if ":orgs" in statement else text(statement)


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
              'outcome', i.outcome, 'wake', i.wake_at, 'parent', i.parent_id, 'depth', i.depth, 'fields', i.fields,
              'tasks', (select coalesce(json_agg(json_build_object('id', t.id, 'kind', t.kind, 'node', t.node_id,
                  'status', t.status, 'assignee', t.assignee_id, 'due', t.due_at, 'timer', t.timer_at,
                  'answer', t.answer_submission_id) order by t.round, t.position, t.id), '[]')
                from workflow_tasks t where t.instance_id = i.id),
              'log', (select coalesce(json_agg(json_build_object('action', e.action, 'actor', e.actor_id,
                  'node', e.data->>'node') order by e.id), '[]')
                from audit_events e where e.entity_type = 'workflow_instance' and e.entity_id = i.id)
            ) order by i.id), '[]') from workflow_instances i
            where i.organisation_id in :orgs and i.submission_id = :s""", s=int(rest[0])).scalar_one()
        print(json.dumps(out))
    elif what == "left":  # events to hand out and runs between two steps
        print(run("""
            select (select count(*) from event_outbox where status = 'pending' and organisation_id in :orgs
                      and available_at <= now() + interval '10 minutes')
                 + (select count(*) from workflow_instances where status = 'running' and organisation_id in :orgs)""").scalar_one())
    elif what == "again":  # taken by an API of an older version, without this one's handlers
        print(run("""
            update event_outbox e set status = 'pending', processed_at = null, attempts = 0, available_at = now()
            where e.organisation_id in :orgs and e.aggregate_type = 'submission' and e.status <> 'pending' and exists (
              select 1 from (values ('submission.submitted', 'workflows.start'), ('submission.submitted', 'workflows.answered'),
                ('submission.late', 'workflows.answered'), ('submission.graded', 'workflows.wake'),
                ('submission.edited', 'workflows.wake'), ('submission.status_changed', 'workflows.wake')) h(type, handler)
              where h.type = e.event_type and not exists (
                select 1 from processed_events p where p.event_id = e.id and p.handler = h.handler))""").rowcount)
    elif what == "replay":  # the response's "submitted" event, as if it were new
        found = [r[0] for r in run("select id from event_outbox where organisation_id in :orgs and aggregate_type = 'submission' "
                                   "and aggregate_id = :s and event_type = 'submission.submitted'", s=int(rest[0]))]
        for one in found:
            run("delete from processed_events where event_id = :e", e=one)
            run("update event_outbox set status = 'pending', processed_at = null, attempts = 0, available_at = now() where id = :e", e=one)
        print(len(found))
    elif what == "rewind":  # its wake time was this many minutes ago
        print(run("update workflow_instances set wake_at = now() - make_interval(mins => :m) "
                  "where id = :i and organisation_id in :orgs and wake_at is not null", i=int(rest[0]), m=int(rest[1])).rowcount)
    elif what == "leftover":  # of these runs: unfinished tasks, timers, wake times
        row = run("""
            select (select count(*) from workflow_tasks where organisation_id in :orgs and instance_id = any(:i) and status in ('open', 'pending')),
                   (select count(*) from workflow_tasks where organisation_id in :orgs and instance_id = any(:i) and timer_at is not null),
                   (select count(*) from workflow_instances where organisation_id in :orgs and id = any(:i) and wake_at is not null)""",
                  i=[int(x) for x in rest]).one()
        print(*row)
    elif what == "emails":  # alerts made to send by email, per recipient: {"<employee>": n}
        rows = run("select recipient_id, count(*) from notification_deliveries where organisation_id in :orgs and channel = 'email' "
                   "and template = 'workflow.stopped' and params->>'workflow' = :w group by 1", w=rest[0])
        print(json.dumps({str(r): n for r, n in rows}))
    db.commit()
PYEOF
db_() { api_py "$TMP/e41_db.py" "$TAG" "$A_ORG" "$B_ORG" "$@" 2>>"$TMP/state.log" | tr -d '\r' | tail -1; }

# settle: ticks until no event waits and no run is between two steps
settle() {
  local i left=""
  for i in $(seq 1 10); do
    db_ again > /dev/null
    tick 1 events.relay workflows.run
    left="$(db_ left)"
    [ "$left" = 0 ] && return 0
    sleep 2
  done
  bad "the events and steps were all handled: '$left' left :: $(tail -1 "$TMP/state.log" | head -c 300)"
}
# look SUBMISSION: LOOK becomes its runs
look() { LOOK="$(db_ runs "$1")"; [ "${LOOK:0:1}" = "[" ] || stop "the database couldn't be read :: $(tail -2 "$TMP/state.log" | head -c 300)"; }
# of WORKFLOW "JS of r, its last run, and all, the runs of that workflow" -> the value
of() { echo "$LOOK" | js "((all,r)=>$2)(d.filter(x=>x.workflow===$1),d.filter(x=>x.workflow===$1).at(-1)||{tasks:[],log:[]})"; }
is() { # is WORKFLOW "JS" WHAT
  if [ "$(of "$1" "!!($2)" 2>/dev/null)" = true ]; then pass "$3"
  else bad "$3 :: $(of "$1" "JSON.stringify(r)" 2>/dev/null | head -c 700)"; fi
}
run_id() { local id; id="$(of "$1" "r.id||''")"; [[ "$id" =~ ^[0-9]+$ ]] || stop "no run of workflow $1 :: $(echo "$LOOK" | head -c 500)"; echo "$id"; }
task_id() { local id; id="$(of "$1" "(r.tasks.filter(t=>t.node==='$2').at(-1)||{id:''}).id")"; [[ "$id" =~ ^[0-9]+$ ]] || stop "no task at $2 of workflow $1 :: $(of "$1" "JSON.stringify(r)" | head -c 500)"; echo "$id"; }
clean() { same "$(db_ leftover "$@")" "0 0 0" "  no open or pending task, no timer and no wake time is left"; }

nowhere() { # nowhere WORDS WHAT: none of them (a|b) anywhere in the answer
  if [ -z "$BODY" ]; then bad "$2 :: no answer to search"
  elif printf '%s' "$BODY" | tr '\r\n' '  ' | grep -qE "$1"; then bad "$2 :: $(echo "$BODY" | head -c 400)"
  else pass "$2"; fi
}

# --- people, forms, workflows -----------------------------------------------------------------

perm_ids() { js "JSON.stringify('$1'.split(' ').filter(Boolean).map(n=>d.find(p=>p.resource+':'+p.action===n).id))" < "$TMP/permissions"; }
make_role() { call A POST /roles "{\"name\":\"$1 $S\",\"permission_ids\":$(perm_ids "$2")}"; need 201 "the role $1"; ROLE=$(get d.id); }
unit() { call A POST /units "{\"name\":\"$1 $S\",\"type\":\"branch\",\"organisation_id\":$A_ORG,\"parent_unit_id\":$A_UNIT}"; need 201 "the unit $1"; UNIT_ID=$(get d.id); }
declare -A ID FORM Q WF
person() { # person NAME UNIT [EXTRA_JSON]
  hire A "$1" "$2" "${3:-}"; ID[$1]="$(cat "$TMP/id.$1")"
}
# form KEY FIELDS_JSON [MORE_JSON]: FORM[KEY], and Q[KEY.<question key>]
form() {
  call A POST /forms "{\"name\":\"$1 $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"]${3:-},\"fields\":$2}"; need 201 "A's form $1"
  FORM[$1]=$(get d.id)
  local key; for key in $(get "d.fields.map(f=>f.key).join(' ')"); do Q[$1.$key]=$(get "d.fields.find(f=>f.key==='$key').id"); done
}
TRIGGER_FIELDS='[{"key":"days","question":"Days","type":"number","order":0},{"key":"day","question":"Day","type":"date","order":1},{"key":"why","question":"Why","type":"long_text","order":2}]'
tform() { form "$1" "$TRIGGER_FIELDS" "${2:-}"; }
# respond JAR FORM_KEY [DAYS] [DAY] [ABOUT]: SUB
respond() {
  local about="" day=""
  [ -z "${5:-}" ] || about=",\"subject_employee_id\":$5"
  [ -z "${4:-}" ] || day=",\"${Q[$2.day]}\":\"$4\""
  call "$1" POST /submissions/start "{\"form_id\":${FORM[$2]}$about}"; need 201 "$1 starts a response"
  SUB=$(get d.id)
  call "$1" POST "/submissions/$SUB/submit" "{\"answers\":{\"${Q[$2.days]}\":\"${3:-5}\",\"${Q[$2.why]}\":\"$SECRET\"$day}}"; need 200 "$1 submits it"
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
flow() { # flow KEY NAME DOCUMENT [JAR]: publishes it; WF[KEY]
  call A POST /workflows "{\"name\":\"$2 $S\",\"document\":$3}"; need 201 "A's workflow $2"
  WF[$1]=$(get d.id)
  call "${4:-A}" POST "/workflows/${WF[$1]}/publish" "" -H "If-Match: $(get d.draft_etag)"; need 200 "$2 is published"
}
manager_ok() { echo "['$1','approval',{approvers:[{kind:'manager'}]${2:-}}]"; }
emp() { echo "{kind:'employee',employee_id:${ID[$1]}}"; }
sub_step() { echo "['$1','sub_workflow',{workflow_id:${WF[$2]}${3:-}}]"; }
task_step() { echo "['$1','task',{assignees:[$2]${3:-}}]"; }
runs_get() { call "$1" GET "/workflow-instances/$2"; }
# stuck_of JAR RUN -> the reason it is listed for, or ""
stuck_of() { call "$1" GET "/workflow-instances/stuck?limit=200"; need 200 "the stuck runs"; get "(d.items.find(i=>i.id===$2)||{reason:''}).reason"; }
alerts() { # alerts JAR NAME: how many "stopped" messages of that workflow
  call "$1" GET "/notifications?limit=100&locale=en"; need 200 "$1's bell"
  get "d.items.filter(n=>n.template==='workflow.stopped'&&n.title==='Workflow stopped: $2 $S').length"
}

# --- setup -----------------------------------------------------------------------------------

echo "setup: people"
call A GET /roles/permissions; need 200 "the permissions"; printf '%s' "$BODY" > "$TMP/permissions"
call A GET "/roles?limit=200"; need 200 "A's roles"; IS_ADMIN=$(get "d.items.find(r=>r.is_system).id")
make_role HR ''; HR=$ROLE
make_role Watcher workflows:read; WATCHES=$ROLE
make_role PubOnly workflows:publish; PUBONLY=$ROLE
make_role Publisher "workflows:read workflows:publish"; PUBLISHES=$ROLE
unit Shop; SHOP=$UNIT_ID; unit Elsewhere; ELSE=$UNIT_ID
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in again"
ADMIN=$(echo "$FIX" | js d.A.employee_id)
person lead "$SHOP"; person head "$SHOP"
person sender "$SHOP" ",\"manager_id\":${ID[lead]}"
person orphan "$SHOP"; person orphan2 "$SHOP"; person orphan3 "$SHOP"
person quit "$SHOP" ",\"manager_id\":${ID[lead]}"
person doer "$SHOP"; person other "$SHOP"; person gone "$SHOP"
person hr1 "$SHOP" ",\"role_id\":$HR"; person hr2 "$SHOP" ",\"role_id\":$HR"
person watcher "$SHOP" ",\"role_id\":$WATCHES"; person pubonly "$SHOP" ",\"role_id\":$PUBONLY"
person publisher "$SHOP" ",\"role_id\":$PUBLISHES"
person about "$SHOP" ",\"role_id\":$IS_ADMIN"
call A PATCH "/units/$SHOP" "{\"head_employee_id\":${ID[head]}}"; need 200 "the head of the shop"

# === failed steps and stuck runs ===============================================================

if want basics || want form; then
echo "a failed step: the alert, the list, the retry"
tform stuck
flow stuck Stuck "$(line "${FORM[stuck]}" "$(manager_ok ask)")" publisher
respond orphan stuck; S1=$SUB; settle
respond orphan stuck; S2=$SUB; settle
look "$S1"; is "${WF[stuck]}" "r.status==='failed'&&r.error==='no_approver'&&r.node==='ask'" "the run with no manager failed"; R1=$(run_id "${WF[stuck]}")
look "$S2"; is "${WF[stuck]}" "r.status==='failed'" "and the second one"; R2=$(run_id "${WF[stuck]}")
same "$(alerts A Stuck)" 1 "the admin is told once, for two runs stopped for the same reason"
call A GET "/notifications?limit=100&locale=en"; truthy "d.items.filter(n=>n.template==='workflow.stopped').every(n=>n.link==='/workflow/runs')" "  with the link to the runs"
nowhere "$SECRET|wd_orphan|orphan $FAMILY" "  and neither an answer nor who sent it"
same "$(alerts publisher Stuck)" 1 "who published it is told once too"
same "$(alerts orphan Stuck)" 0 "the sender isn't"
same "$(alerts watcher Stuck)" 0 "nor somebody who only reads workflows and didn't publish it"
same "$(db_ emails "Stuck $S" | js "[d['$ADMIN'],d['${ID[publisher]}']].join()")" "1,1" "one email each was made to send"
call A GET "/workflow-instances?status=failed&workflow_id=${WF[stuck]}"; expect 200 "the list of failed runs"
truthy "d.total===2&&d.items.map(i=>i.id).sort().join()===[$R1,$R2].sort().join()&&d.items.every(i=>i.status==='failed'&&i.error==='no_approver'&&i.error_message&&i.step.node_id==='ask'&&i.finished_at)" "  both, with the step and the reason in words"
nowhere "$SECRET|$FAMILY" "  without a person or an answer"
call A GET "/workflow-instances/$R1" "" -H 'Accept-Language: ar'; truthy '/[\u0600-\u06FF]/.test(d.error_message)' "  the reason in Arabic"
runs_get A "$R1"; expect 200 "one run"; truthy "d.can_retry===true&&d.can_cancel===true&&d.open_tasks===0&&d.children.length===0" "  it can be retried and cancelled"
same "$(stuck_of A "$R1")" failed "it is stuck, because it failed"
call A POST "/workflow-instances/$R1/retry" ""; expect 200 "retried before the cause is put right"
settle; look "$S1"; is "${WF[stuck]}" "r.status==='failed'&&r.error==='no_approver'&&r.log.filter(e=>e.action==='workflow.instance_retried'&&e.actor===$ADMIN).length===1" "it fails again, and the retry is in its history"
same "$(alerts A Stuck)" 1 "and the admin isn't told again within the hour"
call A PATCH "/employees/${ID[orphan]}" "{\"manager_id\":${ID[lead]}}"; need 200 "the sender gets a manager"
call A POST "/workflow-instances/$R1/retry" ""; expect 200 "retried"
truthy "d.status==='running'&&d.error===null&&d.finished_at===null" "  it runs again"
settle; look "$S1"; is "${WF[stuck]}" "r.status==='waiting'&&r.tasks.at(-1).assignee===${ID[lead]}&&r.tasks.at(-1).status==='open'" "the manager is asked"
decide lead "$(task_id "${WF[stuck]}" ask)" approved retry1; expect 200 "and approves"
settle; look "$S1"; is "${WF[stuck]}" "r.status==='completed'&&r.outcome==='approved'" "the run completes"
call A POST "/workflow-instances/$R1/retry" ""; refused 409 workflow_instances.not_failed "a completed run can't be retried"
call A POST "/workflow-instances/$R1/cancel" ""; refused 409 workflow_instances.not_cancellable "nor cancelled"

fi
if want basics; then
echo "a decision that was made isn't asked for again"
tform back
flow back Back "$(doc "[['t','trigger',{form_id:${FORM[back]}}],['ask','approval',{approvers:[{kind:'manager'}],on_reject:'return'}],['ok','end',{}]]" "[['t','next','ask'],['ask','approved','ok']]")"
respond quit back; SB=$SUB; settle
look "$SB"; BT=$(task_id "${WF[back]}" ask)
call A PATCH "/employees/${ID[quit]}" '{"is_active":false}'; need 200 "the sender is deactivated"
decide lead "$BT" rejected back1; expect 200 "the manager rejects, to be returned"
settle; look "$SB"; is "${WF[back]}" "r.status==='failed'&&r.error==='requester_unavailable'" "there is nobody to return it to"
RB=$(run_id "${WF[back]}")
call A PATCH "/employees/${ID[quit]}" '{"is_active":true}'; need 200 "the sender is active again"
call A POST "/workflow-instances/$RB/retry" ""; expect 200 "retried"
settle; look "$SB"; is "${WF[back]}" "r.status==='waiting'&&r.tasks.filter(t=>t.kind==='approval').length===1&&r.tasks.filter(t=>t.kind==='revision'&&t.status==='open').length===1" "it goes back to the sender, and the manager isn't asked again"

# === cancel ====================================================================================

echo "cancel"
tform cancel; tform deep
flow leaf_wait "Leaf wait" "$(line - "['w','wait',{duration:{amount:1,unit:'days'}}]")"
flow mid "Mid" "$(line - "$(sub_step s leaf_wait)")"
flow leaf_task "Leaf task" "$(line - "$(task_step do "$(emp doer)" ",deadline:{amount:2,unit:'days',clock:'calendar'}")")"
flow deep "Deep" "$(line "${FORM[deep]}" "$(sub_step s mid)")"
flow parent_task "Parent task" "$(line "${FORM[cancel]}" "$(sub_step s leaf_task)")"
respond sender deep; SD=$SUB; respond sender cancel; SC=$SUB; settle
look "$SD"; is "${WF[leaf_wait]}" "r.status==='waiting'&&r.wake&&r.depth===2" "three runs deep, the last one waits for a time"
D1=$(run_id "${WF[deep]}"); D2=$(run_id "${WF[mid]}"); D3=$(run_id "${WF[leaf_wait]}")
call A POST "/workflow-instances/$D1/cancel" ""; expect 200 "the first is cancelled"
truthy "d.status==='cancelled'&&d.finished_at&&d.wake_at===null&&d.open_tasks===0&&d.can_cancel===false&&d.children.every(c=>c.status==='cancelled')" "  and its child says so"
look "$SD"; same "$(echo "$LOOK" | js "d.map(x=>x.status).join()")" cancelled,cancelled,cancelled "all three are cancelled"
clean "$D1" "$D2" "$D3"
call A POST "/workflow-instances/$D1/cancel" ""; expect 200 "cancelled again"; truthy "d.status==='cancelled'" "  nothing changes"
look "$SD"; is "${WF[deep]}" "r.log.filter(e=>e.action==='workflow.instance_cancelled'&&e.actor===$ADMIN).length===1" "  and it is in the history once, by the admin"
call A POST "/workflow-instances/$D1/retry" ""; refused 409 workflow_instances.not_failed "a cancelled run can't be retried"
same "$(stuck_of A "$D1")" "" "it isn't stuck"
look "$SC"; P=$(run_id "${WF[parent_task]}"); C=$(run_id "${WF[leaf_task]}"); CT=$(task_id "${WF[leaf_task]}" do)
is "${WF[leaf_task]}" "r.tasks.at(-1).timer" "the child's task has a deadline running"
call A POST "/workflow-instances/$C/cancel" ""; expect 200 "the child alone is cancelled"
look "$SC"; is "${WF[parent_task]}" "r.status==='failed'&&r.error==='sub_workflow_cancelled'" "its waiting parent stops at once"
clean "$C"
call doer POST "/workflow-tasks/$CT/decide" "{\"outcome\":\"done\",\"decision_key\":\"gone1-$S\"}"; refused 409 workflow_tasks.closed "the child's task can't be done any more"
call A POST "/workflow-instances/$P/retry" ""; expect 200 "the parent is retried"
settle; look "$SC"; is "${WF[leaf_task]}" "all.length===2&&all[0].status==='cancelled'&&r.status==='waiting'&&r.id!==$C" "it starts a new child"
call A POST "/workflow-instances/$P/cancel" ""; expect 200 "and the parent is cancelled with it"
look "$SC"; is "${WF[leaf_task]}" "r.status==='cancelled'" "  the new child too"
clean "$P" "$(run_id "${WF[leaf_task]}")"

# === wait ======================================================================================

fi
if want wait; then
echo "wait"
tform dur; tform late; tform date
form graded '[{"key":"days","question":"Days","type":"number","order":0},{"key":"day","question":"Day","type":"date","order":1},{"key":"why","question":"Why","type":"long_text","score_weight":1,"order":2}]' ',"scoring":{"enabled":true}'
form early '[{"key":"days","question":"Days","type":"number","order":0},{"key":"day","question":"Day","type":"date","order":1},{"key":"why","question":"Why","type":"long_text","score_weight":1,"order":2}]' ',"scoring":{"enabled":true}'
form both '[{"key":"days","question":"Days","type":"number","order":0},{"key":"day","question":"Day","type":"date","order":1},{"key":"why","question":"Why","type":"long_text","score_weight":1,"order":2}]' ',"scoring":{"enabled":true}'
tform reviewed
flow dur Short "$(line "${FORM[dur]}" "['w','wait',{duration:{amount:1,unit:'hours'}}]")"
flow late Days "$(line "${FORM[late]}" "['w','wait',{duration:{amount:2,unit:'days'}}]")"
flow date Dated "$(doc "[['t','trigger',{form_id:${FORM[date]},fields:{day:{var:'q.day'}}}],['w','wait',{until:{var:'fields.day'}}],['ok','end',{}]]" "[['t','next','w'],['w','next','ok']]")"
timed() { # timed FORM_KEY EVENT [BEFORE_STEP]: waits for the event, an hour at most; "timeout" ends as rejected
  local before="" first="['t','next','w']"
  if [ -n "${3:-}" ]; then before="$3,"; first="['t','next','do'],['do','next','w']"; fi
  doc "[['t','trigger',{form_id:${FORM[$1]}}],$before['w','wait',{event:'$2',duration:{amount:1,unit:'hours'}}],['ok','end',{outcome:'approved'}],['no','end',{outcome:'rejected'}]]" \
    "[$first,['w','next','ok'],['w','timeout','no']]"
}
flow both Timeout "$(timed both submission.graded)"
flow graded Graded "$(doc "[['t','trigger',{form_id:${FORM[graded]}}],['w','wait',{event:'submission.graded'}],['ok','end',{}]]" "[['t','next','w'],['w','next','ok']]")"
flow early Early "$(line "${FORM[early]}" "$(task_step do "$(emp doer)")" "['w','wait',{event:'submission.graded'}]")"
flow reviewed Reviewed "$(line "${FORM[reviewed]}" "['w','wait',{event:'submission.reviewed'}]")"
FUTURE=$(node -e 'console.log(new Date(Date.now()+30*864e5).toISOString().slice(0,10))')
respond sender dur; SW=$SUB; respond sender both; STO=$SUB; respond sender late; SL=$SUB
respond sender date 5 2020-01-01; SPAST=$SUB; respond sender date 5 "$FUTURE"; SFUT=$SUB; respond sender date 5; SNONE=$SUB
respond sender graded; SG=$SUB; respond sender early; SE=$SUB; respond sender reviewed; SR=$SUB
settle
look "$SW"; is "${WF[dur]}" "r.status==='waiting'&&r.wake" "an hour's wait waits"; RW=$(run_id "${WF[dur]}")
runs_get A "$RW"; truthy "d.status==='waiting'&&Date.parse(d.wake_at)>Date.now()&&Date.parse(d.wake_at)<Date.now()+3600000" "  and says when it goes on"
tick 1 workflows.run; look "$SW"; is "${WF[dur]}" "r.status==='waiting'" "  not before that"
look "$SPAST"; is "${WF[date]}" "r.status==='completed'" "a date in the past goes on at once"
look "$SFUT"; is "${WF[date]}" "r.status==='waiting'&&Math.abs(Date.parse(r.wake)-Date.parse('${FUTURE}T00:00:00Z'))<=15*36e5" "a date ahead waits until that day begins"
call A POST "/workflow-instances/$(run_id "${WF[date]}")/cancel" ""; expect 200 "  and is cancelled"
look "$SNONE"; is "${WF[date]}" "r.status==='failed'&&r.error==='wait_date_invalid'" "no date stops the run"
runs_get A "$(run_id "${WF[date]}")"; truthy "d.error==='rule_failed'" "  told as a rule that failed"
look "$SG"; is "${WF[graded]}" "r.status==='waiting'&&!r.wake" "waits for the grade"
call A PUT "/submissions/$SG/grading" "{\"questions\":{\"${Q[graded.why]}\":{\"points\":1}}}"; expect 200 "A grades it"
settle; look "$SG"; is "${WF[graded]}" "r.status==='completed'" "and it goes on"
look "$SE"; ET=$(task_id "${WF[early]}" do)
call A PUT "/submissions/$SE/grading" "{\"questions\":{\"${Q[early.why]}\":{\"points\":1}}}"; expect 200 "A grades one before it comes to its wait"
settle; decide doer "$ET" done early1; expect 200 "the step before the wait is done"
settle; look "$SE"; is "${WF[early]}" "r.status==='completed'" "the wait sees the grade that came before it, and goes on at once"
look "$SR"; is "${WF[reviewed]}" "r.status==='waiting'" "waits for the review"
call A PUT "/submissions/$SR/review" '{"status":"in_review"}'; expect 200 "A starts the review"
settle; look "$SR"; is "${WF[reviewed]}" "r.status==='waiting'" "in review isn't reviewed yet"
call A PUT "/submissions/$SR/review" '{"status":"approved"}'; expect 200 "A approves it"
settle; look "$SR"; is "${WF[reviewed]}" "r.status==='completed'" "and it goes on"

echo "stuck: late"
look "$SL"; RL=$(run_id "${WF[late]}")
same "$(stuck_of A "$RL")" "" "a run that waits for its time isn't stuck"
same "$(db_ rewind "$RL" 20)" 1 "its time is moved 20 minutes into the past"
same "$(stuck_of A "$RL")" late "it is late"
settle; look "$SL"; is "${WF[late]}" "r.status==='completed'" "the next run of the job takes it on"

echo "the timeout"
look "$STO"; RTO=$(run_id "${WF[both]}")
same "$(db_ rewind "$RW" 1)$(db_ rewind "$RTO" 1)" 11 "the hour of both is over"
settle
look "$SW"; is "${WF[dur]}" "r.status==='completed'&&!r.wake" "after its hour the short wait went on"
look "$STO"; is "${WF[both]}" "r.status==='completed'&&r.outcome==='rejected'" "no grade in time: it leaves by the timeout"

echo "stuck: nobody"
tform nobody
flow nobody Nobody "$(line "${FORM[nobody]}" "$(task_step do "$(emp gone)")")"
respond sender nobody; SN=$SUB; settle
look "$SN"; RN=$(run_id "${WF[nobody]}")
same "$(stuck_of A "$RN")" "" "with somebody to do it, it isn't stuck"
call A PATCH "/employees/${ID[gone]}" '{"is_active":false}'; need 200 "who is asked is deactivated"
same "$(stuck_of A "$RN")" nobody "nobody is there to do it"
call A GET "/workflow-instances/stuck?limit=200"; truthy "d.items.every(i=>['failed','late','nobody'].includes(i.reason))" "every stuck run says why"; nowhere "$SECRET|$FAMILY" "  without a person or an answer"

# === sub-workflows =============================================================================

fi
if want sub; then
echo "sub-workflow: the outcome"
tform outcome
flow child Child "$(doc "[['t','trigger',{events:[]}],['c','condition',{branches:[{id:'big',label:'Big',when:{'>':[{var:'fields.amount'},3]}}]}],['ask','approval',{approvers:[{kind:'manager'}]}],['ok','end',{outcome:'approved'}],['no','end',{outcome:'rejected'}]]" \
  "[['t','next','c'],['c','big','ask'],['c','default','ok'],['ask','approved','ok'],['ask','rejected','no']]")"
flow outcome Outcome "$(doc "[['t','trigger',{form_id:${FORM[outcome]}}],$(sub_step s child ",inputs:{amount:{var:'q.days'}}"),['c','condition',{branches:[{id:'yes',label:'Yes',when:{'==':[{var:'decisions.s.outcome'},'approved']}}]}],['ok','end',{outcome:'approved'}],['no','end',{outcome:'rejected'}]]" \
  "[['t','next','s'],['s','next','c'],['c','yes','ok'],['c','default','no']]")"
respond sender outcome 5; SO=$SUB; settle
look "$SO"; is "${WF[child]}" "r.status==='waiting'&&r.fields.amount==5&&r.depth===1" "the child got its input and asks"
PO=$(run_id "${WF[outcome]}"); CO=$(run_id "${WF[child]}")
runs_get A "$PO"; truthy "d.status==='waiting'&&d.children.length===1&&d.children[0].id===$CO" "the parent waits, and names its child"
runs_get A "$CO"; truthy "d.parent_id===$PO" "  which names its parent"
call sender GET "/notifications?limit=100&locale=en"; BEFORE=$(get "d.items.filter(n=>n.template.startsWith('workflow.')&&/approved|rejected/.test(n.template)).length")
decide lead "$(task_id "${WF[child]}" ask)" rejected out1 "No"; expect 200 "the manager rejects in the child"
settle; look "$SO"
is "${WF[child]}" "r.status==='completed'&&r.outcome==='rejected'" "the child ends"
is "${WF[outcome]}" "r.status==='completed'&&r.outcome==='rejected'&&r.log.some(e=>e.node==='c')" "the parent's condition read the child's outcome"
call sender GET "/notifications?limit=100&locale=en"; same "$(get "d.items.filter(n=>n.template.startsWith('workflow.')&&/approved|rejected/.test(n.template)).length")" "$((BEFORE + 1))" "the sender is told once, by the parent and not by the child"

echo "sub-workflow: twice, and a replayed event"
tform twice
flow quick Quick "$(line -)"
flow twice Twice "$(line "${FORM[twice]}" "$(sub_step a quick)" "$(sub_step b quick)")"
respond sender twice; ST=$SUB; settle
look "$ST"; is "${WF[quick]}" "all.length===2&&all.every(x=>x.status==='completed'&&x.parent===all[0].parent)" "one response has two runs of the same child: the index is for first runs only"
is "${WF[twice]}" "all.length===1&&r.status==='completed'" "and one of the parent"
same "$(db_ replay "$ST")" 1 "the response's event is handed out again"
settle; look "$ST"; same "$(echo "$LOOK" | js d.length)" 3 "no second run for the same response, and no new child"

echo "sub-workflow: a child that fails"
tform childfail
flow asks_boss "Asks boss" "$(line - "$(manager_ok ask)")"
flow childfail Childfail "$(line "${FORM[childfail]}" "$(sub_step s asks_boss)")"
respond orphan2 childfail; SF=$SUB; settle
look "$SF"; is "${WF[asks_boss]}" "r.status==='failed'&&r.error==='no_approver'" "the child fails"
is "${WF[childfail]}" "r.status==='waiting'" "  and the parent waits"
CF=$(run_id "${WF[asks_boss]}")
call A PATCH "/employees/${ID[orphan2]}" "{\"manager_id\":${ID[lead]}}"; need 200 "the sender gets a manager"
call A POST "/workflow-instances/$CF/retry" ""; expect 200 "the child is retried"
settle; look "$SF"; decide lead "$(task_id "${WF[asks_boss]}" ask)" approved cf1; expect 200 "the manager approves"
settle; look "$SF"; is "${WF[childfail]}" "r.status==='completed'&&all.length===1" "the parent goes on, with the same child"
is "${WF[asks_boss]}" "all.length===1&&r.status==='completed'" "  which completed"

echo "sub-workflow: a cycle"
flow x Xx "$(line -)"
flow y Yy "$(line - "$(sub_step s x)")"
call A GET "/workflows/${WF[x]}"; need 200 "the first workflow"
call A PATCH "/workflows/${WF[x]}" "{\"document\":$(line - "$(sub_step s y)")}" -H "If-Match: $(get d.draft_etag)"; expect 200 "a draft that closes a cycle is saved"
call A POST "/workflows/${WF[x]}/publish" "" -H "If-Match: $(get d.draft_etag)"; refused 422 workflows.not_publishable "but not published"
truthy "d.detail.some(i=>i.code==='workflow_checks.workflow_cycle'&&i.node_id==='s')" "  because it would start itself"

# === form steps ================================================================================

fi
if want form; then
echo "a form step: answer, and a condition that reads it"
form answer "[{\"key\":\"verdict\",\"question\":\"Verdict\",\"type\":\"single_choice\",\"options\":[\"Yes\",\"No\"],\"is_required\":true,\"order\":0},{\"key\":\"branch\",\"question\":\"Branch\",\"type\":\"lookup\",\"order\":1,\"config\":{\"source\":\"branch\"}}]" ",\"assigned_to_units\":[$ELSE]"
PICK="/forms/${FORM[answer]}/lookup-options/${Q[answer.branch]}"
form_flow() { # form_flow KEY NAME ASSIGNEE FORM_KEY [MORE]: trigger -> the form -> Yes: approved, else rejected
  tform "$1"
  flow "$1" "$2" "$(doc "[['t','trigger',{form_id:${FORM[$1]}}],['f','form',{form_id:${FORM[$4]},assignee:$3${5:-}}],['c','condition',{branches:[{id:'yes',label:'Yes',when:{'==':[{var:'forms.f.verdict'},'Yes']}}]}],['ok','end',{outcome:'approved'}],['no','end',{outcome:'rejected'}]]" \
    "[['t','next','f'],['f','next','c'],['c','yes','ok'],['c','default','no']]")"
}
form_task() { respond sender "$1"; SUBF=$SUB; settle; look "$SUBF"; FT=$(task_id "${WF[$1]}" f); }
# fill JAR VERDICT: saves a draft of attempt ANSWER and sends it
fill() {
  call "$1" PATCH "/submissions/$ANSWER/draft" "{\"answers\":{\"${Q[answer.verdict]}\":\"$2\"}}"; expect 200 "$1 saves a draft"
  call "$1" POST "/submissions/$ANSWER/submit" "{\"answers\":{\"${Q[answer.verdict]}\":\"$2\"}}"; expect 200 "$1 sends it"
}
begin() { call "$1" POST "/workflow-tasks/$2/answer" ""; expect 200 "$1 begins the form"; ANSWER=$(get d.submission_id); [[ "$ANSWER" =~ ^[0-9]+$ ]] || stop "no attempt :: $BODY"; }

form_flow f1 Filling "$(emp doer)" answer
form_task f1
call doer GET "/workflow-tasks/$FT"; expect 200 "who is asked reads the task"
truthy "d.kind==='form'&&d.can_answer===true&&d.can_decide===false&&d.form_step.form_id===${FORM[answer]}&&d.answer_submission_id===null" "  a form to fill in, not to decide"
call doer POST "/workflow-tasks/$FT/decide" "{\"outcome\":\"done\",\"decision_key\":\"no-$S-1\"}"; refused 422 workflow_tasks.wrong_outcome "it can't be decided"
call doer GET "$PICK"; refused 403 submissions.not_your_unit "a form of another unit: no pickers before they begin"
call doer POST /submissions/start "{\"form_id\":${FORM[answer]}}"; refused 403 submissions.not_your_unit "nor a response outside the task"
begin doer "$FT"
call doer GET "$PICK"; expect 200 "while they answer it, its pickers work"; truthy "Array.isArray(d)&&d.length>0" "  and offer the branches"
call other GET "$PICK"; refused 403 submissions.not_your_unit "for nobody else"
fill doer Yes
call doer GET "$PICK"; refused 403 submissions.not_your_unit "once sent, no more pickers"
call doer GET "/workflow-tasks/$FT"; truthy "d.can_answer===false&&d.answer_submission_id===$ANSWER" "sent: nothing more to answer"
call doer POST "/workflow-tasks/$FT/answer" ""; refused 409 workflow_tasks.already_answered "nor to begin again"
settle; look "$SUBF"
is "${WF[f1]}" "r.status==='completed'&&r.outcome==='approved'&&r.tasks.at(-1).status==='done'" "the answer Yes approves: the condition read it"
is "${WF[f1]}" "r.log.some(e=>e.action==='workflow.task_answered'&&e.actor===null)" "  answered, with no actor in the log"

echo "a form for a role that nobody has taken"
form plain '[{"key":"verdict","question":"Verdict","type":"single_choice","options":["Yes","No"],"is_required":true,"order":0}]'
form_flow f2 Pooled "{kind:'role',role_id:$HR,unit_id:$SHOP}" plain
form_task f2
for who in hr1 hr2; do call $who GET "/workflow-tasks/$FT"; truthy "d.can_claim===true&&d.can_answer===true&&d.assignee===null" "$who may take it or answer it"; done
call other POST "/workflow-tasks/$FT/answer" ""; refused 404 workflow_tasks.not_found "somebody without the role can't"
begin hr1 "$FT"
call hr2 POST "/workflow-tasks/$FT/answer" ""; refused 409 workflow_tasks.already_claimed "and now it is hr1's"
call hr1 PATCH "/submissions/$ANSWER/draft" "{\"answers\":{\"${Q[plain.verdict]}\":\"No\"}}"; expect 200 "hr1 saves"
call hr1 POST "/submissions/$ANSWER/submit" "{\"answers\":{\"${Q[plain.verdict]}\":\"No\"}}"; expect 200 "and sends"
settle; look "$SUBF"; is "${WF[f2]}" "r.status==='completed'&&r.outcome==='rejected'&&r.tasks.at(-1).assignee===${ID[hr1]}" "No rejects"

echo "a form given to somebody else"
form_flow f3 Moved "$(emp doer)" answer
form_task f3; begin doer "$FT"; OLD=$ANSWER
call A POST "/workflow-tasks/$FT/reassign" "{\"employee_id\":${ID[other]}}"; expect 200 "the admin gives it to somebody else"
call doer GET "$PICK"; refused 403 submissions.not_your_unit "the first loses the pickers"
call doer POST "/workflow-tasks/$FT/answer" ""; refused 404 workflow_tasks.not_found "and the task"
look "$SUBF"; is "${WF[f3]}" "r.tasks.at(-1).answer===null" "their attempt is no longer the task's"
call doer POST "/submissions/$OLD/submit" "{\"answers\":{\"${Q[answer.verdict]}\":\"Yes\"}}"
settle; look "$SUBF"; is "${WF[f3]}" "r.status==='waiting'&&r.tasks.at(-1).status==='open'" "what the first sends now answers nothing"
begin other "$FT"; [ "$ANSWER" != "$OLD" ] && pass "the new one has an attempt of their own" || bad "the new one got the first one's attempt"
fill other Yes; settle; look "$SUBF"; is "${WF[f3]}" "r.status==='completed'" "and it goes on"

echo "a deadline that passes after the form was sent"
form_flow f4 Deadlined "$(emp doer)" plain ",deadline:{amount:8,unit:'hours',clock:'calendar',remind_at_percent:null,escalation:{kind:'reassign',to:{kind:'unit_head',of:'requester'}}}"
form_task f4; begin doer "$FT"
call doer POST "/submissions/$ANSWER/submit" "{\"answers\":{\"${Q[plain.verdict]}\":\"Yes\"}}"; expect 200 "sent in time, before the job heard of it"
pass_time deadline "$SUBF"
tick 1 workflows.deadlines
look "$SUBF"; is "${WF[f4]}" "r.tasks.at(-1).assignee===${ID[doer]}&&!r.log.some(e=>/task_reassigned|deadline_passed/.test(e.action))" "the deadline does nothing to a form already sent"
call head GET "/notifications?limit=50"; truthy "!d.items.some(n=>n.template==='workflow.escalated_to_you')" "  and nobody is told it was late"
settle; look "$SUBF"; is "${WF[f4]}" "r.status==='completed'&&r.tasks.at(-1).status==='done'" "the answer counts"

echo "a form answered after the run ended"
form_flow f5 Ended "$(emp doer)" plain
form_task f5; begin doer "$FT"; RE=$(run_id "${WF[f5]}")
call A POST "/workflow-instances/$RE/cancel" ""; expect 200 "the run is cancelled while the form is open"
call doer POST "/workflow-tasks/$FT/answer" ""; refused 409 workflow_tasks.closed "no more beginning"
call doer POST "/submissions/$ANSWER/submit" "{\"answers\":{\"${Q[plain.verdict]}\":\"Yes\"}}"; expect 200 "the response itself can still be sent"
settle; look "$SUBF"; is "${WF[f5]}" "r.status==='cancelled'&&r.tasks.at(-1).status==='cancelled'" "nothing comes of it"
clean "$RE"

# === races =====================================================================================

cat > "$TMP/engine.py" <<'PYEOF'
import os
import sys
import time

sys.path.insert(0, os.getcwd())
import models  # noqa: E402,F401
from modules.workflows import engine  # noqa: E402

instance, organisation, hold = int(sys.argv[1]), int(sys.argv[2]), float(sys.argv[3])
if hold:
    real = engine.EXECUTORS["task"]

    def held(step):
        result = real(step)
        step.db.flush()  # written, not committed
        print("HOLDING", flush=True)
        time.sleep(hold)
        return result

    engine.EXECUTORS["task"] = held
    print("RAN", engine.run([(instance, organisation)]), flush=True)
else:
    print("READY", flush=True)
    time.sleep(max(0, float(sys.argv[4]) - time.time()))  # both begin together
    print("RAN", engine.run([(instance, organisation)]), flush=True)
PYEOF
# started FORM_KEY: a response whose run is made and not yet run
started() {
  respond sender "$1"; local i
  for i in 1 2 3 4; do
    db_ again > /dev/null; tick 1 events.relay; look "$SUB"
    [ "$(echo "$LOOK" | js d.length)" -gt 0 ] && return 0; sleep 2
  done
  stop "no run for response $SUB"
}

echo "a cancel while the engine is in a step"
tform race
flow race Race "$(line "${FORM[race]}" "$(task_step do "$(emp doer)" ",deadline:{amount:2,unit:'days',clock:'calendar'}")")"
started race; SX=$SUB; RX=$(run_id "${WF[race]}")
: > "$TMP/race.log"
api_py "$TMP/engine.py" "$RX" "$A_ORG" 2 > "$TMP/race.log" 2>&1 & ENGINE_PID=$!
seen "$TMP/race.log" '^HOLDING' 60 || stop "the engine didn't get to the step :: $(tail -3 "$TMP/race.log" | head -c 300)"
call A POST "/workflow-instances/$RX/cancel" ""; expect 200 "cancelled while the step was being written"
wait "$ENGINE_PID"
look "$SX"; is "${WF[race]}" "r.status==='cancelled'" "it stays cancelled"
clean "$RX"

echo "two engines at once"
tform twin
flow twin Twins "$(doc "[['t','trigger',{form_id:${FORM[twin]}}],['c','condition',{branches:[{id:'big',label:'Big',when:{'>':[{var:'q.days'},3]}}]}],['act','action',{run:{action:'submission.set_review_status',status:'approved'}}],['ok','end',{}]]" \
  "[['t','next','c'],['c','big','act'],['c','default','ok'],['act','next','ok']]")"
started twin; SY=$SUB; RY=$(run_id "${WF[twin]}")
AT=$(node -e 'console.log(Date.now()/1000+20)')
together "api_py '$TMP/engine.py' $RY $A_ORG 0 $AT > '$TMP/twin1.log' 2>&1" "api_py '$TMP/engine.py' $RY $A_ORG 0 $AT > '$TMP/twin2.log' 2>&1"
settle; look "$SY"
is "${WF[twin]}" "r.status==='completed'&&r.log.filter(e=>e.action==='workflow.step').map(e=>e.node).join()==='c,act,ok'&&r.log.filter(e=>e.action==='workflow.instance_finished').length===1" "each step once, finished once"

echo "two retries at once"
look "$S2"
again_() { call A POST "/workflow-instances/$R2/retry" ""; echo "$CODE $(get "d.error||''")" > "$TMP/retry.$1"; }
together "again_ 1" "again_ 2"
same "$(cat "$TMP/retry.1" "$TMP/retry.2" | sort | tr '\n' ' ')" "200  409 workflow_instances.not_failed " "one retries it, the other is told it isn't failed"
settle; look "$S2"; is "${WF[stuck]}" "r.log.filter(e=>e.action==='workflow.instance_retried').length===1" "retried once"

# === leaks =====================================================================================

echo "leaks: B, nobody, no permission, part of the permission"
call A GET "/workflow-instances?limit=1"; need 200 "A's runs"; ANY=$(get d.items[0].id)
form_flow f6 Leaked "$(emp doer)" plain
form_task f6; RF=$(run_id "${WF[f6]}")
# endpoint METHOD PATH: how every caller who may not is answered
endpoints=("GET /workflow-instances/$RF" "POST /workflow-instances/$RF/cancel" "POST /workflow-instances/$RF/retry")
call B GET "/workflow-instances?limit=200"; expect 200 "B lists its runs"; truthy "d.total===0&&d.items.length===0" "  none of A's"
call B GET "/workflow-instances?workflow_id=${WF[f6]}"; truthy "d.total===0" "  nor by A's workflow id"
call B GET "/workflow-instances/stuck?limit=200"; expect 200 "B's stuck runs"; truthy "d.total===0" "  none of A's"
for one in "${endpoints[@]}"; do read -r method path <<< "$one"
  call B "$method" "$path"; refused 404 workflows.instance_not_found "B: $method $path"
done
call B POST "/workflow-tasks/$FT/answer" ""; refused 404 workflow_tasks.not_found "B begins A's form"
for one in "GET /workflow-instances" "GET /workflow-instances/stuck" "${endpoints[@]}" "POST /workflow-tasks/$FT/answer"; do read -r method path <<< "$one"
  call - "$method" "$path"; expect 401 "nobody signed in: $method $path"
done
for one in "GET /workflow-instances" "GET /workflow-instances/stuck" "${endpoints[@]}"; do read -r method path <<< "$one"
  call other "$method" "$path"; expect 403 "without any permission: $method $path"
  call pubonly "$method" "$path"; expect 403 "workflows:publish alone: $method $path"
done
call watcher GET "/workflow-instances"; expect 200 "workflows:read lists the runs"
call watcher GET "/workflow-instances/stuck"; expect 200 "and the stuck ones"
call watcher GET "/workflow-instances/$RF"; expect 200 "and reads one"; truthy "d.can_cancel===false&&d.can_retry===false" "  with nothing to do"; nowhere "$SECRET|$FAMILY" "  without a person or an answer"
call watcher POST "/workflow-instances/$RF/cancel" ""; expect 403 "but can't cancel"
call watcher POST "/workflow-instances/$R2/retry" ""; expect 403 "nor retry"
for who in other watcher pubonly publisher sender lead A; do
  call $who POST "/workflow-tasks/$FT/answer" ""; refused 404 workflow_tasks.not_found "$who begins a form that isn't theirs"
done
look "$SUBF"; is "${WF[f6]}" "r.status==='waiting'&&r.tasks.at(-1).answer===null" "and nothing changed"
call publisher GET "/workflow-instances/$RF"; truthy "d.can_cancel===true" "read and publish may cancel"

echo "leaks: who the response is about"
form about "$TRIGGER_FIELDS" ',"settings":{"subject":{"employee":"optional","unit":"off"}}'
flow about About "$(line "${FORM[about]}" "$(manager_ok ask)")"
flow about_wait Aboutwait "$(line "${FORM[about]}" "['w','wait',{duration:{amount:1,unit:'days'}}]")"
respond orphan3 about 5 "" "${ID[about]}"; SA=$SUB; settle
look "$SA"; is "${WF[about]}" "r.status==='failed'" "a run about an admin failed"
RA=$(run_id "${WF[about]}"); RAW=$(run_id "${WF[about_wait]}")
same "$(alerts about About)" 0 "the admin it is about isn't told that it stopped"
# an admin reviews every response, also one about themselves. Somebody who only
# looks after the workflows doesn't
respond orphan3 about 5 "" "${ID[publisher]}"; SA=$SUB; settle
look "$SA"; RA=$(run_id "${WF[about]}"); RAW=$(run_id "${WF[about_wait]}")
for one in "$RA" "$RAW"; do
  call publisher GET "/workflow-instances/$one"; refused 404 workflows.instance_not_found "they read run $one"
  call publisher POST "/workflow-instances/$one/cancel" ""; refused 404 workflows.instance_not_found "and cancel it"
  call publisher POST "/workflow-instances/$one/retry" ""; refused 404 workflows.instance_not_found "and retry it"
done
for path in "/workflow-instances?limit=200" "/workflow-instances/stuck?limit=200"; do
  call publisher GET "$path"; truthy "!d.items.some(i=>[$RA,$RAW].includes(i.id)||[$SA].includes(i.submission_id))" "  not in their $path"
done
call A GET "/workflow-instances/$RA"; expect 200 "another admin reads it"

echo "leaks: a form made anonymous later"
tform mask; tform tied; tform raced
flow mask_wait Maskwait "$(line "${FORM[mask]}" "['w','wait',{duration:{amount:1,unit:'days'}}]")"
flow tied Tied "$(line "${FORM[tied]}" "['f','form',{form_id:${FORM[plain]},assignee:{kind:'requester'},instructions:'Say it'}]")"
flow raced Raced "$(line "${FORM[raced]}" "['f','form',{form_id:${FORM[plain]},assignee:{kind:'requester'}}]")"
respond sender mask; SM=$SUB; respond sender tied; ST=$SUB; settle
look "$SM"; MW=$(run_id "${WF[mask_wait]}")
runs_get A "$MW"; truthy "d.step.node_id==='w'&&d.wake_at" "while named: the step and when it goes on"
call A PATCH "/forms/${FORM[mask]}" '{"settings":{"anonymous":true}}'; need 200 "a form with no form step is made anonymous"
DAY="x=>x===null||/T00:00:00(\.0+)?(Z|\+00:00)$/.test(x)"
runs_get A "$MW"; expect 200 "its run, after"
truthy "d.step.node_id===''&&d.step.title===''&&d.step.type===null&&d.open_tasks===0&&d.steps_done===0&&d.wake_at===null" "  no step, no tasks, no wake time"
truthy "[d.updated_at,d.finished_at].every($DAY)" "  only the day"
nowhere "wd_sender|sender $FAMILY" "  and not who sent it"
call A GET "/workflow-instances?limit=200"; truthy "d.items.filter(i=>i.id===$MW).every(i=>i.step.node_id===''&&i.wake_at===null)" "nor in the list"
look "$ST"; [ -n "$(task_id "${WF[tied]}" f)" ] || stop "no form task"
call A PATCH "/forms/${FORM[tied]}" '{"settings":{"anonymous":true}}'; refused 409 forms.anonymous_after_form_step "a form step hangs on it: it can't be made anonymous"
call A PATCH "/forms/${FORM[tied]}" '{"description":"Still saved"}'; expect 200 "  anything else is saved"
call A PATCH "/forms/${FORM[plain]}" '{"settings":{"anonymous":true}}'; refused 409 forms.anonymous_after_form_step "nor can the form that was filled in as a step"
echo "a form made anonymous while its form step starts"
started raced; RC=$(run_id "${WF[raced]}")
(cd "$API_DIR" && PYTHONUTF8=1 "$PY" "$TMP/engine.py" "$RC" "$A_ORG" 0 "$(node -e 'console.log(Date.now()/1000+12)')" > "$TMP/raced.log" 2>&1) & RACER=$!
for i in $(seq 1 60); do grep -q READY "$TMP/raced.log" 2>/dev/null && break; sleep 0.2; done
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  call A PATCH "/forms/${FORM[raced]}" "{\"settings\":{\"anonymous\":true}}"; RACED=$CODE
  [ "$RACED" = 200 ] || break; kill -0 "$RACER" 2>/dev/null || break
  call A PATCH "/forms/${FORM[raced]}" "{\"settings\":{\"anonymous\":false}}"
done
wait "$RACER"; look "$SUB"
call A GET "/forms/${FORM[raced]}"; ANON=$(get "!!(d.settings&&d.settings.anonymous)")
is "${WF[raced]}" "!($ANON&&r.tasks.some(t=>t.status==='open'))" "never both: anonymous, and a form step that is open"

call A GET "/notifications?limit=100&locale=en"; nowhere "$SECRET" "no answer is in the admin's messages"
fi
finish
