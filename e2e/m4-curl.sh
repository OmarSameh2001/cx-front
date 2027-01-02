#!/usr/bin/env bash
# Release 2 (E4.10, T4.10.1) with plain curl, against an API signed in as cx_app
# and cx_system: three scenarios from the form to the dashboard. Needs the
# 6b7c8d9e0f1a migration.
#
# Two organisations. In A a north and a south branch, each with a manager, and
# finance in an office of its own.
#   leave       read from a table, simulated first (which writes nothing), the
#               manager's task goes to a delegate, and a sub-workflow books the days
#               in a table
#   expense     the template (E4.5): the manager, then finance; one is refused
#   evaluation  the corrective-action template (E3.9): a low score of somebody in the
#               south gives a task to their manager, a high one none
#   dashboards  one made of all of it, shared, linked, sent as a snapshot, asked for
#               as a file; and the ready-made ones of every form and workflow
#   gate G4     every chart of every dashboard, as the north's manager: the same
#               numbers as an admin filtered to the north, nothing filtered to the
#               south, and only the north's records behind it
#   isolation   B on everything of A's
#
# Writes: the two organisations of the isolation fixture (tag m4rel) and everything
# in them, removed at the end, also when the script fails (KEEP=1 keeps them).
#   Usage: bash e2e/m4-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/m4-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
PORT="${PORT:-8058}"
PORT2="${PORT2:-8059}"
TPORT="${MOCK_TEAMS_PORT:-9424}"
export ACCESS_TOKEN_EXPIRE_MINUTES=120  # a run is longer than the 15 minutes of a sign-in
SELF=m4-curl.sh TAG="${TAG:-m4rel}" NET="${NET:-244}" SLACK="" PHONES=""
HERE_TAB="$(cd "$(dirname "$0")" && pwd)"

# before anything is written: the lib only knows of older migrations
if [ "${1:-}" != remove ]; then
  API_DIR_TAB="$HERE_TAB/../../cx-api"
  PY_TAB="${E2E_API_PYTHON:-$API_DIR_TAB/venv/Scripts/python.exe}"
  [ -x "$PY_TAB" ] || PY_TAB="$API_DIR_TAB/venv/bin/python"
  MIGRATED="$( (cd "$API_DIR_TAB" && PYTHONUTF8=1 "$PY_TAB" -c "
from sqlalchemy import text
from db import system_engine
with system_engine.connect() as c:
    print(c.execute(text('''select to_regclass('public.dashboard_snapshots') is not null
      and to_regclass('public.dashboard_links') is not null''')).scalar())") 2>/dev/null | tr -d '\r' | tail -1)"
  [ "$MIGRATED" = True ] || { echo "setup failed: the 6b7c8d9e0f1a migration (E4.9) isn't applied to this database, or it didn't answer. Nothing was written"; exit 2; }
fi

# the fixture, the helpers, the clean-up
# shellcheck source=workflow-deadlines-lib.sh
. "$HERE_TAB/workflow-deadlines-lib.sh" || exit 2
unset SUB; SUB=""   # here one response at a time
export LOGINS_PER_MINUTE_PER_IP=1000   # everybody signs in from this one address
export PUBLIC_FORM_LOADS_PER_MINUTE_PER_IP=1000 PUBLIC_SUBMITS_PER_MINUTE_PER_IP=1000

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

cat > "$TMP/tables_api.py" <<'PYEOF'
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
(cd "$API_DIR" && PYTHONUTF8=1 exec "$PY" "$TMP/tables_api.py" "$PORT" "$A_ORG" "$B_ORG" > "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90 "$TMP/api.log"

# --- the database, only in these two organisations -------------------------------------------

cat > "$TMP/tables_db.py" <<'PYEOF'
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
    elif what == "rows":  # of a table, as they are stored
        print(json.dumps(run("""
            select coalesce(json_agg(json_build_object('id', r.id, 'data', r.data, 'created_by', r.created_by,
              'updated_by', r.updated_by, 'created_at', r.created_at at time zone 'utc',
              'updated_at', r.updated_at at time zone 'utc') order by r.id), '[]')
            from data_table_rows r where r.organisation_id in :orgs and r.table_id = :t""", t=int(rest[0])).scalar_one()))
    elif what == "kept":  # what is still known of these responses' rows
        print(run("select count(*) from workflow_sources where organisation_id in :orgs and submission_id = any(:s)",
                  s=[int(x) for x in rest]).scalar_one())
    elif what == "again_at":  # as if the run stood at this node once more
        print(run("update workflow_instances set status = 'running', current_node_id = :n, finished_at = null, outcome = null, "
                  "attempts = 0, available_at = now() where id = :i and organisation_id in :orgs", i=int(rest[0]), n=rest[1]).rowcount)
    elif what == "age":  # these responses are 400 days old
        print(run("update submissions set submitted_at = now() - interval '400 days', started_at = now() - interval '400 days' "
                  "where id = any(:s) and organisation_id in :orgs", s=[int(x) for x in rest]).rowcount)
    elif what == "logged":  # how often a text is in the history of these organisations
        print(run("select count(*) from audit_events where organisation_id in :orgs and (data::text like :x or changes::text like :x) "
                  "and (entity_type = 'workflow_instance' or action like 'data_table.rows%')", x=f"%{rest[0]}%").scalar_one())
    db.commit()
PYEOF
db_() { api_py "$TMP/tables_db.py" "$TAG" "$A_ORG" "$B_ORG" "$@" 2>>"$TMP/state.log" | tr -d '\r' | tail -1; }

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

cat > "$TMP/engine.py" <<'PYEOF'
import os
import sys
import time

sys.path.insert(0, os.getcwd())
import models  # noqa: E402,F401
from modules.workflows import engine  # noqa: E402

instance, organisation = int(sys.argv[1]), int(sys.argv[2])
print("READY", flush=True)
time.sleep(max(0, float(sys.argv[3]) - time.time()))  # all begin together
print("RAN", engine.run([(instance, organisation)]), flush=True)
PYEOF

# started JAR FORM_KEY [DAYS]: a response whose run is made and not yet run
started() {
  respond "$@"; local i
  for i in 1 2 3 4; do
    db_ again > /dev/null; tick 1 events.relay; look "$SUB"
    [ "$(echo "$LOOK" | js d.length)" -gt 0 ] && return 0; sleep 2
  done
  stop "no run for response $SUB"
}
# retention ORG: its job, as the daily one runs it for an organisation
retention() {
  api_py - "$1" <<'PYEOF' 2>>"$TMP/state.log" | tr -d '\r' | tail -1
import json
import os
import sys
sys.path.insert(0, os.getcwd())
import models  # noqa: F401
from common.db_scope import organisation_scope
from db import system_session
from modules.retention import service
org = int(sys.argv[1])
with system_session() as db:
    with organisation_scope(db, org):
        print(json.dumps(service.apply_for_organisation(db, org).model_dump()))
PYEOF
}

# --- tables -----------------------------------------------------------------------------------

declare -A TB
table() { # table JAR KEY READ WRITE COLUMNS: TB[KEY]
  call "$1" POST /data-tables "{\"name\":\"$2 $S\",\"definition\":{\"columns\":[$5],\"access\":{\"read\":[$3],\"write\":[$4]}}}"; need 201 "$1's table $2"
  TB[$2]=$(get d.id)
}
add_row() { call A POST "/data-tables/${TB[$1]}/rows" "{\"data\":$2}"; need 201 "a row in $1"; ROW=$(get d.id); }
# rows KEY "JS of r, its rows" WHAT
rows() {
  ROWS="$(db_ rows "${TB[$1]}")"
  if [ "$(echo "$ROWS" | js "(r=>!!($2))(d)" 2>/dev/null)" = true ]; then pass "$3"; else bad "$3 :: $(echo "$ROWS" | head -c 500)"; fi
}
# act ID KIND TABLE_ID "MORE": an action on a table, as one of doc's nodes
act() { echo "['$1','action',{run:{action:'table.$2_row',table_id:$3$4}}]"; }
by() { echo ",match:{column:'$1',value:$2}"; }
WHY="{var:'q.why'}" DAYS="{var:'q.days'}"
# draft JAR NAME DOCUMENT: WID and ETAG. Saving is always free
draft() { call "$1" POST /workflows "{\"name\":\"$2 $S\",\"document\":$3}"; need 201 "$1's draft $2"; WID=$(get d.id); ETAG=$(get d.draft_etag); }
# blocked JAR CODE FIELD WHAT: publishing the draft is refused for that
blocked() {
  call "$1" POST "/workflows/$WID/publish" "" -H "If-Match: $ETAG"
  if [ "$CODE" = 422 ] && [ "$(get "d.error==='workflows.not_publishable'&&d.detail.some(i=>i.code==='workflow_checks.$2'&&i.field==='$3')" 2>/dev/null)" = true ]; then pass "422 $2: $4"
  else bad "$CODE (wanted 422 $2 at $3) $4 :: $(echo "$BODY" | head -c 400)"; fi
}

# === people, tables and forms =====================================================================

echo "setup"
call A GET /roles/permissions; need 200 "the permissions"; printf '%s' "$BODY" > "$TMP/permissions"
make_role Manager "submissions:read dashboards:read workflows:read data_tables:read"; MANAGER=$ROLE
make_role Finance ""; FINANCE=$ROLE
unit North; NORTH=$UNIT_ID; unit South; SOUTH=$UNIT_ID; unit Office; OFFICE=$UNIT_ID
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in again"
person boss "$NORTH" ",\"role_id\":$MANAGER"; person lead "$SOUTH" ",\"role_id\":$MANAGER"
person stand "$NORTH"; person fin "$OFFICE" ",\"role_id\":$FINANCE"
person sender "$NORTH" ",\"manager_id\":${ID[boss]}"; person worker "$SOUTH" ",\"manager_id\":${ID[lead]}"
table A staff "" "" '{"key":"name","type":"text","required":true},{"key":"left","type":"number"}'
table A booked "$MANAGER" "" '{"key":"who","type":"text"},{"key":"days","type":"number"}'
add_row staff '{"name":"Nora","left":9}'
TRIGGER_FIELDS='[{"key":"days","question":"Days","type":"number","order":0},{"key":"why","question":"Why","type":"text","order":1}]'
form leave "$TRIGGER_FIELDS"; form expense "$TRIGGER_FIELDS"
form visit '[{"key":"ok","question":"Was it clean?","type":"boolean","right_answer":"true","score_weight":1,"order":0}]' \
  ',"scoring":{"enabled":true},"settings":{"subject":{"employee":"optional","unit":"off"}}'
answer() { # answer JAR FORM ANSWERS_JSON [ABOUT]: SUB
  call "$1" POST /submissions/start "{\"form_id\":${FORM[$2]}${4:+,\"subject_employee_id\":$4}}"; need 201 "$1 starts $2"; SUB=$(get d.id)
  call "$1" POST "/submissions/$SUB/submit" "{\"answers\":$3}"; need 200 "$1 sends $2"; }
days() { printf '{"%s":%s,"%s":"%s"}' "${Q[$1.days]}" "$2" "${Q[$1.why]}" "$3"; }

# === the leave ==================================================================================

echo "the templates, filled in"
template() { # template KEY FORM ROLE: DOC, with what there is to choose filled in
  call A GET /workflows/templates "" -H 'Accept-Language: en'; need 200 "the templates"
  DOC="$(printf '%s' "$BODY" | node -e '
const [key, form, role] = process.argv.slice(1);
const { document, choose } = JSON.parse(require("fs").readFileSync(0, "utf8")).find((t) => t.key === key);
for (const { node_id, field, kind } of choose) {
  const path = field.split("."), last = path.pop();
  path.reduce((at, name) => at[name], document.nodes.find((n) => n.id === node_id))[last] = { form: +form, role: +role, unit: +process.argv[4] }[kind];
}
console.log(JSON.stringify(document));' "$1" "$2" "${3:-0}" "$OFFICE")"; [ "${DOC:0:1}" = "{" ] || stop "the template $1"; }
template expense "${FORM[expense]}" "$FINANCE"; flow expense Expense "$DOC"
template corrective_action "${FORM[visit]}"; flow visit "Follow up" "$DOC"

echo "a leave request, through tables, a sub-workflow and a delegate"
flow book Book "$(line - "$(act add insert "${TB[booked]}" ",values:{who:'Nora',days:1}")")"
flow leave Leave "$(doc "[['t','trigger',{form_id:${FORM[leave]}}],$(act find find "${TB[staff]}" "$(by name "'Nora'")"),
  ['c','condition',{branches:[{id:'enough',label:'Enough',when:{'<=':[$DAYS,{var:'rows.find.left'}]}}]}],
  $(manager_ok ask),$(sub_step booking book),['yes','end',{outcome:'approved'}],['no','end',{outcome:'rejected'}]]" \
  "[['t','next','find'],['find','next','c'],['c','enough','ask'],['c','default','no'],['ask','approved','booking'],['ask','rejected','no'],['booking','next','yes']]")"
call A POST "/workflows/${WF[leave]}/simulate" "{\"answers\":{\"days\":3,\"why\":\"x\"},\"requester_id\":${ID[sender]}}"; expect 200 "simulated"
truthy "d.outcome==='approved'&&['find','ask','booking'].every(n=>JSON.stringify(d.steps).includes('\"'+n+'\"'))" "  it goes by the table, the manager and the sub-workflow"
call A POST "/workflows/${WF[leave]}/simulate" "{\"answers\":{\"days\":30,\"why\":\"x\"},\"requester_id\":${ID[sender]}}"; truthy "d.outcome==='rejected'" "  too many days are refused"
call B POST "/workflows/${WF[leave]}/simulate" '{"answers":{}}'; refused 404 workflows.not_found "  B can't simulate it"
rows booked "r.length===0" "  and no row was written"
call A POST /delegations "{\"delegate_id\":${ID[stand]},\"employee_id\":${ID[boss]},\"ends_at\":\"$(date -u -d '+1 day' +%Y-%m-%dT%H:%M:%SZ)\",\"workflow_ids\":[${WF[leave]}]}"; expect 201 "the manager's leave tasks go to a delegate"
answer sender leave "$(days leave 3 "$SECRET")"; L1=$SUB; answer sender leave "$(days leave 30 "$SECRET")"; L2=$SUB; answer worker leave "$(days leave 2 "$SECRET")"; L3=$SUB
answer sender expense "$(days expense 120 "$SECRET")"; X1=$SUB; answer worker expense "$(days expense 80 "$SECRET")"; X2=$SUB
answer sender visit "{\"${Q[visit.ok]}\":false}" "${ID[worker]}"; V1=$SUB; answer sender visit "{\"${Q[visit.ok]}\":true}" "${ID[worker]}"; V2=$SUB; settle
look "$L2"; is "${WF[leave]}" "r.status==='completed'&&r.outcome==='rejected'&&r.tasks.length===0" "too many days: nobody is asked"
look "$L1"; T=$(task_id "${WF[leave]}" ask)
call stand GET "/workflow-tasks/$T"; expect 200 "the delegate opens the task"
call lead GET "/workflow-tasks/$T"; truthy '!d.can_decide' "another manager, who reads workflows, sees that it is there"; nowhere "$SECRET" "  without the answers"
call worker GET "/workflow-tasks/$T"; expect 404 "who doesn't read them sees nothing"
decide lead "$T" approved l-lead; expect 404 "nor decides it"
decide stand "$T" approved l-stand; expect 200 "the delegate approves it"
look "$L3"; T3=$(task_id "${WF[leave]}" ask); decide lead "$T3" approved l3; expect 200 "the south's manager approves theirs"
# === the templates ==================================================================================

echo "an expense, by the template"
look "$X1"; T=$(task_id "${WF[expense]}" manager); decide boss "$T" approved x1; expect 200 "the manager approves: that delegation isn't for expenses"
look "$X2"; T2=$(task_id "${WF[expense]}" manager); decide lead "$T2" rejected x2; refused 422 workflow_tasks.comment_required "the south's refuses, with no reason"
decide lead "$T2" rejected x2b "No receipt"; expect 200 "and with one"; settle
look "$X1"; T=$(task_id "${WF[expense]}" finance); decide boss "$T" approved x1f; expect 404 "the manager can't answer for finance"
decide fin "$T" approved x1f2; expect 200 "finance approves"; settle
look "$X1"; is "${WF[expense]}" "r.status==='completed'&&r.outcome==='approved'" "the first is approved"
look "$X2"; is "${WF[expense]}" "r.status==='completed'&&r.outcome==='rejected'&&r.tasks.length===1" "the second refused, and finance never asked"

echo "how the leave ended"
look "$L1"; is "${WF[leave]}" "r.status==='completed'&&r.outcome==='approved'" "the request is approved"
is "${WF[book]}" "r.status==='completed'" "and its sub-workflow ran"
rows booked "r.length===2&&r.every(x=>x.data.who==='Nora')" "which booked both"

echo "a branch evaluation"
look "$V1"; T=$(task_id "${WF[visit]}" follow_up); call lead GET "/workflow-tasks/$T"; expect 200 "a low score: a task for the manager of who is rated"
call worker GET "/workflow-tasks/$T"; expect 404 "  which that person can't open"
look "$V2"; same "$(of "${WF[visit]}" all.length)" 0 "a high score: nothing"

# === the dashboards ================================================================================

echo "a dashboard of all of it"
src() { case "$1" in form) printf '{"type":"form","form_id":%s}' "$2";; table) printf '{"type":"table","table_id":%s}' "$2";; *) printf '{"type":"%s","workflow_id":%s}' "$1" "$2";; esac; }
wid() { printf '{"id":"w%s","x":%s,"y":%s,"w":6,"h":4,"chart":{"type":"%s","title":"%s","query":{"source":%s,"measures":[%s],"dimensions":[%s]}}}' "$1" $((($1 % 2) * 6)) $(($1 / 2 * 4)) "$2" "T$1-$S" "$3" "$4" "$5"; }
N='{"name":"n","agg":"count"}'
call A POST /dashboards/measures "{\"name\":\"Mean days $S\",\"definition\":{\"source\":$(src form "${FORM[expense]}"),\"inputs\":[{\"name\":\"s\",\"agg\":\"sum\",\"field\":\"answers.days\"},{\"name\":\"c\",\"agg\":\"count\"}],\"formula\":{\"/\":[{\"var\":\"s\"},{\"var\":\"c\"}]}}}"; expect 201 "with a metric"; M=$(get d.id)
WIDGETS="$(wid 0 bar "$(src form "${FORM[leave]}")" "$N" '{"field":"unit"}'),$(wid 1 kpi "$(src form "${FORM[expense]}")" "{\"name\":\"m\",\"agg\":\"calculated\",\"measure_id\":$M}" ''),$(wid 2 bar "$(src form "${FORM[visit]}")" '{"name":"a","agg":"avg","field":"score"}' '{"field":"employee"}'),$(wid 3 pie "$(src workflow "${WF[expense]}")" "$N" '{"field":"run_outcome"}'),$(wid 4 stacked_bar "$(src workflow_tasks "${WF[expense]}")" "$N" '{"field":"step"},{"field":"task_outcome"}'),$(wid 5 table "$(src table "${TB[booked]}")" '{"name":"d","agg":"sum","field":"columns.days"}' '{"field":"columns.who"}')"
call A POST /dashboards "{\"name\":\"Release $S\",\"definition\":{\"widgets\":[$WIDGETS],\"filters\":[{\"id\":\"u\",\"dimension\":\"unit\"}]}}"; need 201 "a dashboard of forms, workflows, tasks and a table"; D=$(get d.id)
call boss GET "/dashboards/$D"; refused 404 dashboards.not_found "private: the managers can't open it"
call A GET "/dashboards/$D/sharing"; call A PUT "/dashboards/$D/sharing" "{\"visibility\":\"private\",\"shares\":[{\"kind\":\"role\",\"id\":$MANAGER}]}" -H "If-Match: $(get d.etag)"; expect 200 "shared with their role"

# G4: every chart of a dashboard, for the north's manager. What is compared is the
# rows, whatever their order
ask() { call "$1" POST /dashboards/query "{\"query\":$2,\"filters\":[${3:-}]}"; }
sorted() { js 'JSON.stringify((d.rows||["no rows"]).map(r=>JSON.stringify(r)).sort())' <<< "$BODY"; }
none() { js 'd.rows.every(r=>d.columns.filter(c=>c.kind==="measure").every(c=>!r[c.key]))' <<< "$BODY"; }
only() { printf '{"dimension":"unit","values":[%s]}' "$1"; }
gate() { # gate NAME DEFINITION_JSON
  local query kind n=0 wrong="" theirs
  while IFS=$'\t' read -r kind query; do
    [ -n "$query" ] || continue; n=$((n+1))
    ask boss "$query"; [ "$CODE" = 200 ] || { wrong+=" $n:$CODE"; continue; }
    theirs="$(sorted)"
    if [ "$kind" != table ]; then
      [ "$(get d.scope)" = units ] || wrong+=" $n:scope"
      ask A "$query" "$(only "$NORTH")"; [ "$(sorted)" = "$theirs" ] || wrong+=" $n:differs(${theirs:0:120} / $(sorted | head -c 120))"
      ask boss "$query" "$(only "$SOUTH")"; [ "$(none)" = true ] || wrong+=" $n:south"
    fi
    if [ "$kind" = form ]; then
      call boss POST /dashboards/records "{\"query\":$query,\"limit\":50}"
      [ "$CODE" = 200 ] && [ "$(get "d.items.every(i=>[$L1,$L2,$X1,$V1,$V2].includes(i.id))")" = true ] || wrong+=" $n:records"
    fi
    ask fin "$query"; [ "$CODE" = 403 ] || wrong+=" $n:fin=$CODE"
    ask B "$query"; case "$CODE" in 403|404|422) ;; *) wrong+=" $n:B=$CODE";; esac
  done <<< "$(js 'd.widgets.map(w=>w.chart.query.source.type+"\t"+JSON.stringify(w.chart.query)).join("\n")' <<< "$2" | tr -d '\r')"
  if [ "$n" -gt 0 ] && [ -z "$wrong" ]; then pass "$1: $n charts show the north's manager the north only"; else bad "$1: of $n charts,$wrong"; fi
}
echo "gate G4"
call boss GET "/dashboards/$D"; gate "the shared dashboard" "$(get 'JSON.stringify(d.definition)')"
for key in leave expense visit; do
  call boss GET "/dashboards/ready-made/${FORM[$key]}"; need 200 "the ready-made one of the form $key"; gate "the form $key" "$(get 'JSON.stringify(d.definition)')"
  call boss GET "/dashboards/ready-made/workflows/${WF[$key]}"; need 200 "the ready-made one of the workflow $key"; gate "the workflow $key" "$(get 'JSON.stringify(d.definition)')"
done
ask boss "{\"source\":$(src form "${FORM[expense]}"),\"measures\":[{\"name\":\"m\",\"agg\":\"calculated\",\"measure_id\":$M}]}"; same "$(get 'd.rows[0].m')" 120 "the metric, over the north's expenses"
ask A "{\"source\":$(src form "${FORM[expense]}"),\"measures\":[{\"name\":\"m\",\"agg\":\"calculated\",\"measure_id\":$M}]}"; same "$(get 'd.rows[0].m')" 100 "  and over all"

echo "a link, a file and a snapshot of it"
call A POST "/dashboards/$D/links" '{"days":1}'; expect 201 "a link"; LINK=$(get d.token); LID=$(get d.id)
call lead GET "/dashboards/shared/$LINK"; truthy "!d.can_edit&&d.definition.widgets.every(w=>!w.locked)" "the south's manager opens it"
call B GET "/dashboards/shared/$LINK"; refused 404 dashboards.link_not_found "B doesn't"
call fin GET "/dashboards/shared/$LINK"; expect 403 "nor finance, who has no dashboards"
call boss POST "/dashboards/$D/files" '{"format":"pdf"}'; refused 503 dashboards.files_off "no file where nothing can draw one"
call A POST "/dashboards/$D/schedules" "{\"frequency\":\"daily\",\"hour\":6,\"recipient_ids\":[${ID[boss]},${ID[lead]},${ID[fin]}]}"; expect 201 "sent to both managers, and to finance"; P=$(get d.id)
IDS="$(api_py - "$P" "$A_ORG" <<'PYEOF' 2>>"$TMP/state.log" | tr -d '\r' | tail -1
import json, os, sys
sys.path.insert(0, os.getcwd())
import models  # noqa: F401
from sqlalchemy import text
from db import system_session
from modules.dashboards import snapshots
schedule, org = int(sys.argv[1]), int(sys.argv[2])
with system_session() as db:
    db.execute(text("update dashboard_schedules set next_run_at = now() - interval '1 minute' where id = :i"), {"i": schedule})
    db.commit()
snapshots.start_all([(schedule, org)])
def taken(what):
    with system_session() as db:
        return dict(db.execute(text(f"select recipient_id, {what} from dashboard_snapshots where schedule_id = :i"), {"i": schedule}).tuples().all())
snapshots.take_all([(i, org) for i in taken("id").values()])
print(json.dumps({"id": taken("id"), "status": taken("status")}))
PYEOF
)"
snap() { js "d.$1[$2]" <<< "$IDS"; }
same "$(snap status "${ID[boss]}") $(snap status "${ID[lead]}") $(snap status "${ID[fin]}")" "done done skipped" "a snapshot for each manager, none for finance"
for who in "boss 120 2" "lead 80 1"; do read -r jar mean n <<< "$who"
  call "$jar" GET "/dashboards/snapshots/$(snap id "${ID[$jar]}")"; truthy "d.results.w1.rows[0].m===$mean&&d.results.w0.rows.reduce((a,r)=>a+r.n,0)===$n" "$jar's holds their own unit's numbers"; done
call lead GET "/dashboards/snapshots/$(snap id "${ID[boss]}")"; refused 404 dashboards.snapshot_not_found "and opens for nobody else"

# === the other organisation ==========================================================================

echo "what a snapshot goes by, and what ends it"
MINE="/dashboards/snapshots/$(snap id "${ID[boss]}")"
form hush "$TRIGGER_FIELDS" ',"settings":{"anonymous":true}'
call boss GET "$MINE"; truthy "d.definition.widgets.every(w=>!w.locked)&&JSON.stringify(d.results.w5.rows).includes('Nora')" "another form that is anonymous locks nothing"
same "$(db_ age "$L3")" 1 "a response is 400 days old, and booked days in the table"
call A PUT /retention/settings '{"retention_days":90,"retention_action":"delete"}'; expect 200 "A deletes answers after 90 days"
same "$(retention "$A_ORG" | js "d.responses_deleted")" 1 "the daily job deletes it"
call boss GET "$MINE"; refused 404 dashboards.snapshot_not_found "and the snapshots that held what it wrote"

echo "B on everything of A's"
while read -r method path body; do call B "$method" "$path" "$body"; case "$CODE$path" in 403*|404*|503*/files) pass "$CODE B: $method ${path//[0-9][0-9][0-9]*/N}";; *) bad "$CODE B: $method $path :: $(echo "$BODY" | head -c 200)";; esac; done <<LIST
GET /forms/${FORM[leave]}
GET /submissions/$L1
GET /results/forms/${FORM[leave]}/charts
GET /workflows/${WF[leave]}
GET /workflow-tasks/$T
GET /data-tables/${TB[booked]}
GET /dashboards/$D
GET /dashboards/$D/links
POST /dashboards/$D/links {"days":1}
DELETE /dashboards/$D/links/$LID
GET /dashboards/$D/schedules
DELETE /dashboards/$D/schedules/$P
POST /dashboards/$D/files {"format":"png"}
GET /dashboards/snapshots/$(snap id "${ID[boss]}")
GET /dashboards/ready-made/${FORM[leave]}
GET /dashboards/ready-made/workflows/${WF[leave]}
LIST
call B GET /dashboards; nowhere "Release $S" "nor is the dashboard in B's list"
finish
