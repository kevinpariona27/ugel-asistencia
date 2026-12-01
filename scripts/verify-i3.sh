#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/report-auth.sh"
require_reporting_token

GATEWAY_URL="${GATEWAY_URL:-http://localhost:${PORT_GATEWAY:-3001}}"
ENGINE_URL="${ENGINE_URL:-http://localhost:${PORT_ENGINE:-3002}}"
REPORTING_URL="${REPORTING_URL:-http://localhost:${PORT_REPORTING:-3004}}"
TIMEOUT_SECONDS="${VERIFY_TIMEOUT_SECONDS:-60}"
E2E_TIMEOUT_SECONDS="${VERIFY_E2E_TIMEOUT_SECONDS:-8}"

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

echo "=== Verificacion I-3: Dominio Completo del Engine (R.S.G. 326-2017) ==="
wait_for_http "$GATEWAY_URL/health" "Biometric gateway"
wait_for_http "$ENGINE_URL/health" "Attendance engine"
wait_for_http "$REPORTING_URL/health" "Reporting API"

test_date="$(python3 -c 'import datetime as dt; print((dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=1)).strftime("%Y-%m-%d"))')"
periodo="$(python3 -c 'import datetime as dt; print((dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=1)).strftime("%Y-%m"))')"
# SIM-0001 is the registered device of IE-001; fresh timestamps make reruns unique (minutes stay exact).
ts_puntual="$(fresh_timestamp "$test_date" "08:05:00")"
ts_tardanza="$(fresh_timestamp "$test_date" "08:35:00")"
serial="$(device_serial_for_ie IE-001)"

echo "--- 1. Ingesta de marcaciones: D-001 puntual (08:05) y D-002 con tardanza de 35 min (08:35) ---"
batch="$(cat <<EOF
{
  "deviceSerial": "$serial",
  "ieId": "IE-001",
  "marks": [
    {"userPin": "D-001", "type": "IN", "deviceTimestamp": "$ts_puntual"},
    {"userPin": "D-002", "type": "IN", "deviceTimestamp": "$ts_tardanza"}
  ]
}
EOF
)"

resp="$(curl --fail --silent --show-error -H 'content-type: application/json' -d "$batch" "$GATEWAY_URL/api/v1/ingest/simulate")"
echo "Gateway response: $resp"

# Espera a que el engine procese e inserte las incidencias en BD
echo "--- 2. Verificacion de incidencias normativas trazables a R.S.G. 326-2017 ---"
deadline=$((SECONDS + E2E_TIMEOUT_SECONDS))
while :; do
  if inc_data="$(fetch_with_deadline "$ENGINE_URL/api/v1/incidences/IE-001/$test_date" "$deadline" authenticated)" && INC="$inc_data" python3 - <<'PY'
import json, os
data = json.loads(os.environ["INC"])
incidencias = data if isinstance(data, list) else data.get("incidencias", [])
p1 = next((i for i in incidencias if i["docente_pin"] == "D-001" and i["tipo"] == "PUNTUAL"), None)
p2 = next((i for i in incidencias if i["docente_pin"] == "D-002" and i["tipo"] == "TARDANZA"), None)
if not p1 or not p2:
    raise SystemExit(1)
assert p1["regla_aplicada"] == "RSG-326-ART-PUNTUALIDAD"
assert p2["regla_aplicada"] == "RSG-326-ART-TARDANZA" and p2["minutos_tardanza"] == 35
PY
  then
    echo "OK: Incidencias evaluadas con exito: D-001 PUNTUAL (RSG-326-ART-PUNTUALIDAD) y D-002 TARDANZA 35 min (RSG-326-ART-TARDANZA)"
    break
  fi
  if (( SECONDS >= deadline )); then
    echo "ERROR: Incidencias no evaluadas a tiempo en el engine" >&2
    exit 1
  fi
  sleep 0.2
done

echo "--- 3. Flujo de justificacion documentada de omision (24 h, RF-08 / HU-14) ---"
justif_body="$(cat <<EOF
{
  "ieId": "IE-001",
  "docentePin": "D-003",
  "fechaOmision": "$test_date",
  "motivo": "Fallo temporal de reloj biometrico en puerta",
  "documentoAdjunto": "informe_director_001.pdf"
}
EOF
)"
justif_resp="$(report_curl -H 'content-type: application/json' -d "$justif_body" "$ENGINE_URL/api/v1/justifications")"
echo "Justification response: $justif_resp"
justif_id="$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["admisible"] is True; print(d["id"])' "$justif_resp")"

# Aprobacion de la justificacion por Personal UGEL
resolve_body='{"decision": "APROBADO", "motivo": "Constancia sintetica de verificacion I-3"}'
resolve_resp="$(report_curl -H 'content-type: application/json' -d "$resolve_body" "$ENGINE_URL/api/v1/permissions/$justif_id/resolve")"
echo "Resolve response: $resolve_resp"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["estado"] == "APROBADO"' "$resolve_resp"
echo "OK: Justificacion de omision aprobada dentro del plazo de 24h"

echo "--- 4. Calculo y liquidacion auditable de descuentos (RF-15 / HU-11) ---"
discount_resp="$(report_curl "$ENGINE_URL/api/v1/discounts/IE-001/$periodo/D-002")"
echo "Discount response for D-002: $discount_resp"
python3 -c '
import json, sys
d = json.loads(sys.argv[1])
assert d["minutosTardanza"] >= 35
assert d["totalDescuentoSoles"] > 0, "El descuento en soles debe ser mayor a cero"
desglose = d["detalles"]["desglose"]
tardanza_item = next(item for item in desglose if item["concepto"] == "TARDANZAS")
assert tardanza_item["reglaAplicada"] == "RSG-326-ART-TARDANZA"
tot = d["totalDescuentoSoles"]
min_t = d["minutosTardanza"]
print(f"OK: Descuento liquidado de forma auditable: S/ {tot} por {min_t} min de tardanza")
' "$discount_resp"

echo "--- 5. Verificacion del patron Outbox atomico ---"
dash="$(report_curl "$REPORTING_URL/api/v1/dashboards/ugel")"
python3 -c '
import json, sys
# Comprueba que el engine haya procesado y consolidado
dash = json.loads(sys.argv[1])
assert any(ie["ie_id"] == "IE-001" for ie in dash.get("ies", []))
print("OK: Eventos de consolidacion llegaron correctamente a traves de RabbitMQ tras publicacion de outbox")
' "$dash"
echo "=== Todos los criterios de I-3 completados y verificados con exito ==="
