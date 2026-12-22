variable "name" {
  description = "Helm release name."
  type        = string
}

variable "repository" {
  description = "Helm chart repository URL."
  type        = string

  validation {
    condition     = startswith(var.repository, "https://")
    error_message = "The chart repository must use https."
  }
}

variable "chart" {
  description = "Chart name inside the repository."
  type        = string
}

variable "chart_version" {
  description = "Exact chart version. Pinned on purpose: a plan must not change because a new chart appeared."
  type        = string

  validation {
    condition     = can(regex("^[0-9]+\\.[0-9]+\\.[0-9]+$", var.chart_version))
    error_message = "chart_version must be an exact version such as 1.2.3."
  }
}

variable "namespace" {
  description = "Namespace of the release."
  type        = string
}

variable "create_namespace" {
  description = "Create the namespace if it does not exist."
  type        = bool
  default     = false
}

variable "values_files" {
  description = "Paths of values files, applied in order."
  type        = list(string)
  default     = []
}

variable "values_inline" {
  description = "Values as YAML text (for example from yamlencode), applied after the values files."
  type        = list(string)
  default     = []
}

variable "set_values" {
  description = "Single values to set, as a map of path to value."
  type        = map(string)
  default     = {}
}

variable "timeout_seconds" {
  description = "How long to wait for the release to become ready."
  type        = number
  default     = 600
}
