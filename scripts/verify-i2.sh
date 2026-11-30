#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/report-auth.sh"
require_reporting_token
# The quarantine listing is operational (ADMINISTRADOR only).
ADMIN_TOKEN="$(admin_token)"

GATEWAY_URL="${GATEWAY_URL:-http://localhost:${PORT_GATEWAY:-3001}}"
DIRECTORY_URL="${DIRECTORY_URL:-http://localhost:${PORT_DIRECTORY:-3003}}"
REPORTING_URL="${REPORTING_URL:-http://localhost:${PORT_REPORTING:-3004}}"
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

echo "=== Verificacion I-2: Idempotencia y Perdida Cero ==="
wait_for_http "$GATEWAY_URL/health" "Biometric gateway"
wait_for_http "$DIRECTORY_URL/health" "Institution directory"
wait_for_http "$REPORTING_URL/health" "Reporting API"

before="$(report_curl --max-time "$TIMEOUT_SECONDS" "$dashboard_url")"
read -r target_ie verification_day pin1 pin2 pin3 pin4 <<< "$(BEFORE="$before" python3 - <<'PY'
import datetime as dt
import json
import os

rows = json.loads(os.environ["BEFORE"]).get("ies", [])
occupied = {(row.get("ie_id"), row.get("fecha")[:10]) for row in rows}
today = dt.datetime.now(dt.timezone.utc).date()
for ie in ["IE-002", "IE-004", "IE-005"]:
    for offset in [1, 2]:
        day = (today - dt.timedelta(days=offset)).isoformat()
        if (ie, day) not in occupied:
            ie_num = int(ie.split("-")[1])
            base_pin = (ie_num - 1) * 4 + 1
            pins = [f"D-{str(base_pin + i).zfill(3)}" for i in range(4)]
            print(f"{ie} {day} {pins[0]} {pins[1]} {pins[2]} {pins[3]}")
            break
    else:
        continue
    break
else:
    # Si ninguna esta completamente libre, toma offset 1
    ie = "IE-002"
    day = (today - dt.timedelta(days=1)).isoformat()
    print(f"{ie} {day} D-005 D-006 D-007 D-008")
PY
)"

echo "Destino seleccionado dentro de ventana 72h: $target_ie en fecha $verification_day (docentes: $pin1, $pin2, $pin3, $pin4)"

# Registered serial of the target IE; fresh timestamps keep reruns from hitting the idempotency window.
ts1="$(fresh_timestamp "$verification_day" "07:15:00")"
ts2="$(fresh_timestamp "$verification_day" "07:20:00")"
serial="$(device_serial_for_ie "$target_ie")"

echo "--- 1. Esc-10: Ingesta inicial de 2 marcaciones ---"
batch1="$(cat <<EOF
{
  "deviceSerial": "$serial",
  "ieId": "$target_ie",
  "marks": [
    {"userPin": "$pin1", "type": "IN", "deviceTimestamp": "$ts1"},
    {"userPin": "$pin2", "type": "IN", "deviceTimestamp": "$ts2"}
  ]
}
EOF
)"

resp1="$(curl --fail --silent --show-error -H 'content-type: application/json' -d "$batch1" "$GATEWAY_URL/api/v1/ingest/simulate")"
echo "Gateway response 1: $resp1"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["accepted"]==2 and d["duplicatesInWindow"]==0' "$resp1"
echo "OK: Gateway acepto 2 marcaciones iniciales para $target_ie"

# Espera consolidacion
deadline=$((SECONDS + E2E_TIMEOUT_SECONDS))
while :; do
  if dash="$(fetch_with_deadline "$dashboard_url" "$deadline" authenticated)" && DASH="$dash" DAY="$verification_day" TARGET_IE="$target_ie" python3 - <<'PY'
import json, os
d = json.loads(os.environ["DASH"])
day = os.environ["DAY"]
target = os.environ["TARGET_IE"]
row = next((r for r in d.get("ies", []) if r.get("ie_id") == target and r.get("fecha", "").startswith(day)), None)
if not row or int(row.get("presentes", 0)) < 2:
    raise SystemExit(1)
PY
  then
    echo "OK: Proyeccion alcanzo presentes>=2 para $target_ie"
    break
  fi
  if (( SECONDS >= deadline )); then
    echo "ERROR: La proyeccion no alcanzo incremento a tiempo" >&2
    exit 1
  fi
  sleep 0.2
done

echo "--- 2. Esc-10: Retransmision de lote duplicado (idempotencia en ventana) ---"
resp2="$(curl --fail --silent --show-error -H 'content-type: application/json' -d "$batch1" "$GATEWAY_URL/api/v1/ingest/simulate")"
echo "Gateway response 2: $resp2"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["accepted"]==0 and d["duplicatesInWindow"]==2' "$resp2"
echo "OK: Gateway descarto de forma auditable los 2 duplicados en ventana (retransmission_count)"

sleep 0.5
dash_after_dup="$(report_curl "$dashboard_url")"
DASH1="$dash" DASH2="$dash_after_dup" DAY="$verification_day" TARGET_IE="$target_ie" python3 - <<'PY'
import json, os
d1 = json.loads(os.environ["DASH1"])
d2 = json.loads(os.environ["DASH2"])
day = os.environ["DAY"]
target = os.environ["TARGET_IE"]
row1 = next((r for r in d1.get("ies", []) if r.get("ie_id") == target and r.get("fecha", "").startswith(day)), None)
row2 = next((r for r in d2.get("ies", []) if r.get("ie_id") == target and r.get("fecha", "").startswith(day)), None)
assert row1 and row2 and row1.get("presentes") == row2.get("presentes"), f"Determinismo violado: antes={row1} despues={row2}"
PY
echo "OK: Determinismo verificado: presentes se mantiene identico tras reintento duplicado"

echo "--- 3. Esc-09: Reconciliacion tras reconexion (buffer drenado con $pin3, $pin4) ---"
ts3="$(fresh_timestamp "$verification_day" "07:25:00")"
ts4="$(fresh_timestamp "$verification_day" "07:30:00")"
batch2="$(cat <<EOF
{
  "deviceSerial": "$serial",
  "ieId": "$target_ie",
  "marks": [
    {"userPin": "$pin3", "type": "IN", "deviceTimestamp": "$ts3"},
    {"userPin": "$pin4", "type": "IN", "deviceTimestamp": "$ts4"}
  ]
}
EOF
)"
resp3="$(curl --fail --silent --show-error -H 'content-type: application/json' -d "$batch2" "$GATEWAY_URL/api/v1/ingest/simulate")"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["accepted"]==2' "$resp3"

deadline=$((SECONDS + E2E_TIMEOUT_SECONDS))
while :; do
  if dash="$(fetch_with_deadline "$dashboard_url" "$deadline" authenticated)" && DASH="$dash" DAY="$verification_day" TARGET_IE="$target_ie" python3 - <<'PY'
import json, os
d = json.loads(os.environ["DASH"])
day = os.environ["DAY"]
target = os.environ["TARGET_IE"]
row = next((r for r in d.get("ies", []) if r.get("ie_id") == target and r.get("fecha", "").startswith(day)), None)
if not row or int(row.get("presentes", 0)) < 4:
    raise SystemExit(1)
PY
  then
    echo "OK: Reconciliacion completa sin perdida: presentes=4 en $target_ie (100% docentes)"
    break
  fi
  if (( SECONDS >= deadline )); then
    echo "ERROR: La proyeccion tras reconexion no alcanzo presentes=4" >&2
    exit 1
  fi
  sleep 0.2
done

echo "--- 4. S2/S4: Marcaciones con clock_drift futuro y stale_batch (>72h) marcadas FOR_REVIEW ---"
future_ts="$(python3 -c 'import datetime as dt; print((dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=2)).isoformat())')"
stale_ts="$(python3 -c 'import datetime as dt; print((dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=96)).isoformat())')"
drift_batch="$(cat <<EOF
{
  "deviceSerial": "$serial",
  "ieId": "$target_ie",
  "marks": [
    {"userPin": "$pin1", "type": "IN", "deviceTimestamp": "$future_ts"},
    {"userPin": "$pin2", "type": "IN", "deviceTimestamp": "$stale_ts"}
  ]
}
EOF
)"
drift_resp="$(curl --fail --silent --show-error -H 'content-type: application/json' -d "$drift_batch" "$GATEWAY_URL/api/v1/ingest/simulate")"
echo "Gateway drift response: $drift_resp"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["forReview"]==2 and d["accepted"]==0' "$drift_resp"
echo "OK: Marcaciones fuera de ventana y con clock_drift clasificadas FOR_REVIEW sin descarte"

echo "--- 5. S3: Trama corrupta / no reconocida enviada a cuarentena reprocesable ---"
quarantine_resp="$(curl --fail --silent --show-error -H 'content-type: application/json' -d '{"raw": "TRAMA_CRUDA_NO_RECONOCIDA_FIRMWARE_X_INVALIDA"}' "$GATEWAY_URL/api/v1/ingest/raw")"
echo "Quarantine response: $quarantine_resp"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["quarantined"]==1 and d["accepted"]==0' "$quarantine_resp"

quarantine_list="$(auth_curl "$ADMIN_TOKEN" "$GATEWAY_URL/api/v1/ingest/quarantine")"
python3 -c 'import json,sys; items=json.loads(sys.argv[1]); assert any("TRAMA_CRUDA_NO_RECONOCIDA" in item.get("raw_payload", "") for item in items)' "$quarantine_list"
echo "OK: Trama no reconocida persistida en cuarentena y accesible via API sin error 500"

echo "=== Todos los criterios de I-2 completados y verificados con exito ==="
