#!/usr/bin/env bash
set -euo pipefail

CLUSTER_NAME="${1:-ugel-k3d-cluster}"
SERVERS=1
AGENTS=1

echo "=== Creando cluster k3d: $CLUSTER_NAME ==="

if k3d cluster list | grep -q "^$CLUSTER_NAME\b"; then
  echo "El cluster k3d '$CLUSTER_NAME' ya existe."
else
  k3d cluster create "$CLUSTER_NAME" \
    --servers "$SERVERS" \
    --agents "$AGENTS" \
    --api-port 6550 \
    --wait
  echo "Cluster '$CLUSTER_NAME' creado exitosamente."
fi

mkdir -p "$HOME/.kube"
k3d kubeconfig get "$CLUSTER_NAME" > "$HOME/.kube/config"
chmod 600 "$HOME/.kube/config"

echo "=== Contexto kubectl activo ==="
kubectl cluster-info
kubectl get nodes -o wide
