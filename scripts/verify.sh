#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/report-auth.sh"
require_reporting_token

GATEWAY_URL="${GATEWAY_URL:-http://localhost:${PORT_GATEWAY:-3001}}"
DIRECTORY_URL="${DIRECTORY_URL:-http://localhost:${PORT_DIRECTORY:-3003}}"
REPORTING_URL="${REPORTING_URL:-http://localhost:${PORT_REPORTING:-3004}}"
TEMPO_URL="${TEMPO_URL:-http://localhost:3200}"
TIMEOUT_SECONDS="${VERIFY_TIMEOUT_SECONDS:-60}"
E2E_TIMEOUT_SECONDS="${VERIFY_E2E_TIMEOUT_SECONDS:-6}"
dashboard_url="$REPORTING_URL/api/v1/dashboards/ugel"

fetch_with_deadline() {
  local url="$1" deadline="$2" remaining=$((deadline - SECONDS))
  (( remaining > 0 )) || return 28
  if [[ "${3:-}" == "authenticated" ]]; then
    report_curl --connect-timeout "$remaining" --max-time "$remaining" "$url"
  else
    curl --fail --silent --show-error --connect-timeout "$remaining" --max-time "$remaining" "$url"
  fi
}

wait_for_http() {
  local url="$1" label="$2" deadline=$((SECONDS + TIMEOUT_SECONDS))
  while :; do
    if fetch_with_deadline "$url" "$deadline" >/dev/null; then
      echo "OK: $label responds at $url"
      return 0
    fi
    if (( SECONDS >= deadline )); then
      echo "ERROR: $label did not become healthy at $url within ${TIMEOUT_SECONDS}s" >&2
      return 1
    fi
    remaining=$((deadline - SECONDS))
    sleep "$(( remaining < 2 ? remaining : 2 ))"
  done
}

wait_for_http "$GATEWAY_URL/health" "Biometric gateway"
wait_for_http "$DIRECTORY_URL/health" "Institution directory"
wait_for_http "$REPORTING_URL/health" "Reporting API"

before="$(report_curl --max-time "$TIMEOUT_SECONDS" "$dashboard_url")"
read -r target_ie verification_day user_pin <<< "$(BEFORE="$before" python3 - <<'PY'
import datetime as dt
import json
import os

rows = json.loads(os.environ["BEFORE"]).get("ies", [])
today = dt.datetime.now(dt.timezone.utc).date()

for ie in ["IE-001", "IE-002", "IE-003", "IE-004", "IE-005"]:
    ie_num = int(ie.split("-")[1])
    for offset in [1, 2]:
        day = (today - dt.timedelta(days=offset)).isoformat()
        row = next((r for r in rows if r.get("ie_id") == ie and r.get("fecha", "").startswith(day)), None)
        presentes = int(row.get("presentes", 0)) if row else 0
        total = int(row.get("total", 4)) if row else 4
        if presentes < total:
            pin_num = (ie_num - 1) * 4 + presentes + 1
            pin = f"D-{str(pin_num).zfill(3)}"
            print(f"{ie} {day} {pin}")
            break
    else:
        continue
    break
else:
    raise SystemExit("no available slot with remaining capacity in 72h window")
PY
)"

# Registered serial of the target IE (SIM-nnnn belongs to IE-nnn); the unique part is the timestamp.
timestamp="$(fresh_timestamp "$verification_day" "12:00:00")"
device_serial="$(device_serial_for_ie "$target_ie")"
payload="$(printf '{"deviceSerial":"%s","ieId":"%s","marks":[{"userPin":"%s","type":"IN","deviceTimestamp":"%s"}]}' "$device_serial" "$target_ie" "$user_pin" "$timestamp")"
started_ms="$(date +%s%3N)"
if ! response="$(curl --fail --silent --show-error --connect-timeout "$E2E_TIMEOUT_SECONDS" --max-time "$E2E_TIMEOUT_SECONDS" \
  -H 'content-type: application/json' \
  -d "$payload" \
  "$GATEWAY_URL/api/v1/ingest/simulate")"; then
  echo "ERROR: gateway did not accept the verification mark" >&2
  exit 1
fi
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d.get("accepted")==1, f"expected one accepted mark, got {d!r}"' "$response"
echo "OK: gateway accepted one synthetic attendance mark for $target_ie"

deadline=$((SECONDS + E2E_TIMEOUT_SECONDS))
while :; do
  if dashboard="$(fetch_with_deadline "$dashboard_url" "$deadline" authenticated)" && BEFORE="$before" DASHBOARD="$dashboard" DAY="$verification_day" TARGET_IE="$target_ie" python3 - <<'PY'
import json
import os

before = json.loads(os.environ["BEFORE"])
dashboard = json.loads(os.environ["DASHBOARD"])
day = os.environ["DAY"]
target_ie = os.environ["TARGET_IE"]
previous_rows = [row for row in before.get("ies", []) if row.get("ie_id") == target_ie and row.get("fecha", "").startswith(day)]
current = next((row for row in dashboard.get("ies", []) if row.get("ie_id") == target_ie and row.get("fecha", "").startswith(day)), None)
previous_count = int(previous_rows[0]["presentes"]) if previous_rows else 0
if current is None or int(current["presentes"]) != previous_count + 1:
    raise SystemExit(1)
before_gen = before.get("generatedAt", "")
current_updated = current.get("updated_at", "")
if before_gen and current_updated and current_updated < before_gen:
    raise SystemExit(1)
PY
  then
    elapsed_ms=$(( $(date +%s%3N) - started_ms ))
    if (( elapsed_ms >= E2E_TIMEOUT_SECONDS * 1000 )); then
      echo "ERROR: end-to-end projection took ${elapsed_ms}ms; limit is <${E2E_TIMEOUT_SECONDS}s" >&2
      exit 1
    fi
    echo "OK: the unique mark reached the $target_ie projection in ${elapsed_ms}ms"
    break
  fi
  if (( SECONDS >= deadline )); then
    echo "ERROR: the unique mark did not reach the dashboard within ${E2E_TIMEOUT_SECONDS}s" >&2
    exit 1
  fi
  sleep 0.2
done

wait_for_http "$TEMPO_URL/api/search?limit=1" "Tempo trace search"
echo "I-1 smoke verification passed. Inspect Tempo for the trace generated by this request."
