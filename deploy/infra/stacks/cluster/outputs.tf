output "kubeconfig_path" {
  description = "Kubeconfig of the kind cluster."
  value       = module.cluster.kubeconfig_path
}

output "context" {
  description = "kubectl context name."
  value       = module.cluster.context
}
