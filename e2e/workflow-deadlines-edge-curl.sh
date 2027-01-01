#!/usr/bin/env bash
# The other cases of E3.6's deadlines, with plain curl against the real database:
# what workflow-deadlines-curl.sh (gate G2) leaves out. Same needs, same way of
# working (workflow-deadlines-lib.sh): the 4b5c6d7e8f9a migration, both roles'
# URLs, JOBS_CRON_SECRET, SECRETS_KEY and Redis.
#
# One leave request starts about thirty workflows at once, one for each case, and
# the script then moves all their times together:
#   times        the business and the calendar clock in minutes, hours and days, no
#                reminder, no deadline; a task opened on a weekend, on a holiday and
#                outside working hours; the calendar changed while tasks are open
#   who is asked any one of several, a role taken or not, in turn, all, a majority,
#                a task that isn't an approval
#   the head     none, deactivated, the requester, already asked, has voted, has a
#                turn coming; then the head of the unit above, one or two up, and
#                whoever has it when there is none; nobody to tell; an anonymous form
#   nothing more once it is decided, stopped, failed, returned, deleted, anonymised
#   an admin     gives the task to someone, before the deadline and after it
#   messages     no channels, no phone number, no webhook, nobody left, told once,
#                in the reader's language, and never an answer, a comment or a name
#   the job      down past the reminder and the deadline, killed at the reminder,
#                a run that somebody holds, one that keeps failing; a claim and an
#                admin's change at the same moment as the deadline
#   refused      deadlines and escalations that can't be saved or published
#
# BEWARE: as in workflow-deadlines-curl.sh, a tick handles what is due in EVERY
# organisation of this shared database. Deliveries are not run here. The script
# marks its own as skipped, but the deployed API's delivery, once a minute, may
# get to one first: the addresses are at example.com and the one phone number,
# +1 202 555 0143, is one of those kept for fiction. Own ports: 8036, 8037
# and 9416, so it can run beside gate G2, but two APIs each is a lot for the
# pooler: better one after the other.
# Writes: the two organisations of the isolation fixture (tag wfdledges) and
# everything in them, removed at the end (KEEP=1 keeps them). Only the audit log
# keeps its entries. In its own rows it also does what no request does: it breaks
# the document of one published version and repairs it, stops a run, and deletes and
# anonymises a response as the retention job would.
#   Usage: bash e2e/workflow-deadlines-edge-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/workflow-deadlines-edge-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
PORT="${PORT:-8036}"
PORT2="${PORT2:-8037}"
TPORT="${MOCK_TEAMS_PORT:-9416}"
export ACCESS_TOKEN_EXPIRE_MINUTES=120  # a run can take longer than the 15 minutes of a sign-in
SELF=workflow-deadlines-edge-curl.sh TAG=wfdledges NET=225 SLACK=webhook PHONES=log
# shellcheck source=workflow-deadlines-lib.sh
. "$(dirname "$0")/workflow-deadlines-lib.sh" || exit 2

COMMENT="Marzipan$S"   # what someone writes when they decide: as secret as an answer
DAY="2027-03-14 2027-03-17"

# --- checks of many runs at once -----------------------------------------------------------

# verify <<'JS': checks of what `state` read, all in one go. In them: is(WHAT, RUN,
# test), run("Name") for a workflow of the big request, on("name") for the only one of
# another response, was("name") to read what `keep name` kept, and everybody's id.
cat > "$TMP/verify.js" <<'JSEOF'
const fs = require("fs");
const [dir, tally, idsText] = process.argv.slice(2);
const ids = JSON.parse(idsText);
const read = (name) => JSON.parse(fs.readFileSync(`${dir}/${name}.json`, "utf8"));
const from = (d) => ({ run: (name) => d[`${ids.sub.main}/${name}`], on: (name) => d[ids.sub[name]], every: Object.values(d) });
const say = (ok, what, found) => {
  fs.appendFileSync(tally, ok ? "ok\n" : "FAIL\n");
  console.log(ok ? `  ok    ${what}` : `  FAIL  ${what} :: ${(JSON.stringify(found) ?? "no such run").slice(0, 1500)}`);
};
// a run without what every run of these has
const short = (r) => r && r.tasks ? { ...r, told: some(r.told), sent: some(r.sent), log: undefined, ask: undefined, hr: undefined } : r;
const some = (byTemplate) => Object.fromEntries(Object.entries(byTemplate).filter(([, rows]) => rows.length));
const is = (what, run, test = (ok) => ok) => {
  let ok = false, error;
  try { ok = run !== undefined && !!test(run); } catch (thrown) { error = thrown.message; }
  say(ok, what, error ? { error, run: short(run) } : short(run));
};
const to = (rows) => rows.map((m) => m.to).sort((a, b) => a - b).join();
const who = (...people) => people.sort((a, b) => a - b).join();
const open = (r) => r.tasks.filter((t) => t.status === "open");
const at = (time) => Date.parse(time);

// the deadline passed, once
const once = (r) => r.n.breached === 1 && r.n.deadline_passed === 1;
// and the head has the task
const taken = (r, head) => once(r) && r.n.task_reassigned === 1 && open(r).length === 1
  && (([t]) => t.assignee === head && t.role === null && t.overdue && !t.timer)(open(r))
  && to(r.told.escalated_to_you) === who(head) && r.told.escalated_to_you[0].link === `/tasks/${open(r)[0].id}`
  && r.told.overdue.length === 0 && r.entry.deadline_passed.escalation === "reassign" && !r.entry.deadline_passed.reason;
// or stays with whoever has it, who is told instead; the log has why
const stays = (r, has, reason, kind = "reassign") => once(r) && r.n.task_reassigned === 0 && open(r).length === 1
  && (([t]) => t.assignee === has && t.overdue && !t.timer)(open(r))
  && to(r.told.overdue) === who(has) && r.told.overdue[0].link === `/tasks/${open(r)[0].id}`
  && r.told.escalated_to_you.length === 0 && r.told.escalated.length === 0
  && ((e) => e.reason === reason && e.escalation === kind && e.recipients === 1)(r.entry.deadline_passed);
// nothing of a deadline happened
const quiet = (r) => r.n.breached === 0 && r.n.deadline_passed === 0 && r.n.deadline_reminded === 0
  && r.told.overdue.length + r.told.escalated_to_you.length + r.told.escalated.length + r.told.reminder.length === 0
  && r.tasks.every((t) => !t.overdue);
// what tells two runs apart that should look the same, taken out: ids and times
const alike = (value) => JSON.stringify(value, (key, v) =>
  /(^|_)ids?$|^run$/.test(key) ? 0
    : typeof v === "string" ? v.replace(/\d{4}-\d\d-\d\d[T ][\d:.+Z-]+/g, "time").replace(/\/tasks\/\d+/g, "/tasks/n") : v);

const names = ["is", "read", "was", "to", "who", "open", "at", "once", "taken", "stays", "quiet", "alike", "ids", "run", "on", "every"];
const now = from(read("state"));
const values = [is, read, (name) => from(read(name)), to, who, open, at, once, taken, stays, quiet, alike, ids, now.run, now.on, now.every];
const { sub, ...people } = ids;
try {
  new Function(...names, "sub", ...Object.keys(people), fs.readFileSync(0, "utf8"))(...values, sub, ...Object.values(people));
} catch (thrown) { say(false, "the checks ran", { error: thrown.stack }); }
JSEOF
subs() { local name; for name in "${!SUB[@]}"; do printf '"%s":%s,' "$name" "${SUB[$name]}"; done | sed 's/,$//'; }
keep() { printf '%s' "$BODY" > "$TMP/$1.json"; }   # keep NAME: the answer, for later
verify() { keep state; node "$TMP/verify.js" "$TMP" "$TMP/tally.verify" "{$PEOPLE,\"sub\":{$(subs)}}"; }

# --- the workflows, one for each case ------------------------------------------------------

# flows.js PEOPLE FOLDER: writes each one's document to FOLDER/doc.Name, and says which there are
cat > "$TMP/flows.js" <<'JSEOF'
const fs = require("fs");
const ids = JSON.parse(process.argv[2]);
const E = (id) => ({ kind: "employee", employee_id: id });
const HR = { kind: "role", role_id: ids.hr }, HEAD = { kind: "unit_head" };
const headOf = (unit) => ({ kind: "unit_head", unit_id: unit });
const take = (to = HEAD) => ({ kind: "reassign", to });
const tell = (...recipients) => ({ kind: "notify", recipients });
const within = (amount, unit, clock, remind, escalation = null) => ({ amount, unit, clock, remind_at_percent: remind, escalation });
const late = (escalation) => within(8, "hours", "business", 50, escalation);

const node = (id, type, config, name = "") => ({ id, type, name, config });
const document = (form, nodes, links) => ({
  schema: "workflow/1.0",
  nodes: [node("t", "trigger", { form_id: form, events: ["submission.submitted"] }), ...nodes,
    ...[["ok", "approved"], ["no", "rejected"]].filter(([id]) => links.some((link) => link[2] === id))
      .map(([id, outcome]) => node(id, "end", { outcome, channels: [] }))],
  edges: links.map(([source, port, target], i) => ({ id: `e${i}`, source, port, target })),
});
// one step that asks these people
const asks = (approvers, deadline, more = {}, form = ids.leave) => (name) => document(
  form, [node("ask", "approval", { approvers, deadline, channels: ["in_app"], ...more }, `${name} step`)],
  [["t", "next", "ask"], ["ask", "approved", "ok"], ...(more.on_reject === "return" ? [] : [["ask", "rejected", "no"]])],
);
const boss = E(ids.boss), second = E(ids.second), third = E(ids.third), gone = E(ids.gone);
const EVERYWHERE = { channels: ["in_app", "slack", "teams"] }, IN_TURN = { mode: "sequential" };

const main = {
  Minutes: asks([boss], within(45, "minutes", "business", 50)),
  CalendarDays: asks([boss], within(3, "days", "calendar", 50)),
  CalendarHours: asks([boss], within(5, "hours", "calendar", null)),
  CalendarMinutes: asks([boss], within(90, "minutes", "calendar", 40)),
  Open: asks([boss], null),
  Any: asks([boss, second, third], late(take()), EVERYWHERE),
  RoleFree: asks([HR], late(take())),
  RoleTaken: asks([HR], late(take())),
  Turns: asks([boss, second], late(take()), IN_TURN),
  HeadVoted: asks([boss, second], late(take()), IN_TURN),
  HeadNext: asks([boss, E(ids.head)], late(take()), IN_TURN),
  All: asks([boss, second, third], late(tell(HEAD)), { mode: "all" }),
  Majority: asks([boss, second, third], late(tell(HEAD)), { mode: "majority" }),
  // a task isn't an approval, and still nobody is given one about their own request
  Task: (name) => document(ids.leave,
    [node("ask", "task", { assignees: [boss], deadline: late(take(headOf(ids.of_sender))), channels: ["in_app"] }, `${name} step`)],
    [["t", "next", "ask"], ["ask", "next", "ok"]]),
  NoHead: asks([boss], late(take(headOf(ids.of_nobody)))),
  HeadGone: asks([boss], late(take(headOf(ids.of_off)))),
  HeadAsks: asks([boss], late(take(headOf(ids.of_sender)))),
  HeadHasIt: asks([boss], late(take(headOf(ids.of_boss)))),
  // these units have others above them
  UpTwo: asks([boss], late(take(headOf(ids.of_low)))),
  UpSender: asks([boss], late(take(headOf(ids.of_low_sender)))),
  UpAsked: asks([boss], late(take(headOf(ids.of_low_boss)))),
  UpTask: (name) => document(ids.leave,
    [node("ask", "task", { assignees: [boss], deadline: late(take(headOf(ids.of_low_sender))), channels: ["in_app"] }, `${name} step`)],
    [["t", "next", "ask"], ["ask", "next", "ok"]]),
  UpNowhere: asks([boss], late(take(headOf(ids.of_stuck)))),
  NobodyToTell: asks([boss], late(tell(headOf(ids.of_nobody), headOf(ids.of_off)))),
  Decided: asks([boss, second], late(take())),
  Stopped: asks([boss], late(take())),
  Failed: asks([boss, gone], late(take()), IN_TURN),
  Returned: asks([boss], late(take()), { on_reject: "return" }),
  Given: asks([boss], late(take()), { channels: ["in_app", "teams"] }),
  Broken: asks([boss], late(take())),
  Silent: asks([boss], late(take()), { channels: [] }),
  Phones: asks([boss, second], late(null), { channels: ["sms", "whatsapp"] }),
  Deserted: asks([gone], late(null), { channels: ["in_app", "teams"] }),
  Twice: asks([HR, E(ids.hr1)], late(null)),
};
const others = {
  Pool: asks([HR], late(take()), {}, ids.pool),
  // published before its form is made anonymous. The unit is named, as the sender's isn't known
  Hidden: asks([boss], late(take(headOf(ids.unit))), {}, ids.hidden),
  Theirs: asks([E(ids.b_admin)], within(2, "hours", "business", 50), EVERYWHERE, ids.b),
};
// one draft, each step with something wrong in it
const wrong = {
  all: [take(), { mode: "all" }], majority: [take(), { mode: "majority" }], nobody: [tell()], silent: [tell(HEAD), { channels: [] }],
  unit: [take(headOf(ids.b_unit))], unit2: [tell(headOf(ids.b_unit))], role: [tell({ kind: "role", role_id: ids.b_hr })],
  person: [tell(E(ids.b_admin))], norole: [tell({ kind: "role" })], noone: [tell({ kind: "employee" })],
};
const steps = Object.keys(wrong);
others.Wrong = () => document(ids.leave,
  steps.map((id) => node(id, "approval", { approvers: [boss], channels: ["in_app"], deadline: late(wrong[id][0]), ...wrong[id][1] })),
  [["t", "next", steps[0]], ...steps.flatMap((id, i) => [[id, "approved", steps[i + 1] ?? "ok"], [id, "rejected", "no"]])]);

for (const [name, make] of Object.entries({ ...main, ...others })) fs.writeFileSync(`${process.argv[3]}/doc.${name}`, JSON.stringify(make(name)));
console.log(Object.keys(main).join(" "));
JSEOF

# --- setup ---------------------------------------------------------------------------------

echo "setup"
# Today and tomorrow are A's weekend and B's holidays, so whatever opens now opens
# on a day off. Then A gets hours that are over, or haven't begun
api_py - > "$TMP/calendars" <<'PYEOF'
import json
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo


def calendar(zone, start, end, weekend, holidays=()):
    print(json.dumps({
        "timezone": zone, "weekend_days": sorted({d.isoweekday() for d in weekend}), "work_start": start, "work_end": end,
        "holidays": [{"date": d.isoformat(), "name": "Off"} for d in holidays],
    }))


here, there = datetime.now(ZoneInfo("Africa/Cairo")), datetime.now(ZoneInfo("Asia/Tokyo")).date()
day, one = here.date(), timedelta(days=1)
start = here.hour + 3 if here.hour < 12 else here.hour - 10
calendar("Africa/Cairo", "08:30", "15:00", [day, day + one])
calendar("Asia/Tokyo", "10:00", "18:00", [there + 3 * one], [there, there + one])
calendar("Africa/Cairo", f"{start:02}:30", f"{start + 6:02}:30", [day + 3 * one])
PYEOF
WEEKEND="$(sed -n 1p "$TMP/calendars" | tr -d '\r')"; B_CAL="$(sed -n 2p "$TMP/calendars" | tr -d '\r')"; CLOSED="$(sed -n 3p "$TMP/calendars" | tr -d '\r')"
[ -n "$CLOSED" ] || stop "no calendars"
call A PUT /business-calendar "$WEEKEND"; need 200 "A's calendar"
call B PUT /business-calendar "$B_CAL"; need 200 "B's calendar"
call A POST /roles '{"name":"HR"}'; need 201 "A's role"; HR=$(get d.id)
call B POST /roles '{"name":"HR"}'; need 201 "B's role"; B_HR=$(get d.id)
hire A boss "$A_UNIT" ""; BOSS=$(cat "$TMP/id.boss")
together "hire A head $A_UNIT ''" "hire A second $A_UNIT ',\"phone\":\"+12025550143\"'" "hire A third $A_UNIT ''" "hire A off $A_UNIT ''"
together "hire A hr1 $A_UNIT ',\"role_id\":$HR'" "hire A hr2 $A_UNIT ',\"role_id\":$HR'" "hire A gone $A_UNIT ''" "hire B bsender $B_UNIT ''"
together "hire A sender $A_UNIT ',\"manager_id\":$BOSS'" "hire A mate $A_UNIT ',\"manager_id\":$BOSS'"
PEOPLE="\"boss\":$BOSS"
for name in head second third off hr1 hr2 gone sender mate bsender; do
  id="$(cat "$TMP/id.$name")"; [[ "$id" =~ ^[0-9]+$ ]] || stop "$name has no id"
  PEOPLE="$PEOPLE,\"$name\":$id"
done
HEAD=$(cat "$TMP/id.head"); SECOND=$(cat "$TMP/id.second"); THIRD=$(cat "$TMP/id.third")
call A PATCH "/units/$A_UNIT" "{\"head_employee_id\":$HEAD}"; need 200 "the head of A's unit"
unit() { # unit NAME [HEAD] [PARENT]: one more unit of A's, under no other unless PARENT is named
  local more=""
  [ -z "${2:-}" ] || more+=",\"head_employee_id\":$2"
  [ -z "${3:-}" ] || more+=",\"parent_unit_id\":$(cat "$TMP/id.$3")"
  call A POST /units "{\"name\":\"$1 $S\",\"organisation_id\":$A_ORG$more}"; need 201 "the unit $1"; get d.id > "$TMP/id.$1"
}
# with nothing above them, so that nobody else can take what their heads can't
together "unit of_nobody" "unit of_off $(cat "$TMP/id.off")" "unit of_sender $(cat "$TMP/id.sender")" "unit of_boss $BOSS"
# and with somebody above: top's head is the third, mid under it has none, low
# under that a deactivated one
unit of_top "$THIRD"; unit of_mid "" of_top
together "unit of_low $(cat "$TMP/id.off") of_mid" "unit of_low_sender $(cat "$TMP/id.sender") of_top" "unit of_low_boss $BOSS of_top" \
  "unit of_stuck $(cat "$TMP/id.off") of_boss"
for name in of_nobody of_off of_sender of_boss of_low of_low_sender of_low_boss of_stuck; do PEOPLE="$PEOPLE,\"$name\":$(cat "$TMP/id.$name")"; done
call A PATCH "/employees/$(cat "$TMP/id.off")" '{"is_active":false}'; need 200 "one of the heads is deactivated"
call second PUT /auth/me/preferences '{"locale":"ar"}'; need 200 "one of those asked reads Arabic"
FLOW="flowa$S"
call A PUT /teams "{\"webhook_url\":\"$MOCK/powerautomate/automations/direct/workflows/$FLOW/triggers/manual/paths/invoke?api-version=1&sv=1.0&sig=aaaaaaaaaaaa\"}"
need 200 "A's Teams webhook"
make_form A leave "Leave"; make_form A pool "Pool"; make_form A hidden "Hidden"; make_form B b "B leave"
PEOPLE="$PEOPLE,\"admin\":$(echo "$FIX" | js d.A.employee_id),\"b_admin\":$B_ADMIN,\"hr\":$HR,\"b_hr\":$B_HR,\"unit\":$A_UNIT,\"b_unit\":$B_UNIT"
PEOPLE="$PEOPLE,\"leave\":${F[leave.form]},\"pool\":${F[pool.form]},\"hidden\":${F[hidden.form]},\"b\":${F[b.form]}"
read -ra MAIN <<< "$(node "$TMP/flows.js" "{$PEOPLE}" "$TMP" | tr -d '\r')"
[ "${#MAIN[@]}" -gt 20 ] || stop "no workflows were written"

publish_all() { # publish_all JAR NAME...
  local jar="$1" name; shift
  for name in "$@"; do publish "$jar" "$name" "$(cat "$TMP/doc.$name")"; done
}
together "publish_all A ${MAIN[*]:0:9}" "publish_all A ${MAIN[*]:9:9}" "publish_all A ${MAIN[*]:18:9}" "publish_all A ${MAIN[*]:27} Pool Hidden" \
  "publish_all B Theirs"
call A PATCH "/forms/${F[hidden.form]}" '{"settings":{"anonymous":true}}'; need 200 "the form is anonymous from now on"

echo "deadlines and escalations that can't be"
cannot_save() { # cannot_save "JS of what changes in the step's config c" FIELD WHAT
  call A POST /workflows "$(js "((d,c)=>{$1;return JSON.stringify({name:'Never $S',document:d})})(d,d.nodes.find(n=>n.id==='ask').config)" < "$TMP/doc.Given")"
  refused 422 validation.invalid_request "$3"
  truthy "d.detail.some(i=>i.loc.join('.').startsWith('body.document.nodes.1.config.$2'))" "  because of $2"
}
together "cannot_save 'c.deadline.amount=0' deadline.amount 'no time at all'" "cannot_save 'c.deadline.amount=10001' deadline.amount 'too much time'" \
  "cannot_save 'c.deadline.remind_at_percent=0' deadline.remind_at_percent 'a reminder at 0%'" \
  "cannot_save 'c.deadline.remind_at_percent=100' deadline.remind_at_percent 'a reminder at 100%'"
together "cannot_save 'c.deadline.unit=\"weeks\"' deadline.unit 'an unknown unit'" "cannot_save 'c.deadline.clock=\"lunar\"' deadline.clock 'an unknown clock'" \
  "cannot_save 'c.channels=[\"pigeon\"]' channels.0 'an unknown channel'" \
  "cannot_save 'c.channels=Array(7).fill(\"in_app\")' channels 'seven channels'"
together "cannot_save 'c.deadline.escalation={kind:\"shout\"}' deadline.escalation 'an unknown escalation'" \
  "cannot_save 'c.deadline.escalation.to={kind:\"manager\"}' deadline.escalation.to 'a reassignment to someone who is not the head of a unit'" \
  "cannot_save 'c.deadline.escalation={kind:\"notify\",recipients:Array(11).fill({kind:\"unit_head\"})}' deadline.escalation.recipients 'eleven to tell'"
call A POST /workflows "{\"name\":\"Wrong $S\",\"document\":$(cat "$TMP/doc.Wrong")}"; need 201 "A's draft with everything wrong in it"
call A POST "/workflows/$(get d.id)/publish" "" -H "If-Match: $(get d.draft_etag)"
refused 422 workflows.not_publishable "a workflow with ten faults in its escalations isn't published"
keep refusal; BODY='{}'; SUB[main]=0
verify <<'JS'
const found = read("refusal").detail, E = "config.deadline.escalation";
const says = (node, code, field, what) =>
  is(`  ${what}: ${code}`, found.filter((i) => i.node_id === node), (l) => l.some((i) => i.code === `workflow_checks.${code}` && i.field === field));
says("all", "reassign_votes", E, "the head taking over one vote of all");
says("majority", "reassign_votes", E, "or one of a majority");
says("nobody", "recipients_missing", `${E}.recipients`, "telling nobody");
says("silent", "channels_missing", "config.channels", "telling people on no channel");
says("unit", "unit_not_found", `${E}.to.unit_id`, "giving it to the head of a unit of B's");
says("unit2", "unit_not_found", `${E}.recipients.0.unit_id`, "telling the head of a unit of B's");
says("role", "role_not_found", `${E}.recipients.0.role_id`, "telling a role of B's");
says("person", "employee_not_found", `${E}.recipients.0.employee_id`, "telling an employee of B's");
says("norole", "role_missing", `${E}.recipients.0.role_id`, "a role that wasn't chosen");
says("noone", "employee_missing", `${E}.recipients.0.employee_id`, "an employee who wasn't chosen");
JS

# --- everything opens, on a day off --------------------------------------------------------

echo "one request starts them all, on a day off"
SIMPLE="$STARTED"
STARTED="s=>(l=>l.length===(l[0]&&l[0].form===${F[leave.form]}?${#MAIN[@]}:1)&&l.every(r=>r.status==='waiting'&&(r.flow==='Open'||r.tasks.some(t=>t.due))))(Object.entries(d).filter(([k])=>k.split('/')[0]===''+s).map(e=>e[1]))"
launch "main sender leave $DAY" "q1 sender hidden $DAY" "q2 head hidden $DAY" "b1 bsender b $DAY"
STARTED="$SIMPLE"
M=${SUB[main]}; Q1=${SUB[q1]}; Q2=${SUB[q2]}; B1=${SUB[b1]}
FIRST=("$M" "$Q1" "$Q2" "$B1")
state "${FIRST[@]}"; keep opened
together "due_right '$WEEKEND' $M/Minutes ask 45 22 '45 minutes that start on a weekend: from the next opening, with a reminder after 22' closed" \
  "due_right '$B_CAL' $B1 ask 120 60 'two hours that start on a holiday of B'\''s, whose messages say it in B'\''s timezone' closed" \
  "due_right '$WEEKEND' $M/CalendarDays ask 4320 2160 'three days of the calendar clock, the weekend and the nights too' calendar" \
  "due_right '$WEEKEND' $M/CalendarHours ask 300 300 'five hours of it and no reminder: looked at when they are over' calendar" \
  "due_right '$WEEKEND' $M/CalendarMinutes ask 90 36 '90 minutes of it, and a reminder after 36' calendar"
verify <<'JS'
is("no deadline: no due time, no timer, and a message without one", run("Open"),
  (r) => r.tasks[0].due === null && r.tasks[0].timer === null && r.told.approval.length === 1 && r.told.approval_due.length === 0 && !("due" in r.told.approval[0].params));
is("three are asked at once: the same times for all", run("Any"), (r) => open(r).length === 3 && new Set(r.tasks.map((t) => t.due + t.timer)).size === 1);
is("  a message each, one post on Teams, and none on Slack, which has no webhook", run("Any"),
  (r) => to(r.told.approval_due) === who(boss, second, third) && r.sent.approval_due.length === 1
    && ((m) => m.channel === "teams" && m.to === null && m.link === "/tasks")(r.sent.approval_due[0]));
for (const name of ["Turns", "HeadVoted", "HeadNext"])
  is(`${name}: in turn, the second has no clock and isn't told yet`, run(name), (r) => r.tasks[0].status === "open" && r.tasks[0].due
    && r.tasks[1].status === "pending" && r.tasks[1].due === null && r.tasks[1].timer === null && to(r.told.approval_due) === who(boss));
is("a role's task tells everyone who holds the role", run("RoleFree"), (r) => r.tasks.length === 1 && r.tasks[0].assignee === null && to(r.told.approval_due) === who(hr1, hr2));
is("someone with two tasks in one step is told once", run("Twice"), (r) => open(r).length === 2 && to(r.told.approval_due) === who(hr1, hr2));
is("a step that isn't an approval has its deadline too", run("Task"), (r) => r.tasks[0].kind === "task" && r.tasks[0].due && to(r.told.task_due) === who(boss));
is("without channels nobody is told, and the deadline is set", run("Silent"), (r) => r.tasks[0].due && Object.values({ ...r.told, ...r.sent }).flat().length === 0);
is("SMS and WhatsApp go to the one with a phone number, in their language, and to nobody else", run("Phones"),
  (r) => r.sent.approval_due.map((m) => `${m.channel} ${m.to} ${m.address} ${m.locale}`).sort().join() === `sms ${second} +12025550143 ar,whatsapp ${second} +12025550143 ar`
    && Object.values(r.told).flat().length === 0);
is("B has neither webhook: its own message in the app, and no post", on("b1"),
  (r) => r.told.approval_due.length === 1 && r.told.approval_due[0].to === b_admin && Object.values(r.sent).flat().length === 0);
JS
post_own

# --- the calendar changes, and some of them act ----------------------------------------------

echo "the calendar is changed, and people act before the deadline"
# task_of RUN [POSITION]: its id, as last kept, since every request replaces BODY
task_of() { js "d['$1'].tasks[${2:-0}].id" < "$TMP/state.json"; }
act() { # act WHAT STATUS COMMAND: a request that goes as it should
  eval "$3"; expect "$2" "$1"
}
call A PUT /business-calendar "$CLOSED"; expect 200 "A's admin changes the calendar while all of these are open"
call A PATCH "/employees/$(cat "$TMP/id.gone")" '{"is_active":false}'; need 200 "one of those asked is deactivated"
together "act 'the first in turn approves' 200 'decide boss $(task_of "$M/Turns") approved turns-1 $COMMENT'" \
  "act 'one of the role takes its task' 200 'call hr1 POST /workflow-tasks/$(task_of "$M/RoleTaken")/claim'" \
  "call A POST /workflow-tasks/$(task_of "$M/Given")/reassign '{\"employee_id\":$B_ADMIN}'; refused 422 workflow_tasks.assignee_invalid 'A'\''s admin gives a task to an employee of B'\''s'"
together "act 'one of all three approves' 200 'decide boss $(task_of "$M/All") approved all-1 $COMMENT'" \
  "act 'an admin gives a task to someone else' 200 'call A POST /workflow-tasks/$(task_of "$M/Given")/reassign {\\\"employee_id\\\":$THIRD}'"
decide boss "$(task_of "$M/Majority")" approved majority-1 "$COMMENT"; expect 200 "one of a majority approves"
echo "nine more requests, outside working hours"
launch "c1 mate pool $DAY" "c2 mate pool $DAY" "g1 mate pool $DAY" "g2 mate pool $DAY" "km mate pool $DAY" \
  "s1 sender pool $DAY" "s2 sender pool $DAY" "del sender pool $DAY" "wiped sender pool $DAY"
SECOND_LOT=("${SUB[c1]}" "${SUB[c2]}" "${SUB[g1]}" "${SUB[g2]}" "${SUB[km]}" "${SUB[s1]}" "${SUB[s2]}" "${SUB[del]}" "${SUB[wiped]}")
state "${FIRST[@]}" "${SECOND_LOT[@]}"
together "due_right '$CLOSED' ${SUB[c1]} ask 480 240 'eight hours that start outside working hours, on the new calendar' closed" \
  "due_right '$CLOSED' $M/Turns ask 480 240 'the second in turn is asked now, and the clock starts now' closed"
verify <<'JS'
const before = was("opened").run;
is("nobody's due time changed with the calendar", Object.keys(was("opened").every).length,
  () => ["Minutes", "CalendarDays", "Any", "RoleFree", "RoleTaken", "HeadVoted", "All", "Majority", "Task", "NoHead", "Given", "Returned"]
    .every((name) => run(name).tasks[0].due === before(name).tasks[0].due && run(name).tasks[0].timer === before(name).tasks[0].timer));
is("in turn: only the second waits now, and only they were told", run("Turns"), (r) => r.tasks[0].outcome === "approved" && open(r)[0].assignee === second
  && r.told.approval_due.length === 2 && r.told.approval_due[1].to === second && at(open(r)[0].due) !== at(r.tasks[0].due));
is("the task an admin gave away keeps its deadline", run("Given"), (r) => r.tasks[0].assignee === third && r.tasks[0].due === before("Given").tasks[0].due);
is("  only the one who has it now is told, and Teams isn't told again", run("Given"),
  (r) => r.told.approval_due.length === 2 && r.told.approval_due[1].to === third && r.told.approval_due[1].link === `/tasks/${r.tasks[0].id}`
    && r.sent.approval_due.length === 1);
JS

# --- the reminder, and a worker killed in it ---------------------------------------------------

echo "a worker is killed at a reminder"
wait_for "$API2/docs" 90 "$TMP/holding.log"
REMINDED=(); for name in Any RoleFree RoleTaken Turns All Majority Deserted Twice; do REMINDED+=("$M/$name"); done
for try in $(seq 1 "$TRIES"); do
  [ "$try" = 1 ] || launch "km mate pool $DAY"
  # the one it is killed in is the longest due, and it never comes to the others
  if [ "$try" = 1 ]; then catch_worker "${SUB[km]}" reminder "${SUB[km]}:9" "${REMINDED[@]}" && break
  else catch_worker "${SUB[km]}" reminder "${SUB[km]}:9" && break; fi
done
kill_caught
KM=${SUB[km]}
state "$KM"
verify <<'JS'
is("nothing of the reminder was saved, and its timer is still there", on("km"), (r) => quiet(r) && !r.tasks[0].reminded && at(r.tasks[0].timer) < Date.now());
JS
for i in $(seq 1 10); do   # until the server has let go of the killed one's locks
  tick 1 workflows.deadlines
  state "$KM" "$M"
  [ "$(get "d['$KM'].n.deadline_reminded>0&&['Any','Twice'].every(n=>d['$M/'+n].n.deadline_reminded>0)")" = true ] && break
  sleep 2
done
echo "the reminders"
verify <<'JS'
const reminded = (r, tasks, people, sent = 0) => r.n.deadline_reminded === 1 && r.n.breached === 0 && r.told.reminder.length === people.length
  && to(r.told.reminder) === who(...people) && r.sent.reminder.length === sent && open(r).length === tasks
  && open(r).every((t) => t.reminded && t.timer === t.due && !t.overdue)
  && ((e) => e.tasks === tasks && e.recipients === people.length && e.in_app === people.length && e.deliveries === sent)(r.entry.deadline_reminded);
is("the killed worker's reminder went out once", on("km"), (r) => reminded(r, 1, [hr1, hr2]));
is("all three who could decide are reminded, with one post on Teams", run("Any"), (r) => reminded(r, 3, [boss, second, third], 1));
is("a role's task that nobody took reminds everyone with the role", run("RoleFree"), (r) => reminded(r, 1, [hr1, hr2]));
is("  one that was taken only who took it", run("RoleTaken"), (r) => reminded(r, 1, [hr1]));
is("in turn only the one whose turn it is", run("Turns"), (r) => reminded(r, 1, [second]) && !r.tasks[0].reminded);
is("of all three only those who haven't voted", run("All"), (r) => reminded(r, 2, [second, third]) && !r.tasks[0].reminded);
is("  and so with a majority", run("Majority"), (r) => reminded(r, 2, [second, third]));
is("two tasks of one person, one reminder", run("Twice"), (r) => reminded(r, 2, [hr1, hr2]));
is("nobody is left to remind: that is in the log, and nothing is sent", run("Deserted"), (r) => reminded(r, 1, []));
is("the others weren't due, and heard nothing", run("Silent"), (r) => quiet(r) && !r.tasks[0].reminded);
JS
post_own

# --- the deadline ------------------------------------------------------------------------------

# meanwhile WHAT...: what happens to these runs and responses of A's own, which no
# request can do. Refuses any that isn't this script's fixture.
#   break|repair RUN    its version's document can't be read, or can again
#   stop RUN            stopped as by the engine
#   delete|anonymise SUBMISSION    as by the retention job
meanwhile() {
  api_py - "$TAG" "$A_ORG" "$@" <<'PYEOF' >/dev/null 2>"$TMP/meanwhile.log" || stop "$1: $(tail -1 "$TMP/meanwhile.log" | head -c 300)"
import json
import sys
from sqlalchemy import text
import models  # noqa: F401
from db import organisation_session, system_session
from modules.retention import service as retention
from modules.retention.dto import RetentionRunResult
from modules.workflows import engine, repository
from scripts import _e2e_isolation_names

tag, organisation_id, what = sys.argv[1], int(sys.argv[2]), sys.argv[3:]
DOCUMENT = text("""
update workflow_versions v set document = v.document || cast(:change as jsonb)
from workflow_instances i where i.id = :run and i.organisation_id = :org and v.id = i.version_id
""")
with system_session() as db:
    name = db.scalar(text("select name from organisations where id = :org"), {"org": organisation_id})
if name != _e2e_isolation_names(tag)["A"]:
    sys.exit("not this script's organisation")
for action, number in zip(what[::2], map(int, what[1::2])):
    if action in ("break", "repair"):
        with system_session() as db:
            change = json.dumps({"schema": "broken" if action == "break" else "workflow/1.0"})
            if db.execute(DOCUMENT, {"run": number, "org": organisation_id, "change": change}).rowcount != 1:
                sys.exit("no such run")
            db.commit()
        continue
    with organisation_session(organisation_id) as db:
        if action == "stop":
            engine.stop(db, repository.lock_instance(db, number, organisation_id), "stopped_by_test")
        else:
            retention._process(db, organisation_id, [number], action, RetentionRunResult())
        db.commit()
PYEOF
}
# hold_run SUBMISSION: holds its run's row, as another worker would, until $TMP/let_go is there
hold_run() {
  api_py - "$TAG" "$1" "$TMP/let_go" > "$TMP/run.log" 2>>"$TMP/state.log" <<'PYEOF'
import os
import sys
import time
from sqlalchemy import bindparam, text
from db import system_session
from scripts import _e2e_isolation_names

HOLD = text("select id from workflow_instances where submission_id = :sub and organisation_id in "
            "(select id from organisations where name in :names) for update").bindparams(bindparam("names", expanding=True))
with system_session() as db:
    if db.scalar(HOLD, {"sub": int(sys.argv[2]), "names": list(_e2e_isolation_names(sys.argv[1]).values())}) is None:
        sys.exit("not a run of this script's organisations")
    print("HELD", flush=True)
    for _ in range(240):
        if os.path.exists(sys.argv[3]):
            break
        db.scalar(text("select 1"))  # an idle transaction would be ended
        time.sleep(1)
    db.rollback()
PYEOF
}

echo "every deadline passes, while the worker was down"
S1=${SUB[s1]}; S2=${SUB[s2]}; DEL=${SUB[del]}; WIPED=${SUB[wiped]}
state "$Q1" "$Q2"; keep state
for id in "$Q1" "$Q2"; do   # as the one asked reads them, before
  call boss GET "/workflow-tasks/$(task_of "$id")"; expect 200 "the one asked reads an anonymous request"; keep "read.$id"
done
state "${FIRST[@]}" "$S1"; RUN_BROKEN=$(get "d['$M/Broken'].run"); RUN_STOPPED=$(get "d['$M/Stopped'].run")
LATE=(); for name in "${MAIN[@]}"; do
  case "$name" in Minutes | Calendar* | Open | Broken) ;; *) LATE+=("$M/$name") ;; esac
done
# the broken one is the longest due, so it is before all the others
pass_time deadline "$M/Broken:99" "${LATE[@]}" "$Q1" "$Q2" "$B1" "$S1" "$S2" "$DEL" "$WIPED"
state "${FIRST[@]}" "$S1"; keep late; keep state
meanwhile break "$RUN_BROKEN" stop "$RUN_STOPPED" delete "$DEL" anonymise "$WIPED"
decide second "$(task_of "$M/Decided" 1)" approved decided "$COMMENT"; expect 200 "one of two approves after the time was up, before the job came"
decide boss "$(task_of "$M/Failed")" approved failed; expect 200 "one approves whose follower was deactivated since"
decide boss "$(task_of "$M/Returned")" rejected returned "$COMMENT"; expect 200 "one sends the request back"
rm -f "$TMP/let_go"; hold_run "$S1" & HOLDER=$!
seen "$TMP/run.log" '^HELD' 30 || stop "the run couldn't be held :: $(tail -2 "$TMP/state.log" | head -c 300)"
for i in $(seq 1 5); do   # a dropped connection puts one off for 3 seconds
  tick 1 workflows.run workflows.deadlines
  state "${FIRST[@]}" "$S1" "$S2" "$WIPED"
  [ "$(get "['$S2','$WIPED','$Q1','$Q2','$B1','$M/Any','$M/Twice','$M/NobodyToTell','$M/Given'].every(k=>d[k].n.deadline_passed>0)")" = true ] && break
  sleep 3
done
verify <<'JS'
is("any one of three: one breach for all their tasks, and one of them is the head's", run("Any"),
  (r) => taken(r, head) && r.breaches[0].task_ids.length === 3 && r.tasks.filter((t) => t.status === "cancelled").length === 2 && r.tasks.every((t) => t.overdue && !t.timer));
is("  the head has a message and Teams one post; the log has both, and the two who are out", run("Any"),
  (r) => r.sent.escalated.length === 1 && r.sent.escalated[0].channel === "teams" && r.sent.escalated[0].link === "/tasks" && r.told.escalated.length === 0
    && ((e) => e.tasks === 3 && e.cancelled === 2 && e.recipients === 1 && e.in_app === 1 && e.deliveries === 1)(r.entry.deadline_passed));
is("a role's task that nobody took is the head's, and no longer the role's", run("RoleFree"), (r) => taken(r, head) && !("from_employee" in r.entry.task_reassigned));
is("  one that was taken too, from who took it", run("RoleTaken"), (r) => taken(r, head) && r.entry.task_reassigned.from_employee === hr1);
is("in turn the head takes only the turn that is late", run("Turns"), (r) => taken(r, head) && r.tasks[0].by === boss && r.tasks[0].assignee === boss && !r.tasks[0].overdue && r.entry.deadline_passed.tasks === 1);
is("  the first of two turns too, and the second goes on waiting without a clock", run("HeadVoted"), (r) => taken(r, head) && r.tasks[1].status === "pending" && r.tasks[1].assignee === second && !r.tasks[1].due && !r.tasks[1].overdue);
for (const name of ["All", "Majority"])
  is(`${name}: the head is told, and those who haven't voted keep their tasks`, run(name), (r) => once(r) && r.n.task_reassigned === 0 && to(r.told.escalated) === who(head)
    && r.told.escalated[0].link === null && r.told.overdue.length === 0 && r.breaches[0].task_ids.length === 2 && r.tasks[0].outcome === "approved" && !r.tasks[0].overdue
    && open(r).map((t) => t.assignee).join() === `${second},${third}` && open(r).every((t) => t.overdue && !t.timer) && r.entry.deadline_passed.escalation === "notify");
is("a task about their own request doesn't come to the head either: it stays", run("Task"), (r) => stays(r, boss, "own_request"));
is("past the reminder and the deadline: no late reminder", ["NoHead", "HeadVoted", "Task", "Given", "Silent", "Phones"].map(run), (l) => l.every((r) => once(r) && r.n.deadline_reminded === 0 && r.told.reminder.length === 0 && !r.tasks[0].reminded));

is("the unit has no head: those asked are told, and the log has why", run("NoHead"), (r) => stays(r, boss, "no_head"));
is("the head is deactivated", run("HeadGone"), (r) => stays(r, boss, "inactive"));
is("the head is who asks", run("HeadAsks"), (r) => stays(r, boss, "own_request"));
is("the head has it already", run("HeadHasIt"), (r) => stays(r, boss, "already_asked"));
is("the head has a turn after this one", run("HeadNext"), (r) => stays(r, boss, "already_asked") && r.tasks[1].status === "pending" && r.tasks[1].assignee === head);
is("the head is deactivated, the unit above has none: the one above that has the task", run("UpTwo"), (r) => taken(r, third) && r.entry.task_reassigned.from_employee === boss);
is("the head is who asks: the one above has it", run("UpSender"), (r) => taken(r, third));
is("  the same for a task", run("UpTask"), (r) => taken(r, third) && r.tasks[0].kind === "task");
is("the head has it already: the one above gets it", run("UpAsked"), (r) => taken(r, third));
is("  who alone is told, and the two passed over aren't", ["UpTwo", "UpSender", "UpAsked", "UpTask"].map(run), (l) => l.every((r) => Object.values(r.told).flat().every((m) => [boss, third].includes(m.to)) && r.told.overdue.length === 0));
is("the head is deactivated, and the only one above has it already: it stays, and the log has the first reason", run("UpNowhere"), (r) => stays(r, boss, "inactive"));
is("nobody of those to tell is found", run("NobodyToTell"), (r) => stays(r, boss, "nobody_found", "notify"));
for (const name of ["q1", "q2"]) is(`an anonymous request, sent by ${name === "q1" ? "an employee" : "the head"}: it stays where it is`, on(name), (r) => stays(r, boss, "anonymous_response"));
is("  and nothing tells the two apart", [on("q1"), on("q2")], ([a, b]) => alike(a) === alike(b));

is("without channels the head has the task all the same, and nobody is told", run("Silent"), (r) => once(r) && r.n.task_reassigned === 1 && open(r)[0].assignee === head
  && Object.values({ ...r.told, ...r.sent }).flat().length === 0 && ((e) => e.recipients === 0 && e.in_app === 0 && e.deliveries === 0)(r.entry.deadline_passed));
is("SMS and WhatsApp again to the one with a number; no escalation was asked for", run("Phones"), (r) => once(r) && r.sent.overdue.map((m) => `${m.channel} ${m.to}`).sort().join() === `sms ${second},whatsapp ${second}`
  && r.told.overdue.length === 0 && ((e) => !e.escalation && !e.reason && e.recipients === 2 && e.in_app === 0 && e.deliveries === 2)(r.entry.deadline_passed));
is("everyone asked is deactivated: Teams still hears of it", run("Deserted"), (r) => once(r) && r.told.overdue.length === 0 && r.sent.overdue.length === 1 && r.sent.overdue[0].channel === "teams" && r.sent.overdue[0].to === null
  && ((e) => e.recipients === 0 && e.in_app === 0 && e.deliveries === 1)(r.entry.deadline_passed));
is("two tasks of one person, told once that they are late", run("Twice"), (r) => once(r) && to(r.told.overdue) === who(hr1, hr2) && r.breaches[0].task_ids.length === 2);
is("B's is late as well, in the app only: it has no webhook", on("b1"), (r) => once(r) && r.n.task_reassigned === 0 && to(r.told.overdue) === who(b_admin) && open(r)[0].overdue
  && ((e) => !e.escalation && !e.reason && e.recipients === 1 && e.in_app === 1 && e.deliveries === 0)(r.entry.deadline_passed) && Object.values(r.sent).flat().length === 0);

is("decided in time to spare or not: no deadline any more", run("Decided"), (r) => quiet(r) && r.status === "completed" && r.outcome === "approved" && r.tasks[0].status === "cancelled");
is("stopped", run("Stopped"), (r) => quiet(r) && r.status === "failed" && r.n.instance_failed === 1 && r.tasks[0].status === "cancelled");
is("failed, as the next in turn is deactivated", run("Failed"), (r) => quiet(r) && r.status === "failed" && r.error === "no_approver" && r.tasks[1].status === "cancelled");
is("returned: what its sender has to do has no deadline", run("Returned"), (r) => quiet(r) && r.status === "waiting" && open(r).length === 1
  && ((t) => t.kind === "revision" && t.assignee === sender && t.due === null && t.timer === null)(open(r)[0]) && to(r.told.returned) === who(sender));
is("anonymised: whoever has the task still answers for it, and its older messages are gone", on("wiped"), (r) => taken(r, head) && r.told.approval_due.length === 0);
is("the one an admin gave away: the head has it from who had it last", run("Given"), (r) => taken({ ...r, n: { ...r.n, task_reassigned: r.n.task_reassigned - 1 } }, head) && r.entry.task_reassigned.from_employee === third && r.entry.task_reassigned.actor === null);

is("one whose document can't be read holds nobody up: it is put off, not dropped", run("Broken"), (r) => quiet(r) && r.status === "waiting" && r.tasks[0].status === "open" && at(r.tasks[0].timer) > at(r.tasks[0].due));
is("one that another worker holds is left as it was", on("s1"), (r) => quiet(r) && r.tasks[0].timer === was("late").on("s1").tasks[0].timer);
is("  while the one behind it was handled", on("s2"), (r) => taken(r, head));
is("those that weren't due are as they were", ["Minutes", "CalendarDays", "CalendarHours", "CalendarMinutes", "Open"], (l) => l.every((name) => quiet(run(name)) && run(name).tasks[0].timer === was("opened").run(name).tasks[0].timer));
JS
same "$(api_py - "$A_ORG" "$DEL" <<'PYEOF' 2>>"$TMP/state.log" | tail -1 | tr -d '\r'
import sys
from sqlalchemy import text
from db import system_session
with system_session() as db:
    print(db.execute(text("""
        select (select count(*) from workflow_instances where submission_id = :sub),
          (select count(*) from notifications where organisation_id = :org and params->>'submission_id' = cast(:sub as text)),
          (select count(*) from event_outbox where organisation_id = :org and event_type = 'sla.breached' and payload->>'submission_id' = cast(:sub as text)),
          (select count(*) from audit_events where organisation_id = :org and action = 'workflow.deadline_passed' and data->>'submission_id' = cast(:sub as text))
        """), {"org": int(sys.argv[1]), "sub": int(sys.argv[2])}).one())
PYEOF
)" "(0, 0, 0, 0)" "of the deleted request there is no run, no message and no breach"
keep state
for id in "$Q1" "$Q2"; do call boss GET "/workflow-tasks/$(task_of "$id")"; keep "after.$id"; done
verify <<'JS'
for (const [when, what] of [["read", "before the deadline"], ["after", "after it"]])
  is(`who reads the two anonymous requests ${what} can't tell them apart`, [sub.q1, sub.q2].map((id) => read(`${when}.${id}`)),
    ([a, b]) => a.requester === null && b.requester === null && a.can_decide && alike(a) === alike(b));
JS

echo "the held one and the broken one, afterwards"
touch "$TMP/let_go"; wait "$HOLDER"
meanwhile repair "$RUN_BROKEN"
post_own
for i in $(seq 1 5); do   # the broken one is put off for 3 seconds each time
  tick 1 workflows.deadlines
  state "$S1" "$M"
  [ "$(get "d['$S1'].n.deadline_passed>0&&d['$M/Broken'].n.deadline_passed>0")" = true ] && break
  sleep 2
done
verify <<'JS'
is("once it is let go it fires, once", on("s1"), (r) => taken(r, head));
is("so does the broken one once it can be read", run("Broken"), (r) => taken(r, head));
JS

# --- what people can still do ---------------------------------------------------------------------

echo "after the deadline"
together "decide second $(task_of "$M/Any" 1) approved any-2; refused 409 workflow_tasks.closed 'one of the three who is no longer asked approves'" \
  "decide boss $(task_of "$M/Any") approved any-1; refused 404 workflow_tasks.not_found 'so does the one whose task the head has'" \
  "decide hr2 $(task_of "$M/RoleFree") approved free-2; refused 404 workflow_tasks.not_found 'someone with the role approves what is the head'\''s now'" \
  "call hr2 POST /workflow-tasks/$(task_of "$M/RoleFree")/claim; refused 404 workflow_tasks.not_found 'or takes it'"
decide head "$(task_of "$M/HeadVoted")" approved voted-1; expect 200 "the head approves the first turn, taken over"
decide sender "$(task_of "$M/Task")" "done" task-0; refused 404 workflow_tasks.not_found "the sender, who is a head, marks the task about their own request as done"
decide boss "$(task_of "$M/Task")" "done" task-1; expect 200 "whoever has it still can"
decide third "$(task_of "$M/UpTwo")" approved up-1; expect 200 "the head two units up approves"
decide boss "$(task_of "$M/UpTwo")" approved up-2; refused 404 workflow_tasks.not_found "  and the one who had it can't"
decide second "$(task_of "$M/Majority" 1)" approved majority-2; expect 200 "a late vote still counts"
call A POST "/workflow-tasks/$(task_of "$M/Given")/reassign" "{\"employee_id\":$SECOND}"; expect 200 "an admin takes a late task from the head again"
call sender POST "/workflow-tasks/$(js "d['$M/Returned'].tasks.find(t=>t.kind==='revision').id" < "$TMP/state.json")/resubmit" \
  "{\"decision_key\":\"again-$S\",\"answers\":{\"${F[leave.leave_type]}\":\"Sick\",\"${F[leave.start_date]}\":\"2027-03-15\",\"${F[leave.end_date]}\":\"2027-03-17\",\"${F[leave.reason]}\":\"$SECRET\"}}"
expect 200 "the returned request is sent again"
for i in 1 2 3; do
  tick 1 workflows.run workflows.deadlines
  state "$M"
  [ "$(get "['Returned','HeadVoted','Task','Majority','UpTwo'].every(n=>d['$M/'+n].status!=='running')")" = true ] && break
  sleep 2
done
together "due_right '$CLOSED' $M/Returned ask 480 240 'the new round of the returned one has a time of its own'" \
  "due_right '$CLOSED' $M/HeadVoted ask 480 240 'the second turn starts its clock only now'"
verify <<'JS'
is("  and what was left of the old round never fired", run("Returned"), (r) => quiet(r) && r.tasks.length === 3 && ((t) => t.assignee === boss && at(t.due) > Date.now() && at(t.due) > at(r.tasks[0].due))(open(r)[0]));
is("the one taken from the head keeps its due time and stays late, with no second breach", run("Given"), (r) => once(r) && r.tasks[0].assignee === second && r.tasks[0].overdue && !r.tasks[0].timer
  && r.tasks[0].due === was("late").run("Given").tasks[0].due && r.entry.task_reassigned.from_employee === head && r.entry.task_reassigned.actor === admin);
is("  and only who has it now is told", run("Given"), (r) => r.told.approval_due.length === 3 && r.told.approval_due[2].to === second && r.sent.approval_due.length === 1);
is("the late vote made the majority, and the third is no longer asked", run("Majority"), (r) => once(r) && r.status === "completed" && r.outcome === "approved" && r.tasks[2].status === "cancelled");
is("the late task is done", run("Task"), (r) => once(r) && r.status === "completed" && r.tasks[0].outcome === "done");
JS
pass_time deadline "$M/Returned" "$M/HeadVoted"
for i in 1 2 3; do
  tick 1 workflows.deadlines
  state "$M"
  [ "$(get "d['$M/Returned'].n.breached===1&&d['$M/HeadVoted'].n.breached===2")" = true ] && break
  sleep 3
done
verify <<'JS'
is("the new round's deadline passes, once", run("Returned"), (r) => taken(r, head) && r.breaches[0].task_ids.join() === `${open(r)[0].id}`);
is("the head has voted, so the second turn stays with whose it is", run("HeadVoted"), (r) => r.n.breached === 2 && r.n.deadline_passed === 2 && r.n.task_reassigned === 1
  && open(r)[0].assignee === second && open(r)[0].overdue && to(r.told.overdue) === who(second) && r.entry.deadline_passed.reason === "already_asked");
JS

# --- at the same moment -----------------------------------------------------------------------------

echo "at the same moment as the deadline"
clash() { # clash NAME claim|give person|deadline: which of them is in the queue first
  local name="$1" sub="${SUB[$1]}" task who job='knock 1 workflows.deadlines'
  state "$sub"; keep state; task=$(task_of "$sub")
  if [ "$2" = claim ]; then who='call hr1 POST "/workflow-tasks/$task/claim"; echo "$CODE" > "$TMP/clash.$name"'
  else who='call A POST "/workflow-tasks/$task/reassign" "{\"employee_id\":$SECOND}"; echo "$CODE" > "$TMP/clash.$name"'; fi
  ready 1 workflows.deadlines
  pass_time deadline "$sub"
  if [ "$3" = person ]; then meet "$sub" "$who" "$job"; else meet "$sub" "$job" "$who"; fi
  for _ in 1 2 3; do   # it may have given up waiting: it is due again then
    state "$sub"; [ "$(get "d['$sub'].n.deadline_passed>0")" = true ] && break
    sleep 3; tick 1 workflows.deadlines
  done
  echo "{\"code\":$(cat "$TMP/clash.$name"),\"name\":\"$name\",\"first\":\"$3\"}" > "$TMP/clash.json"
}
clash_claim() { clash "$1" claim "$2"; verify <<'JS'
const { code, name, first } = read("clash");
is(`someone takes the role's task, the ${first} first: the head has it once, ${code === 200 ? "from them" : "and it can't be taken any more"} (${code})`, on(name),
  (r) => taken(r, head) && (code === 200 ? r.n.task_claimed === 1 && r.entry.task_reassigned.from_employee === hr1
    : code === 404 && !r.n.task_claimed && !("from_employee" in r.entry.task_reassigned)));
JS
}
clash_give() { clash "$1" give "$2"; verify <<'JS'
const { code, name, first } = read("clash");
is(`an admin gives it to someone, the ${first} first: one breach, and it is with whoever got it last (${code})`, on(name),
  (r) => code === 200 && once(r) && r.n.task_reassigned === 2 && r.told.escalated_to_you.length === 1 && open(r).length === 1 && open(r)[0].overdue && !open(r)[0].timer
    && ((last) => (last.from_employee === second && open(r)[0].assignee === head) || (last.from_employee === head && open(r)[0].assignee === second))(r.entry.task_reassigned));
JS
}
clash_claim c1 person; clash_claim c2 deadline
clash_give g1 person; clash_give g2 deadline

# --- how it all ended ----------------------------------------------------------------------------------

echo "how it all ended"
state "${FIRST[@]}" "${SECOND_LOT[@]}" "$KM"; keep last
pass_time deadline "$KM"
tick 1 events.relay workflows.run workflows.deadlines
state "${FIRST[@]}" "${SECOND_LOT[@]}" "$KM"
printf '%s' "\"$SECRET\",\"$COMMENT\",\"$FAMILY\"" | sed 's/^/[/;s/$/]/' > "$TMP/secrets.json"
verify <<'JS'
is("the deadline of the one whose reminder was killed passes too", on("km"), (r) => taken(r, head) && r.n.deadline_reminded === 1);
const before = was("last");
is("one more tick changed nothing of the others", before.every.length, () => before.every.length === every.length
  && every.every((r) => r.run === on("km").run || ((old) => JSON.stringify([r.tasks, r.told, r.breaches, r.n, r.status]) === JSON.stringify([old.tasks, old.told, old.breaches, old.n, old.status]))(before.every.find((o) => o.run === r.run))));
const messages = every.flatMap((r) => [r.told, r.sent].flatMap((by) => Object.values(by).flat()).map((m) => ({ ...m, home: r.organisation })));
// that a run stopped (E4.1) also says which workflow and why, and goes to the admins only
const named = { "workflow.stopped": ["step", "node_id", "workflow", "workflow_id", "run_error", "submission_id"] };
is(`the ${messages.length} messages name the step, the form, the time and the request, and nothing else`, messages.filter((m) => Object.keys(m.params).some((k) => !(named[m.template] ?? ["step", "form", "due", "submission_id"]).includes(k))), (l) => messages.length > 60 && l.length === 0);
const said = JSON.stringify(every.map((r) => [r.told, r.sent, r.log, r.breaches]));
is("no answer, comment or name is in a message, the log or an event", read("secrets").filter((word) => said.includes(word)), (l) => l.length === 0);
is("every message stayed in the organisation of its request", messages.filter((m) => m.organisation !== m.home), (l) => l.length === 0);
is("  and B's went to B's admin alone", on("b1"), (r) => Object.values(r.told).flat().every((m) => m.to === b_admin));
JS
post_own
BODY="$(curl -s "$MOCK/__state")"
truthy "d.length>=5&&d.every(p=>p.id==='$FLOW')&&![\"$SECRET\",\"$COMMENT\",\"$FAMILY\"].some(w=>JSON.stringify(d).includes(w))" "A's Teams got A's posts, without an answer, a comment or a name"
together "call B GET '/workflow-tasks?scope=all&limit=200'; truthy 'd.items.length>0&&d.items.every(t=>t.title===\"Theirs step\")' 'B lists its own task and none of A'\''s'" \
  "call B GET '/notifications?limit=100'; truthy 'd.items.length>1&&d.items.every(n=>n.title.includes(\"Theirs step\"))' 'B'\''s bell has its own messages and no other'"
finish
