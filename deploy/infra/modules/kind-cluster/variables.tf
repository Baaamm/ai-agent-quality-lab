variable "name" {
  description = "Name of the kind cluster. The kubectl context is kind-<name>."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$", var.name))
    error_message = "The name must be 1-32 characters: lower case letters, digits and dashes, not starting or ending with a dash."
  }
}

variable "node_image" {
  description = "kindest/node image. Null uses the default of the installed kind provider."
  type        = string
  default     = null
}

variable "worker_count" {
  description = "Number of worker nodes. Two or more let topology spread and the PodDisruptionBudget show their effect. 0 gives a single node."
  type        = number
  default     = 2

  validation {
    condition     = var.worker_count >= 0 && var.worker_count <= 5 && floor(var.worker_count) == var.worker_count
    error_message = "worker_count must be a whole number from 0 to 5."
  }
}

variable "kubeconfig_path" {
  description = "Where the kubeconfig of the cluster is written."
  type        = string
}
