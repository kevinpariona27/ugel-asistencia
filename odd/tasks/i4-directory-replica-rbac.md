# Feature: I-4 — Directory completo + réplica + RBAC real
Incremento I-4 del plan de implementación de UGEL Huamanga.
Implementación en monorepo `ugel-asistencia` (ADR-003, ADR-004, ADR-009, Esc-04, Ley 29733, RF-17, RF-18).

## Specs

- S1: "Catálogos completos en institution-directory (II.EE., docentes, asignaciones, dispositivos, consentimientos Ley 29733) con endpoints CRUD auditables."
- S2: "Autenticación y matriz RBAC multi-tenant estricta (Esc-04): token con rol y alcance de IE (DIRECTOR_IE limitado a su propia IE; cruce de IE denegado con HTTP 403 y registro en auditoría; ESPECIALISTA_UGEL/ADMINISTRADOR con acceso global)."
- S3: "Publicación de eventos `MasterDataChanged v1` y réplica asíncrona en `attendance-engine` (`_replica_*`) con detección de umbral de 24 h y alerta operativa `ReplicaStale`."
- S4: "Gate de consentimiento en `biometric-gateway` conforme a la Ley 29733: marcaciones de docentes sin consentimiento otorgado o revocado se clasifican FOR_REVIEW (nunca descarte) con razón `consent_required_or_revoked`."
- S5: "Suite automatizada `scripts/verify-i4.sh` (`make verify-i4`) y tests unitarios en Vitest cubriendo RBAC 100%, sincronización de réplica y validación de consentimientos."

## Tasks

- [x] T1: S1 — Modelo relacional y esquemas de catálogos, asignaciones, consentimientos y auditoría en `institution-directory` (`db.ts`) | route: inline | commit: ca56ab1 (VM 80dc030)
- [x] T2: S2 — Módulo de autenticación, JWT/Bearer tokens y Guard RBAC con control multi-tenant estricto de IE (Esc-04) | route: inline | commit: ca56ab1 (VM 80dc030)
- [x] T3: S3 — Publicación de `MasterDataChanged` en Directory y consumidor de réplica con umbral 24 h y alerta `ReplicaStale` en `attendance-engine` | route: inline | commit: ca56ab1 (VM 80dc030)
- [x] T4: S4 — Gate de consentimiento biométrico (Ley 29733) en `biometric-gateway` con clasificación a `FOR_REVIEW` | route: inline | commit: ca56ab1 (VM 80dc030)
- [x] T5: S1-S5 — Tests unitarios de RBAC y réplica en Vitest y suite E2E automatizada `scripts/verify-i4.sh` (`make verify-i4`) | route: inline | commit: ca56ab1 (VM 80dc030)

## Log

- L1: 2026-11-18 — Solicitud del usuario: "si" para iniciar el Incremento I-4 (Directory completo + réplica + RBAC real).
- L2: 2026-11-18 — Verificación exitosa de I-4: 6 tests unitarios pasando en `institution-directory` (29 en total en el workspace), suite E2E `scripts/verify-i4.sh` completada con exit 0 y cadena completa `make verify && make verify-i2 && make verify-i3 && make verify-i4` ejecutada en secuencia sin errores.
