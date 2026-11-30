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

**Autenticación.** `institution-directory` exige `JWT_SECRET`, `CONSENT_SERVICE_TOKEN` y `REPLICA_SERVICE_TOKEN`; `biometric-gateway` exige `CONSENT_SERVICE_TOKEN` y `attendance-engine` exige `REPLICA_SERVICE_TOKEN`. Ninguno tiene valor por defecto en el código y el servicio no arranca si faltan o tienen menos de 32 caracteres. Los valores de `.env.example` y `docker-compose.yml` son solo para desarrollo.
- El login verifica la contraseña contra un hash `scrypt$<sal>$<hash>`. Los usuarios sintéticos se siembran con `SEED_USER_PASSWORD` (o con `DEMO_ACCOUNT_SCRYPT_HASH`, un hash ya calculado en ese formato); sin ninguna de las dos no se siembran usuarios.
- `GET /api/v1/consent/:pin` y `GET /api/v1/internal/consent/:ie/:pin` solo aceptan el encabezado `x-service-token` con `CONSENT_SERVICE_TOKEN`; `GET /api/v1/internal/replica/export` solo acepta `REPLICA_SERVICE_TOKEN`. Cada token abre únicamente su endpoint.
- `POST /api/v1/consent/:pin/grant|revoke` exige un JWT de `ADMINISTRADOR`, `ESPECIALISTA_UGEL` o `DIRECTOR_IE`; el director solo gestiona docentes de su IE.
- En Helm, `auth.jwtSecret`, `auth.consentServiceToken` y `auth.replicaServiceToken` vacíos conservan el secreto existente del clúster o generan uno aleatorio.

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

### Verificaciones de reportes autenticadas

Para I-3, I-5, I-9 y el guion de demo, los scripts inician sesión una vez con la cuenta sintética de Personal UGEL usando `SEED_USER_PASSWORD` (o `SYNTHETIC_DEMO_PASSWORD`); `REPORTING_TOKEN` es opcional y, si se define, se usa en su lugar. No lo guarde en Git ni lo incluya en logs. Los reportes de una IE requieren su director o Personal UGEL; el acceso por checksum y la generación masiva requieren alcance UGEL. Las exportaciones registran el actor de la sesión: ya no utilizan el parámetro `generadoPor`.

### Sincronización de réplica

En Compose configure el mismo `REPLICA_SERVICE_TOKEN` en directorio y motor mediante un secreto aleatorio dedicado (al menos 32 caracteres; p. ej. 32 bytes en base64url sin relleno), enviado en el encabezado `x-service-token`. No use el secreto JWT ni guarde el valor en Git. Sin ese secreto no hay sincronización; una respuesta de redirección también se rechaza. Mantenga el tráfico de réplica en una red privada o protegida por TLS. Para I-4, solo en un entorno aislado con datos sintéticos, habilite `ENABLE_TEST_HOOKS=true` en el motor y suministre esa bandera y `SYNTHETIC_DEMO_PASSWORD` al guion. Sin `ENABLE_TEST_HOOKS=true`, `POST /api/v1/replica/force-stale` responde 404. Ningún servicio arranca sin `RABBITMQ_URL` ni `DATABASE_URL`, y el chart de Helm genera las contraseñas de Postgres y RabbitMQ y el `ALERTS_SERVICE_TOKEN` en el Secret. Mantenga la simulación deshabilitada fuera de esa prueba.

El receptor consulta el catálogo de dispositivos del directorio con un `DEVICE_SERVICE_TOKEN` dedicado (distinto de los demás, mismo formato y encabezado `x-service-token`); un serial no registrado o una IE distinta a la del catálogo envía el lote a cuarentena sin aceptarlo (SR-3), y sin una copia cargada del catálogo todo serial se trata como desconocido.

El receptor y el directorio requieren `CONSENT_SERVICE_TOKEN` para consultar el estado de procesamiento. Use un secreto aleatorio distinto (al menos 32 caracteres; p. ej. 32 bytes en base64url sin relleno), solo en la red interna o protegida por TLS. El receptor preserva para revisión las marcas cuya autorización no logra verificar. El alta de personal no autoriza automáticamente el procesamiento. Solo en una base aislada de prueba se pueden inicializar los fixtures con `ENABLE_SYNTHETIC_CONSENT_SEED=true` y un hash de cuentas sintéticas configurado.

### Aceptación B01: de la marca al Formato 01

En un host Linux de desarrollo con **Docker local**, Compose compatible con `!override` y Node 22+, ejecute desde el repositorio. No use un proyecto Compose existente: el verificador registra dos marcas sintéticas y exige que el periodo comience sin datos. El overlay no publica PostgreSQL ni RabbitMQ y limita los cuatro servicios HTTP a `127.0.0.1`.

```bash
read -r SYNTHETIC_DEMO_PASSWORD B01_DEMO_ACCOUNT_HASH B01_JWT_SECRET B01_REPLICA_SERVICE_TOKEN B01_CONSENT_SERVICE_TOKEN B01_DEVICE_SERVICE_TOKEN < <(
  node -e 'const {randomBytes,scryptSync}=require("node:crypto"); const secret=()=>randomBytes(32).toString("base64url"); const p=secret(),s=randomBytes(16); console.log([p,`scrypt$${s.toString("base64url")}$${scryptSync(p,s,64).toString("base64url")}`,secret(),secret(),secret(),secret()].join(" "))'
)
export SYNTHETIC_DEMO_PASSWORD B01_DEMO_ACCOUNT_HASH B01_JWT_SECRET B01_REPLICA_SERVICE_TOKEN B01_CONSENT_SERVICE_TOKEN B01_DEVICE_SERVICE_TOKEN
export B01_SYNTHETIC=true PORT_GATEWAY=13001 PORT_ENGINE=13002 PORT_DIRECTORY=13003 PORT_REPORTING=13004
project="ugel-b01-$(node -p 'require("node:crypto").randomBytes(6).toString("hex")')"
compose_b01() {
  docker --host unix:///var/run/docker.sock compose -p "$project" -f docker-compose.yml -f docker-compose.b01.yml "$@"
}
compose_b01 up -d --wait --wait-timeout 300 biometric-gateway attendance-engine institution-directory reporting &&
  node scripts/verify-b01.mjs
```

El resultado esperado es `B01: PASS`: tres inicios de sesión, alcance por IE, réplica operativa sin campos privados y una tardanza de 35 minutos que se refleja en el Formato 01. La misma marca presentada en la otra IE debe pasar a revisión y no contar como presencia. Si ayer es feriado en el calendario sintético, configure `B01_MARK_DATE=AAAA-MM-DD` con otro día de la ventana de ingesta de 72 horas. `compose_b01 down` detiene este proyecto sin eliminar sus volúmenes.

Para probar **el verificador**, no la integración, ejecute `node --test scripts/verify-b01.test.mjs`. Esas pruebas usan respuestas HTTP de prueba, no PostgreSQL ni RabbitMQ.

**Alternativa sin Docker:** use instancias desechables de PostgreSQL y RabbitMQ en loopback. Prepare las bases `gateway`, `engine`, `directory` y `reporting` en el clúster de prueba. Inicie cada paquete con `HTTP_BIND_HOST=127.0.0.1`, su `PORT`, su `DATABASE_URL` y la misma `RABBITMQ_URL` de prueba; gateway y motor deben apuntar al directorio mediante `DIRECTORY_URL`. Comparta JWT entre directorio, motor y reportes; use credenciales exclusivas de servicio para la réplica y el consentimiento. Inicialice las cuentas y consentimientos sintéticos solo en el directorio (`DEMO_ACCOUNT_SCRYPT_HASH` y `ENABLE_SYNTHETIC_CONSENT_SEED=true`, con `NODE_ENV=development`). Con los cuatro servicios listos, informe sus puertos mediante `PORT_GATEWAY`, `PORT_ENGINE`, `PORT_DIRECTORY` y `PORT_REPORTING`, y ejecute el mismo verificador.

### Aceptación S11: remisiones simultáneas

En un PostgreSQL local de prueba, cree una base vacía y desechable cuyo nombre empiece por `s11_acceptance_`. Configure `S11_PG_URL` con su URI `postgresql://` en `127.0.0.1` y un puerto explícito. No use una base existente de reportes. No se requiere RabbitMQ ni iniciar los demás servicios.

```bash
pnpm --filter @ugel/reporting-and-analytics exec vitest run test/monthly-submission-postgres.spec.ts
```

La prueba inicia los controladores de reporte y remisión en un puerto local, crea su esquema y usa bloqueos de PostgreSQL para que ambas solicitudes alcancen el intento de inserción antes de confirmar. Comprueba la constancia única, el historial, los conflictos y la reversión si no se puede guardar la auditoría inicial. La ejecución normal de Vitest omite esta suite si `S11_PG_URL` no está definida. El ejecutor no elimina la base.
