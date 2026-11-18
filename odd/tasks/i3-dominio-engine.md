# Feature: I-3 — Dominio completo del engine
Incremento I-3 del plan de implementación de UGEL Huamanga.
Implementación en monorepo `ugel-asistencia` (ADR-004, RF-05, RF-06, RF-07, RF-08, RF-15, R.S.G. 326-2017-MINEDU).

## Specs

- S1: "Módulo de reglas de asistencia (jornadas, horarios, turnos, tolerancias, feriados y calendarización): respeto a jornadas por nivel (30h inicial/primaria, 24-30h secundaria) y cálculo de minutos de tardanza con tolerancia configurable."
- S2: "Incidencias normativas R.S.G. 326-2017: puntualidad, tardanza, falta injustificada, permiso con/sin goce, licencia con/sin goce y huelga registrada de manera diferenciada (RF-10, Anexo 04). Toda incidencia debe referenciar la regla que la originó de forma auditable."
- S3: "Gestión de permisos, licencias y justificación de omisión dentro de la ventana de 24 h posteriores (RF-08, HU-14): la justificación aprobada en plazo pasa a estado JUSTIFICADA y no genera descuento."
- S4: "Cálculo de descuentos auditables conforme a la R.S.G. 326-2017-MINEDU: liquidación de tardanzas acumuladas, faltas injustificadas, permisos sin goce y días de huelga sobre incidencias resueltas, con desglose matemático auditable."
- S5: "Patrón outbox atómico con la transacción de consolidación/incidencias en PostgreSQL y golden tests de reglas normativas etiquetados como 'interpretación propia, pendiente de validación por especialista' (ajuste 3)."

## Tasks

- [x] T1: S1, S2 — Modelo relacional de jornadas, tolerancias, incidencias, permisos y outbox en `attendance-engine` (`db.ts`) | route: inline | commit: b23c365 (VM b1529a5)
- [x] T2: S1, S2 — Motor de reglas y evaluador de asistencia con trazabilidad a R.S.G. 326-2017 (`rules-engine.ts`) | route: inline | commit: b23c365 (VM b1529a5)
- [x] T3: S3 — Módulo de permisos y justificación de omisiones con ventana de 24 h (`permissions.service.ts`) | route: inline | commit: b23c365 (VM b1529a5)
- [x] T4: S4 — Motor de cálculo de descuentos auditables con desglose por tipo de incidencia (`discount-engine.ts`) | route: inline | commit: b23c365 (VM b1529a5)
- [x] T5: S5 — Outbox transaccional atómico y publicación desacoplada a RabbitMQ (`outbox.service.ts`, `consumer.service.ts`) | route: inline | commit: b23c365 (VM b1529a5)
- [x] T6: S1-S5 — Golden tests normativos en vitest y suite de verificación automatizada `scripts/verify-i3.sh` (`make verify-i3`) | route: inline | commit: b23c365 (VM b1529a5)

## Log

- L1: 2026-11-18 — Solicitud del usuario: "si" para avanzar con I-3 tras cierre y verificación de I-2.
- L2: 2026-11-18 — Verificación exitosa de I-3: 10 tests de reglas normativas pasando en Vitest, suite E2E `scripts/verify-i3.sh` completada con código 0, y cadena completa `make verify && make verify-i2 && make verify-i3` verificada sin errores.
