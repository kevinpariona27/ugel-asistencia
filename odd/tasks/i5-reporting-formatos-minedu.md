# Feature: I-5 — Reporting + Formatos MINEDU
Incremento I-5 del plan de implementación de UGEL Huamanga.
Implementación en monorepo `ugel-asistencia` (ADR-009, ADR-012, R.S.G. 326-2017-MINEDU, Anexos 03 y 04, RF-10, RF-11, RF-12, RF-15, Esc-05).

## Specs

- S1: "Dashboards por IE y consolidado UGEL con indicación explícita de 'sin datos' (RF-12, HU-01): las II.EE. sin marcaciones consolidadas no ocultan faltas ni asumen asistencia completa."
- S2: "Generación de Formato 01 (Anexo 03, R.S.G. 326-2017): reporte mensual de asistencia y permanencia con días laborados, tardanzas en minutos, inasistencias y huelga diferenciada."
- S3: "Generación de Formato 02 (Anexo 04, R.S.G. 326-2017): reporte de cálculo de descuentos para planilla mensual, remitido dentro de los 3 días hábiles posteriores al cierre de mes, con huelga/paralización diferenciada (RF-10, Anexo 04)."
- S4: "Persistencia inmutable de reportes generados con checksum SHA-256 y exportación en formatos estándar (JSON, CSV/XLSX) con soporte para almacenamiento auditable."
- S5: "Caché de consultas con invalidación granular por evento (ADR-012): la llegada de AttendanceConsolidated invalida únicamente la clave de la IE y fecha afectada, sin purgar el resto de vistas."
- S6: "Golden tests de Formato 01 y Formato 02 contra la estructura normativa y suite de verificación automatizada `scripts/verify-i5.sh` (`make verify-i5`)."

## Tasks

- [ ] T1: S1 — Modelo de proyecciones, tabla `reportes_generados` y soporte para estado 'sin datos' explícito (`db.ts`) | route: inline | commit: pending
- [ ] T2: S2, S3 — Motor de generación de Formato 01 (Anexo 03) y Formato 02 (Anexo 04) con cálculo normativo y huelga diferenciada (`format-generator.ts`) | route: inline | commit: pending
- [ ] T3: S4 — Servicio de exportación de archivos (CSV/XLSX) con cálculo de checksum SHA-256 e inmutabilidad (`export.service.ts`) | route: inline | commit: pending
- [ ] T4: S5 — Servicio de caché con invalidación granular por clave `{ieId}:{date}` (`cache.service.ts`) | route: inline | commit: pending
- [ ] T5: S6 — Golden tests de Formatos 01/02 en Vitest y suite E2E automatizada `scripts/verify-i5.sh` (`make verify-i5`) | route: inline | commit: pending

## Log

- L1: 2026-11-18 — Solicitud del usuario: "si" para iniciar el Incremento I-5 (Reporting + Formatos MINEDU).
