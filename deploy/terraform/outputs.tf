output "cluster_name" {
  description = "Name of the k3d cluster"
  value       = var.cluster_name
}

output "namespace" {
  description = "Kubernetes namespace"
  value       = kubernetes_namespace.ugel_system.metadata[0].name
}

output "environment" {
  description = "Configured execution environment"
  value       = var.environment
}

output "demo_profile_active" {
  description = "Whether the reduced demo profile (Ajuste 8) is active"
  value       = var.enable_demo_profile
}
