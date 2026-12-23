output "installed" {
  description = "Namespaces of the installed platform components."
  value = {
    cilium        = module.cilium.namespace
    kyverno       = module.kyverno.namespace
    argocd        = module.argocd.namespace
    victoria_logs = one(module.victoria_logs[*].namespace)
    fluent_bit    = one(module.fluent_bit[*].namespace)
  }
}

output "next_steps" {
  description = "What to do after apply."
  value       = <<-EOT
    export KUBECONFIG=${pathexpand(var.kubeconfig_path)}
    make -C deploy image deploy
  EOT
}
