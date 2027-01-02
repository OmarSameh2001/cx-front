#!/usr/bin/env bash
# The findings of the E4.1-E4.5 reviews with plain curl, against the real
# database and an API signed in as cx_app and cx_system.
#   heavy    exports, imports, checks and simulations: a few at once, the rest
#            refused at once, and meanwhile another organisation is answered
#   order    the audit log of an anonymous response: no time by place, id,
#            cursor or filter
#   flows    what a sub-workflow may hold, and how many one response may start
#   limits   delegations a minute
# Each with the attacks: as B, without the permission, and signed out.
#
# Writes: the two organisations of the isolation fixture (tag m4find) and
# everything in them, removed at the end (KEEP=1 keeps them). Only the audit log
# keeps its entries. Needs what workflow-deadlines-lib.sh needs. Ports: $PORT
# (8066), $PORT2 (8067), $MOCK_TEAMS_PORT (9433).
#   Usage: bash e2e/m4-findings-curl.sh    one line per check; exits 1 on any finding
#          bash e2e/m4-findings-curl.sh remove A_ORG B_ORG    after a KEEP=1 run
set -u
PORT="${PORT:-8066}"
PORT2="${PORT2:-8067}"
TPORT="${MOCK_TEAMS_PORT:-9433}"
SELF=m4-findings-curl.sh TAG="${TAG:-m4find}" NET="${NET:-246}" SLACK="" PHONES=""
export DELEGATIONS_PER_MINUTE=3 LOGINS_PER_MINUTE_PER_IP=1000
# shellcheck source=workflow-deadlines-lib.sh
. "$(cd "$(dirname "$0")" && pwd)/workflow-deadlines-lib.sh" || exit 2

count() { cat "$TMP/$2".code.* | grep -c "^$1" || true; }
# flood N NAME curl-args...: N of the same request at once, each one's code in
# a file of its own (on Windows they would write over each other in one)
flood() {
  local n="$1" name="$2" i; shift 2
  for i in $(seq 1 "$n"); do
    curl -s -o "$TMP/$name.$i" -w '%{http_code}\n' --max-time 120 -b "$TMP/A" -H "X-Forwarded-For: $IP" "$@" > "$TMP/$name.code.$i" &
    FLOOD+=($!)
  done
}
timed() { # timed JAR PATH: CODE, and SECONDS it took
  local out; out="$(curl -s -o /dev/null -w '%{http_code} %{time_total}' --max-time 120 -b "$TMP/$1" -H "X-Forwarded-For: $IP" "$API$2")"
  CODE="${out% *}"; TOOK="${out#* }"
}
under() { if awk "BEGIN{exit !($1 < $2)}"; then pass "$3 ($1 s)"; else bad "$3: $1 s, wanted under $2"; fi; }

echo "fixture: a table of 4,000 rows, an anonymous response, somebody without permissions"
SEED="$(api_py - "$A_ORG" "$A_UNIT" "$(echo "$FIX" | js d.A.employee_id)" "$PASSWORD" <<'PYEOF' 2>"$TMP/seed.log" | tail -1 | tr -d '\r'
import json, sys
from sqlalchemy import text
import models  # noqa: F401
from db import system_session
org, unit, admin = (int(a) for a in sys.argv[1:4])
with system_session() as db:
    one = lambda sql, **k: db.execute(text(sql), {"org": org, "unit": unit, "admin": admin, **k}).scalar()
    columns = [{"key": f"c{i}", "label": f"c{i}", "type": "number", "required": False} for i in range(50)]
    table = one("insert into data_tables(organisation_id,name,definition) values(:org,'Big',cast(:d as jsonb)) returning id",
                d=json.dumps({"schema": "table/1.0", "columns": columns, "access": {"read": [], "write": []}}))
    one("""with made as (insert into data_table_rows(organisation_id,table_id,data) select :org,:t,
           (select jsonb_object_agg('c'||c, g*100+c) from generate_series(0,49) c) from generate_series(1,4000) g returning 1)
           select count(*) from made""", t=table)
    role = one("insert into roles(name,is_system,organisation_id) values('Nothing',false,:org) returning id")
    form = one("insert into forms(name,type,is_active,is_archived,submitter_type,organisation_id,settings) values('Anon','questionnaire',"
               "true,false,'{employee}',:org,cast(:s as jsonb)) returning id", s='{"anonymous": true}')
    response = one("insert into submissions(form_id,organisation_id,user_id,status,submitted_at,answers,attempt_number) "
                   "values(:f,:org,:admin,'submitted',now(),'{}',1) returning id", f=form)
    flow = one("insert into workflows(organisation_id,name,status,draft) values(:org,'Knew','retired','{}') returning id")
    version = one("insert into workflow_versions(workflow_id,number,document) values(:w,1,'{\"nodes\": [], \"edges\": []}') returning id", w=flow)
    run = one("insert into workflow_instances(organisation_id,workflow_id,version_id,submission_id,requester_id,current_node_id,status) "
              "values(:org,:w,:v,:s,:admin,'e','completed') returning id", w=flow, v=version, s=response)
    ids = []
    for at, kind, about, data in ((8, "unit", unit, None), (9, "workflow_instance", run, {"submission_id": response, "workflow_id": flow, "step": 1}), (10, "unit", unit, None)):
        ids.append(one("insert into audit_events(organisation_id,occurred_at,severity,action,entity_type,entity_id,data) values(:org,"
                       "date_trunc('day', now(), 'UTC') - interval '2 days' + make_interval(hours => :at, mins => 17),2,:a,:k,:e,cast(:d as jsonb)) returning id",
                       at=at, a="workflow.step" if data else "unit.updated", k=kind, e=about, d=json.dumps(data) if data else None))
    db.commit()
    print(json.dumps({"table": table, "role": role, "run": run, "hidden": ids[1], "around": [ids[2], ids[0]]}))
PYEOF
)"
TABLE="$(echo "$SEED" | js d.table 2>/dev/null)"; [[ "$TABLE" =~ ^[0-9]+$ ]] || stop "the seed :: $(tail -3 "$TMP/seed.log")"
HIDDEN="$(echo "$SEED" | js d.hidden)"; RUN="$(echo "$SEED" | js d.run)"
call A POST /employees "{\"first_name\":\"No\",\"last_name\":\"Body\",\"email\":\"nobody@e2e-$TAG.com\",\"username\":\"nobody-$TAG\",\"password\":\"$PASSWORD\",\"unit_id\":$A_UNIT,\"role_id\":$(echo "$SEED" | js d.role)}"
need 201 "an employee without permissions"; NOBODY="$(get d.id)"
login nobody "nobody@e2e-$TAG.com"; need 200 "they sign in"

echo "heavy"
for _ in 1 2 3; do timed B /business-calendar; echo "  B alone: $TOOK s"; done
FLOOD=(); flood 9 exports "$API/data-tables/$TABLE/export"; flood 6 audits "$API/audit/export"; sleep 0.7
timed B /business-calendar; same "$CODE" 200 "B is answered during A's 15 exports"; under "$TOOK" 4 "  and soon"
wait "${FLOOD[@]}"
OKS=$(( $(count 200 exports) + $(count 200 audits) )); BUSY=$(( $(count 503 exports) + $(count 503 audits) ))
same "$((OKS + BUSY))" 15 "each of them is a file or refused as busy"
if [ "$OKS" -ge 1 ] && [ "$BUSY" -ge 5 ]; then pass "$OKS made, $BUSY refused"; else bad "$OKS made, $BUSY refused"; fi
grep -lq '"common.busy"' "$TMP"/exports.? "$TMP"/audits.? && pass "busy says so" || bad "no common.busy"
call A GET "/data-tables/$TABLE/export" "" -o "$TMP/one.xlsx"; same "$(head -c2 "$TMP/one.xlsx")" PK "afterwards an export works again"
call A GET "/audit/events?actions=data_table.exported&limit=5"; truthy "d.items.length>0&&d.items[0].data.rows===4000" "the log has each export, with its rows"
for who in "B 404" "nobody 403" "- 401"; do set -- $who; call "$1" GET "/data-tables/$TABLE/export"; expect "$2" "A's table exported as $1"; done
for who in "nobody 403" "- 401"; do set -- $who; call "$1" GET /audit/export; expect "$2" "the log exported as $1"; done
call B GET /audit/export "" -o "$TMP/b.csv"; if grep -q "data_table" "$TMP/b.csv"; then bad "B's file has A's entries"; else pass "B's file of the log has nothing of A"; fi

api_py - "$TMP/rows.xlsx" <<'PYEOF'
import sys
from openpyxl import Workbook
book = Workbook(write_only=True); sheet = book.create_sheet("data"); sheet.append([f"c{i}" for i in range(50)])
for r in range(1500): sheet.append([r * 100 + i for i in range(50)])
book.save(sys.argv[1])
PYEOF
FLOOD=(); flood 15 imports -F "file=@$(cygpath -m "$TMP/rows.xlsx" 2>/dev/null || echo "$TMP/rows.xlsx")" -F commit=false "$API/data-tables/$TABLE/import"; sleep 0.5
timed B /business-calendar; same "$CODE" 200 "B is answered during A's 15 previews"; under "$TOOK" 4 "  and soon"
wait "${FLOOD[@]}"; same "$(( $(count 200 imports) + $(count 503 imports) ))" 15 "each is a preview or refused ($(count 503 imports) refused)"

draft() { # draft JAR NAME DOCUMENT: WID and ETAG
  call "$1" POST /workflows "{\"name\":\"$2\",\"document\":$3}"; need 201 "a draft of $2"; WID="$(get d.id)"; ETAG="$(get d.draft_etag)"
}
BIG="$(node -e 'const r={"==":[{"+":Array(900).fill(1)},1]};console.log(JSON.stringify({nodes:[{id:"t",type:"trigger",config:{events:[]}},{id:"c",type:"condition",config:{branches:Array.from({length:20},(_,i)=>({id:"b"+i,when:r}))}},{id:"e",type:"end"}],edges:[{id:"x",source:"t",target:"c"},{id:"y",source:"c",port:"default",target:"c"}]}))')"
draft A "Loops" "$BIG"; LOOP=$WID
FLOOD=(); flood 5 sims -X POST -H 'Content-Type: application/json' -d '{}' "$API/workflows/$LOOP/simulate"; sleep 0.5
timed B /business-calendar; same "$CODE" 200 "B is answered during A's 5 simulations"; under "$TOOK" 4 "  and soon"
wait "${FLOOD[@]}"; same "$(count 200 sims) $(count 503 sims)" "1 4" "one runs, four are refused"
call A POST "/workflows/$LOOP/simulate" "{}"; expect 200 "the loop alone"; truthy "['simulate_too_slow','simulate_too_long'].includes(d.stopped.code)" "  is ended"
under "$(curl -s -o /dev/null -w '%{time_total}' -X POST -b "$TMP/A" -H 'Content-Type: application/json' -d '{}' "$API/workflows/$LOOP/simulate")" 6 "  in time"
for who in "B 404" "nobody 403" "- 401"; do set -- $who
  call "$1" POST "/workflows/$LOOP/simulate" "{}"; expect "$2" "A's workflow simulated as $1"
  call "$1" POST "/workflows/$LOOP/check"; expect "$2" "A's workflow checked as $1"
done

echo "order"
call A GET "/audit/events?limit=200"; expect 200 "the log"; truthy "d.items.every(e=>e.id!==$HIDDEN)" "the entry's own id isn't told"
truthy "(()=>{const h=d.items.filter(e=>e.entity_id===$RUN&&e.entity_type==='workflow_instance');return h.length===1&&h[0].id<0&&/T00:00:00/.test(h[0].occurred_at)&&h[0].correlation_id===null})()" "it says only its day"
truthy "(()=>{const day=d.items.find(e=>e.id<0).occurred_at.slice(0,10);const same=d.items.filter(e=>e.occurred_at.startsWith(day));return same.length===3&&same[2].id<0})()" "and stands after the others of that day"
WHOLE="$(get "JSON.stringify(d.items.map(e=>e.id))")"
for size in 1 3; do
  GOT="$(CUR=""; ALL="["; for _ in $(seq 1 400); do call A GET "/audit/events?limit=$size${CUR:+&cursor=$CUR}"; ALL+="$(get "d.items.map(e=>e.id).join(',')"),"; CUR="$(get "d.next_cursor??''")"; [ -n "$CUR" ] || break; done; echo "${ALL%,}]")"
  same "$(echo "$GOT" | js "JSON.stringify(d)")" "$WHOLE" "pages of $size miss and repeat nothing"
done
GUESS="$(printf %s "$HIDDEN" | base64 | tr -d '=\n' | tr '+/' '-_')"
call A GET "/audit/events?cursor=$GUESS"; refused 422 audit.invalid_cursor "a cursor made of its real id"
B_ONE="$(echo "$SEED" | js 'd.around[0]')"; call B GET "/audit/events?cursor=$(printf %s "$B_ONE" | base64 | tr -d '=\n' | tr '+/' '-_')"; refused 422 audit.invalid_cursor "B with an id of A's"
call A GET "/audit/export" "" -o "$TMP/a.csv"; if grep -qE "(^|[^0-9])$HIDDEN," "$TMP/a.csv"; then bad "the file has its real id"; else pass "nor does the file have its real id"; fi
call A GET "/audit/records/workflow_instance/$RUN"; expect 200 "the run's own history"; truthy "d.items.length===1&&d.items[0].id<0" "  says no more"
call B GET "/audit/records/workflow_instance/$RUN"; expect 404 "its history as B"
call A GET "/workflow-instances?limit=10"; expect 200 "the runs, in the order that is told"

echo "flows"
SUBDOC='{"nodes":[{"id":"t","type":"trigger","config":{"events":[],"filter":{"==":[1,2]},"fields":{"total":{"+":[3,4]}}}},{"id":"e","type":"end"}],"edges":[{"id":"x","source":"t","target":"e"}]}'
draft A "Child" "$SUBDOC"
call A POST "/workflows/$WID/publish" "" -H "If-Match: $ETAG"; expect 422 "a child with a condition and fields of its own"
truthy "['filter_in_sub','fields_in_sub'].every(c=>d.detail.some(i=>i.code==='workflow_checks.'+c))" "  is told of both"
chain() { # chain NAME CHILD TIMES: one that starts CHILD so many times
  draft A "$1" "$(node -e 'const [c,n]=process.argv.slice(1).map(Number);const s=Array.from({length:n},(_,i)=>({id:"s"+i,type:"sub_workflow",config:{workflow_id:c}}));const a=[{id:"t",type:"trigger",config:{events:[]}},...s,{id:"e",type:"end"}];console.log(JSON.stringify({nodes:a,edges:a.slice(1).map((x,i)=>({id:"x"+i,source:a[i].id,target:x.id}))}))' "$2" "$3")"
  call A POST "/workflows/$WID/publish" "" -H "If-Match: $ETAG"
}
draft A "Leaf" '{"nodes":[{"id":"t","type":"trigger","config":{"events":[]}},{"id":"e","type":"end"}],"edges":[{"id":"x","source":"t","target":"e"}]}'; LEAF=$WID
call A POST "/workflows/$LEAF/publish" "" -H "If-Match: $ETAG"; expect 200 "a plain child"
chain Ten "$LEAF" 10; expect 200 "one that starts 10"; TEN=$WID
chain Many "$TEN" 19; expect 422 "one that would start 209"; truthy "d.detail.some(i=>i.code==='workflow_checks.workflow_too_many')" "  is told why"
chain Most "$TEN" 18; expect 200 "one that starts 198"

echo "limits"
SOON="$(node -e "console.log(new Date(Date.now()+864e5).toISOString())")"
for n in 1 2 3; do call nobody POST /delegations "{\"delegate_id\":$NOBODY,\"ends_at\":\"$SOON\"}"; done; expect 422 "three that are refused count too"
call nobody POST /delegations "{\"delegate_id\":$NOBODY,\"ends_at\":\"$SOON\"}"; refused 429 rate_limited "the fourth within a minute"
call B POST /delegations "{\"delegate_id\":$NOBODY,\"ends_at\":\"$SOON\"}"; refused 422 delegations.delegate_invalid "B has their own limit, and can't name A's people"
call - POST /delegations "{}"; expect 401 "signed out"

FAILS=$(cat "$TMP"/tally.* 2>/dev/null | grep -c FAIL); echo "$(cat "$TMP"/tally.* | grep -c ok) ok, $FAILS failed"
[ "$FAILS" = 0 ]
