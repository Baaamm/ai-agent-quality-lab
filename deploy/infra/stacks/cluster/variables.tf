variable "cluster_name" {
  description = "Name of the local kind cluster."
  type        = string
  default     = "ai-agent-quality-lab"
}

variable "node_image" {
  description = "kindest/node image. Null uses the default of the installed kind provider."
  type        = string
  default     = null
}

variable "worker_count" {
  description = "Number of worker nodes."
  type        = number
  default     = 2
}

variable "kubeconfig_path" {
  description = "Where the kubeconfig is written. The platform stack reads the same path."
  type        = string
  default     = "~/.kube/ai-agent-quality-lab-kind.yaml"
}
