# Feature: I-7 — Observabilidad completa + notificaciones + RAG
Incremento I-7 del plan de implementación de UGEL Huamanga.
Implementación en monorepo `ugel-asistencia` (ADR-008, ADR-009, ADR-013, Esc-07, RF-20, HU-12).

## Specs

- S1: "Spans OpenTelemetry E2E en todos los microservicios con propagación W3C (`traceparent`) y verificación de correlación en Tempo."
- S2: "Servicio `notification-hub` completo: consumidor de eventos (`EXCHANGE_EVENTS`), gestión de alertas operativas (`ReplicaStale`, fallos de enlace, incidencias críticas) y canales de notificación (audit log, REST API, webhooks)."
- S3: "Servicio `normative-rag-assistant` con PIIGate (bloqueo de DNI, nombres y datos personales según Ley 29733 / HU-12), indexación de corpus normativo público (R.S.G. 326-2017 y Ley 29944) y citas verificadas (artículo y norma)."
- S4: "Soporte de modo degradado en RAG (ADR-013): si el LLM local no está disponible, el asistente entrega fragmentos normativos textuales y citas precisas sin alucinar y sin fallar."
- S5: "Cero persistencia de consultas en RAG (ADR-013, Decisión 4): las consultas de usuarios no se persisten en base de datos ni logs para preservar la privacidad."
- S6: "Verificación de Esc-07 (resiliencia ante servicio caído, acumulación en colas RabbitMQ sin pérdida de mensajes y emisión de alertas en < 1 min) y suite automatizada `scripts/verify-i7.sh` (`make verify-i7`)."

## Tasks

- [x] T1: S1 — Instrumentación y correlación de trazas OpenTelemetry E2E en todos los servicios (`@ugel/tracing`) | route: inline | commit: 68ea3aa
- [x] T2: S2 — `notification-hub` con modelo de alertas, consumidor multi-tópico y API REST de notificaciones (`services/notification-hub`) | route: inline | commit: 68ea3aa
- [x] T3: S3, S4, S5 — `normative-rag-assistant` con PIIGate, corpus normativo, recuperador con citas y modo degradado (`services/normative-rag-assistant`) | route: inline | commit: 68ea3aa
- [x] T4: S6 — Escenario Esc-07 de resiliencia ante fallo y acumulación en colas sin pérdida | route: inline | commit: 68ea3aa
- [x] T5: S1-S6 — Tests unitarios en Vitest/pytest y suite automatizada E2E `scripts/verify-i7.sh` (`make verify-i7`) | route: inline | commit: 68ea3aa

## Log

- L1: 2026-11-18 — Solicitud del usuario: "si dale" para iniciar la implementación del Incremento I-7.
- L2: 2026-11-18 — Implementación completa de `@ugel/tracing`, `services/notification-hub`, `services/normative-rag-assistant`, `scripts/verify-i7.sh` y corrección de timestamp en `scripts/verify-i3.sh`.
- L3: 2026-11-18 — Verificación E2E de toda la cadena (I-1 a I-7) exitosa con código 0.
