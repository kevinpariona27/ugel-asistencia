# UGEL Asistencia — comandos de desarrollo (rama principal siempre ejecutable)
# Requiere: Docker Engine + Docker Compose en GNU/Linux (entorno soportado: VM Ubuntu 24.04, ver README)

SHELL := /bin/bash

.PHONY: up down logs ps measure verify verify-portal-r1 verify-remission-r2 verify-remission-deadline verify-teacher-self-service verify-i2 verify-i3 verify-i4 verify-i5 verify-i6 verify-i7 verify-i8 verify-i9 test lint build typecheck

## Levanta TODO el stack de desarrollo con un solo comando (ajuste 5 de la Fase 4)
up:
	docker compose up -d --build
	@echo ""
	@echo "Stack listo:"
	@echo "  Portal:        http://localhost:8080"
	@echo "  Reporting API: http://localhost:3004/api/v1/dashboards/ugel"
	@echo "  Gateway:       http://localhost:3001/health"
	@echo "  Grafana/Traza: http://localhost:3000 (Tempo datasource)"
	@echo "  RAG (stub):    http://localhost:8000/health"

down:
	docker compose down

logs:
	docker compose logs -f --tail=50

ps:
	docker compose ps

## Medicion RAM/CPU del stack (ajuste 2: al cerrar I-1, I-6 e I-8)
measure:
	bash scripts/measure.sh

## Comprueba el flujo de ingesta hasta el dashboard y la disponibilidad de Tempo
verify:
	bash scripts/verify.sh

## Comprueba idempotencia, perdida cero y cuarentena (I-2, Esc-09/Esc-10)
verify-i2:
	bash scripts/verify-i2.sh

## Comprueba dominio del engine, incidencias RSG 326-2017, permisos y descuentos (I-3)
verify-i3:
	bash scripts/verify-i3.sh

## Comprueba directory, replica, RBAC real (Esc-04) y consentimientos Ley 29733 (I-4)
verify-i4:
	bash scripts/verify-i4.sh

## Comprueba reporting, formatos MINEDU 01/02, exportacion CSV y cache granular (I-5)
verify-i5:
	bash scripts/verify-i5.sh

## Comprueba simulador a escala (93 II.EE.), fallos y rendimiento p95 (I-6)
verify-i6:
	bash scripts/verify-i6.sh

## Comprueba observabilidad E2E (Tempo), notification-hub y RAG normativo (I-7)
verify-i7:
	bash scripts/verify-i7.sh

## Comprueba k3d, IaC (Terraform/Helm), CI/CD completo y presupuesto de recursos (I-8)
verify-i8:
	bash scripts/verify-i8.sh

## Comprueba justificación, decisión de Personal y conciliación del Formato 01 (specs/003, stack limpio)
verify-portal-r1:
	R1_SYNTHETIC=true node scripts/verify-portal-r1.mjs

## Comprueba observación de Personal, nueva versión y constancias conservadas (specs/004, stack limpio)
verify-remission-r2:
	R2_SYNTHETIC=true node scripts/verify-remission-r2.mjs

## Comprueba plazo de remisión, declaración jurada y visado de unidocentes (specs/005, stack limpio)
verify-remission-deadline:
	R5_SYNTHETIC=true node scripts/verify-remission-deadline.mjs

## Comprueba el autoservicio del docente: vínculo, historial propio y justificación en 24 h (specs/006, stack limpio)
verify-teacher-self-service:
	R6_SYNTHETIC=true node scripts/verify-teacher-self-service.mjs

## Comprueba cierre, formatos a escala 93 II.EE. < 1 min, k6, demo y Plan B (I-9)
verify-i9:
	bash scripts/verify-i9.sh

test:
	pnpm -r --if-present test

lint:
	pnpm -r --if-present lint

build:
	pnpm -r --if-present build

typecheck:
	pnpm -r --if-present typecheck
