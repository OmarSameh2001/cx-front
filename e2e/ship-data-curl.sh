#!/usr/bin/env bash
# Ship review, area "data": plausible-but-hostile input on the core data flows
# (answers, text with NUL, huge numbers, list offsets, public submit, export
# injection, imports). One line per check; exits 1 on any finding.
#
#   cx-api must be running on $API (default :8000).
#   Usage: bash e2e/ship-data-curl.sh        (KEEP=1 keeps the fixture)
set -u
API="${API:-http://localhost:8000}"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
JAR="$(mktemp -d)"
PASSWORD='Password123!'
TAG=shipdata
IP="10.86.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
findings=0; checks=0

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
call() { # $1 method, $2 path, [$3 json file or literal] -> "body\nstatus"
  local args=(-s -b "$JAR/A" -X "$1" -w $'\n%{http_code}' -H "X-Forwarded-For: $IP")
  if [ $# -ge 3 ]; then
    printf '%s' "$3" > "$JAR/body.json"
    args+=(-H 'Content-Type: application/json' --data-binary "@$JAR/body.json")
  fi
  curl "${args[@]}" "$API$2"
}
code_of() { local out="$1"; echo "${out##*$'\n'}"; }
body_of() { local out="$1"; echo "${out%$'\n'*}"; }
# expects the status to be one of $1 (a regex like "^(400|422)$")
expect() { # $1 regex, $2 label, rest = call args
  local want="$1" label="$2"; shift 2
  local out; out="$(call "$@")"; local c; c="$(code_of "$out")"
  checks=$((checks+1))
  if [[ "$c" =~ $want ]]; then printf '  ok    %s %s\n' "$c" "$label"
  else findings=$((findings+1)); printf '  FOUND %s %s :: %s\n' "$c" "$label" "$(body_of "$out" | head -c 160)"; fi
}

cleanup() {
  [ "${KEEP:-0}" = 1 ] || "$PY" "$API_DIR/scripts.py" e2e:isolation --tag $TAG --remove >/dev/null 2>&1
  rm -rf "$JAR"
}
trap cleanup EXIT

FIX="$("$PY" "$API_DIR/scripts.py" e2e:isolation --tag $TAG 2>/dev/null | tail -1)" || exit 2
EMAIL="$(echo "$FIX" | js 'd.A.email')"
c="$(curl -s -o /dev/null -w '%{http_code}' -c "$JAR/A" -H "X-Forwarded-For: $IP" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login")"
[ "$c" = 200 ] || { echo "login failed: $c"; exit 2; }

echo "setup"
out="$(call POST /forms '{"name":"ship data","type":"questionnaire","submitter_type":["employee","customer"],"fields":[{"question":"=HYPERLINK(\"http://x\",\"t\")","type":"text","order":0,"is_required":true},{"question":"N","type":"number","order":1},{"question":"S","type":"scale","order":2}]}')"
[ "$(code_of "$out")" = 201 ] || { echo "form create failed: $out"; exit 2; }
FORM="$(body_of "$out" | js d.id)"; TOKEN="$(body_of "$out" | js d.public_token)"
T="$(body_of "$out" | js "d.fields.find(f=>f.order===0).id")"; N="$(body_of "$out" | js "d.fields.find(f=>f.order===1).id")"
S="$(body_of "$out" | js "d.fields.find(f=>f.order===2).id")"

start() { body_of "$(call POST /submissions/start "{\"form_id\":$FORM}")" | js "typeof d==='number'?d:d.id"; }
submit() { # $1 label, $2 regex, $3 answers json
  local sid; sid="$(start)"
  expect "$2" "submit: $1" POST "/submissions/$sid/submit" "{\"answers\":$3}"
}

echo "answers"
submit "ordinary" '^200$' "{\"$T\":\"hello\"}"
submit "arabic text" '^200$' "{\"$T\":\"نص عربي\"}"
submit "formula text kept as text" '^200$' "{\"$T\":\"=cmd|' /C calc'!A0\",\"$N\":-5}"
submit "required missing" '^422$' "{\"$N\":1}"
submit "text as a list" '^422$' "{\"$T\":[\"a\"]}"
submit "number as text" '^422$' "{\"$T\":\"x\",\"$N\":\"abc\"}"
submit "number 1e999" '^422$' "{\"$T\":\"x\",\"$N\":\"1e999\"}"
submit "scale as list" '^422$' "{\"$T\":\"x\",\"$S\":[1]}"
submit "unknown question ids" '^200$' "{\"$T\":\"x\",\"99999999\":\"y\"}"
# confirmed defects (each should be a 4xx, not a 5xx or a pass)
submit "number 10^400" '^422$' "{\"$T\":\"x\",\"$N\":1$(printf '0%.0s' $(seq 1 400))}"
submit "NUL in text" '^422$' "{\"$T\":\"a\\u0000b\"}"
submit "required text of only spaces" '^422$' "{\"$T\":\"   \"}"

echo "double submit"
sid="$(start)"; codes=""
for i in 1 2 3; do
  ( call POST "/submissions/$sid/submit" "{\"answers\":{\"$T\":\"x\"}}" | tail -1 | tr -d "\r" > "$JAR/dbl$i" ) &
done
wait
codes="$(for f in "$JAR"/dbl*; do cat "$f"; echo; done | sort | tr "\n" " ")"
checks=$((checks+1))
if [ "$codes" = " 200 409 409 " ] || [ "$codes" = "200 409 409 " ]; then printf '  ok    one submit wins (%s)\n' "$codes"
else findings=$((findings+1)); printf '  FOUND concurrent submit: %s\n' "$codes"; fi

echo "list parameters"
expect '^422$' "customers limit=0" GET "/customers?limit=0"
expect '^422$' "customers limit huge" GET "/customers?limit=100000000"
expect '^(200|422)$' "customers offset beyond bigint" GET "/customers?offset=99999999999999999999"
expect '^(200|422)$' "submissions offset beyond bigint" GET "/submissions?offset=99999999999999999999"
expect '^(200|422)$' "customers search with NUL" GET "/customers?search=%00"
expect '^(200|404|422)$' "form id beyond bigint" GET "/forms/99999999999999999999"

echo "NUL in names"
expect '^(201|422)$' "form name with NUL" POST /forms '{"name":"a\u0000b","type":"questionnaire","submitter_type":["employee"],"fields":[{"question":"Q","type":"text","order":0}]}'
expect '^(201|422)$' "customer with NUL" POST /customers '{"first_name":"a\u0000","last_name":"b","email":"nul-ship@example.com"}'

echo "public link"
pub() { # $1 label, $2 regex, $3 json
  local out; out="$(curl -s -w $'\n%{http_code}' -H "X-Forwarded-For: 10.87.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))" \
    -H 'Content-Type: application/json' -d "$3" "$API/public/forms/$TOKEN/submit")"
  local c; c="$(code_of "$out")"; checks=$((checks+1))
  if [[ "$c" =~ $2 ]]; then printf '  ok    %s public: %s\n' "$c" "$1"
  else findings=$((findings+1)); printf '  FOUND %s public: %s :: %s\n' "$c" "$1" "$(body_of "$out" | head -c 120)"; fi
}
R=$RANDOM$RANDOM
pub "ordinary" '^(200|201)$' "{\"answers\":{\"$T\":\"hi\"},\"customer\":{\"email\":\"p$R@example.com\",\"first_name\":\"a\",\"last_name\":\"b\"}}"
pub "name with NUL" '^(400|422)$' "{\"answers\":{\"$T\":\"hi\"},\"customer\":{\"email\":\"q$R@example.com\",\"first_name\":\"a\\u0000\",\"last_name\":\"b\"}}"
pub "number 10^400" '^(400|422)$' "{\"answers\":{\"$T\":\"hi\",\"$N\":1$(printf '0%.0s' $(seq 1 400))},\"customer\":{\"email\":\"r$R@example.com\",\"first_name\":\"a\",\"last_name\":\"b\"}}"

echo "export"
out="$(call POST /results/export "{\"form_id\":$FORM,\"format\":\"csv\"}")"; c="$(code_of "$out")"; checks=$((checks+1))
body="$(body_of "$out")"
if [ "$c" = 200 ] && echo "$body" | grep -q "'=HYPERLINK" && echo "$body" | grep -q "'=cmd|" && ! echo "$body" | grep -qE '(^|,)=cmd'; then
  echo "  ok    200 csv: formulas in headers and answers are neutralised"
else findings=$((findings+1)); echo "  FOUND csv export: $c, formula text not neutralised"; fi
printf '%s' "$body" | head -c 3 | od -An -tx1 | grep -q 'ef bb bf' && echo "  ok    csv starts with a UTF-8 BOM" || { findings=$((findings+1)); echo "  FOUND csv has no BOM"; }
checks=$((checks+1))
expect '^200$' "xlsx export" POST /results/export "{\"form_id\":$FORM,\"format\":\"xlsx\"}"
expect '^(404|422)$' "export of a form id beyond bigint" POST /results/export '{"form_id":1000000000000000000000000000000}'
expect '^422$' "export format pdf" POST /results/export "{\"form_id\":$FORM,\"format\":\"pdf\"}"

echo "import"
imp() { # $1 label, $2 regex, $3 file bytes (printf-able), kind customers
  printf '%b' "$3" > "$JAR/up.xlsx"
  local out; out="$(curl -s -b "$JAR/A" -H "X-Forwarded-For: $IP" -w $'\n%{http_code}' -F "file=@$JAR/up.xlsx" -F commit=false "$API/customers/import")"
  local c; c="$(code_of "$out")"; checks=$((checks+1))
  if [[ "$c" =~ $2 ]]; then printf '  ok    %s import: %s\n' "$c" "$1"
  else findings=$((findings+1)); printf '  FOUND %s import: %s :: %s\n' "$c" "$1" "$(body_of "$out" | head -c 120)"; fi
}
imp "csv text renamed .xlsx" '^422$' 'email,first_name\na@b.com,x\n'
imp "zip header, garbage body" '^422$' 'PK\x03\x04garbage'
imp "empty file" '^(400|422)$' ''

echo
echo "$checks checks, $findings finding(s)"
[ "$findings" = 0 ]
