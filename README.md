# UGEL Asistencia — Monorepo de Implementación (Fase 4 Completa)

Repositorio de código y despliegue del Sistema de Asistencia Docente de la UGEL Huamanga (ADR-014).
La especificación de arquitectura y análisis vive en el repositorio hermano `ugel-huamanga-asistenciav_final`.

> **Regla permanente:** Solo **datos sintéticos** en este repositorio y **ningún secreto** (`.env.example` → `.env`, ajuste 4 de la Fase 4).

---

## 1. Microservicios del Dominio (ADR-001, ADR-002, ADR-014)

| Servicio | Path | Puerto | Estado Final (I-9) |
|---|---|---|---|
| **biometric-gateway** | `services/biometric-gateway` | 3001 | ✅ **REAL**: Ingesta idempotente por clave compuesta, buffer local, clasificación de desvío/fuera de ventana (`FOR_REVIEW`), cuarentena de tramas corruptas. |
| **attendance-engine** | `services/attendance-engine` | 3002 | ✅ **REAL**: Motor de reglas R.S.G. N° 326-2017, consolidación, justificaciones de 24 h, cálculo de descuentos con huelga diferenciada y outbox atómico a RabbitMQ. |
| **institution-directory** | `services/institution-directory` | 3003 | ✅ **REAL**: Catálogo de 93 II.EE., docentes y turnos; autenticación JWT con RBAC estricto multi-tenant (Esc-04: cruce de IE bloqueado con 403 y auditado). |
| **reporting-and-analytics** | `services/reporting-and-analytics` | 3004 | ✅ **REAL**: Dashboards IE y UGEL con estado "sin datos" explícito (RF-12), Formatos 01/02 MINEDU, exportación CSV con SHA-256 y generación masiva de 93 II.EE. < 1 min. |
| **notification-hub** | `services/notification-hub` | 3005 | ✅ **REAL**: Gestor multi-tópico de alertas operativas (`ReplicaStale`, fallos de enlace, caídas de servicio), acuse de recibo (ACK) y auditoría. |
| **normative-rag-assistant** | `services/normative-rag-assistant` | 8000 | ✅ **REAL**: Asistente normativo FastAPI con PIIGate (bloqueo estricto de DNI/nombres según Ley 29733 / HU-12), 11 artículos citados y modo degradado determinista sin alucinación. |
| **web-portal** | `apps/web-portal` | 8080 | ✅ **REAL**: Dashboard React para directores y especialistas UGEL, actualización de marcaciones en vivo. |
| **device-simulator** | `tools/device-simulator` | — | ✅ **REAL**: Simulador escalado a 93 dispositivos biométricos simultáneos (Esc-02 p95 < 1s) con los 4 modos de fallo (`link_cut`, `duplicates_in_window`, `clock_drift`, `stale_batch`). |

---

## 2. Matriz de Atributos de Calidad y Escenarios (Esc-01 … Esc-10)

| Escenario | Descripción | Verificación | Evidencia Observable |
|---|---|---|---|
| **Esc-01** | Disponibilidad ante corte de red: buffer local y retransmisión sin pérdida | ✅ **REAL** | `make verify-i2` / `make verify-i6`: 0 marcaciones perdidas tras reconexión. |
| **Esc-02** | Pico de ingesta matinal simultánea de 93 dispositivos | ✅ **REAL** | `make verify-i6`: 93 lotes procesados con p95 = 667 ms (< 1 000 ms limit), DLQ vacía. |
| **Esc-03** | Carga de consultas concurrentes: 1 000 VUs sobre dashboards | ✅ **REAL** | `make verify-i9` (suite k6): p95 < 500 ms y tasa de error < 0.1%. |
| **Esc-04** | Aislamiento multi-tenant y RBAC: cruce entre II.EE. denegado | ✅ **REAL** | `make verify-i4`: Acceso cruzado a docentes de otra IE rechazado con HTTP 403 Forbidden y auditado. |
| **Esc-05** | Generación de reportes normativos para 93 II.EE. en < 1 min | ✅ **REAL** | `make verify-i9`: 93 pares de Formatos 01/02 generados en ~1.5 segundos (< 60 s). |
| **Esc-06** | Extensibilidad de adaptadores de biométricos sin tocar dominio | ✅ **REAL** | `packages/contracts` desacoplado de `biometric-gateway`; parser tolerante versionado. |
| **Esc-07** | Resiliencia ante caída de servicio y alerta en < 1 min | ✅ **REAL** | `make verify-i7`: RabbitMQ acumula eventos sin pérdida y emite alerta CRITICAL en < 1 min. |
| **Esc-08** | Verificación de concurrencia progresiva (100 → 500 → 1 000 VUs) | ✅ **REAL** | `tools/load-tests/k6-suite.js`: Medición de curvas p50, p95 y p99. |
| **Esc-09** | Drenado de buffer tras pérdida de enlace sin duplicados | ✅ **REAL** | `make verify-i2`: Reconciliación al 100% sin duplicación en consolidado diario. |
| **Esc-10** | Reconciliación con mezcla de marcaciones nuevas y duplicadas | ✅ **REAL** | `make verify-i2`: Idempotencia determinista; retransmission_count registrado. |

---

## 3. Infraestructura y Despliegue (ADR-006, ADR-011)

### Entorno de Desarrollo Diario (Docker Compose)
Levanta todos los servicios y observabilidad con un comando en la VM Ubuntu:
```bash
cp .env.example .env
make up
```

**Autenticación.** `institution-directory` exige `JWT_SECRET` y `SERVICE_TOKEN`; `biometric-gateway` y `attendance-engine` exigen `SERVICE_TOKEN`. Ninguno tiene valor por defecto en el código y el servicio no arranca si faltan o tienen menos de 32 caracteres. Los valores de `.env.example` y `docker-compose.yml` son solo para desarrollo.
- El login verifica la contraseña contra un hash scrypt. Los usuarios sintéticos se siembran con `SEED_USER_PASSWORD`; sin esa variable no se siembran usuarios.
- `GET /api/v1/consent/:pin` y `/api/v1/internal/*` solo aceptan el encabezado `x-service-token` con el `SERVICE_TOKEN`.
- `POST /api/v1/consent/:pin/grant|revoke` exige un JWT de `ADMINISTRADOR`, `ESPECIALISTA_UGEL` o `DIRECTOR_IE`; el director solo gestiona docentes de su IE.
- En Helm, `auth.jwtSecret` y `auth.serviceToken` vacíos conservan el secreto existente del clúster o generan uno aleatorio.

### Entorno Kubernetes Local (k3d + Terraform + Helm)
- **Terraform** (`deploy/terraform/`): Gestiona el ciclo de vida del clúster k3d, namespaces y ConfigMaps (`terraform apply` exit 0).
- **Helm Charts** (`deploy/helm/ugel-asistencia`): Despliegue de los 9 microservicios con límites de recursos ajustados al perfil demo (< 2.5 GiB RAM).
- **Herramientas**: `kubectl` v1.31.2, `k3d` v5.9.0, `helm` v3.22.1, `terraform` v1.9.8.
- **Huella de memoria k3d**: Medida en **~773 MiB** en reposo operativo.

### Pipeline CI/CD de 9 Etapas (`.github/workflows/ci.yml`)
1. `stage-1-lint`: Typecheck y validación estática de tipos en todo el monorepo.
2. `stage-2-unit-tests`: Ejecución de tests en Vitest (Node) y pytest (FastAPI).
3. `stage-3-contract-tests`: Validación de esquemas y eventos OpenAPI (`@ugel/contracts`).
4. `stage-4-security-sast`: Auditoría de dependencias y escaneo de secretos.
5. `stage-5-build`: Compilación y empaquetado de artefactos TypeScript y React.
6. `stage-6-container-build`: Construcción paralela de imágenes Docker por microservicio.
7. `stage-7-container-scan`: Inspección y verificación de manifiestos de contenedores.
8. `stage-8-iac-validation`: `terraform fmt -check`, `validate` y `helm lint` sin errores.
9. `stage-9-deploy-verify`: Renderizado y verificación de despliegue K8s reproducible.

---

## 4. Distinción Canónica (REAL / DOCUMENTADO / NO VERIFICADO)

| Componente / Aspecto | Clasificación | Justificación y Mitigación |
|---|---|---|
| Microservicios y Base de Datos (6 servicios + PostgreSQL + RabbitMQ) | **REAL** | Ejecutados en contenedores Linux, probados con suites de verificación y tests unitarios verdes. |
| Idempotencia, Pérdida Cero y 4 Modos de Fallo | **REAL** | Verificados mediante inyectores de fallo reproducibles (`verify-i2`, `verify-i6`). |
| Reglas Normativas R.S.G. N° 326-2017-MINEDU y Formatos 01/02 | **REAL** | Interpretación propia implementada y verificada contra fixtures normativos (Anexos 03 y 04). |
| Asistente RAG con PIIGate y Cero Persistencia | **REAL** | Validado con pruebas de rechazo de DNI y citas textuales de 11 artículos sin alucinación. |
| Clúster Kubernetes k3d e IaC (Terraform + Helm) | **REAL** | Clúster `ugel-k3d-cluster` aprovisionado localmente, verificado con `make verify-i8`. |
| Protocolo MB560-VL sobre hardware físico | **NO VERIFICADO** | Conforme a especificación pública (`CONFORME A ESPECIFICACION PUBLICA — NO VALIDADO CONTRA EL MB560-VL`), mitigado por diseño con parser tolerante y cuarentena. |
| Servidor Central UGEL / Topología ADMS | **DOCUMENTADO / PENDIENTE DE CAMPO** | Supuestos S-1 a S-5 documentados con impacto y mitigación; integración desacoplada por adaptador. |
| Nube de Producción Google Cloud (GKE + Cloud SQL Chile) | **DOCUMENTADO** | Diseñado en `southamerica-west1` para cumplimiento estricto del art. 15 de la Ley 29733 (ADR-009). No ejecutado en nube comercial por restricciones de costo académico. |

---

## 5. Comandos de Verificación Automatizada

Todos los incrementos cuentan con suites automatizadas ejecutables en la VM:

```bash
make verify     # I-1: Walking skeleton horizontal e ingesta básica
make verify-i2  # I-2: Idempotencia, pérdida cero y cuarentena
make verify-i3  # I-3: Dominio del engine, incidencias y descuentos R.S.G. 326-2017
make verify-i4  # I-4: Directory, réplica, RBAC real multi-tenant y consentimientos Ley 29733
make verify-i5  # I-5: Reporting, Formatos MINEDU 01/02 y cache granular
make verify-i6  # I-6: Simulador a escala 93 II.EE. (p95 < 1s) y 4 modos de fallo
make verify-i7  # I-7: Observabilidad E2E en Tempo, Notification Hub y RAG con PIIGate
make verify-i8  # I-8: Clúster k3d, IaC (Terraform/Helm), CI/CD 9 etapas y presupuesto
make verify-i9  # I-9: Cierre, Formatos 93 II.EE. < 1 min, suite k6 y Guion de Demo

# Ejecución del Guion de Demostración Completo (Plan B):
bash scripts/run-demo.sh
```
