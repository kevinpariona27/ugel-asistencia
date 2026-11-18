# Feature: I-6 — Simulador a escala + fallos completos
Incremento I-6 del plan de implementación de UGEL Huamanga.
Implementación en monorepo `ugel-asistencia` (ADR-004, ADR-005, Esc-01, Esc-02, Esc-09, Esc-10, S-5, Ajuste 2 de Fase 4).

## Specs

- S1: "Simulación de 93 dispositivos biométricos simultáneos con patrones realistas (ingreso, tolerancia, tardanza, salida) y soporte configurable por variables de entorno (SIM_DEVICES=93)."
- S2: "Integración de los 4 modos de fallo al simulador y al demo interactivo: `link_cut` (desconexión temporal y buffer local), `duplicates_in_window` (retransmisión de lotes), `clock_drift` (desvío de reloj hacia el futuro) y `stale_batch` (lotes atrasados >72 h fuera de ventana)."
- S3: "Ranuras listas para fixtures golden de captura real del MB560-VL etiquetadas obligatoriamente como: 'CONFORME A ESPECIFICACION PUBLICA — NO VALIDADO CONTRA EL MB560-VL'."
- S4: "Esc-02 verificado: ráfaga concurrente de 93 dispositivos procesada con latencia de ingesta p95 < 1 s y cero mensajes en la cola de mensajes muertos (DLQ vacía)."
- S5: "Suite de verificación automatizada `scripts/verify-i6.sh` (`make verify-i6`) y medición de recursos RAM/CPU del stack (`make measure`) conforme al Ajuste 2 de la Fase 4."

## Tasks

- [x] T1: S1 — Escalado del simulador a 93 dispositivos y patrones de jornada docente en `tools/device-simulator/src/simulate.ts` | route: inline | commit: 6e0b829 (VM e5fb3f2)
- [x] T2: S2 — Modos de fallo completos (`link_cut`, `duplicates_in_window`, `clock_drift`, `stale_batch`) y orquestación de ráfagas en `fault-injector.ts` | route: inline | commit: 6e0b829 (VM e5fb3f2)
- [x] T3: S3 — Fixtures golden de trama de red y protocolo del reloj en `tools/device-simulator/test/fixtures/` con leyenda normativa | route: inline | commit: 6e0b829 (VM e5fb3f2)
- [x] T4: S4 — Verificación de rendimiento p95 < 1 s con 93 dispositivos y verificación de DLQ en RabbitMQ | route: inline | commit: 6e0b829 (VM e5fb3f2)
- [x] T5: S5 — Script `scripts/verify-i6.sh`, target `verify-i6` en `Makefile`, y reporte de recursos `make measure` | route: inline | commit: 6e0b829 (VM e5fb3f2)

## Log

- L1: 2026-11-18 — Solicitud del usuario: autorización autónoma ("si", "realiza todo lo necesario para ya poder avanzar") para el Incremento I-6.
- L2: 2026-11-18 — Verificación exitosa de I-6: 7 tests unitarios en `device-simulator` (36 tests en total en el monorepo), ráfaga concurrente de 93 dispositivos procesada con latencia p95 de 766 ms (< 1000 ms Esc-02), los 4 modos de fallo comprobados, fixtures golden etiquetados, snapshot de memoria de 13 contenedores en 1349 MiB (~1.3 GiB) y cadena completa de verificación `make verify && make verify-i2 && make verify-i3 && make verify-i4 && make verify-i5 && make verify-i6` ejecutada en secuencia en la VM sin errores.
