# 0002: VictoriaLogs instead of Loki and Grafana

**Status:** accepted

**Context.** The project allows MIT and Apache-2.0 dependencies only. Grafana and Loki are AGPL-3.0. Elastic's recent licences are also not Apache-2.0 for every component.

**Decision.** Fluent Bit (Apache-2.0) ships logs to VictoriaLogs (Apache-2.0), which has a built-in query UI. Metrics go to Prometheus (Apache-2.0), also with its own UI.

**Consequences.** No dashboards beyond the built-in UIs. Grafana is a small addition for a private demo if AGPL is acceptable; production teams often use it anyway. Query languages differ (LogsQL), which is worth knowing when moving to another stack.
