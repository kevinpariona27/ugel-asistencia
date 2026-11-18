# Feature: I-2 — Idempotencia y pérdida cero
Incremento I-2 del plan de implementación de UGEL Huamanga.
Implementación en monorepo `ugel-asistencia` (ADR-004, ADR-005, Esc-09, Esc-10).

## Specs

- S1: "Idempotencia de ingesta por clave compuesta: `(device_serial, user_pin, device_timestamp)` en gateway y engine, sin depender de event-id nativo del firmware."
- S2: "Duplicado dentro de la ventana de retransmisión (72 h configurable): descarte auditable mediante contador `retransmission_count` sobre la fila existente, sin reemitir evento duplicado; duplicado fuera de ventana: marcar `status=FOR_REVIEW` con motivo `duplicate_outside_window`, nunca descartar; marcaciones con desfase excesivo de reloj (`clock_drift` > umbral) marcadas `status=FOR_REVIEW` con motivo `clock_drift_exceeded`."
- S3: "Parser tolerante y cuarentena: persistir trama cruda antes de interpretar en `attendance_raw`; tramas no reconocidas o corruptas se almacenan en `attendance_quarantine` con motivo de error y payload íntegro sin descarte (pérdida cero)."
- S4: "Inyectores de fallo en `tools/device-simulator`: `link_cut` (búfer local y reenvío tras reconexión), `duplicates_in_window` (retransmisión de lote con misma clave), `clock_drift` (desfase temporal), `stale_batch` (lote > 72 h atrasado para forzar `FOR_REVIEW`). Etiqueta obligatoria: `CONFORME A ESPECIFICACIÓN PÚBLICA — NO VALIDADO CONTRA EL MB560-VL`."
- S5: "Escenarios Esc-09 y Esc-10 automatizados y verificables: corte de enlace sin pérdida de marcas ni duplicados en el consolidado; reconciliación posterior determinista; verificación de invariante de pérdida cero y aislamiento de cuarentena."

## Tasks

- T1: S1, S2 — Modelado y servicio de idempotencia en `biometric-gateway` (ventana 72 h, `retransmission_count`, `FOR_REVIEW`) | route: inline | commit: 5b854d9
- T2: S3 — Parser tolerante y tabla de cuarentena reprocesable `attendance_quarantine` en `biometric-gateway` | route: inline | commit: 5b854d9
- T3: S1, S2 — Adaptación en `attendance-engine` para procesar únicamente marcas `ACCEPTED` y excluir o auditar `FOR_REVIEW` en el consolidado | route: inline | commit: 5b854d9
- T4: S4 — Inyectores de fallo en `tools/device-simulator` (`link_cut`, `duplicates_in_window`, `clock_drift`, `stale_batch`) | route: inline | commit: 5b854d9
- T5: S5 — Suite automatizada de verificación de Esc-09 y Esc-10 y comprobación en entorno Docker (`make verify-i2`) | route: inline | commit: 5b854d9

## Log

- L1: 2026-11-18 — Solicitud del usuario: "si resuelvelo y realiza todo lo necsario par aya poder avanzar" tras cierre formal de I-1. Aprobado inicio del incremento I-2.
- L2: 2026-11-18 — Implementación de IdempotencyService, PgIngestionStore, endpoints de cuarentena, inyectores de fallo en simulador y suite verify-i2.sh. Verificado exit 0 en Linux VM. Commit 5b854d9.
