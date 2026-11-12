#!/bin/bash
# Medicion de recursos del stack (ajuste 2 de la Fase 4: al cerrar I-1, I-6 e I-8)
# Uso: bash scripts/measure.sh
set -e
echo "=== docker compose ps ==="
docker compose ps
echo ""
echo "=== docker stats (snapshot) ==="
docker stats --no-stream --format "table {{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}"
echo ""
echo "=== Totales (suma aproximada de memoria del stack) ==="
docker stats --no-stream --format "{{.MemUsage}}" | awk -F/ '{gsub(/[ \t]/,"",$1); if ($1 ~ /MiB/) {gsub(/MiB/,"",$1); s+=$1} else if ($1 ~ /GiB/) {gsub(/GiB/,"",$1); s+=$1*1024}} END {printf "Total: %.0f MiB\n", s}'
