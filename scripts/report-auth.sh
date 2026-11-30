# Sourced by the local synthetic report checks.
require_reporting_token() {
  if [[ ! "${REPORTING_TOKEN:-}" =~ ^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$ ]]; then
    echo "ERROR: REPORTING_TOKEN must contain a token from the synthetic UGEL staff account." >&2
    return 1
  fi
}

report_curl() {
  require_reporting_token || return
  printf 'Authorization: Bearer %s\n' "$REPORTING_TOKEN" |
    curl --fail --silent --show-error --header @- "$@"
}
