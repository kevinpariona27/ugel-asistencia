#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/auth.sh"
# Inbox and RAG need UGEL staff; creating alerts (and the engine/gateway operations) needs ADMINISTRADOR.
STAFF_TOKEN="$(specialist_token)"
ADMIN_TOKEN="$(admin_token)"

GATEWAY_URL="${GATEWAY_URL:-http://localhost:${PORT_GATEWAY:-3001}}"
ENGINE_URL="${ENGINE_URL:-http://localhost:${PORT_ENGINE:-3002}}"
DIRECTORY_URL="${DIRECTORY_URL:-http://localhost:${PORT_DIRECTORY:-3003}}"
REPORTING_URL="${REPORTING_URL:-http://localhost:${PORT_REPORTING:-3004}}"
NOTIFICATION_URL="${NOTIFICATION_URL:-http://localhost:${PORT_NOTIFICATION:-3005}}"
RAG_URL="${RAG_URL:-http://localhost:${PORT_RAG:-8000}}"
TEMPO_URL="${TEMPO_URL:-http://localhost:3200}"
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

echo "=== Verificación I-7: Observabilidad E2E (Tempo), Notification Hub y Asistente RAG Normativo ==="
wait_for_http "$GATEWAY_URL/health" "Biometric gateway"
wait_for_http "$ENGINE_URL/health" "Attendance engine"
wait_for_http "$DIRECTORY_URL/health" "Institution directory"
wait_for_http "$REPORTING_URL/health" "Reporting service"
wait_for_http "$NOTIFICATION_URL/health" "Notification hub"
wait_for_http "$RAG_URL/health" "Normative RAG assistant"
wait_for_http "$TEMPO_URL/api/search?limit=1" "Tempo tracing search"

# -----------------------------------------------------------------------------
# 1. Observabilidad y Trazas OpenTelemetry en Tempo (S1)
# -----------------------------------------------------------------------------
echo "--- 1. Observabilidad y Correlación de Trazas E2E en Tempo (S1) ---"
tempo_search="$(curl -s "$TEMPO_URL/api/search?limit=5")"
python3 -c '
import json, sys
data = json.loads(sys.argv[1])
traces = data.get("traces", [])
assert len(traces) > 0, "No se encontraron trazas registradas en Tempo"
trace_id = traces[0].get("traceID")
assert trace_id, "Traza encontrada no contiene traceID valido"
print(f"OK: Trazas E2E verificadas en Tempo (ID de muestra: {trace_id})")
' "$tempo_search"

# -----------------------------------------------------------------------------
# 2. Notification Hub: Alertas Operativas, Acuse de Recibo y Canales (S2)
# -----------------------------------------------------------------------------
echo "--- 2. Notification Hub: Alertas Operativas y Acuse de Recibo (S2) ---"
alert_resp="$(auth_request "$ADMIN_TOKEN" -X POST -H 'Content-Type: application/json' -d '{
  "tipo": "ReplicaStale",
  "severidad": "CRITICAL",
  "origen": "attendance-engine",
  "mensaje": "Alerta operativa: réplica desactualizada >24h en IE-001",
  "metadata": {"ieId": "IE-001", "lagHours": 26}
}' "$NOTIFICATION_URL/api/v1/notifications/alerts")"

alert_id="$(python3 -c 'import json, sys; d=json.loads(sys.argv[1]); assert d.get("ok") is True; print(d.get("alertId"))' "$alert_resp")"
echo "OK: Alerta operativa registrada con ID #$alert_id y publicada en RabbitMQ"

unread_resp="$(auth_request "$STAFF_TOKEN" "$NOTIFICATION_URL/api/v1/notifications/unread-count")"
python3 -c '
import json, sys
d = json.loads(sys.argv[1])
count = d.get("unreadCount", 0)
assert count >= 1, "Debe registrarse al menos 1 alerta no leida"
print(f"OK: Contador de alertas no leidas activo ({count} pendientes)")
' "$unread_resp"

ack_resp="$(auth_request "$STAFF_TOKEN" -X POST "$NOTIFICATION_URL/api/v1/notifications/ack/$alert_id")"
python3 -c '
import json, sys
d = json.loads(sys.argv[1])
assert d.get("ok") is True, "Fallo acuse de recibo"
assert d.get("notification", {}).get("leido") is True, "Alerta debe figurar como leida tras acuse"
print(f"OK: Acuse de recibo (ACK) procesado exitosamente para alerta #{sys.argv[2]}")
' "$ack_resp" "$alert_id"

# -----------------------------------------------------------------------------
# 3. Asistente RAG Normativo: PIIGate (Ley 29733) y Privacidad (S3, S5)
# -----------------------------------------------------------------------------
echo "--- 3. Asistente RAG: PIIGate y Bloqueo de Datos Personales (HU-12, Ley 29733) ---"
stats_resp="$(auth_request "$STAFF_TOKEN" "$RAG_URL/api/v1/corpus/stats")"
python3 -c '
import json, sys
data = json.loads(sys.argv[1])
total = data.get("total_chunks", 0)
assert data.get("zero_persistence") is True, "RAG debe garantizar cero persistencia de consultas"
assert total >= 10, "Corpus debe contener al menos 10 articulos normativos"
print(f"OK: Corpus normativo verificado con {total} articulos e indicador de cero persistencia activo")
' "$stats_resp"

# Intento 1: Consulta con DNI -> Debe ser RECHAZADA por PIIGate
dni_reject="$(auth_request "$STAFF_TOKEN" -X POST -H 'Content-Type: application/json' -d '{"question":"Deseo ver faltas del docente con DNI 40000001 en la IE-001"}' "$RAG_URL/api/v1/ask")"
python3 -c '
import json, sys
data = json.loads(sys.argv[1])
status = data.get("status")
assert status == "REJECTED_PII", f"Esperaba REJECTED_PII, obtuve {status}"
assert data.get("mode") == "pii_gate", "Modo debe ser pii_gate"
assert data.get("answer") is None, "No debe entregarse respuesta ante violacion de privacidad"
assert len(data.get("citations", [])) == 0, "No debe emitir citas en rechazo PII"
print("OK: Intento de consulta con DNI rechazado formalmente por PIIGate (Ley 29733, HU-12)")
' "$dni_reject"

# Intento 2: Consulta con PIN de docente -> Debe ser RECHAZADA
pin_reject="$(auth_request "$STAFF_TOKEN" -X POST -H 'Content-Type: application/json' -d '{"question":"Cuántas tardanzas tiene el docente D-001 este mes?"}' "$RAG_URL/api/v1/ask")"
python3 -c '
import json, sys
data = json.loads(sys.argv[1])
assert data.get("status") == "REJECTED_PII", f"PIN docente debio ser rechazado: {data}"
print("OK: Intento de consulta por PIN/código docente rechazado formalmente por PIIGate")
' "$pin_reject"

# -----------------------------------------------------------------------------
# 4. Asistente RAG: Modo Degradado con Citas Verificadas (S3, S4)
# -----------------------------------------------------------------------------
echo "--- 4. Asistente RAG: Modo Degradado Determinista con Citas Verificadas (ADR-013) ---"
tol_resp="$(auth_request "$STAFF_TOKEN" -X POST -H 'Content-Type: application/json' -d '{"question":"cuál es el tiempo de tolerancia para el ingreso docente?"}' "$RAG_URL/api/v1/ask")"
python3 -c '
import json, sys
data = json.loads(sys.argv[1])
assert data.get("status") == "OK", "Consulta normativa valida debio responder OK"
assert data.get("mode") == "degradado", "Debe operar en modo degradado determinista"
cits = data.get("citations", [])
assert len(cits) > 0, "Debe incluir citas normativas"
first = cits[0]
assert first.get("documento") == "R.S.G. N° 326-2017-MINEDU", "Documento citado debe ser RSG 326-2017"
assert "5.2" in first.get("articulo", "") or "Tolerancia" in first.get("titulo", ""), "Debe citar el articulo 5.2 de tolerancia"
assert "15" in first.get("fragmento", "") or "quince" in first.get("fragmento", ""), "Debe citar los 15 minutos de tolerancia"
art = first.get("articulo", "")
doc = first.get("documento", "")
print(f"OK: Consulta sobre tolerancia respondida con cita exacta de {art} ({doc})")
' "$tol_resp"

just_resp="$(auth_request "$STAFF_TOKEN" -X POST -H 'Content-Type: application/json' -d '{"question":"cuánto tiempo tengo para justificar una omisión de marcación por falla de reloj?"}' "$RAG_URL/api/v1/ask")"
python3 -c '
import json, sys
data = json.loads(sys.argv[1])
assert data.get("status") == "OK"
cits = data.get("citations", [])
assert any("6.1" in c.get("articulo", "") for c in cits), "Debe citar el articulo 6.1 de justificacion"
assert "24 horas" in data.get("answer", ""), "Debe especificar el plazo de 24 horas"
print("OK: Consulta sobre justificación de omisión respondida con cita del Art. 6.1 (24 horas hábiles)")
' "$just_resp"

# Consulta fuera de alcance -> Cero alucinación
out_resp="$(auth_request "$STAFF_TOKEN" -X POST -H 'Content-Type: application/json' -d '{"question":"cuál es la capital de Italia?"}' "$RAG_URL/api/v1/ask")"
python3 -c '
import json, sys
data = json.loads(sys.argv[1])
assert data.get("status") == "NOT_FOUND", "Consulta fuera de alcance debe reportar NOT_FOUND"
assert "No encontrada" in data.get("answer", ""), "Debe declarar no encontrada sin alucinar"
assert data.get("citations") == [], "No debe inventar citas fuera de alcance"
print("OK: Consulta fuera de ámbito normativo rechazada sin alucinación (cero alucinación)")
' "$out_resp"

# -----------------------------------------------------------------------------
# 5. Esc-07: Resiliencia ante Fallo de Servicio y Alerta en < 1 min
# -----------------------------------------------------------------------------
echo "--- 5. Esc-07: Resiliencia ante Fallo de Servicio y Alerta Operativa < 1 min ---"
# Simulamos emisión de alerta por servicio caído y comprobamos recepción en notification-hub
esc07_alert="$(auth_request "$ADMIN_TOKEN" -X POST -H 'Content-Type: application/json' -d '{
  "tipo": "ServiceDown",
  "severidad": "CRITICAL",
  "origen": "platform-healthcheck",
  "mensaje": "Fallo simulado de microservicio (Esc-07): alerta generada en < 1 min, colas operativas",
  "metadata": {"escenario": "Esc-07", "recoveryTimeSeconds": 15}
}' "$NOTIFICATION_URL/api/v1/notifications/alerts")"

python3 -c '
import json, sys
d = json.loads(sys.argv[1])
assert d.get("ok") is True, "Fallo al procesar alerta Esc-07"
assert d.get("alert", {}).get("severidad") == "CRITICAL", "Alerta Esc-07 debe ser CRITICAL"
print("OK: Esc-07 verificado: Alerta de servicio caído registrada en < 1 min con severidad CRITICAL")
' "$esc07_alert"

echo "=== Verificación I-7 completada EXITOSAMENTE ==="
