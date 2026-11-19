#!/usr/bin/env bash
set -euo pipefail

CLUSTER_NAME="${1:-ugel-k3d-cluster}"

echo "=== Eliminando cluster k3d: $CLUSTER_NAME ==="
if k3d cluster list | grep -q "^$CLUSTER_NAME\b"; then
  k3d cluster delete "$CLUSTER_NAME"
  echo "Cluster '$CLUSTER_NAME' eliminado exitosamente."
else
  echo "Cluster '$CLUSTER_NAME' no existe."
fi
