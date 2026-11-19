# Feature: I-8 — k3d + IaC + CI/CD completo + presupuesto de recursos
Incremento I-8 del plan de implementación de UGEL Huamanga.
Implementación en monorepo `ugel-asistencia` (ADR-006, ADR-009, ADR-011, Ajuste 1, Ajuste 2, Ajuste 8 de Fase 4).

## Specs

- S1: "Módulos de Terraform para provisión automatizada y reproducible de infraestructura local (clúster k3d, namespaces, configuración base de red y volúmenes)."
- S2: "Helm charts para los microservicios y dependencias del sistema, diseñados con límites de recursos, probes de salud (liveness/readiness) y compatibilidad directa con k3d y GKE."
- S3: "Pipeline completo de CI/CD de 9 etapas por servicio en GitHub Actions (lint/typecheck, unit tests, contract tests, SAST/seguridad, build, empaquetado de imagen, escaneo de contenedor, validación IaC y despliegue/verificación automatizada)."
- S4: "Despliegue y verificación funcional del stack completo en k3d con medición de memoria RAM y CPU por pod/contenedor."
- S5: "Documentación del presupuesto de recursos y perfil de demo reducido (Ajuste 8), asegurando ejecución fluida en portátiles de desarrollo."
- S6: "Script de verificación automatizada `scripts/verify-i8.sh` y target en Makefile (`make verify-i8`)."

## Tasks

- [ ] T1: S1 — Módulos Terraform para aprovisionamiento de k3d y recursos base (`deploy/terraform/`) | route: inline | commit: pending
- [ ] T2: S2 — Helm charts para microservicios y dependencias (`deploy/helm/`) | route: inline | commit: pending
- [ ] T3: S3 — Pipeline de 9 etapas ampliado en GitHub Actions (`.github/workflows/ci.yml`) | route: inline | commit: pending
- [ ] T4: S4, S5 — Instalación de tooling en VM (k3d, kubectl, helm, terraform), despliegue del stack y medición de presupuesto de recursos | route: inline | commit: pending
- [ ] T5: S6 — Suite automatizada de verificación `scripts/verify-i8.sh` (`make verify-i8`) | route: inline | commit: pending

## Log

- L1: 2026-11-18 — Solicitud del usuario: "si dale" tras verificar exitosamente I-1 a I-7. Inicio de I-8.
