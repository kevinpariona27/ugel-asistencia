# Feature: I-9 — Cierre: formatos a escala + demo
Incremento I-9 del plan de implementación de UGEL Huamanga.
Implementación en monorepo `ugel-asistencia` (Esc-01...Esc-10, QA-04, QA-05, R.S.G. 326-2017, Ajuste 11 de Fase 4).

## Specs

- S1: "Generación masiva de Formatos 01 y 02 (Anexos 03 y 04 de R.S.G. 326-2017) para las 93 II.EE. completada en < 1 minuto (Esc-05, QA-05)."
- S2: "Suite de pruebas de concurrencia y carga k6 (Esc-03: 1 000 usuarios concurrentes sobre dashboards con p95 < 500 ms y error < 0.1%; Esc-08: escalado progresivo y medición de curvas p50/p95/p99)."
- S3: "Guion de demostración ensayado paso a paso (`diseño-de-software/guion-demostracion.md`) con script ejecutable `scripts/run-demo.sh`."
- S4: "Plan B de demostración: captura completa y verificada de evidencia de ejecución (`evidence/plan-b-demo.log` y snapshot de métricas de sustentación)."
- S5: "Verificación de los 10 escenarios de atributos de calidad (Esc-01 a Esc-10) con evidencia observable."
- S6: "Matriz de trazabilidad y README final actualizados manteniendo la distinción canónica REAL / DOCUMENTADO / NO VERIFICADO."
- S7: "Script de verificación automatizada `scripts/verify-i9.sh` y target en Makefile (`make verify-i9`)."

## Tasks

- [ ] T1: S1 — Endpoint y script de generación masiva de 93 pares de Formatos 01/02 en < 1 min (`services/reporting-and-analytics`, Esc-05) | route: inline | commit: pending
- [ ] T2: S2 — Suite de pruebas de carga k6 para Esc-03 y Esc-08 (`tools/load-tests/k6-suite.js`) | route: inline | commit: pending
- [ ] T3: S3, S4 — Guion automatizado de demo (`scripts/run-demo.sh`) y artefacto de evidencia Plan B (`evidence/`) | route: inline | commit: pending
- [ ] T4: S5, S6 — Matriz de trazabilidad y README final con la distinción REAL/DOCUMENTADO/NO VERIFICADO | route: inline | commit: pending
- [ ] T5: S7 — Suite automatizada `scripts/verify-i9.sh` y Makefile target `verify-i9` | route: inline | commit: pending

## Log

- L1: 2026-11-18 — Solicitud del usuario: "si" para iniciar el cierre con el Incremento I-9.
