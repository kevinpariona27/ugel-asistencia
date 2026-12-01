#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/report-auth.sh"
require_reporting_token
# Cache statistics and invalidation are operational (ADMINISTRADOR only).
ADMIN_TOKEN="$(admin_token)"

REPORTING_URL="${REPORTING_URL:-http://localhost:${PORT_REPORTING:-3004}}"
GATEWAY_URL="${GATEWAY_URL:-http://localhost:${PORT_GATEWAY:-3001}}"
TIMEOUT_SECONDS="${VERIFY_TIMEOUT_SECONDS:-30}"

fetch_with_deadline() {
  local url="$1" deadline="$2" remaining=$((deadline - SECONDS))
  (( remaining > 0 )) || return 28
  curl --fail --silent --show-error --connect-timeout "$remaining" --max-time "$remaining" "$url"
}

wait_for_http() {
  local url="$1" label="$2" deadline=$((SECONDS + TIMEOUT_SECONDS))
  while :; do
    if fetch_with_deadline "$url" "$deadline" >/dev/null 2>&1; then
      echo "OK: $label responds at $url"
      return 0
    fi
    if (( SECONDS >= deadline )); then
      echo "ERROR: $label did not become healthy at $url within ${TIMEOUT_SECONDS}s" >&2
      return 1
    fi
    sleep 0.5
  done
}

echo "=== Verificacion I-5: Reporting + Formatos MINEDU (Anexos 03/04), CSV SHA-256 y Cache ADR-012 ==="
wait_for_http "$REPORTING_URL/health" "Reporting & Analytics service"

# -----------------------------------------------------------------------------
# 1. Dashboards y Estado "sin datos" explícito (RF-12, HU-01)
# -----------------------------------------------------------------------------
echo "--- 1. Estado 'sin datos' explícito y dashboards (RF-12, HU-01) ---"
sin_datos_resp="$(report_curl "$REPORTING_URL/api/v1/dashboards/ie/IE-SIN-DATOS-999?date=2026-11-18")"
python3 -c '
import json, sys
data = json.loads(sys.argv[1])
estado = data.get("estado")
assert data.get("sin_datos") is True, f"Esperaba sin_datos=True, obtuve {data}"
assert estado == "SIN_DATOS", f"Esperaba estado SIN_DATOS, obtuve {estado}"
assert data.get("presentes") == 0, "Presentes debe ser 0 en IE sin datos"
assert data.get("faltas") == 0, "Faltas debe ser 0 en IE sin datos"
assert "RF-12" in data.get("mensaje", ""), "Mensaje debe citar RF-12"
print("OK: Estado sin_datos=True reportado explicitamente sin asumir asistencia ni ocultar faltas (RF-12)")
' "$sin_datos_resp"

ugel_resp="$(report_curl "$REPORTING_URL/api/v1/dashboards/ugel")"
python3 -c '
import json, sys
data = json.loads(sys.argv[1])
assert "ies" in data, "Dashboard UGEL debe contener listado de II.EE."
assert "resumen" in data, "Dashboard UGEL debe contener resumen general"
print("OK: Dashboard consolidado UGEL operativo")
' "$ugel_resp"

# -----------------------------------------------------------------------------
# 2. Generación de Formato 01 (Anexo 03, R.S.G. N° 326-2017-MINEDU)
# -----------------------------------------------------------------------------
echo "--- 2. Formato 01 (Anexo 03) con Leyenda Normativa y Huelga Diferenciada ---"
f01_resp="$(report_curl "$REPORTING_URL/api/v1/reports/IE-001/2026-11/format01")"
python3 -c '
import json, sys
data = json.loads(sys.argv[1])
assert data.get("formato") == "FORMATO_01", "formato debe ser FORMATO_01"
assert data.get("anexo") == "ANEXO_03", "anexo debe ser ANEXO_03"
assert data.get("norma") == "R.S.G. N° 326-2017-MINEDU", "norma debe coincidir"
leyenda = data.get("leyendaNormativa", "")
assert "Interpretación propia conforme a la norma, pendiente de validación por especialista" in leyenda, f"Leyenda invalida: {leyenda}"
assert "filas" in data and len(data["filas"]) > 0, "Debe contener filas de docentes"
first = data["filas"][0]
assert "diasLaborados" in first, "Fila debe contener diasLaborados"
assert "tardanzasMinutos" in first, "Fila debe contener tardanzasMinutos"
assert "huelgaDias" in first, "Fila debe contener huelgaDias diferenciado (RF-10)"
print("OK: Formato 01 (Anexo 03) emitido con leyenda normativa obligatoria y huelga diferenciada")
' "$f01_resp"

# -----------------------------------------------------------------------------
# 3. Generación de Formato 02 (Anexo 04, Descuentos de Planilla)
# -----------------------------------------------------------------------------
echo "--- 3. Formato 02 (Anexo 04) de Descuentos con Plazo de 3 Días Hábiles ---"
f02_resp="$(report_curl "$REPORTING_URL/api/v1/reports/IE-001/2026-11/format02")"
python3 -c '
import json, sys
data = json.loads(sys.argv[1])
assert data.get("formato") == "FORMATO_02", "formato debe ser FORMATO_02"
assert data.get("anexo") == "ANEXO_04", "anexo debe ser ANEXO_04"
assert data.get("plazoRemisionDiasHabiles") == 3, "Plazo maximo debe ser 3 dias habiles (RF-11)"
assert data.get("remitidoDentroDePlazo") is True, "remitidoDentroDePlazo debe ser True"
assert "totalDescuentoIeSoles" in data, "Debe contener totalDescuentoIeSoles"
first = data["filas"][0]
assert "descuentoTardanzasSoles" in first, "Fila debe contener descuentoTardanzasSoles"
assert "descuentoInasistenciasSoles" in first, "Fila debe contener descuentoInasistenciasSoles"
assert "descuentoHuelgaSoles" in first, "Fila debe contener descuentoHuelgaSoles (RF-10)"
assert "totalDescuentoSoles" in first, "Fila debe contener totalDescuentoSoles"
print("OK: Formato 02 (Anexo 04) emitido con liquidacion de descuentos y regla de 3 dias habiles (RF-11)")
' "$f02_resp"

# -----------------------------------------------------------------------------
# 4. Exportación CSV con Checksum SHA-256 e Inmutabilidad (S4)
# -----------------------------------------------------------------------------
echo "--- 4. Exportación CSV con Checksum SHA-256 inmutable ---"
tmp_csv="/tmp/test_report_f01.csv"
headers_tmp="/tmp/test_headers.txt"

report_curl -D "$headers_tmp" "$REPORTING_URL/api/v1/reports/IE-001/2026-11/format01/export" -o "$tmp_csv"

header_checksum="$(grep -i "X-Checksum-SHA256:" "$headers_tmp" | tr -d '\r\n' | awk '{print $2}')"
[ -n "$header_checksum" ] || { echo "ERROR: Encabezado X-Checksum-SHA256 no encontrado en respuesta CSV"; exit 1; }

python3 -c '
import hashlib, sys
tmp_csv = sys.argv[1]
expected_checksum = sys.argv[2]
with open(tmp_csv, "rb") as f:
    content = f.read()
actual_checksum = hashlib.sha256(content).hexdigest()
assert actual_checksum == expected_checksum, f"Checksum mismatch: {actual_checksum} != {expected_checksum}"
# Validar BOM UTF-8
assert content.startswith(b"\xef\xbb\xbf"), "El archivo CSV debe iniciar con UTF-8 BOM"
print(f"OK: CSV verificado con SHA-256 exacto ({actual_checksum}) y UTF-8 BOM")
' "$tmp_csv" "$header_checksum"

# Consulta de reporte inmutable por checksum en la base de datos
report_by_hash="$(report_curl "$REPORTING_URL/api/v1/reports/checksum/$header_checksum")"
python3 -c '
import json, sys
data = json.loads(sys.argv[1])
assert data.get("checksum_sha256") == sys.argv[2], "Checksum en DB no coincide"
assert data.get("tipo") == "FORMATO_01", "Tipo en DB debe ser FORMATO_01"
print("OK: Persistencia inmutable del reporte confirmada en base de datos mediante su checksum SHA-256")
' "$report_by_hash" "$header_checksum"

# -----------------------------------------------------------------------------
# 5. Caché con Invalidación Granular por Evento (ADR-012 / S5)
# -----------------------------------------------------------------------------
echo "--- 5. Caché Granular e Invalidación Selectiva (ADR-012) ---"
# Calentamos la caché
report_curl "$REPORTING_URL/api/v1/dashboards/ie/IE-001?date=2026-11-18" >/dev/null
report_curl "$REPORTING_URL/api/v1/dashboards/ie/IE-002?date=2026-11-18" >/dev/null

stats_before="$(auth_curl "$ADMIN_TOKEN" "$REPORTING_URL/api/v1/cache/stats")"
python3 -c '
import json, sys
s = json.loads(sys.argv[1])
total = s.get("totalKeys", 0)
assert total >= 2, f"Caché debió almacenar al menos 2 claves, tiene {total}"
print(f"OK: Caché caliente con {total} claves")
' "$stats_before"

# Invalidar únicamente IE-001 para la fecha 2026-11-18
inval_resp="$(auth_curl "$ADMIN_TOKEN" -X POST -H 'Content-Type: application/json' -d '{"ieId":"IE-001","date":"2026-11-18"}' "$REPORTING_URL/api/v1/cache/invalidate")"
python3 -c '
import json, sys
inv = json.loads(sys.argv[1])
assert inv.get("ok") is True, f"Error en invalidacion: {inv}"
inv_keys = inv.get("invalidatedKeys", [])
assert any("IE-001" in k for k in inv_keys), f"Debió invalidar claves de IE-001: {inv_keys}"
assert not any("IE-002" in k for k in inv_keys), f"No debió invalidar claves de IE-002: {inv_keys}"
print(f"OK: Invalidación granular exitosa ({len(inv_keys)} claves invalidadas, resto preservado conforme a ADR-012)")
' "$inval_resp"

echo "=== Verificación I-5 completada EXITOSAMENTE ==="
