terraform {
  required_version = ">= 1.5.0"
  required_providers {
    k3d = {
      source  = "pvotal-tech/k3d"
      version = "~> 0.0.7"
    }
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = "~> 2.31.0"
    }
    helm = {
      source  = "hashicorp/helm"
      version = "~> 2.15.0"
    }
    local = {
      source  = "hashicorp/local"
      version = "~> 2.5.0"
    }
  }
}

provider "kubernetes" {
  config_path = var.kubeconfig_path
}

provider "helm" {
  kubernetes {
    config_path = var.kubeconfig_path
  }
}

# Namespace para el sistema UGEL Asistencia
resource "kubernetes_namespace" "ugel_system" {
  metadata {
    name = var.namespace
    labels = {
      "app.kubernetes.io/part-of"    = "ugel-asistencia"
      "app.kubernetes.io/managed-by" = "terraform"
    }
  }
}

# ConfigMap base con parámetros operacionales
resource "kubernetes_config_map" "ugel_config" {
  metadata {
    name      = "ugel-system-config"
    namespace = kubernetes_namespace.ugel_system.metadata[0].name
  }

  data = {
    NODE_ENV                    = var.environment
    RABBITMQ_HOST               = "rabbitmq"
    RABBITMQ_PORT               = "5672"
    POSTGRES_HOST               = "postgres"
    POSTGRES_PORT               = "5432"
    POSTGRES_DB                 = "ugel_attendance"
    OTEL_EXPORTER_OTLP_ENDPOINT = "http://otel-collector:4318"
    NORM_RAG_URL                = "http://normative-rag-assistant:8000"
    NOTIFICATION_HUB_URL        = "http://notification-hub:3005"
  }
}
