#!/usr/bin/env bash
# Workflow definitions and the schema registry (E3.3) with plain curl, against
# the real database and an API signed in as cx_app and cx_system. Needs the
# 0d1e2f3a4b5c migration (workflows).
#
# Two organisations: A writes workflows (drafts, If-Match, checks, publishing,
# versions, retiring, two saves at once, Arabic, permissions, audit); B's admin,
# holding every permission in B, gets a 404 on every route of A's and sees none
# of A's forms, roles, units, people or workflows from its own. Then the code
# and the database are asked directly: a real submission starts only its own
# organisation's workflows, and as cx_app B can't touch A's rows while nobody
# can change or delete a published version. All of that is rolled back.
# Nothing here starts an instance: that is E3.4.
#
# A request takes about a second, so independent groups run at the same time:
# at most four requests at once.
#
# Needs both roles' URLs: from cx-api/db-roles/.env (scripts.py db:roles) if
# it's there, or else from cx-api/.env.
# Starts its own cx-api on $PORT (default 8027) and stops it at the end.
# Writes: the two organisations of the isolation fixture (tag wfcurl) and
# everything in them, removed at the end (KEEP=1 keeps them). Workflows have no
# delete endpoint and keep their organisation from being deleted, so they are
# deleted first, as cx_system, and only those of these two organisations.
#   Usage: bash e2e/workflows-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/workflows-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
export WORKFLOW_CHECKS_PER_MINUTE=1000 WORKFLOW_SIMULATIONS_PER_MINUTE=1000 IMPORTS_PER_MINUTE=1000  # one admin does it all
PORT="${PORT:-8027}"
API="http://localhost:$PORT"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
TAG=wfcurl
NET="10.219.$((RANDOM % 250 + 1))"
IP="$NET.1"      # each group gets its own, so the API's log tells them apart
API_PID=""; GROUPS_PIDS=""; A_ORG=""; B_ORG=""

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
get() { echo "$BODY" | js "$1"; }
login() { # login JAR EMAIL [PASSWORD]
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -H "X-Forwarded-For: $IP" -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"${3:-$PASSWORD}\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# call JAR METHOD PATH [JSON] [extra curl args...]; JAR "-" is nobody signed in
call() {
  local jar="$1" method="$2" path="$3" body="$TMP/body.$BASHPID"; shift 3
  local args=(-s -X "$method" -w $'\n%{http_code}' -H "X-Forwarded-For: $IP")
  [ "$jar" != - ] && args+=(-b "$TMP/$jar")
  if [ $# -ge 1 ] && [ -n "$1" ]; then
    printf '%s' "$1" > "$body"
    args+=(-H 'Content-Type: application/json' --data-binary "@$body")
  fi
  [ $# -ge 1 ] && shift
  local out status; out="$(curl "${args[@]}" "$@" "$API$path")"; status=$?
  if [ "$method" = GET ] && lost "$status" "${out##*$'\n'}" "$path"; then
    printf '  again GET %s: the connection was lost\n' "$path"
    out="$(curl "${args[@]}" "$@" "$API$path")"
  fi
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# lost CURL_STATUS CODE PATH: a GET worth one more try. Either curl got no
# answer, or the API's log says this very request failed because the database
# hung up. No other error is ever tried again.
lost() {
  [ "$1" != 0 ] && return 0
  [ "$2" = 500 ] || return 1
  sleep 1   # it's logged just after the answer
  awk -v request="$IP:0 - \"GET $3 HTTP/1.1\" 500" '
    index($0, request) { mine = 1; errors = hit = 0; next }
    /Exception in ASGI application/ { errors++ }
    mine && errors == 1 && /server closed the connection unexpectedly/ { hit = 1 }
    END { exit !hit }' "$TMP/api.log"
}
# counted in a file per process, as most checks run beside this shell
pass() { echo ok >> "$TMP/tally.$BASHPID"; printf '  ok    %s\n' "$1"; }
bad() { echo FAIL >> "$TMP/tally.$BASHPID"; printf '  FAIL  %s\n' "$1"; }
stop() { echo "setup failed: $1"; exit 2; }
expect() { # expect STATUS WHAT
  if [ "$CODE" = "$1" ]; then pass "$CODE $2"
  else bad "$CODE (wanted $1) $2 :: $(echo "$BODY" | head -c 300)"; fi
}
refused() { # refused STATUS ERROR_CODE WHAT
  if [ "$CODE" = "$1" ] && [ "$(get d.error 2>/dev/null)" = "$2" ]; then pass "$CODE $2: $3"
  else bad "$CODE (wanted $1 $2) $3 :: $(echo "$BODY" | head -c 300)"; fi
}
truthy() {
  if [ "$(echo "$BODY" | js "!!($1)" 2>/dev/null)" = true ]; then pass "$2"
  else bad "$2 :: $(echo "$BODY" | head -c 400)"; fi
}
same() { if [ "$1" = "$2" ]; then pass "$3"; else bad "$3 :: got \"$(echo "$1" | head -c 200)\", wanted \"$(echo "$2" | head -c 200)\""; fi; }
need() { [ "$CODE" = "$1" ] || stop "$2 -> $CODE $BODY"; }
# spread N FUNC ITEM...: FUNC on every item, N at a time. For requests that don't need each other
spread() {
  local lanes="$1" func="$2" lane pid pids=(); shift 2
  for lane in $(seq 0 $((lanes-1))); do
    ( IP="$NET.$((20+lane))"; i=0; for item in "$@"; do [ $((i % lanes)) != "$lane" ] || "$func" "$item"; i=$((i+1)); done; true ) & pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid" || bad "a group of requests ended early"; done
}
api_py() { (cd "$API_DIR" && PYTHONUTF8=1 "$PY" "$@"); }
# The workflows of these two organisations, and only while they are this
# script's fixture: an id of any other organisation matches nothing.
remove_workflows() { # remove_workflows A_ORG B_ORG
  [[ "$1" =~ ^[0-9]+$ && "$2" =~ ^[0-9]+$ ]] || return 1
  api_py - "$TAG" "$1" "$2" <<'PYEOF'
import sys
from sqlalchemy import bindparam, text
from db import system_session
from scripts import _e2e_isolation_names

tag, ids = sys.argv[1], [int(sys.argv[2]), int(sys.argv[3])]
delete = text(
    "DELETE FROM workflows WHERE organisation_id IN :ids "
    "AND organisation_id IN (SELECT id FROM organisations WHERE name IN :names)"
).bindparams(bindparam("ids", expanding=True), bindparam("names", expanding=True))
with system_session() as db:
    # their versions cascade
    gone = db.execute(delete, {"ids": ids, "names": list(_e2e_isolation_names(tag).values())}).rowcount
    # nothing else would take their events, and the relay would go on looking at them
    db.execute(text(
        "DELETE FROM event_outbox WHERE organisation_id IN :ids "
        "AND organisation_id IN (SELECT id FROM organisations WHERE name IN :names)"
    ).bindparams(bindparam("ids", expanding=True), bindparam("names", expanding=True)),
        {"ids": ids, "names": list(_e2e_isolation_names(tag).values())})
    db.commit()
print(f"removed {gone} workflow(s)")
PYEOF
}
remove_all() { # remove_all A_ORG B_ORG
  [ -z "$1" ] || remove_workflows "$1" "$2" || return 1
  api_py scripts.py e2e:isolation --remove --tag "$TAG"
}
cleanup() {
  local status=$?
  # nothing may still be writing when the organisations go
  [ -n "$GROUPS_PIDS" ] && wait $GROUPS_PIDS 2>/dev/null
  if [ -n "$A_ORG" ]; then
    if [ "${KEEP:-}" = 1 ]; then
      echo "kept: remove them with  bash e2e/workflows-curl.sh remove $A_ORG $B_ORG"
    elif ! remove_all "$A_ORG" "$B_ORG" > "$TMP/remove.log" 2>&1; then
      # their admins' password is in git, so they mustn't stay unnoticed
      echo "  FAIL  the two test organisations are still in the database: $(tail -3 "$TMP/remove.log" | head -c 600)"
      echo "        bash e2e/workflows-curl.sh remove $A_ORG $B_ORG"
      status=1
    fi
  fi
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null
  rm -rf "$TMP"
  exit "$status"
}
wait_for() { # wait_for URL SECONDS
  for _ in $(seq 1 "$2"); do curl -s -o /dev/null "$1" && return 0; sleep 1; done
  stop "$1 didn't answer :: $(tail -5 "$TMP/api.log" 2>/dev/null)"
}

echo "which roles"
# never printed: they hold the passwords
if [ -f "$API_DIR/db-roles/.env" ]; then
  for name in DATABASE_URL SYSTEM_DATABASE_URL; do
    export "$name=$(sed -n "s/^$name=//p" "$API_DIR/db-roles/.env" | tr -d '\r')"
  done
fi
if [ "${1:-}" = remove ]; then
  remove_all "${2:-}" "${3:-}"; status=$?; rm -rf "$TMP"; exit $status
fi
WHO="$(api_py -c "
from sqlalchemy import text
from db import engine, system_engine
for each in (engine, system_engine):
    with each.connect() as connection:
        print(connection.execute(text('select current_user')).scalar())" 2>/dev/null | tr -d '\r' | tr '\n' ' ')"
[ "$WHO" = "cx_app cx_system " ] || stop "the API would sign in as '${WHO% }', not as cx_app and cx_system (scripts.py db:roles)"

echo "start the API and the fixture"
# whatever answers there already would be tested in place of this API
curl -s -o /dev/null --max-time 5 "$API/docs" && stop "something already answers at $API"
trap cleanup EXIT
(cd "$API_DIR" && exec "$PY" scripts.py dev --port "$PORT" --no-reload > "$TMP/api.log" 2>&1) & API_PID=$!
FIX="$(api_py scripts.py e2e:isolation --tag "$TAG" 2>"$TMP/fixture.log" | tail -1)"
A_ORG=$(echo "$FIX" | js d.A.org_id 2>/dev/null); B_ORG=$(echo "$FIX" | js d.B.org_id 2>/dev/null)
[[ "$A_ORG" =~ ^[0-9]+$ && "$B_ORG" =~ ^[0-9]+$ ]] || { A_ORG=""; stop "no fixture (after a KEEP=1 run, use 'remove' first) :: $(tail -3 "$TMP/fixture.log" | head -c 600)"; }
A_UNIT=$(echo "$FIX" | js d.A.unit_id)
wait_for "$API/docs" 90
login A "$(echo "$FIX" | js d.A.email)"; need 200 "A's admin signs in"
login B "$(echo "$FIX" | js d.B.email)"; need 200 "B's admin signs in"
echo "  A is organisation $A_ORG, B is $B_ORG"

# --- what the documents refer to -----------------------------------------------------------

S=$(date +%s)
SECRET="Zanzibar$S"   # a word only A's data holds
EMAIL="wf-plain-$S@example.com"
keep() { echo "$2" > "$TMP/id.$1"; }
had() { cat "$TMP/id.$1" 2>/dev/null; }

a_form() {
  call A POST /forms "{\"name\":\"Leave $SECRET\",\"type\":\"questionnaire\",\"submitter_type\":[\"employee\"],\"fields\":[{\"key\":\"days\",\"question\":\"Days\",\"type\":\"number\",\"order\":0}]}"
  need 201 "A's form"
  local form field; form=$(get d.id); field=$(get "d.fields[0].id"); keep form "$form"
  call A POST /submissions/start "{\"form_id\":$form}"; need 201 "A starts a response"
  local sub; sub=$(get d.id); keep sub "$sub"
  call A POST "/submissions/$sub/submit" "{\"answers\":{\"$field\":\"5\"}}"; need 200 "A submits it"
}
a_role() { call A POST /roles "{\"name\":\"HR $SECRET\"}"; need 201 "A's role"; keep role "$(get d.id)"; }
a_employee() { # no role: no permissions at all
  call A POST /employees "{\"first_name\":\"Plain\",\"last_name\":\"$SECRET\",\"username\":\"wf_plain_$S\",\"email\":\"$EMAIL\",\"password\":\"secret123\",\"unit_id\":$A_UNIT}"
  need 201 "A's employee"; keep emp "$(get d.id)"
}
b_own() { # B's own live workflow, and a response it waits for
  call B POST /forms '{"name":"B form","type":"questionnaire","submitter_type":["employee"],"fields":[{"key":"days","question":"Days","type":"number","order":0}]}'
  need 201 "B's form"
  local form field; form=$(get d.id); field=$(get "d.fields[0].id"); keep bform "$form"
  call B POST /submissions/start "{\"form_id\":$form}"; need 201 "B starts a response"
  local sub; sub=$(get d.id); keep bsub "$sub"
  call B POST "/submissions/$sub/submit" "{\"answers\":{\"$field\":\"2\"}}"; need 200 "B submits it"
  call B POST /workflows "{\"name\":\"B own\",\"document\":{\"nodes\":[{\"id\":\"t\",\"type\":\"trigger\",\"config\":{\"form_id\":$form}},{\"id\":\"e\",\"type\":\"end\"}],\"edges\":[{\"id\":\"e1\",\"source\":\"t\",\"target\":\"e\"}]}}"
  need 201 "B's workflow"
  local wf etag; wf=$(get d.id); etag=$(get d.draft_etag); keep bwf "$wf"
  call B POST "/workflows/$wf/publish" "" -H "If-Match: $etag"; need 200 "B publishes it"
}
in_group() { # in_group N FUNC: beside the others, with an address of its own
  (IP="$NET.$1"; "$2") & GROUPS_PIDS="$GROUPS_PIDS $!"
}
groups_done() {
  local pid failed=0
  for pid in $GROUPS_PIDS; do wait "$pid" || failed=1; done
  GROUPS_PIDS=""
  [ "$failed" = 0 ] || stop "a group ended early"
}

echo "setup"
in_group 2 a_form; in_group 3 a_role; in_group 4 a_employee; in_group 5 b_own
groups_done
FORM=$(had form); SUB=$(had sub); ROLE=$(had role); EMP=$(had emp); BWF=$(had bwf); BSUB=$(had bsub)
for v in FORM SUB ROLE EMP BWF BSUB A_UNIT; do [[ "${!v}" =~ ^[0-9]+$ ]] || stop "$v='${!v}'"; done

# leave_doc FORM ROLE UNIT EMPLOYEE TASK_TEXT [SUB_WORKFLOW] -> the leave workflow as JSON
leave_doc() {
  node -e '
const [form, role, unit, employee, text, sub] = process.argv.slice(1);
const node = (id, type, config) => ({ id, type, name: id, config });
const long = { ">": [{ var: "fields.days" }, 3] };
const nodes = [
  node("t", "trigger", { form_id: +form, filter: { ">": [{ var: "q.days" }, 0] }, fields: { days: { var: "q.days" } } }),
  node("c", "condition", { branches: [{ id: "long", label: "Long", when: long }] }),
  node("hr", "approval", { approvers: [{ kind: "role", role_id: +role, unit_id: +unit }] }),
  node("mgr", "approval", { approvers: [{ kind: "manager" }] }),
  node("act", "action", { run: { action: "submission.set_review_status", status: "approved" } }),
  node("task", "task", { assignees: [{ kind: "employee", employee_id: +employee }], instructions: text }),
  node("tell", "notify", { recipients: [{ kind: "requester" }], template: "system.message", params: { title: "Leave", body: "Decided" } }),
  node("ok", "end", { outcome: "approved" }),
  node("no", "end", { outcome: "rejected" }),
];
if (sub) nodes.push(node("sub", "sub_workflow", { workflow_id: +sub }));
const links = [["t", "next", "c"], ["c", "long", "hr"], ["c", "default", "mgr"], ["hr", "approved", "mgr"], ["hr", "rejected", "no"],
  ["mgr", "approved", "act"], ["mgr", "rejected", "no"], ["act", "next", "task"], ["task", "next", "tell"],
  ...(sub ? [["tell", "next", "sub"], ["sub", "next", "ok"]] : [["tell", "next", "ok"]])];
const edges = links.map(([source, port, target], i) => ({ id: "e" + i, source, port, target }));
console.log(JSON.stringify({ schema: "workflow/1.0", nodes, edges }));
' "$@"
}
LEAVE="$(leave_doc "$FORM" "$ROLE" "$A_UNIT" "$EMP" "Add it to the roster")"
LEAVE2="$(leave_doc "$FORM" "$ROLE" "$A_UNIT" "$EMP" "Add it to the calendar")"
# a document with its keys in one order, to compare two
CANON="JSON.stringify(d.document,(k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort()):v)"
ARABIC='/[\u0600-\u06FF]/'

call A POST /workflows "{\"name\":\"Leave $SECRET\",\"description\":\"About $SECRET\",\"document\":$LEAVE}"
expect 201 "A creates the leave workflow"
WF=$(get d.id); WF_ETAG=$(get d.draft_etag)
[[ "$WF" =~ ^[0-9]+$ ]] || stop "the leave workflow :: $(echo "$BODY" | head -c 400)"
truthy "d.status==='draft'&&d.version===null&&d.has_unpublished_changes&&d.draft_etag&&d.document.nodes.length===9" "  as an unpublished draft"

# --- A: from draft to versions -------------------------------------------------------------

lifecycle() {
  local etag="$WF_ETAG" v1
  call A GET "/workflows/$WF"; expect 200 "A reads it"; truthy "d.id===$WF&&d.draft_etag==='$etag'" "  the same draft"
  call A POST "/workflows/$WF/check"; expect 200 "A checks it"; truthy "d.issues.length===0" "  nothing to fix"
  call A POST "/workflows/$WF/retire"; refused 409 workflows.not_live "a draft can't be retired"
  call A POST "/workflows/$WF/publish" "" -H "If-Match: $etag"; expect 200 "A publishes it against the real form"
  truthy "d.status==='live'&&d.version===1&&!d.has_unpublished_changes" "  as version 1"
  etag=$(get d.draft_etag)   # it changes with the status
  call A GET "/workflows/$WF/versions/1"; expect 200 "A reads version 1"; v1="$(get "$CANON")"
  call A POST "/workflows/$WF/publish" "" -H "If-Match: $etag"; refused 409 workflows.nothing_to_publish "publishing the same again"
  call A PATCH "/workflows/$WF" "{\"document\":$LEAVE2}" -H "If-Match: $etag"; expect 200 "A changes the draft"
  truthy "d.version===1&&d.has_unpublished_changes&&d.draft_etag!=='$etag'" "  version 1 still runs"
  etag=$(get d.draft_etag)
  call A GET "/workflows/$WF/versions/1"; same "$(get "$CANON")" "$v1" "version 1 is unchanged by the draft"
  call A POST "/workflows/$WF/publish" "" -H "If-Match: $etag"; expect 200 "A publishes the change"
  truthy "d.status==='live'&&d.version===2" "  as version 2"
  call A GET "/workflows/$WF/versions"; truthy "d.map(v=>v.number).join()==='2,1'" "both versions are listed, newest first"
  call A GET "/workflows/$WF/versions/1"; same "$(get "$CANON")" "$v1" "version 1 is unchanged by version 2"
  call A GET "/workflows/$WF/versions/9"; refused 404 workflows.version_not_found "a version that isn't there"
  call A POST "/workflows/$WF/retire"; expect 200 "A retires it"; truthy "d.status==='retired'&&d.version===2" "  keeping its version"
  etag=$(get d.draft_etag)
  call A POST "/workflows/$WF/retire"; refused 409 workflows.not_live "retiring twice"
  call A POST "/workflows/$WF/publish" "" -H "If-Match: $etag"; expect 200 "A publishes it again"
  truthy "d.status==='live'&&d.version===2" "  live with the version it had"
  call A GET "/audit/events?entity_type=workflow&entity_id=$WF"; expect 200 "A reads its history"
  truthy "['created','updated','published','retired'].every(a=>d.items.some(i=>i.action==='workflow.'+a))" "  created, changed, published and retired are logged"
  truthy "!/\"(nodes|edges)\":\[/.test(JSON.stringify(d.items))" "  without the document"
}

# --- A: unfinished and wrong drafts --------------------------------------------------------

drafts() {
  local wf etag old out
  call A POST /workflows "{\"name\":\"Draft $SECRET\"}"; expect 201 "A creates an empty workflow"
  wf=$(get d.id); old=$(get d.draft_etag); keep draft "$wf"
  call A PATCH "/workflows/$wf" '{"description":"one"}' -H "If-Match: $old"; expect 200 "a save with the right If-Match"
  etag=$(get d.draft_etag)
  call A PATCH "/workflows/$wf" '{"description":"two"}' -H "If-Match: $old"; refused 409 workflows.draft_changed "a save with an old one"
  call A PATCH "/workflows/$wf" '{"description":"two"}'; refused 428 workflows.if_match_required "a save without one"
  call A POST "/workflows/$wf/publish" ""; refused 428 workflows.if_match_required "publishing without one"
  call A POST "/workflows/$wf/publish" "" -H "If-Match: $old"; refused 409 workflows.draft_changed "publishing an old draft"

  local wrong='{"document":{"nodes":[{"id":"t","type":"trigger"},{"id":"a","type":"approval","config":{"approvers":[{"kind":"role","role_id":"x"}]}}]}}'
  local path='d.detail.some(e=>JSON.stringify(e.loc)==='"'"'["body","document","nodes",1,"config","approvers",0,"role_id"]'"'"')'
  call A PATCH "/workflows/$wf" "$wrong" -H "If-Match: $etag"; expect 422 "a bad node is refused"; truthy "$path" "  naming the field"
  call A PATCH "/workflows/$wf" "$wrong" -H "If-Match: $etag" -H 'Accept-Language: ar'; expect 422 "and in Arabic"
  truthy "$path&&d.detail.every(e=>$ARABIC.test(e.msg))" "  with Arabic messages"

  call A PATCH "/workflows/$wf" '{"document":{"nodes":[{"id":"t","type":"trigger"},{"id":"a","type":"approval"}]}}' -H "If-Match: $etag"
  expect 200 "an unfinished draft saves"; etag=$(get d.draft_etag)
  local named='((c,n)=>x.some(i=>i.code==="workflow_checks."+c&&i.node_id===n))'
  local all="[['form_missing','t'],['approvers_missing','a'],['port_unconnected','t'],['port_unconnected','a'],['unreachable','a'],['no_end',null]].every(([c,n])=>$named(c,n))"
  call A POST "/workflows/$wf/check"; expect 200 "A checks it"; truthy "(x=>$all)(d.issues)" "  each issue names its node"
  call A POST "/workflows/$wf/check" "" -H 'Accept-Language: ar'; expect 200 "and in Arabic"
  truthy "d.issues.length>0&&d.issues.every(i=>$ARABIC.test(i.message))" "  with Arabic messages"
  call A POST "/workflows/$wf/publish" "" -H "If-Match: $etag"; refused 422 workflows.not_publishable "publishing it"
  truthy "(x=>$all)(d.detail)" "  lists the issues, naming nodes"
  call A POST "/workflows/$wf/publish" "" -H "If-Match: $old" -H 'Accept-Language: ar'; expect 409 "an old draft, in Arabic"
  truthy "$ARABIC.test(d.detail)" "  says so in Arabic"
  call A GET "/workflows/$wf"; truthy "d.status==='draft'&&d.version===null&&d.draft_etag==='$etag'" "nothing was published"

  # two saves at the same moment from the same draft: one wins, one is told
  local first second
  (IP="$NET.11"; call A PATCH "/workflows/$wf" '{"description":"left"}' -H "If-Match: $etag"; echo "$CODE" > "$TMP/race.1") & first=$!
  (IP="$NET.12"; call A PATCH "/workflows/$wf" '{"description":"right"}' -H "If-Match: $etag"; echo "$CODE" > "$TMP/race.2") & second=$!
  wait "$first" "$second"
  same "$(cat "$TMP/race.1" "$TMP/race.2" | sort | tr '\n' ' ')" "200 409 " "two saves at once with one If-Match: one 200, one 409"
}

# the formats, the same for everyone
registry() {
  call A GET /workflows/node-types; expect 200 "A reads the node types"
  truthy "d.length===10&&d.every(n=>Array.isArray(n.ports)&&n.schema&&n.sample.type===n.type)" "  ten, each with ports, schema and sample"
  call A GET /schemas; expect 200 "A reads the schemas"
  truthy "['workflow','query','chart','dashboard','table','rule','form-version'].every(n=>d.schemas.some(s=>s.name===n&&s.schema.\$id&&s.schema.title))" "  all seven"
  truthy "d.schemas.find(s=>s.name==='form-version').read_only===true" "  the form version read only"
}

echo "A's workflows, and the formats"
in_group 2 lifecycle; in_group 3 drafts; in_group 4 registry
groups_done
DRAFT=$(had draft)
[[ "$DRAFT" =~ ^[0-9]+$ ]] || stop "no draft workflow"

echo "lists and filters"
listed() { # listed "JAR|QUERY|JS"
  local jar query test; IFS='|' read -r jar query test <<< "$1"
  call "$jar" GET "/workflows$query"; expect 200 "$jar lists '$query'"; truthy "(ids=>$test)(d.items.map(i=>i.id))" "  with what it should"
}
spread 4 listed \
  "A||ids.includes($WF)&&ids.includes($DRAFT)&&!ids.includes($BWF)" \
  "A|?status=live|ids.includes($WF)&&!ids.includes($DRAFT)" \
  "A|?status=draft|ids.includes($DRAFT)&&!ids.includes($WF)" \
  "A|?q=leave%20$SECRET|ids.join()==='$WF'" \
  "A|?limit=1&offset=1|ids.length===1&&d.total===2" \
  "B||ids.join()==='$BWF'&&!JSON.stringify(d).includes('$SECRET')" \
  "B|?status=live|ids.join()==='$BWF'" \
  "B|?q=$SECRET|ids.length===0&&d.total===0"

# --- permissions and isolation -------------------------------------------------------------

call A GET "/workflows/$WF"; need 200 "A reads it again"
ETAG=$(get d.draft_etag); BEFORE="$(get "$CANON")"
login plain "$EMAIL" secret123; expect 200 "an employee with no permissions signs in"

# every route of A's workflow: "METHOD|PATH|JSON"
ROUTES=(
  "GET|/workflows/$WF|"
  "PATCH|/workflows/$WF|{\"name\":\"hacked\"}"
  "POST|/workflows/$WF/check|"
  "POST|/workflows/$WF/publish|"
  "POST|/workflows/$WF/retire|"
  "GET|/workflows/$WF/versions|"
  "GET|/workflows/$WF/versions/1|"
)
COLLECTION=("GET|/workflows|" "GET|/workflows/node-types|" "GET|/workflows/affected-by-form/$FORM|" "POST|/workflows|{\"name\":\"no\"}")
refuse() { # refuse "WHO|JAR|STATUS|METHOD|PATH|JSON"
  local who jar status method path body; IFS='|' read -r who jar status method path body <<< "$1"
  call "$jar" "$method" "$path" "$body" -H "If-Match: $ETAG"; expect "$status" "$who: $method $path"
}
refusals=()
for r in "${ROUTES[@]}" "${COLLECTION[@]}"; do
  refusals+=("no permission|plain|403|$r" "not signed in|-|401|$r")
done
refusals+=("not signed in|-|401|GET|/schemas|")
for r in "${ROUTES[@]}"; do refusals+=("B|B|404|$r"); done
echo "permissions and B on A's routes"
spread 4 refuse "${refusals[@]}"
call plain GET /schemas; expect 200 "any employee reads the schemas"

echo "B's side"
call B GET "/workflows/$WF" "" -H 'Accept-Language: ar'; expect 404 "B asks for A's in Arabic"
truthy "d.error==='workflows.not_found'&&$ARABIC.test(d.detail)" "  not found, in Arabic"
call B POST "/workflows/$WF/publish" ""; refused 404 workflows.not_found "B publishes A's without If-Match: not found, not 428"
call B GET "/audit/events?entity_type=workflow&entity_id=$WF"; expect 200 "B asks for A's history"; truthy "d.items.length===0" "  and gets none"
call B POST /workflows "{\"name\":\"B with A's\",\"document\":$(leave_doc "$FORM" "$ROLE" "$A_UNIT" "$EMP" x "$WF")}"
expect 201 "B saves a draft naming A's form, role, unit, employee and workflow"
CROSS=$(get d.id); CROSS_ETAG=$(get d.draft_etag)
MISSING="[['form',$FORM],['role',$ROLE],['unit',$A_UNIT],['employee',$EMP],['workflow',$WF]].every(([k,id])=>x.some(i=>i.code==='workflow_checks.'+k+'_not_found'&&i.message.includes(String(id))))&&!JSON.stringify(x).includes('$SECRET')"
call B POST "/workflows/$CROSS/check"; expect 200 "B checks it"; truthy "(x=>$MISSING)(d.issues)" "  each of A's is reported as missing"
call B POST "/workflows/$CROSS/publish" "" -H "If-Match: $CROSS_ETAG"; refused 422 workflows.not_publishable "B publishes it"
truthy "(x=>$MISSING)(d.detail)" "  for the same reasons"

call B GET "/workflows/affected-by-form/$FORM"; refused 404 forms.not_found "B asks what A's form breaks"; THEIRS="$BODY"
call B GET /workflows/affected-by-form/999999999; same "$THEIRS" "$BODY" "  as for a form nobody has"

echo "another workflow as a step"
# everything in it is A's own and filled in: only that the other one starts by itself is wrong
LATER_STEPS="$(node -e '
const [form, employee, workflow] = process.argv.slice(1).map(Number);
const node = (id, type, config) => ({ id, type, name: id, config });
const nodes = [node("t", "trigger", { form_id: form }), node("fill", "form", { form_id: form, assignee: { kind: "employee", employee_id: employee } }),
  node("pause", "wait", { duration: { amount: 1, unit: "days" } }), node("other", "sub_workflow", { workflow_id: workflow }), node("e", "end", {})];
const edges = nodes.slice(1).map((n, i) => ({ id: "e" + i, source: nodes[i].id, target: n.id }));
console.log(JSON.stringify({ schema: "workflow/1.0", nodes, edges }));
' "$FORM" "$EMP" "$WF")"
call A POST /workflows "{\"name\":\"Later $SECRET\",\"document\":$LATER_STEPS}"; expect 201 "A saves a draft with a form, a wait and another workflow as steps"
LATER_WF=$(get d.id); LATER_ETAG=$(get d.draft_etag)
ONE="x.length===1&&x[0].code==='workflow_checks.workflow_has_events'&&x[0].node_id==='other'&&!!x[0].message"
call A POST "/workflows/$LATER_WF/check"; truthy "(x=>$ONE)(d.issues)" "  the check says that one starts by itself, and nothing else"
call A POST "/workflows/$LATER_WF/publish" "" -H "If-Match: $LATER_ETAG"; refused 422 workflows.not_publishable "A publishes it"
truthy "(x=>$ONE)(d.detail)" "  for the same reason"
call A POST "/workflows/$LATER_WF/publish" "" -H "If-Match: $LATER_ETAG" -H 'Accept-Language: ar'; truthy "(x=>$ONE)(d.detail)&&d.detail.every(i=>$ARABIC.test(i.message))" "  in Arabic too"
call A GET "/workflows/$LATER_WF"; truthy "d.status==='draft'&&d.version===null" "  and it stays a draft"

call A GET "/workflows/$WF"; expect 200 "A afterwards"
truthy "d.draft_etag==='$ETAG'&&d.status==='live'&&d.version===2" "  unchanged, still live with version 2"
same "$(get "$CANON")" "$BEFORE" "  the same document"

# --- the code and the database, directly ---------------------------------------------------

echo "triggers, and the database asked directly as cx_app"
api_py - "$A_ORG" "$B_ORG" "$WF" "$BWF" "$SUB" "$BSUB" > "$TMP/probe.log" 2>&1 <<'PYEOF'
import sys

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

import models  # noqa: F401  -- register all SQLAlchemy mappers
from common.db_scope import enter_organisation
from db import SessionLocal, system_session
from modules.events.model import OutboxEvent
from modules.workflows import triggers

A, B, WF_A, WF_B, SUB_A, SUB_B = map(int, sys.argv[1:7])


def check(ok, what, got):
    print(f"  ok    {what}" if ok else f"  FAIL  {what} :: {got}", flush=True)


def matched(db, organisation, submission):
    event = OutboxEvent(event_type="submission.submitted", aggregate_type="submission",
                        aggregate_id=submission, organisation_id=organisation, payload={})
    return [(m.workflow.id, m.version.number, m.fields) for m in triggers.matching(db, event)]


def as_app(organisation, submission):
    with SessionLocal() as db:
        enter_organisation(db, organisation)
        try:
            return matched(db, organisation, submission)
        finally:
            db.rollback()


def as_system(organisation, submission):
    # sees every organisation: only the code's own scoping is at work
    with system_session() as db:
        try:
            return matched(db, organisation, submission)
        finally:
            db.rollback()


for role, match in (("cx_app", as_app), ("cx_system", as_system)):
    got = match(A, SUB_A)
    check([(w, n) for w, n, _ in got] == [(WF_A, 2)] and got[0][2].get("days") == 5,
          f"{role}: A's response starts A's live version, with its field", got)
    got = match(B, SUB_B)
    check([w for w, _, _ in got] == [WF_B], f"{role}: B's response starts B's only", got)
    got = match(B, SUB_A)
    check(got == [], f"{role}: an event of B about A's response starts nothing", got)
    got = match(A, SUB_B)
    check(got == [], f"{role}: an event of A about B's response starts nothing", got)


def attempt(organisation, sql, **params):
    """Runs it as cx_app and rolls it back: (what it returned or changed, None)
    or (None, the database's refusal)."""
    with SessionLocal() as db:
        if organisation is not None:
            enter_organisation(db, organisation)
        try:
            result = db.execute(text(sql), params)
            return (result.scalar() if result.returns_rows else result.rowcount), None
        except DBAPIError as exc:
            return None, str(exc.orig).splitlines()[0]
        finally:
            db.rollback()


def denied(got, reason):
    return got[1] is not None and reason in got[1]


POLICY, RIGHT = "row-level security", "permission denied for table"
for table, column in (("workflows", "id"), ("workflow_versions", "workflow_id")):
    count = f"select count(*) from public.{table} where {column} = :id"
    got = attempt(B, count, id=WF_A)
    check(got == (0, None), f"{table}: B can't read A's", got)
    got = attempt(A, count, id=WF_A)
    check(got[1] is None and got[0] >= 1, f"{table}: A reads its own", got)
    got = attempt(None, f"select count(*) from public.{table}")
    check(got == (0, None), f"{table}: nothing with no organisation set", got)

rename = "update public.workflows set name = name where id = :id"
got = attempt(B, rename, id=WF_A)
check(got == (0, None), "workflows: B can't change A's", got)
got = attempt(B, rename, id=WF_B)
check(got == (1, None), "workflows: B can change its own", got)
got = attempt(B, "update public.workflows set organisation_id = :o where id = :id", o=A, id=WF_B)
check(denied(got, POLICY), "workflows: B can't give its own to A", got)
add = "insert into public.workflows (organisation_id, name, draft) values (:o, 'rls probe', '{}')"
got = attempt(B, add, o=A)
check(denied(got, POLICY), "workflows: B can't add one for A", got)
got = attempt(B, add, o=B)
check(got == (1, None), "workflows: B can add its own", got)
got = attempt(A, "delete from public.workflows where id = :id", id=WF_A)
check(denied(got, RIGHT), "workflows: cx_app can't delete any", got)

add = "insert into public.workflow_versions (workflow_id, number, document) values (:w, 99, '{}')"
got = attempt(B, add, w=WF_A)
check(denied(got, POLICY), "workflow_versions: B can't add one to A's", got)
got = attempt(B, add, w=WF_B)
check(got == (1, None), "workflow_versions: B can add to its own", got)
for organisation, workflow, who in ((A, WF_A, "A its own"), (B, WF_A, "B A's"), (B, WF_B, "B its own")):
    got = attempt(organisation, "update public.workflow_versions set number = number where workflow_id = :w", w=workflow)
    check(denied(got, RIGHT), f"workflow_versions: {who}: no UPDATE", got)
    got = attempt(organisation, "delete from public.workflow_versions where workflow_id = :w", w=workflow)
    check(denied(got, RIGHT), f"workflow_versions: {who}: no DELETE", got)
print("done")
PYEOF
code=$?
grep -E "^  (ok|FAIL)" "$TMP/probe.log"
grep -oE "^  (ok|FAIL)" "$TMP/probe.log" | tr -d ' ' > "$TMP/tally.probe"
if ! grep -q "^done" "$TMP/probe.log"; then bad "the probe stopped early (exit $code) :: $(tail -3 "$TMP/probe.log" | head -c 600)"; fi

checks=$(cat "$TMP"/tally.* | wc -l); fails=$(cat "$TMP"/tally.* | grep -c FAIL)
echo "$fails finding(s) in $checks checks"
[ "$fails" = 0 ]
