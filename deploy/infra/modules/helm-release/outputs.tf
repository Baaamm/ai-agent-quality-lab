output "namespace" {
  description = "Namespace of the release."
  value       = helm_release.this.namespace
}

output "status" {
  description = "Release status reported by Helm."
  value       = helm_release.this.status
}
