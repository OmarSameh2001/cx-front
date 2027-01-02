#!/usr/bin/env bash
# Simulation, run path, audit trail and the new templates (E4.4, E4.5) with
# plain curl, against an API signed in as cx_app and cx_system. Needs the
# 3e4f5a6b7c8d migration, and runs on a local Postgres only (it tampers with an
# audit entry as the owner): it stops otherwise, before it writes anything.
#
# Two organisations. In A, what is checked:
#   simulate  the path, assumed decisions, returned, no approver, a table step
#             with a real row lookup, and that nothing at all is written
#   attacks   another organisation's workflow, requester, unit and table ids, a
#             colleague without workflows:update, hidden people only counted
#   runs      the real run equals the simulation, an anonymous response hidden
#   audit     the workflow filter, the CSV export, masking, formula injection,
#             cx_app can't change the log, the chain check finds an edit once
#   templates the four new ones are created, filled, published; expense runs
# B asks for all of A's and gets nothing.
#
# Runs like workflow-tables-curl.sh. Ports: $PORT (default 8058), $PORT2 (8059),
# stand-in Teams $MOCK_TEAMS_PORT (9425), all stopped at the end.
#   Usage: bash e2e/workflow-e44-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/workflow-e44-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
PORT="${PORT:-8058}"
PORT2="${PORT2:-8059}"
TPORT="${MOCK_TEAMS_PORT:-9425}"
export ACCESS_TOKEN_EXPIRE_MINUTES=120  # a run is longer than the 15 minutes of a sign-in
SELF=workflow-e44-curl.sh TAG="${TAG:-wfe44}" NET="${NET:-244}" SLACK="" PHONES=""
HERE_E44="$(cd "$(dirname "$0")" && pwd)"

# before anything is written: the lib only knows of older migrations
if [ "${1:-}" != remove ]; then
  API_DIR_E44="$HERE_E44/../../cx-api"
  PY_E44="${E2E_API_PYTHON:-$API_DIR_E44/venv/Scripts/python.exe}"
  [ -x "$PY_E44" ] || PY_E44="$API_DIR_E44/venv/bin/python"
  MIGRATED="$( (cd "$API_DIR_E44" && PYTHONUTF8=1 "$PY_E44" -c "
from sqlalchemy import text
from db import system_engine
with system_engine.connect() as c:
    print(c.execute(text('''select 1 = (select count(*) from pg_attribute where attrelid = to_regclass('public.audit_events') and attname = 'hash')
      ''')).scalar())") 2>/dev/null | tr -d '\r' | tail -1)"
  [ "$MIGRATED" = True ] || { echo "setup failed: the 3e4f5a6b7c8d migration (E4.4) isn't applied to this database, or it didn't answer. Nothing was written"; exit 2; }
fi

# a local Postgres only, whatever .env says
if [ "${1:-}" != remove ]; then
  HOSTS="$( (cd "$HERE_E44/../../cx-api" && PYTHONUTF8=1 "${E2E_API_PYTHON:-venv/Scripts/python.exe}" -c "
import os
from sqlalchemy.engine import make_url
from db import engine, system_engine
urls = [engine.url, system_engine.url, make_url(os.environ['MIGRATIONS_DATABASE_URL'])]
print(*sorted({f'{u.host}:{u.port}' for u in urls}))") | tr -d '\r' | tail -1)"
  echo "database host(s): $HOSTS"
  [ "$HOSTS" = 127.0.0.1:55432 ] || { echo "setup failed: not the local Postgres. Nothing was written"; exit 2; }
fi

# the fixture, the helpers, the clean-up
# shellcheck source=workflow-deadlines-lib.sh
. "$HERE_E44/workflow-deadlines-lib.sh" || exit 2
unset SUB; SUB=""   # here one response at a time
export LOGINS_PER_MINUTE_PER_IP=1000   # everybody signs in from this one address
export FORM_DRY_RUNS_PER_MINUTE=1000 AUDIT_VERIFY_SECONDS=1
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

cat > "$TMP/e44_db.py" <<'PYEOF'
import json
import os
import sys

sys.path.insert(0, os.getcwd())
from sqlalchemy import bindparam, create_engine, text  # noqa: E402

from db import engine, system_session  # noqa: E402

what, a, b, *rest = sys.argv[1:]
owner = create_engine(os.environ["MIGRATIONS_DATABASE_URL"])
assert owner.url.host == "127.0.0.1" and owner.url.port == 55432, "not local"
if what == "counts":  # everything a simulation might write, in both organisations
    out = {}
    with system_session() as db:
        for table in ("workflow_instances", "workflow_tasks", "notifications", "notification_deliveries",
                      "event_outbox", "audit_events", "data_table_rows", "workflows", "submissions"):
            out[table] = db.execute(text(
                f"select count(*), md5(coalesce(string_agg(t::text, '' order by id), '')) from {table} t "
                "where organisation_id in (:a, :b)"), {"a": int(a), "b": int(b)}).one()
    print(json.dumps({k: list(v) for k, v in out.items()}))
elif what == "app":  # what cx_app may do to the log
    out = []
    for statement in ("update audit_events set action = action where false",
                      "delete from audit_events where false", "truncate audit_events"):
        with engine.connect() as c:
            who = c.execute(text("select current_user")).scalar()
            try:
                c.execute(text(statement))
                out.append(f"{who}:allowed")
            except Exception as exc:
                out.append(f"{who}:{'denied' if 'permission denied' in str(exc) else type(exc).__name__}")
            c.rollback()
    print(" ".join(out))
elif what == "tamper":  # one chained entry of a run of A, edited behind the API's back
    with owner.begin() as c:
        # the table refuses edits, also by its owner: this is somebody who got past that
        c.execute(text("set local session_replication_role = replica"))
        print(c.execute(text(
            "update audit_events set data = coalesce(data, '{}'::jsonb) || '{\"edited\": true}'::jsonb "
            "where id = (select id from audit_events where organisation_id = :a and entity_type = 'workflow_instance' "
            "and entity_id = :i and chain_seq = 2) returning id"), {"a": int(a), "i": int(rest[0])}).scalar())
elif what == "stray":  # an entry put in beside the chain, later than the day a roll-out may take
    with owner.begin() as c:
        print(c.execute(text(
            "insert into audit_events (organisation_id, severity, action, entity_type, entity_id, occurred_at) "
            "values (:a, 2, 'workflow.step', 'workflow_instance', :i, now() + interval '2 days') returning id"),
            {"a": int(a), "i": int(rest[0])}).scalar())
PYEOF
e44() { local what="$1"; shift; api_py "$TMP/e44_db.py" "$what" "$A_ORG" "$B_ORG" "$@" 2>>"$TMP/state.log" | tr -d '\r' | tail -1; }
sim() { call "$1" POST "/workflows/$2/simulate" "$3"; }  # sim JAR WORKFLOW BODY
ids() { get "d.steps.map(s=>s.node_id).join()"; }
step() { echo "d.steps.find(s=>s.node_id==='$1')"; }

echo "setup: people, a table, workflows"
call A GET /roles/permissions; need 200 "the permissions"; printf '%s' "$BODY" > "$TMP/permissions"
make_role HR ''; HR=$ROLE
make_role Author "workflows:read workflows:update data_tables:read forms:read"; AUTHOR=$ROLE
make_role Blind "workflows:read workflows:update data_tables:read forms:read"; BLIND=$ROLE
make_role Watcher workflows:read; WATCHES=$ROLE
make_role Auditor "workflows:read audit:read"; AUDITOR=$ROLE
unit Shop; SHOP=$UNIT_ID; unit Elsewhere; ELSE=$UNIT_ID
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in again"
ADMIN=$(echo "$FIX" | js d.A.employee_id)
person lead "$SHOP"; person head "$SHOP"
person sender "$SHOP" ",\"manager_id\":${ID[lead]}"; person orphan "$SHOP"; person doer "$SHOP"
person hr1 "$SHOP" ",\"role_id\":$HR"
person author "$SHOP" ",\"role_id\":$AUTHOR"; person blind "$SHOP" ",\"role_id\":$BLIND"
person stranger "$ELSE" ",\"role_id\":$AUTHOR"
person watcher "$SHOP" ",\"role_id\":$WATCHES"; person auditor "$SHOP" ",\"role_id\":$AUDITOR"
call A PATCH "/units/$SHOP" "{\"head_employee_id\":${ID[head]}}"; need 200 "the head of the shop"
table A staff "$AUTHOR" "" '{"key":"name","type":"text","required":true},{"key":"n","type":"number"}'
add_row staff "{\"name\":\"$SECRET\",\"n\":7}"
tform main
main_doc() { # main_doc ON_REJECT
  local back="['ask','rejected','no'],"; [ "$1" = return ] && back=""
  doc "[['t','trigger',{form_id:${FORM[main]}}],
    $(act find find "${TB[staff]}" "$(by name "$WHY")"),
    ['c','condition',{branches:[{id:'yes',label:'Found',when:{and:[{'==':[{var:'rows.find.n'},7]}]}}]}],
    ['ask','approval',{approvers:[{kind:'manager'}],on_reject:'$1'}],
    $(task_step do "$(emp doer)"),
    ['tell','notify',{recipients:[{kind:'requester'}],template:'system.message',params:{title:'Done',body:'Done'},channels:['in_app']}],
    $(act add insert "${TB[staff]}" ",values:{name:'copy',n:1}"),
    ['z','end',{outcome:'approved'}],['no','end',{outcome:'rejected'}]]" \
   "[['t','next','find'],['find','next','c'],['c','yes','ask'],['c','default','no'],['ask','approved','do'],$back['do','next','tell'],['tell','next','add'],['add','next','z']]"
}
flow main Main "$(main_doc route)"; W=${WF[main]}
ANS="\"answers\":{\"days\":5,\"why\":\"$SECRET\"}"
AS="\"requester_id\":${ID[sender]}"

echo "simulate"
BEFORE="$(e44 counts)"; [ "${BEFORE:0:1}" = "{" ] || stop "counts :: $(tail -3 "$TMP/state.log")"
sim A $W "{$ANS,$AS}"; expect 200 "a simulation"
PATH_SIM="$(ids)"; same "$PATH_SIM" "t,find,c,ask,do,tell,add,z" "the way it takes"
truthy "d.outcome==='approved'&&d.stopped===null&&d.form.problems.length===0" "  to the end, approved"
truthy "/found|\w/.test($(step find).detail||'')&&$(step c).port==='yes'&&$(step c).detail==='Found'" "  the row is really looked up and the condition reads it"
truthy "$(step ask).people.map(p=>p.id).join()==='${ID[lead]}'&&$(step ask).status==='assumed'&&$(step do).people.map(p=>p.id).join()==='${ID[doer]}'" "  whom it asks"
truthy "$(step tell).flags.includes('not_sent')&&$(step add).flags.includes('not_written')" "  nothing sent, nothing written"
sim A $W "{\"answers\":{\"days\":5,\"why\":\"nobody by that name\"},$AS}"; expect 200 "no such row"
truthy "d.outcome==='rejected'&&$(step c).port==='default'" "  goes the other way"
sim A $W "{$ANS,$AS,\"decisions\":{\"ask\":[\"rejected\"]}}"; expect 200 "assumed rejected"
truthy "d.outcome==='rejected'&&$(step ask).port==='rejected'&&d.steps.at(-1).node_id==='no'" "  ends rejected"
RET="$(main_doc return)"
sim A $W "{\"document\":$RET,$ANS,$AS,\"decisions\":{\"ask\":[\"returned\",\"approved\"]}}"; expect 200 "returned then approved, on an unsaved draft"
truthy "d.outcome==='approved'&&d.steps.filter(s=>s.node_id==='ask').map(s=>s.port).join()==='returned,approved'" "  from the start again"
sim A $W "{\"document\":$RET,$ANS,$AS,\"decisions\":{\"ask\":[\"returned\"]}}"; expect 200 "always returned"
truthy "d.outcome===null&&d.stopped.code==='simulate_too_long'&&d.steps.length<=500" "  stops at the cap"
sim A $W "{$ANS,$AS,\"decisions\":{\"ask\":[\"returned\"]}}"; expect 422 "a port the step can't take"
sim A $W "{$ANS,\"requester_id\":${ID[orphan]}}"; expect 200 "a sender without a manager"
truthy "d.stopped.code==='no_approver'&&$(step ask).flags.includes('no_approver')&&$(step ask).status==='stopped'" "  no approver"
sim A $W "{\"answers\":{\"days\":\"many\",\"why\":\"x\"},$AS}"; expect 200 "a value that doesn't fit"
truthy "d.form.problems.length===1" "  is a problem of the form"
same "$(e44 counts)" "$BEFORE" "nothing was written: runs, tasks, notifications, events, audit entries, rows"

echo "simulate: attacks"
sim B $W "{$ANS}"; refused 404 workflows.not_found "B simulates A's workflow"
call B POST /workflows "{\"name\":\"B own $S\",\"document\":$(doc "[['t','trigger',{events:[]}],['z','end',{}]]" "[['t','next','z']]")}"; need 201 "B's workflow"; WB=$(get d.id)
BEFORE="$(e44 counts)"
sim B $WB "{\"requester_id\":${ID[sender]}}"; expect 404 "B names A's requester"
sim B $WB "{\"unit_id\":$SHOP}"; expect 404 "B names A's unit"
sim A $W "{$ANS,\"requester_id\":$B_ADMIN}"; expect 404 "A names B's requester"
sim A $W "{$ANS,\"unit_id\":$B_UNIT}"; expect 404 "A names B's unit"
BDOC="$(doc "[['t','trigger',{events:[]}],$(act find find "${TB[staff]}" "$(by name "'$SECRET'")"),['c','condition',{branches:[{id:'yes',label:'Found',when:{and:[{'==':[{var:'rows.find.n'},7]}]}}]}],$(task_step do "$(emp doer)"),['z','end',{}]]" "[['t','next','find'],['find','next','c'],['c','yes','do'],['c','default','z'],['do','next','z']]")"
sim B $WB "{\"document\":$BDOC}"; expect 200 "B's draft names A's table and person"
truthy "$(step find).flags.includes('lookup_hidden')&&$(step c).port==='default'" "  A's table is not read"
nowhere "$FAMILY|wd_doer|staff $S" "  and no name of A's"
BDOC2="$(doc "[['t','trigger',{events:[]}],$(task_step do "$(emp doer)"),['z','end',{}]]" "[['t','next','do'],['do','next','z']]")"
sim B $WB "{\"document\":$BDOC2}"; expect 200 "B's draft asks A's person"
truthy "$(step do).people.length===0&&d.steps.every(s=>s.people.length===0)" "  who isn't named"
nowhere "$FAMILY|wd_doer" "  anywhere"
sim watcher $W "{$ANS}"; expect 403 "without workflows:update"
TDOC="$(doc "[['t','trigger',{events:[]}],$(task_step do "$(emp doer)"),['z','end',{}]]" "[['t','next','do'],['do','next','z']]")"
sim stranger $W "{\"document\":$TDOC}"; expect 200 "an author who can't look the person up"
truthy "$(step do).people.length===0&&$(step do).hidden_people===1" "  the person asked is only counted"
nowhere "wd_doer|doer $FAMILY" "  no name anywhere"
sim stranger $W "{$ANS,$AS}"; expect 404 "who they can't look up as the sender"
sim stranger $W "{$ANS,\"subject_id\":${ID[sender]}}"; expect 404 "  or as who it is about"
sim B $WB "{\"subject_id\":${ID[sender]}}"; expect 404 "B names A's employee as the subject"
RDOC="$(doc "[['t','trigger',{events:[]}],['ask','approval',{approvers:[{kind:'role',role_id:$HR}]}],['m','approval',{approvers:[{kind:'manager'}]}],['z','end',{}]]" "[['t','next','ask'],['ask','approved','m'],['m','approved','z']]")"
sim A $W "{\"document\":$RDOC,$AS}"; expect 200 "a role and a manager, for an admin"
truthy "$(step ask).people.map(p=>p.id).join()==='${ID[hr1]}'&&$(step m).people.map(p=>p.id).join()==='${ID[lead]}'" "  both named"
sim author $W "{\"document\":$RDOC,$AS}"; expect 200 "the same without employees:read"
truthy "$(step ask).people.length===0&&$(step ask).hidden_people===1&&$(step m).people.length===0&&$(step m).hidden_people===1" "  only counted"
nowhere "wd_hr1|wd_lead|hr1 $FAMILY|lead $FAMILY" "  never named"
sim blind $W "{$ANS}"; expect 200 "a colleague without access to the table"
truthy "$(step find).flags.includes('lookup_hidden')&&$(step c).port==='default'" "  the row is not read"
same "$(e44 counts)" "$BEFORE" "nothing was written by any of these"

echo "the real run"
respond sender main; SM=$SUB; settle; look "$SM"; RUN=$(run_id $W)
decide lead "$(task_id $W ask)" approved e441; expect 200 "the manager approves"
settle; look "$SM"
decide doer "$(task_id $W do)" done e442; [ "$CODE" = 200 ] || call doer POST "/workflow-tasks/$(task_id $W do)/complete" "{\"decision_key\":\"e443-$S\"}"; expect 200 "the task is done"
settle; look "$SM"; is $W "r.status==='completed'&&r.outcome==='approved'" "the run ends approved"
call A GET "/workflow-instances/$RUN/path"; expect 200 "its path"
same "t,$(get "d.visited.map(v=>v.node_id).join()")" "$([[ $(get "d.visited.at(-1).node_id") == z ]] && echo "$PATH_SIM" || echo "${PATH_SIM%,z}")" "the real run went the way of the simulation"
truthy "d.document.nodes.every(n=>!('config' in n))" "  without any step's settings"
truthy "d.hidden===false&&d.visited.find(v=>v.node_id==='c').port==='yes'" "  the way is told to an admin"
truthy "d.current_node_id===null" "  and no current step once it is completed"
nowhere "$SECRET" "  and no answer"
rows staff "r.filter(x=>x.data.name==='copy').length===1" "the real run did write its row"
call watcher GET "/workflow-instances/$RUN/path"; expect 200 "a reader of workflows"
call B GET "/workflow-instances/$RUN/path"; expect 404 "B asks for the path"
call B GET "/workflow-instances/$RUN"; expect 404 "  as for the run"
call sender GET "/workflow-instances/$RUN/path"; S1C=$CODE; call sender GET "/workflow-instances/$RUN"; same "$S1C" "$CODE" "the path has the run's own access"
call blind GET "/workflow-instances/$RUN/path"; expect 200 "who can't read the table its condition used"
truthy "d.hidden===true&&d.visited.length===0&&d.current_node_id===null" "  is told nothing of the way"
form anon "$TRIGGER_FIELDS" ',"settings":{"anonymous":true}'
flow anon Anon "$(line "${FORM[anon]}" "$(task_step do "$(emp doer)")")"
respond sender anon; SN=$SUB; settle; look "$SN"; RAN=$(run_id ${WF[anon]})
call A GET "/workflow-instances/$RAN/path"; expect 200 "the path of an anonymous response"
truthy "d.hidden===true&&d.visited.length===0&&d.current_node_id===null&&d.error_node_id===null" "  is hidden, also from an admin"
nowhere "wd_sender|sender $FAMILY" "  and doesn't name the sender"
form late "$TRIGGER_FIELDS"
flow late Late "$(line "${FORM[late]}" "$(task_step do "$(emp doer)")")"
respond sender late; SN=$SUB; settle; look "$SN"; RAN=$(run_id ${WF[late]})
call A PATCH "/forms/${FORM[late]}" '{"settings":{"anonymous":true}}'; need 200 "a form is made anonymous later"
OF_ANON="/audit/events?entity_type=workflow_instance&entity_id=$RAN"; TODAY=$(date -u +%Y-%m-%d)
call A GET "$OF_ANON&limit=1"; truthy "d.items.length===1&&d.items[0].occurred_at.includes('T00:00:00')" "the log dates its entries by the day"
CUR=$(get "d.next_cursor"); [[ "$(printf '%s==' "$CUR" | base64 -d 2>/dev/null)" =~ ^[0-9]+$ || "$CUR" =~ ^~gAAAA[A-Za-z0-9_-]+$ ]] && pass "  and the cursor holds no time, and is sealed if that tells it" || bad "the cursor says more than an id: $CUR"
FIRST=$(get "d.items[0].id"); call A GET "$OF_ANON&limit=1&cursor=$CUR"; truthy "d.items.length===1&&d.items[0].id<$FIRST" "  and goes on to the next entry"
call B GET "/audit/events?cursor=$CUR"; expect 422 "  but is nothing to B"
call A GET "$OF_ANON&occurred_from=${TODAY}T00:00:01Z"; truthy "d.items.length===0" "narrowing the time down finds none of them"
call A GET "$OF_ANON&occurred_from=${TODAY}T00:00:00Z&occurred_to=${TODAY}T00:00:01Z"; truthy "d.items.length>1" "  only their day does"

echo "audit: filter, export, masking"
call A PATCH "/employees/${ID[lead]}" '{"first_name":"=HYPERLINK(1)"}'; need 200 "a name like a formula"
call A GET "/audit/events?workflow_id=$W&limit=100"; expect 200 "the events of one workflow"
RUNS="$(db_ runs "$SM" | js "d.map(x=>x.id).join()")"
truthy "d.items.length>3&&d.items.every(i=>(i.entity_type==='workflow'&&i.entity_id===$W)||(i.entity_type==='workflow_instance'&&[$RUNS].includes(i.entity_id)))" "  of it and its runs only"
truthy "d.items.every(i=>i.masked===false)" "  nothing masked for an admin"
call A GET "/audit/events?limit=100&actions=auth.login"; truthy "d.items.some(i=>i.ip)" "an admin sees addresses"
call auditor GET "/audit/events?limit=100"; expect 200 "a reader who is no admin"
truthy "d.items.length>0&&d.items.every(i=>!i.ip&&!i.correlation_id)&&d.items.some(i=>i.masked)" "  gets neither address nor request id, and is told"
call auditor GET "/audit/records/employee/${ID[lead]}"; truthy "!d.items||d.items.every(i=>!i.ip&&!i.correlation_id)" "  nor in a record's history"
call A GET "/audit/export?format=csv" "" -D "$TMP/h"; expect 200 "the admin's export"
printf '%s' "$BODY" > "$TMP/admin.csv"
same "$(head -c 3 "$TMP/admin.csv" | od -An -tx1 | tr -d ' \n')" efbbbf "  with a byte order mark"
grep -qi '^content-type: text/csv' "$TMP/h" && grep -qi '^content-disposition: attachment' "$TMP/h" && pass "  as a CSV attachment" || bad "  headers :: $(head -c 400 "$TMP/h")"
grep -q "'=HYPERLINK(1)" "$TMP/admin.csv" && ! grep -qE '(^|,)"?=HYPERLINK' "$TMP/admin.csv" && pass "  a formula is not run" || bad "  the formula name :: $(grep -m2 HYPERLINK "$TMP/admin.csv" | head -c 400)"
grep -q "10\.244\." "$TMP/admin.csv" && pass "  with addresses for the admin" || bad "  no address in the admin's export"
call auditor GET "/audit/export?format=csv"; expect 200 "the reader's export"
nowhere "10\.244\." "  masked like the list"
call A GET "/audit/events?actions=audit.exported"; truthy "d.items.length===2" "each export is in the log"
call auditor GET "/audit/events?actions=audit.exported"; truthy "d.items.length>0&&d.items.every(i=>!i.correlation_id&&!(i.data&&i.data.correlation_id))" "  without a request id"
call A GET "/audit/export?format=csv&workflow_id=$W"; expect 200 "the export of one workflow"
nowhere "auth\.login|Anon $S" "  has only that"
call watcher GET "/audit/events?workflow_id=$W"; expect 403 "without audit:read"
call watcher GET "/audit/export?format=csv"; expect 403 "  nor the export"
call B GET "/audit/events?workflow_id=$W"; expect 404 "B filters by A's workflow"
call B GET "/audit/export?format=csv&workflow_id=$W"; expect 404 "  or exports it"
call B GET "/audit/export?format=csv"; expect 200 "B's own export"
nowhere "$FAMILY|HYPERLINK|Main $S|$SECRET" "  has nothing of A's"
call B GET "/audit/events?limit=100&actor_id=${ID[lead]}"; truthy "d.items.length===0" "B filters by A's person"
call B GET "/audit/events?limit=100&entity_type=workflow_instance&entity_id=$RUN"; truthy "d.items.length===0" "  or by A's run"
call B GET "/audit/records/workflow_instance/$RUN"; expect 404 "  or opens its history"

echo "audit: a reviewer's reason"
call A PUT "/submissions/$SM/review" '{"status":"in_review"}'; expect 200 "a response goes to review"
call A PUT "/submissions/$SM/review" '{"status":"rejected","reason":"reviewwords-xyz"}'; expect 200 "a response is rejected with a reason"
call A GET "/audit/events?limit=100&entity_type=submission&entity_id=$SM"; truthy "d.items.some(i=>i.data&&i.data.reason==='reviewwords-xyz')" "the admin reads it in the log"
call auditor GET "/audit/events?limit=100&entity_type=submission&entity_id=$SM"; truthy "d.items.length>0&&d.items.some(i=>i.masked)" "a reader who is no admin gets the entries, marked"
nowhere "reviewwords-xyz" "  without the reason"
call auditor GET "/audit/export?format=csv&entity_type=submission"; expect 200 "nor in the export"
nowhere "reviewwords-xyz" "  nowhere in it"

echo "audit: the log can't be changed, and an edit is found"
same "$(e44 app)" "cx_app:denied cx_app:denied cx_app:denied" "cx_app may not update, delete or truncate"
findings() { call A GET "/audit/events?limit=100&actions=audit.tampering_found"; get "d.items.length"; }
sleep 2; tick 1 audit.verify_chain; same "$(findings)" 0 "the chain as written is whole"
EDITED=$(e44 tamper $RUN); [[ "$EDITED" =~ ^[0-9]+$ ]] || bad "no chained entry to edit: $EDITED :: $(tail -5 "$TMP/state.log" | head -c 600)"
sleep 2; tick 1 audit.verify_chain; same "$(findings)" 1 "the edited entry is found"
call A GET "/audit/events?limit=100&actions=audit.tampering_found"; truthy "d.items[0].data.event_id===$EDITED&&d.items[0].data.problem==='changed'" "  and named"
sleep 2; tick 1 audit.verify_chain; same "$(findings)" 1 "and told once"
call B GET "/audit/events?limit=100&actions=audit.tampering_found"; truthy "d.items.length===0" "  not to B"
STRAY=$(e44 stray $RUN); sleep 2; tick 1 audit.verify_chain; same "$(findings)" 2 "an entry put in beside the chain is found"
call A GET "/audit/events?limit=100&actions=audit.tampering_found"; truthy "d.items.some(i=>i.data.event_id===$STRAY&&i.data.problem==='unchained')" "  and named"

echo "templates"
call A GET /workflows/templates; expect 200 "the templates"; TEMPLATES="$BODY"
truthy "['complaint','expense','hiring','onboarding'].every(k=>d.some(t=>t.key===k))" "the four new ones are there"
for key in complaint expense hiring onboarding; do
  tform "f_$key"
  filled="$(echo "$TEMPLATES" | js "(()=>{const t=d.find(x=>x.key==='$key');const v={form:${FORM[f_$key]},role:$HR,unit:$SHOP};for(const c of t.choose){let o=t.document.nodes.find(n=>n.id===c.node_id);const p=c.field.split('.');for(const k of p.slice(0,-1))o=o[k];o[p.at(-1)]=v[c.kind];}return JSON.stringify(t.document)})()")"
  draft A "T $key" "$filled"; WF[t_$key]=$WID
  call A POST "/workflows/$WID/publish" "" -H "If-Match: $ETAG"; expect 200 "$key is filled and published"
done
respond sender f_expense; SE=$SUB; settle; look "$SE"; E=${WF[t_expense]}
decide lead "$(task_id $E manager)" approved e444; expect 200 "the manager approves the expense"
settle; look "$SE"
decide hr1 "$(task_id $E finance)" approved e445; expect 200 "then finance"
settle; look "$SE"; is $E "r.status==='completed'&&r.outcome==='approved'" "the expense runs to its end"
finish
