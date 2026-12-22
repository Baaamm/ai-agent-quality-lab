output "kubeconfig_path" {
  description = "Kubeconfig of the cluster."
  value       = kind_cluster.this.kubeconfig_path
}

output "context" {
  description = "kubectl context name."
  value       = "kind-${var.name}"
}
