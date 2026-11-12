# UGEL Asistencia — Monorepo de Implementación

Repositorio de código (ADR-014). La especificación vive en el repo hermano `ugel-huamanga-asistenciav_final` (fases 1–3 del ciclo de vida + ADRs + plan de implementación).

> **Regla permanente:** solo **datos sintéticos** en este repositorio y **ningún secreto** (usar `.env.example` → `.env`, ajuste 4 de la Fase 4).

## Servicios (despliegue independiente — ADR-001/002/014)

| Servicio | Path | Puerto | Estado en walking skeleton (I-1) |
|---|---|---|---|
| biometric-gateway | `services/biometric-gateway` | 3001 | ✅ ingesta del simulador + RabbitMQ + trama cruda en BD |
| attendance-engine | `services/attendance-engine` | 3002 | ✅ consumidor + consolidación mínima + outbox |
| institution-directory | `services/institution-directory` | 3003 | ✅ catálogo sintético de lectura (RBAC/consentimientos: I-4) |
| reporting-and-analytics | `services/reporting-and-analytics` | 3004 | ✅ proyección + REST + WebSocket en vivo |
| notification-hub | `services/notification-hub` | 3005 | ✅ consume y registra (canales: I-7) |
| normative-rag-assistant | `services/normative-rag-assistant` | 8000 | 🔜 stub (`/ask` → I-7, ADR-013) |
| web-portal | `apps/web-portal` | 8080 | ✅ dashboard consolidado + WS en vivo |
| device-simulator | `tools/device-simulator` | — | ✅ 5 dispositivos → I-6 escala a 93 + fallos |

Infraestructura de desarrollo (docker-compose): PostgreSQL (1 instancia, **BD por servicio** — ADR-003), RabbitMQ (+ DLX), OpenTelemetry Collector, Tempo, Grafana.

## Cómo ejecutarlo (un solo comando)

```bash
# Requisito: Docker Desktop instalado y corriendo (pendiente en la máquina del estudiante)
cp .env.example .env
make up
```

URLs: portal `http://localhost:8080` · dashboards `http://localhost:3004/api/v1/dashboards/ugel` · trazas `http://localhost:3000` (Grafana→Tempo) · RAG stub `http://localhost:8000/health`

> Primer arranque: cada contenedor Node ejecuta `pnpm install` (~2–3 min). `make down` detiene, `make measure` mide RAM/CPU (ajuste 2).

## CI mínimo (I-1; ajuste 1)

`.github/workflows/ci.yml`: **typecheck (lint) + test + build por servicio con filtros de ruta** (`dorny/paths-filter`). Las 9 etapas completas (build de imagen, scan, deploy k3d, smoke, k6): I-8.

## Estados de verificación (regla permanente de la Fase 4)

| Ámbito | Estado |
|---|---|
| Compilación (typecheck) de 6 módulos TS + paquetes | **REAL** (verificado en este incremento) |
| Tests de contratos y del gateway (vitest) | **REAL** |
| CI de GitHub Actions | **DOCUMENTADO** (workflows listos; se ejecuta al publicar el repo) |
| Ejecución del stack (`make up`) + traza E2E en Tempo + medición RAM/CPU | **NO VERIFICADO** — pendiente de instalación de Docker en la máquina |
| Protocolo del simulador y adaptador | **NO VERIFICADO** — conforme a especificación pública (`CONFORME A ESPECIFICACIÓN PÚBLICA — NO VALIDADO CONTRA EL MB560-VL`) |
| Diseño de producción (GKE/Cloud SQL Chile, servidor central UGEL) | **DOCUMENTADO** (ADR-009, ADR-005 supuestos S-1…S-5) |

## Roadmap de incrementos

Ver `diseño-de-software/plan-implementacion.md` en el repo de especificación (I-2 idempotencia/pérdida cero → I-3 dominio → I-4 réplica+RBAC → I-5 formatos → I-6 escala → I-7 obs/notif/RAG → I-8 k3d/IaC → I-9 cierre).
