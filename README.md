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

> **Entorno de ejecución soportado: VM Linux.** El Windows anfitrión no soporta WSL2 (instalación Atlas OS: los paquetes `Microsoft-Windows-Subsystem-Linux` y `VirtualMachinePlatform` fueron removidos del almacén de componentes, DISM `0x800f080c`). El stack se ejecuta en una VM Ubuntu Server 24.04 (VirtualBox). **El diseño de producción no cambia** (ADR-009 ubicación de datos Ley 29733; ADR-005; GKE/Cloud SQL Chile y servidor central UGEL siguen DOCUMENTADO).

```bash
# Dentro de la VM (~/ugel-asistencia)
cp .env.example .env
make up
```

URLs desde el anfitrión (NAT con reenvío de puertos de la VM): portal `http://localhost:8080` · dashboards `http://localhost:3004/api/v1/dashboards/ugel` · trazas `http://localhost:3000` (Grafana→Tempo) · RAG stub `http://localhost:8000/health`

> Primer arranque: cada contenedor Node ejecuta `pnpm install` (~2–3 min). `make down` detiene, `make measure` mide RAM/CPU (ajuste 2).

### Primera ejecución (ruta soportada Linux/VM)

1. **Anfitrión (Windows):** VirtualBox 7.2 + VM `ugel-docker`: Ubuntu Server 24.04 (ISO 24.04.5), 4 vCPU, 12 GB RAM, 60 GB disco, EFI, NAT con reenvío: `8080→8080` (portal), `3000→3000` (Grafana), `3004→3004` (API), `3001→3001` (gateway), `8000→8000` (RAG), `2222→22` (SSH).
2. **Ubuntu:** instalar con servidor OpenSSH marcado. Usuario no root.
3. **Docker Engine + compose (repositorio oficial, no `docker.io`):**

   ```bash
   sudo apt-get update && sudo apt-get install -y ca-certificates curl
   sudo install -m 0755 -d /etc/apt/keyrings
   sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
   echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
   sudo apt-get update && sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
   sudo usermod -aG docker $USER   # cerrar sesión y volver a entrar
   ```

4. **Código dentro de la VM, no en carpeta compartida** (el I/O de carpetas compartidas degrada `pnpm install` y los volúmenes bind). Copiar desde el anfitrión: `scp -P 2222 -r ugel-asistencia.tar.gz <usuario>@localhost:~/` y extraer en la VM (excluir `node_modules`).
5. Arrancar: `cp .env.example .env && make up` y verificar las URLs anteriores.

## CI mínimo (I-1; ajuste 1)

`.github/workflows/ci.yml`: **typecheck (lint) + test + build por servicio con filtros de ruta** (`dorny/paths-filter`). Las 9 etapas completas (build de imagen, scan, deploy k3d, smoke, k6): I-8.

## Estados de verificación (regla permanente de la Fase 4)

| Ámbito | Estado |
|---|---|
| Tests unitarios ejecutables | **REAL** — 6 tests: contratos (2), gateway (2), directory (2); varios paquetes aún no tienen tests reales. |
| Typecheck y build del workspace | **REAL** — `pnpm -r --if-present typecheck` y `pnpm -r --if-present build` terminaron con exit 0. |
| CI de GitHub Actions | **DOCUMENTADO** — workflow y filtros de rutas listos; falta ejecutarlo en GitHub. |
| Ejecución del stack (`make up`) + ingesta y proyección (`make verify`) | **REAL** — verificado en la VM: el gateway aceptó una marca sintética, el engine persistió marca/outbox y reporting proyectó las 5 II.EE. |
| Salud de servicios | **REAL** — healthchecks de Compose para gateway, engine, directory, reporting, notification-hub, RAG y portal; `make verify` comprueba salud HTTP de gateway, directory y reporting. |
| Trazas E2E en Tempo | **PARCIAL** — hay trazas visibles para gateway y reporting; falta confirmar que una misma traza cubra todo el recorrido. |
| Medición RAM/CPU del stack | **REAL (muestra puntual)** — 13 contenedores sumaron aproximadamente 1.1 GiB; CPU varió por reinicio/actividad del simulador y no representa una prueba de carga. |
| Higiene de secretos y finales de línea | **REAL (alcance acotado)** — `.env` no está rastreado y está ignorado; `.gitattributes` fija LF. No se ejecutó un escáner completo de secretos. |
| Protocolo del simulador y adaptador | **NO VERIFICADO** — conforme a especificación pública (`CONFORME A ESPECIFICACIÓN PÚBLICA — NO VALIDADO CONTRA EL MB560-VL`) |
| Diseño de producción (GKE/Cloud SQL Chile, servidor central UGEL) | **DOCUMENTADO** (ADR-009, ADR-005 supuestos S-1…S-5) |

## Roadmap de incrementos

Ver `diseño-de-software/plan-implementacion.md` en el repo de especificación (I-2 idempotencia/pérdida cero → I-3 dominio → I-4 réplica+RBAC → I-5 formatos → I-6 escala → I-7 obs/notif/RAG → I-8 k3d/IaC → I-9 cierre).
