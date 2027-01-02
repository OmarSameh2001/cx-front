#!/usr/bin/env bash
# Release 1 (E3.9, T3.9.3) with plain curl, against the real database and an API
# signed in as cx_app and cx_system: the two workflow templates, the leave
# request and the corrective action from the form to the last message, every
# channel, and the dashboard of it. Needs no migration of its own: it stops
# without those of E3.6 and E3.8.
#
# Two organisations. In A two shops: a sender whose manager is in the same shop,
# HR in an office of its own (and somebody with that role elsewhere, who must
# never be asked), and in the other shop a worker who is rated and is also the
# head of that shop: its own low score must never come to them. B works in Tokyo
# and starts from the Arabic template. What is checked:
#   templates    both of them, in English and Arabic, who may read them, what a
#                blank one still needs, and filled ones published
#   leave        3 working days (with a weekend and a holiday inside the dates)
#                asks the manager only, one more asks HR too, and so do dates the
#                wrong way round; approved, rejected with a comment and never
#                without, the review status, the outcome, a reminder, then the
#                head of the unit. Only the sender is told why it was rejected
#   low score    one task, with a deadline, for the manager of who is rated; none
#                for a high score, about nobody or before it is graded; no second
#                one when it is graded again. Late, it stays with that manager and
#                the next one up is told, never who is rated
#   messages     the app, email, SMS, WhatsApp, Slack and Teams: the text, the
#                link, once each, to the right people and nobody else's data
#   dashboard    requests, the hours to a decision, a manager's own units, and an
#                anonymous form
#   isolation    B on everything of A's, and what the database has of both
#
# Nobody can wait 24 working hours, so the script moves the times of its own
# tasks and responses back in the database.
#
# What is sent: the API the script starts puts off what it makes to send for
# these two organisations by 30 days, so that no other worker takes it (the
# deployed API delivers once a minute), and can't run the delivery job itself.
# The script then sends the rows of its own two organisations, and only these:
# Slack and Teams to webhooks on this machine, SMS and WhatsApp to
# e2e/mock-phone.mjs, emails to a file (the "log" provider). Nothing else than
# these addresses can be reached: another one is an error. A step that the
# deployed API takes first makes messages of its own, which are due at once:
# the script then sends the response again and uses the new one. The email
# addresses are at example.com, and the phone numbers (+1 202 555 01xx) are kept for
# fiction, so those reach nobody either.
#
# A tick of this script's API handles the events, workflows and deadlines of these
# two organisations only, unlike one of the other workflow scripts: it leaves
# everybody else's alone, and isn't held up by them. (Organisations that other
# test scripts removed can leave hundreds of events behind, each a few seconds of
# the 20 that a relay has.) What it does with each is the app's own code.
#
# Needs both roles' URLs: from cx-api/db-roles/.env (scripts.py db:roles) if
# it's there, or else from cx-api/.env. Needs JOBS_CRON_SECRET and SECRETS_KEY
# (cx-api/.env) and Redis. The two APIs that workflow-deadlines-lib.sh starts, on
# $PORT (default 8042) and $PORT2 (8043), are replaced by one on $PORT: never more
# than two at once. Stand-ins: Teams on $MOCK_TEAMS_PORT (9417), Slack on
# $MOCK_SLACK_PORT (9418), phones on $MOCK_PHONE_PORT (9419). All are stopped at
# the end.
# Writes: the two organisations of the isolation fixture (tag m3release1) and
# everything in them, removed at the end (KEEP=1 keeps them). Only the audit
# log keeps its entries, as always.
#   Usage: bash e2e/m3-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/m3-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
PORT="${PORT:-8042}"
PORT2="${PORT2:-8043}"
TPORT="${MOCK_TEAMS_PORT:-9417}"
SPORT="${MOCK_SLACK_PORT:-9418}"
PPORT="${MOCK_PHONE_PORT:-9419}"
SMOCK="http://localhost:$SPORT"
PMOCK="http://localhost:$PPORT"
export APP_URL="http://localhost:3000"   # what the links in messages start with
if [ "${1:-}" != remove ]; then
  for url in "$SMOCK/health" "$PMOCK/health"; do
    curl -s -o /dev/null --max-time 5 "$url" && { echo "setup failed: something already answers at $url"; exit 2; }
  done
fi
SELF=m3-curl.sh TAG=m3release1 NET=240 SLACK=webhook PHONES=""
# shellcheck source=workflow-deadlines-lib.sh
. "$(dirname "$0")/workflow-deadlines-lib.sh" || exit 2

# --- the API, the stand-ins and what is sent -------------------------------------------------

# The lib's API with three things changed. Its jobs find only the work of this
# script's organisations; what it makes to send for them waits for this script, and
# it says what it made; and the job that sends messages does nothing in it.
cat > "$TMP/m3_api.py" <<'PYEOF'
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
        # ids and codes only
        print("HELD", row.organisation_id, (row.params or {}).get("submission_id"), row.template, row.channel, flush=True)


def deliver_nothing(*_args, **_kwargs):
    print("the delivery job was asked for, and did nothing", flush=True)
    return {"sent": 0, "failed": 0, "retrying": 0}


def own_events(db, *, now, limit):
    return list(db.scalars(
        select(OutboxEvent.id)
        .where(OutboxEvent.organisation_id.in_(own), OutboxEvent.status == "pending", OutboxEvent.available_at <= now)
        .order_by(OutboxEvent.available_at, OutboxEvent.id).limit(limit)
    ))


def own_of(find):  # these give (id, organisation id)
    return lambda db, *, now, limit: [one for one in find(db, now=now, limit=100_000) if one[1] in own][:limit]


service.deliver_due = deliver_nothing
events.pending_event_ids = own_events
workflows.due_instances, tasks.due_timers = own_of(workflows.due_instances), own_of(tasks.due_timers)
uvicorn.run(app, host="127.0.0.1", port=port)
PYEOF
# ours SUBMISSION TEMPLATE: this script's API made that message, and no other did
ours() { grep -qE "^HELD [0-9]+ $1 workflow\.$2 " "$TMP/api.log"; }

# deliver send|skip: sends what these two organisations have waiting, or marks it
# as skipped. Prints how many of each went, as {"<organisation>/<channel>": n},
# and what failed. Emails go to mail.jsonl
deliver() {
  api_py - "$TAG" "$A_ORG" "$B_ORG" "$PMOCK" "$TMP/mail.jsonl" "$1" 2>>"$TMP/deliver.log" <<'PYEOF' | tail -1 | tr -d '\r'
import json
import sys
from collections import Counter
from datetime import datetime, timedelta, timezone

from loguru import logger
from sqlalchemy import select

import models  # noqa: F401
from common.db_scope import organisation_scope
from common.services import messaging
from common.services.messaging import phone
from common.services.messaging.http import post
from db import system_session
from modules.notifications import service
from modules.notifications.model import NotificationDelivery as Delivery
from modules.organisations.model import Organisation
from scripts import _e2e_isolation_names

tag, a, b, phones, mail, what = sys.argv[1:]
# nothing may leave this machine
assert phones.startswith("http://localhost:")
assert [messaging.configured(c) for c in messaging.CHANNELS] == [["log"], ["twilio"], ["meta"], ["webhook"], ["webhook"]]
MOCKED = {"https://api.twilio.com/": "/twilio/", "https://graph.facebook.com/": "/meta/"}


def to_the_mock(provider, url, **kwargs):
    for real, path in MOCKED.items():
        if url.startswith(real):
            return post(provider, phones + path + url[len(real):], **kwargs)
    raise RuntimeError("an address that isn't mocked")


phone.post = to_the_mock
logger.add(mail, serialize=True, encoding="utf8", filter=lambda record: record["message"].startswith("email (not sent)"))

sent, failed = Counter(), []
with system_session() as db:
    own = select(Organisation.id).where(
        Organisation.id.in_([int(a), int(b)]), Organisation.name.in_(list(_e2e_isolation_names(tag).values())),
    )
    rows = db.scalars(
        select(Delivery).where(Delivery.organisation_id.in_(own), Delivery.status == "pending").order_by(Delivery.id)
        .with_for_update()
    ).all()
    for row in rows:
        # one that another API made is due at once, and may be on its way
        if what != "send" or row.next_attempt_at < datetime.now(timezone.utc) + timedelta(days=1):
            row.status = "skipped"
            continue
        row.attempts += 1
        with organisation_scope(db, row.organisation_id):
            service.send_one(row)
        if row.status == "sent":
            sent[f"{row.organisation_id}/{row.channel}"] += 1
        else:
            failed.append(f"{row.channel} {row.template}: {row.last_error}")
            row.status = "failed"
    db.commit()
print(json.dumps({"sent": sent, "failed": failed}))
PYEOF
}

SMOCK_PID=""; PMOCK_PID=""
leave() { # what the lib doesn't know of, and then its own cleanup
  local status=$?
  if [ "${KEEP:-}" = 1 ]; then deliver skip > /dev/null; fi   # or they would be sent in 30 days
  [ -n "$SMOCK_PID" ] && kill "$SMOCK_PID" 2>/dev/null
  [ -n "$PMOCK_PID" ] && kill "$PMOCK_PID" 2>/dev/null
  (exit "$status")
  cleanup
}
trap leave EXIT

echo "the stand-ins for Slack and the phones, and the API that keeps its messages for this script"
MOCK_SLACK_PORT=$SPORT node "$HERE/mock-slack.mjs" > "$TMP/slack.log" 2>&1 & SMOCK_PID=$!
MOCK_PHONE_PORT=$PPORT node "$HERE/mock-phone.mjs" > "$TMP/phone.log" 2>&1 & PMOCK_PID=$!
kill "$API2_PID" 2>/dev/null; wait "$API2_PID" 2>/dev/null; API2_PID=""
kill "$API_PID" 2>/dev/null; wait "$API_PID" 2>/dev/null; API_PID=""
for _ in $(seq 1 60); do curl -s -o /dev/null --max-time 2 "$API/docs" || break; sleep 0.5; done
curl -s -o /dev/null --max-time 2 "$API/docs" && stop "the lib's API at $API didn't stop"
# made up, and what mock-phone.mjs takes. Set here, so that none in cx-api/.env is used
export SMS_PROVIDERS=twilio WHATSAPP_PROVIDERS=meta
export TWILIO_ACCOUNT_SID=ACmock TWILIO_AUTH_TOKEN=mock-token TWILIO_FROM=+12025550100 TWILIO_MESSAGING_SERVICE_SID=""
export META_WHATSAPP_TOKEN=mock-token META_WHATSAPP_PHONE_NUMBER_ID=1000001 META_WHATSAPP_API_VERSION=""
(cd "$API_DIR" && DASHBOARD_CACHE_SECONDS=0 PYTHONUTF8=1 exec "$PY" "$TMP/m3_api.py" "$PORT" "$A_ORG" "$B_ORG" >> "$TMP/api.log" 2>&1) & API_PID=$!
wait_for "$API/docs" 90 "$TMP/api.log"
wait_for "$SMOCK/health" 15 "$TMP/slack.log"
wait_for "$PMOCK/health" 15 "$TMP/phone.log"

# --- helpers -------------------------------------------------------------------------------

declare -A WF   # WF[leave]: a workflow
COMMENT="Marzipan$S"   # what someone writes when they reject: as secret as an answer
A_CAL='{"timezone":"Africa/Cairo","weekend_days":[5,6],"work_start":"09:00","work_end":"17:00","holidays":[{"date":"2027-03-09","name":"Spring"}]}'
B_CAL='{"timezone":"Asia/Tokyo","weekend_days":[6,7],"work_start":"10:00","work_end":"18:00","holidays":[]}'
# Thursday to Tuesday, with Friday and Saturday off and the Tuesday a holiday: 3
# working days of 6. To the Wednesday it is 4
SHORT="2027-03-04 2027-03-09"; LONG="2027-03-04 2027-03-10"; SWAPPED="2027-03-10 2027-03-04"
STARTED="s=>d[s]&&d[s].status==='waiting'&&d[s].tasks.some(t=>t.status==='open'&&t.due)"   # for the lib's launch

# look SUBMISSION...: the lib's state, with the last task of each step under the
# step's name too: r.manager, r.hr, r.follow_up
look() {
  state "$@"
  BODY="$(get "JSON.stringify(Object.fromEntries(Object.entries(d).map(([sub,r])=>[sub,{...r,...Object.fromEntries(r.tasks.map(t=>[t.node,t]))}])))")"
}
# settle SUBMISSION...: ticks until every event of these responses is handled and
# no run of theirs is between two steps. BODY is then their state, as look has it
settle() {
  local i left
  for i in $(seq 1 10); do
    tick 1 events.relay workflows.run workflows.deadlines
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
  look "$@"
}

# fill.js KEY FORM ROLE UNIT [loud]: the template with what there is to choose filled in
# ("null" leaves it), and with "loud" each of its messages on every channel
cat > "$TMP/fill.js" <<'JSEOF'
const [key, form, role, unit, loud] = process.argv.slice(2);
const values = { form: JSON.parse(form), role: JSON.parse(role), unit: JSON.parse(unit) };
const { document, choose } = JSON.parse(require("fs").readFileSync(0, "utf8")).find((t) => t.key === key);
for (const { node_id, field, kind } of choose) {
  const path = field.split("."), last = path.pop();
  const at = path.reduce((part, name) => part[name], document.nodes.find((n) => n.id === node_id));
  if (at[last] !== null) throw new Error(`${node_id} ${field} isn't null`);
  at[last] = values[kind];
}
for (const node of document.nodes) {
  if (loud && ["approval", "task", "end"].includes(node.type)) node.config.channels = ["in_app", "email", "sms", "whatsapp", "slack", "teams"];
}
console.log(JSON.stringify(document));
JSEOF
from_template() { # from_template JAR en|ar KEY FORM ROLE UNIT [loud]: DOC becomes it
  call "$1" GET /workflows/templates "" -H "Accept-Language: $2"; need 200 "$1's templates"
  DOC="$(printf '%s' "$BODY" | node "$TMP/fill.js" "$3" "$4" "$5" "$6" "${7:-}" 2>"$TMP/fill.log")"
  [ "${DOC:0:1}" = "{" ] || stop "the template $3 couldn't be filled in :: $(grep -m1 Error "$TMP/fill.log" | head -c 300)"
}
unit() { # unit JAR ORGANISATION PARENT NAME TYPE: UNIT_ID
  call "$1" POST /units "{\"name\":\"$4 $S\",\"organisation_id\":$2,\"type\":\"$5\",\"parent_unit_id\":$3}"; need 201 "the unit $4"
  UNIT_ID=$(get d.id)
}
scored_form() { # scored_form KEY NAME FIELD_JSON: one scored question, about an employee if the sender says whom
  call A POST /forms "{\"name\":\"$2 $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"scoring\":{\"enabled\":true},
    \"settings\":{\"subject\":{\"employee\":\"optional\",\"unit\":\"off\"}},\"fields\":[$3]}"
  need 201 "A's form $2"; F[$1.form]=$(get d.id); F[$1.q]=$(get "d.fields[0].id")
}
rate() { # rate NAME FORM_KEY EMPLOYEE|- ANSWER_JSON: the sender's response; SUB gets it
  local about=""; [ "$3" = - ] || about=",\"subject_employee_id\":$3"
  call sender POST /submissions/start "{\"form_id\":${F[$2.form]}$about}"; need 201 "the rating $1 starts"
  SUB[$1]=$(get d.id)
  call sender POST "/submissions/${SUB[$1]}/submit" "{\"answers\":{\"${F[$2.q]}\":$4}}"; need 200 "the rating $1 is sent"
}
grade() { call A PUT "/submissions/$1/grading" "$2"; expect 200 "$3"; }   # grade SUBMISSION JSON WHAT
not_theirs() { call "$1" GET "/workflow-tasks/$2"; refused 404 workflow_tasks.not_found "$3"; }   # not_theirs JAR TASK WHAT
# task_due_right: the lib's due_right, for a step that is a task and not an approval
task_due_right() { ( BODY="$(get "JSON.stringify(Object.fromEntries(Object.entries(d).map(([s,r])=>[s,{...r,told:{...r.told,approval_due:r.told.task_due}}])))")"; due_right "$@" ); }
# what is left of 24 working hours when the reminder comes: MINUTES of 1440
reminder_at() { printf '%s' "$1" | js "1440*(d.nodes.find(n=>n.id==='$2').config.deadline.remind_at_percent??100)/100"; }

# --- the templates ---------------------------------------------------------------------------

echo "the templates"
call A GET /workflows/templates "" -H 'Accept-Language: en'
[ "$CODE" = 200 ] || stop "no templates: this cx-api is older than E3.9 :: $CODE $(echo "$BODY" | head -c 200)"
pass "200 A's admin reads the templates"
EN="$BODY"
truthy "d.map(t=>t.key).sort().join()==='corrective_action,leave_request'&&d.every(t=>t.name&&t.description&&t.document.schema==='workflow/1.0')" "the leave request and the corrective action, with a name, a description and a document"
truthy "d.every(t=>t.choose.length&&t.choose.every(c=>c.field.split('.').reduce((o,k)=>o[k],t.document.nodes.find(n=>n.id===c.node_id))===null))" "what there is to choose is in the document, and null"
truthy "(t=>['form','role','unit'].every(k=>t.choose.some(c=>c.kind===k)))(d.find(t=>t.key==='leave_request'))&&d.find(t=>t.key==='corrective_action').choose.map(c=>c.kind).join()==='form'" "the leave request asks for a form, a role and a unit, the corrective action for a form"
truthy "d.every(t=>t.document.nodes.filter(n=>['approval','task'].includes(n.type)).every(n=>(e=>e.amount===24&&e.unit==='hours'&&e.clock==='business')(n.config.deadline)))" "each approval and task has 24 working hours"
truthy "(t=>t.document.nodes.filter(n=>n.type==='approval').every(n=>(e=>e.kind==='reassign'&&e.to.kind==='unit_head')(n.config.deadline.escalation)))(d.find(t=>t.key==='leave_request'))" "  a late approval goes to the head of a unit"
truthy "(e=>e.kind==='notify'&&e.recipients.length===1&&(p=>p.kind==='manager'&&p.of==='subject'&&p.levels===2)(e.recipients[0]))(d.find(t=>t.key==='corrective_action').document.nodes.find(n=>n.id==='follow_up').config.deadline.escalation)" "  a late follow-up stays where it is, and the manager two levels up is told"
truthy "(t=>(to=>to('short')==='mark_approved'&&to('default')==='hr'&&t.nodes.find(n=>n.id==='how_long').config.branches.map(b=>b.id).join()==='short')(port=>t.edges.find(e=>e.source==='how_long'&&e.port===port)?.target))(d.find(t=>t.key==='leave_request').document)" "only a leave known to be short skips HR: everything else goes there"
CHOOSE_LEAVE="$(get "JSON.stringify(d.find(t=>t.key==='leave_request').choose)")"
CHOOSE_FIX="$(get "JSON.stringify(d.find(t=>t.key==='corrective_action').choose)")"
MANAGER_STEP="$(get "d.find(t=>t.key==='leave_request').document.nodes.find(n=>n.id==='manager').name")"
call A GET /workflows/templates "" -H 'Accept-Language: ar'; expect 200 "in Arabic"
AR="$BODY"
MANAGER_STEP_AR="$(get "d.find(t=>t.key==='leave_request').document.nodes.find(n=>n.id==='manager').name")"
truthy '(ar=>d.every(t=>ar(t.name)&&ar(t.description)&&t.document.nodes.every(n=>ar(n.name))))(x=>/[؀-ۿ]/.test(x))' "  the names, the descriptions and every step are in Arabic"
printf '%s' "$EN" > "$TMP/en.json"; printf '%s' "$AR" > "$TMP/ar.json"
same "$(node -e '
const [en, ar] = process.argv.slice(1).map((f) => JSON.parse(require("fs").readFileSync(f, "utf8")));
// everything but the words
const bare = (all) => JSON.stringify(all.map((t) => ({ key: t.key, choose: t.choose, document: t.document })),
  (key, value) => (["name", "label", "instructions"].includes(key) ? "" : value));
console.log(bare(en) === bare(ar) && en.every((t, i) => t.name !== ar[i].name))' "$TMP/en.json" "$TMP/ar.json")" true "  only the words differ: the same steps, links and settings"

blank() { # blank KEY LANGUAGE CHOOSE_JSON WHAT: as it comes, it can be saved and not published
  from_template A "$2" "$1" null null null
  call A POST /workflows "{\"name\":\"Blank $1 $2 $S\",\"document\":$DOC}"; expect 201 "$4 can be saved as it comes"
  call A POST "/workflows/$(get d.id)/publish" "" -H "If-Match: $(get d.draft_etag)" -H "Accept-Language: $2"
  refused 422 workflows.not_publishable "  but not published"
  # a unit left empty is the requester's own, which is a choice too
  truthy "(c=>c.filter(x=>x.kind!=='unit').every(x=>d.detail.some(i=>i.node_id===x.node_id&&i.field===x.field&&i.message))&&d.detail.every(i=>c.some(x=>i.node_id===x.node_id&&i.field===x.field)))($3)" "  and told what is still to choose, and nothing else"
}
blank leave_request en "$CHOOSE_LEAVE" "a blank leave request"
blank corrective_action ar "$CHOOSE_FIX" "a blank corrective action in Arabic"
truthy 'd.detail.every(i=>/[؀-ۿ]/.test(i.message))' "  in Arabic"

# --- people, forms and workflows ---------------------------------------------------------------

echo "setup: units, people and channels"
call A PUT /business-calendar "$A_CAL"; need 200 "A's calendar"
call B PUT /business-calendar "$B_CAL"; need 200 "B's calendar"
call A GET /roles/permissions; need 200 "the permission catalogue"; READ_WORKFLOWS=$(get "d.find(p=>p.resource==='workflows'&&p.action==='read').id")
call A POST /roles '{"name":"HR"}'; need 201 "A's role HR"; HR=$(get d.id)
call A POST /roles "{\"name\":\"Reader\",\"permission_ids\":[$READ_WORKFLOWS]}"; need 201 "A's role that reads workflows"; READS=$(get d.id)
call B POST /roles '{"name":"HR"}'; need 201 "B's role HR"; B_HR=$(get d.id)
# as every organisation has it: their own units' responses, and dashboards
call A GET "/roles?limit=200"; need 200 "A's roles"; IS_MANAGER=$(get "d.items.find(r=>r.name==='manager').id")
unit A "$A_ORG" "$A_UNIT" Shop branch; SHOP=$UNIT_ID
unit A "$A_ORG" "$A_UNIT" Depot branch; DEPOT=$UNIT_ID
unit A "$A_ORG" "$A_UNIT" Office department; OFFICE=$UNIT_ID
# the token lists the units under the admin's own, so it is read again
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in again"
P_BOSS=+12025550111; P_SENDER=+12025550112; P_BBOSS=+12025550113; P_BSENDER=+12025550114
WITH_BOSS=",\"role_id\":$IS_MANAGER,\"phone\":\"$P_BOSS\""; WITH_LEAD=",\"role_id\":$IS_MANAGER"
WITH_HR=",\"role_id\":$HR"; WITH_READER=",\"role_id\":$READS"; WITH_BBOSS=",\"phone\":\"$P_BBOSS\""
together 'hire A boss "$SHOP" "$WITH_BOSS"' 'hire A chief "$A_UNIT" ""' 'hire B bboss "$B_UNIT" "$WITH_BBOSS"' 'hire A head "$SHOP" ""'
WITH_LEAD+=",\"manager_id\":$(cat "$TMP/id.chief")"
hire A lead "$DEPOT" "$WITH_LEAD"
WITH_SENDER=",\"manager_id\":$(cat "$TMP/id.boss"),\"phone\":\"$P_SENDER\""; UNDER_LEAD=",\"manager_id\":$(cat "$TMP/id.lead")"
WITH_BSENDER=",\"manager_id\":$(cat "$TMP/id.bboss"),\"phone\":\"$P_BSENDER\""
together 'hire A sender "$SHOP" "$WITH_SENDER"' 'hire A other "$DEPOT" "$UNDER_LEAD"' 'hire A worker "$DEPOT" "$UNDER_LEAD"' \
  'hire B bsender "$B_UNIT" "$WITH_BSENDER"'
# the second has the role in another unit than the one that is chosen
together 'hire A hr1 "$OFFICE" "$WITH_HR"' 'hire A hr2 "$SHOP" "$WITH_HR"' 'hire A reader "$A_UNIT" "$WITH_READER"'
# their ids, as BOSS, LEAD, HR1...
for name in boss chief lead head sender other worker hr1 hr2 reader bboss bsender; do
  [[ "$(cat "$TMP/id.$name")" =~ ^[0-9]+$ ]] || stop "$name has no id"
  printf -v "${name^^}" %s "$(cat "$TMP/id.$name")"
done
call A PATCH "/units/$SHOP" "{\"head_employee_id\":$HEAD}"; need 200 "the head of the shop"
call A PATCH "/units/$DEPOT" "{\"head_employee_id\":$WORKER}"; need 200 "the head of the depot, who is also the one rated"
call sender PUT /auth/me/preferences '{"locale":"ar"}'; need 200 "the sender reads Arabic"
teams_hook() { echo "$MOCK/powerautomate/automations/direct/workflows/$1/triggers/manual/paths/invoke?api-version=1&sv=1.0&sig=aaaaaaaaaaaa"; }
for one in "A TA$S flowa$S" "B TB$S flowb$S"; do
  read -r jar team flow <<< "$one"
  call "$jar" PUT /slack "{\"webhook_url\":\"$SMOCK/services/$team/B1/aaaaaaaaaaaaaaaa\"}"; need 200 "$jar's Slack webhook"
  call "$jar" PUT /teams "{\"webhook_url\":\"$(teams_hook "$flow")\"}"; need 200 "$jar's Teams webhook"
done

echo "who may read the templates"
call - GET /workflows/templates; expect 401 "nobody signed in is refused"
call sender GET /workflows/templates; refused 403 auth.permissions_missing "someone with no permission"
call boss GET /workflows/templates; refused 403 auth.permissions_missing "a manager, who has none for workflows"
call reader GET /workflows/templates "" -H 'Accept-Language: en'; expect 200 "someone who may read workflows"
same "$BODY" "$EN" "  reads the same ones"
from_template reader en leave_request null null null
call reader POST /workflows "{\"name\":\"Reader $S\",\"document\":$DOC}"; refused 403 auth.permissions_missing "  but can't make a workflow of one"

echo "filled in and published"
make_form A leave "Leave"; make_form A loud "Loud"; make_form B tokyo "Tokyo"; make_form A anon "Anonymous" ',"settings":{"anonymous":true}'
scored_form rating "Rating" '{"key":"service","question":"Service","type":"single_choice","options":["Good","Bad"],"right_answer":"Good","score_weight":1,"is_required":true,"order":0}'
scored_form graded "Graded" '{"key":"notes","question":"Notes","type":"long_text","score_weight":10,"is_required":true,"order":0}'
from_template A en leave_request "${F[leave.form]}" "$HR" "$OFFICE"; publish A "Leave request" "$DOC"; WF[leave]=$(get d.id)
LEAVE_REMINDER=$(reminder_at "$DOC" manager); HR_REMINDER=$(reminder_at "$DOC" hr)
from_template A en leave_request "${F[loud.form]}" "$HR" "$OFFICE" loud; publish A "Loud leave" "$DOC"; WF[loud]=$(get d.id)
from_template A en corrective_action "${F[rating.form]}" null null; publish A "Follow up" "$DOC"; WF[rating]=$(get d.id)
FIX_REMINDER=$(reminder_at "$DOC" follow_up)
from_template A ar corrective_action "${F[graded.form]}" null null; publish A "Follow up in Arabic" "$DOC"; WF[graded]=$(get d.id)
from_template B ar leave_request "${F[tokyo.form]}" "$B_HR" "$B_UNIT" loud; publish B "Tokyo leave" "$DOC"; WF[tokyo]=$(get d.id)

# --- the leave request -------------------------------------------------------------------------

echo "a leave request goes to the manager"
launch "r1 sender leave $SHORT" "r2 sender leave $LONG" "r3 sender leave $SHORT" "r4 sender leave $LONG" "r5 sender leave $SHORT" "r6 other leave $SHORT" "r7 sender leave $SWAPPED"
R1=${SUB[r1]}; R2=${SUB[r2]}; R3=${SUB[r3]}; R4=${SUB[r4]}; R5=${SUB[r5]}; R6=${SUB[r6]}; R7=${SUB[r7]}
look "$R1" "$R2" "$R3" "$R4" "$R5" "$R6" "$R7"
T1=$(get "d[$R1].manager.id"); T2=$(get "d[$R2].manager.id"); T3=$(get "d[$R3].manager.id"); T4=$(get "d[$R4].manager.id"); T5=$(get "d[$R5].manager.id"); T6=$(get "d[$R6].manager.id"); T7=$(get "d[$R7].manager.id")
[[ "$T1$T2$T3$T4$T5$T6$T7" =~ ^[0-9]+$ ]] || stop "no manager was asked :: $(echo "$BODY" | head -c 600)"
holds "$R1" "r.tasks.length===1&&r.manager.kind==='approval'&&r.manager.assignee===$BOSS&&r.manager.status==='open'" "3 working days: the sender's manager is asked"
holds "$R1" "(l=>l.length===1&&l[0].to===$BOSS&&l[0].link==='/tasks/$T1')(Object.values(r.told).flat())" "  and is the only one told, with a link to the task"
due_right "$A_CAL" "$R1" manager 1440 "$LEAVE_REMINDER" "  due in 24 working hours of A's calendar, and the message says when"
holds "$R2" "r.tasks.length===1&&r.manager.assignee===$BOSS" "4 working days: the manager comes first too"
holds "$R6" "r.tasks.length===1&&r.manager.assignee===$LEAD" "somebody else's request goes to their own manager"
not_theirs boss "$T6" "  whom it doesn't show to the other manager"
call boss GET "/workflow-tasks/$T1"; truthy "d.can_decide&&d.request.answers.some(a=>a.answer==='$SECRET')&&d.why.rule==='manager'" "the manager opens it, with the answers"
not_theirs sender "$T1" "the sender can't open the task"

echo "the manager decides"
decide boss "$T3" rejected r3-none; refused 422 workflow_tasks.comment_required "a rejection without a comment"
decide boss "$T3" rejected r3-boss "$COMMENT"; expect 200 "with one it is saved"
for one in "$T1 r1" "$T2 r2" "$T4 r4" "$T7 r7"; do read -r task name <<< "$one"; decide boss "$task" approved "$name-boss"; expect 200 "the manager approves $name"; done
settle "$R1" "$R2" "$R3" "$R4" "$R7"
holds "$R1" "r.status==='completed'&&r.outcome==='approved'&&r.ports.how_long==='short'&&r.tasks.length===1" "3 working days in 6 days of the calendar: approved, and HR wasn't asked"
holds "$R3" "r.status==='completed'&&r.outcome==='rejected'&&r.tasks.length===1&&!r.ports.how_long" "the rejected one ended there"
for one in "$R2 r2, one working day more" "$R4 r4, as long" "$R7 r7, whose dates are the wrong way round"; do
  read -r sub name <<< "$one"
  holds "$sub" "r.status==='waiting'&&r.ports.how_long==='default'&&r.tasks.length===2&&r.hr.role===$HR&&r.hr.status==='open'" "$name: HR is asked too"
  holds "$sub" "r.told.approval_due.filter(m=>m.link==='/tasks/'+r.hr.id).map(m=>m.to).join()==='$HR1'" "  and that is who holds the role in the unit that was chosen"
done
due_right "$A_CAL" "$R2" hr 1440 "$HR_REMINDER" "  with 24 working hours of their own"
H2=$(get "d[$R2].hr.id"); H4=$(get "d[$R4].hr.id")

echo "HR decides"
together "not_theirs hr2 '$H2' 'someone with the role in another unit can'\''t open it'" "not_theirs boss '$H2' 'nor can the manager'" \
  "decide hr2 '$H2' approved r2-hr2; refused 404 workflow_tasks.not_found 'nor decide it'"
decide hr1 "$H2" rejected r2-none; refused 422 workflow_tasks.comment_required "HR rejects without a comment"
call A GET "/submissions/$R2"; truthy "!d.review.status" "  which changed nothing"
decide hr1 "$H2" rejected r2-hr "$COMMENT"; expect 200 "with one it is saved"
decide hr1 "$H4" approved r4-hr; expect 200 "HR approves the other"
settle "$R1" "$R2" "$R3" "$R4"
holds "$R2" "r.status==='completed'&&r.outcome==='rejected'" "the first ended rejected"
holds "$R4" "r.status==='completed'&&r.outcome==='approved'" "the second approved"
for one in "$R1 r1 approved" "$R2 r2 rejected_because" "$R3 r3 rejected_because" "$R4 r4 approved"; do
  read -r sub name template <<< "$one"
  holds "$sub" "r.told.$template.length===1&&r.told.$template[0].to===$SENDER&&r.told.$template[0].link==='/submissions/mine'&&r.told.approved.length+r.told.rejected.length+r.told.rejected_because.length===1" "$name: its sender is told once that it is ${template%_because}"
done
for sub in "$R2" "$R3"; do
  holds "$sub" "r.told.rejected_because[0].params.reason==='$COMMENT'&&!JSON.stringify([r.log,r.breaches,{...r.told,rejected_because:[]},{...r.sent,rejected_because:[]}]).includes('$COMMENT')" "  with what the approver wrote, which is in no other message and not in the log"
  holds "$sub" "(r.sent.rejected_because||[]).every(m=>m.to===$SENDER)" "  nor sent to anybody else"
done
for one in "$R1 r1 approved" "$R2 r2 rejected" "$R3 r3 rejected" "$R4 r4 approved"; do
  read -r sub name outcome <<< "$one"
  call A GET "/submissions/$sub"; truthy "d.review.status==='$outcome'&&d.review.reason===null&&!JSON.stringify(d).includes('$COMMENT')" "$name: its review is $outcome, and says nothing of what an approver wrote"
  call sender GET "/submissions/$sub"; truthy "d.decision.status==='$outcome'&&d.decision.reason===$([ $outcome = rejected ] && echo "'$COMMENT'" || echo null)&&d.decision.decided_at" "  its sender reads that on it$([ $outcome = rejected ] && echo ", and why")"
done
call hr1 GET "/workflow-tasks/$H2"; truthy "d.outcome==='rejected'&&d.comment==='$COMMENT'&&d.request===null&&d.why.conditions.length===0&&!JSON.stringify(d).includes('$SECRET')" "HR still reads what it decided and wrote, but now that it is over neither the answers nor which way the request came"
call hr1 GET "/workflow-tasks/$H2/history"; truthy "d.length===2&&d.filter(t=>t.comment!==null).length===1" "  in the history too"
call boss GET "/workflow-tasks/$T2/history"; truthy "d.length===2&&d.every(t=>t.comment===null)&&!JSON.stringify(d).includes('$COMMENT')" "the manager, who approved it, doesn't read what HR wrote"
call reader GET "/workflow-tasks/$H2"; truthy "d.id===$H2&&d.why.conditions.length===0&&d.request===null&&d.comment===null" "with workflows:read alone, the task says neither, nor the answers"
call sender GET "/notifications?limit=100&locale=en"
truthy "d.items.some(n=>n.title==='Approved: Leave $S'&&n.link==='/submissions/mine'&&!n.body.includes('$COMMENT'))&&(l=>l.length>=2&&l.every(n=>n.body.includes('$COMMENT')))(d.items.filter(n=>n.title==='Not approved: Leave $S'))&&!JSON.stringify(d).includes('$SECRET')" "the sender reads both in the bell, the rejected ones with the reason"
for who in boss hr1 A; do call $who GET "/notifications?limit=100&locale=en"; truthy "!JSON.stringify(d).includes('$COMMENT')" "  and nobody else does: $who"; done

# --- a low score -------------------------------------------------------------------------------

echo "a low score about an employee"
for try in $(seq 1 "$TRIES"); do   # as launch does: an older API makes no deadline
  rate low rating "$WORKER" '"Bad"'; rate low2 rating "$WORKER" '"Bad"'
  settle "${SUB[low]}" "${SUB[low2]}"
  [ "$(get "[${SUB[low]},${SUB[low2]}].every($STARTED)")" = true ] && break
  echo "  note  no task with a deadline yet. Rating again ($try of $TRIES)"
done
rate high rating "$WORKER" '"Good"'; rate nobody rating - '"Bad"'; rate byhand graded "$WORKER" "\"$SECRET\""
LOW=${SUB[low]}; LOW2=${SUB[low2]}; HIGH=${SUB[high]}; NOBODY=${SUB[nobody]}; BYHAND=${SUB[byhand]}
settle "$LOW" "$LOW2" "$HIGH" "$NOBODY" "$BYHAND"
FT=$(get "d[$LOW]?.follow_up?.id"); FRUN=$(get "d[$LOW]?.run")
[[ "$FT" =~ ^[0-9]+$ ]] || stop "a low score made no task :: $(echo "$BODY" | head -c 600)"
holds "$LOW" "r.n.instance_started===1&&r.tasks.length===1&&r.follow_up.kind==='task'&&r.follow_up.status==='open'&&r.follow_up.assignee===$LEAD" "makes one task, for the manager of who is rated"
holds "$LOW" "(l=>l.length===1&&l[0].to===$LEAD&&l[0].template==='workflow.task_due'&&l[0].link==='/tasks/$FT')(Object.values(r.told).flat())" "  who is the only one told"
task_due_right "$A_CAL" "$LOW" follow_up 1440 "$FIX_REMINDER" "  due in 24 working hours"
truthy "!d[$HIGH]" "a high score starts nothing"
truthy "!d[$NOBODY]" "nor does a low one about nobody"
truthy "!d[$BYHAND]" "nor one that nobody has graded yet"
call A GET "/workflow-tasks?scope=all&limit=200"; truthy "d.items.filter(t=>[$HIGH,$NOBODY,$BYHAND].includes(t.submission_id)).length===0&&d.items.filter(t=>t.submission_id===$LOW).length===1" "  the list of every task agrees"
together "not_theirs boss '$FT' 'the manager of who rated can'\''t open it'" "not_theirs worker '$FT' 'nor can who is rated, who is the head of the unit too'" \
  "not_theirs sender '$FT' 'nor who rated'" "not_theirs chief '$FT' 'nor the manager'\''s own manager'"
call lead GET "/workflow-tasks?limit=200"; truthy "d.items.some(t=>t.id===$FT&&t.kind==='task'&&t.due_at)" "it is in the manager's inbox, with the deadline"
call lead GET "/workflow-tasks/$FT"; truthy "d.can_decide&&d.instructions&&d.why.of==='subject'" "  and says what to do"
call A POST "/workflow-tasks/$FT/reassign" "{\"employee_id\":$WORKER}"; refused 422 workflow_tasks.assignee_is_subject "an admin can't give it to who is rated either"
decide boss "$FT" "done" low-boss; refused 404 workflow_tasks.not_found "nobody else can mark it as done"
decide lead "$FT" "done" low-lead; expect 200 "the manager does"
settle "$LOW"
holds "$LOW" "r.status==='completed'&&r.n.instance_finished===1&&r.follow_up.outcome==='done'&&r.follow_up.by===$LEAD" "  and the workflow ends"

echo "graded again"
grade "$LOW" '{"override":{"score":20,"reason":"Seen again"}}' "the total is set by hand"
grade "$LOW" '{"override":{"score":10,"reason":"And again"}}' "and once more"
grade "$BYHAND" "{\"questions\":{\"${F[graded.q]}\":{\"points\":3}}}" "a written answer gets 3 of 10"
settle "$LOW" "$BYHAND"
holds "$LOW" "r.run===$FRUN&&r.n.instance_started===1&&r.tasks.length===1&&r.told.task_due.length===1" "the first still has one run, one task and one message"
holds "$BYHAND" "r.n.instance_started===1&&r.tasks.length===1&&r.follow_up.assignee===$LEAD&&r.told.task_due.length===1" "the second starts now that it is graded"
HRUN=$(get "d[$BYHAND]?.run")
grade "$BYHAND" "{\"questions\":{\"${F[graded.q]}\":{\"points\":2}}}" "its points are changed"
grade "$BYHAND" "{\"questions\":{\"${F[graded.q]}\":{\"points\":2}},\"override\":{\"score\":5,\"reason\":\"By hand\"}}" "and its total too"
settle "$BYHAND"
holds "$BYHAND" "r.run===$HRUN&&r.n.instance_started===1&&r.tasks.length===1&&r.told.task_due.length===1" "  and it still has one of each"

# --- the deadlines -----------------------------------------------------------------------------

echo "the deadlines pass"
pass_time reminder "$R5"
tick 1 workflows.deadlines
look "$R5"
holds "$R5" "r.told.reminder.length===1&&r.told.reminder[0].to===$BOSS&&r.told.reminder[0].link==='/tasks/$T5'&&r.manager.assignee===$BOSS&&!r.manager.overdue" "the manager is reminded, and still has it"
pass_time deadline "$R5" "$LOW2"
tick 1 workflows.deadlines
look "$R5" "$LOW2"
holds "$R5" "$ONCE&&r.manager.id===$T5&&r.manager.assignee===$HEAD&&r.manager.overdue&&r.told.escalated_to_you[0].to===$HEAD" "the leave request is with the head of the sender's unit now, who is told once"
not_theirs boss "$T5" "the manager no longer has it"
decide head "$T5" approved r5-head; expect 200 "the head approves"
settle "$R5"
holds "$R5" "r.status==='completed'&&r.outcome==='approved'&&r.told.approved.length===1" "  and the sender is told"

echo "a late follow-up, when who is rated is the head of their own unit"
look "$LOW2"
LT=$(get "d[$LOW2]?.follow_up?.id")
holds "$LOW2" "r.n.breached===1&&r.n.deadline_passed===1&&r.n.task_reassigned===0&&r.tasks.length===1&&r.follow_up.assignee===$LEAD&&r.follow_up.status==='open'&&r.follow_up.overdue&&!r.follow_up.timer" "the task is late, and still their manager's"
holds "$LOW2" "r.told.escalated.length===1&&r.told.escalated[0].to===$CHIEF&&r.told.escalated[0].link===null&&r.entry.deadline_passed.escalation==='notify'&&r.told.escalated_to_you.length===0&&r.told.overdue.length===0" "the manager two levels up is told once, without a link, as it isn't theirs"
# who is rated must not learn of it: not the task, a message, or the response
not_a_word() { # not_a_word WHEN: nothing of these runs was said or sent to who is rated
  holds "$LOW2" "(l=>l.length>0&&l.every(m=>[$LEAD,$CHIEF].includes(m.to)&&m.address!=='wd-worker-$S@example.com'))([...Object.values(r.told).flat(),...Object.values(r.sent).flat()])" "$1: no message or delivery of it is to anybody else, who is rated least of all"
  call worker GET "/notifications?limit=100"; truthy "d.items.length===0&&d.unread===0" "  nothing in the bell of who is rated"
  call worker GET "/workflow-tasks?limit=200"; truthy "d.total===0&&d.items.length===0" "  nor in their inbox"
  call worker GET "/workflow-tasks?status=done&limit=200"; truthy "d.total===0&&d.items.length===0" "  nor among what they did"
}
not_a_word "once it is late"
together "not_theirs worker '$LT' 'who is rated can'\''t open the task'" \
  "call worker GET '/workflow-tasks/$LT/history'; refused 404 workflow_tasks.not_found 'nor its history'" \
  "call worker POST '/workflow-tasks/$LT/claim'; refused 404 workflow_tasks.not_found 'nor take it'" \
  "decide worker '$LT' 'done' low2-worker; refused 404 workflow_tasks.not_found 'nor mark it as done'"
together "call worker GET '/workflow-tasks?scope=all'; refused 403 auth.permissions_missing 'nor list everybody'\''s'" \
  "call worker GET '/submissions/$LOW2'; refused 403 submissions.view_denied 'nor open the response'" \
  "call worker GET '/submissions/$LOW2/detail'; refused 403 submissions.view_denied 'nor its answers and score'" \
  "call worker GET '/submissions?limit=200'; same \"\$CODE \$(get 'd.items.filter(i=>i.id===$LOW2).length')\" '200 0' 'nor find it in a list'"
not_theirs chief "$LT" "the manager two levels up can't open it either: they are only told"
call lead GET "/workflow-tasks/$LT"; truthy "d.can_decide&&d.overdue_at&&d.submission_id===$LOW2" "their manager still can"
decide lead "$LT" "done" low2-lead; expect 200 "  and marks it as done"
settle "$LOW2"
holds "$LOW2" "r.status==='completed'&&r.tasks.length===1&&r.follow_up.by===$LEAD" "  which ends it"
not_a_word "and after that"

# --- every channel -----------------------------------------------------------------------------

echo "messages on every channel"
# the same leave request with every channel switched on, in A and in B. The step
# has to be made by this script's API: another one may have fewer channels
TOLD_A=""; TOLD_B=""
for try in $(seq 1 "$TRIES"); do
  again=()
  [ -n "$TOLD_A" ] || again+=("m1 sender loud $SHORT")
  [ -n "$TOLD_B" ] || again+=("b1 bsender tokyo $SHORT")
  [ ${#again[@]} -gt 0 ] || break
  [ "$try" = 1 ] || echo "  note  another API made some of these messages. Sending again ($try of $TRIES)"
  launch "${again[@]}"
  ! ours "${SUB[b1]}" approval_due || TOLD_B=1
  if [ -z "$TOLD_A" ] && ours "${SUB[m1]}" approval_due; then
    look "${SUB[m1]}"
    decide boss "$(get "d[${SUB[m1]}].manager.id")" approved "m1-boss-$try"; need 200 "the manager approves"
    settle "${SUB[m1]}"
    ! ours "${SUB[m1]}" approved || TOLD_A=1
  fi
done
M1=${SUB[m1]}; B1=${SUB[b1]}
if [ -n "$TOLD_A" ] && [ -n "$TOLD_B" ]; then pass "both organisations have messages to send"; else bad "this script's API made no messages to send :: $(grep -c '^HELD' "$TMP/api.log") in its log"; fi
SENT="$(deliver send)"
[ "${SENT:0:1}" = "{" ] || { bad "the messages were sent :: $(tail -2 "$TMP/deliver.log" | head -c 400)"; SENT='{"sent":{},"failed":[]}'; }
printf '%s' "$SENT" > "$TMP/sent.json"
same "$(echo "$SENT" | js "d.failed.join('; ')")" "" "every one of them was taken"
curl -s "$SMOCK/__state" > "$TMP/slack.json"; curl -s "$MOCK/__state" > "$TMP/teams.json"; curl -s "$PMOCK/__state" > "$TMP/phone.json"
[ -f "$TMP/mail.jsonl" ] || : > "$TMP/mail.jsonl"
look "$M1" "$B1"; printf '%s' "$BODY" > "$TMP/state.json"
MT=$(get "d[$M1]?.manager?.id"); BT=$(get "d[$B1]?.manager?.id")

# what was said, in one go: each channel's text, link and address, and then
# everything the stand-ins hold
cat > "$TMP/messages.js" <<'JSEOF'
const fs = require("fs");
const [dir, tally, settings] = process.argv.slice(2);
const x = JSON.parse(settings);
const read = (name) => JSON.parse(fs.readFileSync(`${dir}/${name}.json`, "utf8"));
const say = (ok, what, found) => {
  fs.appendFileSync(tally, ok ? "ok\n" : "FAIL\n");
  console.log(ok ? `  ok    ${what}` : `  FAIL  ${what} :: ${(JSON.stringify(found) ?? "nothing").slice(0, 900)}`);
};
const once = (list, test, what) => say(list.filter(test).length === 1, what, list.slice(-4));

try {
  const runs = read("state"), slack = read("slack"), phone = read("phone"), sent = read("sent").sent;
  const teams = read("teams").map((p) => {
    const card = p.payload.attachments[0].content;
    return { flow: p.id, title: card.body[0]?.inlines[0].text, text: card.body[1]?.inlines[0].text, url: card.actions?.[0].url ?? null };
  });
  const mail = fs.readFileSync(`${dir}/mail.jsonl`, "utf8").split("\n").filter(Boolean).map((line) => {
    const [, address, subject, text] = JSON.parse(line).record.message.match(/^email \(not sent\) to (\S+): ([^\n]*)\n([\s\S]*)$/);
    return { address, subject, text };
  });

  // one message: to this person in their language, and to the organisation's
  // Slack and Teams in the usual one
  const everywhere = (run, template, org, to, own, post) => {
    const rows = run?.sent[template] ?? [], told = run?.told[template] ?? [];
    say(told.length === 1 && told[0].to === to.id && told[0].link === own.link, "in the app, to them only, with the link", told);
    say(rows.map((m) => m.channel).sort().join() === "email,slack,sms,teams,whatsapp" && rows.every((m) => m.status === "sent"),
      "  and once each by email, SMS, WhatsApp, Slack and Teams", rows.map((m) => [m.channel, m.status]));
    const link = x.app + own.link, short = [own.title, own.body, link].join("\n");
    once(mail, (m) => m.address === to.email && m.subject === own.title && m.text === [own.title, own.body, link].join("\n\n"), "  the email: subject, text and link");
    once(phone, (m) => m.via === "twilio" && m.to === to.phone && m.text === short, "  the SMS: their number, text and link");
    once(phone, (m) => m.via === "meta" && m.to === to.phone.slice(1) && m.text === short, "  the WhatsApp message too");
    // a post names no task, so those of a response that was sent again look the same
    const posted = (list, test, what) => ((n) => say(n >= 1 && n <= org.posts, what, list.slice(-4)))(list.filter(test).length);
    const said = `*${post.title}*\n${[post.body, post.link && x.app + post.link].filter(Boolean).join("\n")}`;
    posted(slack, (p) => p.path.startsWith(`/services/${org.team}/`) && p.text === said, `  Slack: ${post.link ? "with a link to the inbox, not to one person's task" : "without a link"}`);
    posted(teams, (p) => p.flow === org.flow && p.title === post.title && p.text === post.body && p.url === (post.link && x.app + post.link), "  Teams: the same on a card");
  };
  const asked = (run, step, form) => ({
    title: `Approval needed: ${step}`,
    body: `A response to ${form} is waiting for a decision. It is due by ${run?.sent.approval_due[0]?.params.due}.`,
  });

  const m1 = runs[x.m1], b1 = runs[x.b1];
  console.log("  the manager is asked:");
  let words = asked(m1, x.step, x.loud);
  everywhere(m1, "approval_due", x.A, x.boss, { ...words, link: `/tasks/${x.m1Task}` }, { ...words, link: "/tasks" });
  console.log("  the sender, who reads Arabic, is told how it ended:");
  everywhere(m1, "approved", x.A, x.sender,
    { title: `تمت الموافقة: ${x.loud}`, body: `تمت الموافقة على الرد على ${x.loud}.`, link: "/submissions/mine" },
    { title: `Approved: ${x.loud}`, body: `The response to ${x.loud} was approved.`, link: null });
  console.log("  in B, whose workflow was made from the Arabic template:");
  words = asked(b1, x.stepAr, x.tokyo);
  everywhere(b1, "approval_due", x.B, x.bboss, { ...words, link: `/tasks/${x.b1Task}` }, { ...words, link: "/tasks" });

  console.log("  all that was sent in this run:");
  const total = (channel) => Object.entries(sent).filter(([key]) => key.endsWith(`/${channel}`)).reduce((n, [, count]) => n + count, 0);
  const counts = { email: mail.length, sms: phone.filter((m) => m.via === "twilio").length, whatsapp: phone.filter((m) => m.via === "meta").length, slack: slack.length, teams: teams.length };
  say(Object.entries(counts).every(([channel, n]) => n > 0 && n === total(channel)), "each stand-in got as many as were sent", { counts, sent });
  const isB = (text) => text.includes(x.tokyo), isA = (text) => x.formsOfA.some((form) => text.includes(form));
  const apart = (list, text, ofA, ofB) => list.every((m) => (ofA(m) && isA(text(m)) && !isB(text(m))) || (ofB(m) && isB(text(m)) && !isA(text(m))));
  say(apart(slack, (p) => p.text, (p) => p.path.startsWith(`/services/${x.A.team}/`), (p) => p.path.startsWith(`/services/${x.B.team}/`)), "Slack: A's webhook got only what is about A's forms, and B's only B's", slack.map((p) => [p.path.split("/")[2], p.text]));
  say(apart(teams, (p) => p.text, (p) => p.flow === x.A.flow, (p) => p.flow === x.B.flow), "Teams: the same", teams);
  const digits = (m) => m.to.replace("+", "");
  say(apart(phone, (m) => m.text, (m) => x.phonesOfA.includes(digits(m)), (m) => x.phonesOfB.includes(digits(m))), "the phones: the same, and no other number", phone);
  say(apart(mail, (m) => m.text, (m) => x.mailOfA.includes(m.address), (m) => x.mailOfB.includes(m.address)), "the emails: the same, and no other address", mail);
  const everything = [...slack.map((p) => p.text), ...teams.map((p) => JSON.stringify(p)), ...phone.map((m) => m.text), ...mail.map((m) => m.subject + m.text)];
  say(!everything.some((text) => x.secrets.some((word) => text.includes(word))), "no answer, or name or address of a person is in any of them",
    everything.filter((text) => x.secrets.some((word) => text.includes(word))));
  // what an approver wrote: in the emails that tell the sender why, and in nothing else
  const why = mail.filter((m) => m.text.includes(x.comment));
  say(why.length === x.whyMails && why.every((m) => m.address === x.sender.email && m.subject === `لم تتم الموافقة: ${x.leave}`), "what an approver wrote is only in the emails that tell the sender why it was rejected", { why, whyMails: x.whyMails });
  say(everything.filter((text) => text.includes(x.comment)).length === why.length, "  not on Slack or Teams, nor in a message to a phone", everything.filter((text) => text.includes(x.comment)));
} catch (thrown) { say(false, "the messages were read", { error: thrown.stack }); }
JSEOF
posts() { grep -c "^HELD $1 [0-9]* workflow.approval_due slack" "$TMP/api.log"; }   # posts ORGANISATION: how often its channel was told of a new step
# nobody else of A's is ever to be written to: not HR of another unit, nor who is rated
email() { echo "wd-$1-$S@example.com"; }
quoted() { local one out=""; for one in "$@"; do out+="${out:+,}\"$one\""; done; echo "[$out]"; }
if [[ "$MT" =~ ^[0-9]+$ && "$BT" =~ ^[0-9]+$ ]]; then
  node "$TMP/messages.js" "$TMP" "$TMP/tally.messages" "{\"app\":\"$APP_URL\",\"m1\":$M1,\"b1\":$B1,\"m1Task\":$MT,\"b1Task\":$BT,
    \"step\":\"$MANAGER_STEP\",\"stepAr\":\"$MANAGER_STEP_AR\",\"loud\":\"Loud $S\",\"tokyo\":\"Tokyo $S\",
    \"formsOfA\":$(quoted "Leave $S" "Loud $S" "Rating $S" "Graded $S"),
    \"A\":{\"team\":\"TA$S\",\"flow\":\"flowa$S\",\"posts\":$(posts "$A_ORG")},\"B\":{\"team\":\"TB$S\",\"flow\":\"flowb$S\",\"posts\":$(posts "$B_ORG")},
    \"boss\":{\"id\":$BOSS,\"email\":\"$(email boss)\",\"phone\":\"$P_BOSS\"},\"sender\":{\"id\":$SENDER,\"email\":\"$(email sender)\",\"phone\":\"$P_SENDER\"},
    \"bboss\":{\"id\":$BBOSS,\"email\":\"$(email bboss)\",\"phone\":\"$P_BBOSS\"},
    \"phonesOfA\":$(quoted "${P_BOSS#+}" "${P_SENDER#+}"),\"phonesOfB\":$(quoted "${P_BBOSS#+}" "${P_BSENDER#+}"),
    \"mailOfA\":$(quoted "$(email boss)" "$(email lead)" "$(email head)" "$(email chief)" "$(email sender)" "$(email other)" "$(email hr1)"),
    \"mailOfB\":$(quoted "$(email bboss)" "$(email bsender)"),
    \"comment\":\"$COMMENT\",\"leave\":\"Leave $S\",\"whyMails\":$(grep -c "^HELD $A_ORG [0-9]* workflow.rejected_because email" "$TMP/api.log"),
    \"secrets\":$(quoted "$SECRET" "$FAMILY" "@example.com" "wd_" "${P_BOSS#+}" "${P_SENDER#+}")}"
else bad "both organisations have a run to look at :: $(echo "$BODY" | head -c 400)"; fi
call boss GET "/notifications?limit=100&locale=en"
truthy "d.items.some(n=>n.title==='Approval needed: $MANAGER_STEP'&&n.body.includes('Loud $S')&&n.link==='/tasks/$MT')" "the manager reads it in the bell"
same "$(deliver send | js "Object.keys(d.sent).length+d.failed.length")" 0 "nothing is sent a second time"

# --- the dashboard -----------------------------------------------------------------------------

echo "the dashboard of the leave requests"
HOURS='[{"name":"n","agg":"count"},{"name":"decided","agg":"count","field":"decision_hours"},{"name":"avg","agg":"avg","field":"decision_hours"},{"name":"lo","agg":"min","field":"decision_hours"},{"name":"hi","agg":"max","field":"decision_hours"}]'
query() { printf '{"source":{"type":"form","form_id":%s},"measures":%s,"dimensions":%s}' "$1" "$HOURS" "${2:-[]}"; }   # query FORM [DIMENSIONS]
dq() { call "$1" POST /dashboards/query "{\"query\":$(query "$2" "${3:-[]}")${4:+,\"filters\":$4}}"; }   # dq JAR FORM [DIMENSIONS] [FILTERS]
sent_to() { call "$1" GET "/submissions?form_id=$2&status_in=submitted,late&limit=1"; need 200 "the list of responses"; N=$(get d.total); }   # N: as many as the list has
LEAVE=${F[leave.form]}
dq A "$LEAVE"; expect 200 "A's admin asks for the hours to a decision"
truthy "(r=>r.decided===5&&typeof r.avg==='number'&&r.lo>=0&&r.hi<3&&r.avg>=r.lo&&r.avg<=r.hi)(d.rows[0])" "5 decisions, each within the time this script has run"
# and now sent 2, 6, 10, 10 and 22 hours before the decision: nothing in the API sets that
AGED="$(api_py - "$TAG" "$A_ORG" "$R1:2" "$R2:6" "$R3:10" "$R4:10" "$R5:22" 2>>"$TMP/state.log" <<'PYEOF' | tail -1 | tr -d '\r'
import sys
from sqlalchemy import bindparam, text
from db import system_session
from scripts import _e2e_isolation_names

AGE = text("""
update submissions set submitted_at = reviewed_at - make_interval(hours => :hours), started_at = reviewed_at - make_interval(hours => :hours)
where id = :sub and reviewed_at is not null and organisation_id = :org
  and organisation_id in (select id from organisations where name in :names) returning submitted_at
""").bindparams(bindparam("names", expanding=True))
tag, org, *which = sys.argv[1:]
aged = 0
with system_session() as db:
    for one in which:
        sub, hours = map(int, one.split(":"))
        sent = db.scalar(AGE, {"sub": sub, "hours": hours, "org": int(org), "names": list(_e2e_isolation_names(tag).values())})
        if sent is not None:
            db.execute(text("update submission_values set submitted_at = :sent where submission_id = :sub"), {"sent": sent, "sub": sub})
            aged += 1
    db.commit()
print(aged)
PYEOF
)"
[ "$AGED" = 5 ] || bad "the five responses were dated back: '$AGED' :: $(tail -1 "$TMP/state.log" | head -c 300)"
sent_to A "$LEAVE"; N_ALL=$N; sent_to boss "$LEAVE"; N_SHOP=$N; sent_to lead "$LEAVE"; N_DEPOT=$N
NEARLY="(a,b)=>a!==null&&Math.abs(a-b)<0.01"
dq A "$LEAVE"
truthy "d.scope==='organisation'&&d.rows.length===1&&d.rows[0].n===$N_ALL&&$N_ALL>=7" "every request is counted, as the list of responses has them ($N_ALL)"
truthy "(near=>(r=>r.decided===5&&near(r.avg,10)&&near(r.lo,2)&&near(r.hi,22))(d.rows[0]))($NEARLY)" "10 hours to a decision on average, from 2 to 22"
dq A "$LEAVE" '[{"field":"unit"}]'
truthy "(near=>(r=>r&&r.n===$N_SHOP&&r.decided===5&&near(r.avg,10))(d.rows.find(r=>r.unit===$SHOP)))($NEARLY)" "by unit: the shop has them all"
truthy "(r=>r&&r.n===$N_DEPOT&&r.n>=1&&r.decided===0&&r.avg===null&&r.lo===null&&r.hi===null)(d.rows.find(r=>r.unit===$DEPOT))" "  and the depot, where nobody has decided yet, has no average and not 0"

echo "a manager sees their own units"
dq boss "$LEAVE" '[{"field":"unit"}]'; expect 200 "the shop's manager asks the same"
truthy "d.scope==='units'&&d.rows.length===1&&d.rows[0].unit===$SHOP&&d.rows[0].n===$N_SHOP&&$N_SHOP===$N_ALL-$N_DEPOT&&!JSON.stringify(d).includes('Depot')" "  and gets the shop only"
dq boss "$LEAVE" '[]' "[{\"dimension\":\"unit\",\"values\":[$DEPOT]}]"; truthy "d.rows.length===0||(d.rows[0].n===0&&d.rows[0].avg===null)" "  also when they ask for the depot"
dq lead "$LEAVE"; truthy "d.rows.length===1&&d.rows[0].n===$N_DEPOT&&d.rows[0].decided===0&&d.rows[0].avg===null" "the depot's manager: their requests, and no decision of the shop's"
dq sender "$LEAVE"; refused 403 auth.permissions_missing "someone who may not see dashboards"

HOURS_KPI="(d.definition.widgets||[]).filter(w=>w.chart.type==='kpi'&&w.chart.query.measures.length===1&&w.chart.query.measures[0].field==='decision_hours')"
call A GET "/dashboards/ready-made/$LEAVE" "" -H 'Accept-Language: en'; expect 200 "the form's ready-made dashboard"
truthy "$HOURS_KPI.length===1&&$HOURS_KPI[0].chart.title" "  has the time to a decision on it"
KPI="$(get "JSON.stringify($HOURS_KPI[0]?.chart??null)")"
call A POST /dashboards/query "{\"query\":$(echo "$KPI" | js "JSON.stringify(d?.query??null)")}"
truthy "(near=>near(Object.values(d.rows[0])[0],10))($NEARLY)" "  which says 10 hours"
call boss GET "/dashboards/ready-made/$LEAVE"; truthy "$HOURS_KPI.length===1" "the shop's manager has it too"
call lead GET "/dashboards/ready-made/$LEAVE"; expect 200 "the depot's manager opens it"
truthy "$HOURS_KPI.length===0" "  and has none, so it doesn't say that others decided"
[ "$KPI" != null ] || KPI="{\"schema\":\"chart/1.0\",\"type\":\"kpi\",\"title\":\"Hours\",\"query\":{\"source\":{\"type\":\"form\",\"form_id\":$LEAVE},\"measures\":[{\"name\":\"value\",\"agg\":\"count\"}]}}"
call A POST /dashboards "{\"name\":\"Leave board $S\",\"visibility\":\"data\",\"definition\":{\"schema\":\"dashboard/1.0\",\"widgets\":[{\"id\":\"w1\",\"x\":0,\"y\":0,\"w\":3,\"h\":2,\"chart\":$KPI}],\"filters\":[]}}"
expect 201 "A saves a dashboard with it"; need 201 "A's dashboard"; BOARD=$(get d.id); BOARD_ETAG="$(get d.etag)"
call boss GET "/dashboards/$BOARD"; expect 200 "the shop's manager opens it"

echo "an anonymous form gives nobody away"
ANON=${F[anon.form]}
send x1 sender anon $SHORT; send x2 other anon $SHORT; X1=$(cat "$TMP/sub.x1"); X2=$(cat "$TMP/sub.x2")
call A PUT "/submissions/$X1/review" '{"status":"in_review"}'; need 200 "the anonymous response is in review"
call A PUT "/submissions/$X1/review" '{"status":"approved"}'; expect 200 "one of two anonymous responses is approved"
nobody_named() { # nobody_named WHAT: nothing in the answer says who sent one, or from where
  same "$(echo "$BODY" | grep -cE "Shop $S|Depot $S|$FAMILY|wd[_-](sender|other)")" 0 "$1"
}
dq A "$ANON"; truthy "d.rows.length===1&&d.rows[0].n===2&&d.rows[0].decided===1&&d.rows[0].avg>=0&&d.rows[0].avg<1" "both are counted, and the one decision"
dq A "$ANON" '[{"field":"unit"},{"field":"branch"},{"field":"employee"}]'
truthy "d.rows.length===1&&d.rows[0].n===2&&d.rows[0].unit===null&&d.rows[0].branch===null&&d.rows[0].employee===null" "by unit, branch and employee: one row, about nobody"
nobody_named "  and no name in the answer"
dq A "$ANON" '[]' "[{\"dimension\":\"unit\",\"values\":[$SHOP]}]"; truthy "d.rows.length===0||(d.rows[0].n===0&&d.rows[0].decided===0&&d.rows[0].avg===null)" "asked for the sender's unit: nothing, and no hours"
dq boss "$ANON" '[{"field":"unit"},{"field":"employee"}]'; truthy "d.rows.length===1&&d.rows[0].n===1&&d.rows[0].unit===null&&d.rows[0].employee===null" "the sender's manager counts one, and doesn't read who or where either"
nobody_named "  nor a name"
call A GET "/dashboards/ready-made/$ANON"
truthy "$HOURS_KPI.length===1&&!d.definition.widgets.some(w=>(w.chart.query.dimensions||[]).some(x=>['unit','branch','employee'].includes(x.field)))" "its ready-made dashboard has the hours, and no chart by unit, branch or employee"
call A GET "/submissions?form_id=$ANON&limit=50"; truthy "d.total===2&&d.items.every(i=>i.anonymous&&i.user_id===null&&i.submitter_name===null)" "the list of responses names nobody"

# --- the other organisation ----------------------------------------------------------------------

echo "B's side"
missing() { # missing "METHOD PATH ERROR [JSON]": B asks for something of A's
  local method path error json; read -r method path error json <<< "$1"
  call B "$method" "$path" "$json" -H "If-Match: $ETAG_FOR_B"; refused 404 "$error" "B: $method ${path%%\?*}"
}
call A GET "/workflows/${WF[leave]}"; need 200 "A's workflow"; LEAVE_ETAG="$(get d.draft_etag)"
W=${WF[leave]}; ETAG_FOR_B="$LEAVE_ETAG"
together "missing 'GET /workflows/$W workflows.not_found'" "missing 'PATCH /workflows/$W workflows.not_found {\"name\":\"Mine\"}'" \
  "missing 'POST /workflows/$W/publish workflows.not_found'" "missing 'POST /workflows/$W/retire workflows.not_found'" \
  "missing 'GET /workflows/$W/versions workflows.not_found'" "missing 'GET /workflows/$W/references workflows.not_found'" \
  "missing 'GET /workflows/form-fields/$LEAVE forms.not_found'"
together "missing 'GET /workflow-tasks/$T6 workflow_tasks.not_found'" "missing 'GET /workflow-tasks/$T6/history workflow_tasks.not_found'" \
  "missing 'POST /workflow-tasks/$T6/decide workflow_tasks.not_found {\"outcome\":\"approved\",\"decision_key\":\"theirs-$S\"}'" \
  "missing 'POST /workflow-tasks/$T6/reassign workflow_tasks.not_found {\"employee_id\":$B_ADMIN}'" "missing 'GET /workflow-tasks/$FT workflow_tasks.not_found'"
together "missing 'GET /submissions/$R2 submissions.not_found'" "missing 'GET /submissions/$R2/detail submissions.not_found'" \
  "missing 'PUT /submissions/$LOW/grading submissions.not_found {\"override\":{\"score\":99,\"reason\":\"theirs\"}}'" \
  "missing 'PUT /submissions/$R6/review submissions.not_found {\"status\":\"in_review\"}'"
ETAG_FOR_B="$BOARD_ETAG"
together "missing 'GET /dashboards/$BOARD dashboards.not_found'" "missing 'PATCH /dashboards/$BOARD dashboards.not_found {\"name\":\"Mine\"}'" \
  "missing 'DELETE /dashboards/$BOARD dashboards.not_found'" "missing 'GET /dashboards/sources/forms/$LEAVE forms.not_found'" \
  "missing 'GET /dashboards/ready-made/$LEAVE forms.not_found'" "missing 'POST /dashboards/query forms.not_found {\"query\":$(query "$LEAVE")}'"

call B GET /workflows/templates "" -H 'Accept-Language: en'; expect 200 "B reads the templates"
same "$BODY" "$EN" "  which are the same for everybody"
truthy "(ids=>d.every(t=>ids(t.document)===0))(function ids(v){return v&&typeof v==='object'?Object.entries(v).reduce((n,[k,x])=>n+(/_id\$/.test(k)&&x!==null?1:0)+ids(x),0):0})" "  and hold no id of anybody's"
from_template B en leave_request "$LEAVE" "$HR" "$OFFICE"
call B POST /workflows "{\"name\":\"Theirs $S\",\"document\":$DOC}"; expect 201 "B saves one with A's form, role and unit in it"
THEIRS=$(get d.id)
call B POST "/workflows/$THEIRS/publish" "" -H "If-Match: $(get d.draft_etag)"; refused 422 workflows.not_publishable "  and can't publish it"
truthy "['form','role','unit'].every(k=>d.detail.some(i=>i.code==='workflow_checks.'+k+'_not_found'))&&!/Leave $S|Office/.test(JSON.stringify(d))" "  as B has no such form, role or unit, and nothing says what they are called"
call B GET "/workflows/$THEIRS/references"; expect 200 "  its draft can be read"; same "$(echo "$BODY" | grep -cE "\"(HR|Leave $S|Office $S)\"")" 0 "  and doesn't say it either"

call B GET "/workflows?limit=200"; truthy "d.items.length===2&&d.items.every(w=>[$THEIRS,${WF[tokyo]}].includes(w.id))" "B lists its own workflows only"
call B GET "/workflow-tasks?scope=all&limit=200"; truthy "d.total>=1&&d.items.every(t=>t.workflow_name==='Tokyo leave $S')" "its own tasks only"
A_SUBS="$R1,$R2,$R3,$R4,$R5,$R6,$R7,$LOW,$LOW2,$HIGH,$NOBODY,$BYHAND,$M1"
call B GET "/submissions?limit=200"; truthy "d.total>=1&&d.items.every(i=>i.form_id===${F[tokyo.form]})" "its own responses only"
call B GET /dashboards; truthy "d.total===0" "no dashboard"
call B GET /dashboards/sources; truthy "d.items.map(i=>i.form_id).join()==='${F[tokyo.form]}'" "its own form as the only source"
call B GET "/notifications?limit=100"; truthy "d.items.length===0" "nothing in the bell of B's admin"
call bboss GET "/notifications?limit=100&locale=en"; truthy "d.items.length>=1&&d.items.every(n=>n.body.includes('Tokyo $S'))" "and only B's own in its manager's"
call B GET "/audit/events?entity_type=workflow_instance&limit=200"; truthy "d.items.length>0&&!d.items.some(i=>[$A_SUBS].includes(i.data.submission_id))" "B's log has none of A's runs"
together "call A GET '/workflows/${WF[tokyo]}'; refused 404 workflows.not_found 'A asks for B'\''s workflow'" \
  "call A GET '/workflow-tasks/${BT:-0}'; same \"\$CODE\" 404 'for its task'" \
  "call A GET '/submissions/$B1'; refused 404 submissions.not_found 'and for its response'"

# read as the system: what row-level security would hide is counted here too
CROSSED="$(api_py - "$A_ORG" "$B_ORG" 2>>"$TMP/state.log" <<'PYEOF' | tail -1 | tr -d '\r'
import sys
from sqlalchemy import bindparam, text
from db import system_session

# each: rows of one organisation that point at something of another's
CHECKS = {
    "runs": "workflow_instances x join submissions y on y.id = x.submission_id",
    "runs of workflows": "workflow_instances x join workflows y on y.id = x.workflow_id",
    "tasks": "workflow_tasks x join workflow_instances y on y.id = x.instance_id",
    "people of tasks": "workflow_tasks x join employees y on y.id in (x.assignee_id, x.decided_by)",
    "messages": "notifications x join employees y on y.id = x.recipient_id",
    "messages about": "notifications x join submissions y on y.id::text = x.params->>'submission_id'",
    "deliveries": "notification_deliveries x join employees y on y.id = x.recipient_id",
    "deliveries about": "notification_deliveries x join submissions y on y.id::text = x.params->>'submission_id'",
}
found = []
with system_session() as db:
    for name, joined in CHECKS.items():
        rows, crossed = db.execute(text(
            f"select count(*), count(*) filter (where x.organisation_id <> y.organisation_id) from {joined} "
            "where x.organisation_id in :orgs or y.organisation_id in :orgs"
        ).bindparams(bindparam("orgs", expanding=True)), {"orgs": [int(o) for o in sys.argv[1:]]}).one()
        if crossed or not rows:
            found.append(f"{name}: {crossed} of {rows}")
print("; ".join(found) or "none")
PYEOF
)"
same "$CROSSED" none "in the database, no run, task, message or delivery of one is about the other"

# a row that this script's API made was put off by 30 days: any other isn't its work
OTHERS="$(api_py - "$A_ORG" "$B_ORG" 2>>"$TMP/state.log" <<'PYEOF' | tail -1 | tr -d ''
import sys
from sqlalchemy import bindparam, text
from db import system_session

with system_session() as db:
    print(*db.execute(text(
        "select count(*), count(*) filter (where status in ('sending', 'sent', 'failed')) from notification_deliveries "
        "where organisation_id in :orgs and next_attempt_at < created_at + interval '1 day'"
    ).bindparams(bindparam("orgs", expanding=True)), {"orgs": [int(o) for o in sys.argv[1:]]}).one())
PYEOF
)"
case "$OTHERS" in
  "0 0") pass "every message to send was made by this script's API, and sent by this script" ;;
  *) echo "  note  another API made some of the messages (made, taken to send): $OTHERS" ;;
esac

finish
