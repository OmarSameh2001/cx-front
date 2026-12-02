#!/usr/bin/env bash
# E2.9 end to end with plain curl, against the real database: every question
# type answered and refused in English and Arabic, drafts, requests sent at
# the same moment, a timed exam that really runs out, versions, choices that
# hold commas, results and exports in both languages, and a second
# organisation that finds none of it.
#
#   cx-api must be running (python scripts.py dev) on $API (default :8000), on
#   the seeded database. Writes: 8 forms (archived at the end), about 25
#   submissions and as many customers in Acme, and the two-organisation
#   isolation fixture under its own name (removed at the end). Takes about
#   three minutes, half of it waiting for the exam's time to run out.
#   KEEP=1 keeps everything; SKIP_EXAM=1 skips the wait.
#   Usage: bash e2e/forms-e29-curl.sh
set -u
export PYTHONUTF8=1
API="${API:-http://localhost:8000}"
HERE="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$HERE/../../cx-api"
PY="${E2E_API_PYTHON:-$API_DIR/venv/Scripts/python.exe}"
[ -x "$PY" ] || PY="$API_DIR/venv/bin/python"
TMP="$(mktemp -d)"
# a path curl.exe and node.exe can open
WTMP="$TMP"; command -v cygpath >/dev/null && WTMP="$(cygpath -m "$TMP")"
PASSWORD='Password123!'
S="$(date +%s)"
IP="198.51.$((RANDOM % 250 + 1)).$((RANDOM % 250 + 1))"
LANGUAGE=en
fails=0; checks=0
FORMS=()

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
field() { echo "$BODY" | js "$1"; }
login() {
  local out; out="$(curl -s -c "$WTMP/$1" -H 'Content-Type: application/json' -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"$PASSWORD\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# call JAR METHOD PATH [JSON]: the body goes through a file, so Arabic arrives as written
call() {
  local jar="$1" method="$2" path="$3" args
  args=(-s -X "$method" -w $'\n%{http_code}' -H "Accept-Language: $LANGUAGE" -H "X-Forwarded-For: $IP")
  [ "$jar" != - ] && args+=(-b "$WTMP/$jar")
  if [ $# -ge 4 ]; then
    printf '%s' "$4" > "$TMP/body.json"
    args+=(-H 'Content-Type: application/json' --data-binary "@$WTMP/body.json")
  fi
  local out; out="$(curl "${args[@]}" "$API$path")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# together N JAR METHOD PATH JSON: N of the same request at once; CODES sorted
together() {
  local n="$1" jar="$2" method="$3" path="$4" i args
  printf '%s' "$5" > "$TMP/together.json"
  args=(-s -X "$method" -o /dev/null -w '%{http_code}\n' -H "X-Forwarded-For: $IP" -H 'Content-Type: application/json'
    --data-binary "@$WTMP/together.json")
  [ "$jar" != - ] && args+=(-b "$WTMP/$jar")
  for ((i = 0; i < n; i++)); do curl "${args[@]}" "$API$path" > "$TMP/together.$i" & done
  wait
  CODES="$(cat "$TMP"/together.[0-9]* | tr -d '\r' | sort | tr '\n' ' ')"; rm -f "$TMP"/together.[0-9]*
}
ok() { checks=$((checks+1)); printf '  ok    %s\n' "$1"; }
bad() { [ "${CODE:-}" = 000 ] && { echo "the API at $API stopped answering"; exit 2; }; checks=$((checks+1)); fails=$((fails+1)); printf '  FAIL  %s :: %s\n' "$1" "$(echo "${2:-$BODY}" | head -c 400)"; }
expect() { if [ "$CODE" = "$1" ]; then ok "$CODE $2"; else bad "$CODE (wanted $1) $2"; fi; }
truthy() { if [ "$(field "!!($1)")" = true ]; then ok "$2"; else bad "$2"; fi; }
error_is() { local got; got="$(field 'd.error')"; if [ "$got" = "$1" ]; then ok "$got $2"; else bad "$got (wanted $1) $2"; fi; }
same() { if [ "$1" = "$2" ]; then ok "$3"; else bad "$3" "got '$1', wanted '$2'"; fi; }
gone() { if [ "$CODE" = 404 ]; then ok "404 $1"; else checks=$((checks+1)); fails=$((fails+1)); printf '  LEAK  %s %s :: %s\n' "$CODE" "$1" "$(echo "$BODY" | head -c 300)"; fi; }
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE $BODY"; exit 2; }; }
make_form() { call admin POST /forms "$1"; need 201 "create a form"; FORM="$(field d.id)"; TOKEN="$(field d.public_token)"; FORMS+=("$FORM"); }
# nothing but Arabic (and formats): an Arabic reader gets no English
arabic_only() { if [ "$(field "!/[A-Za-z]{2,}/.test(String(d.detail).replace(/YYYY-MM-DD|HH:MM|UTC/g,''))")" = true ]; then ok "in Arabic: $1"; else bad "English left in it: $1"; fi; }

cleanup() {
  if [ -z "${KEEP:-}" ]; then
    for f in "${FORMS[@]}"; do
      call admin POST "/forms/$f/deactivate"
      call admin DELETE "/forms/$f/public-token"
      call admin PATCH "/forms/$f" '{"is_archived":true}'
    done
    (cd "$API_DIR" && "$PY" scripts.py e2e:isolation --remove --tag curl >/dev/null 2>&1)
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

login admin admin@acme.com; need 200 "admin signs in"
login agent agent@acme.com; need 200 "agent signs in"

# ── every question type, in both languages ───────────────────────────────────
# type, its settings, a right answer and wrong ones, built by node so the two
# forms differ only in their words
cat > "$TMP/types.js" <<'JS'
const lang = process.argv[2];
const w = (en, ar) => (lang === "ar" ? ar : en);
const A = w("Yes, always", "نعم, دائمًا"), B = w("No", "لا"), R1 = w("Staff", "الموظفون"), R2 = w("Place", "المكان");
module.exports = [
  ["single_choice", { options: [A, B] }, A, [w("Maybe", "ربما"), 5, [A]]],
  ["multi_choice", { options: [A, B] }, [A, B], [[A, A], [w("Maybe", "ربما")], 7]],
  ["dropdown", { options: [A, B] }, B, [w("Maybe", "ربما")]],
  ["boolean", {}, true, ["maybe", 2]],
  ["image_choice", { options: [A, B] }, A, [[A], w("Maybe", "ربما")]],
  ["image_choice", { options: [A, B], config: { multiple: true } }, [A, B], [[w("Maybe", "ربما")]]],
  ["scale", { config: { min: 0, max: 10, allow_na: true } }, "na", [11, -1, 2.5, "x"]],
  ["scale", { config: { min: 1, max: 5 } }, 5, [0, 6, "na"]],
  ["rating", { config: { levels: 7 } }, 7, [0, 8]],
  ["nps", {}, 0, [11, -1, 1.5]],
  ["slider", { config: { min: -10, max: 10, step: 5 } }, -10, [3, 11, "x"]],
  ["likert", { config: { rows: [R1, R2], columns: [B, A] } }, { [R1]: A, [R2]: B }, [{ [R1]: "?" }, { other: A }, "x"]],
  ["choice_grid", { config: { rows: [R1], columns: [A, B] } }, { [R1]: B }, [{ [R1]: [A] }]],
  ["checkbox_grid", { config: { rows: [R1], columns: [A, B] } }, { [R1]: [A, B] }, [{ [R1]: A }, { [R1]: [A, A] }]],
  ["text", {}, w("Lovely", "جميل"), [5, "x".repeat(5001)]],
  ["long_text", { config: { max_length: 20 } }, w("Short enough", "قصير"), ["x".repeat(21), {}]],
  ["email", {}, "a@example.com", ["a@", "x", 5]],
  ["phone_number", {}, lang === "ar" ? "٠١٠٠١٢٣٤٥٦٧" : "01001234567", ["abc", "1"]],
  ["number", { config: { min: 1, max: 9, integer_only: true } }, 9, [0, 10, 1.5, "x", true]],
  ["currency", { config: { currency: "EGP", max: 100 } }, 99.99, [-1, 100.01, 1.234]],
  ["date", {}, "2026-02-28", ["2026-02-30", "28/02/2026", 5]],
  ["time", {}, "00:00", ["24:00", "9:5", 5]],
];
if (process.argv[3] === "form") {
  const fields = module.exports.map(([type, more], order) => ({ question: `${w("Question", "سؤال")} ${order + 1}`, type, is_required: true, order, ...more }));
  for (const type of ["heading", "paragraph"]) fields.push({ question: w("A note", "ملاحظة"), type, order: fields.length });
  console.log(JSON.stringify({ name: `E2E curl ${w("types", "أنواع")} ${process.argv[4]}`, type: "questionnaire", submitter_type: ["customer", "employee"], settings: { language: lang, captcha: false }, fields }));
} else {
  const form = JSON.parse(require("fs").readFileSync(process.argv[4], "utf8"));
  const ids = form.fields.slice().sort((a, b) => a.order - b.order).map((f) => f.id);
  const right = Object.fromEntries(module.exports.map(([, , answer], i) => [ids[i], answer]));
  const who = { email: `e2e-types-${process.argv[5]}@example.com`, first_name: w("Nora", "نورا"), last_name: w("Types", "أنواع") };
  const out = [["right", { customer: who, answers: right }]];
  module.exports.forEach(([type, , , wrong], i) => {
    wrong.forEach((value) => out.push([`${type}: ${JSON.stringify(value).slice(0, 30)}`, { customer: who, answers: { ...right, [ids[i]]: value } }]));
    const without = { ...right };
    delete without[ids[i]];
    out.push([`${type}: missing`, { customer: who, answers: without }]);
  });
  // an answer to a heading, and to a question that isn't there, is dropped
  out.push(["stray", { customer: who, answers: { ...right, [ids[ids.length - 1]]: "x", 999999999: "x" } }]);
  require("fs").writeFileSync(process.argv[6], out.map(([name, body]) => JSON.stringify({ name, body }) + "\n").join(""));
  console.log(out.length);
}
JS

for lang in en ar; do
  LANGUAGE=$lang
  echo; echo "every question type ($lang)"
  make_form "$(node "$WTMP/types.js" $lang form "$S")"
  TYPES_FORM=$FORM; TYPES_TOKEN=$TOKEN
  echo "$BODY" > "$TMP/form-$lang.json"
  node "$WTMP/types.js" $lang cases "$WTMP/form-$lang.json" "$lang-$S" "$WTMP/cases-$lang.jsonl" > /dev/null
  n=0; wrong=0; leaked=0
  while IFS= read -r line; do
    n=$((n+1)); IP="198.51.$((n % 250 + 1)).$((RANDOM % 250 + 1))"
    name="$(echo "$line" | js d.name)"; body="$(echo "$line" | js 'JSON.stringify({...d.body, customer:{...d.body.customer, email:d.body.customer.email.replace("@", "-'"$n"'@")}})')"
    call - POST "/public/forms/$TYPES_TOKEN/submit" "$body"
    case "$name" in
      right) expect 201 "every type's right answer"; FIRST="$(field d.submission_id)" ;;
      stray) expect 201 "answers to headings and unknown questions are dropped"; STRAY="$(field d.submission_id)" ;;
      *) if [ "$CODE" != 422 ]; then wrong=$((wrong+1)); bad "$CODE (wanted 422) $name"; fi
         if [ "$lang" = ar ] && [ "$(field "/[A-Za-z]{2,}/.test(String(d.detail).replace(/YYYY-MM-DD|HH:MM/g,''))")" = true ]; then leaked=$((leaked+1)); bad "English in Arabic: $name"; fi ;;
    esac
  done < "$TMP/cases-$lang.jsonl"
  same "$wrong" 0 "$((n-2)) wrong or missing answers refused"
  [ $lang = ar ] && same "$leaked" 0 "each of them in Arabic"
  call admin GET "/submissions/$FIRST/detail"
  truthy "Object.keys(d.answers).length===22" "all 22 answers are stored"
  [ $lang = ar ] && truthy "Object.values(d.answers).includes('01001234567')" "Arabic digits are stored as 0-9"
  call admin GET "/submissions/$STRAY/detail"
  truthy "Object.keys(d.answers).length===22" "and nothing else is"
  call admin POST /results/summary "{\"form_id\":$TYPES_FORM}"; expect 200 "the summary"
  truthy "d.questions.length===22 && d.questions.every(q=>q.answered===2)" "every question is summarised"
  for format in csv xlsx; do
    printf '{"form_id":%s,"format":"%s"}' "$TYPES_FORM" "$format" > "$TMP/export.json"
    size="$(curl -s -b "$WTMP/admin" -H "Accept-Language: $lang" -H 'Content-Type: application/json' --data-binary "@$WTMP/export.json" -o "$WTMP/export.$format" -w '%{http_code} %{size_download}' -X POST "$API/results/export")"
    same "${size%% *}" 200 "the $format export"
  done
  heads="$(head -1 "$TMP/export.csv")"
  if [ $lang = ar ]; then case "$heads" in *الحالة*سؤال*) ok "its headings are Arabic" ;; *) bad "its headings are Arabic" "$heads" ;; esac; fi

  echo; echo "an employee's draft ($lang)"
  call agent POST /submissions/start "{\"form_id\":$TYPES_FORM}"; expect 201 "starts"; DRAFT="$(field d.id)"
  q() { js "d.fields.slice().sort((a,b)=>a.order-b.order)[$1].id" < "$TMP/form-$lang.json"; }
  NUMBER="$(q 18)"; MAIL="$(q 16)"; DROP="$(q 2)"
  call agent PATCH "/submissions/$DRAFT/draft" "{\"answers\":{\"$NUMBER\":99,\"$MAIL\":\"half@\"}}"; expect 200 "half-typed answers are saved"
  call agent GET "/submissions/$DRAFT/form"; truthy "d.answers['$NUMBER']===99 && d.answers['$MAIL']==='half@'" "and come back"
  truthy "!JSON.stringify(d).includes('right_answer') && !JSON.stringify(d).includes('score_weight')" "without the answer key"
  call agent PATCH "/submissions/$DRAFT/draft" "{\"answers\":{\"$NUMBER\":null}}"
  call agent GET "/submissions/$DRAFT/form"; truthy "!('$NUMBER' in d.answers) && d.answers['$MAIL']==='half@'" "a cleared answer is gone"
  call agent POST "/submissions/$DRAFT/submit" '{"answers":{}}'; expect 422 "can't be handed in like that"
  [ $lang = ar ] && arabic_only "why not"
  call agent DELETE "/submissions/$DRAFT"; expect 204 "the draft is thrown away"
done
LANGUAGE=en; IP="198.51.7.$((RANDOM % 250 + 1))"

# ── at the same moment ───────────────────────────────────────────────────────
echo; echo "sent at the same moment"
make_form "{\"name\":\"E2E curl once $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\",\"employee\"],\"settings\":{\"one_response_per_person\":true,\"captcha\":false,\"allow_resume\":true},\"fields\":[{\"question\":\"Q\",\"type\":\"single_choice\",\"options\":[\"A\",\"B\"],\"is_required\":true,\"order\":0}]}"
ONCE=$FORM; ONCE_TOKEN=$TOKEN; Q="$(field 'd.fields[0].id')"
WHO="{\"email\":\"e2e-once-$S@example.com\",\"first_name\":\"On\",\"last_name\":\"Ce\"}"
together 6 - POST "/public/forms/$ONCE_TOKEN/submit" "{\"customer\":$WHO,\"answers\":{\"$Q\":\"A\"}}"
same "$CODES" "201 409 409 409 409 409 " "six responses by one new customer: one is taken"
call admin GET "/submissions?form_id=$ONCE"; truthy "d.total===1" "and one is stored"
LANGUAGE=ar; call - POST "/public/forms/$ONCE_TOKEN/submit" "{\"customer\":$WHO,\"answers\":{\"$Q\":\"A\"}}"; expect 409 "a seventh"; arabic_only "already answered"; LANGUAGE=en
call - POST "/public/forms/$ONCE_TOKEN/drafts" "{\"answers\":{\"$Q\":\"A\"}}"; expect 201 "a saved draft"; RESUME="$(field d.resume_token)"
together 4 - POST "/public/forms/$ONCE_TOKEN/submit" "{\"customer\":{\"email\":\"e2e-resume-$S@example.com\",\"first_name\":\"R\",\"last_name\":\"S\"},\"answers\":{\"$Q\":\"B\"},\"resume_token\":\"$RESUME\"}"
same "$CODES" "201 409 409 409 " "four sends of one draft: one is taken"
together 5 agent POST /submissions/start "{\"form_id\":$ONCE}"
same "$CODES" "201 201 201 201 201 " "five tabs start the form"
call agent GET "/submissions/mine?form_id=$ONCE"; truthy "d.total===1" "and share one attempt"; ATTEMPT="$(field 'd.items[0].id')"
together 4 agent POST "/submissions/$ATTEMPT/submit" "{\"answers\":{\"$Q\":\"B\"}}"
same "$CODES" "200 409 409 409 " "four hand it in: one does"
call admin POST /results/query "{\"form_id\":$ONCE,\"group_by\":[\"value\"],\"measures\":[\"count\"]}"
truthy "d.rows.reduce((n,r)=>n+r.count,0)===3" "the results count each response once"

# ── versions and the answer key ──────────────────────────────────────────────
echo; echo "versions, choices with commas, and a regrade's answer key"
make_form "{\"name\":\"E2E curl key $S\",\"type\":\"questionnaire\",\"submitter_type\":[\"customer\"],\"settings\":{\"captcha\":false},\"scoring\":{\"enabled\":true,\"pass_mark\":50},\"sections\":[{\"id\":1,\"title\":\"One\",\"order\":0},{\"id\":2,\"title\":\"Two\",\"order\":1}],\"fields\":[{\"question\":\"Pick\",\"type\":\"multi_choice\",\"options\":[\"Yes, always\",\"No\",\"Maybe, sometimes\"],\"right_answer\":\"Yes, always,Maybe, sometimes\",\"score_weight\":1,\"section_id\":1,\"order\":0},{\"question\":\"Stars\",\"type\":\"rating\",\"score_weight\":1,\"section_id\":2,\"order\":0}]}"
KEY=$FORM; KEY_TOKEN=$TOKEN; echo "$BODY" > "$TMP/key.json"
PICK="$(field 'd.fields.find(f=>f.question==="Pick").id')"; STARS="$(field 'd.fields.find(f=>f.question==="Stars").id')"
call - POST "/public/forms/$KEY_TOKEN/submit" "{\"customer\":{\"email\":\"e2e-key-$S@example.com\",\"first_name\":\"K\",\"last_name\":\"Y\"},\"answers\":{\"$PICK\":[\"Maybe, sometimes\",\"Yes, always\"],\"$STARS\":5}}"; expect 201 "a response"; SCORED="$(field d.submission_id)"
call admin GET "/submissions/$SCORED/detail"; truthy "d.score===100 && d.scores.passed===true" "both choices right, whatever their order: 100"
truthy "d.sections.map(s=>s.title).join()==='One,Two' && d.fields.map(f=>f.question).join()==='Pick,Stars'" "section by section, with the sections' names"
call admin PATCH "/forms/$KEY" "$(js 'JSON.stringify({sections:d.sections,fields:d.fields.map(f=>({...f,question:f.question==="Stars"?"Stars again":f.question}))})' < "$TMP/key.json")"; expect 200 "an edit while it is on and answered"
truthy "d.has_unpublished_changes && d.current_version.number===1" "waits in the draft"
call - GET "/public/forms/$KEY_TOKEN"; truthy "d.fields.some(f=>f.question==='Stars') && !d.fields.some(f=>f.question==='Stars again')" "respondents still get version 1"
call admin POST "/forms/$KEY/publish"; expect 200 "published"
call admin GET "/forms/$KEY/versions"; truthy "d.length===2 && d[0].number===2 && d[1].submission_count===1" "two versions, the response on the first"
call admin GET "/submissions/$SCORED/detail"; truthy "d.fields.some(f=>f.question==='Stars')" "which it keeps showing"
call admin POST "/forms/$KEY/versions/1/restore"; expect 200 "version 1 back as the draft"
call admin PATCH "/forms/$KEY" '{"type":"exam"}'; expect 409 "a published form keeps its type"

# ── a form's dates ───────────────────────────────────────────────────────────
echo; echo "closed, and said so"
call admin PATCH "/forms/$KEY" '{"settings":{"closes_at":"2026-01-02T03:04:00Z"}}'; expect 200 "closed on a date"
LANGUAGE=ar; call - POST "/public/forms/$KEY_TOKEN/submit" '{"answers":{}}'; expect 409 "no more responses"; arabic_only "with the date"
truthy "d.detail.includes('2026-01-02 03:04 UTC')" "that a person can read"; LANGUAGE=en
call - GET "/public/forms/$KEY_TOKEN"; truthy "d.availability==='closed' && d.fields.length===0" "and no questions are served"
call admin PATCH "/forms/$KEY" '{"settings":{"closes_at":null}}'

# ── a timed exam that really runs out ────────────────────────────────────────
if [ -z "${SKIP_EXAM:-}" ]; then
  echo; echo "an exam whose time runs out (about 95 seconds)"
  make_form "{\"name\":\"E2E curl exam $S\",\"type\":\"exam\",\"submitter_type\":[\"employee\"],\"settings\":{\"time_limit_minutes\":1,\"max_attempts\":1},\"fields\":[{\"question\":\"Q\",\"type\":\"boolean\",\"right_answer\":\"true\",\"score_weight\":1,\"order\":0}]}"
  EXAM=$FORM; EQ="$(field 'd.fields[0].id')"
  call agent POST /submissions/start "{\"form_id\":$EXAM}"; expect 201 "started"; TIMED="$(field d.id)"
  call agent PATCH "/submissions/$TIMED/draft" "{\"answers\":{\"$EQ\":\"true\"}}"; expect 200 "an answer is saved"
  sleep 95
  call agent POST "/submissions/$TIMED/submit" "{\"answers\":{\"$EQ\":\"true\"}}"; expect 409 "too late, past the grace"; error_is submissions.expired ""
  call agent GET "/submissions/$TIMED"; truthy "d.status==='expired'" "it is marked expired"
  call agent POST /submissions/start "{\"form_id\":$EXAM}"; expect 409 "letting it run out buys no other attempt"; error_is submissions.attempts_used ""
  LANGUAGE=ar; call agent POST /submissions/start "{\"form_id\":$EXAM}"; arabic_only "no attempts left"; LANGUAGE=en
  call agent GET "/forms/assigned-to-me?limit=100"; truthy "(i=>i.can_start===false && i.attempts_used===1 && i.my_status==='expired')(d.items.find(f=>f.id===$EXAM))" "my forms say so"
fi

# ── another organisation ─────────────────────────────────────────────────────
echo; echo "another organisation"
FIX="$(cd "$API_DIR" && "$PY" scripts.py e2e:isolation --tag curl | tail -1)"
B_EMAIL="$(echo "$FIX" | js d.B.email)"; A_EMAIL="$(echo "$FIX" | js d.A.email)"
login other "$B_EMAIL"; need 200 "B signs in"
login owner "$A_EMAIL"; need 200 "A signs in"
F="/forms/$KEY"
for c in "GET $F" "PATCH $F" "DELETE $F" "POST $F/duplicate" "POST $F/publish" "POST $F/activate" "POST $F/deactivate" "POST $F/regrade" \
         "POST $F/reveal-results" "POST $F/public-token" "DELETE $F/public-token" "POST $F/prefill-links" "GET $F/versions" "GET $F/versions/1" \
         "GET $F/versions/2/diff" "POST $F/versions/1/restore" "GET $F/customer-assignments" "POST $F/customer-assignments/invitations" \
         "GET /results/forms/$KEY/filter-options" "GET /submissions/$SCORED" "GET /submissions/$SCORED/detail" "GET /submissions/$SCORED/form" \
         "PATCH /submissions/$SCORED/draft" "POST /submissions/$SCORED/submit" "POST /submissions/$SCORED/edit" "PUT /submissions/$SCORED/grading" \
         "POST /submissions/$SCORED/reveal" "DELETE /submissions/$SCORED" "GET /submissions/$ATTEMPT" "GET /audit/records/form/$KEY"; do
  data='{"name":"Hacked","answers":{},"questions":{},"override":null}'
  case "$c" in *prefill-links*) data='{}' ;; *invitations*) data='{}' ;; *grading*) data='{"questions":{},"override":null}' ;; esac
  call other "${c%% *}" "${c#* }" "$data"; gone "$c"
done
for kind in overview summary export query; do
  call other POST "/results/$kind" "{\"form_id\":$KEY$([ $kind = export ] && echo ',"format":"csv"')}"; gone "POST /results/$kind"
done
call other POST /submissions/start "{\"form_id\":$ONCE}"; gone "POST /submissions/start"
call other POST "$F/customer-assignments" '{"customer_ids":[1]}'; gone "POST $F/customer-assignments"
call other GET "/submissions?form_id=$KEY"; truthy "d.total===0" "their list of our responses is empty"
call other GET "/forms?name=$S"; truthy "d.total===0" "their forms don't have ours"
call other GET "/customers?search=e2e-key-$S"; truthy "d.total===0" "their customers don't have ours"
call other POST /results/query '{"group_by":["form_id"],"measures":["count"]}'; truthy "d.rows.length===0" "their results are empty"
call owner GET "/forms/$KEY"; gone "and A can't either"
call admin GET "$F"; truthy "d.is_active===true && d.public_token && d.name.includes('E2E curl key')" "ours is as it was"
call admin GET "/submissions/$SCORED/detail"; truthy "d.score===100 && d.status==='submitted'" "and so is the response"

echo
echo "$checks checks, $fails failed"
[ "$fails" = 0 ]
