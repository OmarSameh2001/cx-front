#!/usr/bin/env bash
# E1.10 / E1.11 end to end with plain curl, against the real database:
# signing in with Google and Microsoft (through e2e/mock-oidc.mjs, which
# checks PKCE, secrets and one-use codes like the real ones), every way the
# flow must refuse, linking from the profile, organisation sign-in settings,
# password sign-in limits, and errors in Arabic.
#
#   1. node e2e/mock-oidc.mjs                       (mock provider on :9400)
#   2. cx-api running on $API (default :8000) with migration c1d2e3f4a5b6,
#      on the seeded database, started with:
#        SSO_ALLOW_INSECURE_URLS=true
#        GOOGLE_CLIENT_ID=mock-google GOOGLE_CLIENT_SECRET=mock-secret
#        GOOGLE_DISCOVERY_URL=http://localhost:9400/google/.well-known/openid-configuration
#        MICROSOFT_CLIENT_ID=mock-microsoft MICROSOFT_CLIENT_SECRET=mock-secret
#        MICROSOFT_DISCOVERY_URL=http://localhost:9400/microsoft/common/v2.0/.well-known/openid-configuration
#   Usage: bash e2e/sso-i18n-curl.sh
set -u
API="${API:-http://localhost:8000}"
APP="${APP:-http://localhost:3000}"
TMP="$(mktemp -d)"
PASSWORD='Password123!'
fails=0; checks=0
STAMP=$(date +%s)

js() { node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log($1)"; }
login() { # login JAR EMAIL [PASSWORD] -> $CODE $BODY
  local out; out="$(curl -s -c "$TMP/$1" -H 'Content-Type: application/json' -w $'\n%{http_code}' \
    -d "{\"email\":\"$2\",\"password\":\"${3:-$PASSWORD}\"}" "$API/auth/employee/login")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
call() { # call JAR METHOD PATH [JSON] [extra curl args...] -> $CODE $BODY
  local jar="$1" method="$2" path="$3"; shift 3
  local args=(-s -X "$method" -w $'\n%{http_code}' "$API$path")
  [ "$jar" != - ] && args+=(-b "$TMP/$jar" -c "$TMP/$jar")
  if [ $# -ge 1 ] && [ -n "$1" ]; then args+=(-H 'Content-Type: application/json' -d "$1"); fi
  [ $# -ge 1 ] && shift
  local out; out="$(curl "${args[@]}" "$@")"
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"
}
# get JAR URL -> $CODE $LOC (redirects are not followed)
get() {
  local out; out="$(curl -s -o /dev/null -b "$TMP/$1" -c "$TMP/$1" -w '%{http_code} %{redirect_url}' "$2")"
  CODE="${out%% *}"; LOC="${out#* }"
}
expect() {
  checks=$((checks+1))
  if [ "$CODE" = "$1" ]; then printf '  ok    %s %s\n' "$CODE" "$2"
  else fails=$((fails+1)); printf '  FAIL  %s (wanted %s) %s :: %s\n' "$CODE" "$1" "$2" "$(echo "${BODY:-$LOC}" | head -c 300)"; fi
}
truthy() {
  checks=$((checks+1))
  if [ "$(echo "$BODY" | js "!!($1)")" = true ]; then printf '  ok    %s\n' "$2"
  else fails=$((fails+1)); printf '  FAIL  %s :: %s\n' "$2" "$(echo "$BODY" | head -c 500)"; fi
}
lands() { # lands EXPECTED_PREFIX NAME: the last redirect went to the app page
  checks=$((checks+1))
  if [[ "$LOC" == "$1"* ]]; then printf '  ok    -> %s\n' "${LOC#$APP}"
  else fails=$((fails+1)); printf '  FAIL  %s: went to %s (wanted %s)\n' "$2" "$LOC" "$1"; fi
}
has_cookie() { grep -q "	$2	" "$TMP/$1" 2>/dev/null; }
need() { [ "$CODE" = "$1" ] || { echo "setup failed: $2 -> $CODE ${BODY:-$LOC}"; exit 2; }; }

# sso JAR PROVIDER NEXT FIELDS... : start, sign in at the mock with FIELDS
# (email=..&email_verified=on..), and stop before the callback: $CALLBACK
sso_to_callback() {
  local jar="$1" provider="$2" next="$3"; shift 3
  get "$jar" "$API/auth/sso/$provider/start?next=$next"
  need 303 "start $provider"
  local authorize="$LOC" query="${LOC#*\?}" fields=() f
  for f in "$@"; do fields+=(--data-urlencode "$f"); done
  CALLBACK="$(curl -s -o /dev/null -w '%{redirect_url}' -X POST "${authorize%%\?*}" \
    --data "$query" --data "action=continue" "${fields[@]}")"
}
# sso JAR PROVIDER NEXT FIELDS... : the whole flow -> $CODE $LOC of the callback
sso() { sso_to_callback "$@"; get "$1" "$CALLBACK"; }
identity_id() { # identity_id JAR PROVIDER -> id of my linked account, or empty
  call "$1" GET /auth/sso/identities
  echo "$BODY" | js "(d.find(i=>i.provider==='$2')||{}).id||''"
}

cleanup() {
  # remove the accounts this run linked, and put the settings back
  for jar in admin agent; do
    [ -f "$TMP/$jar" ] || continue
    for p in google microsoft; do
      id="$(identity_id "$jar" "$p")"; [ -n "$id" ] && call "$jar" DELETE "/auth/sso/identities/$id"
    done
  done
  [ -n "${SETTINGS:-}" ] && call admin PUT /auth/sso/settings "$SETTINGS"
  rm -rf "$TMP"
}
trap cleanup EXIT

curl -sf http://localhost:9400/health >/dev/null || { echo "start the mock first: node e2e/mock-oidc.mjs"; exit 2; }
login admin admin@acme.com; need 200 "admin login"
login agent agent@acme.com; need 200 "agent login"
# start clean: no accounts linked from an earlier, interrupted run
for jar in admin agent; do for p in google microsoft; do
  id="$(identity_id "$jar" "$p")"; [ -n "$id" ] && call "$jar" DELETE "/auth/sso/identities/$id"
done; done
call admin GET /auth/sso/settings; need 200 "read settings"
SETTINGS="$(echo "$BODY" | js "JSON.stringify((({available_providers, ...s}) => s)(d))")"
call admin PUT /auth/sso/settings '{}'; need 200 "default settings"

echo "the login page's buttons"
call - GET /auth/sso/providers
expect 200 "providers are public"
truthy "d.providers.map(p=>p.name).join()==='google,microsoft'" "Google and Microsoft, in order"

echo "Google: a verified address signs in and links"
sso g1 google /forms email=admin@acme.com email_verified=on
expect 303 "callback"
lands "$APP/sso/complete?next=%2Fforms" "lands on the sign-in page, then /forms"
checks=$((checks+1)); has_cookie g1 access_token && echo "  ok    access cookie set" || { fails=$((fails+1)); echo "  FAIL  no access cookie"; }
checks=$((checks+1)); has_cookie g1 sso_flow && { fails=$((fails+1)); echo "  FAIL  flow cookie left behind"; } || echo "  ok    flow cookie cleared"
call g1 GET /auth/session
expect 200 "the new session works"
truthy "d.user.email==='admin@acme.com'" "as admin@acme.com"
FIRST_CALLBACK="$CALLBACK"
get g1 "$FIRST_CALLBACK"
lands "$APP/login?sso_error=expired" "replaying the callback fails"

echo "Google: a second sign-in matches the linked account, not the email"
# the mock's id for admin@acme.com (it derives it from the address)
ADMIN_SUB="g-$(node -e "console.log(require('crypto').createHash('sha256').update('admin@acme.com').digest('hex').slice(0,24))")"
sso g2 google / email=admin-renamed@else.test sub="$ADMIN_SUB"
lands "$APP/sso/complete" "the same Google account signs in again"
call admin GET /auth/sso/identities
truthy "d.length===1 && d[0].provider==='google' && d[0].last_used_at" "one linked account, last used now"

echo "refused, all with the same answer"
sso r1 google / email=agent@acme.com
lands "$APP/login?sso_error=failed" "an unverified Google address"
sso r2 google / email=nobody-$STAMP@acme.com email_verified=on
lands "$APP/login?sso_error=failed" "an address with no employee (no sign-up)"
sso r3 google / email=platform@acme.com email_verified=on
lands "$APP/login?sso_error=failed" "a platform admin is never linked by email"
sso r4 microsoft / email=agent@acme.com account=work tid=11111111-2222-3333-4444-555555555555
lands "$APP/login?sso_error=failed" "a Microsoft work address nobody verified (nOAuth)"
checks=$((checks+1)); has_cookie r4 access_token && { fails=$((fails+1)); echo "  FAIL  a refused sign-in set a session"; } || echo "  ok    no session for refused sign-ins"
call admin GET "/audit/events?actions=auth.login_failed&limit=5"
truthy "d.items.some(e=>e.data && e.data.reason==='email_not_verified' && e.data.method==='microsoft')" "the audit log keeps the real reason"

echo "forged and stolen callbacks"
sso_to_callback f1 google / email=agent@acme.com email_verified=on
get fresh "$CALLBACK"
lands "$APP/login?sso_error=expired" "a callback opened in another browser"
get f1 "$(echo "$CALLBACK" | sed -E 's/state=[^&]+/state=forged/')"
lands "$APP/login?sso_error=failed" "a forged state"
sso_to_callback f2 google / email=agent@acme.com email_verified=on
STOLEN="$CALLBACK"
sso_to_callback f2 google / email=agent@acme.com email_verified=on
get f2 "$(echo "$CALLBACK" | sed -E "s/code=[^&]+/$(echo "$STOLEN" | grep -oE 'code=[^&]+')/")"
lands "$APP/login?sso_error=failed" "a code from another sign-in (PKCE)"
get none "$API/auth/sso/google/callback?code=x&state=y"
lands "$APP/login?sso_error=expired" "a callback nobody started"

echo "open redirects"
for evil in "//evil.example" "https://evil.example" "/%5Cevil.example"; do
  sso o1 google "$evil" email=admin@acme.com email_verified=on
  lands "$APP/sso/complete?next=%2F" "next=$evil stays in the app"
done
get o2 "$API/auth/sso/github/start"
lands "$APP/login?sso_error=unavailable" "an unknown provider"

echo "Microsoft personal account: verified by Microsoft"
sso m1 microsoft / email=agent@acme.com account=personal
lands "$APP/sso/complete" "agent signs in with Outlook.com"

echo "linking from the profile"
# only the newest sessions stay valid; the SSO sign-ins above pushed the first ones out
login admin admin@acme.com; need 200 "admin login"
login agent agent@acme.com; need 200 "agent login"
call admin POST /auth/sso/microsoft/link '{"password":"wrong"}'
expect 403 "the password is asked again"
truthy "d.error==='auth.wrong_password'" "wrong password"
call admin POST /auth/sso/microsoft/link "{\"password\":\"$PASSWORD\"}"
expect 200 "a link ticket"
TICKET_URL="$(echo "$BODY" | js d.url)"
get thief "$TICKET_URL"
lands "$APP/profile?sso_error=link_failed" "a stolen ticket is useless in another browser"
call admin POST /auth/sso/microsoft/link "{\"password\":\"$PASSWORD\"}"
TICKET_URL="$(echo "$BODY" | js d.url)"
get admin "$TICKET_URL"
expect 303 "the ticket starts linking in the right browser"
AUTHORIZE="$LOC"
get admin "$TICKET_URL"
lands "$APP/profile?sso_error=link_failed" "a ticket works once"
WORK_TID=22222222-3333-4444-5555-$(printf '%012d' "$STAMP")
CALLBACK="$(curl -s -o /dev/null -w '%{redirect_url}' -X POST "${AUTHORIZE%%\?*}" --data "${AUTHORIZE#*\?}" \
  --data action=continue --data email=someone@contractor.test --data account=work --data "tid=$WORK_TID")"
get admin "$CALLBACK"
lands "$APP/profile?sso_linked=microsoft" "an unverified work account links (the password proved who it is)"
sso m2 microsoft / email=someone@contractor.test account=work tid="$WORK_TID"
lands "$APP/sso/complete" "and now signs in by its stable id"
call admin POST /auth/sso/microsoft/link "{\"password\":\"$PASSWORD\"}"
expect 409 "a second Microsoft account can't be linked"

echo "organisation sign-in settings"
# only the newest sessions stay valid; the SSO sign-ins above pushed the first ones out
login admin admin@acme.com; need 200 "admin login"
login agent agent@acme.com; need 200 "agent login"
call agent GET /auth/sso/settings
expect 403 "only admins read them"
call admin PUT /auth/sso/settings '{"providers":{"microsoft":{"enabled":false}}}'
expect 200 "admin turns Microsoft off"
sso s1 microsoft / email=someone@contractor.test account=work tid="$WORK_TID"
lands "$APP/login?sso_error=failed" "Microsoft sign-in now refused, even for a linked account"
call admin PUT /auth/sso/settings '{"allowed_email_domains":["acme.com"],"allow_personal_accounts":false}'
expect 200 "only acme.com, no personal accounts"
sso s2 microsoft / email=agent@acme.com account=personal
lands "$APP/login?sso_error=failed" "a personal account is refused"
sso s3 google / email=admin@acme.com email_verified=on hd=acme.com
lands "$APP/sso/complete" "a Workspace account at acme.com still signs in"
call admin PUT /auth/sso/settings '{"allowed_email_domains":["not a domain"]}'
expect 422 "a bad domain is refused"
call admin PUT /auth/sso/settings '{}'

echo "unlinking"
ID="$(identity_id admin microsoft)"
call agent DELETE "/auth/sso/identities/$ID"
expect 404 "someone else's account can't be removed"
call admin DELETE "/auth/sso/identities/$ID"
expect 204 "removed"
sso u1 microsoft / email=someone@contractor.test account=work tid="$WORK_TID"
lands "$APP/login?sso_error=failed" "and no longer signs in"
call admin GET "/notifications?limit=5"
truthy "JSON.stringify(d).includes('Microsoft')" "the owner was told about the link and the removal"

echo "errors in Arabic"
call - GET /auth/sso/identities "" -H 'Accept-Language: ar'
expect 401 "no session"
truthy "d.error==='token_missing' && d.detail==='رمز الدخول غير موجود'" "the code stays, the words are Arabic"
call - POST /auth/employee/login '{"email":"admin@acme.com","password":"wrong-pass"}' -H 'Accept-Language: ar-EG,ar;q=0.9'
truthy "d.error==='auth.invalid_credentials' && d.detail.includes('كلمة المرور')" "wrong password, in Arabic"
call - POST /auth/employee/login '{"email":"bad","password":"secret-xyz"}' -H 'Accept-Language: ar'
expect 422 "validation"
truthy "!JSON.stringify(d).includes('secret-xyz')" "the password is never echoed back"
call admin GET /forms/999999 "" -H 'Accept-Language: ar'
truthy "d.error==='forms.not_found' && d.detail==='النموذج غير موجود'" "an older plain error gets a code and Arabic"
call admin PUT /auth/me/preferences '{"locale":"ar"}'
expect 200 "save Arabic as my language"
call admin GET /auth/session
truthy "d.user.locale==='ar'" "the session carries it"
call admin PUT /auth/me/preferences '{"locale":"xx"}'
expect 422 "an unknown language is refused"
call admin PUT /auth/me/preferences '{"locale":null}'

echo "password guessing"
TARGET="nobody-$STAMP@acme.com"
for i in $(seq 1 10); do call - POST /auth/employee/login "{\"email\":\"$TARGET\",\"password\":\"guess$i\"}"; done
expect 401 "ten wrong guesses"
call - POST /auth/employee/login "{\"email\":\"$TARGET\",\"password\":\"guess11\"}"
expect 429 "the eleventh waits"
login again admin@acme.com
expect 200 "other accounts are unaffected"

echo
echo "$checks checks, $fails failed"
[ "$fails" = 0 ]
