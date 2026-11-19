variable "cluster_name" {
  description = "Name of the local k3d cluster"
  type        = string
  default     = "ugel-k3d-cluster"
}

variable "namespace" {
  description = "Kubernetes namespace for the UGEL attendance platform"
  type        = string
  default     = "ugel-asistencia"
}

variable "environment" {
  description = "Target environment (demo, staging, prod-equivalent)"
  type        = string
  default     = "demo"
}

variable "kubeconfig_path" {
  description = "Path to the kubeconfig file"
  type        = string
  default     = "~/.kube/config"
}

variable "enable_demo_profile" {
  description = "Enable reduced resource footprint profile for local demo (Ajuste 8)"
  type        = bool
  default     = true
}
