#!/usr/bin/env bash
# The fixes of the M3 milestone check (M3_FINDINGS.md), each shown live with plain
# curl, as an attack where that makes sense, against the real database and an API
# signed in as cx_app and cx_system. Needs the 6d7e8f9a0b1c migration.
#
#   B2, C1, C2, C6   one request that is approved, rejected and read by its sender:
#                    who is told why, what a later task shows them, which way it
#                    went, and what is left for who decided once it is over
#   B3, B4           a review of one's own response; a review while a workflow has
#                    it; a workflow that turns approved into rejected, and back
#   B5               a subscription that ended yesterday, and is renewed
#   B6               a form, a wait and another workflow
#   C3               a complaint about one's own manager, about somebody who holds
#                    the role that is asked, and about oneself
#   C7, C5           ids typed into a reassignment; names on a form made anonymous
#   C4, C8           "somebody answered", then anonymous, then erased by the
#                    retention job, with the failed event
#   E3, E4, E5, E6   a new organisation's manager; the head of the unit above; how
#                    many tasks somebody has; what publishing a form breaks
#   E9, E10          too many tests; whether a channel is really on
#   E7               A with a long backlog, and B's one event, message and step
#   health           GET /system/health
#   isolation        B on all of it, compared with an id that nobody has
#
# Two throwaway organisations. In A: a shop with its head, a manager (lead) who
# reviews nothing, one (boss) with the manager role, two of HR, and the sender;
# above it the head of A's own unit; beside it a depot.
#
# The jobs are run by this script's own API and find only these two
# organisations' work: the queues' own queries, with one more condition. What it
# makes for them (events, messages) is dated 30 days ahead, so that no other
# worker takes it, and that API's clock for these two queues is ahead by as much.
# Only a step of a workflow that is due now could be taken by another API, in the
# seconds before the next tick. Nobody can wait for a deadline or for retention, so
# the script moves the times of its own rows.
#
# Sent: Teams posts to a stand-in (e2e/mock-teams.mjs). Email and Slack go to the
# API's log ("log" providers), SMS and WhatsApp are off. The addresses are at
# example.com. One file is stored and removed.
#
# Needs both roles' URLs: from cx-api/db-roles/.env (scripts.py db:roles) if
# it's there, or else from cx-api/.env. Needs JOBS_CRON_SECRET, SECRETS_KEY, S3_*
# (cx-api/.env) and Redis. The two APIs that workflow-deadlines-lib.sh starts, on
# $PORT (default 8044) and $PORT2 (8045), are replaced by one on $PORT. The
# stand-in is on $MOCK_TEAMS_PORT (9420). All are stopped at the end.
# Writes: the two organisations of the isolation fixture (tag m3fixes) and
# everything in them, their events too, removed at the end (KEEP=1 keeps them). One
# employee of A is a platform admin for a moment, with a password made up for it.
# Only the audit log keeps its entries, as always.
#   Usage: bash e2e/m3-fixes-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/m3-fixes-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
PORT="${PORT:-8044}"
PORT2="${PORT2:-8045}"
TPORT="${MOCK_TEAMS_PORT:-9420}"
SELF=m3-fixes-curl.sh TAG=m3fixes NET=243 SLACK=log PHONES=""
# the run takes longer than a sign-in lasts by default
export ACCESS_TOKEN_EXPIRE_MINUTES=180
# small batches, so that a backlog of 40 can't fit in one
BATCH=15
export EVENTS_RELAY_BATCH_SIZE=$BATCH NOTIFICATIONS_DELIVER_BATCH_SIZE=$BATCH WORKFLOWS_RUN_BATCH_SIZE=$BATCH
export EVENTS_RELAY_MAX_SECONDS=100 NOTIFICATIONS_DELIVER_MAX_SECONDS=100
export CONNECTORS_TESTS_PER_MINUTE=10
# shellcheck source=workflow-deadlines-lib.sh
. "$(dirname "$0")/workflow-deadlines-lib.sh" || exit 2

# --- the API ---------------------------------------------------------------------------------

cat > "$TMP/fixes_api.py" <<'PYEOF'
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.getcwd())
import uvicorn  # noqa: E402
from sqlalchemy import event  # noqa: E402

from main import app  # noqa: E402
from modules.events import repository as events_repo, service as events  # noqa: E402
from modules.events.model import OutboxEvent  # noqa: E402
from modules.notifications import repository as messages_repo  # noqa: E402
from modules.notifications.model import NotificationDelivery  # noqa: E402
from modules.retention import repository as retention_repo  # noqa: E402
from modules.workflow_tasks import repository as tasks_repo  # noqa: E402
from modules.workflow_tasks.model import WorkflowTask  # noqa: E402
from modules.workflows import repository as workflows_repo  # noqa: E402
from modules.workflows.model import WorkflowInstance  # noqa: E402

port, own = int(sys.argv[1]), {int(o) for o in sys.argv[2:4]}
AWAY = timedelta(days=30)
AHEAD = AWAY + timedelta(minutes=1)


# --- the queues: the app's own queries, for these two organisations

def only_ours(module, name, column):
    real = getattr(module, name)
    setattr(module, name, lambda now: (*real(now), column.in_(own)))


only_ours(events_repo, "_due", OutboxEvent.organisation_id)
only_ours(messages_repo, "_due", NotificationDelivery.organisation_id)
only_ours(workflows_repo, "_due", WorkflowInstance.organisation_id)
only_ours(tasks_repo, "_timer_due", WorkflowTask.organisation_id)


class Ours:
    """A session whose one statement changes nothing of anybody else's."""

    def __init__(self, db, column):
        self.db, self.column = db, column

    def execute(self, statement):
        return self.db.execute(statement.where(self.column.in_(own)))


skip_ended = messages_repo.skip_due_of_ended_subscriptions
messages_repo.skip_due_of_ended_subscriptions = lambda db, *, today: skip_ended(
    Ours(db, NotificationDelivery.organisation_id), today=today)
remove_events = retention_repo.delete_events_of_removed_responses
retention_repo.delete_events_of_removed_responses = lambda db: remove_events(Ours(db, OutboxEvent.organisation_id))
with_a_period = retention_repo.organisation_ids_with_retention
retention_repo.organisation_ids_with_retention = lambda db: [i for i in with_a_period(db) if i in own]


# --- and nobody else takes their work: it is dated ahead, and so is the clock here

@event.listens_for(OutboxEvent, "before_insert")
def put_off_event(_mapper, _connection, row):
    if row.organisation_id in own:
        row.available_at = datetime.now(timezone.utc) + AWAY


@event.listens_for(NotificationDelivery, "before_insert")
def put_off_message(_mapper, _connection, row):
    if row.organisation_id in own:
        row.next_attempt_at = datetime.now(timezone.utc) + AWAY


real_now, claim, release = events._now, messages_repo.claim_due, messages_repo.release
events._now = lambda: real_now() + AHEAD
messages_repo.claim_due = lambda db, *, now, limit, hold: claim(db, now=now + AHEAD, limit=limit, hold=hold)
messages_repo.release = lambda db, claimed, *, held_until: release(db, claimed, held_until=held_until + AHEAD)
uvicorn.run(app, host="127.0.0.1", port=port)
PYEOF

echo "the API that works for these two organisations only"
kill "$API2_PID" 2>/dev/null; wait "$API2_PID" 2>/dev/null; API2_PID=""
kill "$API_PID" 2>/dev/null; wait "$API_PID" 2>/dev/null; API_PID=""
for _ in $(seq 1 60); do curl -s -o /dev/null --max-time 2 "$API/docs" || break; sleep 0.5; done
curl -s -o /dev/null --max-time 2 "$API/docs" && stop "the lib's API at $API didn't stop"
(cd "$API_DIR" && PYTHONUTF8=1 exec "$PY" "$TMP/fixes_api.py" "$PORT" "$A_ORG" "$B_ORG" >> "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90 "$TMP/api.log"
BODY="$(curl -s "$API/openapi.json")"
[ "$(get "['/system/health','/workflows/affected-by-form/{form_id}','/employees/{employee_id}/open-tasks'].every(p=>d.paths[p])" 2>/dev/null)" = true ] \
  || stop "this cx-api doesn't have the fixes of the M3 check"

# --- helpers ---------------------------------------------------------------------------------

COMMENT="Marzipan$S"     # what whoever rejects writes: for the sender
LATER="Everest$S"        # what whoever approves writes: not for the sender
NOBODY=999999999         # an id that isn't there
PROOF="$TMP/proof.pdf"; printf '%%PDF-1.4 m3 fixes %s\n' "$S" > "$PROOF"
declare -A ID            # ID[lead]: an employee

nowhere() { # nowhere WORDS WHAT: none of them (a|b|c) anywhere in the answer
  local at
  if [ -z "$BODY" ]; then bad "$2 :: no answer to search"
  elif at="$(printf '%s' "$BODY" | tr '\r\n' '  ' | grep -aoE ".{0,60}($1).{0,60}" | head -1 | grep .)"; then bad "$2 :: ...$at..."
  else pass "$2"; fi
}
# as_unknown JAR METHOD PATH ID [JSON] [extra curl args...]: with ID in place of the
# @, a 404, and to the letter what an id that nobody has gets
as_unknown() {
  local jar="$1" method="$2" path="$3" id="$4"; shift 4
  call "$jar" "$method" "${path//@/$id}" "$@"
  local code="$CODE" body="$BODY"
  call "$jar" "$method" "${path//@/$NOBODY}" "$@"
  if [ "$code" = 404 ] && [ "$CODE" = 404 ] && [ -n "$body" ] && [ "$body" = "$BODY" ]; then
    pass "404 $jar: $method $path, as for an id that nobody has"
  else bad "$code $jar: $method $path (an id that nobody has: $CODE) :: $(printf '%s' "$body" | head -c 200) / $(printf '%s' "$BODY" | head -c 200)"; fi
}
perm_ids() { # perm_ids "RESOURCE:ACTION ...": their ids, as JSON
  js "JSON.stringify('$1'.split(' ').filter(Boolean).map(n=>d.find(p=>p.resource+':'+p.action===n).id))" < "$TMP/permissions"
}
make_role() { # make_role NAME "RESOURCE:ACTION ...": ROLE
  call A POST /roles "{\"name\":\"$1 $S\",\"permission_ids\":$(perm_ids "$2")}"; need 201 "A's role $1"; ROLE=$(get d.id)
}
# form_of JAR KEY NAME [MORE_JSON]: the lib's form, with a file question too
form_of() {
  call "$1" POST /forms "{\"name\":\"$3 $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"]${4:-},\"fields\":[
    {\"key\":\"leave_type\",\"question\":\"Leave type\",\"type\":\"single_choice\",\"options\":[\"Annual\",\"Sick\",\"Unpaid\"],\"is_required\":true,\"order\":0},
    {\"key\":\"reason\",\"question\":\"Reason\",\"type\":\"long_text\",\"order\":1},
    {\"key\":\"proof\",\"question\":\"Proof\",\"type\":\"file\",\"order\":2}]}"
  need 201 "$1's form $3"; F[$2.form]=$(get d.id)
  local key; for key in leave_type reason proof; do F[$2.$key]=$(get "d.fields.find(f=>f.key==='$key').id"); done
}
upload() { # upload JAR FORM_KEY: as the browser does; the file's id goes to $TMP/id.file
  call "$1" POST /files/uploads "{\"purpose\":\"form_answer\",\"name\":\"proof.pdf\",\"content_type\":\"application/pdf\",\"size\":$(wc -c < "$PROOF" | tr -d ' '),\"form_id\":${F[$2.form]},\"field_id\":${F[$2.proof]}}"
  need 201 "$1 starts an upload"
  local file url type code; file=$(get d.file.id); url="$(get d.upload.url)"; type="$(get "d.upload.headers['Content-Type']")"
  code="$(curl -s -o /dev/null -w '%{http_code}' --retry 4 --retry-all-errors --retry-delay 2 -X PUT -H "Content-Type: $type" --data-binary "@$PROOF" "$url")"
  [ "$code" = 200 ] || stop "the storage answered $code to $1's upload"
  call "$1" POST "/files/$file/complete"; need 200 "$1 completes the upload"
  echo "$file" > "$TMP/id.file"
}
# respond NAME JAR FORM_KEY [ABOUT|-] [file]: a response; its id goes to a file, for `answered`
respond() {
  local about="" proof="" id
  [ "${4:--}" = - ] || about=",\"subject_employee_id\":$4"
  if [ "${5:-}" = file ]; then upload "$2" "$3"; proof=",\"${F[$3.proof]}\":{\"file_id\":$(cat "$TMP/id.file")}"; fi
  call "$2" POST /submissions/start "{\"form_id\":${F[$3.form]}$about}"; need 201 "$2 starts $1"; id=$(get d.id)
  call "$2" POST "/submissions/$id/submit" "{\"answers\":{\"${F[$3.leave_type]}\":\"Annual\",\"${F[$3.reason]}\":\"$SECRET\"$proof}}"
  need 200 "$2 submits $1"; echo "$id" > "$TMP/sub.$1"
}
answered() { local name; for name in "$@"; do SUB[$name]=$(cat "$TMP/sub.$name" 2>/dev/null); [[ "${SUB[$name]}" =~ ^[0-9]+$ ]] || stop "no response $name"; done; }
# settle SUBMISSION...: ticks until every event of these responses is handled and none
# of their runs is between two steps. BODY is then their state, as the lib has it
settle() {
  local i left=""
  for i in $(seq 1 12); do
    tick 1 events.relay workflows.run
    left="$(api_py - "$A_ORG" "$B_ORG" "$@" 2>>"$TMP/state.log" <<'PYEOF' | tail -1 | tr -d '\r'
import sys
from sqlalchemy import bindparam, text
from db import system_session

LEFT = text("""
select (select count(*) from event_outbox e where e.status = 'pending' and e.organisation_id in :orgs
          and e.aggregate_type = 'submission' and e.aggregate_id in :subs)
     + (select count(*) from workflow_instances i where i.status = 'running' and i.organisation_id in :orgs and i.submission_id in :subs)
""").bindparams(bindparam("orgs", expanding=True), bindparam("subs", expanding=True))
with system_session() as db:
    print(db.scalar(LEFT, {"orgs": [int(o) for o in sys.argv[1:3]], "subs": [int(s) for s in sys.argv[3:]]}))
PYEOF
)"
    [ "$left" = 0 ] && break
    sleep 2
  done
  [ "$left" = 0 ] || bad "the events and steps of these responses were all handled: '$left' left :: $(tail -1 "$TMP/state.log" | head -c 300)"
  state "$@"
}
# task RUN NODE [POSITION] -> TASK, of what `state` read
task() {
  TASK=$(get "(d['$1']?.tasks.filter(t=>t.node==='$2')[${3:-0}]||{id:''}).id")
  [[ "$TASK" =~ ^[0-9]+$ ]] || stop "$1 has no task at $2 :: $(printf '%s' "$BODY" | head -c 600)"
}
# doc NODES LINKS: a workflow document. NODES: [id, type, name, config]; LINKS: [source,
# port, target]. Written as JS. People are told in the app only, unless it says otherwise
doc() {
  node -e '
const [nodes, links] = process.argv.slice(1).map((text) => (0, eval)("(" + text + ")"));
const told = { channels: ["in_app"] };
const defaults = { trigger: { events: ["submission.submitted"] }, approval: told, task: told, end: told };
console.log(JSON.stringify({
  schema: "workflow/1.0",
  nodes: nodes.map(([id, type, name, config], i) => ({ id, type, name, position: { x: 40, y: 170 * i }, config: { ...defaults[type], ...config } })),
  edges: links.map(([source, port, target], i) => ({ id: "e" + i, source, port, target })),
}));' "$1" "$2"
}
person() { echo "{kind:'employee',employee_id:${ID[$1]}}"; }
MANAGER="{kind:'manager',of:'requester',levels:1}"
ENDS="['ok','end','',{outcome:'approved'}],['no','end','',{outcome:'rejected'}]"
asks() { # asks FORM_KEY STEP_NAME CONFIG: trigger -> an approval -> approved / rejected
  doc "[['t','trigger','',{form_id:${F[$1.form]}}],['ask','approval','$2',$3],$ENDS]" "[['t','next','ask'],['ask','approved','ok'],['ask','rejected','no']]"
}
errand() { # errand FORM_KEY STEP_NAME WHO: trigger -> a task -> the end
  doc "[['t','trigger','',{form_id:${F[$1.form]}}],['ask','task','$2',{assignees:[$3]}],['e','end','',{}]]" "[['t','next','ask'],['ask','next','e']]"
}
LATE="deadline:{amount:8,unit:'hours',clock:'business',remind_at_percent:null,escalation:{kind:'reassign',to:{kind:'unit_head',of:'requester'}}}"
# in_db WHAT ARGS...: what no request can do, only in this script's organisations
#   end yesterday|none               A's subscription
#   age SUBMISSION                   answered 400 days ago
#   fail SUBMISSION WORDS            its event was given up on, with an error that quotes them
#   kept SUBMISSION                  prints how many messages, deliveries and events are about it
#   backlog events|messages|steps    40 of A's, older than anything of B's (steps: WORKFLOW)
#   left events|messages|steps       prints how many of those 40 still wait
in_db() {
  api_py - "$TAG" "$A_ORG" "$B_ORG" "$@" 2>"$TMP/in_db.log" <<'PYEOF' | tail -1 | tr -d '\r'
import json
import sys
from datetime import datetime, timedelta, timezone
from sqlalchemy import text
import models  # noqa: F401
from db import system_session
from modules.events.model import OutboxEvent
from modules.notifications.model import NotificationDelivery
from modules.workflows.model import WorkflowInstance
from scripts import _e2e_isolation_names

tag, a, b, what, *rest = sys.argv[1:]
a, b, now, SIZE = int(a), int(b), datetime.now(timezone.utc), 40
# after what other workers look at, and before what this script's API makes now
AWAY = now + timedelta(days=29)
with system_session() as db:
    names = _e2e_isolation_names(tag)
    if [db.scalar(text("select name from organisations where id = :o"), {"o": o}) for o in (a, b)] != [names["A"], names["B"]]:
        sys.exit("not this script's organisations")

    def run(sql, **params):
        return db.execute(text(sql), {"a": a, "b": b, **params})

    done = 1
    if what == "end":
        day = (now - timedelta(days=1)).date() if rest[0] == "yesterday" else None
        done = run("update organisations set subscription_end = :day where id = :a", day=day).rowcount
    elif what == "age":
        done = run("update submissions set submitted_at = now() - interval '400 days', started_at = now() - interval '400 days' "
                   "where id = :s and organisation_id = :a", s=int(rest[0])).rowcount
    elif what == "fail":
        done = run("update event_outbox set status = 'failed', last_error = :e where organisation_id = :a and aggregate_type = 'submission' "
                   "and aggregate_id = :s and event_type = 'submission.submitted'", s=int(rest[0]), e=f"handler: {rest[1]}").rowcount
    elif what == "kept":
        done = " ".join(str(n) for n in run(
            "select (select count(*) from notifications where organisation_id in (:a, :b) and params->>'submission_id' = :t), "
            "(select count(*) from notification_deliveries where organisation_id in (:a, :b) and params->>'submission_id' = :t), "
            "(select count(*) from event_outbox where organisation_id in (:a, :b) and aggregate_type = 'submission' and aggregate_id = :s)",
            s=int(rest[0]), t=rest[0]).one())
    elif what == "backlog":
        if rest[0] == "events":
            db.add_all([OutboxEvent(event_type="m3.nothing", aggregate_type="m3", aggregate_id=i, organisation_id=a, payload={},
                                    available_at=AWAY) for i in range(1, SIZE + 1)])
        elif rest[0] == "messages":
            db.add_all([NotificationDelivery(organisation_id=a, channel="email", address=f"backlog{i}@example.com", template="system.message",
                                             params={"title": "Backlog", "body": "Backlog"}, locale="en", status="pending", attempts=0,
                                             next_attempt_at=AWAY, created_at=now) for i in range(SIZE)])
        else:
            version = run("select current_version_id from workflows where id = :w and organisation_id = :a", w=int(rest[1])).scalar_one()
            db.add_all([WorkflowInstance(organisation_id=a, workflow_id=int(rest[1]), version_id=version, current_node_id="e", status="running",
                                         available_at=now - timedelta(hours=1)) for _ in range(SIZE)])
    elif what == "left":
        done = run({
            "events": "select count(*) from event_outbox where organisation_id = :a and event_type = 'm3.nothing' and status = 'pending'",
            "messages": "select count(*) from notification_deliveries where organisation_id = :a and address like 'backlog%' and status = 'pending'",
            "steps": "select count(*) from workflow_instances where organisation_id = :a and submission_id is null and status = 'running'",
        }[rest[0]]).scalar_one()
    db.commit()
    print(done)
PYEOF
}
did() { # did WHAT ARGS...: in_db, which must have changed something
  local n; n="$(in_db "$@")"
  [[ "$n" =~ ^[1-9][0-9]*$ ]] || stop "$* :: '$n' $(tail -1 "$TMP/in_db.log" | head -c 300)"
}
review() { call "$1" PUT "/submissions/$2/review" "$3"; }   # review JAR SUBMISSION JSON

# --- setup -----------------------------------------------------------------------------------

echo "setup: people"
call A GET /roles/permissions; need 200 "the permissions"; printf '%s' "$BODY" > "$TMP/permissions"
call A GET "/roles?limit=200"; need 200 "A's roles"; IS_MANAGER=$(get "d.items.find(r=>r.name==='manager').id"); IS_ADMIN=$(get "d.items.find(r=>r.is_system).id")
make_role HR ''; HR=$ROLE
make_role Solo ''; SOLO=$ROLE
make_role Watcher workflows:read; WATCHES=$ROLE
make_role Publisher workflows:publish; PUBLISHES=$ROLE
make_role Auditor audit:read; AUDITS=$ROLE
make_role Creator 'forms:create forms:read forms:update'; CREATES=$ROLE
unit() { call A POST /units "{\"name\":\"$1 $S\",\"type\":\"branch\",\"organisation_id\":$A_ORG,\"parent_unit_id\":$A_UNIT}"; need 201 "the unit $1"; UNIT_ID=$(get d.id); }
unit Shop; SHOP=$UNIT_ID; unit Depot; DEPOT=$UNIT_ID
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in again"   # the token lists the units there were
PADMIN_EMAIL="wd-padmin-$S@example.com"; PADMIN_PASSWORD="$(node -e 'console.log(require("crypto").randomBytes(18).toString("hex"))')"
padmin() { # signs in later, once they are one
  call A POST /employees "{\"first_name\":\"padmin\",\"last_name\":\"$FAMILY\",\"username\":\"wd_padmin_$S\",\"email\":\"$PADMIN_EMAIL\",\"password\":\"$PADMIN_PASSWORD\",\"unit_id\":$A_UNIT,\"role_id\":$IS_ADMIN}"
  need 201 "A's employee padmin"
}
together "hire A lead $SHOP ''; hire A head $SHOP ''; hire A boss $SHOP ',\"role_id\":$IS_MANAGER'; hire A hr1 $SHOP ',\"role_id\":$HR'" \
  "hire A hr2 $SHOP ',\"role_id\":$HR'; hire A solo $SHOP ',\"role_id\":$SOLO'; hire A top $A_UNIT ''; hire A far $DEPOT ''" \
  "hire A watcher $SHOP ',\"role_id\":$WATCHES'; hire A publisher $SHOP ',\"role_id\":$PUBLISHES'; hire A auditor $SHOP ',\"role_id\":$AUDITS'; hire A creator $SHOP ',\"role_id\":$CREATES'" \
  "hire B bsender $B_UNIT ''; padmin"
hire A sender "$SHOP" ",\"manager_id\":$(cat "$TMP/id.lead")"
for name in lead head boss hr1 hr2 solo top far watcher publisher auditor creator bsender sender; do
  ID[$name]="$(cat "$TMP/id.$name")"; [[ "${ID[$name]}" =~ ^[0-9]+$ ]] || stop "$name has no id"
done
LEAD=${ID[lead]}; HEAD=${ID[head]}; TOP=${ID[top]}; SENDER=${ID[sender]}; HR1=${ID[hr1]}; HR2=${ID[hr2]}; BOSS=${ID[boss]}
call A PATCH "/units/$SHOP" "{\"head_employee_id\":$HEAD}"; need 200 "the head of the shop"
call A PATCH "/units/$A_UNIT" "{\"head_employee_id\":$TOP}"; need 200 "the head of the unit above"

echo "E10: whether a channel is really on"
FLOW="flowa$S"
call A PUT /teams "{\"webhook_url\":\"$MOCK/powerautomate/automations/direct/workflows/$FLOW/triggers/manual/paths/invoke?api-version=1&sv=1.0&sig=aaaaaaaaaaaa\"}"
expect 200 "A sets its Teams webhook"; truthy "d.configured===true&&d.channel_on===true" "  and is told that this server sends on Teams"
call A PUT /slack "{\"webhook_url\":\"$MOCK/services/TA$S/B1/aaaaaaaaaaaaaaaa\"}"
expect 200 "A sets its Slack webhook"; truthy "d.configured===true&&d.channel_on===false" "  and is told that this server only writes Slack messages down"
for which in teams slack; do call A GET /$which; truthy "d.configured===true&&d.channel_on===$([ $which = teams ] && echo true || echo false)" "  read again: $which"; done
call B GET /teams; truthy "d.configured===false&&d.channel_on===true" "B, without a webhook, is told the same of the server"

echo "E3: a new organisation's manager may see dashboards"
call A GET "/roles/$IS_MANAGER"; truthy "d.permissions.some(p=>p.resource==='dashboards'&&p.action==='read')&&!d.permissions.some(p=>p.resource==='dashboards'&&p.action!=='read')" "the manager role has dashboards:read, and no more of them"
call boss GET /dashboards; expect 200 "a manager opens them"
call sender GET /dashboards; refused 403 auth.permissions_missing "somebody without a role doesn't"

echo "setup: forms and workflows"
ABOUT=',"settings":{"subject":{"employee":"optional","unit":"off"}}'; ANONYMOUS=',"settings":{"anonymous":true}'
# one after the other: F is this shell's
for one in why:Why own:Own held:Held turn:Turn back:Back ended:Ended later:Later up:Up asked:Asked nothing:Nothing; do form_of A "${one%%:*}" "${one#*:}"; done
form_of A about About "$ABOUT"; form_of A anon Anon "$ANONYMOUS"; form_of creator mine Mine
form_of A named Named ",\"settings\":{\"notify\":{\"employee_ids\":[$BOSS],\"channels\":[\"in_app\",\"email\"]}}"
form_of B b Theirs ",\"settings\":{\"notify\":{\"employee_ids\":[$B_ADMIN],\"channels\":[\"in_app\",\"email\"]}}"
mark() { echo "['$1','action','',{run:{action:'submission.set_review_status',status:'$2'}}]"; }
publish A Why "$(doc "[['t','trigger','',{form_id:${F[why.form]}}],
  ['c','condition','Kind',{branches:[{id:'yearlyport',label:'Yearlylabel',when:{'==':[{var:'q.leave_type'},'Annual']}}]}],
  ['first','approval','First look',{approvers:[$(person top)]}],['ask','approval','Manager approval',{approvers:[$MANAGER],comment_required_on_reject:true}],
  ['read','task','Read it',{assignees:[{kind:'requester'}]}],['ok','end','',{outcome:'approved'}],
  ['no','end','',{outcome:'rejected',channels:['in_app','email','slack','teams']}]]" \
  "[['t','next','c'],['c','yearlyport','first'],['c','default','ok'],['first','approved','ask'],['first','rejected','no'],['ask','approved','ok'],['ask','rejected','read'],['read','next','no']]")"
publish A Held "$(doc "[['t','trigger','',{form_id:${F[held.form]}}],['ask','approval','Held',{approvers:[$MANAGER]}],$(mark yes approved),$(mark not rejected),$ENDS]" \
  "[['t','next','ask'],['ask','approved','yes'],['ask','rejected','not'],['yes','next','ok'],['not','next','no']]")"
# these two set the review before they ask, and may then have to turn it round
publish A Turn "$(doc "[['t','trigger','',{form_id:${F[turn.form]}}],$(mark yes approved),['ask','approval','Turn',{approvers:[$MANAGER]}],$(mark not rejected),$ENDS]" \
  "[['t','next','yes'],['yes','next','ask'],['ask','approved','ok'],['ask','rejected','not'],['not','next','no']]")"
publish A Back "$(doc "[['t','trigger','',{form_id:${F[back.form]}}],$(mark not rejected),['ask','approval','Back',{approvers:[$MANAGER]}],$(mark yes approved),$ENDS]" \
  "[['t','next','not'],['not','next','ask'],['ask','rejected','no'],['ask','approved','yes'],['yes','next','ok']]")"
publish A Ended "$(asks ended 'Ended' "{approvers:[$MANAGER],$LATE}")"
publish A Later "$(asks later 'Later' "{approvers:[$MANAGER]}")"
IN_HR="{kind:'role',of:'requester',role_id:$HR,unit_id:$SHOP}"
publish A Complaint "$(asks about 'Complaint' "{approvers:[$MANAGER,$IN_HR]}")"
publish A Alone "$(asks about 'Alone' "{approvers:[$MANAGER]}")"
publish A Errand "$(errand about 'Errand' "$IN_HR")"
publish A Self "$(errand about 'Self' "{kind:'requester'}")"
publish A Up "$(asks up 'Up' "{approvers:[$(person head)],$LATE}")"
publish A Solo "$(errand up 'Solo' "{kind:'role',of:'requester',role_id:$SOLO,unit_id:$SHOP}")"
publish A Asked "$(doc "[['t','trigger','',{form_id:${F[asked.form]},filter:{'==':[{var:'q.leave_type'},'Annual']}}],['e','end','',{}]]" "[['t','next','e']]")"; ASKED=$(get d.id)
publish A Nothing "$(doc "[['t','trigger','',{form_id:${F[nothing.form]}}],['e','end','',{}]]" "[['t','next','e']]")"; NOTHING=$(get d.id)
publish B Quick "$(doc "[['t','trigger','',{form_id:${F[b.form]}}],['e','end','',{}]]" "[['t','next','e']]")"

echo "setup: responses"
together "respond why sender why - file; respond held sender held; respond given sender held; respond turn sender turn; respond back sender back; respond e1 sender ended; respond e2 sender ended; respond z1 sender later; respond z2 sender later" \
  "respond own1 A own; respond own2 boss own; respond own4 boss anon; respond own3 creator mine" \
  "respond b0 bsender b"
# about their own manager, about one of HR, about themselves
together "respond c1 sender about $LEAD; respond c2 sender about $HR1; respond c3 sender about $SENDER; respond u1 sender up"
answered why held given turn back e1 e2 z1 z2 own1 own2 own3 own4 c1 c2 c3 u1 b0
FILE=$(cat "$TMP/id.file")
W=${SUB[why]}; H=${SUB[held]}; G=${SUB[given]}; Z1=${SUB[z1]}; Z2=${SUB[z2]}; C1=${SUB[c1]}; C2=${SUB[c2]}; C3=${SUB[c3]}; E1=${SUB[e1]}; E2=${SUB[e2]}; U1=${SUB[u1]}
STARTED_ONES=("$W" "$H" "$G" "${SUB[turn]}" "${SUB[back]}" "$E1" "$E2" "$Z1" "$Z2" "$C1" "$C2" "$C3" "$U1" "${SUB[b0]}")
settle "${STARTED_ONES[@]}"
ALL="$BODY"
truthy "['$W','$H','${SUB[turn]}','${SUB[back]}','$E1','$E2','$Z1','$Z2','$C1/Complaint','$C1/Errand','$C1/Self','$C2/Alone','$C3/Self','$U1/Up','$U1/Solo'].every(k=>d[k]&&d[k].status==='waiting')" "the workflows wait for somebody"

# --- one request, rejected ---------------------------------------------------------------------

echo "B2, C1, C2, C6: a request is approved, then rejected"
task "$W" first; T_FIRST=$TASK; RUN=$(get "d[$W].run")
opens_file() { # opens_file JAR STATUS WHAT: the file of that response, a link to it and the list
  call "$1" GET "/files/$FILE"; expect "$2" "$3: the file"
  call "$1" GET "/files/$FILE/link"; expect "$2" "  a link to it"
}
call top GET "/workflow-tasks/$T_FIRST"; truthy "d.request.answers.some(a=>a.answer==='$SECRET')&&d.why.conditions[0].branch==='Yearlylabel'" "the first asked reads the answers, and which way it came"
opens_file top 200 "  and opens"
call sender GET "/submissions/$W"; truthy "d.decision.status==='pending'&&d.decision.reason===null" "its sender reads that it is under way"
decide top "$T_FIRST" approved why-top "$LATER"; expect 200 "the first approves, with a comment"
settle "$W"; task "$W" ask; T_ASK=$TASK
call lead GET "/workflow-tasks/$T_ASK/history"; truthy "d.some(t=>t.comment==='$LATER')" "the next one asked reads it"
decide lead "$T_ASK" rejected why-none; refused 422 workflow_tasks.comment_required "a rejection without a comment"
decide lead "$T_ASK" rejected why-lead "$COMMENT"; expect 200 "with one it is saved"
settle "$W"; task "$W" read; T_READ=$TASK
call sender GET "/workflow-tasks/$T_READ"; expect 200 "the sender is given a later step of it"
truthy "d.can_decide&&d.why.conditions.length===0" "  which doesn't say what it was judged by"; nowhere "$LATER|Yearlylabel|yearlyport" "  in any part of it"
call sender GET "/workflow-tasks/$T_READ/history"; truthy "d.length===3&&d.filter(t=>t.comment!==null).map(t=>t.comment).join()==='$COMMENT'" "  the history has why it was rejected, and no other comment"; nowhere "$LATER" "  not the one of who approved"
call top GET "/workflow-tasks/$T_FIRST"; truthy "d.request!==null&&d.why.conditions.length===1" "while it runs, who decided still reads the request"
opens_file top 200 "  and opens"
together "call sender GET '/workflow-tasks/$T_ASK'; refused 404 workflow_tasks.not_found 'the sender can'\''t open the approval itself'" \
  "call boss GET '/workflow-tasks/$T_ASK'; refused 404 workflow_tasks.not_found 'nor can a colleague'" \
  "call watcher GET '/workflow-tasks/$T_ASK/history'; truthy \"d.length===3&&d.every(t=>t.comment===null)\" 'with workflows:read alone the history has no comment'"
decide sender "$T_READ" "done" why-sender; expect 200 "the sender marks it as read"
settle "$W"
holds "$W" "r.status==='completed'&&r.outcome==='rejected'" "it ends rejected"

echo "  B2: who is told why"
holds "$W" "r.told.rejected_because.length===1&&(m=>m.to===$SENDER&&m.link==='/submissions/mine'&&m.params.reason==='$COMMENT')(r.told.rejected_because[0])&&r.told.rejected.length===0" "the sender, once, in the app"
holds "$W" "(l=>l.length===1&&l[0].channel==='email'&&l[0].to===$SENDER&&l[0].params.reason==='$COMMENT')(r.sent.rejected_because)" "  and by email"
holds "$W" "(l=>l.map(m=>m.channel).sort().join()==='slack,teams'&&l.every(m=>m.to===null&&m.template==='workflow.rejected'&&!('reason' in m.params)))(r.sent.rejected)" "Slack and Teams are told that it was rejected, and not why"
holds "$W" "!JSON.stringify([r.told,r.sent,r.log]).includes('$LATER')&&!JSON.stringify(r.log).includes('$COMMENT')" "nobody is told what the one who approved wrote, and the log has neither"
tick 1 notifications.deliver
BODY="$(curl -s "$MOCK/__state")"
truthy "(l=>l.length===1&&!JSON.stringify(l).includes('$COMMENT'))(d.filter(p=>p.id==='$FLOW'&&JSON.stringify(p.payload).includes('Not approved: Why $S')))" "what reached Teams has no reason in it"
same "$(grep -aA2 'slack (not sent)' "$TMP/api.log" | grep -ac "$COMMENT")" 0 "nor has the Slack message"
call sender GET "/notifications?limit=100&locale=ar"; truthy "d.items.some(n=>n.title==='لم تتم الموافقة: Why $S'&&n.body.includes('السبب: $COMMENT'))" "the sender reads it in Arabic too"
for who in A lead top boss hr1; do call $who GET "/notifications?limit=100&locale=en"; nowhere "$COMMENT" "$who's bell doesn't have it"; done
call sender GET "/submissions/$W"; truthy "d.decision.status==='rejected'&&d.decision.reason==='$COMMENT'&&d.decision.decided_at" "their own response says it, with the reason"
call sender GET "/submissions?limit=100"; truthy "d.items.find(i=>i.id===$W).decision.reason==='$COMMENT'" "  in the list too"
for who in A boss; do call $who GET "/submissions/$W"; truthy "d.decision===null&&d.review" "$who, who reviews it, isn't told"; nowhere "$COMMENT|$LATER" "  what an approver wrote"; done

echo "  C6: what is left for those who decided"
for one in "top $T_FIRST approved $LATER $COMMENT" "lead $T_ASK rejected $COMMENT $LATER"; do
  read -r who id outcome mine theirs <<< "$one"
  call "$who" GET "/workflow-tasks/$id"; truthy "d.outcome==='$outcome'&&d.comment==='$mine'&&d.request===null&&d.why.conditions.length===0" "$who reads what they decided and wrote"; nowhere "$SECRET|$theirs|Yearlylabel|proof\\.pdf" "  and nothing of the request"
  call "$who" GET "/workflow-tasks/$id/history"; truthy "d.length===3&&d.filter(t=>t.comment!==null).map(t=>t.comment).join()==='$mine'" "  the history has their own comment only"
  opens_file "$who" 404 "  no longer opens"
  call "$who" GET "/files?attached_type=submission&attached_id=$W"; refused 403 submissions.view_denied "  nor a list of them"
  call "$who" POST "/workflow-tasks/$id/decide" "{\"outcome\":\"$outcome\",\"decision_key\":\"why-$who-$S\"}"; expect 200 "  the same decision sent again is answered"; nowhere "$SECRET|$theirs" "  without the request"
done
call lead GET "/submissions/$W"; refused 403 submissions.view_denied "nor can they open the response"
call sender GET "/files/$FILE"; expect 200 "its sender still opens their own file"
call boss GET "/files/$FILE"; expect 200 "and so does who reviews the responses of the shop"
call sender GET "/workflow-tasks/$T_READ/history"; truthy "d.filter(t=>t.comment!==null).map(t=>t.comment).join()==='$COMMENT'" "its sender still reads why, and only that"

echo "  C2: which way the condition went"
PASSED="i=>i.action==='workflow.step'&&i.data.node==='c'"
call watcher GET "/audit/records/workflow_instance/$RUN?limit=100"; expect 200 "with workflows:read alone one reads the run's history"
truthy "(l=>l.length===1&&!('port' in l[0].data)&&!('branch_index' in l[0].data))(d.items.filter($PASSED))" "  but not which way it went"; nowhere "yearlyport" "  in any part of it"
call auditor GET "/audit/events?entity_type=workflow_instance&entity_id=$RUN&limit=200"; expect 200 "with audit:read alone one reads it in the log"
truthy "(l=>l.length===1&&!('port' in l[0].data)&&!('branch_index' in l[0].data))(d.items.filter($PASSED))" "  and not that either"; nowhere "yearlyport" "  in any part of it"
for path in "/audit/records/workflow_instance/$RUN?limit=100" "/audit/events?entity_type=workflow_instance&entity_id=$RUN&limit=200"; do
  call A GET "$path"; truthy "(l=>l.length===1&&l[0].data.port==='yearlyport'&&l[0].data.branch_index===0)(d.items.filter($PASSED))" "an admin, who reviews the response, does: ${path%%\?*}"
done

# --- reviews by hand ----------------------------------------------------------------------------

echo "B3: nobody reviews their own response"
for one in "A own1 an admin" "boss own2 a manager" "creator own3 who made the form" "boss own4 a manager, on an anonymous form"; do
  read -r who name what <<< "$one"; sub=${SUB[$name]}
  for body in '{"status":"in_review"}' '{"status":"approved"}' '{"due_at":"2030-01-01T09:00:00Z"}'; do review "$who" "$sub" "$body"; refused 403 submissions.review_own "$what: $body"; done
done
for name in own2 own4; do
  call A GET "/submissions/${SUB[$name]}"; truthy "!d.review.status&&!d.review.due_at" "nothing was changed"
  review A "${SUB[$name]}" '{"status":"in_review"}'; expect 200 "  and somebody else can review it"
done
call A GET "/submissions/${SUB[own4]}"; truthy "d.anonymous&&d.user_id===null&&d.decision===null" "the anonymous one still says nobody sent it"; nowhere "wd_boss|boss $FAMILY" "  in any part of it"
call boss GET "/submissions/${SUB[own4]}"; truthy "d.decision===null" "  and isn't told what comes of it, even to its sender"

echo "B4: a review while a workflow has the response"
state "$H"; task "$H" ask; T_HELD=$TASK
for who in A boss; do
  call $who GET "/submissions/$H"; truthy "d.review.by_workflow===true&&!d.review.status" "$who is told that a workflow has it"
  for body in '{"status":"in_review"}' '{"status":"approved"}' '{"status":"rejected","reason":"By hand"}'; do review $who "$H" "$body"; refused 409 submissions.review_by_workflow "  and can't change it: $body"; done
done
review A "$H" '{"due_at":"2030-01-01T09:00:00Z"}'; expect 200 "a due date can still be set"; truthy "d.review.due_at.startsWith('2030-01-01')&&!d.review.status&&d.review.by_workflow===true" "  which changes nothing else"
decide lead "$T_HELD" approved held-lead; expect 200 "the manager approves in the tasks"
settle "$H"; holds "$H" "r.status==='completed'&&r.outcome==='approved'" "the workflow goes on"
call A GET "/submissions/$H"; truthy "d.review.status==='approved'&&d.review.by_workflow===false" "  and has approved the response"
review A "$H" '{"status":"in_review"}'; expect 200 "now an admin can open it again"
call sender GET "/submissions/$H"; truthy "d.decision.status==='pending'&&d.decision.reason===null" "  and its sender reads that"
for one in "turn approved rejected" "back rejected approved"; do
  read -r name first last <<< "$one"; sub=${SUB[$name]}
  call A GET "/submissions/$sub"; truthy "d.review.status==='$first'&&d.review.by_workflow===true" "$name: a workflow has set $first, and asks"
  call sender GET "/submissions/$sub"; truthy "d.decision.status==='pending'" "  its sender is told that it is under way"
  state "$sub"; task "$sub" ask; decide lead "$TASK" "$last" "$name-lead" "$COMMENT"; expect 200 "  the answer is $last"
  settle "$sub"
  holds "$sub" "r.status==='completed'&&r.outcome==='$last'&&r.n.instance_failed===0" "  the workflow turns it round, and doesn't stop"
  call A GET "/submissions/$sub"; truthy "d.review.status==='$last'&&d.review.reviewed_by===null" "  the review says $last, by nobody in person"
done

# --- the subscription -----------------------------------------------------------------------------

echo "B5: the subscription ended yesterday"
state "$E1"; task "$E1" ask; decide lead "$TASK" approved e1-lead; expect 200 "one is approved, and its next step is due"
pass_time deadline "$E2"
did end yesterday
BOTH="JSON.stringify([d[$E1],d[$E2]])"
state "$E1" "$E2"; BEFORE="$(get "$BOTH")"
truthy "d[$E1].status==='running'&&d[$E2].status==='waiting'&&!d[$E2].ask.overdue" "the other is late"
for _ in 1 2; do tick 1 workflows.run workflows.deadlines; done
state "$E1" "$E2"; same "$(get "$BOTH")" "$BEFORE" "two ticks change nothing: no step, no escalation, no message, no entry in the log"
state "$E2"; task "$E2" ask; decide lead "$TASK" approved e2-lead; refused 403 organisations.subscription_expired "nor can anybody decide"
did end none
tick 1 workflows.run workflows.deadlines; settle "$E1" "$E2"
holds "$E1" "r.status==='completed'&&r.outcome==='approved'&&r.told.approved.length===1" "renewed: the step is taken, and its sender told"
holds "$E2" "$ONCE&&r.ask.assignee===$HEAD&&r.ask.overdue" "  and the late one goes to the head of the shop, once"

# --- steps nothing ran before E4.1 ------------------------------------------------------------------

echo "B6: a form, a wait and another workflow (run since E4.1)"
call A POST /workflows "{\"name\":\"Unready $S\",\"document\":$(doc "[['t','trigger','',{form_id:${F[own.form]}}],['f','form','',{form_id:${F[own.form]},assignee:$(person lead)}],
  ['w','wait','',{duration:{amount:1,unit:'days'}}],['s','sub_workflow','',{workflow_id:$NOTHING}],['e','end','',{}]]" "[['t','next','f'],['f','next','w'],['w','next','s'],['s','next','e']]")}"
expect 201 "a draft with a form, a wait and another workflow is saved"; UNREADY=$(get d.id); ETAG=$(get d.draft_etag)
ONLY="x.length===1&&x[0].node_id==='s'&&x[0].code==='workflow_checks.workflow_has_events'"
call A POST "/workflows/$UNREADY/check"; truthy "(x=>$ONLY)(d.issues)" "the check has nothing against the three, but that the other workflow starts by itself"
call A POST "/workflows/$UNREADY/publish" "" -H "If-Match: $ETAG"; refused 422 workflows.not_publishable "it can't be published"; truthy "(x=>$ONLY)(d.detail)" "  for that reason"

# --- who a response is about ---------------------------------------------------------------------------

echo "C3: a complaint about the sender's own manager"
BODY="$ALL"
holds "$C1/Complaint" "r.tasks.length===1&&r.ask.role===$HR&&r.ask.assignee===null&&r.told.approval.map(m=>m.to).sort((a,b)=>a-b).join()===[$HR1,$HR2].sort((a,b)=>a-b).join()" "HR is asked and told, the manager neither"
holds "$C1/Complaint" "r.log.some(e=>(e.data.missing||[]).some(m=>m.kind==='manager'&&m.reason==='about_them'))" "  the log says why the manager was passed over"
holds "$C1/Alone" "r.status==='failed'&&r.error==='no_approver'&&r.entry.instance_failed.missing[0].reason==='about_them'" "a workflow that asks nobody else stops, and says so"
task "$C1/Complaint" ask; T_C1=$TASK; task "$C1/Errand" ask; T_E1=$TASK
for id in "$T_C1" "$T_E1"; do call lead GET "/workflow-tasks/$id"; refused 404 workflow_tasks.not_found "the manager can't open it"; done
call lead GET "/workflow-tasks?limit=200"; truthy "!d.items.some(t=>t.submission_id===$C1)" "  nor find it in their inbox"
call lead GET "/notifications?limit=100"; nowhere "/tasks/($T_C1|$T_E1)\"" "  nor hear of it"
call A POST "/workflow-tasks/$T_C1/reassign" "{\"employee_id\":$LEAD}"; refused 422 workflow_tasks.assignee_is_subject "an admin gives it to them"

echo "  about one of those with the role"
BODY="$ALL"; task "$C2/Complaint" ask 0; T_C2=$TASK; task "$C2/Complaint" ask 1; T_P2=$TASK; task "$C2/Errand" ask; T_E2=$TASK
holds "$C2/Complaint" "r.tasks.length===2&&r.tasks[0].assignee===$LEAD&&r.told.approval.map(m=>m.to).sort((a,b)=>a-b).join()===[$LEAD,$HR2].sort((a,b)=>a-b).join()" "the manager and the other one in HR are told"
holds "$C2/Errand" "r.told.task.map(m=>m.to).join()==='$HR2'" "  and of the step that isn't an approval only the other one"
for id in "$T_P2" "$T_E2"; do
  outcome=approved; [ "$id" = "$T_P2" ] || outcome="done"
  together "call hr1 GET '/workflow-tasks/$id'; refused 404 workflow_tasks.not_found 'who it is about opens the task of their role'" \
    "call hr1 GET '/workflow-tasks/$id/history'; refused 404 workflow_tasks.not_found '  its history'" \
    "call hr1 POST '/workflow-tasks/$id/claim'; refused 404 workflow_tasks.not_found '  takes it'" \
    "decide hr1 '$id' $outcome about-hr1; refused 404 workflow_tasks.not_found '  decides it'"
done
call hr1 GET "/workflow-tasks?limit=200"; truthy "d.items.some(t=>t.submission_id===$C1)&&!d.items.some(t=>t.submission_id===$C2)&&d.total===d.items.length" "their inbox has the other complaints, and none about them"
call hr1 GET "/submissions/$C2"; refused 403 submissions.view_denied "  nor can they open the response"
call A POST "/workflow-tasks/$T_C2/reassign" "{\"employee_id\":$HR1}"; refused 422 workflow_tasks.assignee_is_subject "an admin gives it to them"
call publisher POST "/workflow-tasks/$T_C2/reassign" "{\"employee_id\":$HR1}"; refused 409 workflow_tasks.not_reassignable "somebody who may not read the response does"; THEIRS="$CODE $BODY"
for id in "$NOBODY" "$HEAD"; do call publisher POST "/workflow-tasks/$T_C2/reassign" "{\"employee_id\":$id}"; same "$THEIRS" "$CODE $BODY" "  and isn't told whom it is about: the same for anybody else ($id)"; done
call publisher GET "/workflow-tasks/$T_C2"; [ "$CODE" = 404 ] || truthy "d.can_reassign===false" "  nor offered it"
call hr2 POST "/workflow-tasks/$T_P2/claim"; expect 200 "the other one in HR takes it"
decide hr2 "$T_E2" "done" about-hr2; expect 200 "  and does the other step"

echo "  about oneself"
BODY="$ALL"; holds "$C3/Self" "r.tasks[0].assignee===$SENDER&&r.told.task.map(m=>m.to).join()==='$SENDER'" "a step meant for the sender stays theirs when it is about them"
task "$C3/Self" ask; decide sender "$TASK" "done" self-sender; expect 200 "  and they can do it"

# --- giving a task to somebody -------------------------------------------------------------------------------

echo "C7: ids typed into a reassignment"
state "$G"; task "$G" ask; T_GIVEN=$TASK  # about nobody: one about somebody refuses everybody alike
call publisher POST "/workflow-tasks/$T_GIVEN/reassign" "{\"employee_id\":$NOBODY}"; refused 422 workflow_tasks.assignee_invalid "an id nobody has"; UNKNOWN="$CODE $BODY"
for one in "${ID[far]} somebody of a unit they can't see" "$TOP the head of the unit above" "$B_ADMIN somebody of B"; do
  read -r id what <<< "$one"
  call publisher POST "/workflow-tasks/$T_GIVEN/reassign" "{\"employee_id\":$id}"; same "$CODE $BODY" "$UNKNOWN" "$what: the very same answer"
done
state "$G"; holds "$G" "r.tasks[0].assignee===$LEAD&&r.n.task_reassigned===0" "none of it moved the task or is in the log"
call publisher POST "/workflow-tasks/$T_GIVEN/reassign" "{\"employee_id\":$HEAD}"; expect 200 "a colleague of the shop"
truthy "d.assignee.id===$HEAD&&d.request===null&&d.comment===null" "  the answer has no request in it"; nowhere "$SECRET" "  in any part"
call head GET "/workflow-tasks/$T_GIVEN"; truthy "d.can_decide&&d.request.answers.some(a=>a.answer==='$SECRET')" "  who has it now reads it"
call A POST "/workflow-tasks/$T_GIVEN/reassign" "{\"employee_id\":$B_ADMIN}"; refused 422 workflow_tasks.assignee_invalid "an admin of A gives it to somebody of B"

echo "C5: names, once the form is anonymous"
state "$Z1" "$Z2"; task "$Z1" ask; T_Z1=$TASK; task "$Z2" ask; T_Z2=$TASK; RUN_Z=$(get "d[$Z1].run")
decide lead "$T_Z1" approved z1-lead; expect 200 "the sender's manager approves one of two"
settle "$Z1"
call A GET "/workflow-tasks/$T_Z1/history"; truthy "d[0].decided_by.id===$LEAD" "until then everybody who may read it is told who decided"
call A GET "/employees/$LEAD/open-tasks"; OPEN=$(get d.count)
call A PATCH "/forms/${F[later.form]}" '{"settings":{"anonymous":true}}'; need 200 "A makes the form anonymous"
for who in A watcher; do
  for id in "$T_Z1" "$T_Z2"; do
    call $who GET "/workflow-tasks/$id"; truthy "d.assignee===null&&d.requester===null&&d.why.rule===null&&d.why.path.length===0" "$who: the task names nobody"; nowhere "(lead|sender) $FAMILY" "  in any part of it"
    call $who GET "/workflow-tasks/$id/history"; truthy "d.every(t=>t.assignee===null&&t.decided_by===null)" "  nor does its history"
  done
  for status in open "done"; do call $who GET "/workflow-tasks?scope=all&status=$status&limit=200"; truthy "(l=>l.length===1&&l[0].assignee===null&&l[0].requester===null)(d.items.filter(t=>[$T_Z1,$T_Z2].includes(t.id)))" "  nor the list ($status)"; done
done
call A GET "/audit/records/workflow_instance/$RUN_Z?limit=100"; truthy "(l=>l.length===1&&l[0].actor_id===null&&l[0].ip===null&&l[0].correlation_id===null)(d.items.filter(i=>i.action==='workflow.task_decided'))" "the run's log doesn't either"; nowhere "(lead|sender) $FAMILY" "  in any part of it"
call A GET "/audit/events?actor_id=$LEAD&limit=200"; truthy "d.items.length>0&&!d.items.some(i=>i.data&&[$Z1,$Z2].includes(i.data.submission_id))" "  nor can it be found by asking what the manager did"
call lead GET "/workflow-tasks/$T_Z1"; truthy "d.assignee.id===$LEAD&&d.requester===null" "the manager themselves still see that it was theirs"
call lead GET "/workflow-tasks/$T_Z2"; truthy "d.can_decide&&d.assignee.id===$LEAD" "  and what they still have to do"
call sender GET "/submissions/$Z1"; truthy "d.decision===null&&d.user_id===$SENDER" "its sender isn't told what came of it any more"
call A GET "/employees/$LEAD/open-tasks"; same "$(get d.count)" "$((OPEN - 1))" "E5: nor does the number of the manager's open tasks count it"

# --- who answered -----------------------------------------------------------------------------------------------

echo "C4: \"somebody answered\""
respond n1 sender named; respond n2 sender named; answered n1 n2; N1=${SUB[n1]}; N2=${SUB[n2]}
settle "$N1" "$N2"
call boss GET "/notifications?limit=100&locale=en"; truthy "(l=>l.length===2&&l.every(n=>n.body.includes('wd_sender_$S answered')))(d.items.filter(n=>n.title==='New response to Named $S'))" "a named form: the bell says who answered"
call A PATCH "/forms/${F[named.form]}" '{"settings":{"anonymous":true}}'; need 200 "A makes the form anonymous"
for locale in en ar; do
  call boss GET "/notifications?limit=100&locale=$locale"; truthy "(l=>l.length===2&&l.every(n=>n.template==='submission.received_anonymous'))(d.items.filter(n=>[$N1,$N2].some(s=>n.link==='/submissions/'+s)))" "once it is anonymous the same messages name nobody ($locale)"; nowhere "wd_sender|sender $FAMILY" "  in any part of them"
done
tick 1 notifications.deliver
same "$(grep -acF "email (not sent) to wd-boss-$S@example.com: New response to Named $S" "$TMP/api.log") $(grep -acF "wd_sender_$S answered" "$TMP/api.log")" "2 0" "the two emails, sent after that, don't either"

echo "C8: and then the response is erased"
did fail "$N1" "$SECRET"
read -r _ _ EVENTS <<< "$(in_db kept "$N2")"; B_EVENTS="$(in_db kept "${SUB[b0]}")"
same "$(in_db kept "$N1" | cut -d' ' -f1-2)" "1 1" "there is a message and an email about it"
did age "$N1"
call A PUT /retention/settings '{"retention_days":30,"retention_action":"delete"}'; need 200 "A keeps responses for 30 days"
tick 1 retention.apply
call A GET "/submissions/$N1"; refused 404 submissions.not_found "the retention job has deleted the old one"
same "$(in_db kept "$N1")" "0 0 0" "  with its message, its email and its failed event, which quoted an answer"
call boss GET "/notifications?limit=100"; truthy "d.items.some(n=>n.link==='/submissions/$N2')&&!d.items.some(n=>n.link==='/submissions/$N1')" "  the bell has only the other"
same "$(in_db kept "$N2")" "1 1 $EVENTS" "the other response still has all of its own"
[ "${EVENTS:-0}" -ge 1 ] || bad "the other response had an event to keep: '$EVENTS'"
same "$(in_db kept "${SUB[b0]}")" "$B_EVENTS" "and B's was left alone"

# --- a head who can't, how many tasks, and what a form breaks -----------------------------------------------------

echo "E4: the head of the shop has it already"
pass_time deadline "$U1/Up"
tick 1 workflows.deadlines
state "$U1"
holds "$U1/Up" "$ONCE&&r.ask.assignee===$TOP&&r.ask.overdue&&r.told.escalated_to_you[0].to===$TOP&&r.entry.task_reassigned.from_employee===$HEAD" "the head of the unit above has it now, and is told"
task "$U1/Up" ask; call head GET "/workflow-tasks/$TASK"; refused 404 workflow_tasks.not_found "  and the first no longer has it"
decide top "$TASK" approved up-top; expect 200 "  the other decides"

echo "E5: how many tasks somebody has"
call A GET "/workflow-tasks?scope=all&status=open&limit=200"; HEADS=$(get "d.items.filter(t=>t.assignee&&t.assignee.id===$HEAD).length"); truthy "d.total===d.items.length" "all of A's open tasks"
call A GET "/employees/$HEAD/open-tasks"; expect 200 "the admin asks for the head's"; truthy "Object.keys(d).join()==='count'&&d.count===$HEADS&&$HEADS>=2" "  the $HEADS that are theirs by name, and only the number"
call A GET "/employees/${ID[solo]}/open-tasks"; truthy "d.count===1" "the only one with a role: the task of that role counts"
call A GET "/employees/$HR1/open-tasks"; truthy "d.count===0" "one of two with a role: it doesn't"
call sender GET "/employees/$LEAD/open-tasks"; refused 403 auth.permissions_missing "somebody who can't edit employees"
call - GET "/employees/$LEAD/open-tasks"; expect 401 "nobody signed in"
as_unknown B GET /employees/@/open-tasks "$LEAD"

echo "E6: a question is taken out of a form"
chart() { echo "{\"id\":\"$1\",\"x\":0,\"y\":0,\"w\":6,\"h\":3,\"chart\":{\"schema\":\"chart/1.0\",\"type\":\"$2\",\"title\":\"Chart\",\"query\":{\"source\":{\"type\":\"form\",\"form_id\":${F[asked.form]}},\"measures\":[{\"name\":\"n\",\"agg\":\"count\"}],\"dimensions\":$3}}}"; }
board() { call A POST /dashboards "{\"name\":\"$1 $S\",\"visibility\":\"data\",\"definition\":{\"schema\":\"dashboard/1.0\",\"widgets\":[$2],\"filters\":[]}}"; need 201 "A's dashboard $1"; }
board Broken "$(chart w1 bar '[{"field":"answers.leave_type"}]')"; BROKEN=$(get d.id)
board Whole "$(chart w1 kpi '[]')"
AFFECTED="/workflows/affected-by-form/${F[asked.form]}"
call A GET "$AFFECTED"; truthy "d.workflows.length===0&&d.dashboards.length===0" "before that nothing is wrong"
call A PATCH "/forms/${F[asked.form]}" "{\"fields\":[{\"id\":${F[asked.reason]},\"question\":\"Reason\",\"type\":\"long_text\",\"order\":0}]}"; need 200 "A takes the question out of the draft"
call A GET "$AFFECTED"; truthy "d.workflows.length===0&&d.dashboards.length===0" "  nor while it is only a draft"
call A POST "/forms/${F[asked.form]}/publish"; need 200 "A publishes the form"
call A GET "$AFFECTED"; expect 200 "after publishing it"
truthy "d.workflows.length===1&&d.workflows[0].id===$ASKED&&d.workflows[0].name==='Asked $S'&&d.workflows[0].issues.length===1&&(i=>i.code==='workflow_checks.rule_unknown_question'&&i.node_id==='t'&&i.field==='config.filter'&&i.message.includes('leave_type'))(d.workflows[0].issues[0])" "  the live workflow that reads the question, and where"
truthy "JSON.stringify(d.dashboards)===JSON.stringify([{id:$BROKEN,name:'Broken $S'}])" "  and the dashboard with a chart of it, not the other"
call watcher GET "$AFFECTED"; truthy "d.workflows.length===1&&d.dashboards.length===0" "without dashboards:read one isn't told of a dashboard"
call sender GET "$AFFECTED"; refused 403 auth.permissions_missing "without workflows:read of nothing"
call - GET "$AFFECTED"; expect 401 "nor nobody signed in"
as_unknown B GET /workflows/affected-by-form/@ "${F[asked.form]}"

# --- the other organisation --------------------------------------------------------------------------------------

echo "B on the rest of it"
as_unknown B GET /workflow-tasks/@ "$T_C2"
as_unknown B GET /workflow-tasks/@/history "$T_C2"
as_unknown B POST /workflow-tasks/@/claim "$T_C1"
as_unknown B POST /workflow-tasks/@/decide "$T_C2" "{\"outcome\":\"approved\",\"decision_key\":\"theirs-$S\"}"
as_unknown B POST /workflow-tasks/@/reassign "$T_C2" "{\"employee_id\":$B_ADMIN}"
as_unknown B GET /submissions/@ "$W"
as_unknown B PUT /submissions/@/review "$W" '{"status":"in_review"}'
as_unknown B GET /files/@ "$FILE"
as_unknown B GET /audit/records/workflow_instance/@ "$RUN"
as_unknown B GET /audit/records/submission/@ "$W"
call B GET "/audit/events?limit=200"; nowhere "Why $S|wd_sender|$COMMENT|$LATER|\"submission_id\":$W[,}]" "B's log has nothing of A's"
call B GET "/workflow-tasks?scope=all&limit=200"; truthy "d.total===0" "B has no task"

# --- too much at once ---------------------------------------------------------------------------------------------

echo "E9: tests of the channels"
call A POST /notifications/test '{"channels":["in_app","in_app"]}'; refused 422 validation.invalid_request "one channel twice in a request"
ANSWERS=""; for _ in $(seq 1 11); do call A POST /notifications/test '{"channels":["in_app"]}'; ANSWERS+="$CODE "; done
same "$ANSWERS" "200 200 200 200 200 200 200 200 200 200 429 " "ten in a minute, and the eleventh is refused"
truthy "d.error==='rate_limited'&&d.detail" "  and told to wait"
call B POST /notifications/test '{"channels":["in_app"]}'; expect 200 "somebody else's aren't counted with them"

echo "E7: A has a long backlog, B one of each"
respond b1 bsender b; answered b1; B1=${SUB[b1]}
did backlog events
tick 1 events.relay
LEFT="$(in_db left events)"; [[ "$LEFT" =~ ^[0-9]+$ ]] && [ "$LEFT" -ge $((40 - BATCH)) ] && [ "$LEFT" -lt 40 ] && pass "events: one run took some of A's 40, and $LEFT are left" || bad "events: one run took some of A's 40: '$LEFT' are left"
state "$B1"; holds "$B1" "r.n.instance_started===1&&r.status==='running'&&(r.told['submission.received']||[]).length===1" "  B's one, sent after all of them, was handled in it"
did backlog messages
tick 1 notifications.deliver
LEFT="$(in_db left messages)"; [[ "$LEFT" =~ ^[0-9]+$ ]] && [ "$LEFT" -ge $((40 - BATCH)) ] && [ "$LEFT" -lt 40 ] && pass "messages: one run sent some of A's 40, and $LEFT are left" || bad "messages: one run sent some of A's 40: '$LEFT' are left"
state "$B1"; holds "$B1" "(l=>l.length===1&&l[0].status==='sent')(r.sent['submission.received']||[])" "  B's one was sent in it"
did backlog steps "$NOTHING"
tick 1 workflows.run
LEFT="$(in_db left steps)"; [[ "$LEFT" =~ ^[0-9]+$ ]] && [ "$LEFT" -ge 1 ] && [ "$LEFT" -lt 40 ] && pass "steps: one run took some of A's 40, and $LEFT are left" || bad "steps: one run took some of A's 40: '$LEFT' are left"
state "$B1"; holds "$B1" "r.status==='completed'" "  B's one was taken in it"

# --- the health page ------------------------------------------------------------------------------------------------

echo "the health page"
call - GET /system/health; expect 401 "nobody signed in"
for who in A B sender; do call $who GET /system/health; refused 403 auth.platform_admin_required "$who, who isn't a platform admin"; nowhere '"checks"|"queues"' "  is told nothing"; done
api_py scripts.py platform-admin "$PADMIN_EMAIL" > "$TMP/padmin.log" 2>&1 || stop "no platform admin of A :: $(tail -1 "$TMP/padmin.log" | head -c 300)"
login padmin "$PADMIN_EMAIL" "$PADMIN_PASSWORD"; need 200 "A's platform admin signs in"
STARTED_AT=$SECONDS; call padmin GET /system/health; TOOK=$((SECONDS - STARTED_AT)); expect 200 "a platform admin"
api_py scripts.py platform-admin "$PADMIN_EMAIL" --revoke > "$TMP/padmin.log" 2>&1 || echo "  note  the platform admin of A stays one until the end :: $(tail -1 "$TMP/padmin.log" | head -c 200)"
[ "$TOOK" -le 12 ] && pass "  answered in $TOOK second(s)" || bad "  answered in $TOOK seconds"
truthy "Object.keys(d).sort().join()==='checked_at,checks,failed_jobs,jobs,queues,runner,status,stopped_workflows_24h,waiting_workflows'&&d.runner==='inline'&&Math.abs(Date.now()-Date.parse(d.checked_at))<120000" "the agreed keys and no other"
truthy "(want=>want.every(([group,keys])=>keys.split(',').every(k=>d.checks.filter(c=>c.key===k&&c.group===group).length===1))&&d.checks.length===want.reduce((n,[,keys])=>n+keys.split(',').length,0))([['jobs','scheduler,worker'],['services','database,system_database,redis,storage,grading_model'],['channels','email,sms,whatsapp,slack,teams'],['deployment','row_level_security,migrations,production_settings']])" "  every check there is, once, in its group"
truthy "d.checks.every(c=>Object.keys(c).sort().join()==='code,data,group,key,status'&&['ok','warning','down','off'].includes(c.status)&&(c.code===null||/^[a-z_]+\$/.test(c.code))&&c.data&&typeof c.data==='object')" "  each with a status, a code or none, and data"
truthy "d.jobs.length>5&&d.jobs.every(j=>Object.keys(j).sort().join()==='every_seconds,last_run_at,name,status'&&['ok','late','never','off','unknown'].includes(j.status))&&d.jobs.some(j=>j.name==='events.relay'&&j.last_run_at)" "  the scheduled jobs, and when each last ran"
truthy "d.queues.map(q=>q.name).join()==='events,workflow_steps,deadlines,deliveries'&&d.queues.every(q=>Object.keys(q).sort().join()==='depth,lag_seconds,name,status'&&Number.isInteger(q.depth))" "  the four queues"
truthy "d.failed_jobs.every(j=>Object.keys(j).sort().join()==='count,last_at,name')&&Number.isInteger(d.stopped_workflows_24h)&&Number.isInteger(d.waiting_workflows)&&d.stopped_workflows_24h>=1&&d.waiting_workflows>=1" "  what failed, how many workflows stopped and how many wait"
CHECK="k=>d.checks.find(c=>c.key===k)"
truthy "(of=>of('database').status!=='down'&&Number.isInteger(of('database').data.latency_ms)&&of('system_database').status==='ok'&&of('redis').status!=='down'&&of('storage').status==='ok'&&of('scheduler').status==='ok'&&of('worker').status==='off')($CHECK)" "  the services answer, and there is no Celery here"
truthy "(of=>of('row_level_security').status==='ok')($CHECK)" "  the API's login is held by row-level security"
truthy "(of=>of('slack').status==='warning'&&of('slack').code==='log_only'&&of('email').code==='log_only'&&of('teams').status==='ok'&&of('sms').status==='off'&&of('teams').data.providers.join()==='webhook')($CHECK)" "  which channels really send"
truthy "(of=>(l=>l.includes('private_urls_allowed')&&l.includes('log_only_channels')&&l.every(i=>/^[a-z_]+\$/.test(i)))(of('production_settings').data.issues))($CHECK)" "  the settings that aren't safe in production, as codes"
truthy "(of=>typeof of('migrations').data.expected==='string'&&'current' in of('migrations').data)($CHECK)" "  the migrations"
truthy "(worst=>d.status===worst)((l=>l.includes('down')?'down':l.includes('warning')?'warning':d.status)([...d.checks.map(c=>c.status),...d.queues.map(q=>q.status)]))" "  the status is the worst of all"
nowhere "E2E Isolation|[Aa]cme|$S|$FAMILY|@|https?:|[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+|localhost" "no organisation, person, address or anything of these two in it"
printf '%s' "$BODY" > "$TMP/health.json"
same "$(api_py - "$TMP/health.json" 2>>"$TMP/state.log" <<'PYEOF' | tail -1 | tr -d '\r'
import os
import re
import sys
import config  # noqa: F401  -- reads .env
import db  # noqa: F401
body = open(sys.argv[1], encoding="utf-8").read()
# never a value: only the name of a setting whose value is in the answer
found = [name for name, value in os.environ.items()
         if re.search(r"KEY|SECRET|TOKEN|PASSWORD|URL|SID|HOST|BUCKET|EMAIL", name) and len(value) >= 6 and value in body]
print("in it: " + ", ".join(found) if found else "none")
PYEOF
)" none "nor the value of any setting that holds an address or a secret"

finish
