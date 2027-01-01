#!/usr/bin/env bash
# Workflows and data tables (E4.3) with plain curl, against the real database
# and an API signed in as cx_app and cx_system. Needs the 2d3e4f5a6b7c
# migration: it stops without it, before it writes anything.
#
# Two organisations. In A, what is checked:
#   actions   insert, update, upsert and find, no match, several matches, a
#             value that doesn't fit, conditions and messages on a linked row,
#             what the log and the run page say of it
#   once      a step taken again, a replayed event, a response sent back and sent
#             again, two engines on one run, two simultaneous upserts
#   publish   refused without access to a table, to one it links to, or to one
#             that a workflow it starts uses
#   told      what a table has, in a run and the log, only to who reads it
#   changes   a table's usage, and the confirmation a change of it asks for
#   erasure   retention (anonymise, delete), a customer erased, a draft deleted,
#             a form deleted, what somebody wrote over since, a linked row
#   anonymous only the day, nobody's name, and the form stays as it is
# B asks for A's tables and workflows and names them in its own, and a
# colleague without access tries the same.
#
# Needs what workflow-e41-curl.sh needs, and runs like it: the API it starts
# takes the events and runs of these two organisations only. Ports: $PORT
# (default 8056), $PORT2 (8057), stand-in Teams $MOCK_TEAMS_PORT (9423), all
# stopped at the end.
# Writes: the two organisations of the isolation fixture (tag wftab) and
# everything in them, their event_outbox rows too, removed at the end, also when
# the script fails (KEEP=1 keeps them). Only the audit log keeps its entries.
#   Usage: bash e2e/workflow-tables-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/workflow-tables-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
PORT="${PORT:-8056}"
PORT2="${PORT2:-8057}"
TPORT="${MOCK_TEAMS_PORT:-9423}"
export ACCESS_TOKEN_EXPIRE_MINUTES=120  # a run is longer than the 15 minutes of a sign-in
SELF=workflow-tables-curl.sh TAG="${TAG:-wftab}" NET="${NET:-243}" SLACK="" PHONES=""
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
    print(c.execute(text('''select to_regclass('public.workflow_table_rows') is not null
      and to_regclass('public.workflow_sources') is not null''')).scalar())") 2>/dev/null | tr -d '\r' | tail -1)"
  [ "$MIGRATED" = True ] || { echo "setup failed: the 2d3e4f5a6b7c migration (E4.3) isn't applied to this database, or it didn't answer. Nothing was written"; exit 2; }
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

echo "setup: people and tables"
call A GET /roles/permissions; need 200 "the permissions"; printf '%s' "$BODY" > "$TMP/permissions"
make_role Author "workflows:read workflows:update workflows:publish data_tables:read forms:read"; AUTHOR=$ROLE
make_role Blind "workflows:read workflows:update workflows:publish data_tables:read forms:read"; BLIND=$ROLE
make_role Keeper "data_tables:read data_tables:update"; KEEPER=$ROLE
make_role Auditor "workflows:read audit:read data_tables:read"; AUDITOR=$ROLE
unit Shop; SHOP=$UNIT_ID
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in again"
person lead "$SHOP"; person sender "$SHOP" ",\"manager_id\":${ID[lead]}"
person author "$SHOP" ",\"role_id\":$AUTHOR"; person blind "$SHOP" ",\"role_id\":$BLIND"; person keeper "$SHOP" ",\"role_id\":$KEEPER"
person auditor "$SHOP" ",\"role_id\":$AUDITOR"
STAFF_COLS='{"key":"name","type":"text","required":true},{"key":"phone","type":"text"},{"key":"n","type":"number"}'
table A staff "$AUTHOR" "" "$STAFF_COLS"
table A hidden "" "" "$STAFF_COLS"
LEAVE_COLS="{\"key\":\"who\",\"type\":\"text\",\"required\":true},{\"key\":\"days\",\"type\":\"number\"},{\"key\":\"day\",\"type\":\"date\"},{\"key\":\"note\",\"type\":\"text\"},{\"key\":\"person\",\"type\":\"link\",\"table_id\":${TB[staff]}}"
table A leaves "" "$AUTHOR" "$LEAVE_COLS"
table A secret "" "$AUTHOR" "{\"key\":\"name\",\"type\":\"text\"},{\"key\":\"person\",\"type\":\"link\",\"table_id\":${TB[hidden]}}"
table B theirs "" "" "$STAFF_COLS"
add_row staff '{"name":"Sara","phone":"0100"}'; SARA=$ROW
add_row staff '{"name":"Twin"}'; add_row staff '{"name":"Twin"}'

# === the actions ================================================================================

echo "the actions, and a condition on the linked row"
tform all
flow all All "$(doc "[['t','trigger',{form_id:${FORM[all]}}],
  $(act find find "${TB[staff]}" "$(by name "'Sara'")"),
  $(act add insert "${TB[leaves]}" ",values:{who:$WHY,days:$DAYS,day:{var:'q.day'},person:{var:'rows.find.id'}}"),
  $(act up update "${TB[leaves]}" "$(by id "{var:'rows.add.id'}"),values:{note:{var:'rows.add.person.phone'}}"),
  $(act ups upsert "${TB[staff]}" "$(by name "'New $S'"),values:{n:{'+':[$DAYS,1]}}"),
  $(act none update "${TB[staff]}" "$(by name "'Nobody'"),values:{phone:'1'}"),
  ['c','condition',{branches:[{id:'yes',label:'Yes',when:{and:[{'==':[{var:'rows.add.person.phone'},'0100']},{'==':[{var:'rows.up.note'},'0100']},{empty:{var:'rows.none.phone'}}]}}]}],
  ['tell','notify',{recipients:[{kind:'requester'}],template:'system.message',params:{title:{var:'rows.add.person.name'},body:{var:'rows.ups.n'}},channels:['in_app']}],
  ['ok','end',{outcome:'approved'}],['no','end',{outcome:'rejected'}]]" \
  "[['t','next','find'],['find','next','add'],['add','next','up'],['up','next','ups'],['ups','next','none'],['none','next','c'],['c','yes','tell'],['c','default','no'],['tell','next','ok']]")"
respond sender all 5 2027-02-01; S_ALL=$SUB; settle
look "$S_ALL"; is "${WF[all]}" "r.status==='completed'&&r.outcome==='approved'" "every action ran, and the condition read the row and the one it links to"
R_ALL=$(run_id "${WF[all]}")
rows leaves "r.length===1&&r[0].data.who==='$SECRET'&&r[0].data.days===5&&r[0].data.day==='2027-02-01'&&r[0].data.person===$SARA&&r[0].data.note==='0100'" "the insert and the update made one row"
rows leaves "r[0].created_by===null&&r[0].updated_by===null" "  that names nobody"
rows staff "r.length===4&&r[3].data.name==='New $S'&&r[3].data.n===6" "the upsert added one, and the update that matched none changed nothing"
call sender GET "/notifications?limit=20&locale=en"; truthy "d.items.some(n=>n.title==='Sara'&&n.body==='6')" "the message quotes them"
runs_get A "$R_ALL"; expect 200 "the run page"; nowhere "$SECRET|0100" "  has no value of a row"
same "$(db_ logged "$SECRET")" 0 "nor has the history"
call A GET "/workflows/${WF[all]}/references"; truthy "d.tables['${TB[staff]}']==='staff $S'&&d.tables['${TB[leaves]}']==='leaves $S'" "the canvas reads the tables' names"
call blind GET "/workflows/${WF[all]}/references"; truthy "Object.keys(d.tables).length===0" "  but not who can't see them"

echo "what stops a run"
tform twins; flow twins Twins "$(line "${FORM[twins]}" "$(act w find "${TB[staff]}" "$(by name "'Twin'")")")"
tform toolong; flow toolong Toolong "$(line "${FORM[toolong]}" "$(act w insert "${TB[leaves]}" ",values:{who:{var:'q.day'}}")")"
respond sender twins; S1=$SUB; respond sender toolong; S2=$SUB; settle
look "$S1"; is "${WF[twins]}" "r.status==='failed'&&r.error==='row_ambiguous'" "two rows match"
echo "  and who is told that a table has such rows"
RTW=$(run_id "${WF[twins]}")
runs_get A "$RTW"; truthy "d.error==='row_ambiguous'" "A's admin, who reads the table"
runs_get auditor "$RTW"; truthy "d.error==='table_step_failed'" "not somebody who can't see it"
call auditor GET "/workflow-instances?workflow_id=${WF[twins]}"; truthy "d.items.length===1&&d.items[0].error==='table_step_failed'" "  nor in the list"
call A GET "/audit/events?entity_type=workflow_instance&entity_id=$RTW&limit=50"; truthy "d.items.some(i=>i.data&&i.data.error==='row_ambiguous')" "the admin's log says it"
call auditor GET "/audit/events?entity_type=workflow_instance&entity_id=$RTW&limit=50"; expect 200 "the other one reads the log"
truthy "d.items.some(i=>i.data&&i.data.error==='table_step_failed')&&!JSON.stringify(d).includes('row_ambiguous')" "  which doesn't"
call A GET "/audit/events?entity_type=workflow_instance&entity_id=$R_ALL&limit=50"; truthy "d.items.some(i=>i.data&&i.data.result==='none')&&d.items.some(i=>i.data&&i.data.result==='found')" "what a step found is in the admin's log"
call auditor GET "/audit/events?entity_type=workflow_instance&entity_id=$R_ALL&limit=50"; truthy "d.items.length>0&&!d.items.some(i=>i.data&&'result' in i.data)" "  and not in the other one's"
look "$S2"; is "${WF[toolong]}" "r.status==='failed'&&r.error==='row_value_missing'" "a required column gets no answer"
rows leaves "r.length===1" "  and nothing was written"

# === once ===========================================================================================

echo "taken again"
same "$(db_ again_at "$R_ALL" add)" 1 "the engine stands at the insert again"
settle; rows leaves "r.length===1" "it changed the row it made"
same "$(db_ replay "$S_ALL")" 1 "the event is handed out again"; settle
rows leaves "r.length===1" "  still one row"

echo "two engines on one run"
tform twin; flow twin Twin "$(line "${FORM[twin]}" "$(act add insert "${TB[leaves]}" ",values:{who:'twin',days:$DAYS}")")"
started sender twin; RT=$(run_id "${WF[twin]}")
AT=$(node -e 'console.log(Date.now()/1000+15)')
together "api_py '$TMP/engine.py' $RT $A_ORG $AT > '$TMP/t1.log' 2>&1" "api_py '$TMP/engine.py' $RT $A_ORG $AT > '$TMP/t2.log' 2>&1"
settle; rows leaves "r.filter(x=>x.data.who==='twin').length===1" "one row"

echo "two simultaneous upserts of the same value"
tform race; flow race Race "$(line "${FORM[race]}" "$(act ups upsert "${TB[staff]}" "$(by name "'Race $S'"),values:{n:$DAYS}")")"
started sender race 1; R1=$(run_id "${WF[race]}"); SR1=$SUB
started lead race 2; R2=$(run_id "${WF[race]}"); SR2=$SUB
AT=$(node -e 'console.log(Date.now()/1000+15)')
together "api_py '$TMP/engine.py' $R1 $A_ORG $AT > '$TMP/u1.log' 2>&1" "api_py '$TMP/engine.py' $R2 $A_ORG $AT > '$TMP/u2.log' 2>&1"
settle; rows staff "r.filter(x=>x.data.name==='Race $S').length===1" "one row, which both changed"
look "$SR1"; is "${WF[race]}" "r.status==='completed'" "  the first is done"; look "$SR2"; is "${WF[race]}" "r.status==='completed'" "  and the second"

echo "two runs that each take one from the same row"
add_row staff "{\"name\":\"Stock $S\",\"n\":10}"
tform stock
flow stock Stock "$(line "${FORM[stock]}" "$(act find find "${TB[staff]}" "$(by name "'Stock $S'")")" "$(act w update "${TB[staff]}" "$(by id "{var:'rows.find.id'}"),values:{n:{'-':[{var:'rows.find.n'},1]}}")")"
started sender stock; K1=$(run_id "${WF[stock]}"); started lead stock; K2=$(run_id "${WF[stock]}")
AT=$(node -e 'console.log(Date.now()/1000+15)')
together "api_py '$TMP/engine.py' $K1 $A_ORG $AT > '$TMP/k1.log' 2>&1" "api_py '$TMP/engine.py' $K2 $A_ORG $AT > '$TMP/k2.log' 2>&1"
settle; rows staff "r.find(x=>x.data.name==='Stock $S').data.n===8" "both were taken"

echo "sent back and sent again"
tform back
flow back Back "$(doc "[['t','trigger',{form_id:${FORM[back]}}],$(act add insert "${TB[leaves]}" ",values:{who:'back',days:$DAYS}"),['ask','approval',{approvers:[{kind:'manager'}],on_reject:'return'}],['ok','end',{}]]" "[['t','next','add'],['add','next','ask'],['ask','approved','ok']]")"
respond sender back 5; SB=$SUB; settle; look "$SB"
decide lead "$(task_id "${WF[back]}" ask)" rejected back1; expect 200 "the manager sends it back"
settle; look "$SB"
call sender POST "/workflow-tasks/$(of "${WF[back]}" "r.tasks.at(-1).id")/resubmit" "{\"answers\":{\"${Q[back.days]}\":\"30\"},\"decision_key\":\"resend-$S\"}"; expect 200 "the sender changes it"
settle; rows leaves "(b=>b.length===1&&b[0].data.days===30)(r.filter(x=>x.data.who==='back'))" "the same row has the new answer"

# === publishing ========================================================================================

echo "who may publish"
tform pub
into() { line "${FORM[pub]}" "$(act w insert "$1" "$2")"; }
draft author "No write" "$(into "${TB[staff]}" ",values:{name:'x'}")"
blocked author table_write_denied config.run.table_id "a table they only read"
draft author "No read" "$(into "${TB[hidden]}" ",values:{name:'x'}")"
blocked author table_not_found config.run.table_id "a table they can't see"
HIDDEN_SAYS="$(get "d.detail.find(i=>i.code.endsWith('table_not_found')).message.replace('${TB[hidden]}','N')")"
draft author "None" "$(into 2147483647 ",values:{name:'x'}")"
blocked author table_not_found config.run.table_id "a table that isn't there"
same "$(get "d.detail.find(i=>i.code.endsWith('table_not_found')).message.replace('2147483647','N')")" "$HIDDEN_SAYS" "  reads the same"
draft author "Foreign" "$(into "${TB[theirs]}" ",values:{name:'x'}")"
blocked author table_not_found config.run.table_id "the other organisation's table"
draft author "Link" "$(line "${FORM[pub]}" "$(act w find "${TB[secret]}" "$(by name "'x'")")" "['tell','notify',{recipients:[{kind:'requester'}],template:'system.message',params:{title:{var:'rows.w.person.name'},body:'x'},channels:['in_app']}]")"
blocked author linked_table_not_found config.params.title "what a link leads to, in a table they can't see"
call A POST "/workflows/$WID/publish" "" -H "If-Match: $ETAG"; expect 200 "  A's admin, who reaches it all, publishes the same"
draft author "Upsert link" "$(line "${FORM[pub]}" "$(act w upsert "${TB[secret]}" "$(by person 1),values:{name:'x'}")")"
blocked author linked_table_not_found config.run.match.column "a link an upsert writes, to a table they can't see"
flow under Under "$(line - "$(act w insert "${TB[hidden]}" ",values:{name:'x'}")")"
flow between Between "$(line - "$(sub_step s under)")"
draft author "Starts" "$(line "${FORM[pub]}" "$(sub_step s between)")"
blocked author workflow_tables_denied config.workflow_id "a workflow that starts one that writes where they can't"
truthy "!JSON.stringify(d.detail).match(/hidden|\\b${TB[hidden]}\\b/)" "  without which table"
call A POST "/workflows/$WID/publish" "" -H "If-Match: $ETAG"; expect 200 "  A's admin publishes the same"
call A POST "/workflows/$WID/retire" ""; need 200 "and retires it"
draft blind "Blind" "$(into "${TB[leaves]}" ",values:{who:'x'}")"
blocked blind table_not_found config.run.table_id "a colleague with no access to any"
call blind POST "/workflows/$WID/check" ""; truthy "d.issues.some(i=>i.code==='workflow_checks.table_not_found')" "  the check says the same"
draft author "Wrong" "$(into "${TB[leaves]}" ",values:{days:$WHY,person:$DAYS,gone:1}")"
blocked author column_required config.run.values.who "a required column"
truthy "['column_not_number','column_not_link','column_not_found'].every(c=>d.detail.some(i=>i.code==='workflow_checks.'+c))" "  a text for a number, a number for a link, no such column"

echo "B"
draft B "Theirs" "$(line - "$(act w insert "${TB[leaves]}" ",values:{who:'x'}")")"
blocked B table_not_found config.run.table_id "B names A's table"
call B GET "/workflows/$WID/references"; truthy "Object.keys(d.tables).length===0" "  and hears no name"
for path in "/workflows/${WF[all]}/inputs" "/workflows/${WF[all]}/references"; do call B GET "$path"; refused 404 workflows.not_found "B reads $path"; done
call B GET "/data-tables/${TB[leaves]}/usage"; refused 404 data_tables.not_found "B asks what uses A's table"
call - GET "/workflows/${WF[all]}/inputs"; expect 401 "nobody signed in"
call keeper GET "/workflows/${WF[all]}/inputs"; expect 403 "somebody without workflows:read"

echo "the fields a sub-workflow takes"
flow takes Takes "$(line - "$(act add insert "${TB[leaves]}" ",values:{who:{var:'fields.name'},days:{var:'fields.days'}}")")"
call author GET "/workflows/${WF[takes]}/inputs"; expect 200 "its inputs"; truthy "d.inputs.join()==='days,name'&&d.starts_by_itself===false&&d.form_id===null&&d.version===1" "  are what its rules read"

# === changing a table =====================================================================================

echo "what a change of a table touches"
call A GET "/data-tables/${TB[leaves]}/usage"; truthy "d.workflows.some(w=>w.id===${WF[all]}&&w.columns.join()==='day,days,note,person,who')&&!JSON.stringify(d).includes('adds')" "A reads which workflows, and their columns"
call A GET "/data-tables/${TB[staff]}/usage"; truthy "d.workflows.some(w=>w.id===${WF[all]}&&w.columns.includes('phone'))" "  also one that reads it through a link"
call keeper GET "/data-tables/${TB[leaves]}/usage"; truthy "d.count>0&&d.workflows.length===0" "somebody without workflows:read hears how many"
table A spare "" "" '{"key":"a","type":"text"},{"key":"b","type":"text"}'
tform spare; flow spare Spare "$(line "${FORM[spare]}" "$(act add insert "${TB[spare]}" ",values:{a:'x'}")")"
change() { # change COLUMNS [QUERY]
  call A GET "/data-tables/${TB[spare]}"; need 200 "the spare table"
  call A PATCH "/data-tables/${TB[spare]}${2:-}" "{\"definition\":{\"columns\":[$1]}}" -H "If-Match: $(get d.etag)"
}
change '{"key":"b","type":"text"}'; refused 409 data_tables.used_by_workflows "a column a workflow fills is removed"
change '{"key":"a","type":"text"},{"key":"b","type":"text","required":true}'; refused 409 data_tables.used_by_workflows "one it doesn't fill is made required"
change '{"key":"a","type":"text","required":true},{"key":"b","type":"text"}'; expect 200 "one it fills may be"
change '{"key":"a","type":"text"}'; expect 200 "one it doesn't use may go"
call A DELETE "/data-tables/${TB[spare]}"; refused 409 data_tables.used_by_workflows "the table is deleted"
call A DELETE "/data-tables/${TB[spare]}?confirm=true"; expect 204 "  and confirmed"
respond sender spare; SX=$SUB; settle; look "$SX"; is "${WF[spare]}" "r.status==='failed'&&r.error==='table_missing'" "its workflow then stops"

# === erasing ==================================================================================================

echo "erasing: customers"
form cust "$TRIGGER_FIELDS" ',"submitter_type":["customer"]'
call A GET "/forms/${FORM[cust]}"; need 200 "the customers' form"; TOKEN=$(get d.public_token)
flow cust Cust "$(line "${FORM[cust]}" "$(act add insert "${TB[staff]}" ",values:{name:$WHY,n:$DAYS}")" "$(act up update "${TB[staff]}" "$(by name "'Sara'"),values:{phone:$WHY,n:$DAYS}")")"
answer() { # answer NAME DAYS: SUB, and CUSTOMER
  call - POST "/public/forms/$TOKEN/submit" "{\"customer\":{\"email\":\"$1-$S@example.com\",\"first_name\":\"$1\",\"last_name\":\"Tester\",\"phone\":\"+2010$S\"},\"answers\":{\"${Q[cust.days]}\":\"$2\",\"${Q[cust.why]}\":\"words of $1 $S\"}}"
  need 201 "$1 answers"; SUB=$(get "d.id||d.submission_id||d.submission.id")
  call A GET "/customers?search=$1-$S"; need 200 "the customer"; CUSTOMER=$(get d.items[0].id)
}
words() { echo "x.data.name==='words of $1 $S'"; }
add_row leaves '{"who":"boss"}'; LINKER=$ROW
answer gina 11; GINA=$SUB C_GINA=$CUSTOMER; settle
rows staff "r.some(x=>$(words gina))&&r.find(x=>x.id===$SARA).data.phone==='words of gina $S'" "her words are in a row it made and in Sara's"
G_ROW=$(echo "$ROWS" | js "d.find(x=>$(words gina)).id")
call A PATCH "/data-tables/${TB[leaves]}/rows/$LINKER" "{\"data\":{\"person\":$G_ROW}}"; expect 200 "another row links to the one it made"
tform quote
flow quote Quote "$(line "${FORM[quote]}" "$(act find find "${TB[staff]}" "$(by name "'words of gina $S'")")" "['tell','notify',{recipients:[{kind:'requester'}],template:'system.message',params:{title:'Quoted $S',body:{var:'rows.find.name'}},channels:['in_app']}]")"
respond sender quote; settle
call sender GET "/notifications?limit=50&locale=en"; truthy "d.items.some(n=>n.title==='Quoted $S'&&n.body==='words of gina $S')" "a message of another response's run quotes her row"
call B POST "/retention/customers/$C_GINA/erase" '{"mode":"delete"}'; expect 404 "B erases A's customer"
rows staff "r.some(x=>$(words gina))" "  nothing happens"
call A POST "/retention/customers/$C_GINA/erase" '{"mode":"delete"}'; expect 200 "A erases her"
rows staff "!JSON.stringify(r).includes('words of gina')&&!r.some(x=>x.id===$G_ROW)" "the row it made is gone, and her words from Sara's"
rows staff "(s=>s.data.name==='Sara'&&!('phone' in s.data)&&!('n' in s.data))(r.find(x=>x.id===$SARA))" "  which is otherwise as it was"
rows leaves "(s=>s.data.who==='boss'&&!('person' in s.data))(r.find(x=>x.id===$LINKER))" "  and the link to it is empty"
call sender GET "/notifications?limit=50&locale=en"; truthy "!d.items.some(n=>n.title==='Quoted $S')&&!JSON.stringify(d).includes('words of gina')&&d.items.length>0" "  the message that quoted it is gone"
same "$(db_ kept "$GINA")" 0 "  nothing says any more what it wrote"
call A GET "/audit/events?actions=data_table.rows_erased&limit=10"; truthy "d.items.length>0&&!JSON.stringify(d).includes('words of')&&!JSON.stringify(d).includes('row_id')" "the history has how many"

echo "erasing: what was written over since stays"
answer olga 12; OLGA=$SUB; settle
call A PATCH "/data-tables/${TB[staff]}/rows/$SARA" '{"data":{"phone":"0199"}}'; expect 200 "A corrects Sara's phone"
answer nina 13; NINA=$SUB; C_NINA=$CUSTOMER; settle
call A PATCH "/data-tables/${TB[staff]}/rows/$SARA" '{"data":{"phone":"0200"}}'; expect 200 "  and again"
call A POST "/retention/customers/$C_NINA/erase" '{"mode":"anonymise"}'; expect 200 "the last one is anonymised"
rows staff "!r.some(x=>$(words nina))&&r.some(x=>$(words olga))" "her row is gone, another's isn't"
rows staff "(s=>s.data.phone==='0200'&&!('n' in s.data))(r.find(x=>x.id===$SARA))" "  the phone that A wrote stays, the number she gave goes"

echo "erasing: retention"
same "$(db_ age "$OLGA")" 1 "a response is 400 days old"
call A PUT /retention/settings '{"retention_days":90,"retention_action":"anonymise"}'; expect 200 "A keeps answers for 90 days"
same "$(retention "$A_ORG" | js d.responses_anonymised)" 1 "the daily job anonymises it"
rows staff "!r.some(x=>$(words olga))" "the row it made is gone"
answer bea 14; BEA=$SUB; settle; rows staff "r.some(x=>$(words bea))" "another one's is there"
same "$(db_ age "$BEA")" 1 "  and is old too"
call A PUT /retention/settings '{"retention_days":90,"retention_action":"delete"}'; expect 200 "A deletes instead"
same "$(retention "$A_ORG" | js "d.responses_deleted>=1")" true "the daily job deletes it"
rows staff "!r.some(x=>$(words bea))&&!('n' in r.find(x=>x.id===$SARA).data)" "with the row it made and what it put in Sara's"
same "$(db_ kept "$BEA" "$OLGA" "$NINA")" 0 "  nothing is left of any of them"
call A PUT /retention/settings '{"retention_days":null,"retention_action":"anonymise"}'; expect 200 "A keeps answers again"

echo "erasing: a draft and a form"
call sender POST /submissions/start "{\"form_id\":${FORM[all]}}"; need 201 "a draft"; DRAFT=$(get d.id)
call sender DELETE "/submissions/$DRAFT"; expect 204 "the draft is deleted"
rows leaves "r.some(x=>x.data.who==='$SECRET')" "  the rows of sent ones stay"
call sender DELETE "/submissions/$S_ALL"; refused 409 submissions.finalized_not_deletable "a sent one isn't deleted by its sender"
call A POST "/forms/${FORM[all]}/deactivate" ""; need 200 "the form is switched off"
call A DELETE "/forms/${FORM[all]}"; refused 409 form_has_submissions "a form with responses isn't deleted"
rows leaves "r.some(x=>x.data.who==='$SECRET')" "  nor what they wrote"
tform empty; call sender POST /submissions/start "{\"form_id\":${FORM[empty]}}"; need 201 "a draft of another form"
call A POST "/forms/${FORM[empty]}/deactivate" ""; need 200 "that form is switched off"
call A DELETE "/forms/${FORM[empty]}"; expect 204 "a form with drafts only is deleted"

# === anonymous ===================================================================================================

echo "anonymous"
form anon "$TRIGGER_FIELDS" ',"settings":{"anonymous":true}'
flow anon Anon "$(line "${FORM[anon]}" "$(act add insert "${TB[leaves]}" ",values:{who:'anon',days:$DAYS}")")"
respond sender anon; S_AN=$SUB; settle; look "$S_AN"; is "${WF[anon]}" "r.status==='completed'" "an anonymous response writes a row"
DAY_ONLY="/T00:00:00(\.0+)?$/"
rows leaves "(a=>a.length===1&&$DAY_ONLY.test(a[0].created_at)&&$DAY_ONLY.test(a[0].updated_at)&&a[0].created_by===null&&a[0].updated_by===null)(r.filter(x=>x.data.who==='anon'))" "  with the day only, and nobody"
same "$(db_ again_at "$(run_id "${WF[anon]}")" add)" 1 "taken again"; settle
rows leaves "(a=>a.length===1&&$DAY_ONLY.test(a[0].updated_at))(r.filter(x=>x.data.who==='anon'))" "  still one, and only the day"
call A PATCH "/forms/${FORM[all]}" '{"settings":{"anonymous":true}}'; refused 409 forms.anonymous_after_table_rows "a form whose responses are in a table can't be made anonymous"
call A PATCH "/forms/${FORM[all]}" '{"description":"Still saved"}'; expect 200 "  anything else is saved"
call A PATCH "/forms/${FORM[pub]}" '{"settings":{"anonymous":true}}'; expect 200 "one that wrote nothing can"

echo "the database itself"
same "$(api_py - "$A_ORG" "$B_ORG" <<'PYEOF' 2>>"$TMP/state.log" | tr -d '\r' | tail -1
import os
import sys
sys.path.insert(0, os.getcwd())
from sqlalchemy import text
from db import organisation_session
a, b = int(sys.argv[1]), int(sys.argv[2])
with organisation_session(a) as db:
    own = [db.scalar(text(f"select count(*) from {t}")) > 0 for t in ("workflow_table_rows", "workflow_sources")]
    db.rollback()
with organisation_session(b) as db:
    theirs = [db.scalar(text(f"select count(*) from {t}")) for t in ("workflow_table_rows", "workflow_sources")]
    db.rollback()
print(own, theirs)
PYEOF
)" "[True, True] [0, 0]" "as B, the API's own role sees none of what A's workflows wrote"
finish
