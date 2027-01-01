# Input checks that need no cluster. Run with: tofu -chdir=deploy/infra/stacks/platform test
mock_provider "helm" {}

run "defaults_are_valid" {
  command = plan
}

run "rejects_unpinned_chart_version" {
  command = plan

  variables {
    chart_versions = {
      cilium        = "latest"
      kyverno       = "3.4.4"
      argocd        = "10.20.0"
      prometheus    = "31.3.1"
      victoria_logs = "0.13.15"
      fluent_bit    = "0.59.1"
      falco         = "9.2.2"
      keda          = "2.21.2"
    }
  }

  expect_failures = [var.chart_versions]
}

run "falco_is_off_by_default" {
  command = plan

  assert {
    condition     = length(module.falco) == 0
    error_message = "Falco must be opt-in."
  }
}

run "logging_can_be_turned_off" {
  command = plan

  variables {
    enable_logging = false
  }

  assert {
    condition     = length(module.victoria_logs) == 0 && length(module.fluent_bit) == 0
    error_message = "No log stack without enable_logging."
  }
}

run "keda_is_off_by_default" {
  command = plan

  assert {
    condition     = length(module.keda) == 0
    error_message = "KEDA must be opt-in."
  }
}
