#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/report-auth.sh"
# Login password of the synthetic accounts: SEED_USER_PASSWORD (or SYNTHETIC_DEMO_PASSWORD in the B01 environment).
SEED_USER_PASSWORD="${SEED_USER_PASSWORD:-${SYNTHETIC_DEMO_PASSWORD:-}}"
: "${SEED_USER_PASSWORD:?Configure SEED_USER_PASSWORD (the synthetic account password) before running I-4.}"
if [[ "${ENABLE_TEST_HOOKS:-}" != true ]]; then
  echo "ERROR: I-4 requires ENABLE_TEST_HOOKS=true in an isolated synthetic environment." >&2
  exit 1
fi

GATEWAY_URL="${GATEWAY_URL:-http://localhost:${PORT_GATEWAY:-3001}}"
DIRECTORY_URL="${DIRECTORY_URL:-http://localhost:${PORT_DIRECTORY:-3003}}"
ENGINE_URL="${ENGINE_URL:-http://localhost:${PORT_ENGINE:-3002}}"
# Must match the CONSENT_SERVICE_TOKEN given to institution-directory (dev-only default, same as docker-compose).
CONSENT_SERVICE_TOKEN="${CONSENT_SERVICE_TOKEN:-dev_only_consent_token_change_me_0123456789}"
TIMEOUT_SECONDS="${VERIFY_TIMEOUT_SECONDS:-30}"
E2E_TIMEOUT_SECONDS="${VERIFY_E2E_TIMEOUT_SECONDS:-5}"

fetch_with_deadline() {
  local url="$1" deadline="$2"
  local remaining=$((deadline - SECONDS))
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

echo "=== Verificacion I-4: Directory completo, Réplica, RBAC real (Esc-04) y Consentimientos (Ley 29733) ==="
wait_for_http "$DIRECTORY_URL/health" "Institution directory"
wait_for_http "$GATEWAY_URL/health" "Biometric gateway"
wait_for_http "$ENGINE_URL/health" "Attendance engine"

# -----------------------------------------------------------------------------
# 1. Autenticación y Emisión de Tokens JWT RBAC
# -----------------------------------------------------------------------------
echo "--- 1. Autenticación JWT y Roles RBAC ---"
token_dir_001="$(login_token "$SEED_DIRECTOR_IE001_EMAIL")"
token_dir_002="$(login_token "$SEED_DIRECTOR_IE002_EMAIL")"
token_especialista="$(login_token "$SEED_SPECIALIST_EMAIL")"
# Replica operations (status, sync, force-stale) are operational: ADMINISTRADOR.
token_admin="$(login_token "$SEED_ADMIN_EMAIL")"
echo "OK: Tokens emitidos correctamente para Director IE-001, Director IE-002 y Especialista UGEL"

# El login rechaza contraseñas incorrectas y ausentes (C1)
status_bad_pwd="$(curl -s -o /dev/null -w "%{http_code}" -H 'Content-Type: application/json' -d '{"email":"especialista@ugel.gob.pe","password":"incorrecta"}' "$DIRECTORY_URL/api/v1/auth/login")"
status_no_pwd="$(curl -s -o /dev/null -w "%{http_code}" -H 'Content-Type: application/json' -d '{"email":"especialista@ugel.gob.pe"}' "$DIRECTORY_URL/api/v1/auth/login")"
[ "$status_bad_pwd" -eq 401 ] && [ "$status_no_pwd" -eq 401 ] || { echo "ERROR: login aceptó credenciales inválidas ($status_bad_pwd / $status_no_pwd)"; exit 1; }
echo "OK: Login rechaza contraseña incorrecta y ausente (HTTP 401)"

# Endpoints internos y de consentimiento exigen credenciales (C3/C4)
status_export="$(curl -s -o /dev/null -w "%{http_code}" "$DIRECTORY_URL/api/v1/internal/replica/export")"
status_consent_get="$(curl -s -o /dev/null -w "%{http_code}" "$DIRECTORY_URL/api/v1/consent/D-001")"
status_consent_post="$(curl -s -o /dev/null -w "%{http_code}" -X POST "$DIRECTORY_URL/api/v1/consent/D-001/grant")"
[ "$status_export" -eq 401 ] && [ "$status_consent_get" -eq 401 ] && [ "$status_consent_post" -eq 401 ] || { echo "ERROR: endpoint sin credenciales respondió ($status_export / $status_consent_get / $status_consent_post)"; exit 1; }
echo "OK: Exportación interna y consentimiento rechazan llamadas sin credenciales (HTTP 401)"

# -----------------------------------------------------------------------------
# 2. Control Multi-Tenant estricto de IE (Esc-04)
# -----------------------------------------------------------------------------
echo "--- 2. Aislamiento Multi-Tenant y Barrera de IE (Esc-04) ---"
# Director IE-001 accediendo a IE-001 -> 200 OK
status_own="$(auth_status "$token_dir_001" "$DIRECTORY_URL/api/v1/ie/IE-001/docentes")"
[ "$status_own" -eq 200 ] || { echo "ERROR: Director IE-001 no pudo acceder a su propia IE (HTTP $status_own)"; exit 1; }
echo "OK: Director IE-001 autorizado a su propia IE (HTTP 200)"

# Director IE-001 intentando acceder a IE-002 -> 403 Forbidden
status_cross="$(auth_status "$token_dir_001" "$DIRECTORY_URL/api/v1/ie/IE-002/docentes")"
[ "$status_cross" -eq 403 ] || { echo "ERROR: Falló barrera multi-tenant; cruce de IE devolvió HTTP $status_cross (esperado 403)"; exit 1; }
echo "OK: Cruce de IE denegado con HTTP 403 Forbidden para Director IE-001 sobre IE-002 (Esc-04)"

# Director IE-002 accediendo a IE-002 -> 200 OK
status_dir2="$(auth_status "$token_dir_002" "$DIRECTORY_URL/api/v1/ie/IE-002/docentes")"
[ "$status_dir2" -eq 200 ] || { echo "ERROR: Director IE-002 no pudo acceder a IE-002 (HTTP $status_dir2)"; exit 1; }
echo "OK: Director IE-002 autorizado a IE-002 (HTTP 200)"

# Especialista UGEL con acceso global a IE-001 e IE-002 -> 200 OK
status_esp1="$(auth_status "$token_especialista" "$DIRECTORY_URL/api/v1/ie/IE-001/docentes")"
status_esp2="$(auth_status "$token_especialista" "$DIRECTORY_URL/api/v1/ie/IE-002/docentes")"
[ "$status_esp1" -eq 200 ] && [ "$status_esp2" -eq 200 ] || { echo "ERROR: Especialista UGEL denegado en acceso global ($status_esp1 / $status_esp2)"; exit 1; }
echo "OK: Especialista UGEL con acceso global a todas las II.EE. (HTTP 200)"

# Verificación de registro en tabla de auditoría (RF-18)
audit_logs="$(auth_request "$token_especialista" "$DIRECTORY_URL/api/v1/audit/logs?limit=5")"
python3 -c '
import json, sys
logs = json.loads(sys.argv[1])
cross_attempt = next((l for l in logs if l.get("target_ie") == "IE-002" and l.get("granted") is False), None)
assert cross_attempt, "No se encontró registro de auditoría para el cruce de IE denegado"
assert cross_attempt.get("reason") == "cross_ie_access_denied", f"Razón inesperada: {cross_attempt}"
' "$audit_logs"
echo "OK: Intento no autorizado registrado de forma inmutable en tabla de auditoría (RF-18)"

# -----------------------------------------------------------------------------
# 3. Gate de Consentimiento en Biometric Gateway (Ley 29733 / RF-17)
# -----------------------------------------------------------------------------
echo "--- 3. Gate de Consentimiento Ley 29733 ---"
# Asegurar estado base: D-001 otorgado, D-020 revocado
REPORTING_TOKEN="$token_especialista" report_curl -X POST "$DIRECTORY_URL/api/v1/consent/D-001/grant" >/dev/null
REPORTING_TOKEN="$token_especialista" report_curl -X POST "$DIRECTORY_URL/api/v1/consent/D-020/revoke" >/dev/null
sleep 1.2

# D-001 tiene consentimiento otorgado
consent_d1="$(curl --fail --silent --show-error -H "x-service-token: $CONSENT_SERVICE_TOKEN" "$DIRECTORY_URL/api/v1/consent/D-001")"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["otorgado"] is True, f"D-001 fallo: {d}"' "$consent_d1"

# D-020 tiene consentimiento revocado
consent_d20="$(curl --fail --silent --show-error -H "x-service-token: $CONSENT_SERVICE_TOKEN" "$DIRECTORY_URL/api/v1/consent/D-020")"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["otorgado"] is False, f"D-020 fallo: {d}"' "$consent_d20"
echo "OK: Estado de consentimiento consultable: D-001 (OTORGADO), D-020 (REVOCADO)"

# Autorizar a D-001 en IE-001 no permite aceptarlo como trabajador de IE-002.
# SIM-0002 is the registered device of IE-002: the batch passes the catalog check and reaches the consent gate.
cross_serial="$(device_serial_for_ie IE-002)"
cross_timestamp="$(fresh_timestamp "$(date -u +%F)" "$(date -u +%T)")"
cross_result="$(curl --fail --silent --show-error -H 'Content-Type: application/json' \
  -d "{\"deviceSerial\":\"$cross_serial\",\"ieId\":\"IE-002\",\"marks\":[{\"userPin\":\"D-001\",\"type\":\"IN\",\"deviceTimestamp\":\"$cross_timestamp\"}]}" \
  "$GATEWAY_URL/api/v1/ingest/simulate")"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["accepted"] == 0 and d["forReview"] == 1, d' "$cross_result"
echo "OK: Una autorización de otra IE no permite aceptar la marcación"

# SR-3: a serial missing from the catalog, or a batch for another IE than the catalog's, is quarantined, never accepted.
unknown_timestamp="$(fresh_timestamp "$(date -u +%F)" "$(date -u +%T)")"
unknown_result="$(curl --fail --silent --show-error -H 'Content-Type: application/json' \
  -d "{\"deviceSerial\":\"UNREGISTERED-$RANDOM$RANDOM\",\"ieId\":\"IE-001\",\"marks\":[{\"userPin\":\"D-001\",\"type\":\"IN\",\"deviceTimestamp\":\"$unknown_timestamp\"}]}" \
  "$GATEWAY_URL/api/v1/ingest/simulate")"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["accepted"] == 0 and d["quarantined"] == 1, d' "$unknown_result"
mismatch_result="$(curl --fail --silent --show-error -H 'Content-Type: application/json' \
  -d "{\"deviceSerial\":\"$(device_serial_for_ie IE-001)\",\"ieId\":\"IE-002\",\"marks\":[{\"userPin\":\"D-001\",\"type\":\"IN\",\"deviceTimestamp\":\"$unknown_timestamp\"}]}" \
  "$GATEWAY_URL/api/v1/ingest/simulate")"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["accepted"] == 0 and d["quarantined"] == 1, d' "$mismatch_result"
echo "OK: Serial no registrado y lote con IE distinta al catalogo van a cuarentena sin aceptarse (SR-3)"

# Ingesta de D-020 (sin consentimiento): debe ser enviada a FOR_REVIEW sin descarte
# SIM-0005 is the registered device of IE-005 (D-020 belongs to that IE).
serial_gate="$(device_serial_for_ie IE-005)"
ts_now="$(fresh_timestamp "$(date -u +%F)" "$(date -u +%T)")"
batch_no_consent="$(cat <<EOF
{
  "deviceSerial": "$serial_gate",
  "ieId": "IE-005",
  "marks": [
    {"userPin": "D-020", "type": "IN", "deviceTimestamp": "$ts_now"}
  ]
}
EOF
)"
resp_no_consent="$(curl -s -H 'Content-Type: application/json' -d "$batch_no_consent" "$GATEWAY_URL/api/v1/ingest/simulate")"
python3 -c '
import json, sys
d = json.loads(sys.argv[1])
assert d.get("accepted") == 0, f"D-020 sin consentimiento no debió ser aceptado: {d}"
assert d.get("forReview") == 1, f"D-020 sin consentimiento debió pasar a FOR_REVIEW: {d}"
' "$resp_no_consent"
echo "OK: Marcación de docente sin consentimiento clasificada a FOR_REVIEW (cero pérdida, Ley 29733)"

# Otorgar consentimiento a D-020 y reenviar nueva marcación
REPORTING_TOKEN="$token_especialista" report_curl -X POST "$DIRECTORY_URL/api/v1/consent/D-020/grant" >/dev/null
sleep 1.2
ts_now2="$(fresh_timestamp "$(date -u +%F)" "$(date -u +%T)")"
batch_with_consent="$(cat <<EOF
{
  "deviceSerial": "$serial_gate",
  "ieId": "IE-005",
  "marks": [
    {"userPin": "D-020", "type": "IN", "deviceTimestamp": "$ts_now2"}
  ]
}
EOF
)"
resp_with_consent="$(curl -s -H 'Content-Type: application/json' -d "$batch_with_consent" "$GATEWAY_URL/api/v1/ingest/simulate")"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d.get("accepted") == 1, f"expected accepted=1, got {d}"' "$resp_with_consent"
echo "OK: Marcación aceptada tras actualizar el consentimiento"

# Re-revocar consentimiento de D-020 para mantener invariante
REPORTING_TOKEN="$token_especialista" report_curl -X POST "$DIRECTORY_URL/api/v1/consent/D-020/revoke" >/dev/null
sleep 1.2

# -----------------------------------------------------------------------------
# 4. MasterDataChanged y Sincronización de Réplica en Attendance Engine
# -----------------------------------------------------------------------------
echo "--- 4. MasterDataChanged y Sincronización de Réplica (_replica_*) ---"
# Director registra nuevo docente en IE-001
new_docente_pin="TEST-$(python3 -c 'import uuid; print(uuid.uuid4().hex[:12])')"
REPORTING_TOKEN="$token_dir_001" report_curl -H 'Content-Type: application/json' \
  -d "{\"codigo\":\"$new_docente_pin\",\"nombre\":\"Docente Repl Integracion\",\"dni\":\"77889900\",\"apellidos\":\"Perez Test\"}" \
  "$DIRECTORY_URL/api/v1/ie/IE-001/docentes" >/dev/null
new_consent="$(curl --fail --silent --show-error -H "x-service-token: $CONSENT_SERVICE_TOKEN" "$DIRECTORY_URL/api/v1/consent/$new_docente_pin")"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["estado"] == "NO_REGISTRADO" and d["otorgado"] is False, d' "$new_consent"
echo "OK: El alta de un docente no crea consentimiento automáticamente"

# Esperar que attendance-engine replique el docente vía RabbitMQ MasterDataChanged
deadline=$((SECONDS + E2E_TIMEOUT_SECONDS + 2))
while :; do
  # The replica is an OPERACION resource (ADMINISTRADOR only, specs/002); directors get 403.
  replica_docentes="$(REPORTING_TOKEN="$token_admin" report_curl "$ENGINE_URL/api/v1/replica/docentes/IE-001" || true)"
  if TARGET="$new_docente_pin" python3 -c '
import json, os, sys
docentes = json.loads(sys.argv[1]) if sys.argv[1] else []
target = os.environ["TARGET"]
match = next((d for d in docentes if d.get("codigo") == target), None)
if not match:
    sys.exit(1)
' "$replica_docentes" 2>/dev/null; then
    echo "OK: Docente $new_docente_pin replicado en _replica_docentes de attendance-engine tras MasterDataChanged"
    break
  fi
  if (( SECONDS >= deadline )); then
    echo "ERROR: Docente $new_docente_pin no apareció en la réplica del engine a tiempo" >&2
    exit 1
  fi
  sleep 0.3
done

# -----------------------------------------------------------------------------
# 5. Detección de Umbral de Desfase de Réplica (>24 h) y Alerta ReplicaStale
# -----------------------------------------------------------------------------
echo "--- 5. Umbral de 24 h y Alerta ReplicaStale ---"
# Estado inicial: réplica fresca
status_fresh="$(REPORTING_TOKEN="$token_admin" report_curl "$ENGINE_URL/api/v1/replica/status")"
python3 -c '
import json, sys
d = json.loads(sys.argv[1])
assert d["isStale"] is False, f"La réplica debería estar fresca: {d}"
assert d["alert"] is None, f"No debería haber alerta activa: {d}"
' "$status_fresh"
echo "OK: Réplica en estado fresco (isStale=false, alert=null)"

# Simular desfase forzado de 25 horas
status_stale="$(REPORTING_TOKEN="$token_admin" report_curl -H 'Content-Type: application/json' -d '{"hours":25}' "$ENGINE_URL/api/v1/replica/force-stale")"
python3 -c '
import json, sys
d = json.loads(sys.argv[1])
assert d["isStale"] is True, f"La réplica debería marcarse stale: {d}"
assert d["alert"] == "ReplicaStale", f"Alerta ReplicaStale esperada: {d}"
' "$status_stale"
echo "OK: Alerta operativa ReplicaStale activada automáticamente al superar umbral de 24 h"

# Recuperar réplica sincronizando desde directory
recover_resp="$(REPORTING_TOKEN="$token_admin" report_curl -X POST "$ENGINE_URL/api/v1/replica/sync")"
status_recovered="$(REPORTING_TOKEN="$token_admin" report_curl "$ENGINE_URL/api/v1/replica/status")"
python3 -c '
import json, sys
d = json.loads(sys.argv[1])
assert d["isStale"] is False, f"La réplica debió recuperarse: {d}"
assert d["alert"] is None
' "$status_recovered"
echo "OK: Réplica recuperada con éxito tras sincronización (alerta disipada)"

echo "=== Todos los criterios de I-4 completados y verificados con éxito ==="
