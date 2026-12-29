resource "helm_release" "this" {
  name             = var.name
  repository       = var.repository
  chart            = var.chart
  version          = var.chart_version
  namespace        = var.namespace
  create_namespace = var.create_namespace
  wait             = true
  timeout          = var.timeout_seconds

  values = concat([for path in var.values_files : file(path)], var.values_inline)

  set = [
    for name, value in var.set_values : {
      name  = name
      value = value
    }
  ]
}
