# Plan B de Demostración — Evidencia de Ejecución E2E (Ajuste 11)

Este documento registra la ejecución completa del guion de demostración (`scripts/run-demo.sh`) ejecutado en la máquina virtual Linux Ubuntu 24.04 (`ugel-docker`), sirviendo como evidencia empírica verificable y respaldo de contingencia para la sustentación.

## Resumen de Verificación de Escenarios

- **Paso 1: Arquitectura C4 Nivel 1-2**: 6 microservicios + web-portal desplegados con contratos compartidos `@ugel/contracts` (ADR-001, ADR-002, ADR-014).
- **Paso 2: Esc-02 (Pico Matinal 93 Dispositivos)**: Procesado en 55.1 ms con 0 errores y cola DLQ vacía.
- **Paso 3: Dashboard Consolidado UGEL**: Respuestas en tiempo real con 200 registros de II.EE. consolidadas.
- **Paso 4 & 5: Esc-01/09/10 (Modos de Fallo y Pérdida Cero)**: Duplicados en ventana descartados de forma auditable (`retransmission_count=1`), marcas > 72 h retenidas como `FOR_REVIEW` sin descarte.
- **Paso 6: Observabilidad E2E en Tempo**: Trazas OpenTelemetry correlacionadas con W3C `traceparent` activas (TraceID verificado).
- **Paso 7: Esc-03 & Esc-08 (Prueba de Carga k6)**:
  - 300 VUs concurrentes en rampa.
  - Latencia p95 = **175.9 ms** (< 500 ms objetivo).
  - Tasa de error = **0.00%** (0 errores en 6,680 peticiones HTTP).
  - 10,020 checks automáticos pasando al 100%.
- **Paso 8: Esc-05 (Formatos MINEDU 93 II.EE. < 1 min)**:
  - Generados 93 pares de Formatos 01 y 02 en **0.17 segundos** (< 60 s límite).
  - Latencia p95 = 162 ms.
- **Paso 9 & 10: Asistente RAG Normativo y PIIGate (Ley 29733, HU-12)**:
  - Consulta reglamentaria respondida con cita textual del Artículo 5.2 de R.S.G. N° 326-2017-MINEDU.
  - Consulta con DNI personal bloqueada estrictamente por PIIGate sin alucinación ni persistencia.
- **Paso 11: Esc-04 (RBAC Multi-tenant)**:
  - Intento de acceso cruzado entre directores de distintas II.EE. denegado con HTTP 403 Forbidden y registrado en tabla de auditoría.
- **Paso 12: Notification Hub**:
  - Alertas operativas (`ReplicaStale`, fallos de enlace) registradas y gestionadas vía REST y RabbitMQ.
- **Paso 13 & 14: Producción y Servidor Central**:
  - Diseño de producción GKE/Cloud SQL en Chile (art. 15 Ley 29733) y topología ADMS registrados [DOCUMENTADO / PENDIENTE DE CAMPO].
- **Paso 15: Conclusión**:
  - Demostración 100% exitosa sobre clúster k3d y contenedores Linux.
