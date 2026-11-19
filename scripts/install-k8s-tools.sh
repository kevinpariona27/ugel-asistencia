#!/usr/bin/env bash
set -euo pipefail

echo "=== Instalando herramientas K8s / IaC en la VM Linux ==="

# 1. Kubectl
if ! command -v kubectl &>/dev/null; then
  echo "Descargando kubectl v1.31.2..."
  curl -sLO "https://dl.k8s.io/release/v1.31.2/bin/linux/amd64/kubectl"
  chmod +x kubectl
  mv kubectl /usr/local/bin/
fi

# 2. k3d
if ! command -v k3d &>/dev/null; then
  echo "Descargando k3d..."
  wget -q -O - https://raw.githubusercontent.com/k3d-io/k3d/main/install.sh | bash
fi

# 3. Helm
if ! command -v helm &>/dev/null; then
  echo "Descargando Helm v3..."
  curl -fsSL https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash
fi

# 4. Terraform
if ! command -v terraform &>/dev/null; then
  echo "Descargando Terraform v1.9.8..."
  apt-get update -qq && apt-get install -y -qq unzip
  curl -sLO "https://releases.hashicorp.com/terraform/1.9.8/terraform_1.9.8_linux_amd64.zip"
  unzip -q -o terraform_1.9.8_linux_amd64.zip -d /usr/local/bin/
  rm -f terraform_1.9.8_linux_amd64.zip
fi

echo "=== Versiones instaladas ==="
kubectl version --client
k3d version
helm version --short
terraform version
