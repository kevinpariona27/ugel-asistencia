# Shared helpers for the synthetic-client scripts (SR-8). Source it; do not execute it.
#
# - login_token <email>      prints a JWT obtained from institution-directory (one attempt only:
#                            the account locks after 5 failed logins in 15 min, so never loop).
# - auth_curl <token> ...    curl --fail with the Bearer header (kept out of argv/ps);
#                            auth_request is the same without --fail.
# - auth_status <token> ...  prints only the HTTP status; an empty token sends no credentials.
# - device_serial_for_ie     registered serial of an IE (IE-005 -> SIM-0005).
# - fresh_timestamp          unique deviceTimestamp (idempotency key is serial + PIN + timestamp).
#
# The password comes from SEED_USER_PASSWORD or SYNTHETIC_DEMO_PASSWORD; there is no default.

SEED_ADMIN_EMAIL="${SEED_ADMIN_EMAIL:-admin@ugel.gob.pe}"
SEED_SPECIALIST_EMAIL="${SEED_SPECIALIST_EMAIL:-especialista@ugel.gob.pe}"
SEED_DIRECTOR_IE001_EMAIL="${SEED_DIRECTOR_IE001_EMAIL:-director.ie001@ugel.gob.pe}"
SEED_DIRECTOR_IE002_EMAIL="${SEED_DIRECTOR_IE002_EMAIL:-director.ie002@ugel.gob.pe}"

require_seed_password() {
  if [[ -z "${SEED_USER_PASSWORD:-${SYNTHETIC_DEMO_PASSWORD:-}}" ]]; then
    echo "ERROR: configure SEED_USER_PASSWORD (or SYNTHETIC_DEMO_PASSWORD), the password of the synthetic accounts." >&2
    return 1
  fi
}

login_token() {
  local email="${1:?login_token requires an email}"
  require_seed_password || return 1
  local directory="${DIRECTORY_URL:-http://localhost:${PORT_DIRECTORY:-3003}}" body token
  body="$(LOGIN_EMAIL="$email" LOGIN_PASSWORD="${SEED_USER_PASSWORD:-$SYNTHETIC_DEMO_PASSWORD}" python3 -c '
import json, os
print(json.dumps({"email": os.environ["LOGIN_EMAIL"], "password": os.environ["LOGIN_PASSWORD"]}))
')" || return 1
  if ! token="$(printf '%s' "$body" | curl --fail --silent --show-error --max-time 10 \
      -H 'Content-Type: application/json' --data-binary @- "$directory/api/v1/auth/login" |
      python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')" || [[ -z "$token" ]]; then
    echo "ERROR: login failed for $email (not retrying: the account locks after 5 failures)." >&2
    return 1
  fi
  printf '%s\n' "$token"
}

admin_token() { login_token "$SEED_ADMIN_EMAIL"; }
specialist_token() { login_token "$SEED_SPECIALIST_EMAIL"; }

auth_curl() {
  local token="${1:?auth_curl requires a token}"
  shift
  printf 'Authorization: Bearer %s\n' "$token" |
    curl --fail --silent --show-error --header @- "$@"
}

# Like auth_curl but without --fail: the body of an error or rejection is returned to the caller.
auth_request() {
  local token="${1:?auth_request requires a token}"
  shift
  printf 'Authorization: Bearer %s
' "$token" |
    curl --silent --show-error --header @- "$@"
}

auth_status() {
  local token="$1"
  shift
  if [[ -n "$token" ]]; then
    printf 'Authorization: Bearer %s\n' "$token" |
      curl --silent --output /dev/null --write-out '%{http_code}' --header @- "$@"
  else
    curl --silent --output /dev/null --write-out '%{http_code}' "$@"
  fi
}

# SIM-nnnn is registered to IE-nnn (zero-padded to 3 in the IE id, to 4 in the serial).
device_serial_for_ie() {
  local n="${1#IE-}"
  printf 'SIM-%04d\n' "$((10#$n))"
}

# fresh_timestamp YYYY-MM-DD HH:MM:SS -> same instant plus a random millisecond part, so a
# registered serial can be reused across runs without hitting the idempotency window.
fresh_timestamp() {
  printf '%sT%s.%03dZ\n' "$1" "$2" "$(( (RANDOM * 32768 + RANDOM) % 1000 ))"
}
