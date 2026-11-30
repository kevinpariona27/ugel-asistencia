# Sourced by the local synthetic report checks.
source "$(dirname "${BASH_SOURCE[0]}")/lib/auth.sh"

# Uses REPORTING_TOKEN when given; otherwise logs in once as the synthetic UGEL specialist.
require_reporting_token() {
  if [[ -z "${REPORTING_TOKEN:-}" ]]; then
    REPORTING_TOKEN="$(specialist_token)" || return 1
  fi
  if [[ ! "${REPORTING_TOKEN:-}" =~ ^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$ ]]; then
    echo "ERROR: REPORTING_TOKEN must contain a token from the synthetic UGEL staff account." >&2
    return 1
  fi
}

report_curl() {
  require_reporting_token || return
  auth_curl "$REPORTING_TOKEN" "$@"
}
