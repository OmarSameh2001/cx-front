#!/usr/bin/env bash
# Gate G2 (E3.6, T3.6.8) with plain curl, against the real database and an API
# signed in as cx_app and cx_system: the leave workflow with a business-hours
# deadline and an escalation, and a worker killed in the middle of it that
# loses no timer. Needs the 4b5c6d7e8f9a migration (business_calendars, the
# deadline columns of workflow_tasks, the Teams webhook) and stops without it.
#
# Two organisations. In A, a leave request goes to the sender's manager, who
# has 8 working hours on A's calendar; then to HR too when it is longer than 3
# working days, which a holiday decides. Nobody can wait for that, so the
# script moves the times of its own tasks back in the database and runs the
# job: one reminder, then the head of the unit has the task. A worker (an API of its
# own, made to stand still inside the step) is killed there, and a fresh one
# does it once. Two APIs tick at the same moment. A decision and the deadline
# meet at the same moment, in both orders. A second workflow only tells people, by email
# and Teams (e2e/mock-teams.mjs) too. B has the same workflow on a calendar of
# its own, and sees and loses nothing. Every other case is in
# workflow-deadlines-edge-curl.sh, and what the two share in
# workflow-deadlines-lib.sh.
#
# BEWARE: a tick isn't limited to these two organisations. It handles the
# pending events, due workflows and due deadlines of EVERY organisation in this
# shared database, as the deployed API's own tick does each minute, with this
# version of the code. See workflow-engine-curl.sh, also for why a response is
# sent again when another API took its event. Deliveries are not run here, as that would send everybody's: the
# script posts its own Teams messages itself, and marks its own emails as
# skipped (the addresses are at example.com) unless the deployed API's
# delivery, once a minute, gets to one first.
#
# Needs both roles' URLs: from cx-api/db-roles/.env (scripts.py db:roles) if
# it's there, or else from cx-api/.env. Needs JOBS_CRON_SECRET and SECRETS_KEY
# (cx-api/.env) and Redis. Starts its own cx-api on $PORT (default 8032), one
# more on $PORT2 (8033) and the stand-in Teams on $MOCK_TEAMS_PORT (9415): never
# more than two APIs at once. All are stopped at the end.
# Writes: the two organisations of the isolation fixture (tag wfdeadlines) and
# everything in them, removed at the end (KEEP=1 keeps them). Only the audit
# log keeps its entries, as always.
#   Usage: bash e2e/workflow-deadlines-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/workflow-deadlines-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
PORT="${PORT:-8032}"
PORT2="${PORT2:-8033}"
TPORT="${MOCK_TEAMS_PORT:-9415}"
SELF=workflow-deadlines-curl.sh TAG=wfdeadlines NET=223 SLACK="" PHONES=""
# shellcheck source=workflow-deadlines-lib.sh
. "$(dirname "$0")/workflow-deadlines-lib.sh" || exit 2

COMMENT="Marzipan$S"   # what HR writes when it rejects: for the sender alone

# --- what the workflows are about ----------------------------------------------------------

# the next working day after today is a holiday, so that the deadline has to
# pass over it whenever this runs. So is Tuesday 9 March 2027
NEAR="$("$PY" -I -c "
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
day = datetime.now(ZoneInfo('Africa/Cairo')).date() + timedelta(days=1)
while day.isoweekday() in (5, 6): day += timedelta(days=1)
print(day)" | tr -d '\r')"
[[ "$NEAR" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || stop "no date for the holiday: '$NEAR'"
A_CAL="{\"timezone\":\"Africa/Cairo\",\"weekend_days\":[5,6],\"work_start\":\"08:30\",\"work_end\":\"15:00\",\"holidays\":[{\"date\":\"$NEAR\",\"name\":\"Founders\"},{\"date\":\"2027-03-09\",\"name\":\"Spring\"}]}"
B_CAL='{"timezone":"Asia/Tokyo","weekend_days":[6,7],"work_start":"10:00","work_end":"18:00","holidays":[]}'

# leave_doc FORM APPROVER HR_ROLE: the leave workflow
leave_doc() {
  node -e '
const [form, approver, hr] = process.argv.slice(1);
const days = { working_days_between: [{ var: "q.start_date" }, { var: "q.end_date" }] };
const nodes = [
  { id: "t", type: "trigger", config: { form_id: +form, events: ["submission.submitted"] } },
  { id: "ask", type: "approval", name: "Manager approval", config: { approvers: [JSON.parse(approver)], channels: ["in_app"],
    deadline: { amount: 8, unit: "hours", clock: "business", remind_at_percent: 75, escalation: { kind: "reassign", to: { kind: "unit_head" } } } } },
  { id: "c", type: "condition", name: "How long", config: { branches: [{ id: "long", label: "Over 3 working days", when: { ">": [days, 3] } }] } },
  { id: "hr", type: "approval", name: "HR approval", config: { approvers: [{ kind: "role", role_id: +hr }], channels: ["in_app"],
    deadline: { amount: 2, unit: "days", clock: "business" } } },
  { id: "ok", type: "end", config: { outcome: "approved", channels: ["in_app"] } },
  { id: "no", type: "end", config: { outcome: "rejected", channels: ["in_app"] } },
];
const links = [["t", "next", "ask"], ["ask", "approved", "c"], ["ask", "rejected", "no"], ["c", "long", "hr"], ["c", "default", "ok"],
  ["hr", "approved", "ok"], ["hr", "rejected", "no"]];
console.log(JSON.stringify({ schema: "workflow/1.0", nodes, edges: links.map(([source, port, target], i) => ({ id: "e" + i, source, port, target })) }));
' "$1" "$2" "$3"
}
# watch_doc FORM EMPLOYEE: an approval that stays where it is when it's late,
# while the head of the unit and this employee are told
watch_doc() {
  node -e '
const [form, employee] = process.argv.slice(1);
const nodes = [
  { id: "t", type: "trigger", config: { form_id: +form, events: ["submission.submitted"] } },
  { id: "ask", type: "approval", name: "Overtime approval", config: { approvers: [{ kind: "manager" }], channels: ["in_app", "email", "teams"],
    deadline: { amount: 1, unit: "days", clock: "business", remind_at_percent: null,
      escalation: { kind: "notify", recipients: [{ kind: "unit_head" }, { kind: "employee", employee_id: +employee }] } } } },
  { id: "ok", type: "end", config: { outcome: "approved", channels: [] } }, { id: "no", type: "end", config: { outcome: "rejected", channels: [] } },
];
const links = [["t", "next", "ask"], ["ask", "approved", "ok"], ["ask", "rejected", "no"]];
console.log(JSON.stringify({ schema: "workflow/1.0", nodes, edges: links.map(([source, port, target], i) => ({ id: "e" + i, source, port, target })) }));
' "$1" "$2"
}
cannot_publish() { # cannot_publish NAME DOCUMENT ERROR_CODE WHAT
  call A POST /workflows "{\"name\":\"$1 $S\",\"document\":$2}"; need 201 "A's draft $1"
  call A POST "/workflows/$(get d.id)/publish" "" -H "If-Match: $(get d.draft_etag)"
  refused 422 workflows.not_publishable "$4"; truthy "d.detail.some(i=>i.code==='workflow_checks.$3'&&i.node_id==='ask')" "  because of $3"
}

# --- setup ---------------------------------------------------------------------------------

echo "setup"
# more about the calendar itself: business-calendar-curl.sh
call A PUT /business-calendar "$A_CAL"; expect 200 "A's admin sets A's calendar"; need 200 "A's calendar"
call B PUT /business-calendar "$B_CAL"; expect 200 "B's admin sets B's"; need 200 "B's calendar"
call A POST /roles '{"name":"HR"}'; need 201 "A's role"; HR=$(get d.id)
call B POST /roles '{"name":"HR"}'; need 201 "B's role"; B_HR=$(get d.id)
hire A boss "$A_UNIT" ""; BOSS=$(cat "$TMP/id.boss")
together "hire A head $A_UNIT ''" "hire A hr1 $A_UNIT ',\"role_id\":$HR'" "hire A sender $A_UNIT ',\"manager_id\":$BOSS'" \
  "hire A mate $A_UNIT ',\"manager_id\":$BOSS'"
hire B bsender "$B_UNIT" ""
for name in head hr1 sender mate bsender; do [[ "$(cat "$TMP/id.$name")" =~ ^[0-9]+$ ]] || stop "$name has no id"; done
HEAD=$(cat "$TMP/id.head"); HR1=$(cat "$TMP/id.hr1"); SENDER=$(cat "$TMP/id.sender"); MATE=$(cat "$TMP/id.mate")
call A PATCH "/units/$A_UNIT" "{\"head_employee_id\":$HEAD}"; need 200 "the head of A's unit"
call head PUT /auth/me/preferences '{"locale":"ar"}'; need 200 "the head reads Arabic"
FLOW="flowa$S"
call A PUT /teams "{\"webhook_url\":\"$MOCK/powerautomate/automations/direct/workflows/$FLOW/triggers/manual/paths/invoke?api-version=1&sv=1.0&sig=aaaaaaaaaaaa\"}"
need 200 "A's Teams webhook"
make_form A leave "Leave"; make_form A watch "Overtime"; make_form B b "B leave"; make_form A anon "Anonymous" ',"settings":{"anonymous":true}'
publish A Leave "$(leave_doc "${F[leave.form]}" '{"kind":"manager"}' "$HR")"
publish A Watch "$(watch_doc "${F[watch.form]}" "$HR1")"
publish B "B leave" "$(leave_doc "${F[b.form]}" "{\"kind\":\"employee\",\"employee_id\":$B_ADMIN}" "$B_HR")"
cannot_publish Anonymous "$(leave_doc "${F[anon.form]}" "{\"kind\":\"employee\",\"employee_id\":$BOSS}" "$HR")" reassign_anonymous "a late approval of an anonymous form that goes to the head, who may have sent it"
cannot_publish Unheard "$(watch_doc "${F[watch.form]}" "$HR1" | js "JSON.stringify({...d,nodes:d.nodes.map(n=>n.id==='ask'?{...n,config:{...n.config,channels:[]}}:n)})")" channels_missing "an escalation that tells people on no channel"

# --- the deadline is set -------------------------------------------------------------------

echo "leave requests, and their deadlines"
# Sunday to Wednesday in both: 3 working days with the holiday in it, 4 without
SHORT="2027-03-07 2027-03-10"; LONG="2027-03-14 2027-03-17"
launch "r1 sender leave $SHORT" "r2 sender leave $LONG" "d1 sender leave $SHORT" "d2 sender leave $SHORT" \
  "n1 mate watch $SHORT" "k1 mate leave $SHORT" "k2 mate leave $SHORT" "k3 mate leave $SHORT" "b1 bsender b $SHORT"
R1=${SUB[r1]}; R2=${SUB[r2]}; N1=${SUB[n1]}; B1=${SUB[b1]}
state "${SUB[@]}"
holds "$R1" "r.ask.assignee===$BOSS&&r.n.instance_started===1&&r.told.approval_due.length===1&&r.told.approval_due[0].to===$BOSS&&r.told.approval_due[0].link==='/tasks/'+r.ask.id" "the manager is asked, and told so once with a link to the task"
due_right "$A_CAL" "$R1" ask 480 360 "due in 8 working hours of A's calendar, a reminder after 6; the message says when"
due_right "$A_CAL" "$N1" ask 390 390 "a day is one working day of A's: 6 and a half hours"
due_right "$B_CAL" "$B1" ask 480 360 "B's counts on B's own calendar"
T1=$(get "d[$R1].ask.id"); T2=$(get "d[$R2].ask.id"); TN=$(get "d[$N1].ask.id"); TB=$(get "d[$B1].ask.id")
RUN1=$(get "d[$R1].run"); DUE1=$(get "Date.parse(d[$R1].ask.due)")
B_BEFORE="$(get "JSON.stringify(d[$B1])")"
call boss GET "/workflow-tasks?limit=200"
truthy "d.items.some(t=>t.id===$T1&&Date.parse(t.due_at)===$DUE1&&t.overdue_at===null)" "the manager's inbox shows the deadline"

# --- the reminder --------------------------------------------------------------------------

echo "the reminder, and the longer leave goes to HR too"
post_own
decide boss "$T2" approved r2-boss; expect 200 "the manager approves the longer one"
pass_time reminder "$R1"
tick 1 workflows.run workflows.deadlines
state "$R1" "$R2"
holds "$R1" "r.told.reminder.length===1&&r.told.reminder[0].to===$BOSS&&r.told.reminder[0].link==='/tasks/$T1'&&r.n.deadline_reminded===1&&(e=>e.recipients===1&&e.in_app===1&&e.deliveries===0)(r.entry.deadline_reminded)&&r.entry.deadline_reminded.actor===null" "the manager is reminded, with the link, and it is in the log"
holds "$R1" "r.ask.reminded&&r.ask.timer===r.ask.due&&!r.ask.overdue&&r.ask.assignee===$BOSS&&r.n.breached===0" "  the task is still the manager's, and the deadline is next"
holds "$R2" "r.ports.c==='long'&&r.status==='waiting'&&r.node==='hr'&&r.hr.role===$HR&&r.told.approval_due.some(m=>m.to===$HR1&&m.link==='/tasks/'+r.hr.id)" "4 working days: HR is asked too"
due_right "$A_CAL" "$R2" hr 780 585 "  with 2 working days for it, and a reminder at three quarters"
decide hr1 "$(get "d[$R2].hr.id")" rejected r2-hr "$COMMENT"; expect 200 "HR rejects it, and says why"
tick 1 workflows.run workflows.deadlines
tick 1 workflows.run workflows.deadlines
state "$R1" "$R2"
holds "$R1" "r.told.reminder.length===1&&r.n.deadline_reminded===1&&r.n.breached===0" "after two more ticks, still one reminder"
holds "$R2" "r.status==='completed'&&r.outcome==='rejected'&&r.told.rejected.length===0&&r.told.rejected_because.length===1&&(m=>m.to===$SENDER&&m.link==='/submissions/mine'&&m.params.reason==='$COMMENT')(r.told.rejected_because[0])" "the longer one ended rejected, and the sender is told once, with what HR wrote"
holds "$R2" "!JSON.stringify([r.log,r.breaches,r.sent,{...r.told,rejected_because:[]}]).includes('$COMMENT')" "  which is in no other message and not in the log"
call sender GET "/notifications?limit=100&locale=en"
truthy "d.items.filter(n=>n.template==='workflow.rejected_because'&&n.title==='Not approved: Leave $S'&&n.body.includes('$COMMENT')).length===1" "  they read it in the bell"
call boss GET "/notifications?limit=100&locale=en"; truthy "!JSON.stringify(d).includes('$COMMENT')" "  and the manager doesn't"
call boss GET "/notifications?limit=100&locale=en"
truthy "d.items.filter(n=>n.template==='workflow.reminder'&&n.title==='Reminder: Manager approval').length===1" "the manager's bell has the reminder"

# --- the deadline --------------------------------------------------------------------------

echo "the deadline passes"
pass_time deadline "$R1" "$N1"
tick 1 workflows.deadlines
state "$R1" "$N1" "$B1"
post_own
holds "$R1" "$ONCE" "sla.breached, the escalation, its log entries and its message: once each"
holds "$R1" "r.ask.id===$T1&&r.ask.assignee===$HEAD&&r.ask.status==='open'&&r.ask.overdue&&!r.ask.timer" "the same task is the unit head's now, marked overdue, with no timer left"
holds "$R1" "(p=>p.node_id==='ask'&&p.task_ids.join()==='$T1'&&p.submission_id===$R1&&p.workflow_id===r.workflow)(r.breaches[0])" "  the event names the run's step and task"
holds "$R1" "(e=>e.escalation==='reassign'&&e.recipients===1&&e.in_app===1&&e.deliveries===0&&e.node==='ask'&&e.actor===null)(r.entry.deadline_passed)&&(e=>e.from_employee===$BOSS&&e.to_employee===$HEAD&&e.actor===null)(r.entry.task_reassigned)" "  the log says from whom to whom, by nobody in person"
holds "$R1" "r.told.escalated_to_you[0].to===$HEAD&&r.told.escalated_to_you[0].link==='/tasks/$T1'" "  the head is told, with the link"
holds "$R1" "!JSON.stringify([r.log,r.told,r.sent,r.breaches]).includes('$SECRET')" "  and no answer is in a message, the log or the event"
together "call head GET '/notifications?limit=100&locale=ar'; truthy \"(n=>n&&/[\\u0600-\\u06FF]/.test(n.title)&&/[\\u0600-\\u06FF]/.test(n.body)&&n.link==='/tasks/$T1')(d.items.find(n=>n.template==='workflow.escalated_to_you'))\" 'the head reads it in Arabic'" \
  "call boss GET /workflow-tasks/$T1; refused 404 workflow_tasks.not_found 'the manager no longer sees the task'" \
  "decide boss $T1 approved r1-boss; refused 404 workflow_tasks.not_found 'nor can decide it'" \
  "call head GET '/workflow-tasks?limit=200'; truthy 'd.items.some(t=>t.id===$T1&&t.overdue_at&&t.submission_id===$R1)' 'the head has it in the inbox'"
call head GET "/workflow-tasks/$T1"
truthy "d.can_decide&&d.request.answers.some(a=>a.answer==='$SECRET')&&d.why.reassigned.length===1&&d.why.reassigned[0].by===null&&d.why.reassigned[0].from_employee.id===$BOSS" "  opens it with the answers, and reads whose it was"
decide head "$T1" approved r1-head; expect 200 "the head approves"

echo "an escalation that only tells people, by email and Teams too"
state "$N1"
holds "$N1" "r.n.breached===1&&r.n.deadline_passed===1&&r.n.task_reassigned===0&&r.ask.assignee===$BOSS&&r.ask.status==='open'&&r.ask.overdue&&!r.ask.timer" "the task stays with the manager, and is overdue once"
holds "$N1" "r.n.deadline_reminded===0&&r.told.reminder.length===0" "  with no reminder, as none was asked for"
holds "$N1" "r.told.escalated.map(m=>m.to).sort((a,b)=>a-b).join()===[$HEAD,$HR1].sort((a,b)=>a-b).join()&&r.told.escalated.every(m=>m.link===null)" "the head and the named employee are told once each, without a link, as the task isn't theirs"
holds "$N1" "(e=>e.escalation==='notify'&&e.recipients===2&&e.in_app===2&&e.deliveries===3)(r.entry.deadline_passed)" "  the log says so: 2 people, 2 messages in the app, 3 to send"
holds "$N1" "(l=>l.length===2&&l.find(m=>m.to===$HEAD).locale==='ar'&&l.find(m=>m.to===$HR1).locale==='en'&&l.every(m=>m.address.endsWith('@example.com')&&m.link===null))(r.sent.escalated.filter(m=>m.channel==='email'))" "  an email each, the head's in Arabic"
holds "$N1" "(l=>l.length===1&&l[0].to===null&&l[0].address==='organisation-teams'&&l[0].link==='/tasks'&&l[0].organisation===$A_ORG)(r.sent.escalated.filter(m=>m.channel==='teams'))" "  and one post for A's Teams, which doesn't hold the webhook"
BODY="$(curl -s "$MOCK/__state")"
truthy "d.every(p=>p.id==='$FLOW')&&d.filter(p=>JSON.stringify(p.payload).includes('Escalation: Overtime approval is overdue')).length===1" "A's Teams channel got the escalation once"
truthy "(c=>c.actions[0].url.endsWith('/tasks')&&!JSON.stringify(c).includes('$SECRET'))(d.find(p=>JSON.stringify(p.payload).includes('Escalation:')).payload.attachments[0].content)" "  with a link to the inbox and no answer"
decide boss "$TN" approved n1-boss; expect 200 "the manager can still decide"

# --- a worker is killed ----------------------------------------------------------------------

echo "a worker is killed inside the step"
wait_for "$API2/docs" 90 "$TMP/holding.log"
for try in $(seq 1 "$TRIES"); do
  [ "$try" = 1 ] || launch "k1 mate leave $SHORT" "k2 mate leave $SHORT"
  # the first is taken first, and the second is never reached
  catch_worker "${SUB[k1]}" deadline "${SUB[k1]}:9" "${SUB[k2]}:1" && break
done
K1=${SUB[k1]}; K2=${SUB[k2]}; K3=${SUB[k3]}
kill_caught   # and its API: there are never more than two
state "$K1" "$K2"
holds "$K1" "r.n.breached===0&&r.n.deadline_passed===0&&r.n.task_reassigned===0&&r.told.escalated_to_you.length===0&&r.ask.assignee===$BOSS&&!r.ask.overdue&&r.ask.timer" "nothing it did was saved, and the timer is still there"
(cd "$API_DIR" && REDIS_KEY_PREFIX="$P2" exec "$PY" scripts.py dev --port "$PORT2" --no-reload > "$TMP/api2.log" 2>&1) & API2_PID=$!

# --- the other organisation, while the fresh one starts --------------------------------------

echo "B's side"
b_tries() { # b_tries "METHOD SUBPATH JSON": on an open task of A's
  local method sub json; read -r method sub json <<< "$1"; [ "$sub" != - ] || sub=""
  call B "$method" "/workflow-tasks/$TK$sub" "$json"; refused 404 workflow_tasks.not_found "B: $method $sub on A's task"
}
TK=$(get "d[$K1].ask.id")
together "b_tries 'GET -'" "b_tries 'GET /history'" "b_tries 'POST /claim'" \
  "b_tries 'POST /decide {\"outcome\":\"approved\",\"decision_key\":\"theirs-$S\"}'"
together "b_tries 'POST /reassign {\"employee_id\":$B_ADMIN}'" \
  "call B GET '/workflow-tasks?scope=all&limit=200'; truthy 'd.total===1&&d.items[0].id===$TB' 'B lists its own task and no other'" \
  "call B GET '/notifications?limit=100'; truthy 'd.items.length===1&&d.items[0].template===\"workflow.approval_due\"&&d.items[0].link===\"/tasks/$TB\"' 'B'\''s bell has its own message and no other'" \
  "call B GET /audit/records/workflow_instance/$RUN1; refused 404 workflows.instance_not_found 'B asks for the history of A'\''s run'"
call B GET "/audit/events?entity_type=workflow_instance&limit=200"
truthy "d.items.length>0&&d.items.every(i=>i.data.submission_id===$B1)" "B's log has its own run and no other"
call B GET /teams; truthy "d.configured===false" "B has no Teams webhook"

echo "a fresh worker goes on"
wait_for "$API2/docs" 90 "$TMP/api2.log"
for i in $(seq 1 10); do   # until the server has let go of the killed one's locks
  tick 2 workflows.deadlines
  state "$K1" "$K2"
  [ "$(get "[$K1,$K2].every(s=>d[s].n.deadline_passed>0)")" = true ] && break
  sleep 2
done
holds "$K1" "$ONCE&&r.ask.assignee===$HEAD&&r.ask.overdue&&!r.ask.timer" "the timer of the killed one's step fired, once"
holds "$K2" "$ONCE&&r.ask.assignee===$HEAD&&r.ask.overdue&&!r.ask.timer" "so did the one it never came to"

# --- at the same moment ----------------------------------------------------------------------

echo "two workers at the same moment"
together "ready 1 workflows.deadlines" "ready 2 workflows.deadlines"
pass_time deadline "$K3"
grab "$K3"
together "knock 1 workflows.deadlines" "knock 2 workflows.deadlines"
wait "$ROW"
grep -q '^TWO' "$TMP/row.log" || echo "  note  they didn't wait for the same response at once, so this time they came one after the other"
for i in 1 2 3; do   # both may have given up waiting: it is due again then
  state "$K3"; [ "$(get "d[$K3].n.deadline_passed>0")" = true ] && break
  sleep 3; tick 1 workflows.deadlines
done
holds "$K3" "$ONCE&&r.ask.assignee===$HEAD&&r.ask.overdue&&!r.ask.timer" "it fired once"
tick 2 workflows.deadlines   # for the ones after it too: nothing is left to do

echo "a decision and the deadline at the same moment"
race() { # race NAME decision|deadline: this one is in the queue first
  local name="$1" sub="${SUB[$1]}" task
  local decision='decide boss "$task" approved "race-$name"; echo "$CODE" > "$TMP/race.$name"' job='knock 1 workflows.deadlines'
  state "$sub"; task=$(get "d[$sub].ask.id")
  ready 1 workflows.deadlines
  pass_time deadline "$sub"
  if [ "$2" = decision ]; then meet "$sub" "$decision" "$job"; else meet "$sub" "$job" "$decision"; fi
  state "$sub"
  # either all of the decision and nothing of the deadline, or the other way round
  local code; code="$(cat "$TMP/race.$name")"
  local decided="($code===200&&r.ask.outcome==='approved'&&r.ask.by===$BOSS&&r.n.task_decided===1&&!r.ask.overdue&&r.n.breached===0&&r.n.deadline_passed===0&&r.n.task_reassigned===0&&r.told.escalated_to_you.length===0)"
  local late="($code===404&&r.ask.status==='open'&&r.ask.assignee===$HEAD&&r.ask.overdue&&!r.ask.timer&&r.n.task_decided===0&&$ONCE)"
  WON="$(get "(r=>$decided?'decision':$late?'deadline':'neither')(d[$sub])")"
  holds "$sub" "!!$decided!==!!$late" "with the $2 first in the queue: only the $WON counts, and all of it (the decision was answered $code)"
}
race d1 decision; [ "$WON" = deadline ] && HEAD_DECIDES="d1" || HEAD_DECIDES=""
race d2 deadline; [ "$WON" = deadline ] && HEAD_DECIDES="$HEAD_DECIDES d2"
for name in $HEAD_DECIDES; do
  state "${SUB[$name]}"; decide head "$(get "d[${SUB[$name]}].ask.id")" approved "after-$name"; expect 200 "the head decides the one that was late"
done

# --- how it all ended ------------------------------------------------------------------------

echo "how it all ended"
for i in 1 2 3 4; do
  tick 1 events.relay workflows.run workflows.deadlines
  state "${SUB[@]}"
  [ "$(get "[$R1,$N1,${SUB[d1]},${SUB[d2]}].every(s=>d[s].status!=='running')")" = true ] && break
  sleep 2
done
holds "$R1" "r.status==='completed'&&r.outcome==='approved'&&r.ports.c==='default'&&!r.hr" "the escalated leave ended approved: with the holiday it is 3 working days, so without HR"
holds "$R1" "r.told.approved.length===1&&r.told.approved[0].to===$SENDER&&r.told.approved[0].link==='/submissions/mine'" "  and its sender is told once"
for name in d1 d2 n1; do holds "${SUB[$name]}" "r.status==='completed'&&r.outcome==='approved'&&r.n.instance_finished===1" "$name ended approved, once"; done
for name in r1 k1 k2 k3; do holds "${SUB[$name]}" "$ONCE&&r.n.instance_started===1&&r.n.instance_failed===0" "$name: after every tick, still escalated once"; done
holds "$N1" "r.n.breached===1&&r.n.deadline_passed===1&&r.told.escalated.length===2&&r.sent.escalated.length===3" "n1: and told of once"
same "$(get "[...new Set(Object.values(d).filter(r=>r.organisation===$A_ORG).flatMap(r=>[...Object.values(r.told).flat(),...Object.values(r.sent).flat()]).filter(m=>m.organisation!==$A_ORG||(m.to!==null&&![$BOSS,$HEAD,$HR1,$SENDER,$MATE].includes(m.to))).map(m=>m.to))].join()")" "" "every message about A's runs went to people of A"
same "$(get "JSON.stringify(d[$B1])")" "$B_BEFORE" "and all these ticks changed nothing of B's run, its task, its timer or its messages"

call sender GET "/notifications?limit=100&locale=en"
truthy "d.items.filter(n=>n.template==='workflow.approved'&&n.title==='Approved: Leave $S'&&n.link==='/submissions/mine').length>=1&&!JSON.stringify(d).includes('$SECRET')" "the escalated leave's sender reads the outcome in the bell"

finish
