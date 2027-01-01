variable "cluster_name" {
  description = "Name of the kind cluster created by the cluster stack."
  type        = string
  default     = "ai-agent-quality-lab"
}

variable "kubeconfig_path" {
  description = "Kubeconfig written by the cluster stack."
  type        = string
  default     = "~/.kube/ai-agent-quality-lab-kind.yaml"
}

variable "chart_versions" {
  description = <<-EOT
    Exact Helm chart versions. Cilium and Kyverno are known to match the policies in deploy/policies.
    The others were taken from Artifact Hub on 2026-12-20 and have not been installed by this project yet.
  EOT
  type = object({
    cilium        = string
    kyverno       = string
    argocd        = string
    prometheus    = string
    victoria_logs = string
    fluent_bit    = string
    falco         = string
    keda          = string
  })
  default = {
    cilium        = "1.18.1"
    kyverno       = "3.4.4"
    argocd        = "10.20.0"
    prometheus    = "31.3.1"
    victoria_logs = "0.13.15"
    fluent_bit    = "0.59.1"
    falco         = "9.2.2"
    keda          = "2.21.2"
  }

  validation {
    condition     = alltrue([for v in values(var.chart_versions) : can(regex("^[0-9]+\\.[0-9]+\\.[0-9]+$", v))])
    error_message = "Every chart version must be an exact version such as 1.2.3."
  }
}

variable "enable_falco" {
  description = "Install Falco for runtime detection. Needs a kernel with eBPF support (Docker Desktop and most Linux hosts work)."
  type        = bool
  default     = false
}

variable "enable_keda" {
  description = "Install KEDA. Needed for the travel bot's queue mode, where workers scale with the queue."
  type        = bool
  default     = false
}

variable "enable_logging" {
  description = "Install VictoriaLogs and Fluent Bit. The simulation turns this off to save memory."
  type        = bool
  default     = true
}

variable "enable_monitoring" {
  description = "Install Prometheus for container and application metrics."
  type        = bool
  default     = true
}
