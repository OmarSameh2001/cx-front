#!/usr/bin/env bash
# E1.8 audit log and E1.9 notifications end to end with plain curl, against
# the real database: what gets recorded, change logs, severities, filters
# and paging, record history access, append-only, isolation, and the bell.
#
#   cx-api must be running (python scripts.py dev) on $API (default :8000),
#   on the seeded database (python scripts.py db:seed) with migrations
#   a8b9c0d1e2f3 and b9c0d1e2f3a4 applied, and with EMAIL_PROVIDERS=log and
#   SMS_PROVIDERS=log so test messages are logged, not sent.
#   Usage: bash e2e/audit-notifications-curl.sh
set -u
API="${API:-http://localhost:8000}"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
PY="${E2E_API_PYTHON:-../cx-api/venv/Scripts/python.exe}"
fails=0; checks=0

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() { # login JAR EMAIL [PASSWORD] -> $CODE $BODY
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"${3:-$PASSWORD}\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
call() { # call JAR METHOD PATH [JSON] -> $CODE $BODY
  local jar="$1" method="$2" path="$3"; shift 3
  local args=(-s -X "$method" -w $'\n%{http_code}' "$API$path")
  [ "$jar" != - ] && args+=(-b "$TMP/$jar")
  [ $# -ge 1 ] && args+=(-H 'Content-Type: application/json' -d "$1")
  local out; out="$(curl "${args[@]}")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
expect() {
  checks=$((checks+1))
  if [ "$CODE" = "$1" ]; then printf '  ok    %s %s\n' "$CODE" "$2"
  else fails=$((fails+1)); printf '  FAIL  %s (wanted %s) %s :: %s\n' "$CODE" "$1" "$2" "$(echo "$BODY" | head -c 300)"; fi
}
truthy() {
  checks=$((checks+1))
  if [ "$(echo "$BODY" | js "!!($1)")" = true ]; then printf '  ok    %s\n' "$2"
  else fails=$((fails+1)); printf '  FAIL  %s :: %s\n' "$2" "$(echo "$BODY" | head -c 500)"; fi
}
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }
# newest org entries of one action (admin's view)
latest() { call admin GET "/audit/events?actions=$1&limit=${2:-5}"; }

STAMP=$(date +%s)
cleanup() {
  [ -n "${FORM:-}" ] && call admin DELETE "/forms/$FORM"
  [ -n "${ROLE:-}" ] && call admin DELETE "/roles/$ROLE"
  [ -n "${EMP:-}" ] && call admin DELETE "/employees/$EMP"
  [ -n "${ISO:-}" ] && (cd ../cx-api && "$PY" scripts.py e2e:isolation --remove >/dev/null 2>&1)
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "request ids"
REQ=$(node -e "console.log(require('crypto').randomUUID())")
HDR=$(curl -s -D - -o /dev/null -H "X-Request-ID: $REQ" "$API/")
checks=$((checks+1)); echo "$HDR" | grep -qi "x-request-id: $REQ" && echo "  ok    a client UUID is echoed back" || { fails=$((fails+1)); echo "  FAIL  request id not echoed"; }
HDR=$(curl -s -D - -o /dev/null -H "X-Request-ID: not-a-uuid" "$API/")
checks=$((checks+1)); echo "$HDR" | grep -i "x-request-id" | grep -qv "not-a-uuid" && echo "  ok    a non-UUID request id is replaced" || { fails=$((fails+1)); echo "  FAIL  bad request id kept"; }

echo "sign-ins"
login admin admin@acme.com; need 200 "login admin"
ADMIN_ID=$(echo "$BODY" | js d.user.id); ADMIN_UNIT=$(echo "$BODY" | js d.user.unit_id)
truthy "d.user.permissions.includes('audit:read')" "the admin role now holds audit:read"
login platform platform@acme.com; need 200 "login platform admin"
login agent agent@acme.com; need 200 "login agent"
AGENT_ID=$(echo "$BODY" | js d.user.id)
login manager manager@acme.com; need 200 "login manager"
MANAGER_ID=$(echo "$BODY" | js d.user.id)
latest auth.login 10
truthy "d.items.some(e=>e.actor_id===$AGENT_ID && e.ip && e.severity==='info')" "a sign-in is logged with the IP, as info"
login bad agent@acme.com "wrong-$STAMP"; expect 401 "a wrong password is refused"
latest auth.login_failed
truthy "d.items[0].entity_id===$AGENT_ID && d.items[0].data.reason==='wrong_password' && d.items[0].actor_id===null" "the failure is logged against the account, without an actor"
truthy "!JSON.stringify(d.items[0]).includes('wrong-$STAMP')" "the password tried is never stored"
login bad "nobody-$STAMP@example.com"; expect 401 "an unknown account is refused"
latest auth.login_failed
truthy "!d.items.some(e=>e.data && e.data.reason==='unknown_account' && Date.now()-new Date(e.occurred_at) < 60000)" "an unknown account is not in any organisation's log"
call platform GET "/audit/platform-events?actions=auth.login_failed&limit=5"; expect 200 "platform admins read platform entries"
truthy "d.items[0].data.reason==='unknown_account' && !JSON.stringify(d.items[0]).includes('nobody-$STAMP')" "the unknown-account failure is a platform entry, without the email"
call admin GET "/audit/platform-events"; expect 403 "an organisation admin can't read platform entries"

echo "who may read the log"
call agent GET /audit/events; expect 403 "an agent can't read the audit log"
call agent GET /audit/catalogue; expect 403 "nor its catalogue"
call - GET /audit/events; expect 401 "signed out: refused"
call admin GET /audit/catalogue; expect 200 "the admin reads the catalogue"
truthy "d.severities.map(s=>s.name).join()==='debug,info,notice,warning,error,critical'" "six severities, in order"
call admin DELETE /audit/events; expect 405 "there is no way to delete entries through the API"

echo "roles: the change log"
call admin GET /roles/permissions; need 200 "permission catalogue"
PERM_FORMS_READ=$(echo "$BODY" | js "d.find(p=>p.resource==='forms'&&p.action==='read').id")
PERM_FORMS_DELETE=$(echo "$BODY" | js "d.find(p=>p.resource==='forms'&&p.action==='delete').id")
PERM_UNITS_READ=$(echo "$BODY" | js "d.find(p=>p.resource==='units'&&p.action==='read').id")
truthy "!d.some(p=>['mentions','keywords','notification_rules','notification_deliveries'].includes(p.resource))" "the Mentions permissions left the catalogue"
truthy "d.filter(p=>p.resource==='audit').map(p=>p.action).join()==='read'" "audit can only be read"
call admin POST /roles "{\"name\":\"E2E audit $STAMP\",\"permission_ids\":[$PERM_FORMS_READ,$PERM_FORMS_DELETE]}"; need 201 "create role"
ROLE=$(echo "$BODY" | js d.id)
latest role.created
truthy "d.items[0].entity_id===$ROLE && d.items[0].actor_id===$ADMIN_ID && d.items[0].changes.find(c=>c.field==='permissions').added.join()==='forms:delete,forms:read'" "role.created lists the permissions it started with"
call admin PATCH "/roles/$ROLE" "{\"name\":\"E2E audit renamed $STAMP\"}"; expect 200 "rename the role"
latest role.updated
truthy "d.items[0].changes[0].field==='name' && d.items[0].changes[0].old==='E2E audit $STAMP' && d.items[0].changes[0].new==='E2E audit renamed $STAMP'" "the rename is old -> new"
call admin PATCH "/roles/$ROLE" "{\"name\":\"E2E audit renamed $STAMP\"}"; expect 200 "save without changes"
latest role.updated
truthy "d.items.filter(e=>e.entity_id===$ROLE).length===1" "saving without a change records nothing"
call admin PUT "/roles/$ROLE/permissions" "{\"permission_ids\":[$PERM_FORMS_READ,$PERM_UNITS_READ]}"; expect 200 "replace the permissions"
latest role.permissions_changed
truthy "d.items[0].severity==='warning' && JSON.stringify(d.items[0].changes[0].added)==='[\"units:read\"]' && JSON.stringify(d.items[0].changes[0].removed)==='[\"forms:delete\"]'" "only what was added and removed is stored, as a warning"

echo "a role's history, on the role itself"
call admin GET "/audit/records/role/$ROLE"; expect 200 "the admin reads the role's history"
truthy "d.items.map(e=>e.action).join()==='role.permissions_changed,role.updated,role.created'" "newest first: permissions, rename, creation"
truthy "d.items[0].ip !== null" "auditors see the IP"
truthy "d.names.employee['$ADMIN_ID']" "the actor's name comes with the page"
call manager GET "/audit/records/role/$ROLE"; expect 403 "the manager can't open roles, so can't see their history"
# responses have one since E2.10 (T2.10.13); e210-curl.sh checks it
call admin GET "/audit/records/notification/1"; expect 404 "kinds of record without a history page"

echo "forms: publishing and the answer key"
call admin POST /forms "{\"name\":\"E2E audit exam $STAMP\",\"type\":\"exam\",\"submitter_type\":[\"employee\"],\"fields\":[
  {\"question\":\"Capital of Egypt?\",\"type\":\"single_choice\",\"options\":[\"Cairo\",\"Giza\"],\"right_answer\":\"Cairo\",\"score_weight\":1,\"order\":0}]}"
need 201 "create an exam (published as version 1)"
FORM=$(echo "$BODY" | js d.id); FIELD=$(echo "$BODY" | js d.fields[0].id)
call admin PATCH "/forms/$FORM" "{\"fields\":[{\"id\":$FIELD,\"question\":\"Capital of Egypt?\",\"type\":\"single_choice\",\"options\":[\"Cairo\",\"Giza\"],\"right_answer\":\"Giza\",\"score_weight\":2,\"order\":0}]}"
expect 200 "change the correct answer and the weight in the draft"
call admin POST "/forms/$FORM/publish"; expect 200 "publish version 2"
call admin GET "/audit/records/form/$FORM"; expect 200 "the form's history"
truthy "d.items.map(e=>e.action).slice(0,2).sort().join()==='form.answer_key_changed,form.published'" "the publish and the answer key change are both there"
KEYEV=$(echo "$BODY" | js "JSON.stringify(d.items.find(e=>e.action==='form.answer_key_changed'))")
BODY="$KEYEV"
truthy "d.severity==='warning' && d.changes.some(c=>c.field.endsWith('.right_answer') && c.old==='Cairo' && c.new==='Giza') && d.changes.some(c=>c.field.endsWith('.score_weight') && c.new===2)" "old and new correct answer and weight"
truthy "Object.values(d.data.questions)[0]==='Capital of Egypt?' && d.data.version===2" "with the question text and the version"
CORR=$(echo "$KEYEV" | js d.correlation_id)
call admin GET "/audit/events?correlation_id=$CORR"
truthy "d.items.length===2" "both came from one request (same correlation id)"
call agent GET "/audit/records/form/$FORM"; expect 200 "an agent (forms:read) may open the form, so sees its history"
truthy "d.items.find(e=>e.action==='form.answer_key_changed').changes.every(c=>c.kind==='hidden' && c.new===null)" "but not the correct answers"
truthy "!JSON.stringify(d).includes('Giza') && d.items.every(e=>e.ip===null)" "no answer anywhere, and no IPs"
call admin PATCH "/forms/$FORM" "{\"name\":\"E2E audit exam renamed $STAMP\",\"settings\":{\"max_attempts\":3}}"; expect 200 "rename it and change a setting"
latest form.updated
truthy "d.items[0].changes.some(c=>c.field==='name') && d.items[0].changes.some(c=>c.field==='settings.max_attempts' && c.new===3)" "settings show as dotted fields"
call admin POST "/forms/$FORM/deactivate"; expect 200 "turn it off"
latest form.deactivated
truthy "d.items[0].entity_id===$FORM && d.items[0].changes[0].field==='is_active'" "form.deactivated with is_active true -> false"

echo "employees: personal data stays out"
call admin GET "/roles?limit=50"; need 200 "roles"
AGENT_ROLE=$(echo "$BODY" | js "d.items.find(r=>r.name==='agent').id")
MANAGER_ROLE=$(echo "$BODY" | js "d.items.find(r=>r.name==='manager').id")
call admin POST /employees "{\"first_name\":\"Audit\",\"last_name\":\"Person\",\"username\":\"e2e_audit_$STAMP\",\"email\":\"e2e-audit-$STAMP@example.com\",\"password\":\"$PASSWORD\",\"unit_id\":$ADMIN_UNIT,\"role_id\":$AGENT_ROLE,\"phone\":\"+201000000000\"}"
need 201 "add an employee"
EMP=$(echo "$BODY" | js d.id)
call admin PATCH "/employees/$EMP" "{\"role_id\":$MANAGER_ROLE,\"phone\":\"+201111111111\"}"; expect 200 "change their role and phone"
latest employee.updated
truthy "d.items[0].severity==='warning'" "a role change raises the severity to warning"
truthy "d.items[0].changes.find(c=>c.field==='role_id').new===$MANAGER_ROLE && d.names.role['$MANAGER_ROLE']==='manager'" "role_id is shown with the role name"
truthy "d.items[0].changes.find(c=>c.field==='phone').kind==='hidden'" "the phone shows as changed, hidden"
call admin GET "/audit/events?entity_type=employee&entity_id=$EMP"
truthy "!JSON.stringify(d).includes('+2010000') && !JSON.stringify(d).includes('+2011111') && !JSON.stringify(d).includes('e2e-audit-$STAMP')" "no phone or email anywhere in the log"
call admin DELETE "/employees/$EMP"; expect 204 "remove the employee"; EMP=""
latest employee.deleted
truthy "d.items[0].severity==='warning'" "employee.deleted is a warning"

echo "filters and paging"
call admin GET "/audit/events?min_severity=warning&limit=100"
truthy "d.items.length>0 && d.items.every(e=>['warning','error','critical'].includes(e.severity))" "min_severity=warning returns warnings and above only"
call admin GET "/audit/events?action_prefix=role.&limit=100"
truthy "d.items.length>0 && d.items.every(e=>e.action.startsWith('role.'))" "action_prefix narrows to one area"
call admin GET "/audit/events?actor_id=$ADMIN_ID&limit=100"
truthy "d.items.every(e=>e.actor_id===$ADMIN_ID)" "actor_id: what one person did"
call admin GET "/audit/events?limit=2"; need 200 "page 1"
P1=$(echo "$BODY" | js "d.items.map(e=>e.id).join()"); CUR=$(echo "$BODY" | js d.next_cursor)
call admin GET "/audit/events?limit=2&cursor=$CUR"; expect 200 "page 2"
truthy "d.items.length===2 && !'$P1'.split(',').includes(String(d.items[0].id)) && d.items[0].id < Number('$P1'.split(',')[1])" "page 2 continues after page 1, older"
call admin GET "/audit/events?cursor=garbage"; expect 422 "a bad cursor is refused"
call admin GET "/audit/events?entity_id=5"; expect 422 "entity_id needs entity_type"
call admin GET "/audit/events?limit=500"; expect 422 "at most 200 per page"

echo "another organisation"
ISOJSON=$(cd ../cx-api && "$PY" scripts.py e2e:isolation 2>/dev/null | tail -1)
ISO=1
B_EMAIL=$(echo "$ISOJSON" | js d.B.email)
login iso "$B_EMAIL"; need 200 "login the other organisation's admin"
call iso GET "/audit/records/role/$ROLE"; expect 404 "Acme's role history is not found for them"
call iso GET "/audit/records/form/$FORM"; expect 404 "nor Acme's form history"
call iso GET "/audit/events?entity_type=role&entity_id=$ROLE"
truthy "d.items.length===0" "and Acme's entries are not in their log"

echo "parked Mentions routers"
for p in /tenants /keywords /mentions /platform-configs /notification-rules /mention-notification-rules; do
  call platform GET "$p"; expect 404 "$p is not mounted"
done

echo "notifications"
call - GET /notifications; expect 401 "signed out: no bell"
call agent GET /notifications/channels; expect 403 "channels are for organisation admins"
call agent POST /notifications/test '{"channels":["in_app"]}'; expect 403 "and so are tests"
call admin GET /notifications/channels; expect 200 "the admin sees the channels"
EMAIL_ON=$(echo "$BODY" | js "d.channels.find(c=>c.channel==='email').enabled")
if [ "$EMAIL_ON" = true ]; then
  truthy "d.channels.find(c=>c.channel==='email').providers.join()==='log' && !d.channels.find(c=>c.channel==='whatsapp').enabled" "email on (log), WhatsApp off"
else
  echo "  (no email provider on this API: start it with EMAIL_PROVIDERS=log to check sending an email)"
  truthy "!d.channels.find(c=>c.channel==='email').providers.length && !d.channels.find(c=>c.channel==='whatsapp').enabled" "email and WhatsApp off, with no provider"
fi
truthy "d.channels.find(c=>c.channel==='email').available.includes('resend') && d.channels.find(c=>c.channel==='sms').available.includes('unifonic')" "every provider is listed"
call admin POST /notifications/test '{"channels":["in_app","email","whatsapp"]}'; expect 200 "send the admin a test"
if [ "$EMAIL_ON" = true ]; then
  truthy "d.results.find(r=>r.channel==='in_app').status==='sent' && d.results.find(r=>r.channel==='email').status==='sent' && d.results.find(r=>r.channel==='email').provider==='log'" "in-app and email (log) sent at once"
else
  truthy "d.results.find(r=>r.channel==='in_app').status==='sent' && d.results.find(r=>r.channel==='email').status==='skipped'" "in-app sent, email skipped (no provider)"
fi
truthy "d.results.find(r=>r.channel==='whatsapp').status==='skipped'" "a channel that's off is skipped"
call admin POST /notifications/test '{"channels":["fax"]}'; expect 422 "unknown channels are refused"
call admin GET "/notifications?limit=5"; expect 200 "the admin's bell"
NOTE=$(echo "$BODY" | js d.items[0].id)
truthy "d.items[0].template==='system.test' && d.items[0].title==='Test notification' && d.items[0].read_at===null && d.unread>=1" "the test is there, unread"
call admin GET "/notifications?limit=1&locale=ar"
truthy "d.items[0].title==='إشعار تجريبي' && d.items[0].body.includes('داخل التطبيق')" "rendered in Arabic, with the channel named in Arabic"
ARABIC=$(curl -s -b "$TMP/admin" -H 'Accept-Language: ar-EG,ar;q=0.9' "$API/notifications?limit=1")
BODY="$ARABIC"; truthy "d.items[0].title==='إشعار تجريبي'" "or in the browser's language"
call admin GET /notifications/unread-count; BEFORE=$(echo "$BODY" | js d.unread)
call agent POST "/notifications/$NOTE/read"; expect 200 "someone else marking it read"
truthy "d.marked===0" "changes nothing"
call agent POST "/notifications/$NOTE/unread"; expect 404 "nor can they mark it unread"
call admin POST "/notifications/$NOTE/read"; expect 200 "the admin marks it read"
truthy "d.marked===1 && d.unread===$BEFORE-1" "the unread count goes down by one"
call admin POST "/notifications/$NOTE/unread"; expect 200 "and unread again"
truthy "d.unread===$BEFORE" "back up"
call admin GET "/notifications?unread_only=true&limit=100"
truthy "d.items.every(n=>n.read_at===null)" "unread_only lists unread ones only"
call admin POST /notifications/test '{"channels":["in_app"]}'; need 200 "a second notification"
call admin GET "/notifications?limit=1"
truthy "d.next_before_id !== null" "one per page: there is a next page"
NB=$(echo "$BODY" | js d.next_before_id)
call admin GET "/notifications?limit=1&before_id=$NB"
truthy "d.items.length===1 && d.items[0].id < $NB" "paging with before_id goes older"
call admin POST /notifications/read-all; expect 200 "mark all read"
truthy "d.unread===0" "nothing unread"
call agent GET /notifications; expect 200 "the agent's bell"
truthy "!d.items.some(n=>n.id===$NOTE)" "never shows the admin's notifications"

echo
echo "$((checks-fails))/$checks checks passed"
[ "$fails" = 0 ]
