# Stack 2 of 2: the platform on top of the cluster. Every piece is the same helm-release module
# with different inputs, so the pieces differ only in data, not in code.

provider "helm" {
  kubernetes = {
    config_path    = pathexpand(var.kubeconfig_path)
    config_context = "kind-${var.cluster_name}"
  }
}

locals {
  observability = "${path.module}/../../../observability"
}

# Network: a CNI that enforces NetworkPolicy. kind's default does not.
module "cilium" {
  source = "../../modules/helm-release"

  name          = "cilium"
  repository    = "https://helm.cilium.io/"
  chart         = "cilium"
  chart_version = var.chart_versions.cilium
  namespace     = "kube-system"
  set_values = {
    "operator.replicas" = "1"
    "ipam.mode"         = "kubernetes"
  }
}

# Admission control: Kyverno. The policies themselves are applied from deploy/policies.
module "kyverno" {
  source = "../../modules/helm-release"

  name             = "kyverno"
  repository       = "https://kyverno.github.io/kyverno/"
  chart            = "kyverno"
  chart_version    = var.chart_versions.kyverno
  namespace        = "kyverno"
  create_namespace = true

  depends_on = [module.cilium]
}

# GitOps: Argo CD. The application is applied from deploy/argocd once the CRDs exist.
module "argocd" {
  source = "../../modules/helm-release"

  name             = "argocd"
  repository       = "https://argoproj.github.io/argo-helm"
  chart            = "argo-cd"
  chart_version    = var.chart_versions.argocd
  namespace        = "argocd"
  create_namespace = true

  depends_on = [module.kyverno]
}

# Autoscaling on events (optional): KEDA scales the travel bot's workers with the queue length.
module "keda" {
  count  = var.enable_keda ? 1 : 0
  source = "../../modules/helm-release"

  name             = "keda"
  repository       = "https://kedacore.github.io/charts"
  chart            = "keda"
  chart_version    = var.chart_versions.keda
  namespace        = "keda"
  create_namespace = true

  depends_on = [module.cilium]
}

# Logging: Fluent Bit ships to VictoriaLogs. Grafana and Loki are AGPL-3.0; this project
# allows MIT and Apache-2.0 only, so logs go to VictoriaLogs with its built-in query UI.
module "victoria_logs" {
  count  = var.enable_logging ? 1 : 0
  source = "../../modules/helm-release"

  name             = "victoria-logs"
  repository       = "https://victoriametrics.github.io/helm-charts/"
  chart            = "victoria-logs-single"
  chart_version    = var.chart_versions.victoria_logs
  namespace        = "logging"
  create_namespace = true
  values_files     = ["${local.observability}/victoria-logs-values.yaml"]

  depends_on = [module.cilium]
}

module "fluent_bit" {
  count  = var.enable_logging ? 1 : 0
  source = "../../modules/helm-release"

  name          = "fluent-bit"
  repository    = "https://fluent.github.io/helm-charts"
  chart         = "fluent-bit"
  chart_version = var.chart_versions.fluent_bit
  namespace     = "logging"
  values_files  = ["${local.observability}/fluent-bit-values.yaml"]

  depends_on = [module.victoria_logs]
}

# Metrics: Prometheus. Alert rules are in observability/alerts and loaded through the values file.
module "prometheus" {
  count  = var.enable_monitoring ? 1 : 0
  source = "../../modules/helm-release"

  name             = "prometheus"
  repository       = "https://prometheus-community.github.io/helm-charts"
  chart            = "prometheus"
  chart_version    = var.chart_versions.prometheus
  namespace        = "monitoring"
  create_namespace = true
  values_files     = ["${local.observability}/prometheus-values.yaml"]
  # The alert rules are plain Prometheus rule files, tested with promtool, and loaded here unchanged.
  values_inline = [
    yamlencode({
      serverFiles = {
        "alerting_rules.yml" = yamldecode(file("${local.observability}/alerts/ai-agent-quality-lab.rules.yml"))
      }
    })
  ]

  depends_on = [module.cilium]
}

# Runtime detection: Falco (optional). Trivy and Kyverno act before a pod runs; Falco watches
# what a running container does.
module "falco" {
  count  = var.enable_falco ? 1 : 0
  source = "../../modules/helm-release"

  name             = "falco"
  repository       = "https://falcosecurity.github.io/charts"
  chart            = "falco"
  chart_version    = var.chart_versions.falco
  namespace        = "falco"
  create_namespace = true
  values_files     = ["${local.observability}/falco-values.yaml"]

  depends_on = [module.cilium]
}
